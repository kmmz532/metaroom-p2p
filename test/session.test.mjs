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
