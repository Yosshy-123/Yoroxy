# 同梱ファイル（Scramjet / Wisp）

プロキシエンジンはブラウザ側の Scramjet + libcurl transport と、サーバー側の Wisp サーバーで構成される。どちらも npm パッケージからコピーして同梱している。チェックサムは同じディレクトリの `checksums.json` に記録され、`npm run verify:vendor` で検証する。

## ブラウザ側バンドル（`public/scramjet/`）

| ファイル | 由来パッケージ | ライセンス |
| --- | --- | --- |
| `scramjet.js`、`scramjet.wasm.b64` | `@mercuryworkshop/scramjet@2.1.0`（`dist/`） | AGPL-3.0-only |
| `controller.api.js`、`controller.inject.js`、`controller.sw.js` | `@mercuryworkshop/scramjet-controller@0.1.0`（`dist/`） | AGPL-3.0-only |
| `libcurl.js` | `@mercuryworkshop/libcurl-transport@2.0.6`（`dist/index.js`） | AGPL-3.0-only |
| `sw.js` | このリポジトリ（service worker の入口。`/sw.js` として配信） | AGPL-3.0-only |

各バンドルは公開ビルドそのままで、`sourceMappingURL` コメントだけを除去している。wasm は base64 で同梱し、サーバーが起動時にデコードして `/scramjet/scramjet.wasm` として配信する（リポジトリ内はテキストファイルのみ）。

## Wisp サーバー（`src/server/wisp/`）

由来は `@mercuryworkshop/wisp-js@0.5.4`、ライセンスは **LGPL-3.0-or-later**。パッケージの `src/` からコピーし、`.mjs` を `.js` に改名して import パスを合わせている。

- `packet.js`、`logging.js`、`websocket.js`
- `server/connection.js`、`server/filter.js`、`server/net.js`、`server/options.js`、`server/http.js`

クライアント実装、CLI、wsproxy モード、拡張クラス、ブラウザ互換シムは含まない。サーバーは Wisp エンドポイント（`/wisp/`、クエリ文字列可）だけに応答し、拡張は提示せず、UDPストリームは拒否する。実行時依存は npm パッケージの `ws` と `ipaddr.js`。

加えているパッチ（各箇所に `Yoroxy patch` コメントあり）:

- `server/filter.js` / `server/connection.js`: ローカル宛先への到達可否は接続ごとの設定（`allowPrivateIps` / `allowLoopbackIps`、既定は両方 `false`）で、`src/server/wisp-gateway.js` が決める。宛先判定は許可リスト方式で、グローバル unicast は全員、loopback / unspecified は loopback 許可時、private / linkLocal / carrierGradeNat は private 許可時のみ到達でき、それ以外の全レンジ（reserved、multicast、6to4、Teredo、NAT64/SIIT埋め込みなど）と解釈できないアドレスは全員拒否する。宛先ポート25・587は拒否し、ストリーム数は接続あたり256、同一ホストあたり32まで。
- `server/connection.js`: リクエストはホスト名のログ・解決の前に検証する。不正パケットは数えて上限で接続を切断する。ストリームはオブジェクト同一性で追跡し、再利用された stream_id が前のストリームの処理で閉じられない。ping に応答しないクライアントは切断する。
- `server/net.js`: DNS回答は全件取得（`all: true`）し、正規化したホスト名でキャッシュ、同一ホストの解決は合流させ、同時実行数を制限する。呼び出し側が許可リストで絞って順に接続し、接続には期限がある。上流ソケットは受信キューがバイト上限を超えると一時停止し、close で破棄する。
- `websocket.js`: 送信バッファはバイト数で上限を持ち、閉じたソケットへの送信は即座に戻る。キューは head index 方式のFIFOでバイト数を数える。
- `packet.js`: ペイロードは受信フレームへのビューで、シリアライズは単一バッファへ書く。不正入力は `TypeError` を投げる。
- `server/http.js`: フレームは1MiBまで、permessage-deflate は無効、`/wisp/` パスだけを処理する。
- `server/options.js`: サーバーが実際に読む設定だけを持ち、上記のストリーム上限を含む。

## チェックサム検証

```sh
npm run verify:vendor
```

`public/scramjet/**` と `src/server/wisp/**` の全ファイルの SHA-256 を `checksums.json` と照合する。記録にないファイル、欠けたファイル、内容が違うファイルがあれば失敗する。

## 更新手順

1. 新しいバージョンのパッケージを取得し、対象ファイルを上記の配置で置き換える。バンドルの `sourceMappingURL` コメントは除去し、wasm は base64 化する。
2. Wisp サーバー側のパッチを新しいコピーへ再適用する（`Yoroxy patch` コメントが目印）。
3. チェックサムを再記録する。

```sh
node scripts/verify-vendor.mjs --update
```

4. `npm run verify:vendor` とテスト（`npm test`）で確認する。
