'use strict';

// The list above GRID_WINDOW_MIN_ROWS paints only the rows near the viewport.
// These cases drive it the way a reader does and compare it with what a fully
// painted list would show.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { findBrowserExecutable, launchPanelPage, evaluate, delay } = require('./helpers/browser-harness');

const browserExecutable = findBrowserExecutable();
const runningInCi =
  process.env.GITHUB_ACTIONS === 'true' || Boolean(process.env.CI && process.env.CI.toLowerCase() !== 'false');
if (!browserExecutable && runningInCi) throw new Error('Large capture browser tests require Chrome or Edge in CI.');
// Every case owns its browser, profile and capture file.
const browserTest = browserExecutable ? test.concurrent : test.skip;
const TEST_TIMEOUT_MS = 90000;
// TEMPORARY: repeats the cases under investigation. Reverted before review ends.
const repeatTest = (times) => (name, run, limit) => {
  for (let round = 1; round <= times; round += 1) browserTest(`${name} [round ${round}]`, run, limit);
};
const ENTRIES = 3000;

const HELPERS = `
  window.__errors = [];
  addEventListener('error', (event) => window.__errors.push(event.message));
  addEventListener('unhandledrejection', (event) => window.__errors.push(String(event.reason)));
  window.__t = {
    wrap: () => document.getElementById('tableWrap'),
    rows: () => [...document.querySelectorAll('#tbody tr[data-row-id]')],
    ids: () => __t.rows().map((row) => Number(row.dataset.rowId)),
    row: (id) => document.querySelector('#tbody tr[data-row-id="' + id + '"]'),
    focusedId: () => Number(document.activeElement?.closest('tr[data-row-id]')?.dataset.rowId) || null,
    selectedId: () => Number(document.querySelector('#tbody tr.selected')?.dataset.rowId) || null,
    settle: async () => { for (let i = 0; i < 4; i += 1) await new Promise((done) => requestAnimationFrame(done)); },
    scroll: async (top) => { __t.wrap().scrollTop = top; await __t.settle(); },
    // Rows wholly inside the area below the sticky header.
    visible: () => {
      const box = __t.wrap().getBoundingClientRect();
      const top = document.querySelector('#thead th').getBoundingClientRect().bottom;
      const bottom = box.top + __t.wrap().clientHeight;
      return __t.rows().filter((row) => {
        const rect = row.getBoundingClientRect();
        return rect.top >= top - 1 && rect.bottom <= bottom + 1;
      }).map((row) => Number(row.dataset.rowId));
    },
    key: async (key, init = {}) => {
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
      await __t.settle();
    },
    load: (files) => {
      const transfer = new DataTransfer();
      for (const file of files) transfer.items.add(file);
      const input = document.getElementById('importFile');
      input.files = transfer.files;
      input.dispatchEvent(new Event('change'));
    },
  };`;

function buildEntry(index, text) {
  return {
    startedDateTime: new Date(Date.UTC(2026, 0, 15, 12) + index * 10).toISOString(),
    time: index % 700,
    request: {
      method: index % 5 ? 'GET' : 'POST',
      url: `https://host${index % 4}.example.test/items/${index}`,
      httpVersion: 'h2',
      headers: [{ name: 'accept', value: '*/*' }],
    },
    response: {
      status: index % 10 === 9 ? 500 : 200,
      statusText: '',
      httpVersion: 'h2',
      headers: [{ name: 'content-type', value: 'text/plain' }],
      content: { mimeType: 'text/plain', size: text.length, text },
    },
    timings: { wait: index % 700 },
  };
}

function captureFile(directory, count, textOf = (index) => 'body ' + index, postOf = () => null, urlOf = null) {
  const file = path.join(directory, 'capture.har');
  const entries = Array.from({ length: count }, (_, index) => {
    const entry = buildEntry(index, textOf(index));
    const text = postOf(index);
    if (text) entry.request.postData = { mimeType: 'text/plain', text };
    if (urlOf) entry.request.url = urlOf(index);
    return entry;
  });
  fs.writeFileSync(file, JSON.stringify({ log: { version: '1.2', entries } }));
  return file;
}

async function waitFor(page, expression, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await evaluate(page.cdp, expression);
    if (result) return result;
    await delay(25);
  }
  const seen = await evaluate(
    page.cdp,
    `['statusText', 'searchCount', 'searchPanelNotice'].map((id) => document.getElementById(id).textContent).concat(window.__errors)`,
  );
  throw new Error('Timed out waiting for ' + expression + ' with ' + JSON.stringify(seen));
}

async function importFile(page, file) {
  const { root } = await page.cdp.send('DOM.getDocument');
  const { nodeId } = await page.cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#importFile' });
  await page.cdp.send('DOM.setFileInputFiles', { nodeId, files: [file] });
  await waitFor(page, `document.getElementById('statusText').textContent.startsWith('Imported')`);
  await evaluate(page.cdp, '__t.settle()', true);
}

async function withCapture(options, run) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'network-plus-large-capture-'));
  let page;
  try {
    const file = options.live
      ? null
      : captureFile(directory, options.entries || ENTRIES, options.textOf, options.postOf, options.urlOf);
    page = await launchPanelPage({
      executable: browserExecutable,
      query: options.live ? '' : '?view=offline',
      initScript: HELPERS + (options.initScript || ''),
    });
    if (options.deviceScaleFactor) {
      await page.cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1280,
        height: 800,
        deviceScaleFactor: options.deviceScaleFactor,
        mobile: false,
      });
    }
    if (file) await importFile(page, file);
    const inPage = (body) => evaluate(page.cdp, `(async () => { ${body} })()`, true);
    await run(inPage, page);
    expect(await evaluate(page.cdp, 'window.__errors')).toEqual([]);
  } finally {
    if (page) await page.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

browserTest(
  'a long list paints a bounded window that matches the whole list at every scroll position',
  async () => {
    await withCapture({}, async (inPage) => {
      const views = await inPage(`
        const wrap = __t.wrap();
        const views = [];
        for (const part of [0, 0.001, 0.31, 0.5, 0.77, 1]) {
          await __t.scroll((wrap.scrollHeight - wrap.clientHeight) * part);
          const ids = __t.ids();
          const visible = __t.visible();
          const rowHeight = __t.row(visible[0]).getBoundingClientRect().height;
          views.push({
            painted: ids.length,
            ordered: ids.every((id, i) => i === 0 || ids[i - 1] < id),
            continuous: visible.every((id, i) => i === 0 || visible[i - 1] + 1 === id),
            // As many whole rows as the area holds, so nothing is blank.
            filled: visible.length >= Math.floor((wrap.clientHeight - 30) / rowHeight) - 1,
            first: visible[0],
            expectedFirst: Math.ceil(wrap.scrollTop / rowHeight) + 1,
            last: visible.at(-1),
            indexed: __t.rows().every((row) => Number(row.getAttribute('aria-rowindex')) === Number(row.dataset.rowId) + 1),
            striped: visible.every((id) => __t.row(id).matches(':nth-child(even)') === (id % 2 === 0)),
            tabStops: document.querySelectorAll('#tbody tr[tabindex="0"]').length,
          });
        }
        return views;
      `);
      for (const view of views) {
        expect(view).toMatchObject({
          ordered: true,
          continuous: true,
          filled: true,
          indexed: true,
          striped: true,
          tabStops: 1,
          first: view.expectedFirst,
        });
        expect(view.painted).toBeLessThan(120);
      }
      expect(views[0].first).toBe(1);
      expect(views.at(-1).last).toBe(ENTRIES);
      expect(
        await inPage(`return {
          rowcount: document.getElementById('grid').getAttribute('aria-rowcount'),
          counter: document.getElementById('counter').textContent,
          spacersHidden: [...document.querySelectorAll('.grid-spacer')].every((row) => row.getAttribute('aria-hidden') === 'true'),
        }`),
      ).toEqual({ rowcount: String(ENTRIES + 1), counter: '3,000 requests', spacersHidden: true });
    });
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'keyboard, selection and focus reach rows outside the window and survive scrolling away',
  async () => {
    await withCapture({}, async (inPage) => {
      const where = `({ focused: __t.focusedId(), selected: __t.selectedId(), shown: __t.visible().includes(__t.selectedId()) })`;
      const at = (id) => ({ focused: id, selected: id, shown: true });
      expect(await inPage(`__t.row(1).focus(); await __t.key('Enter'); return ${where}`)).toEqual(at(1));
      expect(await inPage(`await __t.key('End'); return ${where}`)).toEqual(at(ENTRIES));
      expect(await inPage(`await __t.key('ArrowUp'); return ${where}`)).toEqual(at(ENTRIES - 1));
      const paged = await inPage(`await __t.key('PageUp'); return ${where}`);
      expect(paged.shown).toBe(true);
      expect(paged.focused).toBeLessThan(ENTRIES - 10);
      expect(await inPage(`await __t.key('Home'); return ${where}`)).toEqual(at(1));
      expect(await inPage(`for (let i = 0; i < 60; i += 1) await __t.key('ArrowDown'); return ${where}`)).toEqual(
        at(61),
      );

      // The focused element itself stays while its row is far out of view.
      expect(
        await inPage(`
          const element = document.activeElement;
          await __t.scroll(__t.wrap().scrollHeight);
          const away = { same: document.activeElement === element, connected: element.isConnected, last: __t.visible().at(-1) };
          await __t.key('ArrowDown');
          return { ...away, ...${where} };
        `),
      ).toEqual({ same: true, connected: true, last: ENTRIES, ...at(62) });

      // Shift+click selects through rows that were never painted together.
      expect(
        await inPage(`
          await __t.scroll(__t.wrap().scrollHeight);
          __t.row(${ENTRIES}).dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
          await __t.settle();
          return {
            count: document.getElementById('selectedSize').textContent.split(' ')[0],
            painted: __t.rows().filter((row) => row.getAttribute('aria-selected') === 'true').length === __t.rows().length,
          };
        `),
      ).toEqual({ count: String(ENTRIES - 61), painted: true });

      // Closing the details returns focus to the selected row, wherever the list is.
      expect(
        await inPage(`
          __t.row(${ENTRIES - 3}).click();
          await __t.settle();
          await __t.scroll(0);
          document.querySelector('#detailsCloseBtn').click();
          await __t.settle();
          return ${where};
        `),
      ).toEqual(at(ENTRIES - 3));
    });
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'search, sorting and filters keep the window, the order and the counts together',
  async () => {
    const needles = [7, 1499, 2990];
    await withCapture(
      { textOf: (index) => (needles.includes(index) ? 'planted-needle ' : 'plain ') + index },
      async (inPage, page) => {
        await inPage(`
          document.getElementById('searchToggleBtn').click();
          const input = document.querySelector('.search-keyword-input');
          input.value = 'planted-needle';
          input.dispatchEvent(new Event('input', { bubbles: true }));
        `);
        await waitFor(page, `document.getElementById('searchCount').textContent === '3 matches'`);
        const visited = await inPage(`
          const visited = [];
          for (let i = 0; i < 3; i += 1) {
            document.querySelector('[aria-label="Next match for search keyword 1"]').click();
            await __t.settle();
            visited.push([__t.selectedId(), __t.visible().includes(__t.selectedId())]);
          }
          return visited;
        `);
        expect(visited.map(([id]) => id).sort((a, b) => a - b)).toEqual(needles.map((index) => index + 1));
        expect(visited.every(([, shown]) => shown)).toBe(true);

        // Matches only leaves a short list, which is painted in full again.
        expect(
          await inPage(`
            const toggle = document.getElementById('searchMatchesOnlyToggle');
            toggle.click();
            await __t.settle();
            const only = { ids: __t.ids(), rowcount: document.getElementById('grid').getAttribute('aria-rowcount'), spacers: document.querySelectorAll('.grid-spacer').length };
            toggle.click();
            await __t.settle();
            return { ...only, back: document.getElementById('grid').getAttribute('aria-rowcount') };
          `),
        ).toEqual({ ids: needles.map((index) => index + 1), rowcount: null, spacers: 0, back: String(ENTRIES + 1) });

        expect(
          await inPage(`
            const header = () => document.querySelector('#grid th[data-col-id="status"]');
            header().click();
            await __t.settle();
            await __t.scroll(0);
            const statuses = () => __t.visible().map((id) => __t.row(id).querySelector('[data-col-id="status"]').textContent);
            const ascending = { first: __t.visible()[0], all: new Set(statuses()).size, value: statuses()[0] };
            await __t.scroll(__t.wrap().scrollHeight);
            return { ascending, end: { last: __t.visible().at(-1), value: statuses().at(-1) } };
          `),
        ).toEqual({
          ascending: { first: 1, all: 1, value: '200' },
          end: { last: ENTRIES, value: '500' },
        });

        expect(
          await inPage(`
            document.querySelector('[data-status-facet="5xx"]').click();
            await __t.settle();
            return { ids: __t.ids().length, counter: document.getElementById('counter').textContent.includes('300') };
          `),
        ).toEqual({ ids: 300, counter: true });
      },
    );
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'density changes keep the rows in view and re-measure the window',
  async () => {
    await withCapture({}, async (inPage) => {
      const result = await inPage(`
        await __t.scroll(1500 * 24);
        const before = __t.visible()[0];
        const height = () => __t.row(__t.visible()[0]).getBoundingClientRect().height;
        const standard = height();
        const select = document.getElementById('densitySelect');
        select.value = document.documentElement.dataset.density === 'compact' ? 'standard' : 'compact';
        select.dispatchEvent(new Event('change', { bubbles: true }));
        await __t.settle();
        const visible = __t.visible();
        const wrap = __t.wrap();
        const changed = { shift: Math.abs(visible[0] - before), resized: height() !== standard };
        await __t.scroll(wrap.scrollHeight);
        // At the end, shorter rows must not pull the last one out of view.
        select.value = select.value === 'compact' ? 'standard' : 'compact';
        select.dispatchEvent(new Event('change', { bubbles: true }));
        await __t.settle();
        await __t.scroll(wrap.scrollHeight);
        select.value = 'compact';
        select.dispatchEvent(new Event('change', { bubbles: true }));
        await __t.settle();
        changed.keptEnd = __t.visible().at(-1);
        await __t.scroll(wrap.scrollHeight);
        return { ...changed, last: __t.visible().at(-1), end: Math.abs(wrap.scrollHeight - 30 - ${ENTRIES} * height()) < 40 };
      `);
      expect(result).toMatchObject({ resized: true, last: ENTRIES, keptEnd: ENTRIES, end: true });
      expect(result.shift).toBeLessThanOrEqual(1);
    });
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'a list taller than the browser can lay out still reaches every row',
  async () => {
    // At this pixel ratio 3,000 rows are taller than the height the list may use.
    await withCapture(
      { initScript: `Object.defineProperty(window, 'devicePixelRatio', { get: () => 1000 });` },
      async (inPage) => {
        const result = await inPage(`
          const wrap = __t.wrap();
          const steps = [];
          for (let step = 0; step <= 40; step += 1) {
            await __t.scroll((wrap.scrollHeight - wrap.clientHeight) * step / 40);
            const visible = __t.visible();
            const rowHeight = __t.row(visible[0]).getBoundingClientRect().height;
            steps.push({
              first: visible[0], last: visible.at(-1),
              continuous: visible.every((id, i) => i === 0 || visible[i - 1] + 1 === id),
              filled: visible.length >= Math.floor((wrap.clientHeight - 30) / rowHeight) - 1,
            });
          }
          return { height: wrap.scrollHeight, steps };
        `);
        expect(result.height).toBeLessThan(32100);
        expect(result.steps.filter((step) => !step.continuous || !step.filled)).toEqual([]);
        expect(result.steps[0].first).toBe(1);
        expect(result.steps.at(-1).last).toBe(ENTRIES);
        expect(result.steps.every((step, index) => index === 0 || step.first > result.steps[index - 1].first)).toBe(
          true,
        );
        const where = `({ focused: __t.focusedId(), selected: __t.selectedId(), shown: __t.visible().includes(__t.selectedId()) })`;
        const at = (id) => ({ focused: id, selected: id, shown: true });
        expect(
          await inPage(
            `await __t.scroll(0); __t.row(1).click(); __t.row(1).focus(); await __t.key('End'); return ${where}`,
          ),
        ).toEqual(at(ENTRIES));
        expect(await inPage(`await __t.key('Home'); return ${where}`)).toEqual(at(1));
        expect(await inPage(`for (let i = 0; i < 80; i += 1) await __t.key('ArrowDown'); return ${where}`)).toEqual(
          at(81),
        );
        // Closing the details brings a selected row back from far away.
        expect(
          await inPage(`
            await __t.scroll(__t.wrap().scrollHeight);
            document.querySelector('#detailsCloseBtn').click();
            await __t.settle();
            return ${where};
          `),
        ).toEqual(at(81));
      },
    );
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'full-text search reads archived bodies in batches with the answers of a row-by-row read',
  async () => {
    // 45 MiB of bodies evict most of the 32 MiB cache, so the search goes back to the file.
    const filler = 'x'.repeat(30000);
    const bodies = (index) => {
      if (index === 3) return 'caf\u00e9 \u{1f44b} "needle" \\ done';
      if (index === 700) return filler + 'NEEDLE';
      return filler + index;
    };
    const initScript = `
      Object.defineProperty(Navigator.prototype, 'hardwareConcurrency', { get: () => 8 });
      window.__batches = 0;
      window.__readers = new Set();
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (message, ...rest) {
        if (message?.file) {
          window.__batches += 1;
          window.__readers.add(this);
        }
        return post.call(this, message, ...rest);
      };`;
    await withCapture({ entries: 1500, textOf: bodies, initScript }, async (inPage, page) => {
      const search = async (query) => {
        await inPage(`
          if (!document.querySelector('.search-keyword-input')?.getClientRects().length) document.getElementById('searchToggleBtn').click();
          const input = document.querySelector('.search-keyword-input');
          input.value = ${JSON.stringify(query)};
          input.dispatchEvent(new Event('input', { bubbles: true }));
        `);
        await delay(600);
        await waitFor(
          page,
          `!document.getElementById('searchPanelNotice').textContent.includes('Searching') && document.getElementById('searchCount').textContent !== '\u2026'`,
        );
        return inPage(
          `return [document.getElementById('searchCount').textContent, document.getElementById('searchPanelNotice').textContent]`,
        );
      };
      expect(await search('needle')).toEqual(['2 matches', '']);
      // The batches of one search are shared between workers. A worker that
      // timed out is replaced, so there can be more of them than readers.
      const { batches, readers } = await inPage('return { batches: window.__batches, readers: window.__readers.size }');
      expect(batches).toBeGreaterThan(1);
      expect(readers).toBeGreaterThanOrEqual(Math.min(4, batches));
      expect(await search('\u{1f44b} "needle" \\ done')).toEqual(['1 match', '']);
      expect(await search('absent-everywhere')).toEqual(['No matches', '']);
      expect(await inPage('return window.__batches')).toBeGreaterThan(0);
    });
  },
  TEST_TIMEOUT_MS,
);

// A keyword typed and deleted again leaves the same search, but a reader that
// got its answer in between has dropped a batch. The reader that was still
// waiting must not finish the file as if every batch had been read.
browserTest(
  'archived bodies skipped while the keyword was briefly different are searched again',
  async () => {
    const filler = 'x'.repeat(30000);
    const initScript = `
      Object.defineProperty(Navigator.prototype, 'hardwareConcurrency', { get: () => 8 });
      window.__held = [];
      window.__answers = 0;
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (message, ...rest) {
        if (!message?.file || window.__held === null) return post.call(this, message, ...rest);
        // The first batch of each reader waits for the test.
        this.addEventListener('message', () => { window.__answers += 1; }, { once: true });
        window.__held.push(() => post.call(this, message, ...rest));
        return undefined;
      };`;
    // 90 MiB of bodies leave more batches in the file than there are readers.
    await withCapture(
      { entries: 3000, textOf: (index) => filler + ' needle ' + index, initScript },
      async (inPage, page) => {
        await inPage(`
        document.getElementById('searchToggleBtn').click();
        const input = document.querySelector('.search-keyword-input');
        input.value = 'needle';
        input.dispatchEvent(new Event('input', { bubbles: true }));
      `);
        await waitFor(page, 'window.__held.length === 4');
        const answered = await inPage(`
        const input = document.querySelector('.search-keyword-input');
        const type = (value) => {
          input.value = value;
          input.dispatchEvent(new Event('input', { bubbles: true }));
        };
        const held = window.__held;
        window.__held = null;
        type('needles');
        for (const release of held.slice(1)) release();
        // Typing again keeps the debounced search from starting meanwhile.
        const deadline = performance.now() + 2000;
        while (window.__answers < 3 && performance.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 20));
          type('needles');
        }
        const answers = window.__answers;
        type('needle');
        held[0]();
        return answers;
      `);
        expect(answered).toBe(3);
        await delay(600);
        await waitFor(
          page,
          `!document.getElementById('searchPanelNotice').textContent.includes('Searching') && document.getElementById('searchCount').textContent !== '\u2026'`,
        );
        expect(
          await inPage(
            `return [document.getElementById('searchCount').textContent, document.getElementById('searchPanelNotice').textContent]`,
          ),
        ).toEqual(['3000 matches', '']);
      },
    );
  },
  TEST_TIMEOUT_MS,
);

// The import notes where each response text lies in the file, and the search
// reads those bytes without parsing the entries. Whatever a body holds, the
// matches are the rows a search of the texts themselves finds, in list order.
repeatTest(12)(
  'archived bodies found by their place in the file match a search of the texts themselves',
  async () => {
    const COUNT = 21000;
    const filler = 'x'.repeat(2200);
    const endings = [
      (index) => 'plain needle ' + index,
      (index) => 'line one\n"Needle" on line two ' + index,
      (index) => 'x\name is a line break, then ame ' + index,
      (index) => 'tab\tname ' + index,
      (index) => 'caf\u00e9 \u{1f44b} needles ' + index,
      (index) => 'back\\slash and back\\needle ' + index,
      (index) => 'nothing to find ' + index,
    ];
    const textOf = (index) => filler + endings[index % endings.length](index);
    const expectedIds = (query, wholeWord) => {
      const source = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(wholeWord ? '\\b(?:' + source + ')\\b' : source, 'i');
      return Array.from({ length: COUNT }, (_, index) => index).filter((index) => regex.test(textOf(index)));
    };
    const initScript = `
      Object.defineProperty(Navigator.prototype, 'hardwareConcurrency', { get: () => 8 });
      window.__bodies = { located: 0, parsed: 0 };
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (message, ...rest) {
        for (let entry = 0; message?.file && entry < message.ranges.length / 2; entry += 1) {
          window.__bodies[message.bodies?.[entry * 3 + 2] ? 'located' : 'parsed'] += 1;
        }
        return post.call(this, message, ...rest);
      };`;
    // 46 MiB of bodies evict most of the 32 MiB cache, and 21,000 rows are searched in slices.
    await withCapture({ entries: COUNT, textOf, initScript }, async (inPage, page) => {
      const search = async (query, wholeWord = false) => {
        await inPage(`
          if (!document.querySelector('.search-keyword-input')?.getClientRects().length) document.getElementById('searchToggleBtn').click();
          const word = document.getElementById('searchOptWordBtn');
          if ((word.getAttribute('aria-pressed') === 'true') !== ${wholeWord}) word.click();
          const input = document.querySelector('.search-keyword-input');
          input.value = ${JSON.stringify(query)};
          input.dispatchEvent(new Event('input', { bubbles: true }));
        `);
        await delay(600);
        // Read in the same task that finds the search settled.
        const answer = `(() => {
          const count = document.getElementById('searchCount').textContent;
          const notice = document.getElementById('searchPanelNotice').textContent;
          return !notice.includes('Searching') && count !== '\u2026' && { count, notice };
        })()`;
        const found = await waitFor(page, answer);
        const visited = await inPage(`
          const visited = [];
          for (let i = 0; i < 3; i += 1) {
            document.querySelector('[aria-label="Next match for search keyword 1"]').click();
            await __t.settle();
            visited.push(__t.selectedId() - 1);
          }
          return visited;
        `);
        // Opening a match caches its body, and the body that drops out of the
        // full cache for it is read from the file again. The answer stands.
        return { found, visited, foundAfterVisits: await waitFor(page, answer) };
      };
      for (const [query, wholeWord] of [
        ['needle', false],
        ['name', false],
        ['needle', true],
        ['caf\u00e9', false],
        ['"needle"', false],
        ['back\\needle', false],
      ]) {
        const expected = expectedIds(query, wholeWord);
        const { found, visited, foundAfterVisits } = await search(query, wholeWord);
        const answer = { count: expected.length + ' matches', notice: '' };
        expect({ query, wholeWord, found, foundAfterVisits }).toEqual({
          query,
          wholeWord,
          found: answer,
          foundAfterVisits: answer,
        });
        // Next match walks the matches in the order of the list.
        const from = expected.indexOf(visited[0]);
        expect(from).toBeGreaterThan(-1);
        expect(visited).toEqual(expected.slice(from, from + 3));
      }
      expect(expectedIds('name', false)).toHaveLength(COUNT / endings.length);
      const bodies = await inPage('return window.__bodies');
      // Only an entry that a chunk of the file cut in two is parsed again.
      expect(bodies.located).toBeGreaterThan(bodies.parsed * 10);
      expect(bodies.parsed).toBeGreaterThan(0);
    });
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'a short list that grows into a window keeps the rows in view',
  async () => {
    await withCapture({}, async (inPage) => {
      const result = await inPage(`
        const select = document.getElementById('densitySelect');
        select.value = 'compact';
        select.dispatchEvent(new Event('change', { bubbles: true }));
        const facet = () => document.querySelector('[data-status-facet="5xx"]');
        facet().click();
        await __t.settle();
        // A list painted in full, with rows shorter than the default height.
        const wrap = __t.wrap();
        await __t.scroll(4000);
        const short = { rows: __t.ids().length, position: __t.ids().indexOf(__t.visible()[0]) };
        facet().click();
        await __t.settle();
        return { short, windowed: wrap.classList.contains('is-windowed'), position: __t.visible()[0] - 1, top: wrap.scrollTop };
      `);
      expect(result).toMatchObject({ short: { rows: 300 }, windowed: true, top: 4000 });
      expect(result.position).toBe(result.short.position);
    });
  },
  TEST_TIMEOUT_MS,
);

// Sorts and scrolls after a failed search: the list must still paint.
const FAILED_SEARCH_VIEW = `
  document.querySelector('#grid th[data-col-id="id"]').click();
  await __t.settle();
  await __t.scroll(__t.wrap().scrollHeight / 2);
  return {
    painted: __t.visible().length > 5,
    count: document.getElementById('searchCount').textContent,
    notice: document.getElementById('searchPanelNotice').textContent.startsWith('The search failed'),
  };`;

browserTest(
  'a pattern that fails on a windowed list leaves the list painted and says so',
  async () => {
    await withCapture({ postOf: (index) => (index === 5 ? 'a'.repeat(4000000) : null) }, async (inPage, page) => {
      await inPage(`
        document.getElementById('searchToggleBtn').click();
        document.getElementById('searchOptRegexBtn').click();
        const input = document.querySelector('.search-keyword-input');
        input.value = '(?:(a)|(b))*~';
        input.dispatchEvent(new Event('input', { bubbles: true }));
      `);
      await waitFor(page, `document.getElementById('statusText').textContent.startsWith('The search failed')`);
      expect(await inPage(FAILED_SEARCH_VIEW)).toEqual({ painted: true, count: '', notice: true });
      await inPage(`
        const input = document.querySelector('.search-keyword-input');
        input.value = 'items/2999';
        input.dispatchEvent(new Event('input', { bubbles: true }));
      `);
      await waitFor(page, `document.getElementById('searchCount').textContent === '1 match'`);
    });
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'auto-scroll follows a request that arrives while a search is prepared',
  async () => {
    const initScript = `
      globalThis.chrome = {
        runtime: { lastError: null, getManifest: () => ({ version: '1.0.0' }) },
        storage: { local: { get: (_keys, done) => done({}), set: (_items, done) => done?.() } },
        devtools: {
          network: { onRequestFinished: { addListener: (listener) => { window.__live = listener; } } },
          panels: { openResource() {} },
        },
      };
      window.__emit = (id, url) => window.__live({
        startedDateTime: new Date(1767225600000 + id).toISOString(),
        time: 1,
        request: { method: 'GET', url: url || 'https://example.test/live/' + id, headers: [] },
        response: { status: 200, statusText: '', httpVersion: 'h2', headers: [], bodySize: 0, content: { size: 0, mimeType: 'text/plain' } },
        timings: { wait: 1 },
        getContent: (done) => done('', ''),
      });`;
    await withCapture({ live: true, initScript }, async (inPage, page) => {
      await waitFor(page, `typeof window.__live === 'function'`);
      await inPage('for (let id = 1; id <= 20100; id += 1) __emit(id); await __t.settle();');
      await waitFor(page, `__t.visible().at(-1) === 20100`);
      await inPage(`
        document.getElementById('searchToggleBtn').click();
        const count = document.getElementById('searchCount');
        const observer = new MutationObserver(() => {
          if (count.textContent !== '\u2026') return;
          observer.disconnect();
          for (let id = 20101; id <= 20200; id += 1) __emit(id);
          window.__emitted = true;
        });
        observer.observe(count, { childList: true, characterData: true, subtree: true });
        const input = document.querySelector('.search-keyword-input');
        input.value = 'live/20200';
        input.dispatchEvent(new Event('input', { bubbles: true }));
      `);
      await waitFor(page, `window.__emitted && document.getElementById('searchCount').textContent === '1 match'`);
      await waitFor(page, `__t.visible().at(-1) === 20200`);

      // A pattern that matched until a long URL arrived: the rows painted as
      // matches are painted again, and the new row still shows.
      await inPage(`
        document.getElementById('searchOptRegexBtn').click();
        const input = document.querySelector('.search-keyword-input');
        input.value = '(?:(a)|(b))*(~|/20200$)';
        input.dispatchEvent(new Event('input', { bubbles: true }));
      `);
      await waitFor(page, `document.getElementById('searchCount').textContent === '1 match'`);
      const marked = `return document.getElementById('tbody').innerHTML.includes('Matches search keyword')`;
      expect(await inPage(marked)).toBe(true);
      await inPage(`__emit(20201, 'data:text/plain,' + 'a'.repeat(4000000)); await __t.settle();`);
      await waitFor(page, `document.getElementById('searchPanelNotice').textContent.startsWith('The search failed')`);
      await waitFor(page, `__t.ids().at(-1) === 20201`);
      expect(await inPage(marked)).toBe(false);
    });
  },
  TEST_TIMEOUT_MS,
);

repeatTest(30)(
  'a sliced search recovers from a pattern that fails and yields to a full render',
  async () => {
    const options = { entries: 20500, postOf: (index) => (index === 5 ? 'a'.repeat(4000000) : null) };
    await withCapture(options, async (inPage, page) => {
      const type = (query) =>
        inPage(`
          const input = document.querySelector('.search-keyword-input');
          input.value = ${JSON.stringify(query)};
          input.dispatchEvent(new Event('input', { bubbles: true }));
        `);
      const settled = `!document.getElementById('searchPanelNotice').textContent.includes('Searching') && document.getElementById('searchCount').textContent !== '\u2026'`;
      await inPage(`
        document.getElementById('searchToggleBtn').click();
        document.getElementById('searchOptRegexBtn').click();
      `);
      // The regex engine runs out of stack on this one. A blank keyword added
      // meanwhile must not hide that.
      await inPage(`
        const count = document.getElementById('searchCount');
        const observer = new MutationObserver(() => {
          if (count.textContent !== '\u2026') return;
          observer.disconnect();
          document.getElementById('searchAddBtn').click();
        });
        observer.observe(count, { childList: true, characterData: true, subtree: true });
      `);
      await type('(?:(a)|(b))*~');
      await waitFor(page, `document.getElementById('statusText').textContent.startsWith('The search failed')`);
      expect(await evaluate(page.cdp, settled)).toBe(true);
      expect(await inPage(`return document.querySelectorAll('.search-keyword-input').length`)).toBe(2);
      expect(await inPage(FAILED_SEARCH_VIEW)).toEqual({ painted: true, count: '', notice: true });

      await inPage(`document.getElementById('searchOptRegexBtn').click();`);
      // Sorting while the answers are being worked out renders the whole list.
      await inPage(`
        const count = document.getElementById('searchCount');
        window.__sorted = 0;
        const observer = new MutationObserver(() => {
          if (count.textContent !== '\u2026' || window.__sorted) return;
          window.__sorted = 1;
          observer.disconnect();
          document.querySelector('#grid th[data-col-id="status"]').click();
        });
        observer.observe(count, { childList: true, characterData: true, subtree: true });
      `);
      await type('items/2049');
      await waitFor(page, `window.__sorted === 1 && ${settled}`);
      await inPage('await __t.settle()');
      // 2049 and 20490 to 20499.
      expect(await inPage(`return document.getElementById('searchCount').textContent`)).toBe('11 matches');
      const visited = await inPage(`
        const visited = [];
        for (let i = 0; i < 11; i += 1) {
          document.querySelector('[aria-label="Next match for search keyword 1"]').click();
          await __t.settle();
          visited.push(__t.selectedId() - 1);
        }
        return visited;
      `);
      // In the order of the list: status 200 first, then the two that are 500.
      expect(visited).toEqual([20490, 20491, 20492, 20493, 20494, 20495, 20496, 20497, 20498, 2049, 20499]);
    });
  },
  TEST_TIMEOUT_MS,
);

// Every row whose own fields do not match is looked up once more among the body
// matches, in a WeakMap. Counting those look-ups by task tells how many rows
// the task went through that showed the result, without timing anything.
const COUNT_ROWS_PER_TASK = `
  window.__task = { rows: 0, atResult: [] };
  window.__recounted = 0;
  const get = WeakMap.prototype.get;
  WeakMap.prototype.get = function (key) {
    if (key && key.startedDateTime !== undefined && key.url !== undefined) __task.rows += 1;
    return get.call(this, key);
  };
  const ping = new MessageChannel();
  ping.port1.onmessage = () => { __task.rows = 0; ping.port2.postMessage(null); };
  ping.port2.postMessage(null);
  addEventListener('DOMContentLoaded', () => {
    const watch = (id, seen) => new MutationObserver(seen)
      .observe(document.getElementById(id), { childList: true, characterData: true, subtree: true });
    watch('searchCount', () => {
      const text = document.getElementById('searchCount').textContent;
      if (/[0-9]/.test(text)) __task.atResult.push([text, __task.rows]);
    });
    watch('statsSummary', (records) => { __recounted += records.length; });
  });`;
const MAX_ROWS_AT_RESULT = 2000;
const typeKeyword = (query, index = 0) => `{
  const input = document.querySelectorAll('.search-keyword-input')[${index}];
  input.value = ${JSON.stringify(query)};
  input.dispatchEvent(new Event('input', { bubbles: true }));
}`;
// Runs once, as soon as the panel says that it is searching.
const whileSearching = (action) => `{
  const count = document.getElementById('searchCount');
  const observer = new MutationObserver(() => {
    if (count.textContent !== '\u2026') return;
    observer.disconnect();
    ${action}
  });
  observer.observe(count, { childList: true, characterData: true, subtree: true });
}`;
const searchShows = (count) => `document.getElementById('searchCount').textContent === '${count}' &&
  !document.getElementById('searchPanelNotice').textContent.includes('Searching')`;

browserTest(
  'a sliced search shows its result without going through the whole list again',
  async () => {
    await withCapture({ entries: 21000, initScript: COUNT_ROWS_PER_TASK }, async (inPage, page) => {
      const view = `(() => {
        const text = (id) => document.getElementById(id).textContent;
        return {
          header: document.getElementById('thead').innerHTML,
          // The current match is marked from the next render on.
          rows: document.getElementById('tbody').innerHTML.replace(' search-match-current', ''),
          texts: ['counter', 'searchCount', 'searchPanelNotice', 'statsSummary', 'totalSize'].map(text),
        };
      })()`;
      await inPage(`document.getElementById('searchToggleBtn').click(); __recounted = 0; ${typeKeyword('items/2')}`);
      // 2, 20 to 29, 200 to 299, 2000 to 2999 and 20000 to 20999.
      await waitFor(page, searchShows('2111 matches'));
      await inPage(`await __t.settle(); ${typeKeyword('items/1')}`);
      // 1, 10 to 19, 100 to 199, 1000 to 1999 and 10000 to 19999.
      await waitFor(page, searchShows('11111 matches'));
      await inPage('await __t.settle()');
      const results = await inPage('return { tasks: __task.atResult, recounted: __recounted }');
      expect(results.tasks.map(([count]) => count)).toEqual(expect.arrayContaining(['2111 matches', '11111 matches']));
      for (const [, rows] of results.tasks) expect(rows).toBeLessThan(MAX_ROWS_AT_RESULT);
      // Another keyword changes no figure of the list.
      expect(results.recounted).toBe(0);

      // What was painted is what a full render paints.
      const painted = await inPage(`return ${view}`);
      expect(painted.rows).toContain('Matches search keyword');
      const rendered = await inPage(`
        const toggle = document.getElementById('searchMatchesOnlyToggle');
        toggle.click();
        await __t.settle();
        const listed = document.getElementById('counter').textContent;
        toggle.click();
        await __t.settle();
        return { listed, recounted: __recounted, view: ${view} };
      `);
      expect(rendered.listed).toContain('11,111 / 21,000 requests');
      expect(rendered.recounted).toBeGreaterThan(0);
      expect(rendered.view).toEqual(painted);

      // With Matches only on, another keyword lists other rows.
      await inPage(`
        document.getElementById('searchMatchesOnlyToggle').click();
        await __t.settle();
        ${typeKeyword('items/2')}
      `);
      await waitFor(page, searchShows('2111 matches'));
      await inPage('await __t.settle()');
      expect(await inPage(`return document.getElementById('counter').textContent`)).toContain(
        '2,111 / 21,000 requests',
      );
      expect(await inPage('return __t.ids().slice(0, 3)')).toEqual([3, 21, 22]);
    });
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'a keyword typed or added while a search runs is searched in slices as well',
  async () => {
    await withCapture({ entries: 21000, initScript: COUNT_ROWS_PER_TASK }, async (inPage, page) => {
      await inPage(`
        document.getElementById('searchToggleBtn').click();
        ${whileSearching(typeKeyword('items/1'))}
        ${typeKeyword('items/2')}
      `);
      await waitFor(page, searchShows('11111 matches'));
      for (const [, rows] of await inPage('return __task.atResult')) expect(rows).toBeLessThan(MAX_ROWS_AT_RESULT);

      await inPage(`
        ${whileSearching(`document.getElementById('searchAddBtn').click();`)}
        ${typeKeyword('items/2')}
      `);
      await waitFor(page, searchShows('2111 matches'));
      expect(await inPage(`return document.querySelectorAll('.search-keyword-input').length`)).toBe(2);

      // A request that matches both keywords is listed once, in list order.
      await inPage(typeKeyword('/items/1999', 1));
      // 1999 and 19990 to 19999 join the 2111.
      await waitFor(page, searchShows('2122 matches'));
      await inPage(typeKeyword('/items/2999', 1));
      await waitFor(page, searchShows('2111 matches'));
      await inPage(`document.getElementById('searchMatchesOnlyToggle').click(); await __t.settle();`);
      expect(await inPage('return __t.ids().slice(0, 12)')).toEqual([3, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 201]);
    });
  },
  TEST_TIMEOUT_MS,
);

repeatTest(10)(
  'a keyword typed while a search runs is searched once',
  async () => {
    // The pause after typing lasts longer here, so that the search of the first
    // keyword always ends within it and goes on to the second keyword itself.
    const initScript = `
      const wait = window.setTimeout;
      window.setTimeout = (run, ms, ...args) => wait(run, window.__typed && ms === 250 ? 3000 : ms, ...args);
      window.__counts = [];
      addEventListener('DOMContentLoaded', () => {
        const count = document.getElementById('searchCount');
        new MutationObserver(() => {
          if (count.textContent !== __counts.at(-1)) __counts.push(count.textContent);
        }).observe(count, { childList: true, characterData: true, subtree: true });
      });`;
    await withCapture({ entries: 21000, initScript }, async (inPage, page) => {
      await inPage(`
        document.getElementById('searchToggleBtn').click();
        ${whileSearching(`window.__typed = true; ${typeKeyword('items/2')}`)}
        ${typeKeyword('items/1')}
      `);
      await waitFor(page, searchShows('2111 matches'));
      await delay(3500);
      // Going back to the ellipsis would drop a press on Next match meanwhile.
      expect(await inPage('return __counts.filter(Boolean)')).toEqual(['\u2026', '2111 matches']);
    });
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'a body that arrives after its row was collected is still found',
  async () => {
    const initScript = `
      globalThis.chrome = {
        runtime: { lastError: null, getManifest: () => ({ version: '1.0.0' }) },
        storage: { local: { get: (_keys, done) => done({}), set: (_items, done) => done?.() } },
        devtools: {
          network: { onRequestFinished: { addListener: (listener) => { window.__live = listener; } } },
          panels: { openResource() {} },
        },
      };
      window.__held = [];
      window.__emit = (id) => window.__live({
        startedDateTime: new Date(1767225600000 + id).toISOString(),
        time: 1,
        request: { method: 'GET', url: 'https://example.test/live/' + id, headers: [] },
        response: { status: 200, statusText: '', httpVersion: 'h2', headers: [], bodySize: 5, content: { size: 5, mimeType: 'text/plain' } },
        timings: { wait: 1 },
        getContent: (done) => { if (id === 7) __held.push(done); else done('plain', ''); },
      });
      // The body of row 7 arrives once the row after it is collected. The others
      // are slow to collect, so the frame that tells the search about that body
      // comes before the list is painted.
      const frame = window.requestAnimationFrame;
      window.requestAnimationFrame = (run) => (window.__eager ? (queueMicrotask(run), 0) : frame.call(window, run));
      const get = WeakMap.prototype.get;
      WeakMap.prototype.get = function (key) {
        if (window.__armed && key && key.url !== undefined) {
          if (key.id === 8 && __held.length) {
            window.__eager = true;
            window.__released = __held.splice(0).map((done) => done('late-needle', '')).length;
          }
          if (window.__eager && key.id % 1000 === 0) for (const end = performance.now() + 10; performance.now() < end;);
          if (window.__eager && key.id === 20000) window.__armed = window.__eager = false;
        }
        return get.call(this, key);
      };`;
    await withCapture({ live: true, initScript }, async (inPage, page) => {
      await waitFor(page, `typeof window.__live === 'function'`);
      await inPage('for (let id = 1; id <= 20100; id += 1) __emit(id); await __t.settle();');
      await waitFor(page, `__t.visible().at(-1) === 20100`);
      await inPage(`
        document.getElementById('searchToggleBtn').click();
        ${whileSearching('window.__armed = true;')}
        ${typeKeyword('late-needle')}
      `);
      await waitFor(page, `window.__released > 0 && ${searchShows('1 match')}`);
    });
  },
  TEST_TIMEOUT_MS,
);

// Plain http(s) URLs are split into Domain and Path without parsing each one.
// The browser's own URL stays the reference, for those and for every URL that
// it rewrites or rejects.
browserTest(
  'imported rows show the domain and path that URL reports',
  async () => {
    const origins = [
      'https://plain.example.test',
      'http://plain.example.test',
      'https://UPPER.Example.Test',
      'https://default.example.test:443',
      'http://default.example.test:80',
      'https://port.example.test:8443',
      'https://user:secret@login.example.test',
      'https://[::1]:3000',
      'https://127.1',
      'https://xn--r8jz45g.example.test',
      'https://\u4f8b\u3048.example.test',
      'https://ex%61mple.test',
      'https://dotted.example.test.',
      'https://under_score.example.test',
    ];
    const rests = [
      '/',
      '/items/42',
      '/a/b.json?x=1&y=two',
      '/a//b',
      '/~user/file-name_1.v2',
      '/a?',
      '/a??',
      '/?q=%20a+b%2F',
      '/a/./b',
      '/a/../b',
      '/.well-known/x',
      '/a/%2e/b',
      '/a/%2E%2E/b',
      '/a%20b',
      '/%41%7e%7E',
      '/a b',
      "/a'b",
      "/a?q='x'",
      '/a?q="x"',
      '/a?q=<x>',
      '/a#frag',
      '/a\\b',
      '/\u65e5\u672c?q=\u96ea',
      '/a;p=1',
      '/a:b@c',
      '/a!$&()*+,=',
      '/a?x=!$()*,:;@',
      '/a?x=[1]{2}|^`',
      '/a|b^c[d]{e}`f',
      '/%',
      '/a?%zz',
      '',
      '?x=1',
    ];
    const urls = ['not a url', 'data:text/plain,hello', 'blob:https://plain.example.test/5d76341a', 'about:blank'];
    for (const origin of origins) for (const rest of rests) urls.push(origin + rest);
    await withCapture({ entries: urls.length, urlOf: (index) => urls[index] }, async (inPage) => {
      const rows = await inPage(`
        const urls = ${JSON.stringify(urls)};
        const cell = (row, column) => row.querySelector('td[data-col-id="' + column + '"]').textContent;
        return __t.rows().map((row) => {
          const url = urls[Number(row.dataset.rowId) - 1];
          let expected;
          try {
            const parsed = new URL(url);
            expected = { domain: parsed.host || parsed.protocol, path: parsed.pathname + parsed.search };
          } catch (_error) {
            expected = { domain: '', path: url };
          }
          return { url, shown: { domain: cell(row, 'domain'), path: cell(row, 'path') }, expected };
        });
      `);
      expect(rows).toHaveLength(urls.length);
      for (const row of rows) expect({ url: row.url, ...row.shown }).toEqual({ url: row.url, ...row.expected });
    });
  },
  TEST_TIMEOUT_MS,
);
