'use strict';
/**
 * Network+ Web in a real browser: the built site, served as static files,
 * opens dropped captures through the panel's own import, exports them
 * sanitized, and never sends a request beyond fetching its own files.
 */

const fs = require('fs');
const http = require('http');
const path = require('path');
const { strToU8, zipSync } = require('../vendor/fflate');
const {
  delay,
  findBrowserExecutable,
  startBrowserSession,
  evaluate,
  stopBrowser,
  removeProfileDirectory,
} = require('./helpers/browser-harness');
const { serveWebSite } = require('./helpers/web-site');
const { FLAGS, SECRETS, buildSaz } = require('./helpers/saz-fixture');
const { LANGUAGES, PAGES, TEAM_PAGE, pagePath } = require('../scripts/web-pages');

// Every static page: the guides and the team-edition page.
const LINKED_PAGES = [...PAGES, TEAM_PAGE];
const GUIDE_PATHS = LINKED_PAGES.flatMap((page) => LANGUAGES.map((language) => pagePath(page.slug, language)));

const browserExecutable = findBrowserExecutable();
const runningInCi =
  process.env.GITHUB_ACTIONS === 'true' || Boolean(process.env.CI && process.env.CI.toLowerCase() !== 'false');
if (!browserExecutable && runningInCi) {
  throw new Error('Network+ Web browser regressions require an executable Chrome or Edge in CI.');
}
const browserTest = browserExecutable ? test : test.skip;
// Optional: set to a directory to keep screenshots of each state.
const shotDirectory = process.env.NETWORK_PLUS_WEB_SHOTS || '';

// Secret-shaped fixtures are assembled at run time so the repository holds no
// literal that a secret scanner would report.
const fill = (alphabet, length) => {
  let out = '';
  for (let index = 0; index < length; index += 1) out += alphabet[(index * 7 + 3) % alphabet.length];
  return out;
};
const ALNUM = 'aB3dE5gH7jK9mN2pQ4rS6tU8vW1xY0zCfLiOqT';
const base64url = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const JWT = [base64url({ alg: 'HS256', typ: 'JWT' }), base64url({ sub: 'web-fixture' }), fill(ALNUM, 43)].join('.');
const SESSION = fill('0123456789abcdef', 32);
const COOKIE = 'sid=' + fill(ALNUM, 40);

const harEntry = (overrides) => ({
  startedDateTime: '2026-12-24T01:00:00.000Z',
  time: 120,
  request: {
    method: 'GET',
    url: 'https://static.example.test/app.css',
    httpVersion: 'HTTP/2',
    headers: [],
    queryString: [],
    cookies: [],
    headersSize: -1,
    bodySize: 0,
  },
  response: {
    status: 200,
    statusText: 'OK',
    httpVersion: 'HTTP/2',
    headers: [{ name: 'content-type', value: 'text/css' }],
    cookies: [],
    content: { size: 14, mimeType: 'text/css', text: 'body{margin:0}' },
    redirectURL: '',
    headersSize: -1,
    bodySize: 14,
  },
  cache: {},
  timings: { send: 1, wait: 110, receive: 9 },
  ...overrides,
});

const HAR = JSON.stringify({
  log: {
    version: '1.2',
    creator: { name: 'fixture', version: '1' },
    entries: [
      harEntry({
        request: {
          ...harEntry().request,
          url: 'https://api.example.test/v1/orders?session=' + SESSION + '&api-version=2',
          headers: [
            { name: 'authorization', value: 'Bearer ' + JWT },
            { name: 'cookie', value: COOKIE },
            { name: 'x-request-id', value: '7b1e-44c0' },
          ],
        },
        response: {
          ...harEntry().response,
          status: 500,
          statusText: 'Internal Server Error',
          headers: [{ name: 'content-type', value: 'application/json' }],
          content: {
            size: 60,
            mimeType: 'application/json',
            text: '{"error":"order_lookup_failed","code":"E1042","retry":false}',
          },
        },
      }),
      harEntry({ startedDateTime: '2026-12-24T01:00:01.000Z' }),
    ],
  },
});

const TRACE = zipSync({
  'trace.trace': strToU8('{"type":"context-options"}\n'),
  'trace.network': strToU8(
    JSON.stringify({
      type: 'resource-snapshot',
      snapshot: harEntry({
        request: { ...harEntry().request, url: 'https://app.example.test/from-playwright-trace' },
        response: {
          ...harEntry().response,
          headers: [{ name: 'content-type', value: 'application/json' }],
          content: { size: 15, mimeType: 'application/json', _sha1: 'ab12.json' },
        },
      }),
    }) + '\n',
  ),
  'resources/ab12.json': strToU8('{"trace":"yes"}'),
});

const SAZ = zipSync({
  'raw/1_c.txt': strToU8(
    'GET https://fiddler.example.test/from-saz-archive HTTP/1.1\r\nHost: fiddler.example.test\r\n\r\n',
  ),
  'raw/1_s.txt': strToU8('HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 2\r\n\r\nok'),
});

const INIT_SCRIPT = `(() => {
  // The panel follows the browser language; pin English so the suite reads
  // the same on any machine. about:blank has no storage, hence the guard.
  try {
    localStorage.setItem('networkPlus.lang', 'en');
  } catch {}
  window.__web = { csp: [], blobs: [], errors: [] };
  document.addEventListener('securitypolicyviolation', (event) => {
    window.__web.csp.push(event.violatedDirective + ' ' + event.blockedURI);
  });
  window.addEventListener('error', (event) => window.__web.errors.push(String(event.message)));
  window.addEventListener('unhandledrejection', (event) => window.__web.errors.push(String(event.reason)));
  const createObjectURL = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (source) => {
    if (source instanceof Blob) window.__web.blobs.push(source);
    return createObjectURL(source);
  };
})()`;

describe('Network+ Web in a real browser', () => {
  let site;
  let browser;
  let outside;
  const outsideHits = [];
  const browserRequests = [];

  async function waitUntil(expression, label, timeout = 15000) {
    const deadline = Date.now() + timeout;
    let last;
    while (Date.now() < deadline) {
      try {
        last = await evaluate(browser.cdp, expression, true);
        if (last) return last;
      } catch (error) {
        // Navigation destroys the execution context mid-poll; retry.
        last = error.message;
      }
      await delay(50);
    }
    throw new Error('Network+ Web never reached: ' + label + ' (last: ' + JSON.stringify(last) + ').');
  }

  // `mobile` makes the browser honour the viewport meta tag as a phone does.
  // Emulation is the only way to get a narrow layout here: a desktop browser
  // window, headless included, is never narrower than about 500 px.
  async function setViewport(width, height, mobile = false) {
    await browser.cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile,
    });
    await delay(150);
  }

  async function open(width = 1280, height = 800, mobile = false) {
    await setViewport(width, height, mobile);
    await browser.cdp.send('Page.navigate', { url: site.origin + '/' });
    await waitUntil(
      "document.readyState === 'complete' && !!document.getElementById('statusText') && " +
        "document.documentElement.getAttribute('data-web-state') === 'landing'",
      'the landing state',
    );
    await delay(200);
  }

  async function drop(name, bytes, type) {
    // The panel keeps its file input disabled until the previous import settles.
    await waitUntil("!document.getElementById('importFile').disabled", 'the panel to accept a file');
    await evaluate(
      browser.cdp,
      `(() => {
        const bytes = Uint8Array.from(atob(${JSON.stringify(Buffer.from(bytes).toString('base64'))}), (c) => c.charCodeAt(0));
        const transfer = new DataTransfer();
        transfer.items.add(new File([bytes], ${JSON.stringify(name)}, { type: ${JSON.stringify(type)} }));
        window.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }));
      })()`,
    );
  }

  const gridShows = (text) => `document.getElementById('tbody').textContent.includes(${JSON.stringify(text)})`;
  // What a visitor must be able to see and press without scrolling sideways.
  const LANDING_PARTS = [
    '.web-brand',
    '.web-lang',
    '#webLangEn',
    '#webLangJa',
    '#webTitle',
    '.web-lead',
    '#webChoose',
    '#webSample',
    '#webSkip',
    '.web-store-line a:first-of-type',
    '.web-store-line a:last-of-type',
    '.web-team a',
    '.web-support a:first-of-type',
    '.web-support a:last-of-type',
  ];
  const overflow = () =>
    evaluate(
      browser.cdp,
      `(() => {
        const landing = document.getElementById('webLanding');
        const cutOff = (selector) => {
          const box = landing.querySelector(selector).getBoundingClientRect();
          return box.width === 0 || box.left < 0 || box.right > window.innerWidth;
        };
        return {
          viewport: window.innerWidth,
          pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          landingOverflow: landing.hidden ? 0 : landing.scrollWidth - landing.clientWidth,
          cutOff: landing.hidden ? [] : ${JSON.stringify(LANDING_PARTS)}.filter(cutOff),
          scrolledTo: (window.scrollTo(500, 0), window.scrollX),
        };
      })()`,
    );

  // `wholePage` keeps what is below the fold too; a guide page is a document to read.
  async function shot(name, wholePage = false) {
    if (!shotDirectory) return;
    fs.mkdirSync(shotDirectory, { recursive: true });
    // Clipped to the emulated size: a phone viewport is taller than the real window, and an
    // unclipped capture repeats the top of the page below the window's edge.
    const { cssContentSize, cssLayoutViewport } = await browser.cdp.send('Page.getLayoutMetrics');
    const { width, height } = wholePage
      ? cssContentSize
      : { width: cssLayoutViewport.clientWidth, height: cssLayoutViewport.clientHeight };
    const options = { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width, height, scale: 1 } };
    const { data } = await browser.cdp.send('Page.captureScreenshot', options);
    fs.writeFileSync(path.join(shotDirectory, name + '.png'), Buffer.from(data, 'base64'));
  }

  const pageProblems = () =>
    evaluate(browser.cdp, 'JSON.stringify({ csp: window.__web.csp, errors: window.__web.errors })');

  beforeAll(async () => {
    if (!browserExecutable) return;
    site = await serveWebSite();
    // A second origin that must never hear from the page.
    outside = http.createServer((request, response) => {
      outsideHits.push(request.method + ' ' + request.url);
      response.writeHead(204, { 'Access-Control-Allow-Origin': '*' });
      response.end();
    });
    outside.on('upgrade', (request, socket) => {
      outsideHits.push('UPGRADE ' + request.url);
      socket.destroy();
    });
    await new Promise((resolve) => outside.listen(0, '127.0.0.1', resolve));
    browser = await startBrowserSession(browserExecutable);
    const { cdp } = browser;
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await cdp.send('Network.enable');
    if (process.platform === 'darwin') await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: INIT_SCRIPT });
    // Exports are read from the Blob the panel builds; nothing needs to land
    // in a downloads folder.
    await cdp.send('Page.setDownloadBehavior', { behavior: 'deny' }).catch(() => {});
    cdp.onEvent('Network.requestWillBeSent', (event) => browserRequests.push(event.request));
  }, 90000);

  afterAll(async () => {
    if (browser) {
      await browser.cdp.close();
      await stopBrowser(browser.browserProcess);
      removeProfileDirectory(browser.profileDirectory);
    }
    if (outside) {
      outside.closeAllConnections();
      await new Promise((resolve) => outside.close(resolve));
    }
    if (site) await site.close();
  });

  browserTest(
    'boots the unchanged panel in its saved-capture mode behind the landing',
    async () => {
      await open();
      const state = await evaluate(
        browser.cdp,
        `({
          view: new URLSearchParams(location.search).get('view'),
          dataView: document.documentElement.getAttribute('data-view'),
          landingHidden: document.getElementById('webLanding').hidden,
          title: document.getElementById('webTitle').textContent,
          accept: document.getElementById('importFile').getAttribute('accept'),
          brand: document.querySelector('.brand-sub-text').textContent,
          gridVisibility: getComputedStyle(document.getElementById('grid')).visibility,
        })`,
      );
      expect(state).toEqual({
        view: 'offline',
        dataView: 'offline',
        landingHidden: false,
        title: 'Open a HAR, SAZ or Playwright trace here. The file stays on your device.',
        accept: '.har,.saz,.json,.zip,.gz',
        brand: 'Web',
        gridVisibility: 'hidden',
      });
      expect(await pageProblems()).toBe('{"csp":[],"errors":[]}');
      await shot('landing-1280');
      await evaluate(browser.cdp, "document.querySelector('.web-support').scrollIntoView({ block: 'end' })");
      await shot('landing-support-1280');
    },
    60000,
  );

  browserTest(
    'follows the panel language setting from the landing switch',
    async () => {
      await open();
      await evaluate(browser.cdp, "document.getElementById('webLangJa').click()");
      await waitUntil(
        "document.documentElement.lang === 'ja' && document.getElementById('webTitle').textContent.includes('HAR・SAZ')",
        'Japanese landing copy',
      );
      expect(await evaluate(browser.cdp, "document.getElementById('langSelect').value")).toBe('ja');
      await shot('landing-ja-1280');
      await evaluate(browser.cdp, "document.getElementById('webLangEn').click()");
      await waitUntil(
        "document.getElementById('webTitle').textContent.startsWith('Open a HAR')",
        'English landing copy',
      );
    },
    60000,
  );

  browserTest(
    'opens a dropped HAR, searches it and exports it without the planted secrets',
    async () => {
      await open();
      await drop('sample.har', Buffer.from(HAR), 'application/json');
      await waitUntil(gridShows('orders') + ' && ' + gridShows('app.css'), 'both HAR rows in the grid');
      expect(await evaluate(browser.cdp, "document.documentElement.getAttribute('data-web-state')")).toBe('viewer');
      expect(await evaluate(browser.cdp, "getComputedStyle(document.getElementById('grid')).visibility")).toBe(
        'visible',
      );

      await evaluate(browser.cdp, "document.getElementById('searchToggleBtn').click()");
      await waitUntil("!!document.querySelector('.search-keyword-input')", 'the search keyword input');
      await evaluate(
        browser.cdp,
        `(() => {
          const input = document.querySelector('.search-keyword-input');
          input.focus();
          input.value = 'orders';
          input.dispatchEvent(new Event('input', { bubbles: true }));
        })()`,
      );
      await waitUntil("document.getElementById('searchCount').textContent === '1 match'", 'one search match');
      await shot('viewer-1280');

      await evaluate(browser.cdp, "document.getElementById('exportHarBtn').click()");
      await waitUntil("document.getElementById('dataSafetyDialog').open", 'the export dialog');
      await evaluate(browser.cdp, "document.getElementById('dataSafetySanitizedBtn').click()");
      const exported = await waitUntil(
        `(async () => {
          const blob = window.__web.blobs.filter((candidate) => candidate.type === 'application/json').pop();
          return blob ? blob.text() : '';
        })()`,
        'the sanitized HAR blob',
      );
      const har = JSON.parse(exported);
      expect(har.log._networkPlus.sanitized).toBe(true);
      expect(har.log.entries).toHaveLength(2);
      expect(exported).not.toContain(JWT);
      expect(exported).not.toContain(SESSION);
      expect(exported).not.toContain(COOKIE);
      expect(exported).toContain('[REDACTED]');
      // What a reader needs to investigate the failure is still there.
      expect(exported).toContain('order_lookup_failed');
      expect(exported).toContain('7b1e-44c0');
      expect(exported).toContain('api-version=2');
      expect(await pageProblems()).toBe('{"csp":[],"errors":[]}');
    },
    90000,
  );

  browserTest(
    'opens a dropped Playwright trace and a dropped SAZ archive',
    async () => {
      await open();
      await drop('trace.zip', TRACE, 'application/zip');
      await waitUntil(gridShows('from-playwright-trace'), 'the trace request in the grid');
      await drop('capture.saz', SAZ, 'application/octet-stream');
      await waitUntil(gridShows('from-saz-archive'), 'the SAZ request in the grid');
      expect(await pageProblems()).toBe('{"csp":[],"errors":[]}');
    },
    90000,
  );

  browserTest(
    'shows the times Fiddler recorded and keeps one-sided SAZ sessions',
    async () => {
      await open();
      await drop('fiddler.saz', buildSaz(), 'application/octet-stream');
      await waitUntil(gridShows('/v1/untimed'), 'the Fiddler sessions in the grid');
      const rows = await evaluate(
        browser.cdp,
        `Array.from(document.querySelectorAll('#tbody tr[data-row-id]'), (row) =>
          ['method', 'status', 'duration'].map((id) => row.querySelector('td[data-col-id="' + id + '"]').textContent))`,
      );
      expect(rows).toEqual([
        ['GET', '200', '250 ms'],
        ['POST', '', '—'],
        ['', '502', '40 ms'],
        ['GET', '204', '—'],
      ]);

      // The aborted request says why it has no body instead of looking empty.
      await evaluate(browser.cdp, "document.querySelectorAll('#tbody tr[data-row-id]')[1].click()");
      await waitUntil(
        "document.getElementById('res-body').textContent.includes('The SAZ capture has no response for this request.')",
        'the missing-response reason',
      );
      await shot('saz-one-sided');
      await evaluate(browser.cdp, "document.querySelectorAll('#tbody tr[data-row-id]')[0].click()");
      await waitUntil("document.getElementById('res-timing').textContent.includes('120 ms')", 'the recorded wait');

      await evaluate(browser.cdp, "document.getElementById('exportHarBtn').click()");
      await waitUntil("document.getElementById('dataSafetyDialog').open", 'the export dialog');
      await evaluate(browser.cdp, "document.getElementById('dataSafetySanitizedBtn').click()");
      const exported = await waitUntil(
        `(async () => {
          const blob = window.__web.blobs.filter((candidate) => candidate.type === 'application/json').pop();
          return blob ? blob.text() : '';
        })()`,
        'the sanitized HAR blob',
      );
      const { entries } = JSON.parse(exported).log;
      expect(entries).toHaveLength(4);
      expect(entries[0].startedDateTime).toBe('2026-12-24T01:00:00.123Z');
      expect(entries[0].timings).toEqual({
        blocked: -1,
        dns: 12,
        connect: 75,
        ssl: 45,
        send: 0.5,
        wait: 120,
        receive: 30,
      });
      for (const kept of [...Object.values(SECRETS), ...Object.values(FLAGS)]) expect(exported).not.toContain(kept);
      expect(await pageProblems()).toBe('{"csp":[],"errors":[]}');
    },
    90000,
  );

  browserTest(
    'takes a trace from the file picker path and explains a file it cannot open',
    async () => {
      await open();
      // The picker path: the browser sets the input's files and fires change.
      await evaluate(
        browser.cdp,
        `(() => {
          const bytes = Uint8Array.from(atob(${JSON.stringify(Buffer.from(TRACE).toString('base64'))}), (c) => c.charCodeAt(0));
          const transfer = new DataTransfer();
          transfer.items.add(new File([bytes], 'picked.zip', { type: 'application/zip' }));
          const input = document.getElementById('importFile');
          input.files = transfer.files;
          input.dispatchEvent(new Event('change', { bubbles: true }));
        })()`,
      );
      await waitUntil(gridShows('from-playwright-trace'), 'the picked trace in the grid');

      await evaluate(browser.cdp, "document.getElementById('webAbout').click()");
      await waitUntil("!document.getElementById('webLanding').hidden", 'the landing again');
      await drop('notes.txt', Buffer.from('hello'), 'text/plain');
      await waitUntil("!document.getElementById('webNotice').hidden", 'the unsupported-file notice');
      expect(await evaluate(browser.cdp, "document.getElementById('webNotice').textContent")).toMatch(
        /opens HAR, SAZ and Playwright trace files, also zipped/,
      );
      await drop('broken.zip', Buffer.from('not a zip'), 'application/zip');
      await waitUntil(
        "document.getElementById('webNotice').textContent === 'This file is not a readable ZIP archive.'",
        'the unreadable-ZIP notice',
      );
      expect(await evaluate(browser.cdp, "document.getElementById('webLanding').hidden")).toBe(false);
    },
    90000,
  );

  browserTest(
    'fits 375 px and 320 px phone viewports without horizontal scrolling, in both languages and with a capture open',
    async () => {
      for (const width of [375, 320]) {
        const fits = { viewport: width, pageOverflow: 0, landingOverflow: 0, cutOff: [], scrolledTo: 0 };
        await open(width, 720, true);
        expect(await overflow()).toEqual(fits);
        await shot('landing-' + width);

        await evaluate(browser.cdp, "document.getElementById('webLangJa').click()");
        await waitUntil("document.getElementById('webTitle').textContent.includes('HAR・SAZ')", 'Japanese copy');
        await delay(200);
        expect(await overflow()).toEqual(fits);
        await shot('landing-ja-' + width);
        await evaluate(browser.cdp, "document.querySelector('.web-support').scrollIntoView({ block: 'end' })");
        await shot('landing-support-ja-' + width);
        await evaluate(browser.cdp, "document.getElementById('webLangEn').click()");
        await waitUntil("document.getElementById('webTitle').textContent.startsWith('Open a HAR')", 'English copy');

        await drop('sample.har', Buffer.from(HAR), 'application/json');
        await waitUntil(gridShows('orders'), 'the HAR rows at ' + width + ' px');
        await delay(300);
        expect(await overflow()).toEqual(fits);
        await shot('viewer-' + width);
      }
    },
    120000,
  );

  browserTest(
    'opens the built-in sample through the panel import in one click, and from a link',
    async () => {
      await open();
      await evaluate(browser.cdp, "document.getElementById('webSample').click()");
      await waitUntil(gridShows('recommendations'), 'the sample rows');
      await waitUntil(
        "/(^|\\D)12 requests/.test(document.getElementById('counter').textContent)",
        'all twelve sample requests',
      );
      const state = await evaluate(
        browser.cdp,
        `({
          landingHidden: document.getElementById('webLanding').hidden,
          state: document.documentElement.getAttribute('data-web-state'),
          status: document.getElementById('statusText').textContent,
          failed: ['503', '401', '404'].filter((code) =>
            Array.from(document.querySelectorAll('#tbody td')).some((cell) => cell.textContent.trim() === code),
          ),
        })`,
      );
      expect(state.landingHidden).toBe(true);
      expect(state.state).toBe('viewer');
      // The panel reports it as an imported HAR: the sample took the same path as a dropped file.
      expect(state.status).toMatch(/12 requests from HAR/);
      expect(state.failed).toEqual(['503', '401', '404']);
      expect(await pageProblems()).toBe('{"csp":[],"errors":[]}');
      await shot('sample-1280');

      // The failed order and the export dialog are the pictures on the guide pages (web/shots/).
      await evaluate(
        browser.cdp,
        `Array.from(document.querySelectorAll('#tbody tr')).find((row) => Array.from(row.cells).some((cell) => cell.textContent.trim() === '503')).click()`,
      );
      await waitUntil(
        "document.body.textContent.includes('503 Service Unavailable')",
        'the failed order in the inspector',
      );
      await delay(300);
      await shot('sample-detail-1280');
      await evaluate(browser.cdp, "document.getElementById('exportHarBtn').click()");
      await waitUntil("document.getElementById('dataSafetyDialog').open", 'the export dialog');
      // The button the sanitizer guide tells the visitor to choose.
      expect(await evaluate(browser.cdp, "document.getElementById('dataSafetySanitizedBtn').textContent.trim()")).toBe(
        'Export sanitized HAR',
      );
      expect(await evaluate(browser.cdp, "document.getElementById('exportHarBtn').title")).toMatch(
        /^Export network data/,
      );
      await delay(300);
      await shot('sample-export-1280');
      await evaluate(browser.cdp, "document.getElementById('dataSafetyDialog').close()");

      // A guide page links here with the language of that page and the sample already open.
      await setViewport(1280, 800);
      await browser.cdp.send('Page.navigate', { url: site.origin + '/?lang=ja&sample=1' });
      await waitUntil(
        "document.readyState === 'complete' && document.documentElement.getAttribute('data-web-state') === 'viewer'",
        'the viewer from a sample link',
      );
      await waitUntil(gridShows('recommendations'), 'the sample rows from a link');
      expect(
        await evaluate(
          browser.cdp,
          `({
            lang: document.documentElement.lang,
            select: document.getElementById('langSelect').value,
            search: location.search,
          })`,
        ),
        // The link is followed once: neither parameter stays to be replayed by a reload.
      ).toEqual({ lang: 'ja', select: 'ja', search: '?view=offline' });
      expect(await pageProblems()).toBe('{"csp":[],"errors":[]}');

      // Anything else in those parameters changes nothing.
      await browser.cdp.send('Page.navigate', { url: site.origin + '/?lang=xx&sample=0' });
      await waitUntil(
        "document.readyState === 'complete' && location.search === '?view=offline'",
        'the landing from a link with unknown values',
      );
      expect(
        await evaluate(
          browser.cdp,
          `({
            state: document.documentElement.getAttribute('data-web-state'),
            lang: document.documentElement.lang,
            rows: document.querySelectorAll('#tbody tr').length,
          })`,
        ),
      ).toEqual({ state: 'landing', lang: 'en', rows: 0 });

      // At a desktop size the store links are on the first screen, under the drop area.
      expect(
        await evaluate(
          browser.cdp,
          `Array.from(document.querySelectorAll('.web-store-line a'), (link) => link.getBoundingClientRect().bottom <= window.innerHeight)`,
        ),
      ).toEqual([true, true]);

      // If the sample script did not load, the visitor is told and stays on the landing.
      await evaluate(browser.cdp, "delete window.NetworkPlusSample; document.getElementById('webSample').click()");
      await waitUntil("!document.getElementById('webNotice').hidden", 'the missing-sample notice');
      expect(
        await evaluate(
          browser.cdp,
          `({
            notice: document.getElementById('webNotice').textContent,
            landingHidden: document.getElementById('webLanding').hidden,
          })`,
        ),
      ).toEqual({ notice: 'The sample could not be loaded. Reload the page and try again.', landingHidden: false });
    },
    90000,
  );

  browserTest(
    'shows every guide page without a script, a blocked resource or sideways scrolling, and leads into the viewer',
    async () => {
      const openGuide = async (file) => {
        await browser.cdp.send('Page.navigate', { url: site.origin + '/' + file });
        await waitUntil(
          "document.readyState === 'complete' && location.pathname.endsWith(" +
            JSON.stringify('/' + file) +
            ") && !!document.querySelector('h1')",
          'the guide page ' + file,
        );
        await delay(150);
      };
      const measure = () =>
        evaluate(
          browser.cdp,
          `(() => {
            const outside = (element) => {
              const box = element.getBoundingClientRect();
              return box.width === 0 || box.left < 0 || box.right > window.innerWidth;
            };
            const links = Array.from(document.querySelectorAll('a'));
            return {
              lang: document.documentElement.lang,
              pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
              cutOff: Array.from(document.querySelectorAll('a, h1, h2, img, li, dd, pre')).filter(outside).length,
              brokenImages: Array.from(document.images).filter((image) => !image.complete || !image.naturalWidth).length,
              scripts: document.querySelectorAll('script:not([type="application/ld+json"])').length,
              styled: getComputedStyle(document.querySelector('.web-primary')).backgroundColor !== 'rgba(0, 0, 0, 0)',
              smallestLink: Math.floor(Math.min(...links.map((link) => link.getBoundingClientRect().height))),
              background: getComputedStyle(document.body).backgroundColor,
              scrolledTo: (window.scrollTo(500, 0), window.scrollX),
            };
          })()`,
        );
      for (const [width, mobile] of [
        [1280, false],
        [375, true],
        [320, true],
      ]) {
        await setViewport(width, mobile ? 720 : 800, mobile);
        for (const file of GUIDE_PATHS) {
          await openGuide(file);
          const state = await measure();
          expect({ file, width, ...state }).toMatchObject({
            file,
            width,
            lang: file.startsWith('ja/') ? 'ja' : 'en',
            pageOverflow: 0,
            cutOff: 0,
            brokenImages: 0,
            scripts: 0,
            styled: true,
            scrolledTo: 0,
          });
          // 44px targets on a phone; 24px is the floor for a pointer.
          expect({ file, width, target: state.smallestLink >= (mobile ? 44 : 24) }).toEqual({
            file,
            width,
            target: true,
          });
          expect(await pageProblems()).toBe('{"csp":[],"errors":[]}');
          await shot('guide-' + file.replace(/\.html$/, '').replace('/', '-') + '-' + width, true);
        }
      }

      // With no script, the theme follows the system setting.
      await setViewport(1280, 800);
      const scheme = (value) =>
        browser.cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
      try {
        await scheme('light');
        await openGuide('har-sanitizer.html');
        const light = (await measure()).background;
        await shot('guide-har-sanitizer-light-1280', true);
        await openGuide('team.html');
        await shot('guide-team-light-1280', true);
        await scheme('dark');
        await openGuide('har-sanitizer.html');
        expect((await measure()).background).not.toBe(light);
        await shot('guide-har-sanitizer-dark-1280', true);
      } finally {
        await browser.cdp.send('Emulation.setEmulatedMedia', { features: [] });
      }

      // The sample link on a Japanese page opens the viewer in Japanese with the sample listed.
      await openGuide('ja/saz-viewer.html');
      await evaluate(browser.cdp, `document.querySelector('a[href$="sample=1"]').click()`);
      await waitUntil(
        "location.pathname === '/' && document.readyState === 'complete' && " +
          "document.documentElement.getAttribute('data-web-state') === 'viewer'",
        'the viewer from a guide page',
      );
      await waitUntil(gridShows('recommendations'), 'the sample rows from a guide page');
      expect(await evaluate(browser.cdp, 'document.documentElement.lang')).toBe('ja');
      await shot('sample-from-guide-ja-1280');

      // The other button opens the landing, ready for a file, in the language of the page.
      await openGuide('har-viewer.html');
      await evaluate(browser.cdp, `document.querySelector('a.web-primary').click()`);
      await waitUntil(
        "location.pathname === '/' && document.readyState === 'complete' && " +
          "document.documentElement.getAttribute('data-web-state') === 'landing' && document.documentElement.lang === 'en'",
        'the landing from a guide page',
      );
      // Each guide is linked from the landing in the language it is showing.
      expect(
        await evaluate(
          browser.cdp,
          `Array.from(document.querySelectorAll('#webLanding a[data-web-page]'), (link) => link.getAttribute('href'))`,
        ),
      ).toEqual(LINKED_PAGES.map((page) => pagePath(page.slug, 'en')));
      await evaluate(browser.cdp, "document.getElementById('webLangJa').click()");
      await waitUntil("document.documentElement.lang === 'ja'", 'Japanese landing');
      expect(
        await evaluate(
          browser.cdp,
          `Array.from(document.querySelectorAll('#webLanding a[data-web-page]'), (link) => link.getAttribute('href'))`,
        ),
      ).toEqual(LINKED_PAGES.map((page) => pagePath(page.slug, 'ja')));
    },
    180000,
  );

  browserTest(
    'still renders sandboxed srcdoc frames under the page policy',
    async () => {
      await open();
      // The panel previews captured HTML in a srcdoc frame; the page policy
      // must not block that frame from loading.
      const loaded = await evaluate(
        browser.cdp,
        `new Promise((resolve) => {
          const frame = document.createElement('iframe');
          frame.srcdoc = '<p id="probe">ok</p>';
          frame.addEventListener('load', () => {
            resolve(frame.contentDocument && frame.contentDocument.getElementById('probe') ? 'loaded' : 'blocked');
          });
          document.body.appendChild(frame);
          setTimeout(() => resolve('timeout'), 4000);
        })`,
        true,
      );
      expect(loaded).toBe('loaded');
      expect(await pageProblems()).toBe('{"csp":[],"errors":[]}');
    },
    60000,
  );

  browserTest(
    'keeps panel shortcuts from opening dialogs behind the landing',
    async () => {
      await open();
      const pressQuestionMark = `(() => {
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true, cancelable: true }));
        return Array.from(document.querySelectorAll('dialog[open]'), (dialog) => dialog.id);
      })()`;
      expect(await evaluate(browser.cdp, pressQuestionMark)).toEqual([]);
      // The same key still reaches the panel once the viewer is showing.
      await evaluate(browser.cdp, "document.getElementById('webSkip').click()");
      expect(await evaluate(browser.cdp, pressQuestionMark)).toEqual(['shortcutDialog']);
    },
    60000,
  );

  browserTest(
    'has the browser refuse every way of sending data to another origin',
    async () => {
      await open();
      const target = 'http://127.0.0.1:' + outside.address().port;
      const attempts = await evaluate(
        browser.cdp,
        `(async () => {
          const target = ${JSON.stringify(target)};
          const outcome = {};
          outcome.fetch = await fetch(target + '/fetch', { method: 'POST', body: 'x', mode: 'no-cors' }).then(
            () => 'sent',
            () => 'refused',
          );
          outcome.xhr = await new Promise((resolve) => {
            const request = new XMLHttpRequest();
            request.onload = () => resolve('sent');
            request.onerror = () => resolve('refused');
            try {
              request.open('POST', target + '/xhr');
              request.send('x');
            } catch {
              resolve('refused');
            }
          });
          outcome.beacon = navigator.sendBeacon(target + '/beacon', 'x') ? 'queued' : 'refused';
          outcome.socket = await new Promise((resolve) => {
            try {
              const socket = new WebSocket(target.replace('http', 'ws') + '/socket');
              socket.onopen = () => resolve('sent');
              socket.onerror = () => resolve('refused');
            } catch {
              resolve('refused');
            }
          });
          outcome.image = await new Promise((resolve) => {
            const image = new Image();
            image.onload = () => resolve('sent');
            image.onerror = () => resolve('refused');
            image.src = target + '/image.png';
          });
          await new Promise((resolve) => setTimeout(resolve, 500));
          outcome.violations = window.__web.csp.length;
          return outcome;
        })()`,
        true,
      );
      expect(attempts.fetch).toBe('refused');
      expect(attempts.xhr).toBe('refused');
      expect(attempts.socket).toBe('refused');
      expect(attempts.image).toBe('refused');
      expect(attempts.violations).toBeGreaterThanOrEqual(5);
      // Whatever each API reported, nothing reached the other origin.
      expect(outsideHits).toEqual([]);
    },
    60000,
  );

  browserTest(
    'sent nothing anywhere: every request was a GET for one of the site files',
    async () => {
      // Runs last, over everything the cases above did.
      expect(browserRequests.length).toBeGreaterThan(8);
      const foreign = browserRequests
        .filter((request) => !/^(?:data|blob):/.test(request.url))
        // The refusal test's own attempts are stopped by the policy before
        // they leave the browser; the empty hit list above proves that.
        .filter((request) => !request.url.startsWith('http://127.0.0.1:' + outside.address().port + '/'))
        .filter((request) => request.method !== 'GET' || !request.url.startsWith(site.origin + '/'))
        .map((request) => request.method + ' ' + request.url);
      expect(foreign).toEqual([]);
      const unexpected = site.requests
        .filter((request) => request.method !== 'GET' || !['', ...site.files].includes(request.path.slice(1)))
        .map((request) => request.method + ' ' + request.path);
      expect(unexpected).toEqual([]);
    },
    30000,
  );
});
