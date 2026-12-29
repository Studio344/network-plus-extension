'use strict';

const { findBrowserExecutable, launchPanelPage, evaluate, delay } = require('./helpers/browser-harness');

const browserExecutable = findBrowserExecutable();
const runningInCi = process.env.GITHUB_ACTIONS === 'true' || Boolean(process.env.CI && process.env.CI.toLowerCase() !== 'false');
if (!browserExecutable && runningInCi) throw new Error('Diagnosis browser tests require Chrome or Edge in CI.');
const browserTest = browserExecutable ? test.concurrent : test.skip;

const har = (entries) => JSON.stringify({ log: { version: '1.2', entries } });
const entry = (path, response, extra = {}) => ({
  startedDateTime: '2026-03-02T09:00:00.000Z',
  time: 80,
  request: { method: 'GET', url: 'https://app.example.test/' + path, headers: [] },
  response: { status: 200, statusText: '', headers: [], content: { mimeType: 'text/plain', text: '', size: 0 }, ...response },
  timings: { wait: 70, receive: 5 },
  ...extra,
});

async function waitFor(page, expression) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const result = await evaluate(page.cdp, expression);
    if (result) return result;
    await delay(25);
  }
  throw new Error('The diagnosis fixture did not reach the expected state: ' + expression);
}

async function openCapture(fileExpression, rowCount, size = {}) {
  const page = await launchPanelPage({
    executable: browserExecutable,
    query: '?view=offline',
    initScript: "localStorage.setItem('networkPlus.lang', 'en');",
    ...size,
  });
  await evaluate(page.cdp, `(() => {
    const transfer = new DataTransfer();
    transfer.items.add(${fileExpression});
    const input = document.querySelector('#importFile');
    input.files = transfer.files; input.dispatchEvent(new Event('change')); return true;
  })()`);
  await waitFor(page, `document.querySelectorAll('#tbody tr').length === ${rowCount}`);
  return page;
}

const openHar = (entries, size) =>
  openCapture(`new File([${JSON.stringify(har(entries))}], 'synthetic.har')`, entries.length, size);

async function selectRow(page, path) {
  await evaluate(page.cdp, `(() => {
    const row = [...document.querySelectorAll('#tbody tr')].find((item) => item.textContent.includes(${JSON.stringify(path)}));
    row.click(); return true;
  })()`);
  await waitFor(page, `document.querySelector('.details-title, #detailsTitle').textContent.includes(${JSON.stringify(path)})`);
}

const readDiagnosis = (page) => evaluate(page.cdp, `(() => {
  const block = document.querySelector('#detailsDiagnosis');
  return { hidden: block.hidden, height: block.getBoundingClientRect().height, text: block.textContent.trim(),
    label: block.getAttribute('aria-label'), elements: block.querySelectorAll('*').length,
    overflows: block.scrollWidth > block.clientWidth };
})()`);

browserTest('the details name a likely cause, follow the language and take no space without a finding', async () => {
  const page = await openHar([
    entry('expired', { status: 0, _error: 'net::ERR_CERT_DATE_INVALID' }),
    entry('fine', { status: 200 }),
  ]);
  try {
    await selectRow(page, 'expired');
    const english = await readDiagnosis(page);
    expect(english).toMatchObject({ hidden: false, label: 'Diagnosis' });
    expect(english.text).toContain('Likely cause: the server certificate is outside its validity period (ERR_CERT_DATE_INVALID)');

    await evaluate(page.cdp, `(() => {
      const select = document.querySelector('#langSelect');
      select.value = 'ja'; select.dispatchEvent(new Event('change', { bubbles: true })); return true;
    })()`);
    await waitFor(page, "document.querySelector('#detailsDiagnosis').textContent.includes('可能性が高い原因')");
    expect(await readDiagnosis(page)).toMatchObject({ hidden: false, label: '診断' });

    await selectRow(page, 'fine');
    expect(await readDiagnosis(page)).toMatchObject({ hidden: true, height: 0, text: '' });
  } finally {
    await page.close();
  }
}, 60000);

browserTest('a narrow panel wraps the diagnosis, and captured markup stays text', async () => {
  const page = await openHar(
    [
      entry('session', {
        status: 302,
        redirectURL: 'https://' + 'long-tenant-name-'.repeat(3) + 'x.okta.com/<img src=x onerror=alert(1)>',
      }),
      entry('markup', { status: 503, statusText: '<img src=x>', headers: [{ name: 'Retry-After', value: '<img src=x>' }] }),
    ],
    { width: 460, height: 800 },
  );
  try {
    await selectRow(page, 'session');
    const redirect = await readDiagnosis(page);
    expect(redirect.text).toContain('Possible cause');
    expect(redirect.text).toContain('.okta.com');
    expect(redirect.text).not.toContain('onerror');
    expect(redirect.overflows).toBe(false);
    await selectRow(page, 'markup');
    expect(await readDiagnosis(page)).toMatchObject({ hidden: false, elements: 4 });
    expect(await evaluate(page.cdp, "document.querySelectorAll('#detailsDiagnosis img').length")).toBe(0);
  } finally {
    await page.close();
  }
}, 60000);

browserTest('a SAZ with session timers imports its times and names the slow phase', async () => {
  const page = await openCapture(
    `new File([window.fflate.zipSync({
      'raw/1_c.txt': window.fflate.strToU8('GET https://app.example.test/timed HTTP/1.1\\r\\n\\r\\n'),
      'raw/1_s.txt': window.fflate.strToU8('HTTP/1.1 200 OK\\r\\nContent-Type: text/plain\\r\\n\\r\\nok'),
      'raw/1_m.xml': window.fflate.strToU8('<Session SID="1"><SessionTimers ClientBeginRequest="2026-03-02T09:00:00.0000000Z" ' +
        'ServerGotRequest="2026-03-02T09:00:00.0100000Z" ServerBeginResponse="2026-03-02T09:00:07.0100000Z" ' +
        'ServerDoneResponse="2026-03-02T09:00:07.0200000Z" ClientDoneResponse="2026-03-02T09:00:07.0300000Z" /></Session>'),
      'raw/2_c.txt': window.fflate.strToU8('GET https://app.example.test/untimed HTTP/1.1\\r\\n\\r\\n'),
      'raw/2_s.txt': window.fflate.strToU8('HTTP/1.1 200 OK\\r\\nContent-Type: text/plain\\r\\n\\r\\nok'),
    })], 'timers.saz')`,
    2,
  );
  try {
    await selectRow(page, '/timed');
    const timed = await readDiagnosis(page);
    expect(timed.text).toContain('Likely cause: a slow answer from the server (7.00 s)');
    await selectRow(page, 'untimed');
    expect((await readDiagnosis(page)).hidden).toBe(true);
  } finally {
    await page.close();
  }
}, 60000);
