'use strict';
// test.concurrent (tests/node-test-setup.mjs) lets the browser suites run
// several cases at once. These cases pin what keeps that safe: the pool is
// bounded, a plain test() never overlaps a concurrent case, and a case that
// fails still fails under its own name.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const POOL = Number(process.env.NETWORK_PLUS_TEST_POOL) || 1;
const FIRST_RUN = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth'];

let inFlight = 0;
let peak = 0;
const started = [];

function pooledBody(name) {
  return async () => {
    started.push(name);
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 20));
    inFlight -= 1;
  };
}

for (const name of FIRST_RUN) test.concurrent(`${name} concurrent case`, pooledBody(name));

test('a plain case waits for the run before it and holds back the run after it', () => {
  expect(inFlight).toBe(0);
  expect(started).toEqual(FIRST_RUN);
  expect(peak).toBe(Math.min(POOL, FIRST_RUN.length));
});

test.concurrent('a concurrent case after a plain case starts a new run', pooledBody('after'));

test('the later run started only after the plain case', () => {
  expect(started).toEqual([...FIRST_RUN, 'after']);
  expect(inFlight).toBe(0);
});

test('a done callback is refused, because a pooled case cannot be told when it ends', () => {
  expect(() => test.concurrent('takes done', (done) => done())).toThrow(/async callback/);
});

// A runner started from inside a test must not inherit the marker that makes
// Node treat it as this process's child and report in its internal format.
function runnerEnvironment(pool) {
  const environment = { ...process.env, NETWORK_PLUS_TEST_POOL: String(pool) };
  delete environment.NODE_TEST_CONTEXT;
  delete environment.NETWORK_PLUS_BROWSER_QUEUE;
  return environment;
}

function runFixture(source, pool) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'network-plus-concurrent-'));
  try {
    const fixture = path.join(directory, 'fixture.test.js');
    fs.writeFileSync(fixture, source);
    return spawnSync(
      process.execPath,
      ['--import', path.join(__dirname, 'node-test-setup.mjs'), '--test', '--test-reporter=tap', fixture],
      { cwd: ROOT, encoding: 'utf8', env: runnerEnvironment(pool) },
    );
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

// A case that failed beside others gets one more run alone, so a broken case
// is attempted twice in a pool and once without one. It fails either way.
test.each([
  [1, 1],
  [3, 2],
])('with a pool of %i a broken case fails under its own name after %i attempt(s)', (pool, attempts) => {
  const result = runFixture(
    [
      'let attempts = 0;',
      "test.concurrent('passes before', async () => {});",
      "test.concurrent('rejects', async () => { throw new Error('broken on attempt ' + ++attempts); });",
      "test.concurrent('passes after', async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });",
      '',
    ].join('\n'),
    pool,
  );
  expect(result.status).toBe(1);
  expect(result.stdout).toMatch(/^\s*ok 1 - passes before$/m);
  expect(result.stdout).toMatch(/^\s*not ok 2 - rejects$/m);
  expect(result.stdout).toMatch(/^\s*ok 3 - passes after$/m);
  expect(result.stdout).toContain(`broken on attempt ${attempts}`);
  expect(result.stdout).not.toContain(`broken on attempt ${attempts + 1}`);
  expect(result.stdout).not.toContain('Passed alone');
  expect(result.stdout).toMatch(/^# pass 2$/m);
  expect(result.stdout).toMatch(/^# fail 1$/m);
  expect(result.stderr).not.toMatch(/unhandled/i);
});

// Each case fails if another case is in flight when it finishes, the way a
// browser journey misses a deadline on a busy machine.
const CROWDED_FIXTURE = [
  'let inFlight = 0;',
  'const alone = [];',
  'const crowdedCase = (name) => async () => {',
  '  inFlight += 1;',
  '  await new Promise((resolve) => setTimeout(resolve, 30));',
  '  const crowded = inFlight > 1;',
  '  inFlight -= 1;',
  "  if (crowded) throw new Error(name + ' was crowded');",
  '  alone.push(name);',
  '};',
  "for (const name of ['one', 'two', 'three', 'four']) test.concurrent(name, crowdedCase(name));",
  "test('every case ended up passing with the machine to itself', () => {",
  "  expect(alone.sort()).toEqual(['four', 'one', 'three', 'two']);",
  '  expect(inFlight).toBe(0);',
  '});',
  '',
].join('\n');

test('a case that fails beside other cases passes on a second run alone, and says so', () => {
  const result = runFixture(CROWDED_FIXTURE, 3);
  expect(result.stdout).toMatch(/^# pass 5$/m);
  expect(result.stdout).toMatch(/^# fail 0$/m);
  expect(result.status).toBe(0);
  expect(result.stdout).toMatch(/^# Passed alone after failing beside other cases: one \(one was crowded\)$/m);
  expect(result.stdout.match(/^# Passed alone after failing beside other cases: /gm).length).toBeGreaterThanOrEqual(2);
});

test('without a pool nothing is run twice', () => {
  const result = runFixture(CROWDED_FIXTURE, 1);
  expect(result.status).toBe(0);
  expect(result.stdout).toMatch(/^# pass 5$/m);
  expect(result.stdout).not.toContain('Passed alone');
});

test('the runner lists the second runs under its summary', async () => {
  const reportTests = require('../scripts/run-tests.js');
  const notice = 'Passed alone after failing beside other cases: one (one was crowded)';
  async function* events() {
    const file = path.join(ROOT, 'tests', 'fixture.test.js');
    yield { type: 'test:diagnostic', data: { file, message: notice, nesting: 0 } };
    yield { type: 'test:diagnostic', data: { message: 'tests 5', nesting: 0 } };
    yield {
      type: 'test:summary',
      data: { file, success: true, duration_ms: 1234, counts: {} },
    };
  }
  const requestedLimit = process.env.NETWORK_PLUS_SECOND_RUN_LIMIT;
  process.env.NETWORK_PLUS_SECOND_RUN_LIMIT = '3';
  let report = '';
  try {
    for await (const chunk of reportTests(events())) report += chunk;
  } finally {
    if (requestedLimit === undefined) delete process.env.NETWORK_PLUS_SECOND_RUN_LIMIT;
    else process.env.NETWORK_PLUS_SECOND_RUN_LIMIT = requestedLimit;
  }
  expect(report).toContain('PASS tests/fixture.test.js (1.2s)\n');
  expect(report).toContain('Second runs: 1 (more than 3 fail the run)\nWARNING: 1 case(s) failed beside other cases');
  expect(report).toContain(`\n  tests/fixture.test.js: ${notice}\n`);
  // Last, so that neither the file list nor the coverage table hides it.
  expect(report.indexOf('Second runs:')).toBeGreaterThan(report.indexOf('PASS tests/fixture.test.js'));
});

function runWithRunnerReport(limit, environment = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'network-plus-second-runs-'));
  try {
    const fixture = path.join(directory, 'fixture.test.js');
    fs.writeFileSync(fixture, CROWDED_FIXTURE);
    const reporter = path.join(ROOT, 'scripts', 'run-tests.js');
    return spawnSync(
      process.execPath,
      ['--import', path.join(__dirname, 'node-test-setup.mjs'), '--test', '--test-reporter', reporter, fixture],
      {
        cwd: ROOT,
        encoding: 'utf8',
        env: { ...runnerEnvironment(3), GITHUB_ACTIONS: '', NETWORK_PLUS_SECOND_RUN_LIMIT: limit, ...environment },
      },
    );
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

// Every case of the fixture passes in the end, so only the limit can fail it.
test('more second runs than the limit fail a run in which every case passed', () => {
  const strict = runWithRunnerReport('0');
  expect(strict.stdout).toMatch(/^ℹ fail 0$/m);
  expect(strict.stdout).toMatch(/^FAIL: \d case\(s\) failed beside other cases and passed only alone\.$/m);
  expect(strict.stdout).not.toContain('::error');
  expect(strict.status).toBe(1);

  const tolerant = runWithRunnerReport('4');
  expect(tolerant.stdout).toMatch(/^WARNING: \d case\(s\) failed beside other cases and passed only alone\.$/m);
  expect(tolerant.status).toBe(0);
});

test('second runs become annotations on GitHub Actions', () => {
  const tolerant = runWithRunnerReport('4', { GITHUB_ACTIONS: 'true' });
  expect(tolerant.stdout).toMatch(/^::warning title=Test passed only on a second run::.*: one \(one was crowded\)$/m);
  const strict = runWithRunnerReport('0', { GITHUB_ACTIONS: 'true' });
  expect(strict.stdout).toMatch(/^::error title=Test passed only on a second run::.*: one \(one was crowded\)$/m);
});

test.each(['-1', '1.5', 'none', ''])('the runner refuses a second run limit of %p', (value) => {
  const result = spawnSync(process.execPath, ['scripts/run-tests.js', '--no-coverage', 'tests/csv-safety.test.js'], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...runnerEnvironment(1), NETWORK_PLUS_SECOND_RUN_LIMIT: value },
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('NETWORK_PLUS_SECOND_RUN_LIMIT must be 0 or a positive integer');
});

test('suites without a browser run beside the browser suites only with cores to spare', () => {
  const { planLanes } = require('../scripts/run-tests.js');
  const files = [
    'tests/csv-safety.test.js',
    'tests/mirror-browser.test.js',
    'tests/panel.test.js',
    'tests/status-summary-browser.test.js',
  ];
  const queue = ['tests/status-summary-browser.test.js', 'tests/mirror-browser.test.js'];
  expect(planLanes(files, 6, 12)).toEqual({
    files: [...queue, 'tests/csv-safety.test.js', 'tests/panel.test.js'],
    concurrency: 3,
    browserQueue: queue,
  });
  const oneAtATime = (list) => ({ files: list, concurrency: 1, browserQueue: [] });
  expect(planLanes(files, 2, 4)).toEqual(oneAtATime(files));
  expect(planLanes(files, 1, 12)).toEqual(oneAtATime(files));
  expect(planLanes(queue, 6, 12)).toEqual(oneAtATime(queue));
});

test('every suite that can start a browser has a name that puts it in the browser queue', () => {
  const starters = fs
    .readdirSync(__dirname)
    .filter((file) => file.endsWith('.test.js') && file !== path.basename(__filename))
    .filter((file) => /helpers\/browser-harness|--headless/.test(fs.readFileSync(path.join(__dirname, file), 'utf8')));
  expect(starters.length).toBeGreaterThan(5);
  expect(starters.filter((file) => !file.endsWith('-browser.test.js'))).toEqual([]);
});

// The first suite is killed rather than ended: the queue must still move on.
test('queued suites run one at a time in order, also after one of them dies', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'network-plus-queue-test-'));
  try {
    const log = path.join(directory, 'log.txt');
    const files = ['first', 'second', 'third'].map((name) => {
      const file = path.join(directory, `${name}.test.js`);
      const end = name === 'first' ? "process.kill(process.pid, 'SIGKILL')" : `note('${name} ends')`;
      fs.writeFileSync(
        file,
        [
          `const note = (text) => require('node:fs').appendFileSync(${JSON.stringify(log)}, text + '\\n');`,
          `test('${name}', async () => {`,
          `  note('${name} starts');`,
          '  await new Promise((resolve) => setTimeout(resolve, 150));',
          `  ${end};`,
          '});',
          '',
        ].join('\n'),
      );
      return file;
    });
    const result = spawnSync(
      process.execPath,
      ['--import', path.join(__dirname, 'node-test-setup.mjs'), '--test', '--test-concurrency=3', ...files],
      {
        cwd: ROOT,
        encoding: 'utf8',
        env: { ...runnerEnvironment(1), NETWORK_PLUS_BROWSER_QUEUE: JSON.stringify({ directory, files }) },
      },
    );
    expect(result.status).toBe(1);
    expect(fs.readFileSync(log, 'utf8').trim().split('\n')).toEqual([
      'first starts',
      'second starts',
      'second ends',
      'third starts',
      'third ends',
    ]);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

// With a pool of 1 the case that outlives its limit holds the only slot, and
// the next case must start anyway, as it would after a plain test().
test.each([1, 2])('with a pool of %i a case that outlives its limit fails alone and the next still runs', (pool) => {
  const result = runFixture(
    [
      // Node's own timeout timer does not keep the process alive, so the case
      // holds a timer that outlives its 100ms limit.
      "test.concurrent('hangs', () => new Promise((resolve) => setTimeout(resolve, 1000)), 100);",
      "test.concurrent('passes next', async () => {});",
      "test.concurrent('passes last', async () => {});",
      '',
    ].join('\n'),
    pool,
  );
  expect(result.status).toBe(1);
  expect(result.stdout).toMatch(/^\s*not ok 1 - hangs$/m);
  expect(result.stdout).toMatch(/^\s*ok 2 - passes next$/m);
  expect(result.stdout).toMatch(/^\s*ok 3 - passes last$/m);
  // Node counts a case that ran out of time as cancelled.
  expect(result.stdout).toMatch(/^# pass 2$/m);
  expect(result.stdout).toMatch(/^# cancelled 1$/m);
});

// The second run waits for the pool to drain. If what it waits for outlives
// the failing case's own limit, later cases must not inherit the wait.
test('a second run that cannot begin fails its own case and releases the cases after it', () => {
  const result = runFixture(
    [
      "test.concurrent('fails beside a slow case', async () => { throw new Error('crowded'); }, 100);",
      "test.concurrent('slow', () => new Promise((resolve) => setTimeout(resolve, 600)), 2000);",
      "test.concurrent('passes after both', async () => {});",
      '',
    ].join('\n'),
    2,
  );
  expect(result.status).toBe(1);
  expect(result.stdout).toMatch(/^\s*not ok 1 - fails beside a slow case$/m);
  expect(result.stdout).toMatch(/^\s*ok 2 - slow$/m);
  expect(result.stdout).toMatch(/^\s*ok 3 - passes after both$/m);
  expect(result.stdout).toMatch(/^# pass 2$/m);
  expect(result.stdout).toMatch(/^# cancelled 1$/m);
});

test.each(['0', '-1', '2.5', 'many', ''])('the runner refuses a pool size of %p', (value) => {
  const result = spawnSync(process.execPath, ['scripts/run-tests.js', '--no-coverage', 'tests/csv-safety.test.js'], {
    cwd: ROOT,
    encoding: 'utf8',
    env: runnerEnvironment(value),
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('NETWORK_PLUS_TEST_POOL must be a positive integer');
});
