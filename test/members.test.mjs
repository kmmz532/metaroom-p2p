import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemberList } from '../src/members.js';

test('the first list is quiet, later changes report joins and leaves', () => {
  const log = [];
  const list = createMemberList({ onJoin: (id) => log.push('+' + id), onLeave: (id) => log.push('-' + id) });
  list.update(['me', 'a', 'b'], 'me');
  assert.deepEqual(log, []);
  assert.equal(list.size, 2);
  list.update(['me', 'b', 'c', 42, 'x'.repeat(81)], 'me');
  assert.deepEqual(log, ['-a', '+c']);
  assert.deepEqual([...list], ['b', 'c']);
  list.reset();
  list.update(['d'], 'me');
  assert.deepEqual(log, ['-a', '+c']);
});

test('the list is capped', () => {
  const list = createMemberList({ max: 2 });
  list.update(['a', 'b', 'c'], 'me');
  assert.equal(list.size, 2);
});

test('duplicates do not consume the cap, and empty ids are ignored', () => {
  const list = createMemberList({ max: 2 });
  list.update(['a', 'a', 'a', '', 'b', 'c'], 'me');
  assert.deepEqual([...list], ['a', 'b']);
});

test('onChange receives a copy the caller cannot mutate the list through', () => {
  let received = null;
  const list = createMemberList({ onChange: (members) => (received = members) });
  list.update(['a'], 'me');
  received.add('intruder');
  received.delete('a');
  assert.deepEqual([...list], ['a']);
});

test('invalid member limits are rejected at construction', () => {
  for (const max of [-1, NaN, Infinity, 1.5, '2']) {
    assert.throws(() => createMemberList({ max }), RangeError);
  }
  for (const maxIdLength of [0, -1, NaN, Infinity, 1.5, '80']) {
    assert.throws(() => createMemberList({ maxIdLength }), RangeError);
  }
  assert.equal(createMemberList({ max: 0 }).size, 0);
  assert.equal(createMemberList({ maxIdLength: 1 }).size, 0);
});
