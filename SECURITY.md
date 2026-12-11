# セキュリティ

Yoroxy の脅威モデルと防御の仕様。対象は3つ: プロキシされた任意のWebページ、シェルを埋め込もうとする外部サイト、プロキシを踏み台にしようとする接続者。

## シェル分離

- UI（`shell-ui.html`）は `sandbox="allow-scripts"`（`allow-same-origin` なし）の iframe 内で不透明オリジンとして動く。同一オリジンのどのページからもUIのDOMには触れず、UIからも触れない。通信は `postMessage` のみで、両端とも送信元ウィンドウとオリジンを確認し、メッセージは許可リストにある型・フィールド・型・長さ制限に一致するものだけを受け付け、検証済みフィールドから作った複製をハンドラへ渡す。不一致は無言で破棄する。
- 内部ページ（新規タブ、エラー、設定）からのメッセージは、オリジン、送信元がタブの最上位フレームであること、そのタブが今その内部ページを表示していること、メッセージ形状の4点を確認する。
- プロキシされたページは全てこのアプリのオリジンから配信されるため、ブラウザはサイト同士を区別できない。`window.open` ハンドルの `postMessage` 配送はシェルが判定し、受信ドキュメントを実地に特定できた場合のみ届ける（fail-closed）。信頼オリジンはタブあたり最大8件。

## プロキシページからのシェル到達遮断

- Scramjet がページ内スクリプトの `top` / `parent` / `frameElement` を遮蔽し、パッチプラグインが `Reflect` / `Object` の descriptor 経路でもページ自身（または `null`）を返す。
- 到達手法13種のプローブ（`test/specs/security/reach-paths.spec.mjs`）では12種が遮断され、`Object.getOwnPropertyDescriptors(window).top.get` 経由の1種だけがコンテナに到達する（残存リスク R1）。UIドキュメントには13種とも到達しない。
- パッチはページの realm で評価され、シェル realm のオブジェクトや関数をページへ返さない。`window.open` の戻り値は全経路でページ realm に作った facade で、`location` オブジェクトも含む。facade に `document` はない。
- 不透明オリジンの文書（`origin === 'null'`、sandbox化された埋め込みなど）では新規タブ作成と最上位遷移を抑止する。
- 入れ子 iframe の `window.close()` はタブを閉じない。タブを閉じられるのは script / link 起点のタブの最上位文書だけ。`rel=noopener` / `noreferrer` のタブは opener を持たず、script から閉じられない。

## bridge

プロキシページがシェルへ依頼する経路は、パッチがクロージャで保持する bridge オブジェクト（凍結済み、7関数）だけ。

| 関数 | 用途 |
| --- | --- |
| `openTab` | 新規タブ / 名前付きタブ再利用 |
| `closeTabOf` | 自タブを閉じる |
| `traverse` | 履歴の back / forward / go |
| `replaceNext` | 次のロードで履歴エントリを置換（meta refresh） |
| `consumeNativeTraverse` | シェル開始の履歴移動の確認 |
| `noteHistory` | pushState / replaceState の記録 |
| `prepareFormTarget` | フォーム送信先タブの準備 |

検証内容:

- URLは `about:blank` か http(s) の絶対URLのみ、8192文字まで。名前は200文字まで、予約名は不可。
- `closeTabOf` / `traverse` / `replaceNext` / `consumeNativeTraverse` / `noteHistory` はタブの最上位文書からのみ有効。`traverse` の delta は0でない整数、絶対値1000まで。
- script 起点のタブ作成はユーザーアクティベーションで判定する。ページ側の申告は信用せず、シェル側でブラウザの `navigator.userActivation` を確認する。利用できない環境では10秒に3件までのレート制限に切り替える。ブロック時はトーストで通知し、検証済みURLのコピーだけを保持する。

## CSP / SRI

サーバーが配信する全HTMLページにCSPが付く（HTTPヘッダーと `<meta>` の両方。`frame-ancestors` はヘッダーのみ）。

- `script-src` はそのページのスクリプトのハッシュのみ。`'self'` は許可しない。外部スクリプトにはSRIが付き、UIページはスクリプトをHTMLへインライン化してハッシュで許可する。
- `'wasm-unsafe-eval'` と `connect-src 'self' data:` は controller-host ページのみ。`worker-src 'self'` は service worker を登録するページのみ、それ以外は `'none'`。`frame-src 'self'` はランチャーとコンテナのみ。
- UIページは `default-src 'none'` で、ネットワーク・フレーム・フォームを持たない。
- `frame-ancestors` はUI・内部ページが `'self'`、ランチャーとコンテナが `'none'`（シェルのクリックジャッキング防止）。`X-Frame-Options` も併記する。
- 全応答に `X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、最小化した `Permissions-Policy`（カメラ・マイク・位置情報・決済などは不許可）が付く。CORSヘッダーは付けない。
- 静的配信は `/assets` と `/scramjet` の2ディレクトリの allow-list のみ。dotfile と base64 化された wasm ソース（`.b64`）は配信しない。HTMLは静的ディレクトリに置けず、置くと起動に失敗する。

## Wisp ゲートウェイ

プロキシ通信は `/wisp/` の WebSocket だけを受ける。素のHTTPリクエストは404、他のパスへの upgrade は破棄する。

接続の受付条件:

- 同一サイトからの upgrade のみ（`Sec-Fetch-Site: cross-site`、またはホストが一致しない `Origin` は403）。非ブラウザクライアントはヘッダーを偽装できるため、これはブラウザ経由の悪用を止めるためのもの。
- レート制限はクライアントあたり接続単位で、バースト300接続、以降毎秒60接続。IPv6クライアントは /64 単位で数える。同時接続はクライアントあたり8、全体で512まで。HTTPソケット全体の上限は1024。

宛先の制限（SSRFガード）:

- 宛先IPは許可リスト方式で判定する。グローバルに経路可能な unicast のみ全員に許可し、loopback / unspecified は loopback 許可のある接続、private / uniqueLocal / linkLocal / carrierGradeNat は private 許可のある接続だけが到達できる。reserved、multicast、broadcast、6to4、Teredo、NAT64/SIIT埋め込み、その他全レンジと、解釈できないアドレスは全員拒否する。IPv4-mapped IPv6 は展開して判定する。
- DNS回答は全件取得して許可リストで絞り、残ったIPへ直接接続する（ホスト名で再解決しないため、解決結果のすり替えはできない）。
- UDPストリームは無効。宛先ポート25と587は拒否する。
- ストリーム数は接続あたり256、同一ホストあたり32まで。WebSocketフレームは1MiBまで、permessage-deflate は無効。送信バッファと受信キューはバイト数で上限を持ち、遅いクライアントがサーバーのメモリを無制限に使えない。TCP接続には10秒の期限があり、ping に応答しないクライアントは切断する。

ローカル宛先への例外は接続ごとに決まる。次のどちらかで、その接続に loopback / private 宛先が許可される。

- ローカルモード（`LOCAL=1`）で起動している。全接続が対象で、レート制限も無効。待受はループバックアドレスに限られ、それ以外を指定すると起動を拒否する。
- 接続者がこのマシン上の本人である: 接続元がループバックアドレス、Host がループバック名、転送ヘッダーがなく、`TRUSTED_PROXY` が未設定。リバースプロキシ越しの訪問者はこの条件を満たさない。

## TLSとログ

- TLSはブラウザ内の libcurl transport が終端する。サーバーは接続先（ホスト名とポート）と暗号化されたバイト列だけを見て、内容は読めない。
- Wisp のログレベルは WARN。宛先ホスト名は info / debug でしか記録されず、通常は残らない。不正なパケットは回数制限付きで警告し、上限を超えた接続は切断する。ホスト名は検証を通ったものだけがログと解決に進むため、改行入りホスト名でログ行を偽造できない。
- エラー応答にスタックトレースや生のリクエストバイト列は含めない。

## テスト専用スイッチ

`createServer` の `testOnly` オプション（`allowLocalTargets`、`disableRateLimit`、`rateLimit`、`exposeTestHooks`）はテスト専用で、本番の入口 `index.js` からは設定できない。環境変数からも到達できない。
