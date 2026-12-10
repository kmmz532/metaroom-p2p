// 画面共有。自分の画面（MediaStream）を参加者全員へ送り、ほかの参加者の画面を受け取る。
// peer() は現在の Peer（PeerJS の call と同じ形）、isMember(id) はルームの参加者かを返す。
// onStream(stream, id) は受け取った画面が届いたとき・終わったとき（stream が null）に呼ぶ
export function createScreenShare({ peer, isMember, onStream, kind = 'screen', acceptDelay = 1200 }) {
  const outgoing = new Map();
  const incoming = new Map();
  let stream = null;

  function closeMedia(map, id) {
    const call = map.get(id);
    map.delete(id);
    call?.close();
    if (map === incoming) onStream(null, id);
  }
  function bind(call, map) {
    map.set(call.peer, call);
    if (map === incoming)
      call.on('stream', (s) => {
        if (map.get(call.peer) === call) onStream(s, call.peer);
      });
    const end = () => {
      if (map.get(call.peer) !== call) return;
      map.delete(call.peer);
      if (map === incoming) onStream(null, call.peer);
    };
    call.on('close', end);
    call.on('error', () => {
      end();
      call.close();
    });
  }
  // 参加者へ自分の画面を送る（共有中で、まだ送っていない相手だけ）
  function call(id) {
    const p = peer();
    if (!stream || outgoing.has(id) || !p?.open || !isMember(id)) return;
    const c = p.call(id, stream, { metadata: { kind } });
    if (c) bind(c, outgoing);
  }
  // 着信を受ける。参加者の一覧が届く前の着信は、少し待ってから受ける
  function receive(c, from) {
    if (c.metadata?.kind !== kind) {
      c.close();
      return;
    }
    const accept = () => {
      if (peer() !== from || !isMember(c.peer) || incoming.has(c.peer)) {
        c.close();
        return;
      }
      bind(c, incoming);
      c.answer();
    };
    if (isMember(c.peer)) accept();
    else setTimeout(accept, acceptDelay);
  }
  return {
    call,
    receive,
    // 共有する画面を変える。null で共有をやめる
    share(next, members = []) {
      for (const id of [...outgoing.keys()]) closeMedia(outgoing, id);
      stream = next;
      if (next) for (const id of members) call(id);
    },
    // 参加者との画面共有を閉じる（退出したとき）
    close(id) {
      closeMedia(outgoing, id);
      closeMedia(incoming, id);
    },
    closeAll() {
      for (const id of [...outgoing.keys()]) closeMedia(outgoing, id);
      for (const id of [...incoming.keys()]) closeMedia(incoming, id);
      stream = null;
    }
  };
}
