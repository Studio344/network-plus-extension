import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';
import { after, afterEach, before, beforeEach, describe, test as nodeTest } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { format, inspect } from 'node:util';
import FakeTimers from '@sinonjs/fake-timers';
import { chai, GLOBAL_EXPECT, JestAsymmetricMatchers, JestChaiExpect, setState } from '@vitest/expect';
import { clearAllMocks, fn, resetAllMocks, restoreAllMocks, spyOn } from '@vitest/spy';

// scripts/run-tests.js may start the browser suites together. Each leaves its
// process ID here and waits until the suite before it has exited, however it
// ended, so no lock is left behind by a crash. The wait comes before the first
// test, so no case's time limit and no suite's reported time includes it.
async function waitForBrowserTurn({ directory, files }) {
  const turn = files.indexOf(path.resolve(process.argv[1] ?? ''));
  if (turn < 0) return;
  const processFile = (index) => path.join(directory, String(index));
  writeFileSync(`${processFile(turn)}.new`, String(process.pid));
  renameSync(`${processFile(turn)}.new`, processFile(turn));
  if (turn === 0) return;
  const isRunning = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return error.code !== 'ESRCH';
    }
  };
  const before = processFile(turn - 1);
  while (!existsSync(before) || isRunning(Number(readFileSync(before, 'utf8')))) await delay(50);
}
if (process.env.NETWORK_PLUS_BROWSER_QUEUE) {
  await waitForBrowserTurn(JSON.parse(process.env.NETWORK_PLUS_BROWSER_QUEUE));
}

// Bridge the Jest APIs used by the existing suites. Node runs this preload in
// each test file's process, so its mocks and browser globals are isolated.
const require = createRequire(import.meta.url);
const clockApis = ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'];

chai.use(JestChaiExpect);
chai.use(JestAsymmetricMatchers);
globalThis.expect = chai.expect;
globalThis[GLOBAL_EXPECT] = chai.expect;
setState({ assertionCalls: 0 }, chai.expect);

function formatCaseName(name, row, args, index) {
  let argIndex = 0;
  return name.replace(/%%|%[#$psdifojO]|\$[A-Za-z_][\w.]*/g, (token) => {
    if (token === '%%') return '%';
    if (token === '%#') return String(index);
    if (token === '%$') return String(index + 1);
    if (token.startsWith('$')) {
      const value = token
        .slice(1)
        .split('.')
        .reduce((object, key) => object?.[key], row);
      return typeof value === 'string' ? value : inspect(value);
    }
    const value = args[argIndex++];
    return token === '%p' ? inspect(value) : format(token, value);
  });
}

// test.concurrent, as in Jest, for cases that share nothing with their
// neighbours: each real-browser case launches its own browser on its own
// profile. Node still starts and reports the cases one at a time in file
// order. When it reaches the first case of an unbroken run of concurrent
// cases, the run's bodies start in order, poolSize at a time, and each case
// resolves with its own body's outcome when Node gets to it. A case registered
// with plain test() ends the run, so cases that spy on shared modules or fake
// the clock still run alone. scripts/run-tests.js sets the pool size; without
// it the pool is 1 and a concurrent case runs exactly as test() runs it.
//
// Browsers that compete for the machine miss the journeys' deadlines of a few
// seconds now and then. So a case that fails while another case was in flight
// proves nothing yet: the pool drains, the case runs once more with the
// machine to itself, as every case ran before there was a pool, and only that
// outcome counts. A broken journey fails there too. Each such second run is
// announced with POOL_RETRY_NOTICE, which the runner reports last, and too
// many of them fail the run.
//
// The runner passes no name filter. Under one, a filtered-out case of a run
// would still launch, so do not combine the two by hand.
const poolSize = Math.max(1, Number.parseInt(process.env.NETWORK_PLUS_TEST_POOL, 10) || 1);
const POOL_RETRY_NOTICE = 'Passed alone after failing beside other cases';
let concurrentRun = null;

function pumpConcurrentRun(run) {
  while (!run.pausedBy && run.inFlight.size < poolSize && run.next < run.cases.length) {
    const pooledCase = run.cases[run.next++];
    run.inFlight.add(pooledCase);
    if (run.inFlight.size > 1) for (const crowded of run.inFlight) crowded.sharedTheMachine = true;
    // Settling to a value keeps a failure from counting as unhandled before
    // Node reaches the case that reports it.
    pooledCase.outcome = Promise.resolve()
      .then(pooledCase.callback)
      .then(
        () => ({ passed: true }),
        (error) => ({ passed: false, error }),
      )
      .finally(() => {
        run.inFlight.delete(pooledCase);
        pumpConcurrentRun(run);
      });
  }
}

async function runPooledCase(run, pooledCase, context) {
  // Node reaches a case only after it has reported every earlier one. What an
  // earlier case still has in flight has outlived its time limit: as after a
  // plain test() that timed out, it holds back nothing. It gives up its slot,
  // and a second run that was waiting or running gives up the machine.
  for (const other of run.inFlight) if (other.index < pooledCase.index) run.inFlight.delete(other);
  run.pausedBy = null;
  // So if this case has not started yet, there is room and it starts first.
  pumpConcurrentRun(run);
  const outcome = await pooledCase.outcome;
  if (outcome.passed) return;
  if (!pooledCase.sharedTheMachine) throw outcome.error;
  run.pausedBy = pooledCase;
  try {
    await Promise.all([...run.inFlight].map((other) => other.outcome));
    await pooledCase.callback();
  } finally {
    if (run.pausedBy === pooledCase) run.pausedBy = null;
  }
  context.diagnostic(`${POOL_RETRY_NOTICE}: ${context.name} (${String(outcome.error?.message).split('\n')[0]})`);
}

function registerConcurrent(name, callback, timeout = 5000) {
  if (callback.length > 0) throw new TypeError('test.concurrent takes an async callback, not a done callback.');
  concurrentRun ??= { cases: [], inFlight: new Set(), next: 0, pausedBy: null };
  const run = concurrentRun;
  const pooledCase = { callback, index: run.cases.length, outcome: undefined, sharedTheMachine: false };
  run.cases.push(pooledCase);
  return nodeTest(name, { timeout }, (context) => runPooledCase(run, pooledCase, context));
}

function createTestRegistration(skip = false) {
  function register(name, callback, timeout = 5000, args = []) {
    concurrentRun = null;
    const options = { skip, timeout };
    if (callback.length > args.length) {
      return nodeTest(name, options, (_context, done) => callback(...args, done));
    }
    return nodeTest(name, options, () => callback(...args));
  }

  register.each = (rows) => (name, callback, timeout) => {
    // An array is a positional row only when the whole input is a table.
    const isTable = rows.every(Array.isArray);
    rows.forEach((row, index) => {
      const args = isTable ? row : [row];
      register(formatCaseName(name, row, args, index), callback, timeout, args);
    });
  };
  return register;
}

const test = createTestRegistration();
test.skip = createTestRegistration(true);
test.concurrent = registerConcurrent;

let clock;
globalThis.jest = {
  fn,
  spyOn,
  clearAllMocks,
  resetAllMocks,
  restoreAllMocks,
  useFakeTimers({ doNotFake = [] } = {}) {
    clock?.uninstall();
    // The runner and stream fixtures use real microtasks and immediates.
    clock = FakeTimers.install({ now: Date.now(), toFake: clockApis.filter((api) => !doNotFake.includes(api)) });
  },
  useRealTimers() {
    clock?.uninstall();
    clock = undefined;
  },
  advanceTimersByTime(ms) {
    return clock.tick(ms);
  },
  advanceTimersByTimeAsync(ms) {
    return clock.tickAsync(ms);
  },
  runOnlyPendingTimers() {
    return clock.runToLast();
  },
  getTimerCount() {
    return clock.countTimers();
  },
};

Object.assign(globalThis, { test, describe, beforeAll: before, afterAll: after, beforeEach, afterEach });
Object.defineProperty(globalThis, 'navigator', { configurable: true, writable: true, value: undefined });
require('./setup.js');
