// 大きなデータを一定の大きさに分けて送受信する。受信側は一定量ごとに受信確認（ack）を返し、
// 送信側は確認を待ちながら送るため、位置などのほかの通信を妨げない。
// メッセージは <prefix>-begin、<prefix>-chunk、<prefix>-chunk-ack の3種類
export const CHUNK_SIZE = 16 * 1024;
// 受信確認は 4 個ごとに返す。送信側は確認を待たずに 8 個まで送る。
// 8 個ごとに確認を返す古い受信側とも、互いに待ち続けないようにするため
const ACK_EVERY = 4;
const YIELD_EVERY = 8;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 受信確認を送信の進み具合に反映する。範囲外の値は無視する
export function acknowledge(job, offset, max) {
  if (Number.isSafeInteger(offset) && offset >= job.acked && offset <= max) job.acked = offset;
}

// connection に bytes を送る。job.acked は acknowledge で更新する。active() が false になると途中でやめる。
// 送れなかったとき・確認が途絶えたときは例外を投げる
export async function sendChunks({
  connection,
  send,
  prefix,
  base,
  bytes,
  begin = {},
  job,
  active,
  chunkSize = CHUNK_SIZE,
  windowChunks = 8,
  bufferLimit = 64 * 1024,
  timeout = 30000,
  onProgress
}) {
  // 空のデータは受信側で完了にならない（chunk が1つも来ない）ため、開始前に失敗させる。
  // chunkSize などが 0 以下だと送信ループが進まない
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) throw RangeError('送るデータが空です');
  if (!Number.isSafeInteger(chunkSize) || chunkSize <= 0) throw RangeError('chunkSize が不正です');
  if (!Number.isSafeInteger(windowChunks) || windowChunks <= 0) throw RangeError('windowChunks が不正です');
  if (!Number.isFinite(timeout) || timeout <= 0) throw RangeError('timeout が不正です');
  if (!active()) return false;
  if (!send(connection, { ...base, ...begin, type: prefix + '-begin', size: bytes.length }))
    throw Error('転送開始失敗');
  const waitUntil = async (busy, message) => {
    const deadline = performance.now() + timeout;
    while (active() && busy()) {
      if (performance.now() > deadline) throw Error(message);
      await sleep(20);
    }
  };
  let lastProgress = 0;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    await waitUntil(() => offset - job.acked >= chunkSize * windowChunks, '受信確認が途絶えました');
    await waitUntil(
      () => connection.bufferSize > 2 || (connection.dataChannel?.bufferedAmount || 0) > bufferLimit,
      '送信バッファが解放されませんでした'
    );
    if (!active()) return false;
    const chunk = bytes.slice(offset, offset + chunkSize);
    if (!send(connection, { ...base, type: prefix + '-chunk', offset, bytes: chunk.buffer })) throw Error('チャンク送信失敗');
    if (offset % (chunkSize * YIELD_EVERY) === 0) await sleep(0);
    const now = performance.now();
    if (now - lastProgress > 250 || offset + chunk.length === bytes.length) {
      lastProgress = now;
      onProgress?.(job.acked / bytes.length);
    }
  }
  await waitUntil(() => job.acked < bytes.length, '最終チャンクの受信確認がありません');
  return active();
}

// 受信中のデータ。key は送信者とデータの組（例: <ID>:<ハッシュ>）
export function createChunkReceiver({ chunkSize = CHUNK_SIZE, maxTotal = Infinity, timeout = 60000, onTimeout } = {}) {
  if (!Number.isSafeInteger(chunkSize) || chunkSize <= 0) throw RangeError('chunkSize が不正です');
  if (!(maxTotal === Infinity || (Number.isSafeInteger(maxTotal) && maxTotal >= 0)))
    throw RangeError('maxTotal が不正です');
  if (!Number.isFinite(timeout) || timeout <= 0) throw RangeError('timeout が不正です');
  const transfers = new Map();
  const refresh = (key, t) => {
    clearTimeout(t.timer);
    t.timer = setTimeout(() => {
      if (transfers.get(key) !== t) return;
      transfers.delete(key);
      onTimeout?.(t);
    }, timeout);
    t.timer.unref?.(); // Node では受信待ちだけでプロセスを生かし続けない（ブラウザでは何もしない）
  };
  const total = () => [...transfers.values()].reduce((n, t) => n + t.bytes.length, 0);
  return {
    has: (key) => transfers.has(key),
    // 受信を始める。'ok'、'duplicate'（受信中）、'full'（同時に受け取れる量を超える）、
    // 'invalid'（size が正の整数でない）のいずれかを返す。size は相手から届く値なので、
    // NaN や負数をそのまま受けると上限確認をすり抜けて受信中のまま残る
    begin(key, size, meta = {}) {
      if (!Number.isSafeInteger(size) || size <= 0) return 'invalid';
      if (transfers.has(key)) return 'duplicate';
      if (total() + size > maxTotal) return 'full';
      const t = { ...meta, bytes: new Uint8Array(size), offset: 0 };
      transfers.set(key, t);
      refresh(key, t);
      return 'ok';
    },
    // 1つ分を受け取る。順番や大きさが合わなければ null。
    // ack は受信確認を返すべきか、done はすべて届いたか
    chunk(key, offset, data) {
      const t = transfers.get(key);
      if (ArrayBuffer.isView(data)) data = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
      if (!t || !(data instanceof ArrayBuffer) || offset !== t.offset) return null;
      if (data.byteLength !== Math.min(chunkSize, t.bytes.length - t.offset)) return null;
      t.bytes.set(new Uint8Array(data), t.offset);
      t.offset += data.byteLength;
      const done = t.offset === t.bytes.length;
      if (done) {
        clearTimeout(t.timer);
        transfers.delete(key);
      } else refresh(key, t);
      return { transfer: t, done, ack: done || t.offset % (chunkSize * ACK_EVERY) === 0 };
    },
    // 送信者の受信中のデータを捨てる
    clear(match) {
      for (const [key, t] of transfers)
        if (match(t, key)) {
          clearTimeout(t.timer);
          transfers.delete(key);
        }
    }
  };
}
