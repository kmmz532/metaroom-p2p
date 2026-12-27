# @metaroom/p2p
参加者同士で状態を共有するための部品。[metaroom](https://github.com/kmmz532/metaroom) の一部として作成しているが、metaroom がなくても使用できる。通信の手段は外から渡すため、PeerJS 以外の方式にも差し替えられる。このパッケージ自体は PeerJS に依存しない。

| ファイル | 内容 |
| --- | --- |
| `session.js` | ホスト1人に参加者が接続する星形のルーム（`createStarSession`）と、PeerJS を使用する通信方式（`peerJsTransport`）。接続の開始・切断・再接続、通信の版の確認、参加者の一覧の配信を行う |
| `members.js` | 参加者の一覧（`createMemberList`）。前回の一覧と比べて入退室を通知する |
| `links.js` | 接続の一覧と送信（`createLinks`）、受信する状態の順序確認（`createSequenceFilter`）、再接続までの待ち時間（`reconnectDelay`） |
| `room-code.js` | 招待コードの作成と確認、招待リンクの作成と読み取り |
| `chunk-transfer.js` | 大きなデータの分割送信（`sendChunks`）と受信（`createChunkReceiver`）。受信確認を待ちながら送るため、ほかの通信を妨げない |
| `state-sync.js` | 共有状態の同期。ホストが正となり、参加者の変更はホストが確認してから反映する |
| `screen-share.js` | 画面共有（`createScreenShare`）。自分の画面を参加者全員へ送り、ほかの参加者の画面を受け取る |
| `shared-locks.js` | ホストが管理するロック（家具を同時に動かさないようにするなど） |

```js
import { createStarSession, peerJsTransport } from '@metaroom/p2p/session.js';

const session = createStarSession({
  transport: peerJsTransport({ load: () => import('peerjs') }),
  protocol: 1,
  idPrefix: 'my-room-',
  events: {
    status: (kind, detail) => console.log(kind, detail),
    message: (connection, message) => console.log(connection.peer, message),
    members: (ids) => console.log(ids)
  }
});
await session.start(true); // ルームを作成する。参加する場合は session.start(false, 招待コード)
```

`events.status` には、`preparing`・`hosting`・`joining`・`connected`・`reconnecting`・`rejoin`・`need-code`・`error`・`load-failed`・`protocol`・`full`・`idle` のいずれかを渡す。参加者の上限は `maxGuests`（Hostを除く人数、既定は7）で指定し、満員のルームに参加した側へは `full` を渡して退出させる。画面に表示する文言は利用する側で用意する。

## 使い方

### 招待コードと参加者一覧

```js
import { inviteUrl, normalizeRoomCode, parseInviteHash } from '@metaroom/p2p/room-code.js';
import { createMemberList } from '@metaroom/p2p/members.js';

const url = inviteUrl(location, session.roomCode); // https://…/room#join=ABJQ9A99
const code = parseInviteHash(location.hash) ?? normalizeRoomCode(input.value); // 手入力は小文字・空白・ハイフン可

const members = createMemberList({
  onJoin: (id) => console.log(id, 'が参加'),
  onLeave: (id) => console.log(id, 'が退出')
});
// session の events.members で受けた一覧を渡す。最初の一覧では入室を知らせない
members.update(ids, session.selfId);
```

### 共有状態とロック

どちらもホストが正となり、参加者の変更はホストが確認してから全員に反映する。
`broadcast` は全員への送信（参加者側ではホストへの送信になる）、`send` は相手1人への送信。

```js
import { StateSync } from '@metaroom/p2p/state-sync.js';
import { SharedLocks } from '@metaroom/p2p/shared-locks.js';

const sync = new StateSync({
  broadcast: (m) => session.broadcast(m),
  send: (connection, m) => session.send(connection, m),
  isHost: () => session.isHost,
  isConnected: () => session.anyOpen()
});
sync.register('door-open', {
  read: () => door.open,
  apply: (value) => { door.open = value; },
  validate: (value) => typeof value === 'boolean'
  // オブジェクトの値は equal も渡す（既定は Object.is のため、毎回新しいオブジェクトだと毎回変更扱いになる）
});

const locks = new SharedLocks({
  broadcast: (m) => session.broadcast(m),
  sendHost: (m) => session.broadcast(m), // 参加者の接続先はホストだけ
  isHost: () => session.isHost,
  self: () => session.selfId
});
if (await locks.acquire('room.8.pc')) { /* 家具を動かす */ locks.release('room.8.pc'); }
```

接続まわりでは次を呼ぶ。メッセージの振り分けは、どちらも処理したら `true` を返す。

- 参加者が接続したとき（ホスト側）: `sync.initial(connection)` と `locks.initial(connection)`
- メッセージを受けたとき: `sync.receive(message, connection.peer, connection)` と `locks.receive(connection, message)`
- 定期的に: `sync.tick()`（変更の検出と送信）と `locks.tick()`（期限切れロックの解放）
- 参加者が退出したとき（ホスト側）: `locks.drop(id)`
- ルームを離れたとき: `sync.reset()` と `locks.reset()`

ロックのキーは小文字・数字・`.`・`:`・`-` の80文字まで。取得したロックは30秒で期限切れになるため、長く使う間は `locks.renew(key)` を呼ぶ。なお `locks.receive` と `locks.initial` は接続の `send` を直接使うため、`encode` でメッセージを変換している場合はその変換を通らない点に注意する。

### 大きなデータの分割送信

受信確認のメッセージの形は利用する側で決め、届いたら `acknowledge` に渡す。

```js
import { acknowledge, createChunkReceiver, sendChunks } from '@metaroom/p2p/chunk-transfer.js';

const receiver = createChunkReceiver({ maxTotal: 8 * 1024 * 1024 });
// 受信側: begin で 'ok' のときだけ受け取る。chunk の ack が true なら受信確認を返す
const result = receiver.begin(key, message.size, { from: connection.peer });
const part = receiver.chunk(key, message.offset, message.bytes);
if (part?.ack) session.send(connection, { type: 'avatar-chunk-ack', offset: part.transfer.offset });
if (part?.done) useAvatar(part.transfer.bytes);
receiver.clear((transfer) => transfer.from === connection.peer); // 退出した相手の受信中データを捨てる

// 送信側: job.acked は受信確認のメッセージで更新する
const job = { acked: 0 };
// message.type === 'avatar-chunk-ack' のとき: acknowledge(job, message.offset, bytes.length)
await sendChunks({
  connection, send: (c, m) => session.send(c, m), prefix: 'avatar', base: {}, bytes, job,
  active: () => session.anyOpen(), onProgress: (ratio) => console.log(ratio)
});
```

### 画面共有

```js
import { createScreenShare } from '@metaroom/p2p/screen-share.js';

const screen = createScreenShare({
  peer: () => session.peer,
  isMember: (id) => members.has(id),
  onStream: (stream, id) => showScreen(stream, id) // 終わると stream は null
});
// session の events.call で: screen.receive(call, peer)
// 共有を始めるとき: screen.share(await navigator.mediaDevices.getDisplayMedia(), [...members]);
// 共有中に参加者が増えたとき: screen.call(id)、退出したとき: screen.close(id)
// 共有をやめるとき: screen.share(null)、ルームを離れたとき: screen.closeAll()
```

`session` の `events` は `status` のほかに `open(connection)`・`message(connection, message)`・`close(connection)`・`members(ids)`・`call(call, peer)`・`leave()` を受け取る。送信は `session.send(connection, message)` と `session.broadcast(message, exceptId)`、状態は `session.peer`・`session.selfId`・`session.isHost`・`session.roomCode`・`session.openIds()` で読める。


## 開発
```sh
npm install
npm test
```
