# HAR に Cookie 拒否理由と CORS エラー理由を書き出す提案（BB-07）

BB-07 の本来の対象を整理した資料です。投稿はしていません。アカウントの用意、同意、投稿はオーナーが行います。

この資料は 2026-12-28 に、origin/develop の `691ecc3` をもとに作りました。
作成した環境では、Web 検索、Chromium のソースの取得、ブラウザーの起動ができませんでした。
そのため、**Network+ のコードで確かめたこと**と、**Chromium について未確認のこと**を分けて書いています。
未確認の項目は、[提出前にオーナーが行うこと](#提出前にオーナーが行うこと)で確かめてください。

## 対象

BB-07 は「Chromium 本体へ、Cookie 拒否理由と CORS エラーの HAR 書き出し修正を提案する」です。

DevTools は、Cookie が拒否された理由と、CORS のどの検査で失敗したかを知っています。Network パネルにも表示します。
しかし、同じリクエストを HAR に書き出すと、その理由が残りません。
HAR を受け取った人は、ヘッダーから原因を推測するしかありません。
ここまでは見込みです。実機では確かめていません。

提案は、DevTools が持っている理由を、HAR の独自項目として書き出すことです。

### PR #142 の資料とのずれ

PR #142（commit `38655b6`）は、BB-07 の定義がリポジトリにないまま、「Chromium提案」という名前から対象を解釈しました。
その結果、次のように別の提案を準備しています。

| | 本来の BB-07 | PR #142 が準備したもの |
| --- | --- | --- |
| 直す場所 | DevTools の HAR 書き出し | 拡張機能 API の `chrome.devtools.network` |
| 困りごと | HAR に Cookie 拒否理由と CORS エラー理由が載らない | URL 変更後に `getContent()` が失敗する。リクエストの ID と開始イベントがない |
| 種類 | 機能要望 1件 | 不具合報告 1件と機能要望 1件 |
| 再現手順と検証 | この資料。実機では未検証 | `repro/` と `verify-devtools-getcontent.js`。Chrome 159 と Edge 159 で検証済み |
| 既存 issue の調査 | 未実施 | `related-issues.md`。Cookie と CORS の理由は調べていない |

PR #142 の2件は、内容としては有効です。BB-07 とは別の提案として残します。
`related-issues.md` の検索語には Cookie、CORS、拒否理由が含まれていません。BB-07 の重複確認には使えません。

## 何が欠けるか

### DevTools が画面に出すもの

次の表は、Chromium についての記憶に基づきます。この実行では確かめていません。

| 場面 | Network パネルの表示 | もとになる DevTools プロトコルの項目 |
| --- | --- | --- |
| 送信しなかった Cookie | Cookies タブの「除外されたリクエスト Cookie を表示」で、Cookie と理由が出る | `Network.requestWillBeSentExtraInfo` の `associatedCookies[].blockedReasons`（例 `SameSiteStrict`） |
| 保存しなかった Cookie | Cookies タブで、その Cookie が強調され、理由が出る | `Network.responseReceivedExtraInfo` の `blockedCookies[].blockedReasons`（例 `SameSiteNoneInsecure`） |
| CORS の失敗 | Status 列が「CORS error」になり、理由が出る | `Network.loadingFailed` の `corsErrorStatus.corsError`（例 `MissingAllowOriginHeader`）と `failedParameter` |

### HAR に残るもの

| 場面 | HAR に残るもの | 残らないもの |
| --- | --- | --- |
| 送信しなかった Cookie | なし。`request.cookies` には、送信した Cookie だけが入る | その Cookie があったことと、送信しなかった理由 |
| 保存しなかった Cookie | `Set-Cookie` ヘッダーと `response.cookies` の項目 | ブラウザーが保存を拒否したことと、その理由 |
| CORS の失敗 | `response._error` の `net::ERR_FAILED`。サーバーが返したステータスコードは残る | CORS で失敗したことと、どの検査で失敗したか |

この表も見込みです。Network+ のコードで分かるのは、Network+ が `response._error` を読むことと、Cookie の項目に理由がない前提で作られていることだけです。
DevTools が実際に何を書き出すかは、[再現手順](#再現手順)で確かめます。

### Network+ のコードでの裏付け

`691ecc3` で確かめました。Network+ は、理由が HAR にないことを前提に作られています。

| 場所 | 内容 |
| --- | --- |
| `types/har.d.ts` 25〜32行 | Cookie の型は `name`、`value`、`path`、`domain`、`expires`、`httpOnly`、`secure`、`sameSite` だけ。拒否理由の項目はない |
| `types/har.d.ts` 87〜89行、109〜116行 | Network+ が読む独自項目は `_error`、`_fetchedViaServiceWorker`、`_fromCache`、`_initiator`、`_resourceType`、`_webSocketMessages`、`_eventSourceMessages`。Cookie や CORS の理由はない |
| `panel.js` 15135行 `getRequestFailureReason()` | 失敗の理由は `response._error` から読む。ほかに読むのは Playwright の `_failureText` だけ。CORS の失敗は `net::ERR_FAILED` としか分からない |
| `diagnostics.js` 260〜270行 | `ERR_FAILED` でステータスコードが残っているとき、`Origin` と `Access-Control-Allow-Origin` を比べて CORS と推測する。理由が HAR にあれば不要な推測 |
| `panel.js` 13040行、13144行 | CORS の案内は「Origin と Access-Control-Allow-Origin を比べてください」。Cookie の属性まで挙げる案内は、サインインへの転送が繰り返されるときの「SameSite、Secure、Domain を確認してください」だけ。ほかの案内（13017行、13113行、13129行）は、Cookie が送信されているかの確認を頼むだけ。拒否された Cookie の診断はない |
| `panel.js` 19138〜19158行 | Cookie の表の列は、リクエストが Name と Value、レスポンスが Name、Value、Domain、Path、Expires、Flags。拒否理由の列はない |
| `panel.js` 3695行 `sanitizeCookies()` | 書き出すのは `name`、伏せ字にした `value`、属性の `path`、`domain`、`expires`、`httpOnly`、`secure`、`sameSite` だけ |
| `tests/helpers/diagnostic-captures.js` 90行 | CORS の失敗を、`net::ERR_FAILED`、ステータス 200、`Origin` ヘッダーの組で表している |
| `manifest.json` 14行 | 必須の権限は `storage` だけ。任意の権限は `scripting` とホストへのアクセス。`debugger` 権限がないので、Network+ が DevTools プロトコルから理由を直接取ることはできない |

Network+ は `chrome.devtools.network` から HAR 形式の項目を受け取ります（`panel.js` 31917行）。
この項目が、書き出した HAR と同じ処理で作られているなら、修正は取り込みだけでなくライブの取得にも効きます。
同じ処理かどうかは未確認です。

## 再現手順

この実行では試していません。作成した環境がローカルのポートを開けなかったためです。
下の「期待する結果」は予想です。オーナーが実機で確かめ、結果を投稿文に書き入れます。

### 準備

次の内容を、リポジトリの外に `har-reasons-repro.js` として保存します。合成したデータだけを使い、外部とは通信しません。

```js
'use strict';

// Two loopback origins that are different sites: localhost and 127.0.0.1.
const http = require('node:http');

const PAGE_ORIGIN = 'http://localhost:8801';
const API_ORIGIN = 'http://127.0.0.1:8802';

const page = `<!doctype html>
<meta charset="utf-8">
<title>HAR reasons repro</title>
<pre id="log"></pre>
<script>
  const log = (line) => { document.getElementById('log').textContent += line + '\\n'; };
  (async () => {
    try {
      await fetch('${API_ORIGIN}/no-cors-header');
      log('1. CORS: unexpected success');
    } catch (error) {
      log('1. CORS: ' + error.message);
    }
    const reply = await fetch('${API_ORIGIN}/whoami', { credentials: 'include' });
    log('2. Request cookie: ' + await reply.text());
  })();
</script>`;

function answer(request, response) {
  if (request.url === '/set') {
    response.writeHead(200, {
      'Content-Type': 'text/plain',
      'Set-Cookie': 'session=synthetic; SameSite=Strict; Path=/',
    });
    response.end('Cookie set. Now open ' + PAGE_ORIGIN + '/');
    return;
  }
  if (request.url === '/no-cors-header') {
    response.writeHead(200, { 'Content-Type': 'text/plain' });
    response.end('This response has no Access-Control-Allow-Origin header.');
    return;
  }
  if (request.url === '/whoami') {
    response.writeHead(200, {
      'Content-Type': 'text/plain',
      'Access-Control-Allow-Origin': PAGE_ORIGIN,
      'Access-Control-Allow-Credentials': 'true',
    });
    response.end('Cookie header was ' + (request.headers.cookie || '(none)'));
    return;
  }
  if (request.url !== '/') {
    response.writeHead(404, { 'Content-Type': 'text/plain' });
    response.end('Not found');
    return;
  }
  response.writeHead(200, {
    'Content-Type': 'text/html',
    'Set-Cookie': ['accepted=1; Path=/', 'rejected=1; SameSite=None; Path=/'],
  });
  response.end(page);
}

http.createServer(answer).listen(8801, '127.0.0.1');
http.createServer(answer).listen(8802, '127.0.0.1');
console.log('Open ' + API_ORIGIN + '/set first, then ' + PAGE_ORIGIN + '/');
```

### 手順

1. `node har-reasons-repro.js` を実行します。
2. 新しいプロファイルかゲストウィンドウで Chrome を開きます。サードパーティ Cookie をブロックする設定だと、`session` の理由が変わったり増えたりします。
   その場合は、出た理由をそのまま記録します。
3. <http://127.0.0.1:8802/set> を開きます。`SameSite=Strict` の Cookie が 127.0.0.1 に保存されます。
4. 新しいタブで DevTools を開き、Network パネルを表示します。
5. そのタブで <http://localhost:8801/> を開きます。ページが2つのリクエストを 127.0.0.1 へ送ります。
6. Network パネルで、下の「画面で確かめること」を確認します。
7. 設定の「Allow to generate HAR with sensitive data」を有効にし、書き出しボタンを長押しして「Export HAR (with sensitive data)」で保存します。
   名前は `full.har` にします。通常の「Export HAR (sanitized)」でも保存し、名前は `sanitized.har` にします。
8. 保存した2つのファイルで、次のコマンドを実行します。ファイルごとに、一致した行の数が出ます。

   ```sh
   grep -c -E "SameSiteStrict|SameSiteNoneInsecure|MissingAllowOriginHeader|blockedReasons|corsError" full.har sanitized.har
   ```

9. 終わったら、サーバーを止め、保存した HAR を削除します。

### 期待する結果

**画面で確かめること。** 先にこれを確かめます。3つとも出れば、DevTools は理由を持っています。

| リクエスト | 表示 |
| --- | --- |
| `localhost:8801/` | Cookies タブで、`rejected` に保存を拒否した理由が出る。`SameSite=None` に `Secure` がないため |
| `127.0.0.1:8802/whoami` | Cookies タブで除外された Cookie を表示すると、`session` と理由が出る。別サイトからのリクエストに `SameSite=Strict` の Cookie は付かないため。ページには `Cookie header was (none)` と出る |
| `127.0.0.1:8802/no-cors-header` | Status 列が「CORS error」。理由は `Access-Control-Allow-Origin` ヘッダーがないこと |

**HAR で確かめること。**

上から順に当てはめます。

| 結果 | 意味 | 次にすること |
| --- | --- | --- |
| 画面に理由が1つも出ない | 手順か前提が違う | 提出を止めて原因を調べる |
| 画面に理由が出たのは一部だけ | 出なかったものは、DevTools が持っていないか、手順が違う | 出なかったものを提案から外す。出たものだけで下の行に進む |
| 手順8の出力が、2つのファイルとも `0` | 理由は HAR に書き出されていない。提案の前提が成り立つ | 投稿文の表を、実際の HAR の内容で埋める |
| どちらかが `1` 以上 | 一部はすでに書き出されている | 該当する行を読み、提案から外す。全部あれば提出しない |

HAR では、次の3か所も読みます。投稿文に引用するためです。

- `/whoami` の項目の `request.cookies`。空の配列のはずです。
- `/` の項目の `response.cookies`。`accepted` と `rejected` が、区別なく並ぶはずです。
- `/no-cors-header` の項目の `response.status` と `response._error`。`200` と `net::ERR_FAILED` のはずです。

### Network+ での見え方

これも予想です。試していません。
保存した HAR を Network+ に読み込むと、`/no-cors-header` は「Failed」になり、診断は CORS の可能性を示すはずです。
これは `diagnostics.js` がヘッダーから推測した結果です。`/whoami` と `/` には、Cookie についての表示が何も出ないはずです。

## 提案する HAR 項目

HAR 1.2 は、名前が `_` で始まる独自項目を認めています。DevTools はすでに `_error` や `_initiator` を書き出しています。
Network+ がこの2つを読んでいることは確かめました。DevTools の書き出し側は未確認です。
同じ方法で、次の3つを足します。名前と形は DevTools プロトコルに合わせました。新しい語彙を作らないためです。

```json
{
  "request": {
    "cookies": [],
    "_blockedCookies": [
      {
        "blockedReasons": ["SameSiteStrict"],
        "cookie": { "name": "session", "value": "synthetic", "path": "/", "domain": "127.0.0.1", "sameSite": "Strict" }
      }
    ]
  },
  "response": {
    "status": 200,
    "_error": "net::ERR_FAILED",
    "_corsErrorStatus": { "corsError": "MissingAllowOriginHeader", "failedParameter": "" },
    "_blockedCookies": [
      {
        "blockedReasons": ["SameSiteNoneInsecure"],
        "cookieLine": "rejected=1; SameSite=None; Path=/",
        "cookie": { "name": "rejected", "value": "1", "path": "/", "sameSite": "None" }
      }
    ]
  }
}
```

上の例は、項目を1つにまとめて見せたものです。実際には、3つは別々のリクエストに付きます。

| 項目 | 付く条件 | 内容 |
| --- | --- | --- |
| `request._blockedCookies` | 送信しなかった Cookie があるとき | `blockedReasons` と、HAR の Cookie の形にした `cookie` |
| `response._blockedCookies` | 保存しなかった Cookie があるとき | `blockedReasons`、もとの `cookieLine`、解釈できたときは `cookie` |
| `response._corsErrorStatus` | CORS で失敗したとき | `corsError` と `failedParameter` |

設計上の判断は3つあります。

- **既存の項目は変えない。** `request.cookies` は「送信した Cookie」のままにします。送信しなかった Cookie を混ぜると、今の読み手が誤解します。
- **該当しないときは項目を出さない。** 今の HAR を読むツールに影響しません。
- **サニタイズした書き出しでは値を出さない。** 「Export HAR (sanitized)」では、`cookie.value` と `cookieLine` を省き、名前と理由だけを残します。
  DevTools がサニタイズで Cookie をどう扱っているかは未確認です。その扱いに合わせます。

HAR の取り込み側が同じ項目を読み戻せば、書き出した HAR を DevTools に読み込んだときも理由を表示できます。これは2段目の変更で、必須ではありません。

記憶では、`Network.loadingFailed` には `blockedReason`（CSP、混在コンテンツなど）もあります。同じ形で `response._blockedReason` として足せますが、BB-07 の範囲の外です。
投稿文では触れる程度にします。

## 最小パッチの当たり

Chromium のソースは、この実行では開けませんでした。次の表は記憶に基づく当たりで、行番号は書いていません。
提出前に、main の該当ファイルを開いて確かめます。

| 変更 | 当たりをつけた場所 | 確かめること |
| --- | --- | --- |
| HAR の項目を組み立てる | `front_end/models/har/Log.ts` の、リクエストから項目を作る処理 | `_error` や `_initiator` を足している箇所があること。サニタイズの分岐がどこにあるか |
| 理由を取り出す | `front_end/core/sdk/NetworkRequest.ts` の `blockedRequestCookies()`、`blockedResponseCookies()`、`corsErrorStatus()` | 3つのメソッドがその名前であること。Network パネルが同じものを使っていること |
| 型を足す | `front_end/models/har/HARFormat.ts` | 独自項目の型がここにあること |
| 読み戻す（任意） | `front_end/models/har/Importer.ts` | `_initiator` などを読み戻している箇所があること |
| テスト | `front_end/models/har/Log.test.ts` | 独自項目のテストの書き方 |

見込みどおりなら、変更は「すでにあるメソッドの戻り値を、すでにある組み立て処理で書き出す」だけです。
DevTools プロトコルやブラウザー本体の変更は要りません。

`chrome.devtools.network` が同じ組み立て処理を使っているなら、拡張機能にも同じ項目が届きます。API の追加は要りません。
これも確かめる項目です。

## 既存の Chromium 課題

**この実行では確認できていません。** Web 検索と issue トラッカーへのアクセスが、どちらも使えませんでした。
そのため、課題番号は1つも書いていません。重複の有無は不明です。

分かっていることは次のとおりです。

- `related-issues.md` は、2026-12-25 に 31種類の検索をしています。載っている検索語と分類に、Cookie、CORS、拒否理由はありません。
  全部の検索語が載っているわけではないので、これは分類からの判断です。
- 同じ資料によると、書き出した HAR に不足を足す修正は、2026-04 に1件取り込まれています（イベントストリーム。[494294071](https://issues.chromium.org/issues/494294071)）。
- 同じ資料によると、`getHAR()` についての報告が「best effort」という回答で閉じられた例があります（[398887932](https://issues.chromium.org/issues/398887932)）。

オーナーは、<https://issues.chromium.org> にログインして、次の検索を行います。件数と、開いて読んだ issue を記録します。

| 検索語 | 見たいもの |
| --- | --- |
| `HAR blocked cookie` | Cookie の拒否理由を HAR に求める要望 |
| `HAR blockedCookies` | 同じ。プロトコルの項目名で書かれたもの |
| `HAR "CORS error"` | CORS の理由を HAR に求める要望 |
| `HAR corsErrorStatus` | 同じ。プロトコルの項目名で書かれたもの |
| `"Export HAR" cookie` | 書き出しと Cookie についての報告全般 |
| `HAR SameSite` | SameSite の調査で HAR が足りないという報告 |
| `componentid:1457055 HAR status:open` | DevTools の、未解決の HAR 関連の全件。番号は [README](README.md#提出手順) にある DevTools のコンポーネントのもの |

同じ要望が見つかったら、新しく出さずに、その issue に再現手順と項目案をコメントします。
Won't Fix で閉じられていたら、閉じた理由を読み、同じ理由が当てはまるかを判断してから決めます。

## 採用見込み

オーナーの想定は 20〜35% です。この実行では、その数字を上げる材料も下げる材料も得られませんでした。
重複の有無が分からないためです。次の表は、判断の材料です。推測を含みます。

| 見込みを上げる点 | 見込みを下げる点 |
| --- | --- |
| DevTools はすでに理由を持っていて、画面にも出している（未確認） | 不具合ではなく機能要望になる |
| 項目を足すだけで、既存の項目を変えない | Cookie の情報を HAR に増やすので、プライバシーの検討が要る |
| HAR の不足を直す修正が 2026-04 に入っている | 同じ要望がすでに断られている可能性がある（未確認） |
| 再現が手元のスクリプト1つで済む | 担当がつかない issue は、3年で閉じる規則がある |

CORS の理由は、項目が1つで、秘密の値を含みません。Cookie の理由より通りやすいと考えます。
投稿文では2つを1件にまとめ、CORS だけでも採用できる書き方にしています。

見込みを見直す時点は2つです。

1. 重複の検索が終わったとき。同じ要望が未解決で残っていれば、新規の提出はやめて、その issue に加わります。
2. 再現手順を実機で通したとき。HAR に理由がすでにあれば、提案は不要です。

## 提出前にオーナーが行うこと

上から順に行います。1〜3のどれかで前提が崩れたら、提出しません。

1. **再現する。** [再現手順](#再現手順)を、最新の Chrome で通します。画面の表示と HAR の内容を記録します。
2. **重複を調べる。** [既存の Chromium 課題](#既存の-chromium-課題)の検索を行います。
3. **ソースを確かめる。** [最小パッチの当たり](#最小パッチの当たり)の表を、main のソースで確かめます。確かめた commit を控えます。
4. **投稿文を仕上げる。** [issue-har-export-reasons.md](issue-har-export-reasons.md) の `REPLACE_WITH_` で始まる箇所を、1〜3の結果で埋めます。
   確かめられなかった文は消します。先頭の DRAFT の段落を消し、`Title:` の行は題名の欄に移します。
   `REPLACE_WITH_` を検索して、1つも残っていないことを確かめます。残っていたら投稿しません。
5. **アカウントを決める。** 投稿文は誰でも読めます。アドレスを知られたくなければ、投稿用の Google アカウントを用意します。
6. **投稿する。** <https://goo.gle/devtools-bug> を開き、題名と投稿文を入れます。コンポーネントは、はじめから入っている DevTools のままにします。
   種類は Feature Request にします。
   変えられなければ、そのまま出します。再現用のスクリプトを添付します。
7. **番号を控える。** 発行された番号を、この資料の先頭に書き足します。
8. **パッチを出す場合（任意）。** Chromium への変更の提出には、貢献者としての同意とレビュー用のアカウントが要ります。
   手続きは未確認です。出す前に、公式の貢献ガイドを読みます。

拡張機能 API の2件（[README](README.md#別の提案-拡張機能-api-の2件)）とは独立しています。どちらを先に出してもかまいません。

## 確認できていないこと

- 再現手順の実機での結果。期待する結果は予想です。スクリプトは、構文と、ポートを開かない模擬実行で応答ヘッダーだけを確かめました。
- 手順7の設定名とメニュー名。記憶に基づきます。
- 最新の Chrome が書き出す HAR の、実際の項目。
- Chromium のソースのファイル名、メソッド名、処理の場所。
- `chrome.devtools.network` の項目と、書き出した HAR が同じ処理で作られているか。
- サニタイズした書き出しでの、Cookie の扱い。
- 既存の Chromium 課題との重複。
- DevTools プロトコルの項目名と、理由の値の一覧。
- Edge での動作。
- 投稿画面で選ぶコンポーネント。Network 用のコンポーネントの番号は調べていません。
- localhost と 127.0.0.1 の間のリクエストで、権限の確認が出ないこと。出た場合は許可して続けます。
