# Chromium への提案（BB-07）

Chromium 側で直してもらいたいことをまとめた資料です。
投稿はまだしていません。アカウントの用意と投稿はオーナーが行います。

## BB-07 の対象

BB-07 は「Chromium 本体へ、Cookie 拒否理由と CORS エラーの HAR 書き出し修正を提案する」です。
DevTools が書き出す HAR には、Cookie が拒否された理由と、CORS のどの検査で失敗したかが載らない見込みです。実機では未確認です。

| 提案 | 資料 | 状態（2026-12-28） |
| --- | --- | --- |
| **BB-07。** HAR に Cookie 拒否理由と CORS エラー理由を書き出す | [har-export-reasons.md](har-export-reasons.md)、投稿文の下書きは [issue-har-export-reasons.md](issue-har-export-reasons.md) | 課題の整理、再現手順、項目案まで。実機での再現、既存 issue の調査、ソースの確認は未実施 |
| 別の提案。拡張機能 API の2件 | この README の[下の節](#別の提案-拡張機能-api-の2件) | Chrome 159 と Edge 159 で検証済み。下の「提出前の確認」が残る |

> **対象を見直しました。** この資料は最初、BB-07 の定義がないまま「Chromium提案」という名前から対象を解釈し、
> 拡張機能 API の2件を BB-07 として準備していました（PR #142）。本来の対象は HAR の書き出しです。
> 2件は内容として有効なので、別の提案として残しています。
> ずれの内容は [har-export-reasons.md](har-export-reasons.md#pr-142-の資料とのずれ) にあります。

## 別の提案: 拡張機能 API の2件

Network+ は、DevTools 拡張機能 API の不足を自前の処理で補っています。その不足を Chromium 側で直してもらうための提案です。
BB-07 とは独立していて、どちらを先に出してもかまいません。この節から「確認できていないこと」までは、この2件についての記述です。

## 提出するもの

2件に分けて、1、2の順に出します。

| | 1. 不具合報告 | 2. 機能要望 |
| --- | --- | --- |
| 種類 | Bug | Feature Request |
| 題名 | `chrome.devtools.network: Request.getContent() fails after history.pushState()` | `chrome.devtools.network: add a stable request id and an onRequestStarted event` |
| 投稿文 | [issue-getcontent.md](issue-getcontent.md) の全文 | [issue-request-events.md](issue-request-events.md) の全文 |
| 添付 | [repro](repro/) の3ファイル | なし |
| コンポーネント | Chromium > Platform > DevTools > Extensions（ID 1456143） | 同じ |

**1の要点。** ページが `history.pushState()` などで URL だけを変えると、拡張機能は、それまでに受け取ったリクエストの応答の本文を
`getContent()` で読めなくなります。そのリクエストは DevTools の一覧に残り、応答の本文も DevTools が持っているので、API の不具合です。
原因の行を特定し、動作中の DevTools に修正を当てて、直ることも確かめました。

**2の要点。** 拡張機能は、リクエストが終わるまで何も知らされません。そのため `getHAR()` を繰り返し呼び、
どの項目が同じリクエストかを推測しています。リクエストの固定 ID と、開始を知らせるイベントを求めます。

1を先に出すのは、2の投稿文に1の番号を書くためです。

## 提出前の確認

1. **最新の Chrome で再現するか。** Chrome を更新し、リポジトリの直下で次のコマンドを実行します。

   ```sh
   node scripts/verify-devtools-getcontent.js --browser "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
   ```

   出力の左端の件数を、投稿文の表と比べます。文字数は違っていてかまいません。コマンドは example.com ではなく、手元のテスト用ページを使うためです。

   | 出力 | 次にすること |
   | --- | --- |
   | `REPRODUCED` で、件数がすべて表と同じ | 2へ進みます |
   | `REPRODUCED` で、`getHAR()` の行だけが `3 of 3` | この不具合の一部だけを直す変更（3の 8564090）が入った版と考えられます。[下の手順](#8564090-が取り込まれていた場合)に進みます |
   | `NOT REPRODUCED` | 不具合は直っています。1件目は出しません。2件目は、投稿文から `REPLACE_WITH_ISSUE_NUMBER` の項目を消して出します |
   | `INCONCLUSIVE` | 確認が途中で失敗しています。もう一度実行し、続くようなら提出を止めて原因を調べます |

2. **通常のウィンドウでも再現するか。** ここまでの確認は、画面を出さないヘッドレス実行だけです。
   `chrome://extensions/` で「デベロッパー モード」を有効にし、「パッケージ化されていない拡張機能を読み込む」で `docs/chromium-proposal/repro` を選びます。
   新しいタブで <https://example.com> を開き、DevTools の Console に出た件数を投稿文の表と比べます。

   - 同じなら、`issue-getcontent.md` の先頭にある Chrome の版と OS を、`chrome://version` の値に直します。
     「Additional information」の最初の文の後に、次の文を足します。

     ```text
     The steps above gave the same table in a normal window of the version named at the top.
     ```

   - 違っていたら、提出を止めて原因を調べます。

   終わったら、`chrome://extensions/` でこの拡張機能を削除します。残しておくと、DevTools を開くたびに動き、開いているページの URL を書き換えます。
3. **変更 [8564090](https://crrev.com/c/8564090) が取り込まれていないか。** 1件目の不具合の一部だけを直す、別の人の変更です。
   画面の題名の近くに `Merged` と出ていれば取り込み済みなので、[下の手順](#8564090-が取り込まれていた場合)に進みます。2026-12-25 の時点ではレビュー中でした。
   レビューの再開は1月中旬になりそうなので、それより前に出せば、今の投稿文のまま使える見込みです。
4. **投稿に使うアカウント。** 投稿文は誰でも読めます。ログインせずに見ると、報告者のメールアドレスは `ab...@example.com` のように一部だけ表示されます。
   ログインした人にどう見えるかは確認していません。アドレスを知られたくなければ、投稿用の Google アカウントを別に用意します。

### 8564090 が取り込まれていた場合

残る不具合は「受け取り済みの `Request` では読めない」だけになります。1件目には、それに合わせて書いた
[issue-getcontent-after-8564090.md](issue-getcontent-after-8564090.md) を使います。題名、添付、2件目の投稿文は変わりません。

1. 提出前の確認の1で `getHAR()` の行が `0 of 3` だったら、変更はまだ手元の Chrome に届いていません。
   Chrome Canary を入れ、次のコマンドで `3 of 3` になることを確かめます。Canary でも `0 of 3` なら、数日待ってやり直します。

   ```sh
   node scripts/verify-devtools-getcontent.js --browser "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary"
   ```

2. `3 of 3` になった Chrome で、提出前の確認の2を行います。版と OS は `REPLACE_WITH_CHROME_VERSION` と `REPLACE_WITH_OS` に書き入れます。文は足しません。
3. 8564090 の `ExtensionServer.ts` の差分を開き、`inspectedURLChanged()` に `this.requestIds = new Map();` が足されていることを確かめます。
   投稿文は、2026-12-25 時点の差分をもとに書いたものです。違っていたら、「Cause」と「Possible fix」を直してから出します。

## 提出手順

1. <https://goo.gle/devtools-bug> を開き、Google アカウントでログインします。「Defect from user」という投稿画面が開くはずです。
2. コンポーネントは DevTools（1457055）になっているので、Extensions（1456143）に変えます。
   変えられなければ、投稿文の先頭に `Component: DevTools > Extensions` と書きます。
3. 題名を入れます。本文欄は、はじめから入っている雛形を消してから、1件目の投稿文を貼ります。
   エディターで開いた元のテキストをコピーしてください。プレビュー画面からコピーすると書式が失われます。
   Markdown の切り替えがあれば、有効にします。
4. `repro` の `manifest.json`、`devtools.html`、`devtools.js` を添付して送信し、発行された番号を控えます。
5. 1〜3をもう一度行います。今度は2件目の題名と投稿文を使います。添付はありません。
6. 貼り付けた投稿文の `REPLACE_WITH_ISSUE_NUMBER` を、4で控えた番号に書き換えます。
7. 種類を Feature Request に変えて、送信します。変えられなければ、Bug のままでかまいません。
   過去の似た要望2件も Bug として出され、チームが数日のうちに種類を変えています。

## 提出後

- **8564090 の関係者に知らせる（任意）。** 同じ箇所を触っているので、<https://issues.chromium.org/issues/573244956> に次のコメントを付けると、
  二重の修正を防げます。`REPLACE_WITH_ISSUE_NUMBER` は1件目の番号に書き換えます。

  ```text
  Change 8564090 empties requestIds in ExtensionServer.inspectedURLChanged(). After it, Request objects that an extension received before a URL change still fail in getContent(). I filed https://issues.chromium.org/issues/REPLACE_WITH_ISSUE_NUMBER for that part, with a reproduction and a possible fix that covers both cases.
  ```

- **放置で閉じられるのを防ぐ。** 担当者がいないまま3年を超え、90日を超えて更新がなく、投票（+1）と CC（更新通知を受け取る人）の合計が
  10未満の issue は、[チームの規則](https://chromium.googlesource.com/devtools/devtools-frontend/+/refs/heads/main/docs/policy/slow-close.md)で閉じられます。
  3年が近づいても直っていなければ、最新の Chrome で再現した結果をコメントします。
- **直ったら。** 提出前の確認の1のコマンドが `NOT REPRODUCED` に変わります。Network+ で外せる処理は [alternatives.md](alternatives.md#4-直るまでの回避策) にあります。

## 検証の記録

2026-12-25（日本時間）に、Chrome 159.0.8154.113 と Edge 159.0.4402.72 で実行しました。
macOS（Darwin 27.2.0、Apple M6）のヘッドレス実行で、測定時間のほかは両ブラウザで同じ結果です。

| 確かめたこと | 結果 |
| --- | --- |
| 1件目の投稿文の手順。手元のテスト用ページと <https://example.com> | 毎回再現。URL 変更後に応答の本文を読めたのは、受け取り済みの `Request` で 0/3、取り直した `getHAR()` の項目で 0/3。比較用の3行はすべて成功 |
| 同じ症状になる操作 | `pushState()`、`replaceState()`、`#` 以降の変更、`pushState()` の後の `history.back()`、URL が変わらない `pushState()`。Keep log（以前の名前は Preserve log）が有効なら、再読み込みとページ移動も |
| 症状が出ない操作 | iframe の中での `pushState()` |
| 提案する修正 | URL 変更後も、受け取り済みの `Request` と `getHAR()` の項目の両方で 20/20。修正なしでは 0/20 |
| 8564090 と同じ動作 | 受け取り済みの `Request` は 0/3 のまま、`getHAR()` の項目は 3/3 |
| 終わっていないリクエスト | 3秒かかる応答は3.0秒後、20秒開いた `EventSource` は閉じた後に初めて通知。`getHAR()` には開始から3ミリ秒以内に載る |
| `getHAR()` の項目の見分け | 同じリクエストを10件同時に送ると、URL、メソッド、`startedDateTime` の組は1〜2種類だけ |
| `getHAR()` の所要時間と大きさ | 完了したリクエストが1,000件で17〜21ミリ秒、2 MB 強。5,000件で86〜110ミリ秒、11 MB。15回呼んだ中央値で、各ブラウザ2回ずつ測定 |

1件目の手順は、提出前の確認の1のコマンドでいつでも再実行できます。ほかの実験に使ったスクリプトは一時的なもので、残していません。
修正の当て方は [alternatives.md](alternatives.md#付録-修正の試し方) に記録しました。

## 確認できていないこと

- 通常のウィンドウ、macOS 以外の OS、159 以外の版での再現。
- 修正を組み込んだ DevTools のビルドと、DevTools 側のテスト。
- 8564090 が実際に入った Chrome での動作。`issue-getcontent-after-8564090.md` の表は、159 に同じ動作をさせて得た件数です。
- 先読み（プリレンダー）済みのページへ移ったときの、修正の動作。
- 投稿画面の実際の表示。ログインが必要なため開いていません。
- 閲覧が制限された issue に、同じ報告があるかどうか。

## ファイル

| ファイル | 内容 |
| --- | --- |
| [har-export-reasons.md](har-export-reasons.md) | BB-07 の課題整理、再現手順、HAR 項目案、パッチの当たり、提出前の手順 |
| [issue-har-export-reasons.md](issue-har-export-reasons.md) | BB-07 の投稿文の下書き（英語）。未確認の箇所を埋めるまで投稿しない |
| [issue-getcontent.md](issue-getcontent.md)、[issue-request-events.md](issue-request-events.md) | 拡張機能 API の2件の投稿文（英語） |
| [issue-getcontent-after-8564090.md](issue-getcontent-after-8564090.md) | 8564090 が取り込まれた後に使う、1件目の投稿文 |
| [repro](repro/) | 不具合を再現する拡張機能。DevTools を開くと自動で動く |
| [verify-devtools-getcontent.js](../../scripts/verify-devtools-getcontent.js) | 再現を自動で確かめるスクリプト |
| [related-issues.md](related-issues.md) | 拡張機能 API の2件についての、既存 issue の調査 |
| [alternatives.md](alternatives.md) | 拡張機能 API の2件についての、代替案の比較 |
