import assert from 'node:assert/strict';
import test from 'node:test';
import { SharedLocks } from '../src/shared-locks.js';

const hostLocks = () => new SharedLocks({ broadcast: () => {}, sendHost: () => {}, isHost: () => true, self: () => 'host' });
const guestLocks = (sendHost) =>
  new SharedLocks({ broadcast: () => {}, sendHost, isHost: () => false, self: () => 'guest' });

test('an expired lease can be taken without waiting for tick', async () => {
  const locks = hostLocks();
  assert.equal(await locks.acquire('room.8.pc'), true);
  locks.locks.get('room.8.pc').until = 0;
  assert.equal(locks.owner('room.8.pc'), null);
  assert.equal(locks.request('room.8.pc', 'guest'), true);
  assert.equal(locks.owner('room.8.pc'), 'guest');
});

test('initial does not hand an expired lease to a new guest', async () => {
  const locks = hostLocks();
  await locks.acquire('x');
  locks.locks.get('x').until = 0;
  const sent = [];
  locks.initial({ peer: 'guest', send: (m) => sent.push(m) });
  assert.deepEqual(sent, []);
});

test('concurrent acquires for one key share a single request', async () => {
  const sent = [];
  const locks = guestLocks((m) => sent.push(m));
  const first = locks.acquire('x');
  const second = locks.acquire('x');
  assert.equal(sent.length, 1);
  locks.receive({ peer: 'host', send() {} }, { type: 'lock-result', key: 'x', token: sent[0].token, ok: true });
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
});

test('releasing while waiting cancels the wait, and a late grant is released', async () => {
  const sent = [];
  const locks = guestLocks((m) => sent.push(m));
  const pending = locks.acquire('x');
  locks.release('x');
  assert.equal(await pending, false);
  const releases = () => sent.filter((m) => m.type === 'lock-release').length;
  assert.equal(releases(), 1);
  locks.receive({ peer: 'host', send() {} }, { type: 'lock-result', key: 'x', token: sent[0].token, ok: true });
  assert.equal(releases(), 2);
});

test('a send failure resolves the acquire as refused', async () => {
  const locks = guestLocks(() => {
    throw Error('not connected');
  });
  assert.equal(await locks.acquire('x'), false);
});
