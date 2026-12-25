import assert from 'node:assert/strict';
import test from 'node:test';
import { createLinks, createSequenceFilter, reconnectDelay } from '../src/links.js';
import { createRoomCode, inviteUrl, normalizeRoomCode, parseInviteHash } from '../src/room-code.js';

test('room codes use the unambiguous alphabet', () => {
  const code = createRoomCode(() => Uint8Array.from([0, 1, 8, 14, 31, 32, 63, 255]));
  assert.equal(code, 'ABJQ9A99');
  assert.equal(normalizeRoomCode(' abjq9a99 '), 'ABJQ9A99');
  assert.equal(normalizeRoomCode('ABCDEFGI'), null);
  assert.equal(parseInviteHash('#join=ABJQ9A99'), 'ABJQ9A99');
  assert.equal(parseInviteHash('#join=abc'), null);
});

test('reconnect delay doubles up to the cap', () => {
  assert.deepEqual([0, 1, 4, 5, 9].map((n) => reconnectDelay(n)), [1000, 2000, 16000, 30000, 30000]);
});

test('sequence filter drops old and duplicate states across wraparound', () => {
  const f = createSequenceFilter();
  assert.equal(f.accept('a', 0xfffffffe), true);
  assert.equal(f.accept('a', 0xfffffffe), false);
  assert.equal(f.accept('a', 1), true);
  assert.equal(f.accept('a', 0xffffffff), false);
  assert.equal(f.accept('b', -1), false);
});

test('broadcast skips the sender and congested links for droppable messages', () => {
  const sent = [];
  const conn = (peer, extra = {}) => ({ peer, open: true, bufferSize: 0, send: (m) => sent.push([peer, m]), ...extra });
  const l = createLinks({ droppable: (m) => m.type === 'state' });
  l.links.set('a', conn('a'));
  l.links.set('b', conn('b', { bufferSize: 20 }));
  l.links.set('c', conn('c'));
  l.broadcast({ type: 'state' }, 'c');
  l.broadcast({ type: 'chat' });
  assert.deepEqual(sent.map(([p, m]) => p + m.type), ['astate', 'achat', 'bchat', 'cchat']);
  assert.deepEqual(l.openIds(), ['a', 'b', 'c']);
});

test('invite links round-trip, and hand-typed codes are forgiven', () => {
  const url = inviteUrl({ origin: 'https://example.com', pathname: '/room' }, 'abjq-9a99');
  assert.equal(url, 'https://example.com/room#join=ABJQ9A99');
  assert.equal(parseInviteHash(new URL(url).hash), 'ABJQ9A99');
  assert.equal(parseInviteHash('#join=abjq9a99'), 'ABJQ9A99');
  assert.equal(parseInviteHash('#foo=1&join=ABJQ9A99'), 'ABJQ9A99');
  assert.equal(parseInviteHash('#join=ABCDEFGI'), null); // I は使わない文字
  assert.equal(normalizeRoomCode(' abjq 9a99 '), 'ABJQ9A99');
  assert.throws(() => inviteUrl({ origin: 'https://example.com', pathname: '/room' }, 'nope'), RangeError);
});

test('reconnect delay survives malformed attempts', () => {
  assert.equal(reconnectDelay(NaN), 1000);
  assert.equal(reconnectDelay(-3), 1000);
  assert.equal(reconnectDelay(1.9), 2000);
  assert.equal(reconnectDelay(Infinity), 1000);
});

test('broadcast reports encode failures instead of throwing', () => {
  const errors = [];
  const l = createLinks({
    encode: () => {
      throw Error('cannot encode');
    },
    onError: (e) => errors.push(e.message)
  });
  l.links.set('a', { peer: 'a', open: true, bufferSize: 0, send() {} });
  l.broadcast({ type: 'chat' });
  assert.deepEqual(errors, ['cannot encode']);
});
