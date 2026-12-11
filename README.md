# Yoroxy

タブUI付きのWebプロキシ。ブラウザ内で動く [Scramjet](https://github.com/MercuryWorkshop/scramjet) v2.1.0 がページを書き換え、通信は libcurl transport から Wisp WebSocket 経由でサーバーへ送られ、サーバーが宛先へTCP接続する。TLSはブラウザ側（libcurl）で終端し、サーバーは暗号化されたバイト列と接続先だけを見る。

## 起動

Node.js 22以上が必要。

```sh
npm install
npm start          # http://localhost:8080
```

自分のマシンで自分だけが使う場合はローカルモードで起動する。

```sh
npm run start:local
```

| | `npm start` | `npm run start:local` |
| --- | --- | --- |
| 待受アドレス | 全インターフェース（`HOST` で変更可） | `127.0.0.1`（ループバック以外は起動拒否） |
| プロキシ宛先 | 公開アドレスのみ | ループバック・プライベートアドレスも可 |
| レート制限 | あり | なし |

ローカルモードではローカルで動いているサイトもプロキシ経由で開ける。公開サーバーとして動かす場合は `npm start` を使う。宛先の制限の詳細は [SECURITY.md](SECURITY.md) を参照。

## 環境変数

| 変数 | 既定値 | 意味 |
| --- | --- | --- |
| `PORT` | `8080` | 待受ポート。`0` でOSが空きポートを選ぶ |
| `HOST` | 全インターフェース | 待受アドレス。ローカルモードでは既定 `127.0.0.1` で、ループバック以外は指定できない |
| `TRUSTED_PROXY` | `0` | 前段のリバースプロキシの台数。設定時のみ `X-Forwarded-For` / `X-Forwarded-Host` を信頼する |
| `LOCAL` | 未設定 | `1` でローカルモード。`1` 以外の値は起動エラー |

不正な値は起動時にエラーで終了する。

## 構成

シェルは2層構造になっている。

- **コンテナ**（`public/container.html`）: タブ、履歴、状態を持つ本体。タブは同一オリジンの iframe として並ぶ（最大30）。ランチャー（`public/index.html`）はシェルを `about:blank` ウィンドウへ注入して開く。
- **UI**（`public/shell-ui.html`）: タブバーやアドレスバーなどの画面。`sandbox="allow-scripts"` の iframe 内で不透明オリジンとして動き、コンテナとは検証付き `postMessage` だけで通信する。
- **controller-host**（`public/internal/controller-host.html`）: Scramjet controller と libcurl transport を保持する非表示ドキュメント。シェルが `about:blank` 内で動く場合でも service worker と通信できるよう、controller は実ドキュメント側に置く。プロキシ表示はシェルタブが生きている間だけ有効。
- **パッチプラグイン**（`public/assets/js/container/scramjet-patch.js`）: プロキシされたページ内に入り、`window.open`、リンク・フォームの target、履歴操作などをシェルのタブへ振り分ける。
- **サーバー**（`src/server/`）: シェルのページと静的ファイルの配信、`/wisp/` の WebSocket 中継。ページにはCSPとSRIが付き、静的ファイルは起動時に読み込んで gzip / brotli 圧縮済みで配信する。

プロキシされたページのURLは `/sj/<controllerId>/<frameId>/<符号化した実URL>` の形で、リロードや共有には使えない。Cookieとストレージは Scramjet が仮想化する。

## ディレクトリ

```text
public/            シェルのページと静的ファイル
  assets/js/       シェル・UI・内部ページのスクリプト
  internal/        controller-host、新規タブ、エラー、設定ページ
  scramjet/        同梱した Scramjet / controller / libcurl（vendor/scramjet/UPSTREAM.md 参照）
src/server/        HTTPサーバーと Wisp ゲートウェイ
  wisp/            同梱した Wisp サーバー（同上）
scripts/           start:local、vendored ファイルのチェックサム検証
test/              unit / E2E / ビジュアル / a11y テスト
vendor/scramjet/   同梱ファイルの由来とチェックサム
```

## 開発

```sh
npm test            # 全テスト（Playwright を使う E2E 含む）
npm run test:unit   # unit テストのみ
npm run lint        # eslint
npm run check       # lint + unit
npm run verify:vendor  # 同梱ファイルのチェックサム検証
```

スクリプトを変更したらサーバーの再起動が必要（CSPハッシュと静的ファイルは起動時に読み込む）。

## ライセンス

AGPL-3.0-only。同梱ファイルのライセンスは [vendor/scramjet/UPSTREAM.md](vendor/scramjet/UPSTREAM.md) を参照。
