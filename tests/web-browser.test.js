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
    '#webSkip',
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

  async function shot(name) {
    if (!shotDirectory) return;
    fs.mkdirSync(shotDirectory, { recursive: true });
    const { data } = await browser.cdp.send('Page.captureScreenshot', { format: 'png' });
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
        accept: '.har,.saz,.zip',
        brand: 'Web',
        gridVisibility: 'hidden',
      });
      expect(await pageProblems()).toBe('{"csp":[],"errors":[]}');
      await shot('landing-1280');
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
      // Its end was never recorded, so the phases total their own sum, not 0 ms.
      const timingTotal = "document.querySelector('#res-timing .timing-duration.timing-row--total').textContent";
      expect(await evaluate(browser.cdp, timingTotal)).toBe('2 ms');
      await evaluate(browser.cdp, "document.querySelectorAll('#tbody tr[data-row-id]')[0].click()");
      await waitUntil("document.getElementById('res-timing').textContent.includes('120 ms')", 'the recorded wait');
      expect(await evaluate(browser.cdp, timingTotal)).toBe('250 ms');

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
        /opens \.har, \.saz and Playwright trace \.zip files/,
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
