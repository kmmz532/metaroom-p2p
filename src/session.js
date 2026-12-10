import { createLinks, reconnectDelay } from './links.js';
import { createRoomCode } from './room-code.js';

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
// status の kind: preparing、hosting、joining、connected、reconnecting、rejoin、need-code、error、load-failed、protocol、idle
export function createStarSession({
  transport,
  protocol,
  idPrefix = 'metaroom-',
  maxGuests = 7,
  connectTimeout = 12000,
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

  const status = (kind, detail) => emit('status', kind, detail);

  function connectToHost(p) {
    return p.connect(joinId, { reliable: true, metadata: { protocol } });
  }

  function scheduleReconnect() {
    if (host || !peer || !joinId || reconnectTimer) return;
    const p = peer;
    status('reconnecting');
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (peer !== p || host) return;
      if (p.destroyed) return status('rejoin');
      if (p.disconnected) {
        try {
          p.reconnect();
        } catch {}
        return scheduleReconnect();
      }
      if (!p.open) return scheduleReconnect();
      if (!links.size) {
        try {
          attach(connectToHost(p));
        } catch {
          scheduleReconnect();
        }
      }
    }, reconnectDelay(reconnectAttempt++));
  }

  function publishMembers() {
    if (!peer?.open) return;
    const ids = [peer.id, ...linkSet.openIds()];
    emit('members', ids);
    linkSet.broadcast({ type: 'members', ids });
  }

  function attach(c) {
    if (links.size >= (host ? maxGuests : 1) || links.has(c.peer)) {
      c.close();
      return;
    }
    links.set(c.peer, c);
    const timer = setTimeout(() => {
      if (!c.open) c.close();
    }, connectTimeout);
    c.on('open', () => {
      if (links.get(c.peer) !== c) return c.close();
      clearTimeout(timer);
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
      reconnectAttempt = 0;
      status('connected', { links: links.size });
      if (host) publishMembers();
      emit('open', c);
    });
    c.on('data', (raw) => {
      if (links.get(c.peer) !== c) return;
      let m = raw;
      if (ArrayBuffer.isView(m)) m = m.buffer.slice(m.byteOffset, m.byteOffset + m.byteLength);
      if (m instanceof ArrayBuffer) m = decode(m);
      if (!m || typeof m !== 'object') return;
      if (m.type === 'protocol-error' && !host) {
        leave();
        status('protocol');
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
    if (!host && !code) return status('need-code');
    joinId = host ? null : idPrefix + code;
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
        if (host) {
          roomCode = code;
          status('hosting', { code });
        } else {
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
        else if (c.metadata?.protocol !== protocol) {
          c.on('open', () => {
            linkSet.send(c, { type: 'protocol-error', version: protocol });
            setTimeout(() => c.close(), 500);
          });
        } else attach(c);
      });
      p.on('disconnected', () => {
        if (peer !== p) return;
        if (host) {
          try {
            p.reconnect();
          } catch {}
        } else scheduleReconnect();
      });
      p.on('error', (e) => {
        if (peer !== p) return;
        if (host && e.type === 'unavailable-id' && starting && retries++ < hostIdRetries) {
          peer = null;
          p.destroy();
          void createPeer();
          return;
        }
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
      return peer?.open ? peer.id : null;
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
