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

`events.status` には、`preparing`・`hosting`・`joining`・`connected`・`reconnecting`・`rejoin`・`need-code`・`error`・`load-failed`・`protocol`・`idle` のいずれかを渡す。画面に表示する文言は利用する側で用意する。

## 開発
```sh
npm install
npm test
```
