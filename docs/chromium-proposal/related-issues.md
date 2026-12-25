# 既存 issue の調査

[提案](README.md)の2件について、同じ報告がすでにないかを調べました。
2026-12-25（日本時間）の時点で、ログインせずに読める Chromium の issue、Gerrit（コードレビュー）、GitHub、公式文書が対象です。

## 結論

| 提案 | 同じ報告 | 扱い |
| --- | --- | --- |
| 1. `getContent()` の不具合 | 1件。[40710820](https://issues.chromium.org/issues/40710820)（2020年）。直らないまま2025年に閉じられた | 新しい issue を出し、40710820 を引用する |
| 2. リクエスト ID と開始イベント | 見つからなかった | 新しい issue を出し、部分的に重なる issue を引用する |

## 提案1に関係する issue

| issue | 状態 | 内容と、提案1との関係 |
| --- | --- | --- |
| [40710820](https://issues.chromium.org/issues/40710820) | Won't Fix（2025-06-17） | **原因も症状も同じ。** ページ読み込み中の競合として報告された。報告者は毎回再現するという拡張機能を添付したが、試験した人はエラーを確認できなかった。対応する余力がないとして閉じられ、修正はない。この issue にない材料は、`pushState()` というきっかけと、結果がページのコンソールに出る再現手順 |
| [573244956](https://issues.chromium.org/issues/573244956) | 対応中（2026-12-23 に受理） | 要望の中身は別（リンクを開く処理にリクエストを渡す）。ただし、進行中の変更 8564090 が同じ箇所を触る。次の節を参照 |
| [455600248](https://issues.chromium.org/issues/455600248) | 未対応 | Network パネル自体が一部の応答の本文を失う、別の不具合。応答の本文が消えるという別の報告がここへ統合された例があるので、違いを投稿文に書いた |
| [40254754](https://issues.chromium.org/issues/40254754) | 修正済み（2026-08） | ページ移動の後に、パネルで応答の本文を見られなかった問題。Keep log（以前の名前は Preserve log）が有効なら、応答の本文を残すようになった。ただし、拡張機能が受け取り済みのリクエストでは、提案1の不具合のために、残った分も読めない |
| [41488907](https://issues.chromium.org/issues/41488907) | 終了（2026-07-24） | バイナリの応答で、本文の代わりに `null` が返る。症状が違う（提案1では `undefined` が2つ） |

### 進行中の変更 8564090

[8564090](https://crrev.com/c/8564090) は、URL が変わったときに `requestIds`（リクエストから番号を引く対応表）も空にします。提案1の片方だけが直ります。
変更の説明には、`history.pushState` の後に古い番号が残って `getContent()` が失敗することも、すでに書かれています。投稿文でもそれに触れました。

| URL 変更後の操作 | 今 | 8564090 の後 |
| --- | --- | --- |
| 受け取り済みの `Request` で `getContent()` | 失敗 | 失敗のまま |
| `getHAR()` を呼び直し、その項目で `getContent()` | 失敗 | 成功 |

右の列は、変更の差分を読み、同じ動作を手元の DevTools で試した結果です。変更そのものは実行していません。
取り込まれると 573244956 も閉じるため、残りの問題を追う issue がなくなります。新しい issue が必要なのはこのためです。

## 提案2に関係する issue

| issue | 状態 | 重なる部分 |
| --- | --- | --- |
| [573244956](https://issues.chromium.org/issues/573244956) | 対応中 | 似た不足を指摘している。リンクを開く処理には URL と種類しか渡らず、`getHAR()` のどの項目が選ばれたのか決められない |
| [41470496](https://issues.chromium.org/issues/41470496) | Won't Fix（2025-06-12） | WebSocket のフレームを拡張機能に渡す要望。長く更新がなく投票も少ない issue を閉じる[規則](https://chromium.googlesource.com/devtools/devtools-frontend/+/refs/heads/main/docs/policy/slow-close.md)で閉じられた |
| [398887932](https://issues.chromium.org/issues/398887932) | Won't Fix（2025-03-07） | `getHAR()` に WebSocket が出ないという報告。「The debugger extension API is maintained at best effort.」と回答された。報告者は、別の API の話ではないかと返している |
| [41316748](https://issues.chromium.org/issues/41316748) | 終了（2017） | 同じく WebSocket のフレーム。DevTools プロトコルの利用を案内された |
| [40560654](https://issues.chromium.org/issues/40560654) | 修正済み（2018） | ページが応答の本文を読まないと、`fetch` が完了しない問題 |
| [494294071](https://issues.chromium.org/issues/494294071) | 修正済み（2026-04） | 開いたままのイベントストリームが、書き出した HAR に入らない問題 |

398887932 の「best effort」（できる範囲での対応）という回答は、提案2でも返ってくる可能性があります。そのため投稿文では、
DevTools が内部に持つイベントと番号を公開するだけの小さな変更であることと、ほかの拡張機能 API では代わりにならない理由を示しました。

混同されそうな要望に、`webRequest` で応答の本文を読む [41174207](https://issues.chromium.org/issues/41174207)（未対応、301票）があります。別の API の話です。

## コードの経緯

- 原因の行は、2011年7月の WebKit の変更 [r90745](https://github.com/WebKit/WebKit/commit/77e701b3d0e163a626bc8f9d63d804a1a08b1ae5) で入りました。
- 古いリクエストがメモリに残るのは、2021年7月に取り込まれた[変更](https://github.com/ChromeDevTools/devtools-frontend/commit/d662bdf64b7d5168e7746f0cecf74598ec2ed445)で `requestIds` が加わってからです。それまでは、番号をリクエスト自体に書き込んでいました（コードからの判断）。
- 8564090 のほかに、この箇所を直そうとした変更は見つかりませんでした。
- `ExtensionServer.test.ts` には、`Request` を渡してから読むまでの間に URL を変えるテストがありません。

DevTools のコードは、2026-12-24 時点の main（`8c47c2edc88540741dba5984224fc056c79fc209`）で確認しました。

## 公式文書の記述

[chrome.devtools.network の文書](https://developer.chrome.com/docs/extensions/reference/api/devtools/network)に、`Request` を使える期間の制限は書かれていません。
`getHAR()` は「In general, the list of requests returned by getHAR() should match that displayed in the Network panel.」と説明されています。
提案1を要望ではなく不具合として出すのは、このためです。

## ほかのブラウザー

文書とソースで確認し、動作は試していません。

- Firefox にも開始イベントはありません。
- Safari が対応するのは `onNavigated` だけです。
- 拡張機能の標準化グループ（w3c/webextensions）では、この API の issue は見つかりませんでした。

## 調べた範囲

issue の検索は31種類（API 名、エラー文、原因の関数名、きっかけの操作、イベントと ID、ストリーム、メモリ）、Gerrit の検索は10種類です。
開いて確認した issue は63件です。主な検索と結果は次のとおりです。※の検索は、DevTools と Extensions のコンポーネントに絞りました。

| 検索語 | 件数 | 結果 |
| --- | --- | --- |
| `chrome.devtools.network` | 135 | 全件の題名を確認 |
| `componentid:1456143 status:open` | 21 | 全件を確認。この API に関するものは 573244956 だけ |
| `devtools.network getContent` | 15 | 40710820、41488907 など |
| `"Extension server error"` | 14 | 該当は 40710820 だけ |
| `inspectedURLChanged` | 12 | 該当は 40710820 だけ |
| `devtools (pushState OR replaceState OR SPA …) (extension OR getContent OR getHAR) network` ※ | 10 | 拡張機能の API に関するものはない |
| `getHAR` | 27 | 398887932 など |
| `onRequestFinished` | 35 | 開始イベントの要望はない |
| `onRequestStarted devtools` | 1 | 無関係 |
| `HAR (requestId OR "request id" OR "unique id" OR correlate) -type:vulnerability` ※ | 11 | HAR に ID を求めるものはない |

限界もあります。

- 閲覧が制限された issue は、ログインなしでは見えません。検索に出ないことは、存在しない証明にはなりません。
- 2013年から2018年4月までのコードの履歴は取得できませんでした。
- コメントまで読んだのは、関係が深い issue だけです。
