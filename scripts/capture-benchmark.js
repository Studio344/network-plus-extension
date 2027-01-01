'use strict';

// Large-capture benchmark: imports a synthetic HAR into the real panel in a
// headless browser and times what a reader waits for.
//
//   node scripts/capture-benchmark.js [--entries <n>] [--entry-bytes <n>]
//                                     [--panel <dir>] [--work <dir>]
//                                     [--timeout <seconds>] [--json]
//                                     [--profile <step>]
//
// The capture is generated from the entry index alone, holds no real traffic
// and is written to --work (artifacts/capture-benchmark, which Git ignores).
// A file with the same shape is reused, so two panels are compared on the same
// bytes: point --panel at another checkout to measure it.
//
// The search is typed into a capture nobody has searched yet, then edited to a
// keyword that matches the same requests, then set back to the first keyword.
//
// Other programs that use the memory slow a large capture down by a tenth and
// more: compare two panels with runs that take turns, on a quiet machine.
//
// --profile samples the CPU during one step (import, scroll, select, search,
// searchEdited, searchRepeated or sort), lists the functions with the most
// time of their own and writes the profile beside the capture, for the
// Performance panel. Sampling slows the step down: compare timings from runs
// without it.

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const DEFAULTS = { entries: 100000, 'entry-bytes': 1000, timeout: 120 };
const NEEDLE = 'bench-needle';
const NEEDLE_EVERY = 1000;
const SCROLL_STEPS = 60;
const PROFILE_TOP = 15;
const PROFILE_STEPS = ['import', 'scroll', 'select', 'search', 'searchEdited', 'searchRepeated', 'sort'];
const START_EPOCH = Date.parse('2026-01-15T12:00:00.000Z');
const WRITE_BATCH_CHARS = 4 * 1024 * 1024;

const METHODS = ['GET', 'GET', 'GET', 'POST', 'PUT', 'DELETE'];
const STATUSES = [200, 200, 200, 204, 304, 404, 500];
const TYPES = ['application/json', 'text/css', 'text/javascript', 'image/png'];

// The body pads the entry to the requested size, so entries × entry-bytes is
// the size of the file. Every NEEDLE_EVERY-th body carries the search needle.
function buildEntry(index, entryBytes) {
  const mimeType = TYPES[index % TYPES.length];
  const entry = {
    startedDateTime: new Date(START_EPOCH + index * 7).toISOString(),
    time: (index * 37) % 2500,
    request: {
      method: METHODS[index % METHODS.length],
      url: `https://host${index % 40}.bench.test/v1/items/${index}?page=${index % 97}`,
      httpVersion: 'h2',
      headers: [
        { name: 'accept', value: '*/*' },
        { name: 'user-agent', value: 'Synthetic/1.0 (capture benchmark)' },
        { name: 'x-request-id', value: `request-${index}` },
      ],
      queryString: [],
      cookies: [],
      headersSize: -1,
      bodySize: 0,
    },
    response: {
      status: STATUSES[index % STATUSES.length],
      statusText: '',
      httpVersion: 'h2',
      headers: [
        { name: 'content-type', value: mimeType },
        { name: 'cache-control', value: 'no-store' },
      ],
      cookies: [],
      content: { size: 0, mimeType, text: '' },
      redirectURL: '',
      headersSize: -1,
      bodySize: 0,
    },
    cache: {},
    timings: { blocked: 1, dns: -1, connect: -1, ssl: -1, send: 1, wait: (index * 31) % 2000, receive: 2 },
  };
  const marker = index % NEEDLE_EVERY === 0 ? NEEDLE : 'plain';
  const lead = `${marker} body ${index} `;
  const room = entryBytes - JSON.stringify(entry).length - 1;
  entry.response.content.text = lead + 'x'.repeat(Math.max(0, room - lead.length));
  entry.response.content.size = entry.response.content.text.length;
  return JSON.stringify(entry);
}

function writeCapture(file, entries, entryBytes) {
  const partial = file + '.tmp';
  const output = fs.openSync(partial, 'w');
  try {
    let batch = '{"log":{"version":"1.2","creator":{"name":"capture-benchmark","version":"1"},"entries":[';
    for (let index = 0; index < entries; index += 1) {
      batch += (index ? ',' : '') + buildEntry(index, entryBytes);
      if (batch.length >= WRITE_BATCH_CHARS) {
        fs.writeSync(output, batch);
        batch = '';
      }
    }
    fs.writeSync(output, batch + ']}}');
  } finally {
    fs.closeSync(output);
  }
  fs.renameSync(partial, file);
}

/* global window, requestAnimationFrame */
// Runs in the page before panel.js. Waits are timed there, because a CDP
// round trip cannot return while the panel blocks the main thread.
function installProbe() {
  const bench = { longest: 0, blocked: 0 };
  new PerformanceObserver((list) => {
    for (const task of list.getEntries()) {
      bench.longest = Math.max(bench.longest, task.duration);
      bench.blocked += task.duration;
    }
  }).observe({ entryTypes: ['longtask'] });
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  bench.painted = async () => {
    await frame();
    await frame();
  };
  // Resize observers and deferred renders can start more work a frame or two
  // later. The panel has settled once ten frames in a row were on time; the
  // time returned is when that run began.
  bench.settled = async () => {
    let quietSince = performance.now();
    for (let quiet = 0; quiet < 10; quiet += 1) {
      const before = performance.now();
      await frame();
      if (performance.now() - before > 50) {
        quiet = -1;
        quietSince = performance.now();
      }
    }
    return quietSince;
  };
  bench.measure = async (action, done) => {
    await bench.settled();
    bench.longest = 0;
    bench.blocked = 0;
    const started = performance.now();
    bench.started = started;
    await action();
    while (!done()) await new Promise((resolve) => setTimeout(resolve, 5));
    const ms = (await bench.settled()) - started;
    return { ms, longestBlockMs: bench.longest, blockedMs: bench.blocked };
  };
  window.__bench = bench;
}

// Types a keyword and waits until its search is complete. The count of the
// keyword before stays on screen until the panel reacts, so a count is read
// only once it has changed; the timeout covers a capture that is searched too
// fast to see that.
const searchStep = (query) => `(async () => {
    const input = document.querySelector('.search-keyword-input');
    const count = () => document.getElementById('searchCount').textContent;
    const notice = () => document.getElementById('searchPanelNotice').textContent;
    const before = count();
    let reacted = !/[0-9]/.test(before);
    let firstMs = null;
    const result = await __bench.measure(() => {
      input.value = '${query}';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }, () => {
      const elapsed = performance.now() - __bench.started;
      reacted ||= count() !== before || elapsed > 600;
      // "…" and "No matches" can show before the search has started.
      if (!reacted || !/[0-9]/.test(count())) return false;
      if (firstMs === null) firstMs = elapsed;
      return !notice().includes('Searching');
    });
    return { ...result, firstMs, count: count(), notice: notice() };
  })()`;

const PAGE_STEPS = {
  import: `(async () => {
    const button = document.getElementById('importBtn');
    const result = await __bench.measure(() => {
      document.getElementById('importFile').dispatchEvent(new Event('change'));
    }, () => button.getAttribute('aria-busy') === 'false');
    return { ...result, status: document.getElementById('statusText').textContent };
  })()`,
  openSearch: `document.getElementById('searchToggleBtn').click()`,
  search: searchStep(NEEDLE),
  searchEdited: searchStep(NEEDLE + ' body'),
  searchRepeated: searchStep(NEEDLE),
  scroll: `(async () => {
    const wrap = document.getElementById('tableWrap');
    const frames = [];
    let blank = 0;
    await __bench.painted();
    for (let step = 1; step <= ${SCROLL_STEPS}; step += 1) {
      const started = performance.now();
      wrap.scrollTop = (wrap.scrollHeight - wrap.clientHeight) * step / ${SCROLL_STEPS};
      await __bench.painted();
      frames.push(performance.now() - started);
      const box = wrap.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + 60, box.top + box.height / 2);
      if (!hit || !hit.closest('tr[data-row-id]')) blank += 1;
    }
    frames.sort((a, b) => a - b);
    const last = [...document.querySelectorAll('#tbody tr[data-row-id]')].pop();
    return { medianMs: frames[frames.length >> 1], maxMs: frames[frames.length - 1], blank, lastRowId: last && last.dataset.rowId };
  })()`,
  sort: `(async () => __bench.measure(() => {
    document.querySelector('#grid th[data-col-id="status"]').click();
  }, () => true))()`,
  select: `(async () => __bench.measure(() => {
    document.querySelector('#tbody tr[data-row-id]').click();
  }, () => true))()`,
  dom: `({
    rows: document.querySelectorAll('#tbody tr[data-row-id]').length,
    elements: document.getElementsByTagName('*').length,
  })`,
};

// Time each function spent in its own code, summed over the places it was
// called from. Samples are attributed to the node they were taken in.
function summarizeProfile(profile, top = PROFILE_TOP) {
  const names = new Map();
  for (const node of profile.nodes) {
    const { functionName, url, lineNumber } = node.callFrame;
    const file = url ? url.slice(url.lastIndexOf('/') + 1) : '';
    names.set(
      node.id,
      file ? `${functionName || '(anonymous)'} ${file}:${lineNumber + 1}` : functionName || '(native)',
    );
  }
  const selfMs = new Map();
  let totalMs = 0;
  profile.samples.forEach((id, index) => {
    const name = names.get(id);
    const ms = Math.max(0, profile.timeDeltas[index] || 0) / 1000;
    if (name === '(idle)' || name === '(program)' || name === '(root)') return;
    selfMs.set(name, (selfMs.get(name) || 0) + ms);
    totalMs += ms;
  });
  const functions = [...selfMs]
    .map(([name, ms]) => ({ name, selfMs: ms }))
    .sort((a, b) => b.selfMs - a.selfMs || a.name.localeCompare(b.name))
    .slice(0, top);
  return { totalMs, functions };
}

async function runBenchmark(options) {
  const harness = require('../tests/helpers/browser-harness.js');
  const executable = harness.findBrowserExecutable();
  if (!executable) throw new Error('No browser was found. Set EDGE_BIN or CHROME_BIN.');
  fs.mkdirSync(options.work, { recursive: true });
  const file = path.join(options.work, `capture-${options.entries}x${options['entry-bytes']}.har`);
  if (!fs.existsSync(file)) writeCapture(file, options.entries, options['entry-bytes']);

  const result = {
    panel: path.relative(process.cwd(), options.panel) || '.',
    entries: options.entries,
    fileBytes: fs.statSync(file).size,
    steps: {},
  };
  const { browserProcess, profileDirectory, cdp } = await harness.startBrowserSession(executable);
  let crash;
  const crashed = new Promise((_resolve, reject) => {
    crash = () => reject(new Error('The page crashed.'));
  });
  crashed.catch(() => {});
  const deadline = Date.now() + options.timeout * 1000;
  const send = (method, params) =>
    Promise.race([cdp.send(method, params, Math.max(1, deadline - Date.now())), crashed]);
  const evaluate = async (expression) => {
    const reply = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description || 'Page error');
    return reply.result.value;
  };
  const measureHeap = async () => {
    await send('HeapProfiler.collectGarbage');
    return (await send('Runtime.getHeapUsage')).usedSize;
  };
  try {
    cdp.onEvent('Inspector.targetCrashed', () => crash());
    await send('Inspector.enable');
    await send('Page.enable');
    if (process.platform === 'darwin') await send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `(${installProbe})()` });
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url: pathToFileURL(path.join(options.panel, 'panel.html')).href });
    await harness.waitForPanelReady(cdp);
    const { root } = await send('DOM.getDocument');
    const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: '#importFile' });
    // Chromium fires change itself; the probe dispatches it instead, so that
    // the wait starts with the import.
    await evaluate(`document.getElementById('importFile').addEventListener('change', (event) => {
      if (event.isTrusted) event.stopImmediatePropagation();
    }, true)`);
    await send('DOM.setFileInputFiles', { nodeId, files: [file] });
    // No collection is forced here. One just before the import sometimes brings
    // the next one forward to its first 100 ms, which moves every later one, and
    // the imported rows are then slower to walk: at a million requests, all
    // searches of a launch took either 0.84 s or 0.98 s.
    result.heapBeforeBytes = (await send('Runtime.getHeapUsage')).usedSize;
    for (const step of ['import', 'dom', 'scroll', 'select', 'search', 'searchEdited', 'searchRepeated', 'sort']) {
      if (step === 'search') await evaluate(PAGE_STEPS.openSearch);
      const profiled = step === options.profile;
      if (profiled) {
        await send('Profiler.enable');
        await send('Profiler.start');
      }
      result.steps[step] = await evaluate(PAGE_STEPS[step]);
      if (profiled) {
        const { profile } = await send('Profiler.stop');
        const profileFile = file.replace(/\.har$/, `-${step}.cpuprofile`);
        fs.writeFileSync(profileFile, JSON.stringify(profile));
        result.profile = { step, file: path.relative(process.cwd(), profileFile), ...summarizeProfile(profile) };
      }
      if (step !== 'import') continue;
      if (!result.steps.import.status.startsWith('Imported')) {
        result.failed = 'import: ' + result.steps.import.status;
        break;
      }
      result.heapAfterImportBytes = await measureHeap();
    }
    if (!result.failed) result.heapAfterSearchBytes = await measureHeap();
  } catch (error) {
    result.failed = error.message;
  } finally {
    await cdp.close();
    await harness.stopBrowser(browserProcess);
    harness.removeProfileDirectory(profileDirectory);
  }
  return result;
}

function formatReport(result) {
  const mib = (bytes) => (bytes === undefined ? '-' : (bytes / 1048576).toFixed(0) + ' MiB');
  const ms = (value) => (value == null ? '-' : value.toFixed(0) + ' ms');
  const { import: imported, scroll, select, sort, dom } = result.steps;
  const lines = [
    `Capture benchmark  panel=${result.panel}  entries=${result.entries.toLocaleString('en-US')}  file=${mib(result.fileBytes)}`,
  ];
  if (imported) {
    lines.push(`Import:  ${ms(imported.ms)}  longest block ${ms(imported.longestBlockMs)}  (${imported.status})`);
  }
  if (dom) lines.push(`Grid:    ${dom.rows} rows in the DOM, ${dom.elements} elements`);
  if (scroll) lines.push(`Scroll:  median ${ms(scroll.medianMs)}  max ${ms(scroll.maxMs)}  blank ${scroll.blank}`);
  if (select) lines.push(`Select:  ${ms(select.ms)}  longest block ${ms(select.longestBlockMs)}`);
  for (const [label, step] of [
    ['Search: ', 'search'],
    ['Edited: ', 'searchEdited'],
    ['Repeated:', 'searchRepeated'],
  ]) {
    const search = result.steps[step];
    if (!search) continue;
    lines.push(
      `${label} first ${ms(search.firstMs)}  complete ${ms(search.ms)}  longest block ${ms(search.longestBlockMs)}  (${search.count}; ${search.notice || 'full coverage'})`,
    );
  }
  if (sort) lines.push(`Sort:    ${ms(sort.ms)}  longest block ${ms(sort.longestBlockMs)}`);
  lines.push(
    `Heap:    start ${mib(result.heapBeforeBytes)}  after import ${mib(result.heapAfterImportBytes)}  after search ${mib(result.heapAfterSearchBytes)}`,
  );
  if (result.profile) {
    lines.push(`Profile: ${result.profile.step}, ${ms(result.profile.totalMs)} of script (${result.profile.file})`);
    for (const { name, selfMs } of result.profile.functions) lines.push(`  ${ms(selfMs).padStart(8)}  ${name}`);
  }
  if (result.failed) lines.push('FAILED:  ' + result.failed);
  return lines.join('\n');
}

function parseArguments(argv) {
  const options = {
    ...DEFAULTS,
    panel: ROOT,
    work: path.join(ROOT, 'artifacts', 'capture-benchmark'),
    json: false,
    profile: '',
  };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === '--json') {
      options.json = true;
      continue;
    }
    const name = flag.slice(2);
    const value = argv[index + 1];
    if (!flag.startsWith('--') || value === undefined || !Object.hasOwn(options, name)) {
      throw new Error(
        'Usage: capture-benchmark.js [--entries <n>] [--entry-bytes <n>] [--panel <dir>] [--work <dir>] [--timeout <seconds>] [--json] [--profile <step>]',
      );
    }
    index += 1;
    if (name === 'panel' || name === 'work') options[name] = path.resolve(value);
    else if (name === 'profile') {
      if (!PROFILE_STEPS.includes(value)) throw new Error('--profile needs one of: ' + PROFILE_STEPS.join(', ') + '.');
      options.profile = value;
    } else {
      const number = Number(value);
      if (!Number.isInteger(number) || number <= 0) throw new Error(flag + ' needs a positive integer.');
      options[name] = number;
    }
  }
  return options;
}

if (require.main === module) {
  (async () => {
    const options = parseArguments(process.argv.slice(2));
    const result = await runBenchmark(options);
    console.log(options.json ? JSON.stringify(result, null, 2) : formatReport(result));
    if (result.failed) process.exitCode = 1;
  })().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
} else {
  module.exports = { buildEntry, formatReport, parseArguments, summarizeProfile, NEEDLE, NEEDLE_EVERY };
}
