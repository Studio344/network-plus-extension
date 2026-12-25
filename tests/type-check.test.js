const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { TYPED_SCRIPTS, checkTypes } = require('../scripts/check-types');

const ROOT = path.join(__dirname, '..');
const RULES = 'scripts/outbound-type-rules.js';
// Every check reads TypeScript's own library as well.
const TIMEOUT_MS = 120000;

const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const check = (options) => checkTypes(options).errors;
const format = ({ file, line, message }) => `${file}:${line}: ${message.split('\n')[0]}`;

/**
 * Checks the repository with some files replaced. What has to be reported for a line
 * stands behind `//!` on that line or, where it is not in one of these files, in
 * `others`. Nothing else may be reported.
 */
const expectReports = (overrides, options, others = []) => {
  const errors = check({ overrides, ...options });
  const expected = Object.entries(overrides).flatMap(([file, text]) =>
    text.split('\n').flatMap((content, index) => {
      const [, ...messages] = content.split(' //! ');
      return messages.map((message) => ({ file, line: index + 1, message }));
    }),
  );
  expected.push(...others);
  const isSame = (error, wanted) =>
    error.file === wanted.file && error.line === wanted.line && error.message.includes(wanted.message);
  const missed = expected.filter((wanted) => !errors.some((error) => isSame(error, wanted)));
  const unexpected = errors.filter((error) => !expected.some((wanted) => isSame(error, wanted)));
  expect(expected.length).toBeGreaterThan(0);
  expect({ missed: missed.map(format), unexpected: unexpected.map(format) }).toEqual({ missed: [], unexpected: [] });
};

describe('the types of the repository', () => {
  test(
    'have no errors',
    () => {
      expect(check().map(format)).toEqual([]);
    },
    TIMEOUT_MS,
  );

  test('cover every script that starts with // @ts-check as a whole', () => {
    const scripts = ['', 'web/'].flatMap((folder) =>
      fs.readdirSync(path.join(ROOT, folder)).map((name) => folder + name),
    );
    const marked = scripts.filter((file) => file.endsWith('.js') && read(file).startsWith('// @ts-check\n'));
    expect(marked.sort()).toEqual([...TYPED_SCRIPTS].sort());
  });

  test('list only elements that are on the panel page, as what they are', () => {
    const types = read('types/panel-elements.d.ts');
    const list = types.slice(types.indexOf('interface PanelElementIds {'), types.indexOf('type PanelElements ='));
    const listed = [...list.matchAll(/^ {4}(\w+):([^;]+);/gm)].flatMap(([, tag, ids]) =>
      [...ids.matchAll(/'([^']+)'/g)].map(([, id]) => `${tag}#${id}`),
    );
    const onPage = [...read('panel.html').matchAll(/<([a-z0-9]+)\b[^>]*?\sid="([^"]+)"/g)].map(
      ([, tag, id]) => `${tag}#${id}`,
    );
    expect(listed.length).toBeGreaterThan(100);
    expect(listed.filter((element) => !onPage.includes(element))).toEqual([]);
  });

  test(
    'keep captured text from the clipboard and from files in panel.js',
    () => {
      const marker = '  // #region typed: export\n';
      const [before, after, ...rest] = read('panel.js').split(marker);
      expect(rest).toEqual([]);
      const untyped = `
  function copyFromMenu(row) {
    writeClipboardPayload(row.url, ''); //! is given \`any\`
    writeClipboardPayload(state.rows[0].url, ''); //! Argument of type 'string' is not assignable
    writeClipboardPayload(formatRowsCsv(state.rows), ''); //! Argument of type 'string' is not assignable
    writeClipboardPayload(sanitizeUrl(row.url).value, '');
    row.actions = [writeClipboardPayload]; //! writeClipboardPayload may only be called, not passed on
    copyFullAction('curl', row, ''); //! copyFromMenu uses \`copyFullAction\` 1 times, and ${RULES} allows 0
    exportHAR({ mode: 'full', confirmed: true }); //! copyFromMenu uses \`.confirmed\` 1 times
    createKvCopyButton('plain', 'URL', 'URL', row.url); //! copyFromMenu uses \`'plain'\` 1 times
  }
  function shareFromMenu(row, event, handle) {
    event.clipboardData.setData('text/plain', row.url); //! uses \`.clipboardData\` 1 times //! uses \`.setData\` 1 times
    document.execCommand('copy'); //! shareFromMenu uses \`.execCommand\` 1 times
    handle.createWritable(); //! shareFromMenu uses \`.createWritable\` 1 times
    new ClipboardItem({}); //! shareFromMenu uses \`ClipboardItem\` 1 times
    new File([row.url], ''); //! shareFromMenu uses \`File\` 1 times
    buildPayloadDownloadBlob(row.url, ''); //! shareFromMenu uses \`buildPayloadDownloadBlob\` 1 times
    fetch('https://example.com', { method: 'POST', body: row.url }); //! shareFromMenu uses \`fetch\` 1 times
    navigator.sendBeacon('https://example.com', row.url); //! shareFromMenu uses \`.sendBeacon\` 1 times
    new XMLHttpRequest().send(row.url); //! shareFromMenu uses \`XMLHttpRequest\` 1 times
  }
  function saveFromMenu(row) {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([row.url])); //! saveFromMenu uses \`Blob\` 1 times
    link.download = 'url.txt'; //! saveFromMenu uses \`.download\` 1 times
    triggerObjectUrlDownload('data:,' + row.url, ''); //! saveFromMenu uses \`triggerObjectUrlDownload\` 1 times
  }
`;
      const typed = `
  /** @param {NetworkPlus.RequestRow} row */
  function exportCaptured(row) {
    writeClipboardPayload(row.url, ''); //! Argument of type 'string' is not assignable
    writeClipboardPayload(formatRowSummary(row), ''); //! Argument of type 'string' is not assignable
    writeClipboardPayload(formatRowsCsv([row]), ''); //! Argument of type 'string' is not assignable
    writeClipboardPayload(sanitizeUrl(row.url).value + row.path, ''); //! Argument of type 'string' is not assignable
    writeClipboardPayload(sanitizeClipboardRow('url', row, '', { mode: 'sanitized' }).value.url, '');
    navigator.clipboard.writeText(sanitizeUrl(row.url).value); //! exportCaptured uses \`.clipboard\` 1 times
    const { entries } = sanitizeHar({ log: { entries: [] } }).log;
    entries[0].request.url = row.url; //! Type 'string' is not assignable to type 'SanitizedText'
    entries.push({ ...entries[0], ...{ _webSocketMessages: [] } }); //! does not allow \`_webSocketMessages\`
  }
`;
      expectReports({ 'panel.js': before + untyped + marker + typed + after });
    },
    TIMEOUT_MS,
  );
});

describe('the rules for outbound text', () => {
  // Stands in for panel.js.
  const createPanel = (typed, untyped = '') => `const _NetworkPlus = (function () {
  // #region typed: copies
  /** @param {NetworkPlus.OutboundText} text */
  function writeClipboardPayload(text) {
    return navigator.clipboard.writeText(text);
  }
  /**
   * @param {string} text
   * @returns {NetworkPlus.SanitizedText}
   */
  function redact(text) {
    return /** @type {NetworkPlus.SanitizedText} */ (text.slice(0, 3));
  }
  /** @type {{ text: NetworkPlus.OutboundText }} */
  const payload = { text: '' };
  /** @param {number} size @param {NetworkPlus.OutboundText} [text] */
  function describeText(size, text) {
    return text ? text.length : size;
  }
  ${typed}
  // #endregion typed: copies
  ${untyped}
})();
`;
  const options = { panelRegions: ['copies'], outboundCasts: { redact: 1 }, exits: {} };

  test(
    'pin the casts and the exits of every function',
    () => {
      const typed = `
  /** @param {string} text */
  function castText(text) {
    const cast = /** @type {NetworkPlus.OutboundText} */ (text); //! castText casts to outbound text 7 times, and ${RULES} allows 0
    const promise = /** @type {() => NetworkPlus.SanitizedText} */ (/** @type {unknown} */ (null));
    const anything = /** @type {never} */ (text);
    const marker = /** @type {'[REDACTED]'} */ (text);
    const state = /** @type {NetworkPlus.SanitizedText} */ (history.state);
    const page = /** @type {NetworkPlus.SanitizedText} */ (history.state);
    const inside = /** @type {Promise<Record<string, NetworkPlus.PanelText>>} */ (Promise.resolve({ text }));
    const same = /** @type {NetworkPlus.OutboundText} */ (redact(text));
    const longer = /** @type {string} */ (redact(text));
    return [cast, promise, anything, marker, state, page, inside, same, longer];
  }
  /**
   * @template Value
   * @template {number} Size
   * @param {unknown} value
   * @returns {[Value, Size]}
   */
  function castToAnything(value) {
    return [/** @type {Value} */ (value), /** @type {Size} */ (value)]; //! castToAnything casts to outbound text 1 times
  }`;
      const untyped = `
  function shareRow(row) {
    navigator['clipboard'].write(row); //! shareRow uses \`.clipboard\` 3 times, and ${RULES} allows 1
    /** @type {{ clipboard: Clipboard }} */
    const { clipboard } = navigator;
    const { clipboard: board } = navigator;
    return [clipboard, board, new Blob([]), window.Blob, window['Blob'], 'Blob']; //! shareRow uses \`Blob\` 3 times
  }
  function describeRow(row) {
    const { data: clipboard } = row;
    const [confirmed] = row.list;
    return typeof Blob === 'function' && row.data instanceof Blob ? clipboard : confirmed;
  }
  function castOutside(row) {
    return /** @type {never} */ (row.url); //! only a typed region may cast //! castOutside casts to outbound text 1 times
  }
  function sortWords(plain, confirmed) {
    const clipboard = plain === 'clipboard' ? 'confirmed' : confirmed;
    return clipboard;
  }
  function confirmRow(row) {
    row.kinds = ['plain', \`plain\`]; //! confirmRow uses \`'plain'\` 2 times
    return { confirmed: true, row }; //! confirmRow uses \`.confirmed\` 1 times
  }
  navigator.clipboard.read(); //! code outside a function uses \`.clipboard\` 1 times`;
      const exits = {
        '.clipboard': { writeClipboardPayload: 1, shareRow: 1 },
        Blob: { removed: 1 },
        "'plain'": {},
        '.confirmed': {},
      };
      const outboundCasts = { redact: 1, removed: 2 };
      expectReports({ 'panel.js': createPanel(typed, untyped) }, { ...options, outboundCasts, exits }, [
        { file: RULES, line: 1, message: `removed casts to outbound text 0 times, and ${RULES} allows 2` },
        { file: RULES, line: 1, message: `removed uses \`Blob\` 0 times, and ${RULES} allows 1` },
      ]);
    },
    TIMEOUT_MS,
  );

  test(
    'check what the clipboard and files are given',
    () => {
      const typed = `
  /**
   * @param {NetworkPlus.RequestRow} row
   * @param {NetworkPlus.SanitizedHarEntry} entry
   */
  function saveFiles(row, entry) {
    writeClipboardPayload(redact(row.url));
    writeClipboardPayload(redact(row.url) + '?'); //! Argument of type 'string' is not assignable
    [redact(row.url)].forEach(writeClipboardPayload); //! writeClipboardPayload may only be called, not passed on
    const redacted = [redact(row.url)];
    const captured = [row.url];
    if (!Boolean(row.url)) writeClipboardPayload(row.url); //! Argument of type 'string' is not assignable
    if (!captured.every(Boolean)) writeClipboardPayload(captured[0]); //! Argument of type 'string' is not assignable
    new Blob();
    new Blob([redact(row.url), ',', new Blob([]), JSON.stringify(entry), ...redacted]);
    new Blob(redacted);
    new Blob([row.url]); //! a file is given text that is not outbound text
    new Blob([JSON.stringify(row)]); //! a file is given text that is not outbound text
    new Blob([JSON.stringify(entry, () => row.url)]); //! a file is given text that is not outbound text
    new Blob([String(entry)]); //! a file is given text that is not outbound text
    new Blob([...captured]); //! a file is given text that is not outbound text
    new Blob(captured); //! a file is given text that is not outbound text
    new window.Blob([row.url]); //! a file is given text that is not outbound text
    new Blob(JSON.parse(row.url)); //! a file is given text that is not outbound text //! Argument of type 'unknown' is not
    new File([row.status ? new Blob([]) : row.url], ''); //! a file is given text that is not outbound text
  }`;
      const untyped = `
  function copyFromMenu(row) {
    writeClipboardPayload(redact(row.url));
    writeClipboardPayload(row.url); //! writeClipboardPayload is given \`any\`, which says nothing of the text
    writeClipboardPayload(document.title); //! Argument of type 'string' is not assignable
    writeClipboardPayload(); //! writeClipboardPayload is given \`undefined\` //! Expected 1 arguments, but got 0
    let urls = null;
    row.list.forEach((item) => { urls = item.url; });
    writeClipboardPayload(urls || ''); //! writeClipboardPayload is given \`""\`
    if (urls) writeClipboardPayload(urls); //! writeClipboardPayload is given \`never\`
    return { writeClipboardPayload }; //! writeClipboardPayload may only be called, not passed on
  }`;
      expectReports({ 'panel.js': createPanel(typed, untyped) }, options);

      for (const call of ["clipboard.writeText('page: ' + text)", "clipboard?.writeText('page: ' + text)"]) {
        const writer = createPanel('').replace('clipboard.writeText(text)', call);
        expect(check({ overrides: { 'panel.js': writer }, ...options }).map(({ message }) => message)).toEqual([
          'the clipboard is given text that is not outbound text',
        ]);
      }
    },
    TIMEOUT_MS,
  );

  test(
    'keep other text out of outbound data',
    () => {
      const typed = `
  /**
   * @param {NetworkPlus.RequestRow} row
   * @param {NetworkPlus.SanitizedNamedValue} header
   * @param {NetworkPlus.SanitizedCookie} cookie
   * @returns {NetworkPlus.SanitizedNamedValue[]}
   */
  function mergeHeaders(row, header, cookie) {
    const captured = { value: row.url };
    const named = { name: row.method };
    const redacted = { value: redact(row.url) };
    const copy = { ...header, comment: row.url }; //! the outbound type does not allow \`comment\` as it is here
    /** @type {{ text: NetworkPlus.OutboundText, label: string }} */
    const declared = { ...payload, label: row.url };
    Object.keys(declared);
    const counted = { ...header, count: 1, isLong: true };
    Object.assign(cookie, { raw: row.url }); //! the outbound type does not allow \`raw\` as it is here
    Object.assign(header, redacted);
    Object.assign(header, row.url ? { value: redact(row.url) } : {});
    Object.assign(header, captured); //! the outbound type does not allow \`value\` as it is here
    Object.assign(header, pickHeader(row)); //! the outbound type does not allow \`value\` as it is here
    keepFields(header, row); //! keepFields is given outbound data, and its types neither take that nor are \`readonly\`
    keepFields(row.url ? header : null, row); //! keepFields is given outbound data
    listHeaders(header, header);
    readName(header);
    readValue(header); //! readValue is given outbound data, and its types neither take that nor are \`readonly\`
    readLines([redact(row.url)]);
    changeLines([redact(row.url)]); //! changeLines is given outbound data
    changeNames(new Set([redact(row.url)])); //! changeNames is given outbound data
    return [
      copy,
      counted,
      { ...header, ...redacted },
      { ...header, ...(row.url && { comment: row.url }) }, //! the outbound type does not allow \`comment\` as it is here
      { ...header, ...(row.status && { value: redact(row.url) }) },
      { name: '', value: redact(row.url), [row.method]: row.url }, //! the outbound type does not allow
      { ...header, ...named }, //! this may add fields that its type does not list: write them one by one
      { ...named, value: redact(row.url) }, //! this may add fields that its type does not list: write them one by one
      { ...header, ...{ named }.named }, //! this may add fields that its type does not list
      { ...header, ...Object.fromEntries([['name', row.method]]) }, //! this may add fields that its type does not list
      Object.assign({}, header, captured), //! the outbound type does not allow \`value\` as it is here
      ...[header].map((item) => ({ ...item, comment: row.url })), //! the outbound type does not allow \`comment\`
    ];
  }
  /** @param {...NetworkPlus.SanitizedNamedValue} headers */
  function listHeaders(...headers) {
    return headers.length;
  }
  /** @param {{ name?: string }} named */
  function readName(named) {
    return named.name;
  }
  /** @param {{ value: string }} valued */
  function readValue(valued) {
    return valued.value;
  }
  /** @param {readonly string[]} lines */
  function readLines(lines) {
    return lines.length;
  }
  /** @param {string[]} lines */
  function changeLines(lines) {
    lines.push('');
  }
  /** @param {Set<string> | [string] | null} names */
  function changeNames(names) {
    return names;
  }
  /**
   * @param {NetworkPlus.RequestRow} row
   * @returns {NetworkPlus.SanitizedNamedValue[]}
   */
  function trustUntyped(row) {
    const headers = [pickHeader(row)];
    pickHeader(row).name.trim();
    const picked = { header: pickHeader(row) };
    if (row.status) return [picked.header]; //! \`picked.header\` has text of type \`any\`
    if (row.size) return [headers[0]]; //! \`headers[0]\` has text of type \`any\`
    if (row.id) return [...headers]; //! \`...headers\` has text of type \`any\`
    return row.url ? headers : [pickHeader(row)]; //! \`headers\` has text of type \`any\` //! \`pickHeader(row)\` has text of type \`any\`
  }
  /** @param {NetworkPlus.RequestRow} row @returns {NetworkPlus.SanitizedNamedValue | null} */
  function trustOptional(row) {
    return pickHeader(row); //! \`pickHeader(row)\` has text of type \`any\`
  }
  /** @param {NetworkPlus.RequestRow} row @returns {Record<string, NetworkPlus.SanitizedText>} */
  function trustDictionary(row) {
    return pickTexts(row); //! \`pickTexts(row)\` has text of type \`any\`
  }
  /**
   * @param {NetworkPlus.RequestRow} row
   * @returns {Promise<NetworkPlus.SanitizedText>}
   */
  function trustLater(row) {
    return pickLater(row); //! \`pickLater(row)\` has text of type \`any\` where outbound text is wanted
  }
  /**
   * @param {NetworkPlus.RequestRow} row
   * @returns {Promise<NetworkPlus.SanitizedNamedValue>}
   */
  async function trustAwaited(row) {
    return await pickHeaderLater(row); //! \`await pickHeaderLater(row)\` has text of type \`any\`
  }
  /**
   * @param {unknown} value
   * @returns {value is NetworkPlus.SanitizedText} //! may not promise outbound text
   */
  function isSafe(value) {
    return typeof value === 'string';
  }
  isSafe(payload);
  /** @overload @param {string} text @returns {NetworkPlus.SanitizedText} */ //! may not promise outbound text
  /** @param {string} text @returns {string} */
  function promiseText(text) {
    return text;
  }`;
      const untyped = `
  function pickHeader(row) {
    return { name: 'URL', value: row.url };
  }
  function pickTexts(row) {
    return { url: row.url };
  }
  async function pickLater(row) {
    return row.url;
  }
  async function pickHeaderLater(row) {
    return pickHeader(row);
  }
  function keepFields(target, source) {
    target.source = source;
  }
  function changePayload(row) {
    describeText(payload.text === '' ? 1 : 2);
    describeText(1, row.url); //! describeText takes outbound text, so only a typed region may call it
    keepFields(payload, row); //! keepFields is given outbound data
    Object.assign(payload, { text: row.url }); //! Object.assign takes outbound text, so only a typed region may call it
    payload.text = row.url; //! outbound text may be changed only in a typed region
    payload.text += row.url; //! outbound text may be changed only in a typed region
  }
  /** @param {NetworkPlus.SanitizedText} text */ //! outbound types may be used only in a typed region
  function shareText(text) {
    return text;
  }`;
      expectReports({ 'panel.js': createPanel(typed, untyped) }, options);
    },
    TIMEOUT_MS,
  );
});

describe('what is checked', () => {
  test(
    'typed functions, everything in a typed region, and nothing else in panel.js',
    () => {
      const panel = `const _NetworkPlus = (function () {
  /** @param text A tag without a type does not count. @throws {Error} Nor does this one. */
  function skipUntyped(text) {
    const anything = /** @type {any} */ (text);
    /** @param {string} title */
    function checkNested(title) {
      return title.missing; //! Property 'missing' does not exist on type 'string'
    }
    /** @type {string} */
    const nested = document.title.missing; //! Property 'missing' does not exist on type 'string'
    text.onclose = /** @param {string} title */ (title) => title.missing; //! Property 'missing' does not exist
    const handlers = {
      /** @param {string} title */
      open: (title) => title.missing, //! Property 'missing' does not exist on type 'string'
    };
    return anything + text.missing + document.title.missing + checkNested(nested) + handlers;
  }
  /** @param {string} text */
  const LIMIT = 1; //! the comment before this describes a function: put it right before the function
  function loseComment(text) {
    return text.missing + LIMIT;
  }
  /** @param {string} text */
  function checkTyped(text) {
    return text.missing; //! Property 'missing' does not exist on type 'string'
  }
  /** @returns {Missing} */ //! Cannot find name 'Missing'
  function returnMissing() {}
  /** @type {() => string} */
  const readTitle = () => document.title.missing; //! Property 'missing' does not exist on type 'string'
  /**
   * @param {any} value //! \`any\` switches checking off
   * @param {*} star //! \`any\` switches checking off
   * @param {?} question //! \`any\` switches checking off
   */
  function acceptAnything(value, star, question) {
    return value.missing;
  }
  // #region typed: copies
  function requireTypes(value) { //! Parameter 'value' implicitly has an 'any' type
    outer: for (;;) break outer;
    value += 1; //! \`value\` has type \`any\`
    document.title = value; //! \`value\` has type \`any\`
    const copy = { value }; //! \`value\` has type \`any\`
    return { copy, first: value.first.second }; //! \`value\` has type \`any\`
  }
  class Progress {
    /** @param {number} total */
    constructor(total) {
      this.total = total;
    }
  }
  function createCache() {
    return new Map(); //! the type arguments are \`any\`
  }
  /** @param {MessageEvent} event */
  async function readMessage(event) {
    const message = /** @type {unknown} */ (event.data);
    const { data: renamed } = event;
    (await readLater('')).list; //! \`await readLater('')\` has type \`any\`
    event['data'].type; //! \`event['data']\` has type \`any\`
    Object.create(null).type; //! \`Object.create(null)\` has type \`any\`
    return [message, event.data.type]; //! \`event.data\` has type \`any\`
  }
  // #endregion typed: copies
  async function readLater(text) {
    return text;
  }
})();
`;
      expectReports({ 'panel.js': panel }, { panelRegions: ['copies'], outboundCasts: {}, exits: {} });
    },
    TIMEOUT_MS,
  );

  test(
    'the typed scripts and the declaration files as a whole, without a way to switch it off',
    () => {
      const [firstLine, ...lines] = read('launcher.js').split('\n');
      expect(firstLine).toBe('// @ts-check');
      expectReports({
        'launcher.js': [
          '// Not checked. //! a typed script starts with // @ts-check',
          ...lines,
          'document.title.blink(1); //! Expected 0 arguments, but got 1',
          'window.history.state.missing; //! `window.history.state` has type `any`',
          'Boolean(/** @type {any} */ (0)); //! `any` switches checking off',
        ].join('\n'),
        'devtools.js':
          read('devtools.js') +
          '// @ts-ignore //! type errors may not be suppressed\ndocument.title.blink(1);\n' +
          '// @ts-expect-error //! type errors may not be suppressed\ndocument.title.blink(1);\n' +
          '// @ts-nocheck //! type errors may not be suppressed\n',
        'types/web.d.ts':
          read('types/web.d.ts') +
          'type Loose = any; //! `any` switches checking off\n' +
          'type Lost = Missing; //! Cannot find name\n',
      });
      // Syntax errors are reported alone, because what else is reported for a broken file hides them.
      expectReports({
        'launcher.js': [...lines, 'const broken = ; //! Expression expected'].join('\n'),
        'types/redaction.d.ts': read('types/redaction.d.ts') + '} //! Declaration or statement expected\n',
      });
    },
    TIMEOUT_MS,
  );

  test(
    'the markers of the typed regions',
    () => {
      const panel = `(function () {
  // #region typed: first
  // #region typed: inner
  // #endregion typed: first
  // #endregion typed: inner
  //#region typed: second
  // #region typed: third
  function split() {
    // #endregion typed: third
    // #region typed: fourth
    // #endregion typed: fourth
  }
  /// # Endregion typed: second
  // A comment may name the // #region markers.
  // #region typed: fifth
  // #endregion typed: other
  // #region typed: open
  split();
})();
`;
      const options = { overrides: { 'panel.js': panel }, panelRegions: ['first'], outboundCasts: {}, exits: {} };
      expect(check(options).map(({ line, message }) => `${line}: ${message}`)).toEqual([
        '1: the typed regions are [first, third, fourth], not [first]',
        '3: typed region "inner" starts inside "first"',
        '5: typed region "inner" ends without having started',
        '6: a region marker is `// #region typed: <name>` or `// #endregion typed: <name>`',
        '7: typed region "third" starts or ends inside a statement',
        '10: typed region "fourth" starts or ends inside a statement',
        '13: a region marker is `// #region typed: <name>` or `// #endregion typed: <name>`',
        '16: typed region "other" ends without having started',
        '17: typed region "open" does not end',
      ]);
    },
    TIMEOUT_MS,
  );

  test(
    'nothing without the typed scripts, a working tsconfig.json and TypeScript',
    () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'network-plus-types-'));
      const write = (file, text) => {
        fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
        fs.writeFileSync(path.join(root, file), text);
      };
      try {
        fs.cpSync(path.join(ROOT, 'types'), path.join(root, 'types'), { recursive: true });
        fs.cpSync(path.join(ROOT, 'scripts'), path.join(root, 'scripts'), { recursive: true });
        const checkWith = (config) => {
          write('tsconfig.json', config);
          return check({ root, outboundCasts: {}, exits: {} }).map(format);
        };
        const config = read('tsconfig.json');
        expect(checkWith(config).sort()).toEqual(
          ['panel.js', ...TYPED_SCRIPTS].map((file) => `${file}:1: the typed script is missing`).sort(),
        );
        expect(() => checkWith(config.replace('"strict"', '"stict"'))).toThrow("Unknown compiler option 'stict'");
        expect(checkWith(config.replace('"ES2022", "DOM", "DOM.Iterable"', ''))).toContain(
          "tsconfig.json:1: Cannot find global type 'Function'.",
        );
        const types = read('types/redaction.d.ts').replaceAll('SanitizedHarEntry', 'RenamedEntry');
        expect(() => check({ overrides: { 'types/redaction.d.ts': types } })).toThrow(
          `types/redaction.d.ts has to declare NetworkPlus.SanitizedHarEntry, which ${RULES} reads`,
        );

        const run = () =>
          spawnSync(process.execPath, [path.join(root, 'scripts', 'check-types.js')], { encoding: 'utf8' });
        write('tsconfig.json', config);
        expect(run()).toMatchObject({
          status: 1,
          stderr: 'ERROR: TypeScript is not installed. Run `npm ci` first.\n',
        });
        write(
          'node_modules/typescript/index.js',
          `module.exports = require(${JSON.stringify(require.resolve('typescript'))});`,
        );
        const { status, stderr } = run();
        expect(stderr).toContain('ERROR: panel.js:1: the typed script is missing\n');
        expect(status).toBe(1);
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
    TIMEOUT_MS,
  );
});
