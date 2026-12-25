import assert from 'node:assert/strict';
import test from 'node:test';
import { acknowledge, createChunkReceiver, sendChunks } from '../src/chunk-transfer.js';

test('chunks sent with acknowledgements arrive intact', async () => {
  const data = Uint8Array.from({ length: 100 }, (_, i) => i);
  const receiver = createChunkReceiver({ chunkSize: 8 });
  const job = { acked: 0 };
  let received = null;
  const connection = { bufferSize: 0 };
  const send = (_c, m) => {
    queueMicrotask(() => {
      if (m.type === 'x-begin') receiver.begin('k', m.size);
      if (m.type === 'x-chunk') {
        const r = receiver.chunk('k', m.offset, m.bytes);
        if (r?.ack) acknowledge(job, r.transfer.offset, 100);
        if (r?.done) received = r.transfer.bytes;
      }
    });
    return true;
  };
  const ok = await sendChunks({ connection, send, prefix: 'x', base: {}, bytes: data, job, active: () => true, chunkSize: 8, windowChunks: 16 });
  assert.equal(ok, true);
  assert.deepEqual([...received], [...data]);
});

test('out of order or oversized chunks are rejected, and totals are capped', () => {
  const r = createChunkReceiver({ chunkSize: 4, maxTotal: 10 });
  assert.equal(r.begin('a', 8), 'ok');
  assert.equal(r.begin('a', 8), 'duplicate');
  assert.equal(r.begin('b', 8), 'full');
  assert.equal(r.chunk('a', 4, new ArrayBuffer(4)), null);
  assert.equal(r.chunk('a', 0, new ArrayBuffer(3)), null);
  assert.equal(r.chunk('a', 0, new Uint8Array(4)).done, false);
  r.clear(() => true);
  assert.equal(r.has('a'), false);
});

test('acknowledge ignores values outside the range', () => {
  const job = { acked: 10 };
  acknowledge(job, 5, 100);
  acknowledge(job, 200, 100);
  acknowledge(job, 1.5, 100);
  assert.equal(job.acked, 10);
  acknowledge(job, 50, 100);
  assert.equal(job.acked, 50);
});

test('the default window never waits for an acknowledgement that will not come', async () => {
  const data = new Uint8Array(40);
  const receiver = createChunkReceiver({ chunkSize: 2 });
  const job = { acked: 0 };
  let done = false;
  const send = (_c, m) => {
    queueMicrotask(() => {
      if (m.type === 'x-begin') receiver.begin('k', m.size);
      if (m.type === 'x-chunk') {
        const r = receiver.chunk('k', m.offset, m.bytes);
        if (r?.ack) acknowledge(job, r.transfer.offset, 40);
        done ||= Boolean(r?.done);
      }
    });
    return true;
  };
  assert.equal(await sendChunks({ connection: { bufferSize: 0 }, send, prefix: 'x', base: {}, bytes: data, job, active: () => true, chunkSize: 2, timeout: 1000 }), true);
  assert.equal(done, true);
});

test('a begin with a malformed size is refused and consumes nothing', () => {
  const r = createChunkReceiver({ chunkSize: 4, maxTotal: 8 });
  for (const size of [NaN, -1, 0, 1.5, Infinity, '8', undefined]) {
    assert.equal(r.begin('k', size), 'invalid');
    assert.equal(r.has('k'), false);
  }
  // 上限は消費されていないので、正しい開始はそのまま受けられる
  assert.equal(r.begin('k', 8), 'ok');
  r.clear(() => true);
});

test('invalid transfer options fail before anything is sent', async () => {
  assert.throws(() => createChunkReceiver({ chunkSize: 0 }), RangeError);
  assert.throws(() => createChunkReceiver({ maxTotal: NaN }), RangeError);
  let sent = 0;
  const send = () => (sent++, true);
  const base = { connection: { bufferSize: 0 }, send, prefix: 'x', base: {}, job: { acked: 0 }, active: () => true };
  await assert.rejects(sendChunks({ ...base, bytes: new Uint8Array(0) }), RangeError);
  await assert.rejects(sendChunks({ ...base, bytes: new Uint8Array(4), chunkSize: 0 }), RangeError);
  await assert.rejects(sendChunks({ ...base, bytes: new Uint8Array(4), windowChunks: 0 }), RangeError);
  assert.equal(sent, 0);
});
