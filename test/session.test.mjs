import assert from 'node:assert/strict';
import test from 'node:test';
import { createStarSession } from '../src/session.js';

// メモリー上でつながる偽の通信方式
function memoryTransport() {
  const peers = new Map();
  const handlers = () => ({});
  const emitter = (o) => {
    o.h = handlers();
    o.on = (ev, fn) => ((o.h[ev] ??= []).push(fn), o);
    o.fire = (ev, ...a) => o.h[ev]?.forEach((fn) => fn(...a));
    return o;
  };
  let n = 0;
  return {
    peers,
    async createPeer(id = 'guest-' + ++n) {
      const p = emitter({ id, open: false, destroyed: false, disconnected: false });
      p.destroy = () => {
        p.destroyed = true;
        peers.delete(id);
      };
      p.connect = (to, { metadata }) => {
        const a = emitter({ peer: to, open: false, metadata, sent: [] });
        const b = emitter({ peer: id, open: false, metadata, sent: [] });
        for (const c of [a, b]) c.peerConnection = Object.assign(new EventTarget(), { connectionState: 'connected' });
        a.send = (m) => queueMicrotask(() => b.fire('data', m));
        b.send = (m) => queueMicrotask(() => a.fire('data', m));
        a.close = () => { if (a.closed) return; a.closed = b.closed = true; a.open = b.open = false; a.fire('close'); b.fire('close'); };
        b.close = a.close;
        setTimeout(() => {
          peers.get(to)?.fire('connection', b);
          setTimeout(() => {
            a.open = b.open = true;
            b.fire('open');
            a.fire('open');
          });
        });
        return a;
      };
      peers.set(id, p);
      setTimeout(() => {
        p.open = true;
        p.fire('open');
      });
      return p;
    }
  };
}
const tick = () => new Promise((r) => setTimeout(r, 60));

test('a guest joins the host, receives members and messages, and the host sees the leave', async () => {
  const transport = memoryTransport();
  const log = { host: [], guest: [] };
  const make = (who) =>
    createStarSession({
      transport,
      protocol: 1,
      idPrefix: 'room-',
      events: {
        status: (kind, d) => log[who].push(kind + (d?.code ? ':code' : '')),
        members: (ids) => log[who].push('members:' + ids.length),
        message: (c, m) => log[who].push('msg:' + m.type)
      }
    });
  const host = make('host');
  await host.start(true);
  await tick();
  assert.match(host.roomCode, /^[A-HJ-NP-Z2-9]{8}$/);
  const guest = make('guest');
  await guest.start(false, host.roomCode);
  await tick();
  assert.deepEqual(host.openIds().length, 1);
  guest.broadcast({ type: 'chat' });
  await tick();
  assert.ok(log.host.includes('msg:chat'));
  assert.ok(log.guest.includes('members:2'));
  guest.leave();
  await tick();
  assert.equal(host.openIds().length, 0);
  assert.equal(log.host.at(-1), 'members:1');
});

test('a guest with another protocol is refused', async () => {
  const transport = memoryTransport();
  const host = createStarSession({ transport, protocol: 2, idPrefix: 'room-' });
  await host.start(true);
  await tick();
  const statuses = [];
  const guest = createStarSession({ transport, protocol: 1, idPrefix: 'room-', events: { status: (k) => statuses.push(k) } });
  await guest.start(false, host.roomCode);
  await tick();
  assert.ok(statuses.includes('protocol'));
  assert.equal(guest.isActive, false);
});

test('joining without a code asks for one', async () => {
  const statuses = [];
  const s = createStarSession({ transport: memoryTransport(), protocol: 1, events: { status: (k) => statuses.push(k) } });
  await s.start(false, null);
  assert.equal(statuses.at(-1), 'need-code');
});

// PeerJS と同じく、サーバーとの接続が切れると error の後に disconnected を出し、id を空にする
function dropSignal(p) {
  const id = p.id;
  p.fire('error', { type: 'network' });
  p.open = false;
  p.disconnected = true;
  p.id = null;
  p.reconnects = 0;
  p.reconnect = () => {
    p.reconnects++;
    p.disconnected = false;
    if (p.reconnects < 2) {
      p.fire('error', { type: 'network' });
      p.disconnected = true;
      p.fire('disconnected');
      return;
    }
    p.id = id;
    p.open = true;
    p.fire('open');
  };
  p.fire('disconnected');
}

test('losing the signaling server keeps the room and retries until it is back', async () => {
  const transport = memoryTransport();
  const log = { host: [], guest: [] };
  const make = (who) =>
    createStarSession({
      transport,
      protocol: 1,
      idPrefix: 'room-',
      events: { status: (k) => log[who].push(k), message: (c, m) => log[who].push('msg:' + m.type) }
    });
  const host = make('host');
  await host.start(true);
  await tick();
  const guest = make('guest');
  await guest.start(false, host.roomCode);
  await tick();
  const id = host.selfId;
  const guestId = guest.selfId;
  log.host.length = log.guest.length = 0;
  dropSignal(host.peer);
  dropSignal(guest.peer);
  assert.equal(host.selfId, id);
  assert.equal(guest.selfId, guestId);
  host.broadcast({ type: 'a' });
  guest.broadcast({ type: 'b' });
  await new Promise((r) => setTimeout(r, 3600));
  assert.equal(host.peer.open, true);
  assert.equal(guest.peer.open, true);
  assert.equal(host.openIds().length, 1);
  assert.deepEqual(log, { host: ['msg:b'], guest: ['msg:a'] });
  host.leave();
  guest.leave();
  assert.equal(host.selfId, null);
});

test('a returning guest replaces the link the host still believes is open', async () => {
  const transport = memoryTransport();
  const host = createStarSession({ transport, protocol: 1, idPrefix: 'room-' });
  await host.start(true);
  await tick();
  const p = await transport.createPeer('same');
  p.connect(host.selfId, { metadata: { protocol: 1 } });
  await tick();
  const old = host.links.get('same');
  p.connect(host.selfId, { metadata: { protocol: 1 } });
  await tick();
  assert.equal(old.closed, true);
  assert.deepEqual(host.openIds(), ['same']);
  host.leave();
});

test('a peer that vanishes without closing is dropped once the connection has failed', async () => {
  const transport = memoryTransport();
  const closed = [];
  const make = (who) =>
    createStarSession({ transport, protocol: 1, idPrefix: 'room-', events: { close: () => closed.push(who) } });
  const change = (session, state) => {
    const pc = [...session.links.values()][0].peerConnection;
    pc.connectionState = state;
    pc.dispatchEvent(new Event('connectionstatechange'));
  };
  const host = make('host');
  await host.start(true);
  await tick();
  const guest = make('guest');
  await guest.start(false, host.roomCode);
  await tick();
  // 一時的な途切れは、戻ることがあるため閉じない
  change(guest, 'disconnected');
  assert.equal(guest.anyOpen(), true);
  change(guest, 'failed');
  assert.equal(guest.anyOpen(), false);
  assert.ok(closed.includes('guest'));
  guest.leave();
  host.leave();
});

test('a connection that stays interrupted is dropped after the grace period, a recovered one is kept', async () => {
  const transport = memoryTransport();
  const host = createStarSession({ transport, protocol: 1, idPrefix: 'room-' });
  await host.start(true);
  await tick();
  const guest = createStarSession({ transport, protocol: 1, idPrefix: 'room-', disconnectGrace: 100 });
  await guest.start(false, host.roomCode);
  await tick();
  const change = (state) => {
    const pc = [...guest.links.values()][0].peerConnection;
    pc.connectionState = state;
    pc.dispatchEvent(new Event('connectionstatechange'));
  };
  change('disconnected');
  change('connected');
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(guest.anyOpen(), true);
  const [link] = guest.links.values();
  change('disconnected');
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(link.closed, true);
  guest.leave();
  host.leave();
});

test('a guest that could not reach the server can try again', async () => {
  const transport = memoryTransport();
  const statuses = [];
  const create = transport.createPeer;
  transport.createPeer = async () => {
    const p = await create();
    p.fire = () => {};
    setTimeout(() => {
      p.h.error.forEach((fn) => fn({ type: 'network' }));
      p.destroy();
    });
    return p;
  };
  const guest = createStarSession({ transport, protocol: 1, events: { status: (k) => statuses.push(k) } });
  await guest.start(false, 'ABCD2345');
  await new Promise((r) => setTimeout(r, 1300));
  assert.equal(statuses.at(-1), 'rejoin');
  assert.equal(guest.isActive, false);
});

test('a guest can join with a lowercase code, and a malformed code asks for one', async () => {
  const transport = memoryTransport();
  const host = createStarSession({ transport, protocol: 1, idPrefix: 'room-' });
  await host.start(true);
  await tick();
  const guest = createStarSession({ transport, protocol: 1, idPrefix: 'room-' });
  await guest.start(false, ' ' + host.roomCode.toLowerCase() + ' ');
  await tick();
  assert.equal(host.openIds().length, 1);
  guest.leave();
  host.leave();

  const statuses = [];
  const bad = createStarSession({ transport, protocol: 1, events: { status: (k) => statuses.push(k) } });
  await bad.start(false, 'ABCDEFGI'); // I はコードに使わない文字
  assert.equal(statuses.at(-1), 'need-code');
  assert.equal(bad.isActive, false);
});

test('undecodable data is dropped instead of breaking the receiver', async () => {
  const transport = memoryTransport();
  const received = [];
  const host = createStarSession({
    transport,
    protocol: 1,
    idPrefix: 'room-',
    decode: (m) => {
      const text = new TextDecoder().decode(m);
      if (text === 'broken') throw Error('broken');
      return JSON.parse(text);
    },
    events: { message: (c, m) => received.push(m.type) }
  });
  await host.start(true);
  await tick();
  const guest = createStarSession({ transport, protocol: 1, idPrefix: 'room-' });
  await guest.start(false, host.roomCode);
  await tick();
  const link = [...guest.links.values()][0];
  link.send(new TextEncoder().encode('broken').buffer);
  link.send(new TextEncoder().encode(JSON.stringify({ type: 'chat' })).buffer);
  await tick();
  assert.deepEqual(received, ['chat']);
  guest.leave();
  host.leave();
});

test('a guest beyond the limit is told the room is full and does not keep retrying', async () => {
  const transport = memoryTransport();
  const log = [];
  const host = createStarSession({ transport, protocol: 1, idPrefix: 'room-', maxGuests: 1 });
  await host.start(true);
  await tick();
  const first = createStarSession({ transport, protocol: 1, idPrefix: 'room-' });
  await first.start(false, host.roomCode);
  await tick();
  const second = createStarSession({ transport, protocol: 1, idPrefix: 'room-', events: { status: (kind) => log.push(kind) } });
  await second.start(false, host.roomCode);
  await tick();
  assert.equal(log.at(-1), 'full');
  assert.equal(second.isActive, false);
  assert.deepEqual(host.openIds(), [first.selfId]);
  // 空きができれば参加できる
  first.leave();
  await tick();
  await second.start(false, host.roomCode);
  await tick();
  assert.deepEqual(host.openIds(), [second.selfId]);
  second.leave();
  host.leave();
});
