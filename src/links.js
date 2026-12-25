// 再接続までの待ち時間。1 秒から倍々に延ばし、30 秒で打ち止めにする
export function reconnectDelay(attempt, { base = 1000, max = 30000 } = {}) {
  // NaN が入ると待ち時間が NaN になり、再接続が間隔なしで回り続ける
  const n = Number.isFinite(attempt) ? Math.max(0, Math.floor(attempt)) : 0;
  const from = Number.isFinite(base) && base > 0 ? base : 1000;
  const cap = Number.isFinite(max) && max > 0 ? max : 30000;
  return Math.min(cap, from * 2 ** Math.min(n, 5));
}

// 送信者ごとの通し番号を確かめ、古い・重複した状態を捨てる（32 bit で一周する番号に対応）
export function createSequenceFilter() {
  const last = new Map();
  return {
    accept(sender, seq) {
      if (typeof sender !== 'string' || !Number.isInteger(seq) || seq < 0 || seq > 0xffffffff) return false;
      const prev = last.get(sender);
      if (prev === seq) return false;
      if (prev !== undefined && (seq - prev) >>> 0 >= 0x80000000) return false;
      last.set(sender, seq);
      return true;
    },
    forget: (sender) => last.delete(sender),
    clear: () => last.clear()
  };
}

// 送信待ちが多い接続か（PeerJS の DataConnection を想定）
export function isCongested(connection, { messages = 8, bytes = 512 * 1024 } = {}) {
  if (!connection) return false;
  return connection.bufferSize > messages || (connection.dataChannel?.bufferedAmount || 0) > bytes;
}

// 接続の一覧と送信。encode は送る前の変換（null を返すと送らない）
export function createLinks({ encode = (message) => message, droppable = () => false, onError } = {}) {
  const links = new Map();
  function send(connection, message) {
    if (!connection?.open) return false;
    try {
      const payload = encode(message);
      if (!payload) return false;
      connection.send(payload);
      return true;
    } catch (error) {
      onError?.(error);
      return false;
    }
  }
  // droppable な通知（位置など、次の送信で上書きされるもの）は、混雑した接続へは送らない
  function broadcast(message, except) {
    let payload;
    let skipBusy;
    try {
      payload = encode(message);
      if (!payload) return;
      skipBusy = droppable(message);
    } catch (error) {
      onError?.(error); // send と同じく、変換の失敗で呼び出し側を落とさない
      return;
    }
    for (const [id, connection] of links) {
      if (id === except || !connection.open || (skipBusy && isCongested(connection))) continue;
      try {
        connection.send(payload);
      } catch (error) {
        onError?.(error);
      }
    }
  }
  return {
    links,
    send,
    broadcast,
    openIds: () => [...links.values()].filter((c) => c.open).map((c) => c.peer),
    anyOpen: () => [...links.values()].some((c) => c.open)
  };
}
