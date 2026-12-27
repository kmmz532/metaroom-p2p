import { createLinks, reconnectDelay } from './links.js';
import { createRoomCode, normalizeRoomCode } from './room-code.js';

// PeerJS を使う通信方式。ほかの方式（自前のサーバーなど）も、同じ形の Peer を返せば差し替えられる。
// Peer は on(open|connection|call|disconnected|error)、connect、reconnect、destroy、id、open、destroyed、disconnected を持つ。
// load は PeerJS を読み込む関数（例: () => import('peerjs')）。このパッケージは PeerJS に依存しない
export function peerJsTransport({ load, options }) {
  return {
    async createPeer(id) {
      const { Peer } = await load();
      return id ? new Peer(id, options) : new Peer(options);
    }
  };
}

// ホスト 1 人に参加者がつながる星形のルーム。参加者どうしの通信はホストが中継する。
// events: status(kind, detail)、open(conn)、message(conn, msg)、close(conn)、members(ids)、call(call, peer)、leave()
// status の kind: preparing、hosting、joining、connected、reconnecting、rejoin、need-code、error、load-failed、protocol、full、idle
export function createStarSession({
  transport,
  protocol,
  idPrefix = 'metaroom-',
  maxGuests = 7,
  connectTimeout = 12000,
  disconnectGrace = 3000,
  hostIdRetries = 5,
  decode = (message) => message,
  encode,
  droppable,
  events = {}
}) {
  const emit = (name, ...args) => events[name]?.(...args);
  const linkSet = createLinks({ encode, droppable, onError: (error) => console.debug('Room send failed', error) });
  const { links } = linkSet;
  let peer = null;
  let host = false;
  let starting = false;
  let generation = 0;
  let joinId = null;
  let reconnectTimer = null;
  let reconnectAttempt = 0;
  let roomCode = null;
  // ルームでの自分の ID。シグナリングが切れている間も、つながっている相手との通信に使う
  let selfId = null;

  const status = (kind, detail) => emit('status', kind, detail);

  function connectToHost(p) {
    return p.connect(joinId, { reliable: true, metadata: { protocol } });
  }

  function scheduleReconnect() {
    if (!peer || (!host && !joinId) || reconnectTimer) return;
    const p = peer;
    // シグナリングだけが切れたときは、つながっている相手との通信を続けたまま戻す
    if (!host && !linkSet.anyOpen()) status('reconnecting');
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (peer !== p) return;
      if (p.destroyed) {
        leave();
        return status('rejoin');
      }
      if (p.disconnected) {
        try {
          p.reconnect();
        } catch {}
        return scheduleReconnect();
      }
      if (!p.open) return scheduleReconnect();
      if (!host && !links.size) {
        try {
          attach(connectToHost(p));
        } catch {
          scheduleReconnect();
        }
      }
    }, reconnectDelay(reconnectAttempt++));
  }

  function publishMembers() {
    if (!selfId) return;
    const ids = [selfId, ...linkSet.openIds()];
    emit('members', ids);
    linkSet.broadcast({ type: 'members', ids });
  }

  // 理由を伝えてから接続を断る
  function refuse(c, reason) {
    c.on('open', () => {
      linkSet.send(c, reason);
      setTimeout(() => c.close(), 500);
    });
  }

  function attach(c) {
    // 同じ参加者がつなぎ直してきたときは、切れたことにまだ気づいていない古い接続と入れ替える
    if (host) links.get(c.peer)?.close();
    if (host && links.size >= maxGuests) return refuse(c, { type: 'room-full' });
    if (!host && links.size) return c.close();
    links.set(c.peer, c);
    const timer = setTimeout(() => {
      if (!c.open) c.close();
    }, connectTimeout);
    let lostTimer = null;
    c.on('open', () => {
      if (links.get(c.peer) !== c) return c.close();
      clearTimeout(timer);
      // 相手が閉じる通知を送れずに消えたとき（異常終了・電源断・回線断）、connectionState は failed になるが
      // iceConnectionState は disconnected に留まることがあり、PeerJS は接続を閉じない
      // failed になるまでは十数秒かかるため、disconnected が disconnectGrace ミリ秒続いた時点で閉じる。
      // 参加者は閉じた後に自動でつなぎ直す
      const pc = c.peerConnection;
      pc?.addEventListener('connectionstatechange', () => {
        clearTimeout(lostTimer);
        if (pc.connectionState === 'failed') c.close();
        else if (pc.connectionState === 'disconnected') lostTimer = setTimeout(() => c.close(), disconnectGrace);
      });
      if (!host) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
        reconnectAttempt = 0;
        // シグナリングが切れたままなら、戻す処理を続ける
        if (peer?.disconnected) scheduleReconnect();
      }
      status('connected', { links: links.size });
      if (host) publishMembers();
      emit('open', c);
    });
    c.on('data', (raw) => {
      if (links.get(c.peer) !== c) return;
      let m = raw;
      if (ArrayBuffer.isView(m)) m = m.buffer.slice(m.byteOffset, m.byteOffset + m.byteLength);
      if (m instanceof ArrayBuffer) {
        try {
          m = decode(m);
        } catch {
          return; // 壊れたデータは捨てる。受信処理全体を落とさない
        }
      }
      if (!m || typeof m !== 'object') return;
      if (m.type === 'protocol-error' && !host) {
        leave();
        status('protocol');
        return;
      }
      // 満員のルームへは、自動でつなぎ直さない
      if (m.type === 'room-full' && !host) {
        leave();
        status('full');
        return;
      }
      if (m.type === 'members' && !host) {
        if (Array.isArray(m.ids)) emit('members', m.ids);
        return;
      }
      emit('message', c, m);
    });
    c.on('close', () => {
      clearTimeout(timer);
      clearTimeout(lostTimer);
      if (links.get(c.peer) !== c) return;
      links.delete(c.peer);
      emit('close', c);
      if (host) {
        linkSet.broadcast({ type: 'leave', id: c.peer });
        publishMembers();
      } else {
        emit('members', []);
        scheduleReconnect();
      }
    });
    c.on('error', () => c.close());
  }

  function leave() {
    generation++;
    starting = false;
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
    reconnectAttempt = 0;
    joinId = null;
    roomCode = null;
    selfId = null;
    const old = peer;
    peer = null;
    for (const c of links.values()) c.close();
    links.clear();
    old?.destroy();
    // 接続を閉じた後に知らせる（閉じたときの通知で表示が上書きされないように）
    emit('leave');
    status('idle');
  }

  // asHost が false のときは code（招待コード）のルームへ参加する
  async function start(asHost, code) {
    if (starting || peer) return;
    leave();
    host = asHost;
    // 手入力のコードは小文字や前後の空白がありうる。ホストの ID は大文字のコードで作るため、
    // そのままつなぐと見つからない。形が合わないコードも、接続を始める前に need-code で返す
    const joinCode = host ? null : normalizeRoomCode(code);
    if (!host && !joinCode) return status('need-code');
    joinId = host ? null : idPrefix + joinCode;
    const current = ++generation;
    starting = true;
    status('preparing');
    let retries = 0;
    const createPeer = async () => {
      const code = host ? createRoomCode() : null;
      let p;
      try {
        p = await transport.createPeer(host ? idPrefix + code : undefined);
      } catch {
        if (current === generation) {
          leave();
          status('load-failed');
        }
        return;
      }
      if (current !== generation) return p.destroy?.();
      peer = p;
      p.on('open', () => {
        if (peer !== p) return;
        starting = false;
        selfId = p.id;
        if (host || linkSet.anyOpen()) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
          reconnectAttempt = 0;
        }
        if (host) {
          const reopened = roomCode === code;
          roomCode = code;
          if (!reopened || !linkSet.anyOpen()) status('hosting', { code });
        } else if (!links.size) {
          status('joining');
          attach(connectToHost(p));
        }
      });
      p.on('call', (c) => {
        if (peer !== p) return c.close();
        emit('call', c, p);
      });
      p.on('connection', (c) => {
        if (peer !== p || !host) c.close();
        else if (c.metadata?.protocol !== protocol) refuse(c, { type: 'protocol-error', version: protocol });
        else attach(c);
      });
      p.on('disconnected', () => {
        if (peer !== p) return;
        // 開く前に閉じたルームは、error で片付ける
        if (!host || roomCode) scheduleReconnect();
      });
      p.on('error', (e) => {
        if (peer !== p) return;
        if (host && e.type === 'unavailable-id' && starting && retries++ < hostIdRetries) {
          peer = null;
          p.destroy();
          void createPeer();
          return;
        }
        // 開いた後のエラーはシグナリングの切断か相手ごとの失敗で、ルームは続けられる
        if (host && roomCode && !p.destroyed) return;
        if (!host && !p.destroyed) {
          for (const c of links.values()) if (!c.open) c.close();
          scheduleReconnect();
        } else {
          leave();
          status('error', { type: e.type });
        }
      });
    };
    await createPeer();
  }

  return {
    start,
    leave,
    attach,
    publishMembers,
    send: linkSet.send,
    broadcast: linkSet.broadcast,
    links,
    openIds: linkSet.openIds,
    anyOpen: linkSet.anyOpen,
    get peer() {
      return peer;
    },
    get selfId() {
      return selfId;
    },
    get isHost() {
      return host;
    },
    get isStarting() {
      return starting;
    },
    get isActive() {
      return starting || !!peer;
    },
    get roomCode() {
      return roomCode;
    }
  };
}
