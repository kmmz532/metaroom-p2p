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
