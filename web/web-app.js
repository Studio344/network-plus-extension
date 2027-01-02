// @ts-check
// Network+ Web: landing, drag and drop, and Playwright trace intake.
//
// Runs after panel.js. The panel is not modified: files reach it through the
// same hidden file input its Import button uses, so drop, the picker and a
// converted trace all share the panel's own import pipeline and limits.
(function () {
  'use strict';

  const copy = {
    en: {
      langGroup: 'Language',
      title: 'Open a HAR, SAZ or Playwright trace here. The file stays on your device.',
      lead: 'Network+ Web reads the capture inside this browser tab. Nothing is uploaded, and there is nothing to install or sign in to.',
      dropTitle: 'Drop a capture anywhere on this page',
      choose: 'Choose a file',
      sample: 'Try a sample capture',
      sampleNote:
        'The sample is a made-up checkout session: a slow request, a failed order and an expired token. It ships with this page; nothing is downloaded.',
      skip: 'Open the empty viewer',
      storeLine: 'To record live traffic, install the DevTools extension:',
      storeNameChrome: 'Chrome Web Store',
      storeNameEdge: 'Edge Add-ons',
      evidenceTitle: 'What a sanitized export looks like',
      evidenceBefore: 'In the capture you open',
      evidenceAfter: 'In the file you share',
      evidenceNote:
        'An illustration, not your data. Export is sanitized unless you choose the full export. Secrets are found by their shape, which cannot catch everything: a short code, a name or a secret written as ordinary words can remain. Read the file before you share it.',
      factsTitle: 'What you can do with the capture',
      factFindTitle: 'Find the request',
      factFind:
        'Search URLs, headers and bodies across the whole capture with several keywords at once. Filter by column, and open matches that the current filter hides.',
      factReadTitle: 'Read it closely',
      factRead:
        'Follow timing on the timeline, read headers and formatted JSON, step through WebSocket messages, and compare two requests side by side.',
      factShareTitle: 'Share it with secrets removed',
      factShare:
        'Sanitized output is the default for copy and export. It redacts values shaped like tokens, API keys, private keys, card numbers and e-mail addresses, along with cookie values, URL credentials, most query values and most header values. Only JSON and URL-encoded form bodies of up to 256 KiB are kept: plain-text, HTML, XML, CSS and JavaScript bodies, JSON with very many values and WebSocket messages are left out. Request IDs, retry and rate-limit headers and CORS headers are kept so the failure can still be investigated.',
      guidesTitle: 'Guides by task',
      guideHarViewerTitle: 'HAR viewer',
      guideHarViewer: 'Open a HAR saved from browser DevTools and find the request that failed.',
      guideHarSanitizerTitle: 'HAR sanitizer',
      guideHarSanitizer: 'Redact tokens, cookies and query values before a HAR goes into a ticket.',
      guideSazViewerTitle: 'SAZ viewer',
      guideSazViewer: 'Read a Fiddler session archive in the browser, without Fiddler.',
      privacyTitle: 'What leaves your browser',
      privacyBody:
        "Nothing from your file. This page is a set of static files with no code that sends data, and its content security policy makes the browser refuse fetch, XHR, WebSocket, beacon and form requests from the page, and scripts, styles or images from any other site. The only outgoing links are ones you choose to open, and they carry nothing from your file. There are no analytics, advertising, cookies or accounts. Preferences such as theme and language are kept in this browser's local storage; the capture itself is held in memory and is gone when you close the tab.",
      privacyHost:
        'The static files are served by GitHub Pages. Like any web host, GitHub receives the request for the page itself, including your IP address. It never receives the file you open.',
      extTitle: 'Recording live traffic',
      extBody:
        'This page opens saved captures only. To record requests as they happen, install Network+ for DevTools, the same workbench as a panel in Chrome and Edge DevTools.',
      storeChrome: 'Get it on the Chrome Web Store',
      storeEdge: 'Get it on Edge Add-ons',
      teamTitle: 'For support desks',
      teamBody:
        'An edition for support desks is under consideration. It does not exist yet. If your team would use it, you can say so.',
      teamLink: 'About the team edition',
      supportTitle: 'Support Network+',
      supportBody:
        'Every feature of Network+ is free, with or without a contribution. If it has been useful to you, you can support its development through GitHub Sponsors or Gumroad Coffee. Any payment is handled on those sites.',
      supportSponsors: 'GitHub Sponsors',
      supportGumroad: 'Gumroad Coffee',
      footPrivacy: 'Privacy notice',
      footSource: 'Source on GitHub',
      footIssue: 'Report a problem',
      footLicense: 'MIT license',
      veil: 'Drop to open in this tab',
      about: 'About Network+ Web',
      brandSub: 'Web',
      readingTrace: 'Reading the Playwright trace…',
      errUnsupported:
        'Network+ Web opens HAR, SAZ and Playwright trace files, also zipped. This file is none of those.',
      errOneFile: 'Only the first file was opened. Drop one capture at a time.',
      errBusy: 'Another file is still being opened.',
      errSample: 'The sample could not be loaded. Reload the page and try again.',
      'errTrace.not-a-zip': 'This file is not a readable ZIP archive.',
      'errTrace.not-a-trace': 'This ZIP holds no HAR, SAZ or Playwright network log.',
      'errTrace.no-requests': 'This Playwright trace has no recorded network requests.',
      'errTrace.too-large': 'This Playwright trace is over the size Network+ Web can open in a browser tab.',
      'errTrace.unreadable': 'The Playwright trace could not be read.',
    },
    ja: {
      langGroup: '表示言語',
      title: 'HAR・SAZ・Playwrightのトレースをここで開けます。ファイルは端末の外に出ません。',
      lead: 'Network+ Web は、このブラウザーのタブの中でファイルを読み込みます。アップロードは行わず、インストールもサインインも不要です。',
      dropTitle: 'このページのどこにでもファイルをドロップできます',
      choose: 'ファイルを選ぶ',
      sample: 'サンプルで試す',
      sampleNote:
        'サンプルは架空の購入手続きの記録で、遅い通信、失敗した注文、期限切れのトークンを含みます。このページに含まれており、ダウンロードは発生しません。',
      skip: '空のビューアーを開く',
      storeLine: 'ライブ通信を記録するには、DevTools拡張機能をインストールしてください。',
      storeNameChrome: 'Chrome ウェブストア',
      storeNameEdge: 'Edge アドオン',
      evidenceTitle: 'サニタイズ済みでエクスポートするとこうなります',
      evidenceBefore: '開いた記録',
      evidenceAfter: '共有するファイル',
      evidenceNote:
        'これは説明用の例で、実際のデータではありません。エクスポートは、完全版を選ばない限りサニタイズ済みです。秘密の値は形から見つけるため、すべては検出できません。短いコード、名前、普通の単語で書かれた秘密は残ることがあります。共有する前に内容を確認してください。',
      factsTitle: '開いた記録でできること',
      factFindTitle: '目的の通信を探す',
      factFind:
        '記録全体のURL・ヘッダー・本文を、複数のキーワードで同時に検索できます。列ごとに絞り込めて、絞り込みで隠れた一致も開けます。',
      factReadTitle: '中身を詳しく読む',
      factRead:
        'タイムラインで時間を追い、ヘッダーと整形済みJSONを読み、WebSocketのメッセージを順にたどり、2件の通信を横に並べて比較できます。',
      factShareTitle: '秘密を伏せて共有する',
      factShare:
        'コピーとエクスポートはサニタイズ済みが既定です。トークン、APIキー、秘密鍵、カード番号、メールアドレスの形をした値と、Cookieの値、URLの認証情報、大半のクエリ値とヘッダー値を伏せます。本文は256 KiBまでのJSONとURLエンコード形式のフォームだけを残し、プレーンテキスト・HTML・XML・CSS・JavaScriptの本文、値が非常に多いJSON、WebSocketのメッセージは含めません。リクエストID、リトライやレート制限のヘッダー、CORSヘッダーは残るので、不具合の調査は続けられます。',
      guidesTitle: '用途別ガイド',
      guideHarViewerTitle: 'HARビューアー',
      guideHarViewer: 'ブラウザーのDevToolsで保存したHARを開き、失敗した通信を見つけます。',
      guideHarSanitizerTitle: 'HARサニタイザー',
      guideHarSanitizer: 'HARをチケットに添付する前に、トークン・Cookie・クエリ値を伏せます。',
      guideSazViewerTitle: 'SAZビューアー',
      guideSazViewer: 'Fiddlerのセッションアーカイブを、Fiddlerなしでブラウザーで読みます。',
      privacyTitle: 'ブラウザーの外に出るもの',
      privacyBody:
        '開いたファイルの内容は外に出ません。このページは静的ファイルだけでできており、データを送信するコードを含みません。コンテンツセキュリティポリシーにより、ページからの fetch・XHR・WebSocket・ビーコン・フォーム送信と、他サイトのスクリプト・スタイル・画像の読み込みをブラウザーが拒否します。外部へのリンクはあなたが選んだときだけ開き、ファイルの内容は含みません。アクセス解析、広告、Cookie、アカウントはありません。テーマや表示言語などの設定はこのブラウザーのローカルストレージに保存します。記録そのものはメモリー上にだけあり、タブを閉じると消えます。',
      privacyHost:
        '静的ファイルはGitHub Pagesから配信されます。ほかのWebサイトと同じく、ページ自体を取得するリクエスト（IPアドレスを含む）はGitHubに届きます。開いたファイルは届きません。',
      extTitle: 'ライブ通信を記録するには',
      extBody:
        'このページで開けるのは保存済みの記録だけです。通信をその場で記録するには、同じ画面をChromeとEdgeのDevToolsで使える Network+ for DevTools をインストールしてください。',
      storeChrome: 'Chrome ウェブストアで入手',
      storeEdge: 'Edge アドオンで入手',
      teamTitle: 'サポート窓口の方へ',
      teamBody:
        'サポート窓口向けのチーム版を検討しています。まだ提供していません。使ってみたいチームの声を集めています。',
      teamLink: 'チーム版について',
      supportTitle: 'Network+ を支援する',
      supportBody:
        'Network+ は全機能を無料で使えます。支援の有無で使える機能は変わりません。役に立ったと感じたら、GitHub Sponsors または Gumroad Coffee から開発を支援できます。支払いは各サイトで行われます。',
      supportSponsors: 'GitHub Sponsors',
      supportGumroad: 'Gumroad Coffee',
      footPrivacy: 'プライバシー通知',
      footSource: 'GitHubのソース',
      footIssue: '不具合を報告',
      footLicense: 'MITライセンス',
      veil: 'ドロップするとこのタブで開きます',
      about: 'Network+ Web について',
      brandSub: 'Web',
      readingTrace: 'Playwrightのトレースを読み込んでいます…',
      errUnsupported:
        'Network+ Web で開けるのは HAR、SAZ、Playwrightのトレースです（ZIPのままでも開けます）。このファイルはどれでもありません。',
      errOneFile: '最初の1件だけを開きました。記録は1件ずつドロップしてください。',
      errBusy: '別のファイルを開いている途中です。',
      errSample: 'サンプルを読み込めませんでした。ページを再読み込みして、もう一度お試しください。',
      'errTrace.not-a-zip': 'このファイルはZIPとして読み込めません。',
      'errTrace.not-a-trace': 'このZIPにはHAR、SAZ、Playwrightの通信ログが入っていません。',
      'errTrace.no-requests': 'このPlaywrightのトレースには通信の記録がありません。',
      'errTrace.too-large': 'このPlaywrightのトレースは、ブラウザーのタブで開ける大きさを超えています。',
      'errTrace.unreadable': 'Playwrightのトレースを読み込めませんでした。',
    },
  };

  /** @typedef {keyof typeof copy} Language */
  /** @typedef {keyof typeof copy.en} CopyKey */

  const root = document.documentElement;
  // The check below ends the script when one of these four is missing, so their types leave null out.
  const landing = /** @type {HTMLElement} */ (document.getElementById('webLanding'));
  const veil = /** @type {HTMLElement} */ (document.getElementById('webDropVeil'));
  const notice = /** @type {HTMLElement} */ (document.getElementById('webNotice'));
  const importFile = /** @type {HTMLInputElement} */ (document.getElementById('importFile'));
  const langSelect = /** @type {HTMLSelectElement | null} */ (document.getElementById('langSelect'));
  const langButtons = { en: document.getElementById('webLangEn'), ja: document.getElementById('webLangJa') };
  if (!landing || !veil || !notice || !importFile) return;

  /** @type {Language} */
  let language = 'en';
  /** @type {CopyKey | ''} */
  let noticeKey = '';
  let busy = false;
  /** @type {HTMLButtonElement | null} */
  let aboutLink = null;
  /** @type {HTMLParagraphElement | null} */
  let toast = null;
  let toastTimer = 0;

  /**
   * @param {CopyKey} key
   * @returns {string}
   */
  function text(key) {
    return copy[language][key] || copy.en[key] || '';
  }

  function render() {
    /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('[data-web]')).forEach((element) => {
      element.textContent = text(/** @type {CopyKey} */ (element.dataset.web));
    });
    /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('[data-web-aria]')).forEach((element) => {
      element.setAttribute('aria-label', text(/** @type {CopyKey} */ (element.dataset.webAria)));
    });
    // Each guide, and the team-edition page, has a page per language.
    /** @type {NodeListOf<HTMLAnchorElement>} */ (document.querySelectorAll('a[data-web-page]')).forEach((link) => {
      link.setAttribute('href', (language === 'ja' ? 'ja/' : '') + link.dataset.webPage + '.html');
    });
    for (const code of /** @type {Language[]} */ (Object.keys(langButtons))) {
      if (langButtons[code]) langButtons[code].setAttribute('aria-pressed', String(code === language));
    }
    landing.lang = language;
    veil.lang = language;
    if (aboutLink) aboutLink.textContent = text('about');
    if (noticeKey) showNotice(noticeKey);
  }

  // The panel owns the language preference and writes it to <html lang>.
  // Follow that attribute so there is one setting and one stored value.
  function followPanelLanguage() {
    const next = /^ja\b/i.test(root.lang || '') ? 'ja' : 'en';
    if (next === language) return;
    language = next;
    render();
  }

  /** @param {Language} code */
  function chooseLanguage(code) {
    if (langSelect && Array.from(langSelect.options).some((option) => option.value === code)) {
      langSelect.value = code;
      langSelect.dispatchEvent(new Event('change', { bubbles: true }));
    }
    // If the panel did not take the change, still honor it on this page.
    if (language !== code) {
      language = code;
      render();
    }
  }

  /** @param {CopyKey} key */
  function showNotice(key) {
    noticeKey = key;
    const message = text(key);
    // Progress is announced politely; everything else is a problem to act on.
    const role = key === 'readingTrace' ? 'status' : 'alert';
    notice.setAttribute('role', role);
    notice.textContent = message;
    notice.hidden = false;
    if (landing.hidden) {
      if (!toast) {
        toast = document.createElement('p');
        toast.className = 'web-toast';
        document.body.appendChild(toast);
      }
      toast.setAttribute('role', role);
      toast.lang = language;
      toast.textContent = message;
      toast.hidden = false;
      window.clearTimeout(toastTimer);
      // Clear the message with the toast, so a later language change or a
      // return to the landing cannot bring an expired notice back.
      toastTimer = window.setTimeout(clearNotice, 8000);
    }
  }

  function clearNotice() {
    window.clearTimeout(toastTimer);
    noticeKey = '';
    notice.hidden = true;
    notice.textContent = '';
    if (toast) toast.hidden = true;
  }

  function showViewer() {
    const hadFocus = landing.contains(document.activeElement);
    landing.hidden = true;
    root.setAttribute('data-web-state', 'viewer');
    // Hiding the landing drops focus to <body>; hand it to the viewer.
    const importButton = document.getElementById('importBtn');
    if (hadFocus && importButton) importButton.focus();
  }

  function showLanding() {
    landing.hidden = false;
    root.setAttribute('data-web-state', 'landing');
    landing.scrollTop = 0;
    const title = document.getElementById('webTitle');
    if (title) {
      title.tabIndex = -1;
      title.focus();
    }
  }

  /**
   * @param {File} file
   * @returns {'har' | 'saz' | 'trace' | ''}
   */
  function formatOf(file) {
    const name = String(file.name || '').toLowerCase();
    // The panel opens a gzip-compressed or .json HAR itself.
    if (/\.(?:har|json|gz)$/.test(name)) return 'har';
    if (name.endsWith('.saz')) return 'saz';
    if (name.endsWith('.zip')) return 'trace';
    return '';
  }

  // Hands a File to the panel exactly as its own picker would.
  /** @param {File} file */
  function passToPanel(file) {
    const transfer = new DataTransfer();
    transfer.items.add(file);
    importFile.files = transfer.files;
    const event = new Event('change', { bubbles: true });
    event.networkPlusWebHandled = true;
    importFile.dispatchEvent(event);
  }

  /**
   * @param {File} file
   * @returns {Promise<File>}
   */
  async function traceToHarFile(file) {
    const trace = window.NetworkPlusTrace;
    if (file.size > trace.MAX_TRACE_SOURCE_BYTES) {
      throw new trace.TraceImportError('too-large', 'The trace exceeds the size limit.');
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const { har } = trace.convertPlaywrightTrace(bytes, window.fflate);
    const base = String(file.name).replace(/\.zip$/i, '') || 'trace';
    // Serialize entry by entry: one string for a large trace can pass the
    // engine's string length limit.
    const { entries, ...log } = har.log;
    const parts = ['{"log":' + JSON.stringify(log).slice(0, -1) + ',"entries":['];
    entries.forEach((entry, index) => parts.push((index ? ',' : '') + JSON.stringify(entry)));
    parts.push(']}}');
    return new File(parts, base + '.har', { type: 'application/json' });
  }

  // A ZIP without a network log may still hold one capture, which the panel opens.
  /**
   * @param {File} file
   * @returns {Promise<File>}
   */
  async function zipToPanelFile(file) {
    try {
      return await traceToHarFile(file);
    } catch (error) {
      if (!(error instanceof window.NetworkPlusTrace.TraceImportError) || error.code !== 'not-a-trace') throw error;
      let holdsCapture = false;
      window.fflate.unzipSync(new Uint8Array(await file.arrayBuffer()), {
        filter: (entry) => {
          // Or it is a SAZ that was renamed: those hold raw/1_c.txt and so on.
          if (/\.(?:har|saz|json)$|^raw\/\d+_[csm]\./i.test(entry.name)) holdsCapture = true;
          return false;
        },
      });
      if (!holdsCapture) throw error;
      return file;
    }
  }

  /** @param {FileList | File[]} files */
  async function open(files) {
    const list = Array.from(files || []);
    if (list.length === 0) return;
    if (busy || importFile.disabled) {
      showNotice('errBusy');
      return;
    }
    const file = list[0];
    const format = formatOf(file);
    if (!format) {
      showNotice('errUnsupported');
      return;
    }
    clearNotice();
    busy = true;
    try {
      let ready = file;
      if (format === 'trace') {
        showNotice('readingTrace');
        // Let the notice paint before the synchronous decompression starts.
        await /** @type {Promise<void>} */ (new Promise((resolve) => window.setTimeout(resolve, 30)));
        ready = await zipToPanelFile(file);
        clearNotice();
      }
      // A file picked through the panel's own Import button may have started
      // importing while a trace was being converted.
      if (importFile.disabled) {
        showNotice('errBusy');
        return;
      }
      showViewer();
      passToPanel(ready);
      if (list.length > 1) showNotice('errOneFile');
    } catch (error) {
      const code =
        error && /** @type {Error} */ (error).name === 'TraceImportError'
          ? /** @type {NetworkPlus.TraceImportError} */ (error).code
          : 'unreadable';
      showNotice(/** @type {`errTrace.${typeof code}`} */ ('errTrace.' + code));
      console.error('Network+ Web trace import failed: ' + (error && /** @type {Error} */ (error).message));
    } finally {
      busy = false;
    }
  }

  // The sample takes the same path as a dropped file, so what a visitor sees
  // is the real import, search and export.
  function openSample() {
    const sample = window.NetworkPlusSample;
    if (!sample) {
      showNotice('errSample');
      return;
    }
    open([new File([JSON.stringify(sample.har)], sample.fileName, { type: 'application/json' })]);
  }

  /**
   * @param {DragEvent} event
   * @returns {boolean}
   */
  function carriesFiles(event) {
    const types = event.dataTransfer && event.dataTransfer.types;
    return !!types && Array.from(types).includes('Files');
  }

  // --- wiring ---------------------------------------------------------------

  importFile.setAttribute('accept', '.har,.saz,.json,.zip,.gz');
  // The panel's own picker listener only knows HAR and SAZ. Intercept the
  // picker in the capture phase so a trace is converted first and anything
  // else gets this page's message instead of the panel's HAR/SAZ-only one.
  document.addEventListener(
    'change',
    (event) => {
      if (event.target !== importFile || event.networkPlusWebHandled) return;
      const picked = Array.from(importFile.files || []);
      if (picked.length === 0) return;
      const format = formatOf(picked[0]);
      if (format === 'har' || format === 'saz') {
        clearNotice();
        showViewer();
        return;
      }
      event.stopImmediatePropagation();
      importFile.value = '';
      open(picked);
    },
    true,
  );

  // The panel listens for its shortcuts (?, Ctrl/Cmd+F and others) on the
  // document. While the landing covers it, those would open dialogs nobody
  // can see and take Ctrl/Cmd+F away from the browser's find-in-page, so keep
  // key presses from reaching the panel. Default actions are left alone.
  window.addEventListener(
    'keydown',
    (event) => {
      if (root.getAttribute('data-web-state') === 'landing') event.stopPropagation();
    },
    true,
  );

  let dragDepth = 0;
  window.addEventListener('dragenter', (event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    dragDepth += 1;
    veil.hidden = false;
  });
  window.addEventListener('dragover', (event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    /** @type {DataTransfer} */ (event.dataTransfer).dropEffect = 'copy';
  });
  window.addEventListener('dragleave', (event) => {
    if (!carriesFiles(event)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) veil.hidden = true;
  });
  window.addEventListener('drop', (event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    dragDepth = 0;
    veil.hidden = true;
    open(/** @type {DataTransfer} */ (event.dataTransfer).files);
  });

  /** @type {HTMLElement} */ (document.getElementById('webChoose')).addEventListener('click', () => {
    if (!importFile.disabled) importFile.click();
  });
  /** @type {HTMLElement} */ (document.getElementById('webSample')).addEventListener('click', openSample);
  /** @type {HTMLElement} */ (document.getElementById('webSkip')).addEventListener('click', showViewer);
  for (const code of /** @type {Language[]} */ (Object.keys(langButtons))) {
    if (langButtons[code]) langButtons[code].addEventListener('click', () => chooseLanguage(code));
  }

  const brandSub = document.querySelector('.brand-sub-text');
  if (brandSub) brandSub.textContent = copy.en.brandSub;

  const statusbar = document.querySelector('.statusbar');
  if (statusbar) {
    aboutLink = document.createElement('button');
    aboutLink.type = 'button';
    aboutLink.id = 'webAbout';
    aboutLink.className = 'web-about';
    aboutLink.addEventListener('click', showLanding);
    statusbar.appendChild(aboutLink);
  }

  new MutationObserver(followPanelLanguage).observe(root, { attributes: true, attributeFilter: ['lang'] });
  language = /^ja\b/i.test(root.lang || '') ? 'ja' : 'en';
  root.setAttribute('data-web-state', 'landing');
  render();

  // Links from the guide pages: ?lang=ja keeps the language of the page the
  // visitor came from, and ?sample=1 opens the sample straight away. Both wait
  // for the load event, by which time the panel has wired its controls.
  const query = new URLSearchParams(window.location.search);
  const linkedLanguage = query.get('lang');
  const linkedSample = query.get('sample') === '1';
  const followLink = () => {
    if (linkedLanguage === 'en' || linkedLanguage === 'ja') chooseLanguage(linkedLanguage);
    // A link is followed once. Left in the address, it would undo a later
    // language choice and reopen the sample on every reload.
    if (query.has('lang') || query.has('sample')) {
      query.delete('lang');
      query.delete('sample');
      window.history.replaceState(null, '', '?' + query.toString() + window.location.hash);
    }
    if (linkedSample) openSample();
  };
  if (document.readyState === 'complete') followLink();
  else window.addEventListener('load', followLink, { once: true });
})();
