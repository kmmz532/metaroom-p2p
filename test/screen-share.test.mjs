import assert from 'node:assert/strict';
import test from 'node:test';
import { createScreenShare } from '../src/screen-share.js';

const fakeCall = (peer, metadata) => {
  const h = {};
  return { peer, metadata, closed: false, on: (e, f) => (h[e] = f), fire: (e, v) => h[e]?.(v), close() { this.closed = true; h.close?.(); }, answer() { this.answered = true; } };
};

test('sharing calls every member, and stopping closes the calls', () => {
  const calls = [];
  const peer = { open: true, call: (id) => { const c = fakeCall(id); calls.push(c); return c; } };
  const share = createScreenShare({ peer: () => peer, isMember: () => true, onStream() {} });
  share.share({}, ['a', 'b']);
  share.call('a');
  assert.deepEqual(calls.map((c) => c.peer), ['a', 'b']);
  share.share(null);
  assert.ok(calls.every((c) => c.closed));
});

test('incoming screens from members are answered and reported', () => {
  const peer = { open: true };
  const log = [];
  const share = createScreenShare({ peer: () => peer, isMember: (id) => id === 'a', onStream: (s, id) => log.push([s, id]) });
  const c = fakeCall('a', { kind: 'screen' });
  share.receive(c, peer);
  assert.equal(c.answered, true);
  c.fire('stream', 'S');
  share.close('a');
  assert.deepEqual(log, [['S', 'a'], [null, 'a']]);
  const other = fakeCall('a', { kind: 'other' });
  share.receive(other, peer);
  assert.equal(other.closed, true);
});

test('a delayed incoming call cancelled by close is never answered', async () => {
  const peer = { open: true };
  let member = false;
  const share = createScreenShare({ peer: () => peer, isMember: () => member, onStream() {}, acceptDelay: 10 });
  const c = fakeCall('a', { kind: 'screen' });
  share.receive(c, peer); // 一覧が届く前なので待つ
  share.close('a'); // 待っている間に退出した
  member = true; // その後同名で戻ってきても、古い着信は受けない
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(c.answered, undefined);
  assert.equal(c.closed, true);
});

test('close for someone never received does not report a stream ending', () => {
  const log = [];
  const share = createScreenShare({ peer: () => ({ open: true }), isMember: () => true, onStream: (s, id) => log.push([s, id]) });
  share.close('nobody');
  share.closeAll();
  assert.deepEqual(log, []);
});

test('one failed outgoing call does not stop sharing to the rest', () => {
  const calls = [];
  const peer = {
    open: true,
    call: (id) => {
      if (id === 'a') throw Error('gone');
      const c = fakeCall(id);
      calls.push(c);
      return c;
    }
  };
  const share = createScreenShare({ peer: () => peer, isMember: () => true, onStream() {} });
  share.share({}, ['a', 'b']);
  assert.deepEqual(calls.map((c) => c.peer), ['b']);
});
