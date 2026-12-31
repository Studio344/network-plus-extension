'use strict';

const { execFileSync, spawnSync } = require('node:child_process');
const { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } = require('node:fs');
const { availableParallelism, tmpdir } = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { spec } = require('node:test/reporters');

const root = path.join(__dirname, '..');
// The words tests/node-test-setup.mjs announces a second run with.
const POOL_RETRY_NOTICE = 'Passed alone after failing beside other cases';
// One or two second runs are what a busy machine explains. More than this in
// one run fails it: either the machine was overloaded and the run proves
// little, or something breaks only under load. NETWORK_PLUS_SECOND_RUN_LIMIT
// changes the limit; 0 lets no second run pass.
const DEFAULT_SECOND_RUN_LIMIT = 3;

function findFiles(directory, suffix) {
  const files = [];
  for (const entry of readdirSync(path.join(root, directory), { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const relative = path.posix.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...findFiles(relative, suffix));
    else if (entry.isFile() && relative.endsWith(suffix)) files.push(relative);
  }
  return files.sort();
}

function findSuites() {
  const suites = findFiles('tests', '.test.js');
  const tracked = execFileSync('git', ['ls-files', '-z', '--', ':(glob)tests/**/*.test.js'], {
    cwd: root,
    encoding: 'utf8',
  })
    .split('\0')
    .filter(Boolean)
    .sort();

  if (suites.length === 0 || suites.join('\0') !== tracked.join('\0')) {
    const missing = tracked.filter((file) => !suites.includes(file));
    const untracked = suites.filter((file) => !tracked.includes(file));
    const details = [
      missing.length && `Missing: ${missing.join(', ')}`,
      untracked.length && `Untracked: ${untracked.join(', ')}`,
    ]
      .filter(Boolean)
      .join('\n');
    throw new Error(
      `Test discovery must match the nonempty Git inventory under tests/.${details ? `\n${details}` : ''}`,
    );
  }
  return suites;
}

function coverageFiles() {
  return ['background.js', 'devtools.js', 'diagnostics.js', 'panel.js', ...findFiles('scripts', '.js')];
}

function lineCoverage(file) {
  const source = readFileSync(path.join(root, file), 'utf8');
  return source.split(/\r\n|[\r\n\u2028\u2029]/).length;
}

function percent(hit, total) {
  return total === 0 ? '—' : ((hit / total) * 100).toFixed(2);
}

function* formatCoverage(summary) {
  const files = coverageFiles();
  const measured = new Map(summary.files.map((row) => [path.relative(root, row.path).split(path.sep).join('/'), row]));
  const width = Math.max('all files'.length, ...files.map((file) => file.length));
  function row(file, lines, branches, functions, detail = '') {
    return `${file.padEnd(width)} | ${lines.padStart(7)} | ${branches.padStart(8)} | ${functions.padStart(9)}${detail ? ` | ${detail}` : ''}\n`;
  }
  yield '\nNode.js coverage\n';
  yield row('File', '% Lines', '% Branch', '% Funcs', 'Uncovered lines');
  let totalLines = 0;
  for (const file of files) {
    const report = measured.get(file);
    if (!report) {
      const lines = lineCoverage(file);
      totalLines += lines;
      yield row(file, '0.00', '—', '—', 'File not loaded by Node.js');
      continue;
    }
    totalLines += report.totalLineCount;
    const ranges = [];
    for (const line of report.lines) {
      if (line.count !== 0) continue;
      const previous = ranges[ranges.length - 1];
      if (previous && previous[1] + 1 === line.line) previous[1] = line.line;
      else ranges.push([line.line, line.line]);
    }
    yield row(
      file,
      report.coveredLinePercent.toFixed(2),
      report.coveredBranchPercent.toFixed(2),
      report.coveredFunctionPercent.toFixed(2),
      ranges.map(([first, last]) => (first === last ? first : `${first}-${last}`)).join(', '),
    );
  }
  const totals = summary.totals;
  yield row(
    'all files',
    percent(totals.coveredLineCount, totalLines),
    percent(totals.coveredBranchCount, totals.totalBranchCount),
    percent(totals.coveredFunctionCount, totals.totalFunctionCount),
  );
  yield 'Line totals include unloaded files. V8 counts branches and functions only in files it loads.\n';
}

// A second run that passed hides a failure, so it is reported last, where a
// reader looks first, and as an annotation on a GitHub Actions run.
function* formatSecondRuns(secondRuns, limit) {
  yield `\nSecond runs: ${secondRuns.length} (more than ${limit} fail the run)\n`;
  if (secondRuns.length === 0) return;
  const failed = secondRuns.length > limit;
  yield `${failed ? 'FAIL' : 'WARNING'}: ${secondRuns.length} case(s) failed beside other cases and passed only alone.\n`;
  yield 'A case listed here run after run breaks under load: treat it as a bug, not as noise.\n';
  for (const notice of secondRuns) yield `  ${notice}\n`;
  if (process.env.GITHUB_ACTIONS !== 'true') return;
  for (const notice of secondRuns) {
    const message = notice.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
    yield `::${failed ? 'error' : 'warning'} title=Test passed only on a second run::${message}\n`;
  }
}

async function* reportTests(source) {
  const limit = secondRunLimit();
  const files = new Map();
  const secondRuns = [];
  let coverage;
  async function* testEvents() {
    for await (const event of source) {
      if (event.type === 'test:summary' && event.data.file) files.set(event.data.file, event.data);
      if (event.type === 'test:diagnostic' && String(event.data.message).startsWith(POOL_RETRY_NOTICE)) {
        const file = event.data.file ? `${path.relative(root, event.data.file).split(path.sep).join('/')}: ` : '';
        secondRuns.push(file + event.data.message);
      }
      if (event.type === 'test:coverage') coverage = event.data.summary;
      else yield event;
    }
  }
  yield* Readable.from(testEvents()).pipe(spec());
  const passed = [...files.values()].filter(({ success }) => success).length;
  yield `\nTest files: ${passed} passed, ${files.size - passed} failed, ${files.size} total\n`;
  // Suites start in the order of their lanes, which says nothing to a reader.
  for (const [file, { success, duration_ms: duration }] of [...files].sort(([a], [b]) => (a < b ? -1 : 1))) {
    // The time shows where a slow run went; the suites that own a browser dominate it.
    const seconds = Number.isFinite(duration) ? ` (${(duration / 1000).toFixed(1)}s)` : '';
    yield `${success ? 'PASS' : 'FAIL'} ${path.relative(root, file).split(path.sep).join('/')}${seconds}\n`;
  }
  if (coverage) yield* formatCoverage(coverage);
  yield* formatSecondRuns(secondRuns, limit);
  // The reporter runs in the process whose exit code the runner passes on.
  if (secondRuns.length > limit) process.exitCode = 1;
}

// How many test.concurrent cases a suite runs at once (tests/node-test-setup.mjs).
// Each of those cases owns a headless browser, which is several busy processes,
// and the browser journeys carry deadlines of a few seconds that a starved
// machine misses. So: half the cores, at most 6. Browser suites themselves
// still run one at a time: a trial that ran two side by side timed out a
// browser journey in one suite while another suite's browser was busy.
// NETWORK_PLUS_TEST_POOL=1 restores the fully serial run.
function concurrentCasePool() {
  const requested = process.env.NETWORK_PLUS_TEST_POOL;
  if (requested === undefined) return Math.max(1, Math.min(6, Math.floor(availableParallelism() / 2)));
  if (!/^[1-9]\d*$/.test(requested)) {
    throw new Error(`NETWORK_PLUS_TEST_POOL must be a positive integer, not ${JSON.stringify(requested)}`);
  }
  return Number(requested);
}

function secondRunLimit() {
  const requested = process.env.NETWORK_PLUS_SECOND_RUN_LIMIT;
  if (requested === undefined) return DEFAULT_SECOND_RUN_LIMIT;
  if (!/^\d+$/.test(requested)) {
    throw new Error(`NETWORK_PLUS_SECOND_RUN_LIMIT must be 0 or a positive integer, not ${JSON.stringify(requested)}`);
  }
  return Number(requested);
}

// A suite that starts a browser is named *-browser.test.js.
const ownsBrowser = (file) => file.endsWith('-browser.test.js');

// The suites without a browser are single processes that mostly keep one core
// busy, so on a machine with cores to spare they run beside the browser
// suites. Node starts files in the order given, up to a fixed number at once.
// So every browser suite starts right away and waits for the one before it
// (tests/node-test-setup.mjs), and one more place is left for the others. The
// largest browser suite goes first: when a short one ends, its place goes to
// another suite, and by then few are left. With fewer than 8 cores, as in CI,
// or a pool of 1, everything runs one at a time.
function planLanes(files, pool, cores = availableParallelism()) {
  const browser = files.filter(ownsBrowser);
  const others = files.filter((file) => !ownsBrowser(file));
  if (cores < 8 || pool === 1 || browser.length === 0 || others.length === 0) {
    return { files, concurrency: 1, browserQueue: [] };
  }
  const size = (file) => statSync(path.join(root, file)).size;
  browser.sort((a, b) => size(b) - size(a));
  return { files: [...browser, ...others], concurrency: browser.length + 1, browserQueue: browser };
}

function main() {
  const args = process.argv.slice(2);
  const suites = findSuites();
  if (args.length === 1 && args[0] === '--list') {
    console.log(suites.join('\n'));
    return;
  }
  const useCoverage = !args.includes('--no-coverage');
  const selected = args.filter((arg) => arg !== '--no-coverage');
  const invalid = selected.find((file) => !suites.includes(file));
  if (invalid) throw new Error(`Unknown test suite or option: ${invalid}`);
  const pool = concurrentCasePool();
  secondRunLimit();
  const lanes = planLanes(selected.length ? [...new Set(selected)] : suites, pool);
  const environment = { ...process.env, NETWORK_PLUS_TEST_POOL: String(pool) };
  delete environment.NETWORK_PLUS_BROWSER_QUEUE;
  const queueDirectory = lanes.browserQueue.length ? mkdtempSync(path.join(tmpdir(), 'network-plus-queue-')) : null;
  if (queueDirectory) {
    environment.NETWORK_PLUS_BROWSER_QUEUE = JSON.stringify({
      directory: queueDirectory,
      files: lanes.browserQueue.map((file) => path.join(root, file)),
    });
  }
  const coverage = useCoverage
    ? ['--experimental-test-coverage', ...coverageFiles().map((file) => `--test-coverage-include=${file}`)]
    : [];
  let result;
  try {
    result = spawnSync(
      process.execPath,
      [
        '--import',
        path.join(root, 'tests', 'node-test-setup.mjs'),
        '--test',
        `--test-concurrency=${lanes.concurrency}`,
        '--test-reporter',
        __filename,
        ...coverage,
        '--',
        ...lanes.files,
      ],
      { cwd: root, env: environment, stdio: 'inherit' },
    );
  } finally {
    if (queueDirectory) rmSync(queueDirectory, { recursive: true, force: true });
  }
  if (result.error) throw result.error;
  if (result.signal) throw new Error(`Test runner terminated by ${result.signal}`);
  process.exitCode = result.status;
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
} else {
  // Node takes the export itself as the reporter.
  module.exports = Object.assign(reportTests, { planLanes });
}
