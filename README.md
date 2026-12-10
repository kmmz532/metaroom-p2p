# @metaroom/p2p
参加者同士で状態を共有するための部品。[metaroom](https://github.com/kmmz532/metaroom) の一部として作成しているが、metaroom がなくても使用できる。通信の手段（PeerJS など）には依存せず、送信と受信の関数を渡して使用する。

| ファイル | 内容 |
| --- | --- |
| `state-sync.js` | 共有状態の同期。ホストが正となり、参加者の変更はホストが確認してから反映する |
| `shared-locks.js` | ホストが管理するロック（家具を同時に動かさないようにするなど） |

```js
import { StateSync } from '@metaroom/p2p/state-sync.js';
```

## 開発
```sh
npm install
npm test
```
