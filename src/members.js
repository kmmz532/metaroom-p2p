// ルームの参加者の一覧（自分を除く）。ホストから届いた一覧と比べ、入退室を知らせる。
// 接続した直後に届く最初の一覧では、すでにいる参加者を「参加」として知らせない
export function createMemberList({ max = 7, maxIdLength = 80, onJoin, onLeave, onChange } = {}) {
  if (!Number.isSafeInteger(max) || max < 0) throw RangeError('max は 0 以上の整数にしてください');
  if (!Number.isSafeInteger(maxIdLength) || maxIdLength <= 0)
    throw RangeError('maxIdLength は正の整数にしてください');
  const members = new Set();
  let known = false;
  function update(ids, selfId) {
    // 重複を先に除いてから上限で切る。先に切ると、同じ ID の重複が枠を食って
    // 後ろの参加者が一覧から落ちる。空文字の ID も参加者ではない
    const next = new Set();
    for (const id of Array.isArray(ids) ? ids : []) {
      if (next.size >= max) break;
      if (typeof id === 'string' && id.length > 0 && id.length <= maxIdLength && id !== selfId) next.add(id);
    }
    const left = [...members].filter((id) => !next.has(id));
    const joined = known ? [...next].filter((id) => !members.has(id)) : [];
    members.clear();
    for (const id of next) members.add(id);
    known = true;
    for (const id of left) onLeave?.(id);
    for (const id of joined) onJoin?.(id);
    // 受け取った側が書き換えても内部の一覧に影響しないよう、写しを渡す
    onChange?.(new Set(members));
  }
  return {
    update,
    has: (id) => members.has(id),
    get size() {
      return members.size;
    },
    [Symbol.iterator]: () => members.values(),
    reset() {
      members.clear();
      known = false;
    }
  };
}
