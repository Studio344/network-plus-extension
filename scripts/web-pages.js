'use strict';

// The static pages of Network+ Web, each in two languages: one guide per task,
// for someone who searched for a HAR viewer, a HAR sanitizer or a SAZ viewer,
// and one page about a team edition that is only under consideration.
//
// They run no script. Each explains one task, links into the viewer, and
// carries its own title, description, canonical address, language alternates,
// Open Graph tags and structured data. Copy here states only what the viewer
// does today; docs/web.md and docs/privacy.md are the sources.

const SITE_URL = 'https://studio344.github.io/network-plus-extension/';
const SITE_NAME = 'Network+ Web';
const REPOSITORY_URL = 'https://github.com/Studio344/network-plus-extension';
const STORE_LINKS = Object.freeze({
  chrome: 'https://chromewebstore.google.com/detail/mhidipnhdnonbjkfklcohmnnmfggjlpo',
  edge: 'https://microsoftedge.microsoft.com/addons/detail/network-for-devtools/dhmafmhaagefmichhmmkknapalhmlmal',
});
// The donation pages the README, FUNDING.yml and the panel's Support dialog already link to.
const SUPPORT_LINKS = Object.freeze({
  sponsors: 'https://github.com/sponsors/himiyosh',
  gumroad: 'https://himiyosh.gumroad.com/coffee',
});
// Interest is registered as a public GitHub issue (.github/ISSUE_TEMPLATE/team-interest.yml).
// GitHub offers a form only once it is on the default branch, so merge to main before publishing.
const TEAM_INTEREST_URL = REPOSITORY_URL + '/issues/new?template=team-interest.yml';
const LANGUAGES = Object.freeze(['en', 'ja']);

// Network+ Web with the sample capture open, as tests/web-browser.test.js photographs it.
// The picture on each page and its share image.
const SHOTS = Object.freeze({
  'sample-detail': 'web/shots/sample-detail.png',
  'sample-export': 'web/shots/sample-export.png',
});
const SHOT_SIZE = Object.freeze({ width: 1280, height: 800 });

// The guide pages need nothing but their stylesheets and pictures.
const PAGE_CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "style-src 'self'",
  "img-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

const SHARED = Object.freeze({
  en: {
    locale: 'en_US',
    languageGroup: 'Language',
    sample: 'Try the sample capture',
    opensHere:
      'Both go to Network+ Web in this tab. You choose the file there; it is read in the browser and is not uploaded.',
    stepsTitle: 'Steps',
    limitsTitle: 'What it does not do',
    faqTitle: 'Questions',
    shotCaption: 'Network+ Web with the sample capture open. It is the same panel as the DevTools extension.',
    extTitle: 'Recording live traffic',
    extBody:
      'Network+ Web opens saved captures only. To record requests as they happen, install Network+ for DevTools, the same workbench as a panel in Chrome and Edge DevTools.',
    storeChrome: 'Get it on the Chrome Web Store',
    storeEdge: 'Get it on Edge Add-ons',
    guidesTitle: 'Other guides',
    viewerGuidesTitle: 'Guides to Network+ Web',
    home: 'Network+ Web: open a capture',
    homeSummary: 'Drop a file or choose one.',
    footPrivacy: 'Privacy notice',
    footSource: 'Source on GitHub',
    footIssue: 'Report a problem',
    footLicense: 'MIT license',
    footTeam: 'Team edition (under consideration)',
    supportTitle: 'Support Network+',
    supportBody:
      'Every feature of Network+ is free, with or without a contribution. If it has been useful to you, you can support its development through GitHub Sponsors or Gumroad Coffee. Any payment is handled on those sites.',
    supportSponsors: 'GitHub Sponsors',
    supportGumroad: 'Gumroad Coffee',
    uploadQuestion: 'Is the file uploaded anywhere?',
    uploadAnswer:
      'No. The file is read inside the browser tab. The viewer page carries a content security policy that makes the browser refuse fetch, XHR, WebSocket, beacon and form requests from the page, and the site has no analytics, advertising or accounts.',
    installQuestion: 'Do I need to install anything or sign in?',
    installAnswer: 'No. Network+ Web is a static page, free to use, and its source is public under the MIT license.',
  },
  ja: {
    locale: 'ja_JP',
    languageGroup: '表示言語',
    sample: 'サンプルで試す',
    opensHere:
      'どちらも、このタブで Network+ Web に移動します。ファイルは移動先で選びます。ブラウザーの中で読み込み、アップロードしません。',
    stepsTitle: '手順',
    limitsTitle: 'できないこと',
    faqTitle: 'よくある質問',
    shotCaption: 'サンプルを開いた Network+ Web の画面です。DevTools拡張機能と同じパネルです。',
    extTitle: 'ライブ通信を記録するには',
    extBody:
      'Network+ Web で開けるのは保存済みの記録だけです。通信をその場で記録するには、同じ画面をChromeとEdgeのDevToolsで使える Network+ for DevTools をインストールしてください。',
    storeChrome: 'Chrome ウェブストアで入手',
    storeEdge: 'Edge アドオンで入手',
    guidesTitle: 'ほかのガイド',
    viewerGuidesTitle: 'Network+ Web のガイド',
    home: 'Network+ Web: 記録を開く',
    homeSummary: 'ファイルをドロップするか選びます。',
    footPrivacy: 'プライバシー通知',
    footSource: 'GitHubのソース',
    footIssue: '不具合を報告',
    footLicense: 'MITライセンス',
    footTeam: 'チーム版（検討中）',
    supportTitle: 'Network+ を支援する',
    supportBody:
      'Network+ は全機能を無料で使えます。支援の有無で使える機能は変わりません。役に立ったと感じたら、GitHub Sponsors または Gumroad Coffee から開発を支援できます。支払いは各サイトで行われます。',
    supportSponsors: 'GitHub Sponsors',
    supportGumroad: 'Gumroad Coffee',
    uploadQuestion: 'ファイルはどこかにアップロードされますか？',
    uploadAnswer:
      'いいえ。ファイルはブラウザーのタブの中で読み込みます。ビューアーのページにはコンテンツセキュリティポリシーがあり、ページからの fetch・XHR・WebSocket・ビーコン・フォーム送信をブラウザーが拒否します。アクセス解析、広告、アカウントもありません。',
    installQuestion: 'インストールやサインインは必要ですか？',
    installAnswer: 'いいえ。Network+ Web は静的なページで、無料で使えます。ソースはMITライセンスで公開しています。',
  },
});

const PAGES = Object.freeze([
  {
    slug: 'har-viewer',
    shot: 'sample-detail',
    en: {
      name: 'HAR viewer',
      title: 'HAR viewer that keeps the file in your browser | Network+ Web',
      description:
        'Open a HAR file in your browser tab and search its URLs, headers and bodies. The file is read locally and is not uploaded. No install, no sign-in.',
      heading: 'View a HAR file without uploading it',
      lead: 'Network+ Web opens a HAR saved from browser DevTools inside this browser tab. You get a request list to search and filter, with the headers, body and timing of each request.',
      open: 'Open a HAR file',
      summary: 'Open a HAR saved from browser DevTools and find the request that failed.',
      shotAlt:
        'Network+ Web with the sample capture open: twelve requests in a list, and the headers of the failed order request beside it.',
      steps: [
        'In Chrome or Edge DevTools, open the Network tab, reproduce the problem, and export the requests as a HAR file.',
        'Open Network+ Web and drop the file anywhere on the page, or pick it with Choose a file.',
        'Search for a keyword, filter by status, and select a request to read its headers, body and timing.',
      ],
      factsTitle: 'What you can do with the HAR',
      facts: [
        [
          'Search the whole capture',
          'Search URLs, headers and bodies with several keywords at once, and filter by column.',
        ],
        [
          'Read each request closely',
          'Headers, formatted JSON, timing on a timeline, WebSocket messages, and two requests compared side by side.',
        ],
        [
          'Pass it on with secrets removed',
          'Copy and export are sanitized by default, so tokens and cookies are redacted in what you share.',
        ],
      ],
      limits: [
        'It does not record traffic. Recording needs the DevTools extension below.',
        'It does not keep the capture. The capture is held in memory and is gone when you close the tab.',
        'A very large file is limited by the memory a browser tab can use.',
      ],
      faq: [['Which files can it open?', 'HAR files (.har) and Fiddler session archives (.saz).']],
    },
    ja: {
      name: 'HARビューアー',
      title: 'アップロードしないHARビューアー | Network+ Web',
      description:
        'HARファイルをブラウザーのタブで開き、URL・ヘッダー・本文を検索できます。ファイルは端末の中で読み込み、アップロードしません。インストールもサインインも不要です。',
      heading: 'HARファイルをアップロードせずに開く',
      lead: 'Network+ Web は、ブラウザーのDevToolsで保存したHARを、このブラウザーのタブの中で開きます。通信の一覧を検索と絞り込みで探し、各通信のヘッダー・本文・タイミングを読めます。',
      open: 'HARファイルを開く',
      summary: 'ブラウザーのDevToolsで保存したHARを開き、失敗した通信を見つけます。',
      shotAlt:
        'サンプルを開いた Network+ Web の画面。12件の通信の一覧と、その横に失敗した注文リクエストのヘッダーが表示されています。',
      steps: [
        'ChromeまたはEdgeのDevToolsで「ネットワーク」タブを開き、問題を再現してから、通信をHARファイルとしてエクスポートします。',
        'Network+ Web を開き、ページのどこかにファイルをドロップするか、「ファイルを選ぶ」で選びます。',
        'キーワードで検索し、ステータスで絞り込み、通信を選んでヘッダー・本文・タイミングを読みます。',
      ],
      factsTitle: 'HARを開いてできること',
      facts: [
        ['記録全体を検索する', 'URL・ヘッダー・本文を複数のキーワードで同時に検索し、列ごとに絞り込めます。'],
        [
          '通信を詳しく読む',
          'ヘッダー、整形済みJSON、タイムライン上のタイミング、WebSocketのメッセージを読み、2件の通信を横に並べて比較できます。',
        ],
        [
          '秘密を伏せて渡す',
          'コピーとエクスポートはサニタイズ済みが既定なので、共有する内容ではトークンやCookieが伏せられます。',
        ],
      ],
      limits: [
        '通信の記録はできません。記録には下のDevTools拡張機能が必要です。',
        '開いたファイルの内容は保存しません。メモリー上にだけあり、タブを閉じると消えます。',
        '非常に大きなファイルは、ブラウザーのタブが使えるメモリーの範囲に限られます。',
      ],
      faq: [['どのファイルを開けますか？', 'HARファイル（.har）と、Fiddlerのセッションアーカイブ（.saz）です。']],
    },
  },
  {
    slug: 'har-sanitizer',
    shot: 'sample-export',
    illustration: true,
    en: {
      name: 'HAR sanitizer',
      title: 'HAR sanitizer: redact secrets before you share | Network+ Web',
      description:
        'Redact tokens, cookies, API keys and query values from a HAR file before you share it. It runs in your browser tab and the file is not uploaded.',
      heading: 'Sanitize a HAR file before you share it',
      lead: 'A HAR can hold what the browser sent: session cookies, bearer tokens, API keys. Network+ Web redacts these in the file it exports, inside your browser tab. Read the export before you attach it to a ticket.',
      open: 'Open a HAR file',
      summary: 'Redact tokens, cookies and query values before a HAR goes into a ticket.',
      shotAlt:
        'The export dialog of Network+ Web over the sample capture, with Export sanitized HAR as its main button.',
      steps: [
        'Open Network+ Web and drop the HAR anywhere on the page.',
        'Select Export network data in the toolbar and choose Export sanitized HAR, the default.',
        'Read the exported file before you share it.',
      ],
      factsTitle: 'What the sanitized export changes',
      facts: [
        [
          'Secrets found by their shape',
          'Values shaped like tokens, API keys, private keys, card numbers and e-mail addresses are redacted.',
        ],
        [
          'Fields redacted as a whole',
          'Cookie values, URL credentials, most query values and most header values are redacted. Only JSON and URL-encoded form bodies of up to 256 KiB are kept: plain-text, HTML, XML, CSS and JavaScript bodies, JSON with very many values and WebSocket messages are left out.',
        ],
        [
          'What stays for the investigation',
          'Request IDs, retry and rate-limit headers and CORS headers are kept, so the failure can still be investigated.',
        ],
      ],
      illustrationTitle: 'Before and after',
      illustrationNote: 'An illustration, not your data.',
      limitsTitle: 'What sanitizing cannot promise',
      limits: [
        'Secrets are found by their shape, which cannot catch everything. A short code, a name or a secret written as ordinary words can remain.',
        'The full export is still offered, behind a warning, and is not sanitized.',
      ],
      faq: [
        ['Can I sanitize a SAZ?', 'Yes. Open it the same way and export it. The exported file is a sanitized HAR.'],
      ],
    },
    ja: {
      name: 'HARサニタイザー',
      title: 'HARサニタイザー: 共有前に秘密の値を伏せる | Network+ Web',
      description:
        'HARファイルを共有する前に、トークン・Cookie・APIキー・クエリ値を伏せます。ブラウザーのタブの中で動き、ファイルはアップロードしません。',
      heading: 'HARファイルを共有する前にサニタイズする',
      lead: 'HARには、セッションCookie、Bearerトークン、APIキーなど、ブラウザーが送った内容が入っていることがあります。Network+ Web は、エクスポートするファイルからこれらの値をブラウザーのタブの中で伏せます。チケットに添付する前に、内容を確認してください。',
      open: 'HARファイルを開く',
      summary: 'HARをチケットに添付する前に、トークン・Cookie・クエリ値を伏せます。',
      shotAlt:
        'サンプルを開いた Network+ Web のエクスポートダイアログ。主ボタンは「Export sanitized HAR」（サニタイズ済み HAR をエクスポート）です。',
      steps: [
        'Network+ Web を開き、ページのどこかにHARをドロップします。',
        'ツールバーの「ネットワークデータをエクスポート」を選び、既定の「サニタイズ済み HAR をエクスポート」を選びます。',
        '共有する前に、エクスポートしたファイルの内容を確認します。',
      ],
      factsTitle: 'サニタイズ済みエクスポートで変わること',
      facts: [
        ['形から見つける秘密', 'トークン、APIキー、秘密鍵、カード番号、メールアドレスの形をした値を伏せます。'],
        [
          '項目ごと伏せるもの',
          'Cookieの値、URLの認証情報、大半のクエリ値とヘッダー値を伏せます。本文は256 KiBまでのJSONとURLエンコード形式のフォームだけを残し、プレーンテキスト・HTML・XML・CSS・JavaScriptの本文、値が非常に多いJSON、WebSocketのメッセージは含めません。',
        ],
        [
          '調査のために残すもの',
          'リクエストID、リトライやレート制限のヘッダー、CORSヘッダーは残るので、不具合の調査は続けられます。',
        ],
      ],
      illustrationTitle: 'サニタイズの前と後',
      illustrationNote: 'これは説明用の例で、実際のデータではありません。',
      limitsTitle: 'サニタイズで保証できないこと',
      limits: [
        '秘密の値は形から見つけるため、すべては検出できません。短いコード、名前、普通の単語で書かれた秘密は残ることがあります。',
        '完全版のエクスポートも警告を挟んで選べます。完全版はサニタイズされません。',
      ],
      faq: [
        [
          'SAZもサニタイズできますか？',
          'はい。同じ手順で開いてエクスポートしてください。エクスポートされるのはサニタイズ済みのHARです。',
        ],
      ],
    },
  },
  {
    slug: 'saz-viewer',
    shot: 'sample-detail',
    en: {
      name: 'SAZ viewer',
      title: 'SAZ viewer: open Fiddler archives in the browser | Network+ Web',
      description:
        'Open a Fiddler .saz session archive in your browser, without Fiddler. Search the requests and read their headers and bodies. The file is not uploaded.',
      heading: 'Open a Fiddler SAZ file without Fiddler',
      lead: 'Someone sent you a .saz and Fiddler is not on your machine. Network+ Web reads the archive inside this browser tab and lists its sessions as requests you can search, filter and inspect.',
      open: 'Open a SAZ file',
      summary: 'Read a Fiddler session archive in the browser, without Fiddler.',
      shotAlt:
        'Network+ Web with the sample capture open: twelve requests in a list, and the headers of the failed order request beside it.',
      steps: [
        'Open Network+ Web and drop the .saz anywhere on the page, or pick it with Choose a file.',
        'Search for a keyword, filter by status, and select a session to read its request and response.',
        'To pass it on, export it. The export is a HAR, sanitized by default.',
      ],
      factsTitle: 'What is read from the archive',
      facts: [
        [
          'Requests and responses',
          'The headers and body of each session, including bodies saved gzip- or deflate-compressed or chunked, and binary bodies with their exact bytes.',
        ],
        ['Times', 'The start time, duration and timing phases Fiddler recorded for each session.'],
        [
          'Incomplete sessions',
          'A session with only a request or only a response, such as an aborted request, is kept.',
        ],
      ],
      limits: [
        'It does not record traffic or change sessions. It reads a saved archive.',
        'An archive can be up to 32 MiB, with up to 20,000 entries and 64 MiB once unpacked. If one request or response in it is over 4 MiB, the archive does not open.',
        'A body compressed with br or zstd, or one over 16 MiB once decompressed, is kept as stored and is not decoded.',
      ],
      faq: [
        [
          'Can I convert a SAZ to a HAR?',
          'Yes. Open the SAZ and export it. The exported file is a HAR, sanitized unless you choose the full export.',
        ],
      ],
    },
    ja: {
      name: 'SAZビューアー',
      title: 'SAZビューアー: FiddlerなしでSAZを開く | Network+ Web',
      description:
        'Fiddlerのセッションアーカイブ（.saz）を、Fiddlerなしでブラウザーで開けます。通信を検索し、ヘッダーと本文を読めます。ファイルはアップロードしません。',
      heading: 'FiddlerのSAZファイルをFiddlerなしで開く',
      lead: '.saz を受け取ったものの、手元にFiddlerがない場合に使えます。Network+ Web は、アーカイブをこのブラウザーのタブの中で読み込み、セッションを通信の一覧として表示します。検索、絞り込み、詳細の確認ができます。',
      open: 'SAZファイルを開く',
      summary: 'Fiddlerのセッションアーカイブを、Fiddlerなしでブラウザーで読みます。',
      shotAlt:
        'サンプルを開いた Network+ Web の画面。12件の通信の一覧と、その横に失敗した注文リクエストのヘッダーが表示されています。',
      steps: [
        'Network+ Web を開き、ページのどこかに .saz をドロップするか、「ファイルを選ぶ」で選びます。',
        'キーワードで検索し、ステータスで絞り込み、セッションを選んでリクエストとレスポンスを読みます。',
        'ほかの人に渡すときはエクスポートします。エクスポートされるのはHARで、既定でサニタイズ済みです。',
      ],
      factsTitle: 'アーカイブから読み込む内容',
      facts: [
        [
          'リクエストとレスポンス',
          '各セッションのヘッダーと本文を読み込みます。gzip・deflate圧縮やチャンク形式で保存された本文も読め、バイナリの本文はバイト列をそのまま保ちます。',
        ],
        ['タイミング', 'Fiddlerが記録した各セッションの開始時刻、所要時間、タイミングの内訳を表示します。'],
        ['不完全なセッション', '中断された通信など、リクエストだけ、またはレスポンスだけのセッションも残します。'],
      ],
      limits: [
        '通信の記録やセッションの編集はできません。保存済みのアーカイブを読むだけです。',
        'アーカイブは32 MiBまで、エントリーは20,000件まで、展開後の合計は64 MiBまでです。4 MiBを超えるリクエストかレスポンスが1件でもあると、アーカイブを開けません。',
        'brまたはzstdで圧縮された本文と、展開すると16 MiBを超える本文は、保存されたバイト列のまま扱い、展開しません。',
      ],
      faq: [
        [
          'SAZをHARに変換できますか？',
          'はい。SAZを開いてエクスポートしてください。エクスポートされるのはHARで、完全版を選ばない限りサニタイズ済みです。',
        ],
      ],
    },
  },
]);

// The team edition does not exist. The page says so, names no price or date, and
// links to a public issue form; it collects nothing itself.
const TEAM_PAGE = Object.freeze({
  slug: 'team',
  // Only for link previews: the page shows no picture, because there is nothing to photograph.
  shot: 'sample-export',
  shotAlt: { en: PAGES[1].en.shotAlt, ja: PAGES[1].ja.shotAlt },
  en: {
    title: 'Team edition for support desks (under consideration) | Network+',
    description:
      'A team edition of Network+ for support desks is under consideration: managed policies, a redaction record and a findings summary. Say if you would use it.',
    heading: 'A team edition for support desks is under consideration',
    lead: 'Support desks receive captures from many customers and have to handle each one the same way. We are considering an edition of Network+ for that work. It does not exist yet, and we want to know whether it would be useful before building it.',
    register: 'Register interest on GitHub',
    registerNote:
      'Opens an issue form on GitHub in a new tab. You need a GitHub account, and what you post there is public. This page collects nothing.',
    factsTitle: 'What it would add',
    facts: [
      [
        'Managed policies',
        'An administrator would choose the sanitizing, export and retention options once and distribute them to the whole team.',
      ],
      [
        'Redaction record',
        'An export would state which redaction rules were applied, so whoever receives the file can check how it was handled. It could not prove that no secret remains.',
      ],
      [
        'Findings summary',
        'The likely cause of a failure and the evidence for it would be written up as a short summary for a ticket.',
      ],
    ],
    statusTitle: 'Where this stands',
    status: [
      'None of the team features can be used today. They may change, or not be built.',
      'No price and no release date have been decided.',
      'Network+ as it is today is not affected. Every feature is free.',
    ],
    stepsTitle: 'How to register interest',
    steps: [
      'Open the form with the button above and sign in to GitHub.',
      'Choose the parts your team would use and roughly how many people would use them.',
      'Leave out personal, company and customer names and any captured traffic, tick the confirmations, then submit.',
    ],
    faq: [
      [
        'Does registering commit me to anything?',
        'No. It is not an order or a reservation. The answers are used to decide whether to build the edition.',
      ],
      [
        'Can I change or withdraw what I posted?',
        'You can edit or close your issue on GitHub at any time. A closed issue stays public.',
      ],
    ],
  },
  ja: {
    title: 'サポート窓口向けチーム版（検討中） | Network+',
    description:
      'Network+ のサポート窓口向けチーム版を検討しています。候補は管理ポリシーの配布、秘匿化の記録、所見の要約です。使ってみたいチームの声を集めています。',
    heading: 'サポート窓口向けのチーム版を検討しています',
    lead: 'サポート窓口には多くのお客様から通信の記録が届き、どれも同じ基準で扱う必要があります。その仕事に向けた Network+ のチーム版を検討しています。まだ提供していません。作る前に、役に立つかどうかを知りたいと考えています。',
    register: 'GitHubで関心を登録',
    registerNote:
      'GitHubのIssueフォームを新しいタブで開きます。GitHubアカウントが必要で、投稿した内容は公開されます。フォームの項目は英語ですが、日本語で記入できます。このページ自体は何も収集しません。',
    factsTitle: '追加を検討している機能',
    facts: [
      [
        '管理ポリシーの配布',
        '管理者がサニタイズ、エクスポート、保持件数の設定を一度決め、チーム全員に配布できるようにします。',
      ],
      [
        '秘匿化の記録',
        'どの秘匿化ルールを適用したかをエクスポートに記録し、受け取った人が扱い方を確認できるようにします。秘密が一つも残っていないことの証明にはなりません。',
      ],
      ['所見の要約', '失敗の原因として考えられることとその根拠を、チケットに貼れる短い要約にまとめます。'],
    ],
    statusTitle: '現在の状況',
    status: [
      'チーム版の機能は、今は使えません。内容が変わることも、作らないこともあります。',
      '価格と提供時期は決まっていません。',
      '現在の Network+ には影響しません。全機能を無料で使えます。',
    ],
    stepsTitle: '関心を登録する手順',
    steps: [
      '上のボタンからフォームを開き、GitHubにサインインします。',
      'チームで使いたい機能と、使う人数の目安を選びます。',
      '個人名、会社名、お客様の名前、実際の通信内容を含めずに記入し、確認欄にチェックを入れて送信します。',
    ],
    faq: [
      [
        '登録すると何か義務が生じますか？',
        'いいえ。注文や予約ではありません。回答は、チーム版を作るかどうかの判断に使います。',
      ],
      [
        '投稿した内容を変更・取り下げできますか？',
        'GitHubでいつでも編集やクローズができます。クローズしたIssueも公開されたままです。',
      ],
    ],
  },
});

const escapeHtml = (value) =>
  String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// A data block cannot run, but "</script" inside it would still end the element.
const jsonLd = (value) =>
  `<script type="application/ld+json">${JSON.stringify(value).replace(/</g, '\\u003c')}</script>`;

const pagePath = (slug, language) => (language === 'en' ? '' : language + '/') + slug + '.html';
const pageUrl = (slug, language) => SITE_URL + pagePath(slug, language);
const shotPath = (shot) => 'og/' + shot + '.png';

// The viewer itself, as structured data. No rating or review is claimed.
const applicationLd = (description, language) => ({
  '@type': 'WebApplication',
  '@id': SITE_URL + '#app',
  name: SITE_NAME,
  url: SITE_URL,
  description,
  inLanguage: language,
  applicationCategory: 'DeveloperApplication',
  operatingSystem: 'Any',
  browserRequirements: 'Requires JavaScript.',
  isAccessibleForFree: true,
  offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
  license: 'https://opensource.org/license/mit',
  sameAs: [REPOSITORY_URL, STORE_LINKS.chrome, STORE_LINKS.edge],
});

function socialTags({ title, description, url, locale, alternateLocale, shot, shotAlt }) {
  return [
    '<meta property="og:type" content="website"/>',
    `<meta property="og:site_name" content="${SITE_NAME}"/>`,
    `<meta property="og:title" content="${escapeHtml(title)}"/>`,
    `<meta property="og:description" content="${escapeHtml(description)}"/>`,
    `<meta property="og:url" content="${url}"/>`,
    `<meta property="og:locale" content="${locale}"/>`,
    ...(alternateLocale ? [`<meta property="og:locale:alternate" content="${alternateLocale}"/>`] : []),
    `<meta property="og:image" content="${SITE_URL + shotPath(shot)}"/>`,
    `<meta property="og:image:width" content="${SHOT_SIZE.width}"/>`,
    `<meta property="og:image:height" content="${SHOT_SIZE.height}"/>`,
    `<meta property="og:image:alt" content="${escapeHtml(shotAlt)}"/>`,
    '<meta name="twitter:card" content="summary_large_image"/>',
  ];
}

const INDEX = Object.freeze({
  title: 'Network+ Web: HAR, SAZ and Playwright trace viewer in the browser',
  description:
    'Open HAR, SAZ and Playwright trace files in your browser tab. The file is not uploaded. Search, filter, inspect and export with secrets redacted.',
  shotAlt: PAGES[0].en.shotAlt,
});

// Added to the head of the viewer page, after the policy.
function indexHeadTags() {
  return [
    `<meta name="description" content="${escapeHtml(INDEX.description)}"/>`,
    `<link rel="canonical" href="${SITE_URL}"/>`,
    ...socialTags({
      title: INDEX.title,
      description: INDEX.description,
      url: SITE_URL,
      locale: SHARED.en.locale,
      alternateLocale: SHARED.ja.locale,
      shot: 'sample-detail',
      shotAlt: INDEX.shotAlt,
    }),
    jsonLd({ '@context': 'https://schema.org', ...applicationLd(INDEX.description, LANGUAGES) }),
  ];
}

const EXTERNAL = 'target="_blank" rel="noopener noreferrer"';
// Pages for Japanese sit one directory down.
const baseOf = (language) => (language === 'en' ? '' : '../');
const viewerOf = (language) => `${baseOf(language) || './'}?lang=${language}`;
const item = ([term, detail]) =>
  `          <div>\n            <dt>${escapeHtml(term)}</dt>\n            <dd>${escapeHtml(detail)}</dd>\n          </div>`;
const listItems = (items) => items.map((text) => `          <li>${escapeHtml(text)}</li>`).join('\n');

const faqLd = (faq) => ({
  '@type': 'FAQPage',
  mainEntity: faq.map(([question, answer]) => ({
    '@type': 'Question',
    name: question,
    acceptedAnswer: { '@type': 'Answer', text: answer },
  })),
});

function renderFaq(faq, language) {
  return `    <section class="web-faq" aria-labelledby="pageFaqTitle">
      <h2 id="pageFaqTitle">${escapeHtml(SHARED[language].faqTitle)}</h2>
      <dl>
${faq.map(item).join('\n')}
      </dl>
    </section>`;
}

function renderGuideList(pages, language, title) {
  const base = baseOf(language);
  const shared = SHARED[language];
  const guides = pages
    .map((page) =>
      item([page[language].name, page[language].summary]).replace(
        `<dt>${escapeHtml(page[language].name)}</dt>`,
        `<dt><a href="${base}${pagePath(page.slug, language)}">${escapeHtml(page[language].name)}</a></dt>`,
      ),
    )
    .join('\n');
  return `    <section class="web-guides" aria-labelledby="pageGuidesTitle">
      <h2 id="pageGuidesTitle">${escapeHtml(title)}</h2>
      <dl>
${guides}
          <div>
            <dt><a href="${viewerOf(language)}">${escapeHtml(shared.home)}</a></dt>
            <dd>${escapeHtml(shared.homeSummary)}</dd>
          </div>
      </dl>
    </section>`;
}

/**
 * The document around a page: head, header, the Support section and the footer.
 * @param {{ slug: string, shot: string, shotAlt: string, title: string, description: string }} page
 * @param {'en' | 'ja'} language
 * @param {{ main: string, structuredData: object[] }} content
 */
function renderDocument(page, language, { main, structuredData }) {
  const shared = SHARED[language];
  const other = language === 'en' ? 'ja' : 'en';
  const base = baseOf(language);
  const url = pageUrl(page.slug, language);

  const head = [
    '<meta charset="utf-8"/>',
    `<meta http-equiv="Content-Security-Policy" content="${PAGE_CONTENT_SECURITY_POLICY}"/>`,
    '<meta name="referrer" content="no-referrer"/>',
    '<meta name="viewport" content="width=device-width, initial-scale=1"/>',
    `<title>${escapeHtml(page.title)}</title>`,
    `<meta name="description" content="${escapeHtml(page.description)}"/>`,
    `<link rel="canonical" href="${url}"/>`,
    ...LANGUAGES.map((code) => `<link rel="alternate" hreflang="${code}" href="${pageUrl(page.slug, code)}"/>`),
    `<link rel="alternate" hreflang="x-default" href="${pageUrl(page.slug, 'en')}"/>`,
    ...socialTags({
      title: page.title,
      description: page.description,
      url,
      locale: shared.locale,
      alternateLocale: SHARED[other].locale,
      shot: page.shot,
      shotAlt: page.shotAlt,
    }),
    `<link rel="icon" type="image/png" sizes="48x48" href="${base}icons/icon48.png"/>`,
    `<link rel="stylesheet" href="${base}web.css"/>`,
    `<link rel="stylesheet" href="${base}pages.css"/>`,
    jsonLd({
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'WebPage',
          '@id': url,
          url,
          name: page.title,
          description: page.description,
          inLanguage: language,
          isPartOf: { '@id': SITE_URL + '#app' },
          // Only a page that shows the picture names it as its own.
          ...(main.includes(shotPath(page.shot))
            ? { primaryImageOfPage: { '@type': 'ImageObject', url: SITE_URL + shotPath(page.shot) } }
            : {}),
        },
        ...structuredData,
      ],
    }),
  ];

  const languageLink = (code) =>
    code === language
      ? `<a href="${base}${pagePath(page.slug, code)}" lang="${code}" aria-current="page">${code === 'en' ? 'English' : '日本語'}</a>`
      : `<a href="${base}${pagePath(page.slug, code)}" lang="${code}" hreflang="${code}">${code === 'en' ? 'English' : '日本語'}</a>`;

  return `<!doctype html>
<html lang="${language}">
<head>
  ${head.join('\n  ')}
</head>
<body class="web-landing web-page">
  <header class="web-head">
    <p class="web-brand"><a href="${viewerOf(language)}"><img src="${base}icons/icon48.png" width="24" height="24" alt=""/><span>Network<span class="web-plus">+</span> Web</span></a></p>
    <nav class="web-lang" aria-label="${escapeHtml(shared.languageGroup)}">
      ${LANGUAGES.map(languageLink).join('\n      ')}
    </nav>
  </header>
  <main class="web-main">
${main}
    <section class="web-support" aria-labelledby="pageSupportTitle">
      <h2 id="pageSupportTitle">${escapeHtml(shared.supportTitle)}</h2>
      <p>${escapeHtml(shared.supportBody)}</p>
      <p class="web-links">
        <a href="${SUPPORT_LINKS.sponsors}" ${EXTERNAL}>${escapeHtml(shared.supportSponsors)}</a>
        <a href="${SUPPORT_LINKS.gumroad}" ${EXTERNAL}>${escapeHtml(shared.supportGumroad)}</a>
      </p>
    </section>
  </main>
  <footer class="web-foot">
    <a href="${REPOSITORY_URL}/blob/main/docs/privacy.md" ${EXTERNAL}>${escapeHtml(shared.footPrivacy)}</a>
    <a href="${REPOSITORY_URL}" ${EXTERNAL}>${escapeHtml(shared.footSource)}</a>
    <a href="${REPOSITORY_URL}/issues/new/choose" ${EXTERNAL}>${escapeHtml(shared.footIssue)}</a>
    <a href="${base}${pagePath(TEAM_PAGE.slug, language)}">${escapeHtml(shared.footTeam)}</a>
    <span>${escapeHtml(shared.footLicense)}</span>
  </footer>
</body>
</html>
`;
}

/**
 * @param {(typeof PAGES)[number]} page
 * @param {'en' | 'ja'} language
 * @param {{ illustration: string }} parts Markup reused from the landing.
 */
function renderPage(page, language, { illustration }) {
  const copy = page[language];
  const shared = SHARED[language];
  const viewer = viewerOf(language);
  const faq = [
    ...copy.faq,
    [shared.uploadQuestion, shared.uploadAnswer],
    [shared.installQuestion, shared.installAnswer],
  ];
  const illustrationSection = page.illustration
    ? `
      <section class="web-evidence" aria-labelledby="pageIllustrationTitle">
        <h2 id="pageIllustrationTitle">${escapeHtml(copy.illustrationTitle)}</h2>
${illustration}
        <p class="web-small">${escapeHtml(copy.illustrationNote)}</p>
      </section>`
    : '';

  const main = `    <section class="web-open" aria-labelledby="pageTitle">
      <h1 id="pageTitle">${escapeHtml(copy.heading)}</h1>
      <p class="web-lead">${escapeHtml(copy.lead)}</p>
      <div class="web-drop-actions">
        <a class="web-button web-primary" href="${viewer}">${escapeHtml(copy.open)}</a>
        <a class="web-button web-quiet" href="${viewer}&amp;sample=1">${escapeHtml(shared.sample)}</a>
      </div>
      <p class="web-small web-drop-note">${escapeHtml(shared.opensHere)}</p>
    </section>
    <figure class="web-shot">
      <img src="${baseOf(language)}${shotPath(page.shot)}" width="${SHOT_SIZE.width}" height="${SHOT_SIZE.height}" alt="${escapeHtml(copy.shotAlt)}"/>
      <figcaption class="web-small">${escapeHtml(shared.shotCaption)}</figcaption>
    </figure>
    <section class="web-steps" aria-labelledby="pageStepsTitle">
      <h2 id="pageStepsTitle">${escapeHtml(shared.stepsTitle)}</h2>
      <ol>
${listItems(copy.steps)}
      </ol>
    </section>
    <section class="web-facts" aria-labelledby="pageFactsTitle">
      <h2 id="pageFactsTitle">${escapeHtml(copy.factsTitle)}</h2>
      <dl>
${copy.facts.map(item).join('\n')}
      </dl>
    </section>${illustrationSection}
    <section class="web-steps" aria-labelledby="pageLimitsTitle">
      <h2 id="pageLimitsTitle">${escapeHtml(copy.limitsTitle || shared.limitsTitle)}</h2>
      <ul>
${listItems(copy.limits)}
      </ul>
    </section>
${renderFaq(faq, language)}
    <section class="web-extension" aria-labelledby="pageExtTitle">
      <h2 id="pageExtTitle">${escapeHtml(shared.extTitle)}</h2>
      <p>${escapeHtml(shared.extBody)}</p>
      <p class="web-store-actions">
        <a class="web-button web-quiet" href="${STORE_LINKS.chrome}" ${EXTERNAL}>${escapeHtml(shared.storeChrome)}</a>
        <a class="web-button web-quiet" href="${STORE_LINKS.edge}" ${EXTERNAL}>${escapeHtml(shared.storeEdge)}</a>
      </p>
    </section>
${renderGuideList(
  PAGES.filter((candidate) => candidate !== page),
  language,
  shared.guidesTitle,
)}`;
  return renderDocument(
    { slug: page.slug, shot: page.shot, shotAlt: copy.shotAlt, title: copy.title, description: copy.description },
    language,
    { main, structuredData: [applicationLd(INDEX.description, LANGUAGES), faqLd(faq)] },
  );
}

/** @param {'en' | 'ja'} language */
function renderTeamPage(language) {
  const copy = TEAM_PAGE[language];
  const main = `    <section class="web-open" aria-labelledby="pageTitle">
      <h1 id="pageTitle">${escapeHtml(copy.heading)}</h1>
      <p class="web-lead">${escapeHtml(copy.lead)}</p>
      <div class="web-drop-actions">
        <a class="web-button web-primary" href="${TEAM_INTEREST_URL}" ${EXTERNAL}>${escapeHtml(copy.register)}</a>
      </div>
      <p class="web-small web-drop-note">${escapeHtml(copy.registerNote)}</p>
    </section>
    <section class="web-steps" aria-labelledby="pageStatusTitle">
      <h2 id="pageStatusTitle">${escapeHtml(copy.statusTitle)}</h2>
      <ul>
${listItems(copy.status)}
      </ul>
    </section>
    <section class="web-facts" aria-labelledby="pageFactsTitle">
      <h2 id="pageFactsTitle">${escapeHtml(copy.factsTitle)}</h2>
      <dl>
${copy.facts.map(item).join('\n')}
      </dl>
    </section>
    <section class="web-steps" aria-labelledby="pageStepsTitle">
      <h2 id="pageStepsTitle">${escapeHtml(copy.stepsTitle)}</h2>
      <ol>
${listItems(copy.steps)}
      </ol>
    </section>
${renderFaq(copy.faq, language)}
${renderGuideList(PAGES, language, SHARED[language].viewerGuidesTitle)}`;
  return renderDocument(
    {
      slug: TEAM_PAGE.slug,
      shot: TEAM_PAGE.shot,
      shotAlt: TEAM_PAGE.shotAlt[language],
      title: copy.title,
      description: copy.description,
    },
    language,
    // No application or offer here: there is nothing to install and no price to state.
    { main, structuredData: [faqLd(copy.faq)] },
  );
}

// The before-and-after block of the landing, which tests/web-build.test.js
// checks against the real sanitizer. The sanitizer page shows the same one.
function landingIllustration(landingHtml, language) {
  const start = landingHtml.indexOf('<div class="web-evidence-pair">');
  const end = landingHtml.indexOf('</div>', start);
  // The block has no element of its own kind inside it; with one, the first closing tag would cut it short.
  if (start === -1 || end === -1 || landingHtml.slice(start + 1, end).includes('<div')) {
    throw new Error('build-web: expected the sanitized-export illustration in web/landing.html');
  }
  const captions = {
    evidenceBefore: { en: 'In the capture you open', ja: '開いた記録' },
    evidenceAfter: { en: 'In the file you share', ja: '共有するファイル' },
  };
  let block = '        ' + landingHtml.slice(start, end + '</div>'.length);
  for (const [key, text] of Object.entries(captions)) {
    const tag = `<figcaption data-web="${key}">${text.en}</figcaption>`;
    if (!block.includes(tag)) throw new Error(`build-web: expected the "${key}" caption in web/landing.html`);
    block = block.replace(tag, `<figcaption>${text[language]}</figcaption>`);
  }
  return block;
}

function renderPages(landingHtml) {
  const pages = [];
  for (const page of PAGES) {
    for (const language of LANGUAGES) {
      pages.push({
        path: pagePath(page.slug, language),
        html: renderPage(page, language, { illustration: landingIllustration(landingHtml, language) }),
      });
    }
  }
  for (const language of LANGUAGES) {
    pages.push({ path: pagePath(TEAM_PAGE.slug, language), html: renderTeamPage(language) });
  }
  return pages;
}

function renderSitemap() {
  const urls = [
    SITE_URL,
    ...[...PAGES, TEAM_PAGE].flatMap((page) => LANGUAGES.map((language) => pageUrl(page.slug, language))),
  ];
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    urls.map((url) => `  <url><loc>${url}</loc></url>\n`).join('') +
    '</urlset>\n'
  );
}

module.exports = {
  INDEX,
  LANGUAGES,
  PAGE_CONTENT_SECURITY_POLICY,
  PAGES,
  SHOTS,
  SITE_URL,
  STORE_LINKS,
  SUPPORT_LINKS,
  TEAM_INTEREST_URL,
  TEAM_PAGE,
  escapeHtml,
  indexHeadTags,
  jsonLd,
  landingIllustration,
  pagePath,
  renderPages,
  renderSitemap,
  shotPath,
};
