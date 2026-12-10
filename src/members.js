// ルームの参加者の一覧（自分を除く）。ホストから届いた一覧と比べ、入退室を知らせる。
// 接続した直後に届く最初の一覧では、すでにいる参加者を「参加」として知らせない
export function createMemberList({ max = 7, maxIdLength = 80, onJoin, onLeave, onChange } = {}) {
  const members = new Set();
  let known = false;
  function update(ids, selfId) {
    const next = new Set(
      (Array.isArray(ids) ? ids : [])
        .filter((id) => typeof id === 'string' && id.length <= maxIdLength && id !== selfId)
        .slice(0, max)
    );
    const left = [...members].filter((id) => !next.has(id));
    const joined = known ? [...next].filter((id) => !members.has(id)) : [];
    members.clear();
    for (const id of next) members.add(id);
    known = true;
    for (const id of left) onLeave?.(id);
    for (const id of joined) onJoin?.(id);
    onChange?.(members);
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
