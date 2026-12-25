# 代替案の比較

[提案](README.md)の内容を決めるために比べた案と、選んだ理由です。
この文書の「本文」は、応答の本文（レスポンス ボディー）を指します。Chromium に投稿する英文は「投稿文」と書きます。

| 決めること | 選んだ案 |
| --- | --- |
| [1. 届け方](#1-届け方) | 新しい issue を2件出す |
| [2. 不具合の直し方](#2-不具合の直し方) | DevTools の一覧から消えたリクエストだけを忘れる |
| [3. 機能要望の範囲](#3-機能要望の範囲) | 固定 ID と `onRequestStarted` の2つに絞る |
| [4. 直るまでの回避策](#4-直るまでの回避策) | Network+ の今の処理を続ける |

DevTools の「Keep log」は、以前「Preserve log」という名前だったチェックボックスです。ページを移動しても一覧を残します。

## 1. 届け方

| 案 | 良い点 | 問題点 | 判断 |
| --- | --- | --- | --- |
| 新しい issue を2件 | 不具合だけ先に直せる。自動実行で毎回再現した手順を示せる | 投稿と、その後のやり取りが要る | **採用** |
| 1件にまとめる | 投稿が1回で済む | 種類の違う話が混ざり、要望の議論で不具合の修正が遅れる | 見送り |
| 同じ不具合の2020年の報告 [40710820](https://issues.chromium.org/issues/40710820)（終了）にコメントする | 経緯がつながる | 閉じた issue は見落とされやすい。当時の説明は別のきっかけ | 新しい issue から引用する |
| 進行中の変更 [8564090](https://crrev.com/c/8564090) の元になった要望 [573244956](https://issues.chromium.org/issues/573244956) にコメントするだけ | 同じ箇所を触る人に届く | 要望の中身が違う。変更が取り込まれると issue ごと閉じる | 新しい issue を出した後の補足にする |
| 修正パッチも送る | 直る見込みが上がる | Google のコントリビューター ライセンス契約（CLA）への同意が要る。初回は `AUTHORS` に名前と連絡先が公開される。DevTools のビルド環境も要る | 反応を見てから決める |
| w3c/webextensions に提案する | ほかのブラウザーにも広がる | 合意に時間がかかり、Chrome の不具合は直らない | 見送り |

パッチの条件は [DevTools のコントリビューション ガイド](https://chromium.googlesource.com/devtools/devtools-frontend/+/refs/heads/main/docs/contributing/README.md)によります。
ガイドは、作業の前に issue を用意するよう求めています。issue を先に出せば、後からパッチを送ることもできます。

## 2. 不具合の直し方

DevTools は、拡張機能に渡したリクエストを2つの対応表で管理しています。番号からリクエストを引く `requests` と、
リクエストから番号を引く `requestIds` です。URL が変わると前者だけが空になり、番号が行き先を失います。

「受け取り済み」は、URL が変わる前に拡張機能が受け取った `Request` です。「取り直し」は、変わった後に `getHAR()` を呼んで得た項目です。
「古いリクエスト」は、DevTools の一覧から消えたリクエストです。対応表に残っている間は、メモリからも消えません。

| 案 | 受け取り済み | 取り直し | 対応表の古いリクエスト | 変更量の目安 | 根拠 |
| --- | --- | --- | --- | --- | --- |
| **A. URL が変わったときに、一覧から消えたリクエストだけを両方の表から外す** | 読める | 読める | URL が変わるたびに消える | 約 +10/-1 行 | 実行 |
| B. URL が変わったときに、両方の表を空にする（8564090 と同じ） | 読めない | 読める | URL が変わるたびに消える | +2/-1 行 | 実行 |
| C. 別の文書へ移ったときだけ、`requests` を空にする | 同じ文書なら読める | 同じ文書なら読める | 残る | 約 +10/-1 行 | コード |
| D. 番号を返すたびに `requests` へ登録し直す | `getHAR()` を呼ぶまで読めない | 読める | 残る | +1 行 | 実行 |
| E. 一覧が初期化されたときに、消えたリクエストを両方の表から外す | 読める | 読める | 残らない | 見積もりなし | 実行 |
| F. `requests` をなくし、番号に合うリクエストを毎回一覧から探す。`requestIds` は `WeakMap` にする | 読める | 読める | 残らない | 約 +4/-7 行 | コード |

「実行」は動作中の DevTools に同じ動作を当てて確かめたもの、「コード」は読んで判断しただけのものです。

**A を選んだ理由。** 受け取り済みと取り直しの両方が直り、今できる操作を何も壊しません。Keep log が有効なら、再読み込みとページ移動の後も読めます。

- B は、拡張機能が持っている `Request` を直しません。URL が変わるたびに番号も変わるので、提案2の ID とも合いません。
- C は、Keep log で残したリクエストが読めないままです。
- D は1行で済みますが、`getHAR()` を呼ぶかどうかで結果が変わります。A が受け入れられない場合の次善の案です。
- E と F では、「Clear network log」を押した後に本文を読めなくなります。今は読めるので、後退になります。E は実行で確かめました（20/20 が 0/20 に）。

**A で変わることと、変わらないこと。** どれもコードからの推定です。

- 本文のないリクエスト（リダイレクトなど）や、DevTools が本文を捨てたリクエストでは、URL が変わった後の結果が、失敗から `null` に変わります。URL が変わる前と同じ結果です。
- 管理者のポリシーで拡張機能が禁止されたページから、許可されたサイトへ送られたリクエストがあるとします。Keep log が有効なら、許可されたページへ移った後、今でも `getHAR()` に載ります。
  今は本文を読めないものも、A では読めるようになります。B でも同じです。
- 記録を止めている間のリクエストは一覧に載りません。そのため A でも、今と同じく、URL が変わると読めなくなります。

## 3. 機能要望の範囲

| 案 | できるようになること | DevTools 側の作業 | 判断 |
| --- | --- | --- | --- |
| 固定 ID | 同じリクエストを確実に見分けられる | 小。内部の番号を公開する | **採用** |
| `onRequestStarted` | 始まったリクエストをすぐ表示できる。何も動いていない間の `getHAR()` が要らない | 小。内部のイベントを渡す | **採用** |
| 途中経過のイベント（ヘッダー、データ、フレーム） | 定期的な `getHAR()` がほぼ要らなくなる | 大。データの断片ごとに発生するので、間引きが要る | 見送り |
| `getHAR()` で差分だけを返す | 1回の呼び出しが軽くなる | 大。変更の履歴を持つ必要がある | 見送り |
| `_webSocketMessages` などを正式な仕様にする | 項目がなくなる心配が減る | 小。ただし今の形に縛られる | 見送り |

実装が小さく、DevTools がすでに持っている番号とイベントをもとにできる2つに絞りました。どちらか1つなら固定 ID です。
開始イベントは定期的な `getHAR()` で代えられますが、ID の代わりになるものはありません。

この2つだけでは、開いている WebSocket とイベントストリームの中身を読むための `getHAR()` は残ります。

ID を公開するなら、今の番号をそのまま使うだけでは足りません。8564090 では、URL が変わるたびに番号が新しくなります。案 A でも、実行中のリクエストが一覧から消え、URL も変わると、
終わったときに新しい番号になります（どちらもコードからの推定）。そのため投稿文では、どちらの場合も ID を変えないことを条件にし、公開する ID を別の `WeakMap` で持つ方法を挙げました。

## 4. 直るまでの回避策

| 方法 | 補えること | 補えないこと | 追加の権限 | Network+ |
| --- | --- | --- | --- | --- |
| 終わったリクエストの本文をすぐ読む | URL が変わる前に読めた本文 | 読む前に URL が変わった本文 | なし | 使用中 |
| `inspectedWindow.getResources()` で読み直す | 同じ文書のまま URL が変わったときの本文 | 同じ URL への複数回のリクエスト、失敗したリクエスト | なし | 使用中 |
| `getHAR()` を定期的に呼ぶ | 実行中のリクエスト、WebSocket、イベントストリーム | 開始時刻、メソッド、URL がすべて同じリクエストの区別 | なし | 使用中 |
| ページの `WebSocket` などを差し替える | WebSocket とイベントストリーム | そのほかのリクエスト、差し替える前の接続 | なし | `getHAR()` がない環境だけ |
| `chrome.debugger` | DevTools プロトコルのイベント（開始、途中経過、完了）、固定 ID、応答の本文 | 接続する前のリクエスト | `debugger`。導入時に「Read and change all your data on all websites」などの警告。使用中は、同じプロファイルの全ウィンドウに警告バー | 不使用 |
| `chrome.webRequest` | 開始イベントと固定 ID | 応答の本文 | `webRequest` と対象サイトへのアクセス | 不使用 |

今の組み合わせを続けるのが妥当です。`chrome.debugger` と `chrome.webRequest` は、`storage` だけを必須にしている今の権限方針と合いません。
この2つは試していません。できることと権限は、[debugger](https://developer.chrome.com/docs/extensions/reference/api/debugger)、
[webRequest](https://developer.chrome.com/docs/extensions/reference/api/webRequest)、
[権限の一覧](https://developer.chrome.com/docs/extensions/reference/permissions-list)、[プロトコル](https://chromedevtools.github.io/devtools-protocol/tot/Network/)の各文書によります。

**提案が通ったときに外せるもの。** `panel.js` の回避策は約1,000行ありますが、外せるのはその一部です。本文をすぐ読む処理（約390行）と、`WebSocket` などを差し替える処理（約680行）は、この数に含めていません。行数は `910277f` の時点で数えました。

- 提案1が直れば、本文の読み直し（約140行。`planNavigatedBodyReads()`、`readBackNavigatedBodies()`、`restoreNavigatedBodies()` など）を外せます。
  読めなくなった本文に印を付ける処理は、Keep log が無効なときのために残ります。
- 提案2が通れば、開始順の並べ替えと、時刻、メソッド、URL による照合を外せます。定期的な `getHAR()` は減りますが、なくなりません。

どちらも、対応前の Chrome と Edge を対象から外してからの作業です。

## 付録: 修正の試し方

案 A は、DevTools をビルドせずに試しました。リクエストが始まる前に、動作中の DevTools の画面で次のコードを実行し、
`inspectedURLChanged()` の代入を案 A の動作に置き換えています。実行にはブラウザーの自動操作を使いました。

```js
const { ExtensionServer } = await import('devtools://devtools/bundled/panels/common/common.js');
const { NetworkLog } = await import('devtools://devtools/bundled/models/logs/logs.js');
const server = ExtensionServer.ExtensionServer.instance();
const requests = server.requests;
Object.defineProperty(server, 'requests', {
  configurable: true,
  get: () => requests,
  set() {
    queueMicrotask(() => {
      const listed = new Set(NetworkLog.NetworkLog.instance().requests());
      for (const [id, request] of requests) {
        if (listed.has(request)) continue;
        requests.delete(id);
        server.requestIds.delete(request);
      }
    });
  },
});
```

20件のリクエストが終わった後に操作し、本文を読めた件数です。Chrome 159 と Edge 159 で同じ結果でした。

| 操作 | 修正なし: 受け取り済み / 取り直し | 案 A: 受け取り済み / 取り直し | メモリに残った件数（修正なし → 案 A） |
| --- | --- | --- | --- |
| `pushState()`、`#` 以降の変更 | 0 / 0 | 20 / 20 | 一覧にあるので対象外 |
| Keep log が有効で、再読み込みかページ移動 | 0 / 0 | 20 / 20 | 一覧にあるので対象外 |
| Keep log が無効で、再読み込みかページ移動 | 0 / 一覧にない | 0 / 一覧にない | 20 → 0 |
| Clear network log | 20 / 一覧にない | 20 / 一覧にない | 20 → 20 |
| Clear network log の後に `pushState()` | 0 / 一覧にない | 0 / 一覧にない | 20 → 20 |

最後の行では、案 A は両方の表からリクエストを外します。それでもメモリに残るので、DevTools のほかの場所からも参照されています。
