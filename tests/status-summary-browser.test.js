const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');
const { QUIET_BROWSER_FLAGS, launchPanelPage } = require('./helpers/browser-harness');

const repositoryRoot = path.resolve(__dirname, '..');
const BROWSER_START_TIMEOUT_MS = 45000;
const PANEL_TARGET_TIMEOUT_MS = 15000;
// A fixed step: a doubling one noticed a browser that was up only after up to twice its start time.
const STARTUP_POLL_DELAY_MS = 50;
const CDP_COMMAND_TIMEOUT_MS = 10000;
const TEST_TIMEOUT_MS = 90000;
const BROWSER_REQUIRED_IN_CI_MESSAGE =
  'Real-browser regression tests require an executable Chrome or Edge in CI. ' +
  'Set EDGE_BIN or CHROME_BIN to an executable browser path.';
const TRANSIENT_PROFILE_CLEANUP_ERRORS = new Set(['ENOTEMPTY', 'EBUSY']);
const TOOLBAR_VIEWPORT_WIDTHS = [375, 500, 800, 801, 1254, 1255, 1280, 1500];
const TOOLBAR_FOCUS_VIEWPORT_WIDTHS = [375, 500, 800, 801, 1280];
const GRID_FOCUS_VIEWPORT_WIDTHS = [300, 375, 500, 800, 1280];
const STATUS_WORKSPACE_VIEWPORT_WIDTHS = [320, 375, 414, 768, 1280];
const SEPARATOR_FOCUS_VIEWPORT_WIDTHS = [320, 375, 414, 768, 800, 801, 1280];
const SEPARATOR_FOCUS_THEMES = [
  { name: 'system', dataTheme: null, mediaColorScheme: 'dark' },
  { name: 'dark', dataTheme: 'dark', mediaColorScheme: 'light' },
  { name: 'light', dataTheme: 'light', mediaColorScheme: 'dark' },
];
const SAFETY_STATUS_MESSAGE = 'Clipboard copy failed during sanitization. No data was copied.';
const REVERSE_TOOLBAR_FOCUS_CONTRACT = 'reverse-direction toolbar focus containment';
const SYNCHRONOUS_TOOLBAR_FOCUS_SCROLL_CONTRACT =
  'synchronous toolbar keyboard focus-scroll timing';
const GRID_FOCUS_ALLOWANCE_CONTRACT = 'painted request-grid focus allowance';
const CSS_PIXEL_TOLERANCE = 0.01;

const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

function findBrowserExecutable() {
  const programFiles = process.env.PROGRAMFILES;
  const programFilesX86 = process.env['PROGRAMFILES(X86)'];
  const localAppData = process.env.LOCALAPPDATA;
  const candidates = [
    process.env.EDGE_BIN,
    process.env.CHROME_BIN,
    programFiles && path.join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    programFilesX86 && path.join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    localAppData && path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    programFiles && path.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    programFilesX86 && path.join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    '/usr/bin/microsoft-edge',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    // Managed remote sandboxes ship Chromium here; probing it kills the
    // "green locally because the suite silently skipped" failure mode.
    '/opt/pw-browsers/chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean);
  return candidates.find((candidate) => {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}

const browserExecutable = findBrowserExecutable();
const runningInCi =
  process.env.GITHUB_ACTIONS === 'true' || Boolean(process.env.CI && process.env.CI.toLowerCase() !== 'false');
if (!browserExecutable && runningInCi) {
  throw new Error(BROWSER_REQUIRED_IN_CI_MESSAGE);
}
const browserTest = browserExecutable ? test.concurrent : test.skip;

// The browser sometimes dies before it writes DevToolsActivePort — observed as
// a SIGKILL with no exit code, and it took a run of this suite down. The shared
// harness retries its own bring-up for exactly that reason; every launch below
// spawns directly and had no such retry, so one unlucky start failed a test
// that was not testing the browser. Only the bring-up retries: once CDP is
// attached a failure belongs to the panel and must reach the test unchanged.
const PANEL_BROWSER_START_ATTEMPTS = 2;
async function startPanelBrowser(profilePrefix) {
  const panelUrl = pathToFileURL(path.join(repositoryRoot, 'panel.html')).href;
  const failures = [];
  for (let attempt = 1; attempt <= PANEL_BROWSER_START_ATTEMPTS; attempt += 1) {
    const profileDirectory = fs.mkdtempSync(path.join(os.tmpdir(), profilePrefix));
    const browserProcess = spawn(
      browserExecutable,
      [
        '--headless=new',
        '--remote-debugging-port=0',
        `--user-data-dir=${profileDirectory}`,
        '--allow-file-access-from-files',
        ...QUIET_BROWSER_FLAGS,
        ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
        panelUrl,
      ],
      { stdio: 'ignore' },
    );
    try {
      const browserWebSocketUrl = await waitForDevTools(browserProcess, profileDirectory);
      return { browserProcess, profileDirectory, browserWebSocketUrl };
    } catch (error) {
      failures.push('attempt ' + attempt + ' failed: ' + error.message);
      await stopBrowser(browserProcess);
      removeProfileDirectory(profileDirectory);
    }
  }
  throw new Error(
    'The browser never started in ' +
      PANEL_BROWSER_START_ATTEMPTS +
      ' attempts, each on its own fresh profile directory. ' +
      failures.join(' '),
  );
}

async function waitForDevTools(browserProcess, profileDirectory) {
  const activePortPath = path.join(profileDirectory, 'DevToolsActivePort');
  const startedAt = Date.now();
  const deadline = startedAt + BROWSER_START_TIMEOUT_MS;
  let lastObservation = 'DevToolsActivePort was never observed';
  while (Date.now() < deadline) {
    if (browserProcess.exitCode !== null || browserProcess.signalCode !== null) {
      throw new Error(
        'Browser exited before DevTools started with code ' +
          browserProcess.exitCode +
          ' and signal ' +
          browserProcess.signalCode +
          '.',
      );
    }
    try {
      const [port, browserPath] = fs.readFileSync(activePortPath, 'utf8').trim().split(/\r?\n/);
      if (/^\d+$/.test(port) && browserPath) {
        return `ws://127.0.0.1:${port}${browserPath}`;
      }
      lastObservation = 'DevToolsActivePort existed with incomplete content';
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      lastObservation = 'DevToolsActivePort was not created yet';
    }
    await delay(STARTUP_POLL_DELAY_MS);
  }
  throw new Error(
    'Timed out waiting for the browser DevTools endpoint after ' +
      (Date.now() - startedAt) +
      'ms (limit ' +
      BROWSER_START_TIMEOUT_MS +
      'ms); last observed: ' +
      lastObservation +
      '.',
  );
}

async function findPanelTarget(browserWebSocketUrl) {
  const browserUrl = new URL(browserWebSocketUrl);
  const targetListUrl = `http://${browserUrl.host}/json/list`;
  const startedAt = Date.now();
  const deadline = startedAt + PANEL_TARGET_TIMEOUT_MS;
  let lastObservation = 'the target list was never fetched';
  while (Date.now() < deadline) {
    try {
      const targets = await fetch(targetListUrl).then((response) => response.json());
      const panelTarget = targets.find((target) => target.type === 'page' && target.url.endsWith('/panel.html'));
      if (panelTarget) return panelTarget;
      lastObservation = 'the target list had ' + targets.length + ' targets without the panel page';
    } catch (error) {
      lastObservation = 'the target list fetch failed: ' + error.message;
    }
    await delay(STARTUP_POLL_DELAY_MS);
  }
  throw new Error(
    'Network+ panel target was not available after ' +
      (Date.now() - startedAt) +
      'ms (limit ' +
      PANEL_TARGET_TIMEOUT_MS +
      'ms); last observed: ' +
      lastObservation +
      '.',
  );
}

async function connectCdp(webSocketUrl) {
  const socket = new WebSocket(webSocketUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', () => reject(new Error('CDP WebSocket failed.')), {
      once: true,
    });
  });

  let nextId = 0;
  const pending = new Map();
  const rejectPending = (error) => {
    for (const request of pending.values()) request.reject(error);
    pending.clear();
  };
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data));
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    if (message.error) {
      request.reject(new Error(message.error.message));
    } else {
      request.resolve(message.result);
    }
  });
  socket.addEventListener('close', () => {
    rejectPending(new Error('CDP WebSocket closed before the command completed.'));
  });
  socket.addEventListener('error', () => {
    rejectPending(new Error('CDP WebSocket failed before the command completed.'));
  });

  return {
    close: () => {
      if (socket.readyState === WebSocket.CLOSED) return Promise.resolve();
      return new Promise((resolve) => {
        const timeout = setTimeout(resolve, 1000);
        socket.addEventListener(
          'close',
          () => {
            clearTimeout(timeout);
            resolve();
          },
          { once: true },
        );
        socket.close();
      });
    },
    send: (method, params = {}) =>
      new Promise((resolve, reject) => {
        if (socket.readyState !== WebSocket.OPEN) {
          reject(new Error('Cannot send ' + method + ' because the CDP WebSocket is not open.'));
          return;
        }
        const id = ++nextId;
        const timeout = setTimeout(() => {
          pending.delete(id);
          reject(new Error('Timed out waiting for CDP command ' + method + '.'));
        }, CDP_COMMAND_TIMEOUT_MS);
        pending.set(id, {
          reject: (error) => {
            clearTimeout(timeout);
            reject(error);
          },
          resolve: (result) => {
            clearTimeout(timeout);
            resolve(result);
          },
        });
        socket.send(JSON.stringify({ id, method, params }));
      }),
  };
}

async function evaluate(cdp, expression, awaitPromise = false) {
  const response = await cdp.send('Runtime.evaluate', {
    expression,
    awaitPromise,
    returnByValue: true,
  });
  if (response.exceptionDetails) {
    throw new Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text);
  }
  return response.result.value;
}

async function pressKey(cdp, key, code, windowsVirtualKeyCode, modifiers = 0) {
  const text = key === ' ' ? { text: ' ', unmodifiedText: ' ' } : {};
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key,
    code,
    ...text,
    modifiers,
    windowsVirtualKeyCode,
    nativeVirtualKeyCode: windowsVirtualKeyCode,
  });
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key,
    code,
    modifiers,
    windowsVirtualKeyCode,
    nativeVirtualKeyCode: windowsVirtualKeyCode,
  });
}

async function waitForStatusDetailsState(cdp, expected, diagnostic) {
  const deadline = Date.now() + 3000;
  let lastState = null;
  while (Date.now() < deadline) {
    lastState = await evaluate(
      cdp,
      `(() => {
        const toggle = document.querySelector('#statusDetailsToggle');
        const details = document.querySelector('#statusDetails');
        return {
          activeElementId: document.activeElement?.id || '',
          detailsHidden: details?.hidden ?? null,
          expanded: toggle?.getAttribute('aria-expanded') || null,
          toggleHidden: toggle?.hidden ?? null,
        };
      })()`,
    );
    if (Object.entries(expected).every(([key, value]) => lastState[key] === value)) {
      return lastState;
    }
    await delay(50);
  }
  throw new Error(
    diagnostic +
      ': status disclosure did not reach ' +
      JSON.stringify(expected) +
      '; last observed ' +
      JSON.stringify(lastState),
  );
}

async function waitForSampleCaptureAction(cdp) {
  const deadline = Date.now() + 5000;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const available = await evaluate(
        cdp,
        `Boolean(document.querySelector('[data-action="explore-sample-capture"]'))`,
      );
      if (available) return;
      lastError = null;
    } catch (error) {
      if (!error.message.includes('Execution context was destroyed')) throw error;
      lastError = error;
    }
    await delay(50);
  }
  throw new Error(
    'Sample capture action was not ready within 5000ms' +
      (lastError ? '; last transient error: ' + lastError.message : '.'),
  );
}

async function waitForLiveNetworkListener(cdp, expectedUrl) {
  const deadline = Date.now() + 5000;
  let lastState = null;
  while (Date.now() < deadline) {
    try {
      lastState = await evaluate(
        cdp,
        `({
          listenerType: typeof window.__networkPlusLiveListener,
          readyState: document.readyState,
          status: document.querySelector('#status')?.textContent || '',
          url: location.href,
        })`,
      );
      if (
        lastState.listenerType === 'function' &&
        (!expectedUrl || lastState.url === expectedUrl)
      ) {
        return;
      }
    } catch (error) {
      if (!error.message.includes('Execution context was destroyed')) throw error;
    }
    await delay(50);
  }
  throw new Error(
    'Live network listener was not registered within 5000ms; last observed ' +
      JSON.stringify(lastState),
  );
}

function assertToolbarFocusContainment(trace, contractName) {
  const violation = trace.find((entry) => !entry.fullyVisibleWithOutline);
  if (!violation) return;
  throw new Error(
    contractName +
      ': ' +
      violation.id +
      ' at ' +
      violation.width +
      'px is clipped on the ' +
      violation.clippedSide +
      ' side (' +
      violation.visibleWidth +
      '/' +
      violation.actionWidth +
      'px visible).',
  );
}

function assertSynchronousToolbarFocusScroll(trace) {
  const violation = trace.find((entry) => entry.scrollIntoViewCallsDuringFocusin !== 1);
  if (!violation) return;
  throw new Error(
    SYNCHRONOUS_TOOLBAR_FOCUS_SCROLL_CONTRACT +
      ': ' +
      violation.actionId +
      ' at ' +
      violation.width +
      'px observed ' +
      violation.scrollIntoViewCallsDuringFocusin +
      ' toolbar scrollIntoView calls before focusin completed; expected exactly 1.',
  );
}

function assertGridFocusAllowancePolicy(trace) {
  const underAllocated = trace.find(
    (entry) =>
      !entry.fullyVisibleWithPaintedIndicator ||
      entry.edgeClearance + CSS_PIXEL_TOLERANCE < entry.paintedExternalFootprint,
  );
  if (underAllocated) {
    throw new Error(
      GRID_FOCUS_ALLOWANCE_CONTRACT +
        ': ' +
        underAllocated.key +
        ' at ' +
        underAllocated.width +
        'px during ' +
        underAllocated.direction +
        ' traversal keeps ' +
        underAllocated.edgeClearance +
        'px at the constrained edge, smaller than the ' +
        underAllocated.paintedExternalFootprint +
        'px painted external footprint.',
    );
  }

  const overReserved = trace.find(
    (entry) =>
      entry.reservedInlineAllowance - entry.paintedExternalFootprint > CSS_PIXEL_TOLERANCE,
  );
  if (overReserved) {
    throw new Error(
      GRID_FOCUS_ALLOWANCE_CONTRACT +
        ': #tableWrap reserves ' +
        overReserved.reservedInlineAllowance +
        'px for ' +
        overReserved.key +
        ' at ' +
        overReserved.width +
        'px, exceeding its ' +
        overReserved.paintedExternalFootprint +
        'px painted external footprint.',
    );
  }

  const overScrolled = trace.find(
    (entry) =>
      Math.abs(entry.actualScrollDelta) - Math.abs(entry.minimumScrollDelta) > CSS_PIXEL_TOLERANCE,
  );
  if (overScrolled) {
    throw new Error(
      GRID_FOCUS_ALLOWANCE_CONTRACT +
        ': ' +
        overScrolled.key +
        ' at ' +
        overScrolled.width +
        'px during ' +
        overScrolled.direction +
        ' traversal scrolled ' +
        overScrolled.actualScrollDelta +
        'px; the painted footprint required only ' +
        overScrolled.minimumScrollDelta +
        'px.',
    );
  }
}

function completeGridFocusTransition(end) {
  const actualScrollDelta = end.focusScrollWrites.reduce(
    (total, write) => total + write.actualScrollDelta,
    0,
  );
  const minimumScrollDelta = end.focusScrollWrites.reduce(
    (total, write) => total + write.minimumScrollDelta,
    0,
  );
  const edgeClearance =
    minimumScrollDelta < 0 || (minimumScrollDelta === 0 && actualScrollDelta < 0)
      ? end.leftEdgeClearance
      : end.rightEdgeClearance;
  return {
    ...end,
    actualScrollDelta,
    edgeClearance,
    minimumScrollDelta,
  };
}

async function expectFullAccessibilityTreeWithoutControl(cdp, accessibleName) {
  const accessibilityTree = await cdp.send('Accessibility.getFullAXTree');
  expect(accessibilityTree.nodes.length).toBeGreaterThan(0);
  expect(accessibilityTree.nodes.some((node) => node.name?.value === accessibleName)).toBe(false);
}

async function stopBrowser(browserProcess) {
  const hasExited = () => !browserProcess || browserProcess.exitCode !== null || browserProcess.signalCode !== null;
  const waitForExit = (timeoutMs) =>
    new Promise((resolve) => {
      if (hasExited()) {
        resolve(true);
        return;
      }
      let timeout;
      const cleanup = () => {
        if (timeout) clearTimeout(timeout);
        browserProcess.removeListener('exit', onExit);
      };
      const onExit = () => {
        cleanup();
        resolve(true);
      };
      browserProcess.once('exit', onExit);
      if (Number.isFinite(timeoutMs)) {
        timeout = setTimeout(() => {
          cleanup();
          resolve(false);
        }, timeoutMs);
      }
    });
  if (hasExited()) return;
  const exited = waitForExit(2000);
  browserProcess.kill('SIGTERM');
  if (await exited) return;
  const killed = waitForExit();
  browserProcess.kill('SIGKILL');
  await killed;
}

function removeProfileDirectory(profileDirectory) {
  try {
    fs.rmSync(profileDirectory, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    });
  } catch (error) {
    if (!error || !TRANSIENT_PROFILE_CLEANUP_ERRORS.has(error.code)) throw error;
    console.warn('Browser profile cleanup exhausted retries for ' + profileDirectory + ' (' + error.code + ').');
  }
}

function createInstrumentedPanelFixture() {
  const fixtureDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'network-plus-retention-fixture-'));
  const vendorDirectory = path.join(fixtureDirectory, 'vendor');
  fs.mkdirSync(vendorDirectory);
  fs.copyFileSync(path.join(repositoryRoot, 'panel.html'), path.join(fixtureDirectory, 'panel.html'));
  fs.copyFileSync(path.join(repositoryRoot, 'panel.css'), path.join(fixtureDirectory, 'panel.css'));
  fs.copyFileSync(path.join(repositoryRoot, 'payload-search.js'), path.join(fixtureDirectory, 'payload-search.js'));
  fs.copyFileSync(path.join(repositoryRoot, 'diagnostics.js'), path.join(fixtureDirectory, 'diagnostics.js'));
  fs.copyFileSync(path.join(repositoryRoot, 'vendor', 'fflate.js'), path.join(vendorDirectory, 'fflate.js'));

  const panelSource = fs.readFileSync(path.join(repositoryRoot, 'panel.js'), 'utf8');
  const stateExposureMarker = "  document.addEventListener('DOMContentLoaded', init);";
  const mutationCountMarker =
    "    if (queuedRows.length === 0) return [];\n    const liveRows = addRowsWithRetention(queuedRows, 'live');";
  if (!panelSource.includes(stateExposureMarker) || !panelSource.includes(mutationCountMarker)) {
    throw new Error('Instrumented retention fixture could not expose panel state.');
  }
  const instrumentedPanelSource = panelSource
    .replace(
      mutationCountMarker,
      "    if (queuedRows.length === 0) return [];\n" +
        '    globalThis.__networkPlusLiveMutationCount =\n' +
        '      (globalThis.__networkPlusLiveMutationCount || 0) + 1;\n' +
        "    const liveRows = addRowsWithRetention(queuedRows, 'live');",
    )
    .replace(
      stateExposureMarker,
      '  globalThis.__networkPlusState = state;\n\n' + stateExposureMarker,
    );
  fs.writeFileSync(
    path.join(fixtureDirectory, 'panel.js'),
    instrumentedPanelSource,
  );
  return fixtureDirectory;
}

async function installControllableLiveScheduler(cdp) {
  await evaluate(
    cdp,
    `(() => {
      let now = 0;
      let nextFrameId = 1;
      let nextTimerId = 1;
      const frames = new Map();
      const timers = new Map();
      const timerArms = new Map();
      const timerCancels = new Map();
      const normalizeDelay = (delay) => {
        const value = Number(delay);
        return Number.isFinite(value) && value > 0 ? value : 0;
      };
      const increment = (counts, delay) => {
        counts.set(delay, (counts.get(delay) || 0) + 1);
      };
      globalThis.requestAnimationFrame = (callback) => {
        const id = nextFrameId;
        nextFrameId += 1;
        frames.set(id, callback);
        return id;
      };
      globalThis.cancelAnimationFrame = (id) => {
        frames.delete(id);
      };
      globalThis.setTimeout = (callback, delay, ...args) => {
        const id = nextTimerId;
        nextTimerId += 1;
        const normalizedDelay = normalizeDelay(delay);
        timers.set(id, {
          args,
          callback,
          delay: normalizedDelay,
          due: now + normalizedDelay,
        });
        increment(timerArms, normalizedDelay);
        return id;
      };
      globalThis.clearTimeout = (id) => {
        const timer = timers.get(id);
        if (!timer) return;
        timers.delete(id);
        increment(timerCancels, timer.delay);
      };
      globalThis.__networkPlusSchedulerSnapshot = () => ({
        frameCount: frames.size,
        timerArmCounts: Object.fromEntries(timerArms),
        timerCancelCounts: Object.fromEntries(timerCancels),
        timerDelays: Array.from(timers.values(), (timer) => timer.delay),
      });
      globalThis.__networkPlusAdvanceTime = async (milliseconds) => {
        now += normalizeDelay(milliseconds);
        while (true) {
          const dueTimers = Array.from(timers.entries())
            .filter((entry) => entry[1].due <= now)
            .sort((left, right) => left[1].due - right[1].due || left[0] - right[0]);
          if (dueTimers.length === 0) break;
          for (const [id, timer] of dueTimers) {
            if (!timers.delete(id)) continue;
            timer.callback(...timer.args);
            await Promise.resolve();
          }
        }
        return globalThis.__networkPlusSchedulerSnapshot();
      };
      globalThis.__networkPlusRunNextFrame = async () => {
        const nextFrame = frames.entries().next().value;
        if (!nextFrame) return false;
        const [id, callback] = nextFrame;
        frames.delete(id);
        callback(now);
        await Promise.resolve();
        return true;
      };
    })()`,
  );
}

test('profile cleanup warns after bounded retries exhaust a transient ENOTEMPTY error', () => {
  const profileDirectory = '/tmp/network-plus-cleanup-test';
  const cleanupError = Object.assign(new Error('Directory not empty'), { code: 'ENOTEMPTY' });
  const removeSpy = jest.spyOn(fs, 'rmSync').mockImplementationOnce(() => {
    throw cleanupError;
  });
  const warningSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

  try {
    expect(() => removeProfileDirectory(profileDirectory)).not.toThrow();
    expect(removeSpy).toHaveBeenCalledWith(profileDirectory, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    });
    expect(warningSpy).toHaveBeenCalledWith(
      'Browser profile cleanup exhausted retries for ' + profileDirectory + ' (ENOTEMPTY).',
    );
  } finally {
    removeSpy.mockRestore();
    warningSpy.mockRestore();
  }
});

test('profile cleanup rethrows non-transient removal errors', () => {
  const cleanupError = Object.assign(new Error('Permission denied'), { code: 'EACCES' });
  const removeSpy = jest.spyOn(fs, 'rmSync').mockImplementationOnce(() => {
    throw cleanupError;
  });

  try {
    expect(() => removeProfileDirectory('/tmp/network-plus-cleanup-test')).toThrow(cleanupError);
  } finally {
    removeSpy.mockRestore();
  }
});

test('collapsed accessibility check rejects an empty second AX tree', async () => {
  const cdp = {
    send: jest
      .fn()
      .mockResolvedValueOnce({
        nodes: [{ name: { value: 'Close request details' }, role: { value: 'button' } }],
      })
      .mockResolvedValueOnce({ nodes: [] }),
  };

  const initialAccessibilityTree = await cdp.send('Accessibility.getFullAXTree');
  expect(
    initialAccessibilityTree.nodes.some(
      (node) => node.role?.value === 'button' && node.name?.value === 'Close request details',
    ),
  ).toBe(true);
  await expect(expectFullAccessibilityTreeWithoutControl(cdp, 'Close request details')).rejects.toThrow();
  expect(cdp.send).toHaveBeenNthCalledWith(2, 'Accessibility.getFullAXTree');
});

test('grid focus allowance reports an under-allocation separately from clipping', () => {
  const measurement = {
    key: 'header:size',
    width: 375,
    direction: 'forward',
    fullyVisibleWithPaintedIndicator: false,
    edgeClearance: 0,
    paintedExternalFootprint: 1,
    reservedInlineAllowance: 0,
    actualScrollDelta: 10,
    minimumScrollDelta: 11,
  };

  expect(() => assertGridFocusAllowancePolicy([measurement])).toThrow(
    new Error(
      'painted request-grid focus allowance: header:size at 375px during forward traversal keeps 0px at the constrained edge, smaller than the 1px painted external footprint.',
    ),
  );
});

test('grid focus allowance reports unexplained reserve and scroll beyond the painted footprint', () => {
  const measurement = {
    key: 'separator:size',
    width: 375,
    direction: 'reverse',
    fullyVisibleWithPaintedIndicator: true,
    edgeClearance: 2,
    paintedExternalFootprint: 0,
    reservedInlineAllowance: 2,
    actualScrollDelta: -12,
    minimumScrollDelta: -10,
  };

  expect(() => assertGridFocusAllowancePolicy([measurement])).toThrow(
    new Error(
      'painted request-grid focus allowance: #tableWrap reserves 2px for separator:size at 375px, exceeding its 0px painted external footprint.',
    ),
  );
  expect(() =>
    assertGridFocusAllowancePolicy([{ ...measurement, reservedInlineAllowance: 0 }]),
  ).toThrow(
    new Error(
      'painted request-grid focus allowance: separator:size at 375px during reverse traversal scrolled -12px; the painted footprint required only -10px.',
    ),
  );
});

browserTest(
  'Server done time picker excludes a zero-duration row across midnight',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      initScript: `(() => {
        const chromeApi = globalThis.chrome || {};
        chromeApi.storage = {
          local: { get(_keys, callback) { callback({}); }, set(_value, callback) { if (callback) callback(); } },
        };
        chromeApi.runtime = { lastError: null, getManifest() { return { version: '1.6.0' }; } };
        chromeApi.devtools = {
          network: {
            onRequestFinished: { addListener(listener) { globalThis.__networkPlusLiveListener = listener; } },
          },
          panels: { openResource() {} },
        };
        globalThis.chrome = chromeApi;
      })();`,
    });
    try {
      await waitForLiveNetworkListener(page.cdp);
      const result = await evaluate(
        page.cdp,
        `(async () => {
          const startedDateTime = new Date(2026, 0, 15, 23, 45).toISOString();
          for (const [id, time] of [[1, 120], [2, 0]]) {
            window.__networkPlusLiveListener({
              startedDateTime,
              time,
              request: { method: 'GET', url: 'https://example.test/time/' + id, headers: [] },
              response: {
                status: time ? 200 : 304, headers: [],
                content: { size: 0, mimeType: 'text/plain' },
              },
              getContent(callback) { callback('', ''); },
            });
          }
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const rowIds = () => Array.from(document.querySelectorAll('#tbody tr[data-row-id]'))
            .map((row) => row.dataset.rowId);
          const before = rowIds();

          document.querySelector('#filterBtn').click();
          const section = Array.from(document.querySelectorAll('#columnFilterPopup .filter-section'))
            .find((item) => item.querySelector('.filter-section-name')?.textContent === 'Server done');
          if (!section) throw new Error('Server done filter control is missing.');
          section.querySelector('.filter-section-toggle').click();
          const [start, end] = section.querySelectorAll('input[type="time"]');
          if (!start || !end) throw new Error('Server done time inputs are missing.');
          start.value = '22:00';
          start.dispatchEvent(new Event('change', { bubbles: true }));
          end.value = '02:00';
          end.dispatchEvent(new Event('change', { bubbles: true }));
          await new Promise((resolve) => setTimeout(resolve, 250));
          return { before, after: rowIds(), bounds: [start.value, end.value] };
        })()`,
        true,
      );
      expect(result).toEqual({ before: ['1', '2'], after: ['1'], bounds: ['22:00', '02:00'] });
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'malformed column regex stays editable and unapplied with announced feedback across filter controls',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      initScript: `(() => {
        const chromeApi = globalThis.chrome || {};
        chromeApi.storage = {
          local: { get(_keys, callback) { callback({}); }, set(_value, callback) { if (callback) callback(); } },
        };
        chromeApi.runtime = { lastError: null, getManifest() { return { version: '1.6.0' }; } };
        chromeApi.devtools = {
          network: {
            onRequestFinished: { addListener(listener) { globalThis.__networkPlusLiveListener = listener; } },
          },
          panels: { openResource() {} },
        };
        globalThis.chrome = chromeApi;
      })();`,
    });
    try {
      const cdp = page.cdp;
      await waitForLiveNetworkListener(cdp);
      const initial = await evaluate(
        cdp,
        `(async () => {
          const requests = [
            ['api.example.test', '/v1/items', 'application/json'],
            ['static.example.test', '/assets/site.css', 'text/css'],
            ['api.example.test', '/v1/users', 'application/json'],
          ];
          for (const [domain, path, mimeType] of requests) {
            globalThis.__networkPlusLiveListener({
              startedDateTime: '2026-01-15T12:00:00.000Z',
              time: 20,
              request: { method: 'GET', url: 'https://' + domain + path, headers: [] },
              response: { status: 200, headers: [], content: { size: 0, mimeType } },
              getContent(callback) { callback('', ''); },
            });
          }
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          document.querySelector('#filterBtn').click();

          const section = (label) => {
            const match = Array.from(document.querySelectorAll('#columnFilterPopup .filter-section'))
              .find((item) => item.querySelector('.filter-section-name')?.textContent === label);
            if (!match) throw new Error(label + ' filter section was not found.');
            return match;
          };
          const controls = (label, conditionIndex = 0) => {
            const root = section(label);
            const toggle = root.querySelector('.filter-section-toggle');
            if (toggle.getAttribute('aria-expanded') === 'false') toggle.click();
            const row = root.querySelectorAll('.filter-condition-row')[conditionIndex] || root;
            const operator = row.querySelector('.filter-op');
            const input = row.querySelector('.filter-value');
            if (!operator || !input) throw new Error(label + ' filter controls were not found.');
            return { root, row, operator, input };
          };
          const set = (label, index, operator, value) => {
            const fields = controls(label, index);
            if (operator !== undefined) {
              fields.operator.focus();
              fields.operator.value = operator;
              fields.operator.dispatchEvent(new Event('change', { bubbles: true }));
            }
            if (value !== undefined) {
              fields.input.focus();
              fields.input.value = value;
              fields.input.dispatchEvent(new Event('input', { bubbles: true }));
            }
          };
          const rows = () => Array.from(document.querySelectorAll('#tbody tr[data-row-id]'))
            .map((row) => row.dataset.rowId);
          const snapshot = (label, index = 0) => {
            const fields = controls(label, index);
            const descriptionId = fields.input.getAttribute('aria-describedby');
            const error = descriptionId ? document.getElementById(descriptionId) : null;
            return {
              rows: rows(),
              activeCount: document.querySelector('#columnFilterPopup .filter-popup-count').textContent,
              active: fields.root.querySelector('.filter-section-state').textContent,
              invalid: fields.input.getAttribute('aria-invalid'),
              description: error?.textContent || '',
              role: error?.getAttribute('role') || null,
              errorVisible: !!error && getComputedStyle(error).display !== 'none',
              focus: document.activeElement === fields.input
                ? 'input'
                : document.activeElement === fields.operator ? 'operator' : 'other',
            };
          };
          globalThis.__filterRegression = { section, controls, set, rows, snapshot };
          const before = rows();
          set('Type', 0, 'regex', '[');
          await new Promise((resolve) => setTimeout(resolve, 250));
          return { before, malformed: snapshot('Type') };
        })()`,
        true,
      );

      expect(initial.before).toEqual(['1', '2', '3']);
      expect(initial.malformed).toMatchObject({
        rows: ['1', '2', '3'],
        activeCount: '0 active',
        active: '',
        invalid: 'true',
        role: 'status',
        errorVisible: true,
        focus: 'input',
      });
      expect(initial.malformed.description).toMatch(/^Invalid regular expression:/);

      const accessibilityTree = await cdp.send('Accessibility.getFullAXTree');
      const typeInput = accessibilityTree.nodes.find(
        (node) => node.role?.value === 'textbox' && node.name?.value === 'Type filter value',
      );
      expect(typeInput?.description?.value).toMatch(/^Invalid regular expression:/);
      expect(typeInput?.properties?.find((property) => property.name === 'invalid')?.value?.value).toBe('true');
      const liveMessages = accessibilityTree.nodes
        .filter((node) => node.role?.value === 'status')
        .flatMap((node) => (node.childIds || []).map(
          (id) => accessibilityTree.nodes.find((child) => child.nodeId === id)?.name?.value,
        ));
      expect(liveMessages).toContain(initial.malformed.description);

      await pressKey(cdp, 'Tab', 'Tab', 9);
      const keyboardFocus = await evaluate(
        cdp,
        `({
          popupOpen: document.querySelector('#columnFilterPopup').classList.contains('show'),
          triggerExpanded: document.querySelector('#filterBtn').getAttribute('aria-expanded'),
          focusOnBody: document.activeElement === document.body,
          onErrorMessage: document.activeElement?.classList.contains('filter-regex-error') === true,
        })`,
      );
      expect(keyboardFocus).toEqual({
        popupOpen: true, triggerExpanded: 'true', focusOnBody: false, onErrorMessage: false,
      });
      await pressKey(cdp, 'Escape', 'Escape', 27);

      const reopened = await evaluate(
        cdp,
        `(() => {
          document.querySelector('#filterBtn').click();
          return globalThis.__filterRegression.snapshot('Type');
        })()`,
      );
      expect(reopened).toMatchObject({
        rows: ['1', '2', '3'], activeCount: '0 active',
        invalid: 'true', role: 'status', errorVisible: true,
      });

      const corrected = await evaluate(
        cdp,
        `(async () => {
          const filters = globalThis.__filterRegression;
          const settle = () => new Promise((resolve) => setTimeout(resolve, 250));

          filters.set('Type', 0, undefined, 'json');
          await settle();
          const genericValid = filters.snapshot('Type');
          filters.set('Type', 0, 'contains', 'css');
          await settle();
          const genericPlain = filters.snapshot('Type');
          filters.set('Type', 0, undefined, 'json');
          await settle();

          filters.set('Domain', 0, 'regex', '[');
          await settle();
          const domainInvalid = filters.snapshot('Domain');
          filters.set('Domain', 0, 'contains');
          await settle();
          const domainOperatorChanged = filters.snapshot('Domain');
          filters.set('Domain', 0, 'regex', '^api[.]example[.]test$');
          await settle();
          const domainValid = filters.snapshot('Domain');

          filters.set('Path', 0, undefined, '/v1/');
          await settle();
          filters.section('Path').querySelector('.filter-add-btn').click();
          filters.set('Path', 1, 'regex', '[');
          await settle();
          const pathInvalid = filters.snapshot('Path', 1);
          filters.set('Path', 1, undefined, 'items$');
          await settle();
          const pathValid = filters.snapshot('Path', 1);
          filters.set('Path', 1, undefined, '[');
          await settle();
          const remove = filters.controls('Path', 1).row.querySelector('.filter-remove-btn');
          remove.focus();
          remove.click();
          await settle();
          const pathRemoved = filters.snapshot('Path');
          const lingeringErrors = Array.from(document.querySelectorAll('#columnFilterPopup .filter-regex-error'))
            .filter((error) => error.textContent !== '').length;
          return {
            genericValid, genericPlain, domainInvalid, domainOperatorChanged, domainValid,
            pathInvalid, pathValid, pathRemoved, lingeringErrors,
          };
        })()`,
        true,
      );

      expect(corrected.genericValid).toMatchObject({
        rows: ['1', '3'], activeCount: '1 active',
        active: 'Active', invalid: null, description: '', focus: 'input',
      });
      expect(corrected.genericPlain).toMatchObject({
        rows: ['2'], activeCount: '1 active', invalid: null, description: '',
      });
      expect(corrected.domainInvalid).toMatchObject({
        rows: ['1', '3'], activeCount: '1 active',
        active: '', invalid: 'true', role: 'status', errorVisible: true, focus: 'input',
      });
      expect(corrected.domainInvalid.description).toMatch(/^Invalid regular expression:/);
      expect(corrected.domainOperatorChanged).toMatchObject({
        rows: [], activeCount: '2 active', invalid: null, description: '', focus: 'operator',
      });
      expect(corrected.domainValid).toMatchObject({
        rows: ['1', '3'], activeCount: '2 active', invalid: null, description: '',
      });
      expect(corrected.pathInvalid).toMatchObject({
        rows: ['1', '3'], activeCount: '3 active',
        invalid: 'true', role: 'status', errorVisible: true, focus: 'input',
      });
      expect(corrected.pathInvalid.description).toMatch(/^Invalid regular expression:/);
      expect(corrected.pathValid).toMatchObject({
        rows: ['1'], activeCount: '3 active', invalid: null, description: '',
      });
      expect(corrected.pathRemoved).toMatchObject({
        rows: ['1', '3'], activeCount: '3 active',
        invalid: null, description: '', focus: 'input',
      });
      expect(corrected.lingeringErrors).toBe(0);
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'malformed deep-search regex stays a draft while valid keywords filter and navigate',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      initScript: `(() => {
        const chromeApi = globalThis.chrome || {};
        chromeApi.storage = {
          local: { get(_keys, callback) { callback({}); }, set(_value, callback) { if (callback) callback(); } },
        };
        chromeApi.runtime = { lastError: null, getManifest() { return { version: '1.6.0' }; } };
        chromeApi.devtools = {
          network: {
            onRequestFinished: { addListener(listener) { globalThis.__networkPlusLiveListener = listener; } },
          },
          panels: { openResource() {} },
        };
        globalThis.chrome = chromeApi;
      })();`,
    });
    try {
      const cdp = page.cdp;
      await waitForLiveNetworkListener(cdp);
      const initial = await evaluate(
        cdp,
        `(async () => {
          for (const [host, path] of [
            ['api.example.test', '/v1/items'],
            ['static.example.test', '/site.css'],
            ['api.example.test', '/v1/users'],
          ]) {
            globalThis.__networkPlusLiveListener({
              startedDateTime: '2026-01-15T12:00:00.000Z',
              time: 20,
              request: { method: 'GET', url: 'https://' + host + path, headers: [] },
              response: { status: 200, headers: [], content: { size: 0, mimeType: 'text/plain' } },
              getContent(callback) { callback('', ''); },
            });
          }
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const snapshot = () => {
            const inputs = Array.from(document.querySelectorAll('.search-keyword-input'));
            return {
              rows: Array.from(document.querySelectorAll('#tbody tr[data-row-id]'))
                .map((row) => row.dataset.rowId),
              requestCount: document.querySelector('#counter').textContent,
              requestAnnouncement: document.querySelector('#requestCountStatus').textContent,
              searchCount: document.querySelector('#searchCount').textContent,
              searchAnnouncement: document.querySelector('#searchCountStatus').textContent,
              notice: document.querySelector('#searchPanelNotice').textContent,
              status: document.querySelector('#statusText').textContent,
              regexPressed: document.querySelector('#searchOptRegexBtn').getAttribute('aria-pressed'),
              matchesOnly: document.querySelector('#searchMatchesOnlyToggle').checked,
              highlighted: document.querySelectorAll('#tbody .search-hl-1').length,
              focusIndex: inputs.indexOf(document.activeElement),
              keywords: inputs.map((input) => {
                const row = input.closest('.search-keyword-row');
                const descriptionId = input.getAttribute('aria-describedby');
                const error = descriptionId ? document.getElementById(descriptionId) : null;
                return {
                  value: input.value,
                  invalid: input.getAttribute('aria-invalid'),
                  descriptionId,
                  description: error?.textContent || '',
                  errorRole: error?.getAttribute('role') || null,
                  errorVisible: !!error && error.getBoundingClientRect().height > 1,
                  title: input.title,
                  count: row.querySelector('.search-kw-count').textContent,
                  nextDisabled: row.querySelector('[data-search-direction="1"]').disabled,
                  caret: input.selectionStart,
                };
              }),
            };
          };
          const type = (index, query, caret = query.length) => {
            const input = document.querySelectorAll('.search-keyword-input')[index];
            if (!input) throw new Error('Search keyword ' + index + ' was not found.');
            input.focus();
            input.value = query;
            input.setSelectionRange(caret, caret);
            input.dispatchEvent(new Event('input', { bubbles: true }));
          };
          const settle = (milliseconds = 450) =>
            new Promise((resolve) => setTimeout(resolve, milliseconds));
          globalThis.__deepRegex = { snapshot, type, settle };

          const before = snapshot();
          document.querySelector('#searchToggleBtn').click();
          document.querySelector('#searchOptRegexBtn').click();
          const toggle = document.querySelector('#searchMatchesOnlyToggle');
          toggle.checked = true;
          toggle.dispatchEvent(new Event('change', { bubbles: true }));
          type(0, '[');
          await settle(1350);
          return { before, invalid: snapshot() };
        })()`,
        true,
      );
      expect(initial.before.rows).toEqual(['1', '2', '3']);
      expect(initial.invalid).toMatchObject({
        rows: ['1', '2', '3'],
        requestCount: '3 requests',
        requestAnnouncement: '3 requests',
        searchCount: '',
        searchAnnouncement: '',
        notice: '',
        status: 'Matches only is on; valid keywords narrow requests',
        regexPressed: 'true',
        matchesOnly: true,
        highlighted: 0,
        focusIndex: 0,
        keywords: [{
          value: '[', invalid: 'true', errorRole: 'status',
          errorVisible: true, count: '', nextDisabled: true,
        }],
      });
      const invalidKeyword = initial.invalid.keywords[0];
      expect(invalidKeyword.descriptionId).toMatch(/^search-keyword-error-/);
      expect(invalidKeyword.description).toMatch(/^Invalid regular expression:/);
      expect(invalidKeyword.description).not.toMatch(/Invalid regular expression: Invalid regular expression:/);
      expect(invalidKeyword.title).toBe(invalidKeyword.description);

      const accessibilityTree = await cdp.send('Accessibility.getFullAXTree');
      const keywordInput = accessibilityTree.nodes.find(
        (node) => node.role?.value === 'textbox' && node.name?.value === 'Search keyword 1',
      );
      expect(keywordInput?.description?.value).toBe(invalidKeyword.description);
      expect(keywordInput?.properties?.find((property) => property.name === 'invalid')?.value?.value).toBe('true');
      expect(
        accessibilityTree.nodes.some(
          (node) =>
            node.role?.value === 'status' &&
            (node.childIds || []).some(
              (id) => accessibilityTree.nodes.find((child) => child.nodeId === id)?.name?.value === invalidKeyword.description,
            ),
        ),
      ).toBe(true);

      await evaluate(cdp, "document.querySelector('#filterBtn').focus()");
      await pressKey(cdp, 'f', 'KeyF', 70, 2);
      const shortcut = await evaluate(cdp, 'globalThis.__deepRegex.snapshot()');
      expect(shortcut.focusIndex).toBe(0);
      expect(shortcut.keywords[0]).toMatchObject({ value: '[', invalid: 'true' });

      const mixed = await evaluate(
        cdp,
        `(async () => {
          document.querySelector('#searchAddBtn').click();
          globalThis.__deepRegex.type(1, 'api[.]example');
          for (let attempt = 0; attempt < 30; attempt += 1) {
            const state = globalThis.__deepRegex.snapshot();
            if (state.requestAnnouncement === 'showing 2 of 3 requests, showing search matches only') return state;
            await globalThis.__deepRegex.settle(100);
          }
          return globalThis.__deepRegex.snapshot();
        })()`,
        true,
      );
      expect(mixed).toMatchObject({
        rows: ['1', '3'],
        requestCount: '2 / 3 requests · matches only',
        requestAnnouncement: 'showing 2 of 3 requests, showing search matches only',
        searchCount: '2 matches',
        notice: 'Showing matches only',
        status: 'Matches only is on; valid keywords narrow requests',
        focusIndex: 1,
        keywords: [
          { value: '[', invalid: 'true', count: '', nextDisabled: true },
          { value: 'api[.]example', invalid: null, descriptionId: null, count: '0/2', nextDisabled: false },
        ],
      });
      expect(mixed.highlighted).toBeGreaterThan(0);

      await pressKey(cdp, 'Enter', 'Enter', 13);
      const forward = await evaluate(cdp, `({
        selected: document.querySelector('#tbody tr.selected')?.dataset.rowId || null,
        focusIndex: globalThis.__deepRegex.snapshot().focusIndex,
        count: document.querySelectorAll('.search-keyword-row')[1].querySelector('.search-kw-count').textContent,
      })`);
      expect(forward).toEqual({ selected: '1', focusIndex: 1, count: '1/2' });
      await pressKey(cdp, 'Enter', 'Enter', 13, 8);
      const backward = await evaluate(cdp, `({
        selected: document.querySelector('#tbody tr.selected')?.dataset.rowId || null,
        focusIndex: globalThis.__deepRegex.snapshot().focusIndex,
        count: document.querySelectorAll('.search-keyword-row')[1].querySelector('.search-kw-count').textContent,
      })`);
      expect(backward).toEqual({ selected: '3', focusIndex: 1, count: '2/2' });

      const corrected = await evaluate(
        cdp,
        `(async () => {
          globalThis.__deepRegex.type(0, 'static[.]example', 7);
          await globalThis.__deepRegex.settle();
          return globalThis.__deepRegex.snapshot();
        })()`,
        true,
      );
      expect(corrected).toMatchObject({
        rows: ['1', '2', '3'],
        requestCount: '3 requests · matches only',
        searchCount: '3 matches',
        focusIndex: 0,
        keywords: [
          { value: 'static[.]example', invalid: null, descriptionId: null, description: '', caret: 7, count: '0/1' },
          { value: 'api[.]example', invalid: null, count: '2/2' },
        ],
      });

      const toggled = await evaluate(
        cdp,
        `(async () => {
          const { type, settle, snapshot } = globalThis.__deepRegex;
          type(0, '[');
          type(1, 'api');
          await settle();
          const regex = snapshot();
          document.querySelector('#searchOptRegexBtn').click();
          const literal = snapshot();
          document.querySelector('#searchOptRegexBtn').click();
          const restored = snapshot();
          document.querySelectorAll('.search-keyword-row')[0].querySelector('.search-remove-btn').click();
          const removed = snapshot();
          return { regex, literal, restored, removed };
        })()`,
        true,
      );
      expect(toggled.regex).toMatchObject({
        rows: ['1', '3'], searchCount: '2 matches',
        keywords: [{ invalid: 'true', count: '' }, { value: 'api', invalid: null }],
      });
      expect(toggled.literal).toMatchObject({
        rows: ['1', '3'], searchCount: '2 matches', regexPressed: 'false',
      });
      expect(toggled.literal.keywords[0]).toMatchObject({
        value: '[', invalid: null, descriptionId: null, description: '', count: '0',
      });
      expect(toggled.restored).toMatchObject({
        rows: ['1', '3'], regexPressed: 'true',
      });
      expect(toggled.restored.keywords[0]).toMatchObject({
        value: '[', invalid: 'true', errorRole: 'status',
      });
      expect(toggled.removed).toMatchObject({
        rows: ['1', '3'], searchCount: '2 matches',
        keywords: [{ value: 'api', invalid: null, descriptionId: null, description: '' }],
      });
      expect(toggled.removed.keywords).toHaveLength(1);
      expect(
        await evaluate(cdp, "document.querySelectorAll('.search-keyword-error:not(:empty)').length"),
      ).toBe(0);
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'a search active while traffic streams appends rows and repaints only rows whose matches changed',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      initScript: `(() => {
        const chromeApi = globalThis.chrome || {};
        chromeApi.storage = {
          local: { get(_keys, callback) { callback({}); }, set(_value, callback) { if (callback) callback(); } },
        };
        chromeApi.runtime = { lastError: null, getManifest() { return { version: '1.6.0' }; } };
        chromeApi.devtools = {
          network: {
            onRequestFinished: { addListener(listener) { globalThis.__networkPlusLiveListener = listener; } },
          },
          panels: { openResource() {} },
        };
        globalThis.chrome = chromeApi;
      })();`,
    });
    try {
      const cdp = page.cdp;
      await waitForLiveNetworkListener(cdp);
      const result = await evaluate(
        cdp,
        `(async () => {
          // Bodies are held until the test releases them, as a slow
          // getContent() would while traffic keeps arriving.
          const heldBodies = new Map();
          const emit = (path) => {
            heldBodies.set(path, []);
            globalThis.__networkPlusLiveListener({
              startedDateTime: '2026-01-15T12:00:00.000Z',
              time: 20,
              request: { method: 'GET', url: 'https://api.example.test' + path, headers: [] },
              response: { status: 200, headers: [], content: { size: 24, mimeType: 'text/plain' } },
              getContent(callback) { heldBodies.get(path).push(callback); },
            });
          };
          // Only four reads run at once, so wait for this row's read to start.
          const release = async (path, body) => {
            for (let attempt = 0; attempt < 100 && heldBodies.get(path).length === 0; attempt++) {
              await new Promise((resolve) => setTimeout(resolve, 20));
            }
            if (heldBodies.get(path).length === 0) throw new Error('No body read started for ' + path);
            for (const callback of heldBodies.get(path).splice(0)) callback(body, '');
          };
          const frames = async (count = 3) => {
            for (let index = 0; index < count; index++) {
              await new Promise((resolve) => requestAnimationFrame(resolve));
            }
            await new Promise((resolve) => setTimeout(resolve, 30));
          };
          const settle = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
          const rowElements = () => Array.from(document.querySelectorAll('#tbody tr[data-row-id]'));
          const markRows = () => {
            for (const element of rowElements()) element.__kept = true;
            document.querySelector('.search-keyword-input').__kept = true;
          };
          const snapshot = () => ({
            rows: rowElements().map((row) => row.dataset.rowId),
            kept: rowElements().filter((row) => row.__kept).map((row) => row.dataset.rowId),
            matched: rowElements().filter((row) => row.classList.contains('search-match-row')).map((row) => row.dataset.rowId),
            badges: rowElements().filter((row) => row.querySelector('[data-col-id="match"]')?.textContent.includes('1'))
              .map((row) => row.dataset.rowId),
            searchCount: document.querySelector('#searchCount').textContent,
            keywordCount: document.querySelector('.search-kw-count').textContent,
            nextDisabled: document.querySelector('.search-kw-nav[data-search-direction="1"]').disabled,
            counter: document.querySelector('#counter').textContent,
            inputKept: document.querySelector('.search-keyword-input').__kept === true,
            emptyStateShown: document.getElementById('empty-state-msg')?.style.display !== 'none' &&
              !!document.getElementById('empty-state-msg'),
          });

          emit('/v1/items');
          emit('/v1/needle-path');
          emit('/site.css');
          await frames();
          document.querySelector('#searchToggleBtn').click();
          const input = document.querySelector('.search-keyword-input');
          input.focus();
          input.value = 'needle';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          await settle(600);
          const searched = snapshot();

          markRows();
          emit('/v1/needle-two');
          emit('/v1/other');
          await frames();
          const streamed = snapshot();

          markRows();
          await release('/v1/items', 'a needle in the body');
          await release('/site.css', 'nothing to see');
          await release('/v1/needle-path', 'matched by its path already');
          await release('/v1/needle-two', 'matched by its path already');
          await frames(4);
          const lateBodies = snapshot();
          const focusKept = document.activeElement === document.querySelector('.search-keyword-input');

          const toggle = document.querySelector('#searchMatchesOnlyToggle');
          toggle.checked = true;
          toggle.dispatchEvent(new Event('change', { bubbles: true }));
          await frames();
          markRows();
          emit('/v1/needle-three');
          emit('/x/other');
          await frames();
          const matchesOnlyStream = snapshot();

          markRows();
          await release('/v1/needle-three', 'matched by its path already');
          await release('/x/other', 'needle arrives late');
          await frames(4);
          const shownLate = snapshot();

          markRows();
          await release('/v1/other', 'still nothing');
          await frames(4);
          const unchangedLate = snapshot();
          return { searched, streamed, lateBodies, focusKept, matchesOnlyStream, shownLate, unchangedLate };
        })()`,
        true,
      );

      expect(result.searched).toMatchObject({
        rows: ['1', '2', '3'], matched: ['2'], searchCount: '1 match', keywordCount: '0/1',
        nextDisabled: false,
      });
      // Streamed rows are appended next to the rows already painted, and the
      // keyword row keeps its input while its count follows.
      expect(result.streamed).toMatchObject({
        rows: ['1', '2', '3', '4', '5'], kept: ['1', '2', '3'], matched: ['2', '4'],
        searchCount: '2 matches', keywordCount: '0/2', inputKept: true,
      });
      expect(result.streamed.badges).toEqual(['2', '4']);
      // A late body that adds a match repaints its own row; a body that
      // matches nothing leaves every row element in place.
      expect(result.lateBodies).toMatchObject({
        rows: ['1', '2', '3', '4', '5'], kept: ['2', '3', '4', '5'], matched: ['1', '2', '4'],
        searchCount: '3 matches', keywordCount: '0/3', inputKept: true,
      });
      expect(result.focusKept).toBe(true);
      // Matches only shows only the streamed rows that match.
      expect(result.matchesOnlyStream).toMatchObject({
        rows: ['1', '2', '4', '6'], kept: ['1', '2', '4'], matched: ['1', '2', '4', '6'],
        searchCount: '4 matches', keywordCount: '0/4', counter: '4 / 7 requests · matches only',
        emptyStateShown: false,
      });
      // A late body that makes a hidden row match brings it into view.
      expect(result.shownLate).toMatchObject({
        rows: ['1', '2', '4', '6', '7'], matched: ['1', '2', '4', '6', '7'],
        searchCount: '5 matches', keywordCount: '0/5', counter: '5 / 7 requests · matches only',
      });
      expect(result.unchangedLate).toMatchObject({
        rows: ['1', '2', '4', '6', '7'], kept: ['1', '2', '4', '6', '7'], searchCount: '5 matches',
      });
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'auto-scroll follows live requests after Clear and Undo until the reader scrolls upward',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      width: 1280,
      height: 480,
      initScript: `(() => {
        const chromeApi = globalThis.chrome || {};
        chromeApi.storage = {
          local: { get(_keys, callback) { callback({}); }, set(_value, callback) { if (callback) callback(); } },
        };
        chromeApi.runtime = { lastError: null, getManifest() { return { version: '1.6.0' }; } };
        chromeApi.devtools = {
          network: {
            onRequestFinished: { addListener(listener) { globalThis.__networkPlusLiveListener = listener; } },
            onNavigated: { addListener(listener) { globalThis.__networkPlusNavigatedListener = listener; } },
          },
          panels: { openResource() {} },
        };
        globalThis.chrome = chromeApi;
      })();`,
    });
    try {
      await waitForLiveNetworkListener(page.cdp);
      const result = await evaluate(
        page.cdp,
        `(async () => {
          const settle = async () => {
            await new Promise((resolve) => requestAnimationFrame(resolve));
            await new Promise((resolve) => requestAnimationFrame(resolve));
          };
          const tableWrap = document.querySelector('#tableWrap');
          const emitRange = (start, count) => {
            for (let id = start; id < start + count; id += 1) {
              globalThis.__networkPlusLiveListener({
                startedDateTime: new Date(1704067200000 + id).toISOString(),
                time: 10,
                request: {
                  method: 'GET',
                  url: 'https://' + (id % 2 === 0 ? 'assets' : 'api') + '.example.test/live/' + id,
                  headers: [],
                },
                response: {
                  status: 200, statusText: 'OK', httpVersion: 'HTTP/2', headers: [],
                  bodySize: 0, content: { size: 0, mimeType: 'text/plain' },
                },
                timings: { wait: 10 },
                getContent(callback) { callback('', ''); },
              });
            }
          };
          const snapshot = () => ({
            rows: document.querySelectorAll('#tbody tr[data-row-id]').length,
            pressed: document.querySelector('#autoScrollBtn').getAttribute('aria-pressed'),
            atBottom: tableWrap.scrollTop + tableWrap.clientHeight >= tableWrap.scrollHeight - 2,
            scrollTop: tableWrap.scrollTop,
            undoAvailable: !document.querySelector('#undoClearBtn').hidden,
            lastRowId: document.querySelector('#tbody tr[data-row-id]:last-child')?.dataset.rowId || null,
          });

          emitRange(1, 60);
          await settle();
          const initial = snapshot();
          document.querySelector('#clearBtn').click();
          await settle();
          const afterClear = snapshot();
          globalThis.__networkPlusNavigatedListener();
          emitRange(61, 60);
          await settle();
          const afterClearLive = snapshot();
          document.querySelector('#undoClearBtn').click();
          await settle();
          const afterUndo = snapshot();
          emitRange(121, 10);
          await settle();
          const afterUndoLive = snapshot();
          tableWrap.querySelector('#tbody tr[data-row-id="130"]').dispatchEvent(
            new MouseEvent('contextmenu', { bubbles: true, clientX: 200, clientY: 200 }),
          );
          const onlyAssets = Array.from(document.querySelectorAll('#rowContextMenu .context-menu-item'))
            .find((item) => item.textContent === 'Only Domain assets.example.test');
          if (!onlyAssets) throw new Error('The row quick filter for the assets domain was not available.');
          onlyAssets.click();
          await settle();
          const afterFilter = snapshot();
          emitRange(131, 20);
          await settle();
          const afterMatchingLive = snapshot();
          tableWrap.scrollTop = Math.floor(tableWrap.scrollHeight / 2);
          await settle();
          const afterManualScroll = snapshot();
          emitRange(151, 10);
          await settle();
          const afterManualLive = snapshot();
          return {
            initial, afterClear, afterClearLive, afterUndo, afterUndoLive,
            afterFilter, afterMatchingLive, afterManualScroll, afterManualLive,
          };
        })()`,
        true,
      );

      expect(result.initial).toMatchObject({ rows: 60, pressed: 'true', atBottom: true });
      expect(result.initial.scrollTop).toBeGreaterThan(0);
      expect(result.afterClear).toMatchObject({ rows: 0, pressed: 'true', undoAvailable: true });
      expect(result.afterClearLive).toMatchObject({ rows: 60, pressed: 'true', atBottom: true });
      expect(result.afterClearLive.scrollTop).toBeGreaterThan(0);
      expect(result.afterUndo).toMatchObject({ rows: 120, pressed: 'true', atBottom: true });
      expect(result.afterUndoLive).toMatchObject({ rows: 130, pressed: 'true', atBottom: true });
      expect(result.afterFilter).toMatchObject({ rows: 65, pressed: 'true', atBottom: true });
      expect(result.afterMatchingLive).toMatchObject({
        rows: 75,
        lastRowId: '150',
        pressed: 'true',
        atBottom: true,
      });
      expect(result.afterManualScroll).toMatchObject({ pressed: 'false', atBottom: false });
      expect(result.afterManualLive).toMatchObject({
        rows: 80,
        pressed: 'false',
        atBottom: false,
        lastRowId: '160',
        scrollTop: result.afterManualScroll.scrollTop,
      });
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'auto-scroll keeps following after the list grows below the reader without a scroll',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      width: 1280,
      height: 480,
      initScript: `(() => {
        const chromeApi = globalThis.chrome || {};
        chromeApi.storage = {
          local: { get(_keys, callback) { callback({}); }, set(_value, callback) { if (callback) callback(); } },
        };
        chromeApi.runtime = { lastError: null, getManifest() { return { version: '1.6.0' }; } };
        chromeApi.devtools = {
          network: {
            onRequestFinished: { addListener(listener) { globalThis.__networkPlusLiveListener = listener; } },
            onNavigated: { addListener(listener) { globalThis.__networkPlusNavigatedListener = listener; } },
          },
          panels: { openResource() {} },
        };
        globalThis.chrome = chromeApi;
      })();`,
    });
    try {
      await waitForLiveNetworkListener(page.cdp);
      const result = await evaluate(
        page.cdp,
        `(async () => {
          const settle = async () => {
            await new Promise((resolve) => requestAnimationFrame(resolve));
            await new Promise((resolve) => requestAnimationFrame(resolve));
          };
          const tableWrap = document.querySelector('#tableWrap');
          const emitRange = (start, count) => {
            for (let id = start; id < start + count; id += 1) {
              globalThis.__networkPlusLiveListener({
                startedDateTime: new Date(1704067200000 + id).toISOString(),
                time: 10,
                request: { method: 'GET', url: 'https://api.example.test/grow/' + id, headers: [] },
                response: {
                  status: 200, statusText: 'OK', httpVersion: 'HTTP/2', headers: [],
                  bodySize: 0, content: { size: 0, mimeType: 'text/plain' },
                },
                timings: { wait: 10 },
                getContent(callback) { callback('', ''); },
              });
            }
          };
          const snapshot = () => ({
            pressed: document.querySelector('#autoScrollBtn').getAttribute('aria-pressed'),
            atBottom: tableWrap.scrollTop + tableWrap.clientHeight >= tableWrap.scrollHeight - 2,
            lastRowVisible: (() => {
              const last = document.querySelector('#tbody tr[data-row-id]:last-child');
              if (!last) return false;
              const rowRect = last.getBoundingClientRect();
              const wrapRect = tableWrap.getBoundingClientRect();
              return rowRect.bottom <= wrapRect.bottom + 1 && rowRect.top >= wrapRect.top;
            })(),
          });

          emitRange(1, 40);
          await settle();
          const following = snapshot();
          // Rows that grow taller extend the list below the reader without a
          // scroll event, as rows added in place or a layout change do.
          const taller = document.createElement('style');
          taller.textContent = '#tbody tr[data-row-id] td { height: 48px; }';
          document.head.append(taller);
          await settle();
          const grown = snapshot();
          emitRange(41, 3);
          await settle();
          const afterLive = snapshot();
          return { following, grown, afterLive };
        })()`,
        true,
      );

      expect(result.following).toEqual({ pressed: 'true', atBottom: true, lastRowVisible: true });
      // The reader did not scroll: Auto-scroll stays on with the list short of its end.
      expect(result.grown).toMatchObject({ pressed: 'true', atBottom: false });
      expect(result.afterLive).toEqual({ pressed: 'true', atBottom: true, lastRowVisible: true });
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'same-frame live bursts batch retention cleanup and prefetch only retained rows',
  async () => {
    const fixtureDirectory = createInstrumentedPanelFixture();
    const instrumentedPanelUrl = pathToFileURL(path.join(fixtureDirectory, 'panel.html')).href;
    const { browserProcess, profileDirectory, browserWebSocketUrl } = await startPanelBrowser(
      'network-plus-live-retention-',
    );

    let cdp;
    try {
      const panelTarget = await findPanelTarget(browserWebSocketUrl);
      cdp = await connectCdp(panelTarget.webSocketDebuggerUrl);
      await cdp.send('Runtime.enable');
      await cdp.send('Page.enable');
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1280,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
        source: `(() => {
          const chromeApi = globalThis.chrome || {};
          chromeApi.storage = {
            local: {
              get(_keys, callback) {
                callback({});
              },
              set(_value, callback) {
                if (callback) callback();
              },
            },
          };
          chromeApi.runtime = {
            lastError: null,
            getManifest() {
              return { version: '1.6.0' };
            },
          };
          chromeApi.devtools = {
            network: {
              onRequestFinished: {
                addListener(listener) {
                  globalThis.__networkPlusLiveListener = listener;
                },
              },
            },
            panels: {
              openResource() {},
            },
          };
          globalThis.chrome = chromeApi;
          globalThis.__networkPlusPrefetchStarted = [];
        })();`,
      });
      await cdp.send('Page.reload', { ignoreCache: true });
      await waitForLiveNetworkListener(cdp);

      const boundaryResult = await evaluate(
        cdp,
        `(async () => {
          const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));
          const settleFrames = async () => {
            await nextFrame();
            await nextFrame();
          };
          const makeRequest = (sourceId) => ({
            startedDateTime: new Date(1704067200000 + sourceId).toISOString(),
            time: 10,
            request: {
              method: 'GET',
              url: 'https://example.test/boundary/' + sourceId,
              headers: [],
            },
            response: {
              status: 200,
              statusText: 'OK',
              httpVersion: 'HTTP/2',
              headers: [],
              bodySize: 42,
              content: { size: 42, mimeType: 'text/plain' },
            },
            timings: { wait: 10 },
            getContent(callback) {
              callback('', '');
            },
          });
          const emitRange = (start, count) => {
            for (let offset = 0; offset < count; offset += 1) {
              window.__networkPlusLiveListener(makeRequest(start + offset));
            }
          };
          const captureGrid = () => {
            const tbody = document.querySelector('#tbody');
            const renderedRows = Array.from(tbody.querySelectorAll('tr[data-row-id]'));
            return {
              rowCount: renderedRows.length,
              rowIds: renderedRows.map((row) => Number(row.dataset.rowId)),
              counter: document.querySelector('#counter').textContent,
              totalSize: document.querySelector('#totalSize').textContent,
              successCount: document.querySelector('[data-status-facet="2xx"] .analysis-count').textContent,
              tabStopIds: Array.from(tbody.querySelectorAll('tr[tabindex="0"]')).map(
                (row) => row.dataset.rowId,
              ),
            };
          };

          emitRange(1, 1);
          document.querySelector('#exportHarBtn').click();
          document.querySelector('#dataSafetyCancelBtn').click();
          await settleFrames();
          const exportBoundary = captureGrid();

          emitRange(2, 1);
          document.querySelector('#settingsBtn').click();
          document.querySelector('#retentionUnlimited').checked = false;
          document.querySelector('#retentionLimit').value = '99';
          document.querySelector('#retentionSaveBtn').click();
          await settleFrames();
          const invalidRetentionBoundary = captureGrid();
          document.querySelector('#settingsCloseBtn').click();

          document.querySelector('#settingsBtn').click();
          // Retention is unlimited out of the box, and the rejected 99 restored
          // that default, so this scenario has to opt back into a bound.
          document.querySelector('#retentionUnlimited').checked = false;
          document.querySelector('#retentionLimit').value = '100';
          document.querySelector('#retentionSaveBtn').click();
          await settleFrames();
          emitRange(3, 98);
          await settleFrames();
          document.querySelector('#clearBtn').click();
          const undoButton = document.querySelector('#undoClearBtn');
          const undoWasAvailable = !undoButton.hidden && !undoButton.disabled;
          emitRange(101, 100);
          undoButton.click();
          await settleFrames();

          return {
            exportBoundary,
            invalidRetentionBoundary,
            undoBoundary: {
              ...captureGrid(),
              undoWasAvailable,
            },
          };
        })()`,
        true,
      );
      await evaluate(cdp, 'localStorage.clear()');
      const visiblePanelUrl =
        pathToFileURL(path.join(repositoryRoot, 'panel.html')).href + '?scenario=visible-burst';
      await cdp.send('Page.navigate', { url: visiblePanelUrl });
      await waitForLiveNetworkListener(cdp, visiblePanelUrl);

      const result = await evaluate(
        cdp,
        `(async () => {
          const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));
          const settleFrames = async () => {
            await nextFrame();
            await nextFrame();
          };
          const makeRequest = (sourceId) => ({
            startedDateTime: new Date(1704067200000 + sourceId).toISOString(),
            time: 10,
            request: {
              method: 'GET',
              url: 'https://example.test/live/' + sourceId,
              headers: [],
            },
            response: {
              status: 200,
              statusText: 'OK',
              httpVersion: 'HTTP/2',
              headers: [],
              bodySize: 0,
              content: { size: 0, mimeType: 'text/plain' },
            },
            timings: { wait: 10 },
            getContent(callback) {
              window.__networkPlusPrefetchStarted.push(sourceId);
              callback('', '');
            },
          });
          const emitRange = (start, count) => {
            for (let offset = 0; offset < count; offset += 1) {
              window.__networkPlusLiveListener(makeRequest(start + offset));
            }
          };

          // Pin the eviction boundary for this scenario instead of inheriting
          // DEFAULT_REQUEST_RETENTION_LIMIT, so the burst numbers below keep
          // exercising eviction when the shipped default changes.
          document.querySelector('#settingsBtn').click();
          document.querySelector('#retentionUnlimited').checked = false;
          document.querySelector('#retentionLimit').value = '5000';
          document.querySelector('#retentionSaveBtn').click();

          emitRange(1, 5000);
          await settleFrames();
          if (window.__networkPlusPrefetchStarted.length !== 5000) {
            throw new Error(
              'Initial prefetch did not settle: ' + window.__networkPlusPrefetchStarted.length + '/5000',
            );
          }

          const tbody = document.querySelector('#tbody');
          const tableWrap = document.querySelector('#tableWrap');
          // A list this long paints the rows near the viewport only.
          const scrollGrid = (top) => {
            tableWrap.scrollTop = top;
            tableWrap.dispatchEvent(new Event('scroll'));
          };
          const paintedIds = () =>
            Array.from(tbody.querySelectorAll('tr[data-row-id]'), (row) => Number(row.dataset.rowId));
          const listedCount = () => Number(document.querySelector('#grid').getAttribute('aria-rowcount')) - 1;
          scrollGrid(Math.floor(tableWrap.scrollHeight / 2));
          tbody.querySelector('tr[data-row-id="2500"]').click();
          // The first selection opens the details pane beside the list, which
          // narrows the list and re-plans its columns a frame later. Let that
          // render settle so the burst below is measured on its own.
          await settleFrames();
          await settleFrames();
          const focusRow = tbody.querySelector('tr[data-row-id="2500"]');
          focusRow.focus({ preventScroll: true });
          scrollGrid(Math.floor(tableWrap.scrollHeight / 2));
          const scrollTopBefore = tableWrap.scrollTop;
          window.__networkPlusFocusedRow = focusRow;
          window.__networkPlusPrefetchStarted = [];

          let cleanupQueries = 0;
          let mutationBatches = 0;
          const originalQuerySelectorAll = Element.prototype.querySelectorAll;
          Element.prototype.querySelectorAll = function (selector) {
            if (
              this === tbody &&
              selector === 'tr[data-row-id]' &&
              new Error().stack.includes('cleanupEvictedRowReferences')
            ) {
              cleanupQueries += 1;
            }
            return originalQuerySelectorAll.call(this, selector);
          };
          const observer = new MutationObserver((records) => {
            if (records.some((record) => record.type === 'childList')) mutationBatches += 1;
          });
          observer.observe(tbody, { childList: true });
          // Hold the commit and render fallback timers so this scenario
          // always measures a single frame and can verify the frame cancelled both.
          const heldFallbacks = new Map();
          const originalSetTimeout = window.setTimeout;
          const originalClearTimeout = window.clearTimeout;
          window.setTimeout = function (callback, delay, ...args) {
            const stack = new Error().stack;
            if (!stack.includes('armPendingLiveCommitTimer') && !stack.includes('scheduleCaptureRender')) {
              return originalSetTimeout.call(window, callback, delay, ...args);
            }
            const id = -(heldFallbacks.size + 1);
            heldFallbacks.set(id, { delay, cancelled: false });
            return id;
          };
          window.clearTimeout = function (id) {
            const held = heldFallbacks.get(id);
            if (held) {
              held.cancelled = true;
              return;
            }
            originalClearTimeout.call(window, id);
          };

          emitRange(5001, 100);
          await settleFrames();
          observer.disconnect();
          Element.prototype.querySelectorAll = originalQuerySelectorAll;
          window.setTimeout = originalSetTimeout;
          window.clearTimeout = originalClearTimeout;

          const renderedIds = paintedIds();
          const firstBurst = {
            cleanupQueries,
            mutationBatches,
            maxWaitFallbacks: Array.from(heldFallbacks.values()),
            rowCount: listedCount(),
            paintedInOrder: renderedIds.every((id, index) => index === 0 || renderedIds[index - 1] < id),
            paintedCount: renderedIds.length,
            sameFocusedNode: tbody.querySelector('tr[data-row-id="2500"]') === window.__networkPlusFocusedRow,
            selectedRowId: tbody.querySelector('tr.selected')?.dataset.rowId || null,
            focusedRowId: document.activeElement?.closest?.('tr[data-row-id]')?.dataset.rowId || null,
            autoScrollPressed: document.querySelector('#autoScrollBtn')?.getAttribute('aria-pressed'),
            stayedAwayFromBottom:
              tableWrap.scrollTop + tableWrap.clientHeight < tableWrap.scrollHeight - 2,
            scrollTopBefore,
            scrollTopAfter: tableWrap.scrollTop,
            documentHasHorizontalOverflow:
              document.documentElement.scrollWidth > document.documentElement.clientWidth,
            documentHasVerticalOverflow:
              document.documentElement.scrollHeight > document.documentElement.clientHeight,
            prefetchedSourceIds: window.__networkPlusPrefetchStarted.slice(),
          };
          scrollGrid(0);
          firstBurst.firstRowId = paintedIds()[0];
          scrollGrid(tableWrap.scrollHeight);
          firstBurst.lastRowId = paintedIds().at(-1);

          document.querySelector('#settingsBtn').click();
          document.querySelector('#retentionUnlimited').checked = false;
          document.querySelector('#retentionLimit').value = '100';
          document.querySelector('#retentionSaveBtn').click();
          await settleFrames();
          document.querySelector('#clearBtn').click();
          window.__networkPlusPrefetchStarted = [];
          emitRange(10001, 200);
          await settleFrames();

          const boundedRows = Array.from(tbody.querySelectorAll('tr[data-row-id]'));
          return {
            firstBurst,
            transientBurst: {
              rowCount: boundedRows.length,
              firstRowId: Number(boundedRows[0]?.dataset.rowId),
              lastRowId: Number(boundedRows.at(-1)?.dataset.rowId),
              prefetchedSourceIds: window.__networkPlusPrefetchStarted.slice(),
            },
          };
        })()`,
        true,
      );

      await evaluate(cdp, 'localStorage.clear()');
      const highWaterPanelUrl = instrumentedPanelUrl + '?scenario=high-water';
      await cdp.send('Page.navigate', { url: highWaterPanelUrl });
      await waitForLiveNetworkListener(cdp, highWaterPanelUrl);
      await installControllableLiveScheduler(cdp);

      const highWaterResult = await evaluate(
        cdp,
        `(async () => {
          const state = window.__networkPlusState;
          const tbody = document.querySelector('#tbody');
          const makeRequest = (sourceId) => ({
            startedDateTime: new Date(1704067200000 + sourceId).toISOString(),
            time: 10,
            request: {
              method: 'GET',
              url: 'https://example.test/high-water/' + sourceId,
              headers: [],
            },
            response: {
              status: 200,
              statusText: 'OK',
              httpVersion: 'HTTP/2',
              headers: [],
              bodySize: 0,
              content: { size: 0, mimeType: 'text/plain' },
            },
            timings: { wait: 10 },
            getContent(callback) {
              window.__networkPlusPrefetchStarted.push(sourceId);
              callback('', '');
            },
          });
          const fallbackTimerCount = () =>
            window
              .__networkPlusSchedulerSnapshot()
              .timerDelays.filter((delay) => delay === 250).length;
          const emitRange = (start, count) => {
            let maxAwaitingCount = 0;
            let maxPendingCount = 0;
            for (let offset = 0; offset < count; offset += 1) {
              window.__networkPlusLiveListener(makeRequest(start + offset));
              maxAwaitingCount = Math.max(
                maxAwaitingCount,
                state.liveRowsAwaitingRender.length,
              );
              maxPendingCount = Math.max(maxPendingCount, state.pendingLiveRows.length);
            }
            return { maxAwaitingCount, maxPendingCount };
          };
          let cleanupQueries = 0;
          const originalQuerySelectorAll = Element.prototype.querySelectorAll;
          Element.prototype.querySelectorAll = function (selector) {
            if (
              this === tbody &&
              selector === 'tr[data-row-id]' &&
              new Error().stack.includes('cleanupEvictedRowReferences')
            ) {
              cleanupQueries += 1;
            }
            return originalQuerySelectorAll.call(this, selector);
          };

          // Pin the bounded limit for this scenario instead of inheriting
          // DEFAULT_REQUEST_RETENTION_LIMIT, so the 20,000-row high-water burst
          // keeps crossing the eviction boundary when the shipped default moves.
          state.retention.requestLimit = 5000;
          state.retention.unlimited = false;

          const limitedHighWater = emitRange(1, 20000);
          const limitedScheduler = window.__networkPlusSchedulerSnapshot();
          const beforeFrame = {
            awaitingCount: state.liveRowsAwaitingRender.length,
            awaitingMatchesRows: state.liveRowsAwaitingRender.every(
              (row, index) => row === state.rows[index],
            ),
            cleanupQueries,
            evictedRequests: state.retention.evictedRequests,
            fallbackArms: limitedScheduler.timerArmCounts['250'] || 0,
            fallbackCancels: limitedScheduler.timerCancelCounts['250'] || 0,
            fallbackTimerCount: fallbackTimerCount(),
            firstRetainedId: state.rows[0]?.id || null,
            frameCount: limitedScheduler.frameCount,
            lastRetainedId: state.rows.at(-1)?.id || null,
            liveMutationCount: window.__networkPlusLiveMutationCount || 0,
            maxAwaitingCount: limitedHighWater.maxAwaitingCount,
            maxPendingCount: limitedHighWater.maxPendingCount,
            pendingCount: state.pendingLiveRows.length,
            retainedCount: state.rows.length,
            renderedCount: tbody.querySelectorAll('tr[data-row-id]').length,
          };

          const frameRan = await window.__networkPlusRunNextFrame();
          await Promise.resolve();
          await Promise.resolve();
          const renderedRows = Array.from(tbody.querySelectorAll('tr[data-row-id]'));
          const afterFrame = {
            awaitingCount: state.liveRowsAwaitingRender.length,
            firstRenderedId: Number(renderedRows[0]?.dataset.rowId),
            frameRan,
            lastRenderedId: Number(renderedRows.at(-1)?.dataset.rowId),
            liveMutationCount: window.__networkPlusLiveMutationCount || 0,
            pendingCount: state.pendingLiveRows.length,
            listedCount: Number(document.querySelector('#grid').getAttribute('aria-rowcount')) - 1,
            retainedCount: state.rows.length,
          };

          state.retention.unlimited = true;
          const unlimitedHighWater = emitRange(20001, 10000);
          const unlimitedScheduler = window.__networkPlusSchedulerSnapshot();
          const unlimited = {
            awaitingCount: state.liveRowsAwaitingRender.length,
            awaitingMatchesRows: state.liveRowsAwaitingRender.every(
              (row, index) => row === state.rows[index + 5000],
            ),
            evictedRequests: state.retention.evictedRequests,
            fallbackArms: unlimitedScheduler.timerArmCounts['250'] || 0,
            fallbackCancels: unlimitedScheduler.timerCancelCounts['250'] || 0,
            fallbackTimerCount: fallbackTimerCount(),
            firstRetainedId: state.rows[0]?.id || null,
            frameCount: unlimitedScheduler.frameCount,
            lastRetainedId: state.rows.at(-1)?.id || null,
            liveMutationCount: window.__networkPlusLiveMutationCount || 0,
            maxAwaitingCount: unlimitedHighWater.maxAwaitingCount,
            maxPendingCount: unlimitedHighWater.maxPendingCount,
            pendingCount: state.pendingLiveRows.length,
            retainedCount: state.rows.length,
          };
          Element.prototype.querySelectorAll = originalQuerySelectorAll;
          return { afterFrame, beforeFrame, unlimited };
        })()`,
        true,
      );

      await evaluate(cdp, 'localStorage.clear()');
      const maxWaitPanelUrl = instrumentedPanelUrl + '?scenario=max-wait';
      await cdp.send('Page.navigate', { url: maxWaitPanelUrl });
      await waitForLiveNetworkListener(cdp, maxWaitPanelUrl);
      await installControllableLiveScheduler(cdp);
      await evaluate(cdp, "Object.defineProperty(document, 'hidden', { configurable: true, value: true }); true");

      const suspendedFrameResult = await evaluate(
        cdp,
        `(async () => {
          const state = window.__networkPlusState;
          const makeRequest = (sourceId) => ({
            startedDateTime: new Date(1704067200000 + sourceId).toISOString(),
            time: 10,
            request: {
              method: 'GET',
              url: 'https://example.test/suspended/' + sourceId,
              headers: [],
            },
            response: {
              status: 200,
              statusText: 'OK',
              httpVersion: 'HTTP/2',
              headers: [],
              bodySize: 0,
              content: { size: 0, mimeType: 'text/plain' },
            },
            timings: { wait: 10 },
            getContent(callback) {
              window.__networkPlusPrefetchStarted.push(sourceId);
              callback('', '');
            },
          });
          const emitRange = (start, count) => {
            for (let offset = 0; offset < count; offset += 1) {
              window.__networkPlusLiveListener(makeRequest(start + offset));
            }
          };
          const fallbackTimerCount = () =>
            window
              .__networkPlusSchedulerSnapshot()
              .timerDelays.filter((delay) => delay === 250).length;
          const waitForPrefetch = async () => {
            await state.automaticResponsePrefetchScheduler.whenIdle();
            await Promise.resolve();
          };
          const captureBoundedState = () => ({
            awaitingIds: state.liveRowsAwaitingRender.map((row) => row.id),
            awaitingMatchesRows: state.liveRowsAwaitingRender.every(
              (row, index) => row === state.rows[index],
            ),
            pendingCount: state.pendingLiveRows.length,
            rowIds: state.rows.map((row) => row.id),
          });

          document.querySelector('#settingsBtn').click();
          document.querySelector('#retentionUnlimited').checked = false;
          document.querySelector('#retentionLimit').value = '100';
          document.querySelector('#retentionSaveBtn').click();

          emitRange(1, 150);
          const firstPendingRows = state.pendingLiveRows.slice();
          const beforeFallback = {
            awaitingCount: state.liveRowsAwaitingRender.length,
            fallbackTimerCount: fallbackTimerCount(),
            frameCount: window.__networkPlusSchedulerSnapshot().frameCount,
            liveMutationCount: window.__networkPlusLiveMutationCount || 0,
            pendingCount: state.pendingLiveRows.length,
            rowCount: state.rows.length,
          };
          let firstCleanupQueries = 0;
          const tbody = document.querySelector('#tbody');
          const originalQuerySelectorAll = Element.prototype.querySelectorAll;
          Element.prototype.querySelectorAll = function (selector) {
            if (
              this === tbody &&
              selector === 'tr[data-row-id]' &&
              new Error().stack.includes('cleanupEvictedRowReferences')
            ) {
              firstCleanupQueries += 1;
            }
            return originalQuerySelectorAll.call(this, selector);
          };
          await window.__networkPlusAdvanceTime(250);
          await waitForPrefetch();
          Element.prototype.querySelectorAll = originalQuerySelectorAll;
          const firstFallback = {
            ...captureBoundedState(),
            cleanupQueries: firstCleanupQueries,
            disposedTransientRows: firstPendingRows
              .slice(0, 50)
              .every((row) => row._retentionDisposed === true && row._reqObj === null),
            liveMutationCount: window.__networkPlusLiveMutationCount || 0,
            prefetchedSourceIds: window.__networkPlusPrefetchStarted.slice(),
            retainedIncomingIdentity: state.rows.every(
              (row, index) => row === firstPendingRows[index + 50],
            ),
          };

          window.__networkPlusPrefetchStarted = [];
          emitRange(151, 80);
          await window.__networkPlusAdvanceTime(250);
          await waitForPrefetch();
          const secondFallback = {
            ...captureBoundedState(),
            liveMutationCount: window.__networkPlusLiveMutationCount || 0,
            prefetchedSourceIds: window.__networkPlusPrefetchStarted.slice(),
          };

          window.__networkPlusPrefetchStarted = [];
          emitRange(231, 160);
          const thirdPendingRows = state.pendingLiveRows.slice();
          await window.__networkPlusAdvanceTime(250);
          await waitForPrefetch();
          const thirdFallback = {
            ...captureBoundedState(),
            disposedTransientRows: thirdPendingRows
              .slice(0, 60)
              .every((row) => row._retentionDisposed === true && row._reqObj === null),
            liveMutationCount: window.__networkPlusLiveMutationCount || 0,
            prefetchedSourceIds: window.__networkPlusPrefetchStarted.slice(),
            retainedIncomingIdentity: state.rows.every(
              (row, index) => row === thirdPendingRows[index + 60],
            ),
          };

          window.__networkPlusPrefetchStarted = [];
          let finalCleanupQueries = 0;
          let mutationBatches = 0;
          Element.prototype.querySelectorAll = function (selector) {
            if (
              this === tbody &&
              selector === 'tr[data-row-id]' &&
              new Error().stack.includes('cleanupEvictedRowReferences')
            ) {
              finalCleanupQueries += 1;
            }
            return originalQuerySelectorAll.call(this, selector);
          };
          const observer = new MutationObserver((records) => {
            if (records.some((record) => record.type === 'childList')) mutationBatches += 1;
          });
          observer.observe(tbody, { childList: true });
          emitRange(391, 30);
          const beforeDelayedFrame = {
            fallbackTimerCount: fallbackTimerCount(),
            frameCount: window.__networkPlusSchedulerSnapshot().frameCount,
            pendingCount: state.pendingLiveRows.length,
          };
          delete document.hidden;
          const frameRan = await window.__networkPlusRunNextFrame();
          await waitForPrefetch();
          await Promise.resolve();
          await Promise.resolve();
          observer.disconnect();
          Element.prototype.querySelectorAll = originalQuerySelectorAll;
          const renderedIds = Array.from(
            tbody.querySelectorAll('tr[data-row-id]'),
            (row) => Number(row.dataset.rowId),
          );
          const afterDelayedFrame = {
            ...captureBoundedState(),
            cleanupQueries: finalCleanupQueries,
            fallbackTimerCount: fallbackTimerCount(),
            frameCount: window.__networkPlusSchedulerSnapshot().frameCount,
            frameRan,
            liveMutationCount: window.__networkPlusLiveMutationCount || 0,
            mutationBatches,
            prefetchedSourceIds: window.__networkPlusPrefetchStarted.slice(),
            renderedIds,
            documentHasHorizontalOverflow:
              document.documentElement.scrollWidth > document.documentElement.clientWidth,
            documentHasVerticalOverflow:
              document.documentElement.scrollHeight > document.documentElement.clientHeight,
          };
          const prefetchCountBeforeCanceledFallback =
            window.__networkPlusPrefetchStarted.length;
          await window.__networkPlusAdvanceTime(250);
          await waitForPrefetch();
          const afterCanceledFallback = {
            awaitingCount: state.liveRowsAwaitingRender.length,
            liveMutationCount: window.__networkPlusLiveMutationCount || 0,
            pendingCount: state.pendingLiveRows.length,
            prefetchCount: window.__networkPlusPrefetchStarted.length,
            prefetchCountBeforeCanceledFallback,
            renderedIds: Array.from(
              tbody.querySelectorAll('tr[data-row-id]'),
              (row) => Number(row.dataset.rowId),
            ),
            rowIds: state.rows.map((row) => row.id),
          };

          return {
            afterCanceledFallback,
            afterDelayedFrame,
            beforeDelayedFrame,
            beforeFallback,
            firstFallback,
            secondFallback,
            thirdFallback,
          };
        })()`,
        true,
      );

      expect(boundaryResult.exportBoundary).toEqual(
        expect.objectContaining({
          rowCount: 1,
          rowIds: [1],
          counter: '1 requests',
          totalSize: '42 B',
          tabStopIds: ['1'],
        }),
      );
      expect(boundaryResult.exportBoundary.successCount).toBe('1');
      expect(boundaryResult.invalidRetentionBoundary).toEqual(
        expect.objectContaining({
          rowCount: 2,
          rowIds: [1, 2],
          counter: '2 requests',
          totalSize: '84 B',
          tabStopIds: ['1'],
        }),
      );
      expect(boundaryResult.invalidRetentionBoundary.successCount).toBe('2');
      expect(boundaryResult.undoBoundary).toEqual(
        expect.objectContaining({
          rowCount: 100,
          rowIds: Array.from({ length: 100 }, (_, index) => 101 + index),
          counter: '100 requests',
          tabStopIds: ['101'],
          undoWasAvailable: true,
        }),
      );
      expect(boundaryResult.undoBoundary.successCount).toBe('100');
      expect(result.firstBurst).toEqual(
        expect.objectContaining({
          cleanupQueries: 1,
          mutationBatches: 1,
          maxWaitFallbacks: [
            { delay: 250, cancelled: true },
            { delay: 300, cancelled: true },
          ],
          rowCount: 5000,
          paintedInOrder: true,
          firstRowId: 101,
          lastRowId: 5100,
          sameFocusedNode: true,
          selectedRowId: '2500',
          focusedRowId: '2500',
          autoScrollPressed: 'false',
          stayedAwayFromBottom: true,
          documentHasHorizontalOverflow: false,
          documentHasVerticalOverflow: false,
          prefetchedSourceIds: Array.from({ length: 100 }, (_, index) => 5001 + index),
        }),
      );
      expect(result.firstBurst.paintedCount).toBeLessThan(200);
      // The hundred evicted rows were above the reader, whose rows stay in place.
      expect(result.firstBurst.scrollTopAfter).toBeGreaterThan(0);
      expect(result.firstBurst.scrollTopAfter).toBeLessThan(result.firstBurst.scrollTopBefore);
      expect(result.transientBurst).toEqual({
        rowCount: 100,
        firstRowId: 5201,
        lastRowId: 5300,
        prefetchedSourceIds: Array.from({ length: 100 }, (_, index) => 10101 + index),
      });
      expect(highWaterResult.beforeFrame).toEqual({
        awaitingCount: 5000,
        awaitingMatchesRows: true,
        cleanupQueries: 3,
        evictedRequests: 15000,
        fallbackArms: 4,
        fallbackCancels: 4,
        fallbackTimerCount: 0,
        firstRetainedId: 15001,
        frameCount: 1,
        lastRetainedId: 20000,
        liveMutationCount: 4,
        maxAwaitingCount: 5000,
        maxPendingCount: 4999,
        pendingCount: 0,
        retainedCount: 5000,
        renderedCount: 0,
      });
      expect(highWaterResult.afterFrame).toEqual({
        awaitingCount: 0,
        firstRenderedId: 15001,
        frameRan: true,
        lastRenderedId: 20000,
        liveMutationCount: 4,
        pendingCount: 0,
        listedCount: 5000,
        retainedCount: 5000,
      });
      expect(highWaterResult.unlimited).toEqual({
        awaitingCount: 10000,
        awaitingMatchesRows: true,
        evictedRequests: 15000,
        fallbackArms: 6,
        fallbackCancels: 6,
        fallbackTimerCount: 0,
        firstRetainedId: 15001,
        frameCount: 1,
        lastRetainedId: 30000,
        liveMutationCount: 6,
        maxAwaitingCount: 10000,
        maxPendingCount: 4999,
        pendingCount: 0,
        retainedCount: 15000,
      });
      expect(suspendedFrameResult.beforeFallback).toEqual({
        awaitingCount: 0,
        fallbackTimerCount: 1,
        frameCount: 1,
        liveMutationCount: 0,
        pendingCount: 150,
        rowCount: 0,
      });
      expect(suspendedFrameResult.firstFallback).toEqual({
        awaitingIds: Array.from({ length: 100 }, (_, index) => 51 + index),
        awaitingMatchesRows: true,
        cleanupQueries: 1,
        disposedTransientRows: true,
        liveMutationCount: 1,
        pendingCount: 0,
        prefetchedSourceIds: Array.from({ length: 100 }, (_, index) => 51 + index),
        retainedIncomingIdentity: true,
        rowIds: Array.from({ length: 100 }, (_, index) => 51 + index),
      });
      expect(suspendedFrameResult.secondFallback).toEqual({
        awaitingIds: Array.from({ length: 100 }, (_, index) => 131 + index),
        awaitingMatchesRows: true,
        liveMutationCount: 2,
        pendingCount: 0,
        prefetchedSourceIds: Array.from({ length: 80 }, (_, index) => 151 + index),
        rowIds: Array.from({ length: 100 }, (_, index) => 131 + index),
      });
      expect(suspendedFrameResult.thirdFallback).toEqual({
        awaitingIds: Array.from({ length: 100 }, (_, index) => 291 + index),
        awaitingMatchesRows: true,
        disposedTransientRows: true,
        liveMutationCount: 3,
        pendingCount: 0,
        prefetchedSourceIds: Array.from({ length: 100 }, (_, index) => 291 + index),
        retainedIncomingIdentity: true,
        rowIds: Array.from({ length: 100 }, (_, index) => 291 + index),
      });
      expect(suspendedFrameResult.beforeDelayedFrame).toEqual({
        fallbackTimerCount: 1,
        frameCount: 1,
        pendingCount: 30,
      });
      expect(suspendedFrameResult.afterDelayedFrame).toEqual({
        awaitingIds: [],
        awaitingMatchesRows: true,
        cleanupQueries: 1,
        documentHasHorizontalOverflow: false,
        documentHasVerticalOverflow: false,
        fallbackTimerCount: 0,
        frameCount: 0,
        frameRan: true,
        liveMutationCount: 4,
        mutationBatches: 1,
        pendingCount: 0,
        prefetchedSourceIds: Array.from({ length: 30 }, (_, index) => 391 + index),
        renderedIds: Array.from({ length: 100 }, (_, index) => 321 + index),
        rowIds: Array.from({ length: 100 }, (_, index) => 321 + index),
      });
      expect(suspendedFrameResult.afterCanceledFallback).toEqual({
        awaitingCount: 0,
        liveMutationCount: 4,
        pendingCount: 0,
        prefetchCount: 30,
        prefetchCountBeforeCanceledFallback: 30,
        renderedIds: Array.from({ length: 100 }, (_, index) => 321 + index),
        rowIds: Array.from({ length: 100 }, (_, index) => 321 + index),
      });
    } finally {
      if (cdp) await cdp.close();
      await stopBrowser(browserProcess);
      removeProfileDirectory(profileDirectory);
      removeProfileDirectory(fixtureDirectory);
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'a binary response reaches the panes as a hex dump and a visible image, not mojibake',
  async () => {
    const { browserProcess, profileDirectory, browserWebSocketUrl } = await startPanelBrowser(
      'network-plus-binary-body-',
    );

    let cdp;
    try {
      const panelTarget = await findPanelTarget(browserWebSocketUrl);
      cdp = await connectCdp(panelTarget.webSocketDebuggerUrl);
      await cdp.send('Runtime.enable');
      await cdp.send('Page.enable');
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1280,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
        source: `(() => {
          const chromeApi = globalThis.chrome || {};
          chromeApi.storage = {
            local: {
              get(_keys, callback) {
                callback({});
              },
              set(_value, callback) {
                if (callback) callback();
              },
            },
          };
          chromeApi.runtime = {
            lastError: null,
            getManifest() {
              return { version: '1.6.0' };
            },
          };
          chromeApi.devtools = {
            network: {
              onRequestFinished: {
                addListener(listener) {
                  globalThis.__networkPlusLiveListener = listener;
                },
              },
            },
            panels: {
              openResource() {},
            },
          };
          globalThis.chrome = chromeApi;
        })();`,
      });
      await cdp.send('Page.reload', { ignoreCache: true });
      await waitForLiveNetworkListener(cdp);

      const observed = await evaluate(
        cdp,
        `(async () => {
          const settle = async () => {
            await new Promise((resolve) => requestAnimationFrame(resolve));
            await new Promise((resolve) => requestAnimationFrame(resolve));
            await new Promise((resolve) => setTimeout(resolve, 150));
          };
          // The 1x1 transparent GIF a cookie-sync endpoint returns, and a JSON
          // body alongside it to prove text bodies keep their existing path.
          const gif = 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
          const json = '{"ok":true}';
          const makeRequest = (sourceId, contentType, harMime, content, encoding) => ({
            startedDateTime: new Date(1704067200000 + sourceId).toISOString(),
            time: 12,
            request: { method: 'GET', url: 'https://binary.example.test/' + sourceId, headers: [] },
            response: {
              status: 200,
              statusText: 'OK',
              httpVersion: 'HTTP/2',
              headers: [{ name: 'content-type', value: contentType }],
              content: { size: 42, mimeType: harMime },
            },
            getContent(callback) {
              callback(content, encoding);
            },
          });
          const listener = globalThis.__networkPlusLiveListener;
          listener(makeRequest(1, 'image/gif', 'image/gif', gif, 'base64'));
          // A row whose recorded HAR type came back as x-unknown: before the
          // fix this fell through to "(no preview available)".
          listener(makeRequest(2, 'image/gif', 'x-unknown', gif, 'base64'));
          listener(makeRequest(3, 'application/json', 'application/json', json, ''));
          await settle();

          // Preview merged into Body: the image stage, the hex dump and the
          // notice that names the bytes are all in the one pane now.
          const read = async (rowId) => {
            document.querySelector('#tbody tr[data-row-id="' + rowId + '"]').click();
            await settle();
            document.querySelector('#res-tab-body').click();
            await settle();
            // The caption is written by the image's own load handler.
            for (let i = 0; i < 40; i++) {
              if (document.querySelector('#res-body .image-preview-caption')?.textContent?.includes('px')) break;
              await new Promise((resolve) => setTimeout(resolve, 25));
            }
            const body = document.querySelector('#res-body');
            const raw = document.querySelector('#res-raw');
            const image = body.querySelector('.image-preview-stage img');
            const stage = body.querySelector('.image-preview-stage');
            const imageBox = image ? image.getBoundingClientRect() : null;
            const stageBox = stage ? stage.getBoundingClientRect() : null;
            return {
              hasNotice: !!body.querySelector('.body-notice'),
              dump: body.querySelector('pre.hex-dump')?.textContent?.split('\\n')[0] || null,
              bodyText: body.textContent,
              rawText: raw.textContent,
              hasJsonTree: !!body.querySelector('.json-tree'),
              caption: body.querySelector('.image-preview-caption')?.textContent || null,
              renderedWidth: imageBox ? Math.round(imageBox.width) : 0,
              renderedHeight: imageBox ? Math.round(imageBox.height) : 0,
              stagePainted: !!stageBox && stageBox.width > 0 && stageBox.height > 0,
              // The renderer picker lives in the pane's one toolbar, not
              // between the toolbar and the content.
              viewButtons: Array.from(
                body.querySelectorAll('.pane-search-bar .body-view-btn'),
              ).map((button) => [button.textContent, button.getAttribute('aria-pressed')]),
              strayViewButtons: body.querySelectorAll(
                '.body-view-btn:not(.pane-search-bar .body-view-btn)',
              ).length,
              hasPreviewTab: !!document.querySelector('#res-tab-preview'),
              hasPreviewPane: !!document.querySelector('#res-preview'),
            };
          };
          return { gif: await read(1), unknownType: await read(2), json: await read(3) };
        })()`,
        true,
      );

      // U+FFFD is the decoder's "these bytes are not text" marker, and it is
      // exactly what the panes used to show. No pane may carry it any more.
      for (const [label, pane] of [
        ['gif body', observed.gif.bodyText],
        ['gif raw', observed.gif.rawText],
        ['x-unknown body', observed.unknownType.bodyText],
      ]) {
        expect({ label, hasReplacementCharacter: pane.includes('\uFFFD') }).toEqual({
          label,
          hasReplacementCharacter: false,
        });
      }

      // The tab and the pane Preview used are gone; Body answers for all of it.
      expect([observed.gif.hasPreviewTab, observed.gif.hasPreviewPane]).toEqual([false, false]);
      expect(observed.gif.hasNotice).toBe(true);
      expect(observed.gif.dump).toBe(
        '00000000  47 49 46 38 39 61 01 00  01 00 80 00 00 00 00 00  |GIF89a..........|',
      );
      expect(observed.gif.rawText).toContain('47 49 46 38 39 61');

      // A 1x1 transparent pixel at its intrinsic size is invisible; the fix is
      // only real if the pane actually paints something a reader can see —
      // and it is the Body pane that paints it, beside the bytes it decodes.
      expect(observed.gif.caption).toBe('image/gif · 1 × 1 px · 42 B · enlarged 48×');
      expect(observed.gif.renderedWidth).toBe(48);
      expect(observed.gif.renderedHeight).toBe(48);
      expect(observed.gif.stagePainted).toBe(true);

      // The header carries the type even when the recorded type does not.
      expect(observed.unknownType.caption).toBe('image/gif · 1 × 1 px · 42 B · enlarged 48×');
      expect(observed.unknownType.renderedWidth).toBe(48);

      // Text bodies keep the JSON tree they always had, and the flat view
      // Preview used to hold is now a picker in the same pane's toolbar.
      expect(observed.json.hasNotice).toBe(false);
      expect(observed.json.dump).toBeNull();
      expect(observed.json.hasJsonTree).toBe(true);
      expect(observed.json.viewButtons).toEqual([
        ['Tree', 'true'],
        ['Text', 'false'],
      ]);
      expect(observed.json.strayViewButtons).toBe(0);
      // A binary body has one renderer, so it is offered no choice.
      expect(observed.gif.viewButtons).toEqual([]);
    } finally {
      if (cdp) await cdp.close();
      await stopBrowser(browserProcess);
      removeProfileDirectory(profileDirectory);
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'the row menu stays bounded and hands out full copies without a dialog',
  async () => {
    const { browserProcess, profileDirectory, browserWebSocketUrl } = await startPanelBrowser(
      'network-plus-row-menu-',
    );

    let cdp;
    try {
      const panelTarget = await findPanelTarget(browserWebSocketUrl);
      cdp = await connectCdp(panelTarget.webSocketDebuggerUrl);
      await cdp.send('Runtime.enable');
      await cdp.send('Page.enable');
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1500,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
        source: `(() => {
          const chromeApi = globalThis.chrome || {};
          chromeApi.storage = {
            local: {
              get(_keys, callback) {
                callback({});
              },
              set(_value, callback) {
                if (callback) callback();
              },
            },
          };
          chromeApi.runtime = {
            lastError: null,
            getManifest() {
              return { version: '1.6.0' };
            },
          };
          chromeApi.devtools = {
            network: {
              onRequestFinished: {
                addListener(listener) {
                  globalThis.__networkPlusLiveListener = listener;
                },
              },
            },
            panels: {
              openResource() {},
            },
          };
          globalThis.chrome = chromeApi;
          globalThis.__networkPlusCopied = [];
          Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: {
              writeText(text) {
                globalThis.__networkPlusCopied.push(text);
                return Promise.resolve();
              },
            },
          });
        })();`,
      });
      await cdp.send('Page.reload', { ignoreCache: true });
      await waitForLiveNetworkListener(cdp);

      const observed = await evaluate(
        cdp,
        `(async () => {
          const settle = async () => {
            await new Promise((resolve) => requestAnimationFrame(resolve));
            await new Promise((resolve) => requestAnimationFrame(resolve));
            await new Promise((resolve) => setTimeout(resolve, 140));
          };
          // The shape that wrapped the menu across the viewport: an ad-tech
          // path whose query alone runs past a thousand characters.
          const noisyPath = '/vevent?an_audit=0&referrer=https%3A%2F%2Fwww.msn.test%2F' + 'x'.repeat(1200) + '&ft=3';
          globalThis.__networkPlusLiveListener({
            startedDateTime: new Date(1704067200000).toISOString(),
            time: 12,
            request: {
              method: 'POST',
              url: 'https://zks1-ib.msn.test' + noisyPath,
              headers: [{ name: 'authorization', value: 'Bearer row-menu-secret' }],
              postData: { mimeType: 'application/json', text: '{"a":1}' },
            },
            response: {
              status: 200,
              statusText: 'OK',
              httpVersion: 'HTTP/2',
              headers: [{ name: 'content-type', value: 'text/html' }],
              content: { size: 9, mimeType: 'text/html' },
            },
            getContent(callback) {
              callback('<p>hi</p>', '');
            },
          });
          await settle();

          const cell = document.querySelector('#tbody tr[data-row-id="1"] td[data-col-id="path"]');
          cell.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 120, clientY: 120 }));
          await settle();

          const menu = document.querySelector('.context-menu');
          const shownItems = () =>
            Array.from(menu.querySelectorAll('.context-menu-item')).filter((item) => !item.closest('[hidden]'));
          const measure = () => {
            const rect = menu.getBoundingClientRect();
            return { width: Math.round(rect.width), height: Math.round(rect.height), bottom: Math.round(rect.bottom) };
          };
          // Two disclosures now: sanitized first, full last. The full-copy
          // group is what this journey exercises.
          const disclosures = () => Array.from(menu.querySelectorAll('.context-menu-disclosure'));
          const toggle = disclosures().find((item) => item.textContent.includes('Copy full'));
          const fullCopyItems = () =>
            Array.from(
              menu.querySelectorAll('.context-menu-submenu[aria-label="Copy full (unsanitized)"] .context-menu-item'),
            );
          const tallestItem = () =>
            Math.max(...shownItems().map((item) => Math.round(item.getBoundingClientRect().height)));

          const collapsed = {
            box: measure(),
            itemCount: shownItems().length,
            tallestItem: tallestItem(),
            toggleLabel: toggle.textContent,
            expanded: toggle.getAttribute('aria-expanded'),
            firstItemLabel: shownItems()[0].textContent,
            disclosureLabels: disclosures().map((item) => item.textContent),
            disclosureOrder: disclosures().map((item) => shownItems().indexOf(item)),
            lastActionBeforeCopies: shownItems()[shownItems().indexOf(disclosures()[0]) - 1].textContent,
            filterLabels: shownItems()
              .filter((item) => /^(Only|Exclude) /.test(item.textContent))
              .map((item) => item.textContent),
            filterTitleLengths: shownItems()
              .filter((item) => /^(Only|Exclude) /.test(item.textContent))
              .map((item) => (item.title || '').length),
            // Arrow-key rotation must not visit what the reader cannot see.
            reachableByArrows: Array.from(menu.querySelectorAll('[role="menuitem"]')).filter(
              (item) => item.tabIndex !== -1 && !item.closest('[hidden]'),
            ).length,
          };

          toggle.click();
          await settle();
          const expanded = {
            box: measure(),
            toggleLabel: toggle.textContent,
            expanded: toggle.getAttribute('aria-expanded'),
            formats: fullCopyItems().map((item) => item.textContent),
            menuStillOpen: menu.classList.contains('show'),
          };

          fullCopyItems()
            .find((item) => item.textContent === 'Copy full cURL')
            .click();
          await settle();
          await new Promise((resolve) => setTimeout(resolve, 250));
          const copied = globalThis.__networkPlusCopied[0] || '';
          return {
            collapsed,
            expanded,
            afterCopy: {
              dialogOpened: document.querySelector('#dataSafetyDialog').open,
              copiedCount: globalThis.__networkPlusCopied.length,
              carriesTheRealToken: copied.includes('Bearer row-menu-secret'),
              redacted: copied.includes('[REDACTED]'),
            },
            viewport: { width: window.innerWidth, height: window.innerHeight },
          };
        })()`,
        true,
      );

      // The whole complaint in two numbers: the menu used to fill the screen.
      expect(observed.collapsed.box.width).toBeLessThanOrEqual(420);
      expect(observed.collapsed.box.bottom).toBeLessThanOrEqual(observed.viewport.height);
      // One line per entry — a wrapped label is what made it tall.
      expect(observed.collapsed.tallestItem).toBeLessThanOrEqual(34);

      // The rule is built from the path, not from per-request query state,
      // and the domain pair follows whichever cell was right-clicked.
      expect(observed.collapsed.filterLabels).toEqual([
        'Only Path /vevent',
        'Exclude Path /vevent',
        'Only Domain zks1-ib.msn.test',
        'Exclude Domain zks1-ib.msn.test',
      ]);
      // Filters lead the menu; the copy formats sit behind two disclosures at
      // the end, after the selection actions.
      expect(observed.collapsed.firstItemLabel).toBe('Only Path /vevent');
      expect(observed.collapsed.disclosureLabels).toEqual(['▸ Copy sanitized', '▸ Copy full (unsanitized)']);
      expect(observed.collapsed.disclosureOrder).toEqual([observed.collapsed.itemCount - 2, observed.collapsed.itemCount - 1]);
      expect(observed.collapsed.lastActionBeforeCopies).toBe('Select');

      // Collapsed by default, and its items are not arrow-key destinations.
      expect(observed.collapsed.toggleLabel).toBe('▸ Copy full (unsanitized)');
      expect(observed.collapsed.expanded).toBe('false');
      expect(observed.collapsed.reachableByArrows).toBe(observed.collapsed.itemCount + 6);

      expect(observed.expanded.toggleLabel).toBe('▾ Copy full (unsanitized)');
      expect(observed.expanded.expanded).toBe('true');
      expect(observed.expanded.menuStillOpen).toBe(true);
      expect(observed.expanded.formats).toEqual([
        'Copy full request summary',
        'Copy full URL',
        'Copy full cURL',
        'Copy full fetch',
        'Copy full PowerShell',
        'Copy full Markdown',
        'Copy full raw request',
        'Copy full request body',
      ]);
      // Expanding grows the menu but must not push it off the viewport.
      expect(observed.expanded.box.height).toBeGreaterThan(observed.collapsed.box.height);
      expect(observed.expanded.box.bottom).toBeLessThanOrEqual(observed.viewport.height);

      // No dialog, one copy, and it really is the unsanitized form.
      expect(observed.afterCopy).toEqual({
        dialogOpened: false,
        copiedCount: 1,
        carriesTheRealToken: true,
        redacted: false,
      });
    } finally {
      if (cdp) await cdp.close();
      await stopBrowser(browserProcess);
      removeProfileDirectory(profileDirectory);
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'live summary update preserves focused status chip identity and the pending click gesture',
  async () => {
    const page = await launchPanelPage({ executable: browserExecutable, width: 500, height: 800, initScript: LIVE_CAPTURE_INIT_SCRIPT });
    const { cdp } = page;
    const read = () => evaluate(cdp, `(() => {
      const button = document.querySelector('[data-status-facet="5xx"]');
      const rect = button.getBoundingClientRect();
      return {
        x: rect.left + rect.width / 2, y: rect.top + rect.height / 2,
        sameButton: window.__focusedStatusFacet === button,
        focused: document.activeElement === button,
        pressed: button.getAttribute('aria-pressed') === 'true',
        counts: Object.fromEntries([...document.querySelectorAll('[data-status-facet]')].map(button =>
          [button.dataset.statusFacet, Number(button.querySelector('.analysis-count').textContent)])),
        visible: [...document.querySelectorAll('#tbody tr[data-row-id]')].map(row => row.querySelector('[data-col-id="status"]').textContent),
        footerHasActions: !!document.querySelector('#statsSummary button'),
      };
    })()`);
    try {
      await waitForLiveNetworkListener(cdp);
      await evaluate(cdp, `(() => {
        window.__emitStatusFixture = (status) => window.__networkPlusLiveListener({
          startedDateTime: new Date().toISOString(), time: 25,
          request: { method: 'GET', url: 'https://example.test/status/' + status, headers: [] },
          response: { status, headers: [], content: { size: 0 } },
          getContent(callback) { callback('', ''); },
        });
        [200, 302, 404, 503, 101].forEach(window.__emitStatusFixture);
      })()`);
      await settleLayout(cdp);
      await evaluate(cdp, `(() => {
        window.__focusedStatusFacet = document.querySelector('[data-status-facet="5xx"]');
        window.__focusedStatusFacet.focus();
      })()`);
      const before = await read();
      expect(before.counts).toEqual({ all: 5, '2xx': 1, '3xx': 1, '4xx': 1, '5xx': 1, other: 1, pending: 0 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: before.x, y: before.y, button: 'left', clickCount: 1 });
      await evaluate(cdp, 'window.__emitStatusFixture(500)');
      await settleLayout(cdp);
      expect(await read()).toMatchObject({ sameButton: true, focused: true, pressed: false, counts: { '5xx': 2 } });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: before.x, y: before.y, button: 'left', clickCount: 1 });
      await settleLayout(cdp);
      expect(await read()).toMatchObject({ sameButton: true, focused: true, pressed: true, visible: ['503', '500'], footerHasActions: false });
      await evaluate(cdp, "document.querySelector('[data-status-facet=other]').click()");
      expect(await read()).toMatchObject({ visible: ['101'], counts: { all: 6, '5xx': 2, other: 1 } });
      await evaluate(cdp, "document.querySelector('[data-status-facet=other]').click()");
      expect((await read()).visible).toHaveLength(6);
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'details close control reclaims the workbench and row selection reopens it',
  async () => {
    const { browserProcess, profileDirectory, browserWebSocketUrl } = await startPanelBrowser(
      'network-plus-details-dom-',
    );

    let cdp;
    try {
      const panelTarget = await findPanelTarget(browserWebSocketUrl);
      cdp = await connectCdp(panelTarget.webSocketDebuggerUrl);
      await cdp.send('Runtime.enable');
      await cdp.send('Page.bringToFront');
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1280,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await waitForSampleCaptureAction(cdp);

      const initial = await evaluate(
        cdp,
        `(async () => {
          if (document.readyState === 'loading') {
            await new Promise((resolve) => window.addEventListener('DOMContentLoaded', resolve, { once: true }));
          }
          const sampleButton = Array.from(document.querySelectorAll('button')).find(
            (button) => button.textContent.trim() === 'Explore sample capture',
          );
          if (!sampleButton) throw new Error('Sample capture action was not found.');
          sampleButton.click();
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const closeButton = document.querySelector('#detailsCloseBtn');
          if (!closeButton) throw new Error('Details close control was not found.');
          const tbody = document.querySelector('#tbody');
          const selectedRow = tbody.querySelector('tr.selected');
          const spacer = document.createElement('tr');
          spacer.id = 'details-close-scroll-spacer';
          spacer.setAttribute('aria-hidden', 'true');
          const spacerCell = document.createElement('td');
          spacerCell.colSpan = 20;
          spacerCell.style.height = '1200px';
          spacer.appendChild(spacerCell);
          tbody.insertBefore(spacer, tbody.firstChild);
          document.querySelector('#tableWrap').scrollTop = 0;
          closeButton.focus();
          const tableRect = document.querySelector('#tableWrap').getBoundingClientRect();
          const selectedRect = selectedRow.getBoundingClientRect();
          return {
            closeLabel: closeButton.getAttribute('aria-label'),
            selectedRowId: selectedRow?.dataset.rowId || null,
            selectedRowInitiallyVisible:
              selectedRect.bottom > tableRect.top && selectedRect.top < tableRect.bottom,
          };
        })()`,
        true,
      );
      expect(initial.closeLabel).toBe('Close request details');
      expect(initial.selectedRowId).not.toBeNull();
      expect(initial.selectedRowInitiallyVisible).toBe(false);
      const initialAccessibilityTree = await cdp.send('Accessibility.getFullAXTree');
      expect(
        initialAccessibilityTree.nodes.some(
          (node) => node.role?.value === 'button' && node.name?.value === 'Close request details',
        ),
      ).toBe(true);

      await cdp.send('Input.dispatchKeyEvent', {
        type: 'keyDown',
        key: ' ',
        code: 'Space',
        text: ' ',
        unmodifiedText: ' ',
        windowsVirtualKeyCode: 32,
        nativeVirtualKeyCode: 32,
      });
      await cdp.send('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: ' ',
        code: 'Space',
        windowsVirtualKeyCode: 32,
        nativeVirtualKeyCode: 32,
      });
      await evaluate(
        cdp,
        'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
        true,
      );

      const wideCollapsed = await evaluate(
        cdp,
        `(() => {
          const content = document.querySelector('#content').getBoundingClientRect();
          const table = document.querySelector('#tableWrap').getBoundingClientRect();
          const focusedRow = document.activeElement?.closest?.('tr[data-row-id]');
          const focusedRect = focusedRow?.getBoundingClientRect();
          return {
            detailsHidden: document.querySelector('#details').hidden,
            detailsDisplay: getComputedStyle(document.querySelector('#details')).display,
            resizerHidden: document.querySelector('#resizer').hidden,
            resizerDisplay: getComputedStyle(document.querySelector('#resizer')).display,
            focusedRowId: focusedRow?.dataset.rowId || null,
            focusedRowVisible:
              !!focusedRect && focusedRect.bottom > table.top && focusedRect.top < table.bottom,
            contentWidth: Math.round(content.width),
            tableWidth: Math.round(table.width),
          };
        })()`,
      );
      expect(wideCollapsed).toEqual({
        detailsHidden: true,
        detailsDisplay: 'none',
        resizerHidden: true,
        resizerDisplay: 'none',
        focusedRowId: initial.selectedRowId,
        focusedRowVisible: true,
        contentWidth: 1280,
        tableWidth: 1280,
      });
      await expectFullAccessibilityTreeWithoutControl(cdp, 'Close request details');
      await evaluate(
        cdp,
        `(() => {
          document.querySelector('#details-close-scroll-spacer')?.remove();
        })()`,
      );

      const secondRowPoint = await evaluate(
        cdp,
        `(() => {
          const row = document.querySelectorAll('#tbody tr[data-row-id]')[1];
          if (!row) throw new Error('Second sample request was not found.');
          const rect = row.getBoundingClientRect();
          return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        })()`,
      );
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: secondRowPoint.x,
        y: secondRowPoint.y,
        button: 'left',
        clickCount: 1,
      });
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: secondRowPoint.x,
        y: secondRowPoint.y,
        button: 'left',
        clickCount: 1,
      });
      await evaluate(
        cdp,
        'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
        true,
      );

      const wideReopened = await evaluate(
        cdp,
        `(() => ({
          detailsHidden: document.querySelector('#details').hidden,
          resizerHidden: document.querySelector('#resizer').hidden,
          selectedRowId: document.querySelector('#tbody tr.selected')?.dataset.rowId || null,
          detailsTitle: document.querySelector('#detailsTitle')?.textContent || '',
        }))()`,
      );
      expect(wideReopened.detailsHidden).toBe(false);
      expect(wideReopened.resizerHidden).toBe(false);
      expect(wideReopened.selectedRowId).not.toBe(initial.selectedRowId);
      expect(wideReopened.detailsTitle).toBe('POST checkout.network-plus.test/v1/orders/preview');

      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 375,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await evaluate(
        cdp,
        `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))`,
        true,
      );
      await evaluate(
        cdp,
        `(() => {
          const closeButton = document.querySelector('#detailsCloseBtn');
          closeButton.focus();
        })()`,
      );
      await cdp.send('Input.dispatchKeyEvent', {
        type: 'keyDown',
        key: ' ',
        code: 'Space',
        text: ' ',
        unmodifiedText: ' ',
        windowsVirtualKeyCode: 32,
        nativeVirtualKeyCode: 32,
      });
      await cdp.send('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: ' ',
        code: 'Space',
        windowsVirtualKeyCode: 32,
        nativeVirtualKeyCode: 32,
      });
      await evaluate(
        cdp,
        'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
        true,
      );

      const narrowCollapsed = await evaluate(
        cdp,
        `(() => {
          const content = document.querySelector('#content').getBoundingClientRect();
          const table = document.querySelector('#tableWrap').getBoundingClientRect();
          return {
            detailsHidden: document.querySelector('#details').hidden,
            detailsDisplay: getComputedStyle(document.querySelector('#details')).display,
            resizerHidden: document.querySelector('#resizer').hidden,
            resizerDisplay: getComputedStyle(document.querySelector('#resizer')).display,
            documentOverflowX:
              document.documentElement.scrollWidth - document.documentElement.clientWidth,
            focusedRowId: document.activeElement?.closest?.('tr[data-row-id]')?.dataset.rowId || null,
            contentHeight: Math.round(content.height),
            tableHeight: Math.round(table.height),
          };
        })()`,
      );
      expect(narrowCollapsed.detailsHidden).toBe(true);
      expect(narrowCollapsed.detailsDisplay).toBe('none');
      expect(narrowCollapsed.resizerHidden).toBe(true);
      expect(narrowCollapsed.resizerDisplay).toBe('none');
      expect(narrowCollapsed.documentOverflowX).toBe(0);
      expect(narrowCollapsed.focusedRowId).toBe(wideReopened.selectedRowId);
      expect(narrowCollapsed.tableHeight).toBe(narrowCollapsed.contentHeight);

      // Closing the pane hides it but leaves the row selected — that is how
      // clicking the row reopens it. The language repaint gated on the
      // selection alone, and its first act is showDetailsPanel(), so
      // switching language pushed a pane the reader had just dismissed back
      // over the workbench. A closed pane stays closed through the switch.
      const closedAcrossLanguage = await evaluate(
        cdp,
        `(async () => {
          const details = document.querySelector('#details');
          const select = document.querySelector('#langSelect');
          const before = { detailsHidden: details.hidden, selectedRowId: document.querySelector('#tbody tr.selected')?.dataset.rowId || null };
          select.value = 'ja';
          select.dispatchEvent(new Event('change', { bubbles: true }));
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const afterJapanese = {
            lang: document.documentElement.lang,
            detailsHidden: details.hidden,
            resizerHidden: document.querySelector('#resizer').hidden,
            detailsDisplay: getComputedStyle(details).display,
            selectedRowId: document.querySelector('#tbody tr.selected')?.dataset.rowId || null,
          };
          select.value = 'en';
          select.dispatchEvent(new Event('change', { bubbles: true }));
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          return {
            before,
            afterJapanese,
            afterEnglish: { lang: document.documentElement.lang, detailsHidden: details.hidden },
          };
        })()`,
        true,
      );
      expect(closedAcrossLanguage.before).toEqual({ detailsHidden: true, selectedRowId: wideReopened.selectedRowId });
      // The switch really happened, so the pane staying shut is not the
      // result of nothing running.
      expect(closedAcrossLanguage.afterJapanese.lang).toBe('ja');
      expect(closedAcrossLanguage.afterJapanese.detailsHidden).toBe(true);
      expect(closedAcrossLanguage.afterJapanese.resizerHidden).toBe(true);
      expect(closedAcrossLanguage.afterJapanese.detailsDisplay).toBe('none');
      // The selection is untouched: the row is still the one a click reopens.
      expect(closedAcrossLanguage.afterJapanese.selectedRowId).toBe(wideReopened.selectedRowId);
      expect(closedAcrossLanguage.afterEnglish).toEqual({ lang: 'en', detailsHidden: true });

      const thirdRowPoint = await evaluate(
        cdp,
        `(() => {
          const row = document.querySelectorAll('#tbody tr[data-row-id]')[2];
          if (!row) throw new Error('Third sample request was not found.');
          const rect = row.getBoundingClientRect();
          return { x: Math.max(8, rect.left + 8), y: rect.top + rect.height / 2 };
        })()`,
      );
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: thirdRowPoint.x,
        y: thirdRowPoint.y,
        button: 'left',
        clickCount: 1,
      });
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: thirdRowPoint.x,
        y: thirdRowPoint.y,
        button: 'left',
        clickCount: 1,
      });
      await evaluate(
        cdp,
        'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
        true,
      );

      const narrowReopened = await evaluate(
        cdp,
        `(() => ({
          detailsHidden: document.querySelector('#details').hidden,
          resizerHidden: document.querySelector('#resizer').hidden,
          detailsTitle: document.querySelector('#detailsTitle')?.textContent || '',
          titlePathClipped: (() => {
            const pathEl = document.querySelector('#detailsTitle .details-title-path');
            return pathEl ? pathEl.scrollWidth > pathEl.clientWidth : null;
          })(),
          selectedRowId: document.querySelector('#tbody tr.selected')?.dataset.rowId || null,
        }))()`,
      );
      expect(narrowReopened.detailsHidden).toBe(false);
      expect(narrowReopened.resizerHidden).toBe(false);
      // At 375px the pathname is middle-ellipsised by measurement (font
      // metrics differ per platform), so the pin is the badge, the host, and
      // the file name's tail; the path span itself must never clip.
      expect(narrowReopened.detailsTitle).toMatch(/^GET static\.network-plus\.test\S*plus\.css$/);
      expect(narrowReopened.titlePathClipped).toBe(false);
      expect(narrowReopened.selectedRowId).not.toBe(wideReopened.selectedRowId);
    } finally {
      if (cdp) await cdp.close();
      await stopBrowser(browserProcess);
      removeProfileDirectory(profileDirectory);
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'narrow sample status disclosure preserves the evidence workspace and interaction state',
  async () => {
    const { browserProcess, profileDirectory, browserWebSocketUrl } = await startPanelBrowser(
      'network-plus-status-workspace-dom-',
    );

    let cdp;
    try {
      const panelTarget = await findPanelTarget(browserWebSocketUrl);
      cdp = await connectCdp(panelTarget.webSocketDebuggerUrl);
      await cdp.send('Runtime.enable');
      await cdp.send('Page.bringToFront');
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1280,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await waitForSampleCaptureAction(cdp);

      const initialState = await evaluate(
        cdp,
        `(async () => {
          if (document.readyState === 'loading') {
            await new Promise((resolve) => window.addEventListener('DOMContentLoaded', resolve, { once: true }));
          }
          document.querySelector('#webSocketOnlyBtn').click();
          const sampleButton = Array.from(document.querySelectorAll('button')).find(
            (button) => button.textContent.trim() === 'Explore sample capture',
          );
          if (!sampleButton) throw new Error('Sample capture action was not found.');
          sampleButton.click();
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

          document.querySelector('#res-tab-timing').click();
          document.querySelector('#searchToggleBtn').click();
          const searchInput = document.querySelector('.search-keyword-input');
          searchInput.value = '503';
          searchInput.dispatchEvent(new Event('input', { bubbles: true }));
          await new Promise((resolve) => setTimeout(resolve, 1400));

          return {
            activeResponseTabId: document.querySelector('#res-tab-bar [aria-selected="true"]')?.id || null,
            pauseDisabled: document.querySelector('#pauseBtn').disabled,
            webSocketFilterSuspended: document.querySelector('#webSocketOnlyBtn').disabled &&
              document.querySelector('#webSocketOnlyBtn').getAttribute('aria-pressed') === 'false',
            pauseLabel: document.querySelector('#pauseBtn').getAttribute('aria-label'),
            requestCount: document.querySelector('#counter').textContent,
            requestCountAnnouncement: document.querySelector('#requestCountStatus').textContent,
            searchPanelDisplay: getComputedStyle(document.querySelector('#searchPanel')).display,
            searchQuery: document.querySelector('.search-keyword-input')?.value || '',
            selectedRowId: document.querySelector('#tbody tr.selected')?.dataset.rowId || null,
            statusText: document.querySelector('#statusText').textContent,
          };
        })()`,
        true,
      );
      expect(initialState).toMatchObject({
        activeResponseTabId: 'res-tab-timing',
        pauseDisabled: true,
        webSocketFilterSuspended: true,
        requestCount: '3 requests · 1 matching',
        requestCountAnnouncement: '3 requests, 1 matching the search',
        searchPanelDisplay: 'block',
        searchQuery: '503',
      });
      expect(initialState.pauseLabel).toMatch(/local sample capture is active/i);
      expect(initialState.selectedRowId).not.toBeNull();
      expect(initialState.statusText).toMatch(/^Local sample capture: 3 synthetic requests loaded\./);

      const viewportMeasurements = [];
      for (const width of STATUS_WORKSPACE_VIEWPORT_WIDTHS) {
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width,
          height: 800,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await evaluate(
          cdp,
          'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
          true,
        );
        viewportMeasurements.push(
          await evaluate(
            cdp,
            `(() => {
              const statusbar = document.querySelector('.statusbar');
              const statusbarRect = statusbar.getBoundingClientRect();
              const immediateIds = [
                'sampleCaptureStatus',
                'sampleGuideBtn',
                'sampleExitBtn',
                'statusText',
                'counter',
              ];
              const immediate = immediateIds.map((id) => {
                const element = document.getElementById(id);
                const rect = element.getBoundingClientRect();
                const style = getComputedStyle(element);
                return {
                  id,
                  keyboardReachable:
                    element.tagName !== 'BUTTON' || (!element.disabled && element.tabIndex >= 0),
                  visible:
                    !element.hidden &&
                    style.display !== 'none' &&
                    rect.width > 0 &&
                    rect.height > 0 &&
                    rect.top >= statusbarRect.top &&
                    rect.bottom <= statusbarRect.bottom,
                };
              });
              const visibleActions = Array.from(statusbar.querySelectorAll('button'))
                .filter((button) => {
                  const rect = button.getBoundingClientRect();
                  const style = getComputedStyle(button);
                  return (
                    !button.hidden &&
                    style.display !== 'none' &&
                    style.visibility !== 'hidden' &&
                    rect.width > 0 &&
                    rect.height > 0
                  );
                })
                .map((button) => ({
                  id: button.id,
                  keyboardReachable: !button.disabled && button.tabIndex >= 0,
                  singleLine:
                    getComputedStyle(button).whiteSpace === 'nowrap' &&
                    button.scrollHeight <= button.clientHeight + 1,
                }));
              const disclosure = document.querySelector('#statusDetailsToggle');
              const details = document.querySelector('#statusDetails');
              return {
                width: innerWidth,
                documentOverflow:
                  document.documentElement.scrollWidth - document.documentElement.clientWidth,
                height: Math.round(statusbarRect.height),
                heightRatio: statusbarRect.height / innerHeight,
                immediate,
                visibleActions,
                disclosureExists: !!disclosure,
                disclosureDisplay: disclosure ? getComputedStyle(disclosure).display : null,
                detailsExists: !!details,
                detailsDisplay: details ? getComputedStyle(details).display : null,
                detailsHidden: details ? details.hidden : null,
              };
            })()`,
          ),
        );
      }

      const narrowMeasurements = viewportMeasurements.slice(0, -1);
      for (const measurement of viewportMeasurements) {
        expect(measurement.documentOverflow).toBe(0);
        expect(measurement.immediate.every((item) => item.visible)).toBe(true);
        expect(measurement.immediate.every((item) => item.keyboardReachable)).toBe(true);
        expect(measurement.visibleActions.length).toBeGreaterThan(0);
        expect(measurement.visibleActions.every((action) => action.singleLine)).toBe(true);
        expect(measurement.visibleActions.every((action) => action.keyboardReachable)).toBe(true);
      }
      for (const measurement of narrowMeasurements) {
        expect(measurement.height).toBeLessThanOrEqual(160);
        expect(measurement.heightRatio).toBeLessThanOrEqual(0.2);
        expect(measurement.disclosureExists).toBe(true);
        expect(measurement.disclosureDisplay).not.toBe('none');
        expect(measurement.detailsExists).toBe(true);
        expect(measurement.detailsHidden).toBe(true);
      }
      const wideMeasurement = viewportMeasurements.at(-1);
      expect(wideMeasurement).toMatchObject({
        width: 1280,
        disclosureExists: true,
        disclosureDisplay: 'none',
        detailsExists: true,
        detailsDisplay: 'contents',
        detailsHidden: false,
      });

      const safetyStatusMeasurements = [];
      for (const width of STATUS_WORKSPACE_VIEWPORT_WIDTHS.slice(0, -1)) {
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width,
          height: 800,
          deviceScaleFactor: 1,
          mobile: false,
        });
        safetyStatusMeasurements.push(
          await evaluate(
            cdp,
            `(async () => {
              const status = document.querySelector('#statusText');
              status.textContent = ${JSON.stringify(SAFETY_STATUS_MESSAGE)};
              await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
              const statusbarRect = document.querySelector('.statusbar').getBoundingClientRect();
              const statusRect = status.getBoundingClientRect();
              const style = getComputedStyle(status);
              return {
                width: innerWidth,
                documentOverflow:
                  document.documentElement.scrollWidth - document.documentElement.clientWidth,
                fullText: status.textContent,
                statusFits:
                  status.scrollWidth <= status.clientWidth + 1 &&
                  status.scrollHeight <= status.clientHeight + 1,
                statusInsideBar:
                  statusRect.top >= statusbarRect.top &&
                  statusRect.bottom <= statusbarRect.bottom,
                statusbarHeight: Math.round(statusbarRect.height),
                statusbarHeightRatio: statusbarRect.height / innerHeight,
                textOverflow: style.textOverflow,
                whiteSpace: style.whiteSpace,
              };
            })()`,
            true,
          ),
        );
      }
      for (const measurement of safetyStatusMeasurements) {
        expect(measurement).toMatchObject({
          documentOverflow: 0,
          fullText: SAFETY_STATUS_MESSAGE,
          statusFits: true,
          statusInsideBar: true,
          textOverflow: 'clip',
          whiteSpace: 'normal',
        });
        expect(measurement.statusbarHeight).toBeLessThanOrEqual(160);
        expect(measurement.statusbarHeightRatio).toBeLessThanOrEqual(0.2);
      }
      await evaluate(
        cdp,
        `(() => {
          document.querySelector('#statusText').textContent = ${JSON.stringify(initialState.statusText)};
        })()`,
      );
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1280,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await waitForStatusDetailsState(
        cdp,
        { detailsHidden: false, toggleHidden: true },
        'Wide breakpoint status-details visibility',
      );

      const reverseBreakpointBaseline = await evaluate(
        cdp,
        `(() => {
          document.querySelector('#filterBtn').focus({ preventScroll: true });
          return {
            activeResponseTabId:
              document.querySelector('#res-tab-bar [aria-selected="true"]')?.id || null,
            documentScrollLeft: document.scrollingElement.scrollLeft,
            documentScrollTop: document.scrollingElement.scrollTop,
            pauseDisabled: document.querySelector('#pauseBtn').disabled,
            pauseLabel: document.querySelector('#pauseBtn').getAttribute('aria-label'),
            searchPanelDisplay: getComputedStyle(document.querySelector('#searchPanel')).display,
            searchQuery: document.querySelector('.search-keyword-input')?.value || '',
            selectedRowId: document.querySelector('#tbody tr.selected')?.dataset.rowId || null,
            tableScrollLeft: document.querySelector('#tableWrap').scrollLeft,
            tableScrollTop: document.querySelector('#tableWrap').scrollTop,
          };
        })()`,
      );
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 375,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await waitForStatusDetailsState(
        cdp,
        {
          activeElementId: 'filterBtn',
          detailsHidden: true,
          expanded: 'false',
          toggleHidden: false,
        },
        'Narrow breakpoint does not steal toolbar focus',
      );
      const reverseNarrowState = await evaluate(
        cdp,
        `(() => ({
          activeResponseTabId:
            document.querySelector('#res-tab-bar [aria-selected="true"]')?.id || null,
          documentOverflow:
            document.documentElement.scrollWidth - document.documentElement.clientWidth,
          documentScrollLeft: document.scrollingElement.scrollLeft,
          documentScrollTop: document.scrollingElement.scrollTop,
          pauseDisabled: document.querySelector('#pauseBtn').disabled,
          pauseLabel: document.querySelector('#pauseBtn').getAttribute('aria-label'),
          searchPanelDisplay: getComputedStyle(document.querySelector('#searchPanel')).display,
          searchQuery: document.querySelector('.search-keyword-input')?.value || '',
          selectedRowId: document.querySelector('#tbody tr.selected')?.dataset.rowId || null,
          tableScrollLeft: document.querySelector('#tableWrap').scrollLeft,
          tableScrollTop: document.querySelector('#tableWrap').scrollTop,
        }))()`,
      );
      expect(reverseNarrowState).toEqual({
        ...reverseBreakpointBaseline,
        documentOverflow: 0,
      });
      await evaluate(cdp, "document.querySelector('#statusDetailsToggle').focus({ preventScroll: true })");
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1280,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await waitForStatusDetailsState(
        cdp,
        {
          activeElementId: 'sampleExitBtn',
          detailsHidden: false,
          expanded: 'false',
          toggleHidden: true,
        },
        'Wide breakpoint toggle focus transfer',
      );

      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 375,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await evaluate(
        cdp,
        'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
        true,
      );

      const collapsedState = await evaluate(
        cdp,
        `(() => {
          const details = document.querySelector('#statusDetails');
          return {
            detailsHidden: details.hidden,
            retentionText: document.querySelector('#retentionStatus').textContent,
            statusSummaryText: document.querySelector('.status-summary-accessible').textContent,
            totalSizeText: document.querySelector('#totalSize').textContent,
          };
        })()`,
      );
      const collapsedAccessibilityTree = await cdp.send('Accessibility.getFullAXTree');
      const collapsedAccessibleNames = collapsedAccessibilityTree.nodes.map((node) => node.name?.value).filter(Boolean);
      expect(
        collapsedAccessibilityTree.nodes.some(
          (node) => node.role?.value === 'button' && node.name?.value === 'More status',
        ),
      ).toBe(true);
      for (const immediateFact of [
        'Local sample · live paused',
        'Sample guide',
        'Exit · restore prior recording state',
        initialState.statusText,
        initialState.requestCountAnnouncement,
      ]) {
        expect(collapsedAccessibleNames.some((name) => name.includes(immediateFact))).toBe(true);
      }
      expect(collapsedAccessibleNames.some((name) => name.includes(collapsedState.retentionText))).toBe(false);

      await evaluate(
        cdp,
        `(() => {
          document.querySelector('#statusDetailsToggle').focus();
        })()`,
      );
      await pressKey(cdp, ' ', 'Space', 32);
      await waitForStatusDetailsState(
        cdp,
        {
          activeElementId: 'statusDetailsToggle',
          detailsHidden: false,
          expanded: 'true',
          toggleHidden: false,
        },
        'Space expansion',
      );

      const expandedState = await evaluate(
        cdp,
        `(() => {
          const details = document.querySelector('#statusDetails');
          const statusbar = document.querySelector('.statusbar');
          return {
            activeElementId: document.activeElement.id,
            activeResponseTabId:
              document.querySelector('#res-tab-bar [aria-selected="true"]')?.id || null,
            detailsHidden: details.hidden,
            detailsPosition: getComputedStyle(details).position,
            documentOverflow:
              document.documentElement.scrollWidth - document.documentElement.clientWidth,
            documentScrollLeft: document.scrollingElement.scrollLeft,
            documentScrollTop: document.scrollingElement.scrollTop,
            expanded: document.querySelector('#statusDetailsToggle').getAttribute('aria-expanded'),
            pauseDisabled: document.querySelector('#pauseBtn').disabled,
            pauseLabel: document.querySelector('#pauseBtn').getAttribute('aria-label'),
            searchPanelDisplay: getComputedStyle(document.querySelector('#searchPanel')).display,
            searchQuery: document.querySelector('.search-keyword-input')?.value || '',
            selectedRowId: document.querySelector('#tbody tr.selected')?.dataset.rowId || null,
            statusbarPosition: getComputedStyle(statusbar).position,
            tableScrollLeft: document.querySelector('#tableWrap').scrollLeft,
            tableScrollTop: document.querySelector('#tableWrap').scrollTop,
          };
        })()`,
      );
      expect(expandedState).toMatchObject({
        activeElementId: 'statusDetailsToggle',
        activeResponseTabId: initialState.activeResponseTabId,
        detailsHidden: false,
        detailsPosition: 'static',
        documentOverflow: 0,
        documentScrollLeft: 0,
        documentScrollTop: 0,
        expanded: 'true',
        pauseDisabled: initialState.pauseDisabled,
        pauseLabel: initialState.pauseLabel,
        searchPanelDisplay: initialState.searchPanelDisplay,
        searchQuery: initialState.searchQuery,
        selectedRowId: initialState.selectedRowId,
        statusbarPosition: 'static',
        tableScrollLeft: 0,
        tableScrollTop: 0,
      });

      const expandedAccessibilityTree = await cdp.send('Accessibility.getFullAXTree');
      const expandedAccessibleNames = expandedAccessibilityTree.nodes.map((node) => node.name?.value).filter(Boolean);
      expect(
        expandedAccessibilityTree.nodes.some(
          (node) => node.role?.value === 'button' && node.name?.value === 'Less status',
        ),
      ).toBe(true);
      for (const disclosedFact of [
        collapsedState.retentionText,
        collapsedState.statusSummaryText,
        collapsedState.totalSizeText,
      ]) {
        expect(expandedAccessibleNames.some((name) => name.includes(disclosedFact))).toBe(true);
      }
      expect(expandedAccessibleNames).toEqual(expect.arrayContaining(['2xx: 1', '5xx: 1']));
      expect(expandedAccessibleNames.some((name) => name.includes('Inspect first visible'))).toBe(false);

      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1280,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await waitForStatusDetailsState(
        cdp,
        {
          activeElementId: 'sampleExitBtn',
          detailsHidden: false,
          expanded: 'false',
          toggleHidden: true,
        },
        'Wide breakpoint focus transfer',
      );
      const wideBreakpointState = await evaluate(
        cdp,
        `(() => ({
          activeResponseTabId:
            document.querySelector('#res-tab-bar [aria-selected="true"]')?.id || null,
          documentOverflow:
            document.documentElement.scrollWidth - document.documentElement.clientWidth,
          documentScrollLeft: document.scrollingElement.scrollLeft,
          documentScrollTop: document.scrollingElement.scrollTop,
          pauseDisabled: document.querySelector('#pauseBtn').disabled,
          pauseLabel: document.querySelector('#pauseBtn').getAttribute('aria-label'),
          searchPanelDisplay: getComputedStyle(document.querySelector('#searchPanel')).display,
          searchQuery: document.querySelector('.search-keyword-input')?.value || '',
          selectedRowId: document.querySelector('#tbody tr.selected')?.dataset.rowId || null,
          tableScrollLeft: document.querySelector('#tableWrap').scrollLeft,
          tableScrollTop: document.querySelector('#tableWrap').scrollTop,
        }))()`,
      );
      expect(wideBreakpointState).toEqual({
        activeResponseTabId: initialState.activeResponseTabId,
        documentOverflow: 0,
        documentScrollLeft: expandedState.documentScrollLeft,
        documentScrollTop: expandedState.documentScrollTop,
        pauseDisabled: initialState.pauseDisabled,
        pauseLabel: initialState.pauseLabel,
        searchPanelDisplay: initialState.searchPanelDisplay,
        searchQuery: initialState.searchQuery,
        selectedRowId: initialState.selectedRowId,
        tableScrollLeft: expandedState.tableScrollLeft,
        tableScrollTop: expandedState.tableScrollTop,
      });

      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 375,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await waitForStatusDetailsState(
        cdp,
        {
          activeElementId: 'sampleExitBtn',
          detailsHidden: false,
          expanded: 'true',
          toggleHidden: false,
        },
        'Narrow breakpoint state restoration',
      );
      const narrowBreakpointState = await evaluate(
        cdp,
        `(() => ({
          activeResponseTabId:
            document.querySelector('#res-tab-bar [aria-selected="true"]')?.id || null,
          documentOverflow:
            document.documentElement.scrollWidth - document.documentElement.clientWidth,
          documentScrollLeft: document.scrollingElement.scrollLeft,
          documentScrollTop: document.scrollingElement.scrollTop,
          pauseDisabled: document.querySelector('#pauseBtn').disabled,
          pauseLabel: document.querySelector('#pauseBtn').getAttribute('aria-label'),
          searchPanelDisplay: getComputedStyle(document.querySelector('#searchPanel')).display,
          searchQuery: document.querySelector('.search-keyword-input')?.value || '',
          selectedRowId: document.querySelector('#tbody tr.selected')?.dataset.rowId || null,
          tableScrollLeft: document.querySelector('#tableWrap').scrollLeft,
          tableScrollTop: document.querySelector('#tableWrap').scrollTop,
        }))()`,
      );
      expect(narrowBreakpointState).toEqual(wideBreakpointState);

      await evaluate(
        cdp,
        `(() => {
          document.querySelector('#statusDetailsToggle').focus({ preventScroll: true });
        })()`,
      );
      await pressKey(cdp, ' ', 'Space', 32);
      await waitForStatusDetailsState(
        cdp,
        {
          activeElementId: 'statusDetailsToggle',
          detailsHidden: true,
          expanded: 'false',
          toggleHidden: false,
        },
        'Space collapse',
      );
      const closedState = await evaluate(
        cdp,
        `(() => ({
          activeElementId: document.activeElement.id,
          activeResponseTabId:
            document.querySelector('#res-tab-bar [aria-selected="true"]')?.id || null,
          detailsHidden: document.querySelector('#statusDetails').hidden,
          expanded: document.querySelector('#statusDetailsToggle').getAttribute('aria-expanded'),
          pauseDisabled: document.querySelector('#pauseBtn').disabled,
          pauseLabel: document.querySelector('#pauseBtn').getAttribute('aria-label'),
          searchPanelDisplay: getComputedStyle(document.querySelector('#searchPanel')).display,
          searchQuery: document.querySelector('.search-keyword-input')?.value || '',
          selectedRowId: document.querySelector('#tbody tr.selected')?.dataset.rowId || null,
        }))()`,
      );
      expect(closedState).toEqual({
        activeElementId: 'statusDetailsToggle',
        activeResponseTabId: initialState.activeResponseTabId,
        detailsHidden: true,
        expanded: 'false',
        pauseDisabled: initialState.pauseDisabled,
        pauseLabel: initialState.pauseLabel,
        searchPanelDisplay: initialState.searchPanelDisplay,
        searchQuery: initialState.searchQuery,
        selectedRowId: initialState.selectedRowId,
      });

      await evaluate(
        cdp,
        `(() => {
          document.querySelector('#sampleExitBtn').click();
        })()`,
      );
      await evaluate(
        cdp,
        'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
        true,
      );
      const exitedState = await evaluate(
        cdp,
        `(() => ({
          pauseDisabled: document.querySelector('#pauseBtn').disabled,
          pauseLabel: document.querySelector('#pauseBtn').getAttribute('aria-label'),
          requestCount: document.querySelector('#counter').textContent,
          sampleStatusHidden: document.querySelector('#sampleCaptureStatus').hidden,
        }))()`,
      );
      expect(exitedState).toEqual({
        pauseDisabled: false,
        pauseLabel: 'Pause recording',
        requestCount: '0 requests',
        sampleStatusHidden: true,
      });
    } finally {
      if (cdp) await cdp.close();
      await stopBrowser(browserProcess);
      removeProfileDirectory(profileDirectory);
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'constrained toolbar prioritizes actions while preserving local overflow access',
  async () => {
    const { browserProcess, profileDirectory, browserWebSocketUrl } = await startPanelBrowser(
      'network-plus-toolbar-dom-',
    );

    let cdp;
    try {
      const panelTarget = await findPanelTarget(browserWebSocketUrl);
      cdp = await connectCdp(panelTarget.webSocketDebuggerUrl);
      await cdp.send('Runtime.enable');
      await cdp.send('Page.bringToFront');
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1280,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await waitForSampleCaptureAction(cdp);
      await evaluate(
        cdp,
        `(async () => {
          if (document.readyState === 'loading') {
            await new Promise((resolve) => window.addEventListener('DOMContentLoaded', resolve, { once: true }));
          }
          const sampleButton = Array.from(document.querySelectorAll('button')).find(
            (button) => button.textContent.trim() === 'Explore sample capture',
          );
          if (!sampleButton) throw new Error('Sample capture action was not found.');
          sampleButton.click();
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        })()`,
        true,
      );

      const viewportMeasurements = [];
      for (const width of TOOLBAR_VIEWPORT_WIDTHS) {
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width,
          height: 800,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await evaluate(
          cdp,
          'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
          true,
        );
        viewportMeasurements.push(
          await evaluate(
            cdp,
            `(() => {
              const toolbar = document.querySelector('.topbar');
              toolbar.scrollLeft = 0;
              const toolbarRect = toolbar.getBoundingClientRect();
              const actions = Array.from(toolbar.querySelectorAll('button')).map((button) => {
                const rect = button.getBoundingClientRect();
                return {
                  id: button.id,
                  hidden: button.hidden === true,
                  disabled: button.disabled === true,
                  width: rect.width,
                  top: rect.top,
                  fullyVisible:
                    rect.left >= toolbarRect.left &&
                    rect.right <= toolbarRect.right &&
                    rect.top >= toolbarRect.top &&
                    rect.bottom <= toolbarRect.bottom,
                };
              });
              // Rows of shown actions: a new row starts more than 12px below the last.
              const shownTops = actions
                .filter((action) => action.width > 0)
                .map((action) => action.top)
                .sort((a, b) => a - b);
              const actionRows = shownTops.filter(
                (top, index) => index === 0 || top - shownTops[index - 1] > 12,
              ).length;
              const brand = document.querySelector('.brand');
              const brandStyle = getComputedStyle(brand);
              return {
                width: innerWidth,
                documentOverflow:
                  document.documentElement.scrollWidth - document.documentElement.clientWidth,
                toolbarOverflow: toolbar.scrollWidth - toolbar.clientWidth,
                toolbarOverflowX: getComputedStyle(toolbar).overflowX,
                actionRows,
                actions,
                brandWidth: brand.getBoundingClientRect().width,
                brandDisplay: brandStyle.display,
                brandPaddingLeft: brandStyle.paddingLeft,
                brandPaddingRight: brandStyle.paddingRight,
                brandSubtitleDisplay: getComputedStyle(
                  document.querySelector('.brand-sub'),
                ).display,
              };
            })()`,
          ),
        );
      }

      const expectedActionOrder = [
        'pauseBtn',
        'supportBtn',
        'searchToggleBtn',
        'filterBtn',
        'clearBtn',
        'importBtn',
        'exportHarBtn',
        'autoScrollBtn',
        'webSocketOnlyBtn',
        'columnsBtn',
        'settingsBtn',
        'popoutBtn',
        'shortcutBtn',
      ];
      for (const measurement of viewportMeasurements) {
        expect(measurement.documentOverflow).toBe(0);
        expect(measurement.toolbarOverflowX).toBe('auto');
        expect(measurement.actions.map((action) => action.id)).toEqual(expectedActionOrder);
        const webSocketFilter = measurement.actions.find((action) => action.id === 'webSocketOnlyBtn');
        expect(webSocketFilter.disabled).toBe(true);
        // The pop-out button exists only for a DevTools session; outside one
        // it must not just carry the hidden attribute but actually render at
        // zero width (the .topbar button[hidden] guard).
        const popoutAction = measurement.actions.find((action) => action.id === 'popoutBtn');
        expect(popoutAction.hidden).toBe(true);
        expect(popoutAction.width).toBe(0);
      }
      const measurementsByWidth = new Map(viewportMeasurements.map((measurement) => [measurement.width, measurement]));
      // At 800px and below (DevTools docked on the right) the toolbar wraps
      // onto more rows so every action is in view without sideways scrolling.
      // Just past the breakpoint it keeps one row and scrolls sideways, which
      // the focus and pointer checks below exercise at 801 and 1000px.
      for (const measurement of viewportMeasurements.filter((entry) => entry.width <= 800)) {
        expect(measurement.toolbarOverflow).toBe(0);
        expect(measurement.actions.every((action) => action.hidden || action.fullyVisible)).toBe(true);
        expect(measurement.actionRows).toBeGreaterThan(1);
      }
      expect(measurementsByWidth.get(801).toolbarOverflow).toBeGreaterThan(0);
      expect(measurementsByWidth.get(801).actionRows).toBe(1);
      // The "for DevTools" sub-label hides only below the width where every
      // toolbar control still fits beside it (the full toolbar fits from
      // 1249px; 1254px adds margin for font-metric jitter). Wherever the
      // label is visible, nothing may need scrolling to reach.
      const compactBoundaryMeasurement = measurementsByWidth.get(1254);
      expect(compactBoundaryMeasurement.brandSubtitleDisplay).toBe('none');
      expect(compactBoundaryMeasurement.brandWidth).toBeLessThan(150);
      // Compact mode keeps the wordmark and the support icon inside symmetric paddings.
      expect(compactBoundaryMeasurement.brandPaddingLeft).toBe('8px');
      expect(compactBoundaryMeasurement.brandPaddingRight).toBe('8px');

      const wideBoundaryMeasurement = measurementsByWidth.get(1255);
      const desktopMeasurement = measurementsByWidth.get(1280);
      const wideMeasurement = measurementsByWidth.get(1500);
      for (const measurement of [wideBoundaryMeasurement, desktopMeasurement, wideMeasurement]) {
        expect(measurement.toolbarOverflow).toBe(0);
        expect(measurement.actions.every((action) => action.hidden || action.fullyVisible)).toBe(true);
        expect(measurement.brandDisplay).not.toBe('none');
        expect(measurement.brandSubtitleDisplay).not.toBe('none');
        expect(measurement.brandPaddingLeft).toBe('14px');
        expect(measurement.brandPaddingRight).toBe('14px');
        expect(measurement.brandWidth).toBeGreaterThan(compactBoundaryMeasurement.brandWidth);
      }

      const expectedTabOrder = [
        'supportBtn',
        'searchToggleBtn',
        'filterBtn',
        'clearBtn',
        'importBtn',
        'exportHarBtn',
        'autoScrollBtn',
        'columnsBtn',
        'settingsBtn',
        'shortcutBtn',
      ];
      const reverseTabOrder = expectedTabOrder.slice().reverse();
      await evaluate(
        cdp,
        `(() => {
          const toolbar = document.querySelector('.topbar');
          const originalScrollIntoView = Element.prototype.scrollIntoView;
          const controller = new AbortController();
          const probe = {
            calls: [],
            controller,
            currentActionId: null,
            currentEventId: null,
            focusEvents: [],
            nextEventId: 0,
            originalScrollIntoView,
          };
          window.__toolbarFocusScrollTimingProbe = probe;
          toolbar.addEventListener(
            'focusin',
            (event) => {
              const action = event.target.closest('button');
              if (!action || !toolbar.contains(action)) return;
              probe.currentActionId = action.id;
              probe.currentEventId = ++probe.nextEventId;
            },
            { capture: true, signal: controller.signal },
          );
          Element.prototype.scrollIntoView = function (options) {
            if (toolbar.contains(this)) {
              probe.calls.push({
                actionId: this.id,
                eventId: probe.currentEventId,
              });
            }
            originalScrollIntoView.call(this, options);
          };
          toolbar.addEventListener(
            'focusin',
            (event) => {
              const action = event.target.closest('button');
              if (!action || !toolbar.contains(action)) return;
              probe.focusEvents.push({
                actionId: action.id,
                scrollIntoViewCallsDuringFocusin: probe.calls.filter(
                  (call) =>
                    call.eventId === probe.currentEventId &&
                    call.actionId === probe.currentActionId,
                ).length,
                width: innerWidth,
              });
              probe.currentActionId = null;
              probe.currentEventId = null;
            },
            { signal: controller.signal },
          );
        })()`,
      );
      const measureToolbarFocusTarget = () =>
        evaluate(
          cdp,
          `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => {
            const active = document.activeElement;
            const toolbar = document.querySelector('.topbar');
            const toolbarRect = toolbar.getBoundingClientRect();
            const visibleLeft = toolbarRect.left + toolbar.clientLeft;
            const visibleRight = visibleLeft + toolbar.clientWidth;
            const activeRect = active.getBoundingClientRect();
            const style = getComputedStyle(active);
            const outlineAllowance = Number.parseFloat(style.outlineWidth) || 0;
            resolve({
              id: active.id,
              inToolbar: toolbar.contains(active),
              focusVisible: active.matches(':focus-visible'),
              outlineStyle: style.outlineStyle,
              outlineWidth: style.outlineWidth,
              documentScrollLeft: document.scrollingElement.scrollLeft,
              documentScrollTop: document.scrollingElement.scrollTop,
              documentOverflow:
                document.documentElement.scrollWidth - document.documentElement.clientWidth,
              toolbarScrollLeft: toolbar.scrollLeft,
              toolbarScrollMax: toolbar.scrollWidth - toolbar.clientWidth,
              fullyVisibleWithOutline:
                activeRect.left - outlineAllowance >= visibleLeft &&
                activeRect.right + outlineAllowance <= visibleRight,
              visibleWidth: Math.round(
                Math.max(
                  0,
                  Math.min(activeRect.right, visibleRight) -
                    Math.max(activeRect.left, visibleLeft),
                ),
              ),
              actionWidth: Math.round(activeRect.width),
              clippedSide:
                activeRect.left - outlineAllowance < visibleLeft
                  ? 'left'
                  : activeRect.right + outlineAllowance > visibleRight
                    ? 'right'
                    : null,
            });
          })))`,
          true,
        );
      const focusMeasurements = [];
      for (const width of TOOLBAR_FOCUS_VIEWPORT_WIDTHS) {
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width,
          height: 800,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await evaluate(
          cdp,
          `(async () => {
            document.body.tabIndex = -1;
            document.body.focus();
            document.querySelector('.topbar').scrollLeft = 0;
            await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          })()`,
          true,
        );
        const tabTrace = [];
        for (const expectedId of expectedTabOrder) {
          await pressKey(cdp, 'Tab', 'Tab', 9);
          const traceEntry = await measureToolbarFocusTarget();
          expect(traceEntry.id).toBe(expectedId);
          tabTrace.push({ ...traceEntry, width, direction: 'forward' });
        }
        await pressKey(cdp, 'Tab', 'Tab', 9);
        const reverseStart = await evaluate(
          cdp,
          `(() => {
            const toolbar = document.querySelector('.topbar');
            return {
              activeId: document.activeElement.id,
              inToolbar: toolbar.contains(document.activeElement),
              documentScrollLeft: document.scrollingElement.scrollLeft,
              documentScrollTop: document.scrollingElement.scrollTop,
              documentOverflow:
                document.documentElement.scrollWidth - document.documentElement.clientWidth,
              toolbarScrollLeft: toolbar.scrollLeft,
              toolbarScrollMax: toolbar.scrollWidth - toolbar.clientWidth,
            };
          })()`,
        );
        expect(reverseStart.inToolbar).toBe(false);
        expect(reverseStart.documentScrollLeft).toBe(0);
        expect(reverseStart.documentScrollTop).toBe(0);
        expect(reverseStart.documentOverflow).toBe(0);
        if (reverseStart.toolbarScrollMax > 0) {
          expect(reverseStart.toolbarScrollLeft).toBeGreaterThan(0);
        }

        const reverseTabTrace = [];
        for (const expectedId of reverseTabOrder) {
          await pressKey(cdp, 'Tab', 'Tab', 9, 8);
          const traceEntry = await measureToolbarFocusTarget();
          expect(traceEntry.id).toBe(expectedId);
          reverseTabTrace.push({ ...traceEntry, width, direction: 'reverse' });
        }
        focusMeasurements.push({ width, tabTrace, reverseStart, reverseTabTrace });
      }
      for (const measurement of focusMeasurements) {
        expect(measurement.tabTrace.map((entry) => entry.id)).toEqual(expectedTabOrder);
        expect(measurement.reverseTabTrace.map((entry) => entry.id)).toEqual(reverseTabOrder);
        expect(
          [...measurement.tabTrace, ...measurement.reverseTabTrace].every(
            (entry) =>
              entry.inToolbar &&
              entry.focusVisible &&
              entry.outlineStyle === 'solid' &&
              entry.outlineWidth === '2px' &&
              entry.documentScrollLeft === 0 &&
              entry.documentScrollTop === 0 &&
              entry.documentOverflow === 0 &&
              entry.toolbarScrollLeft >= 0 &&
              entry.toolbarScrollLeft <= entry.toolbarScrollMax,
          ),
        ).toBe(true);
        assertToolbarFocusContainment(
          measurement.reverseTabTrace,
          REVERSE_TOOLBAR_FOCUS_CONTRACT,
        );
        if (measurement.reverseStart.toolbarScrollMax > 0) {
          expect(measurement.reverseTabTrace.at(-1).toolbarScrollLeft).toBeLessThan(
            measurement.reverseStart.toolbarScrollLeft,
          );
        } else {
          expect(measurement.reverseStart.toolbarScrollLeft).toBe(0);
          expect(measurement.reverseTabTrace.every((entry) => entry.toolbarScrollLeft === 0)).toBe(
            true,
          );
        }
      }
      const clippedFocusMeasurements = focusMeasurements.flatMap((measurement) =>
        [...measurement.tabTrace, ...measurement.reverseTabTrace]
          .filter((entry) => !entry.fullyVisibleWithOutline)
          .map((entry) => ({
            width: measurement.width,
            direction: entry.direction,
            id: entry.id,
            visibleWidth: entry.visibleWidth,
            actionWidth: entry.actionWidth,
            clippedSide: entry.clippedSide,
            toolbarScrollLeft: entry.toolbarScrollLeft,
          })),
      );
      expect(clippedFocusMeasurements).toEqual([]);
      const focusScrollTimingTrace = await evaluate(
        cdp,
        `(() => {
          const probe = window.__toolbarFocusScrollTimingProbe;
          probe.controller.abort();
          Element.prototype.scrollIntoView = probe.originalScrollIntoView;
          delete window.__toolbarFocusScrollTimingProbe;
          return probe.focusEvents;
        })()`,
      );
      expect(
        focusScrollTimingTrace.map(({ actionId, width }) => ({ actionId, width })),
      ).toEqual(
        TOOLBAR_FOCUS_VIEWPORT_WIDTHS.flatMap((width) =>
          [...expectedTabOrder, ...reverseTabOrder].map((actionId) => ({
            actionId,
            width,
          })),
        ),
      );
      assertSynchronousToolbarFocusScroll(focusScrollTimingTrace);

      // A locked toolbar scroll needs a toolbar that scrolls: 801px is the
      // narrowest width that keeps one row.
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 801,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
      });
      const mutatedReverseTabTrace = [];
      try {
        const mutationStart = await evaluate(
          cdp,
          `(async () => {
            const toolbar = document.querySelector('.topbar');
            const firstGridTarget = document.querySelector('th[data-col-id]');
            if (!firstGridTarget) throw new Error('Request-grid focus target was not found.');
            document.body.focus();
            const lockedToolbarScrollLeft = toolbar.scrollWidth - toolbar.clientWidth;
            toolbar.scrollLeft = lockedToolbarScrollLeft;
            window.__reverseToolbarOriginalScrollIntoView = Element.prototype.scrollIntoView;
            const originalScrollIntoView = Element.prototype.scrollIntoView;
            Element.prototype.scrollIntoView = function (options) {
              if (toolbar.contains(this)) {
                toolbar.scrollLeft = lockedToolbarScrollLeft;
                return;
              }
              originalScrollIntoView.call(this, options);
            };
            firstGridTarget.focus({ preventScroll: true });
            await new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            );
            return {
              activeInToolbar: toolbar.contains(document.activeElement),
              toolbarScrollLeft: toolbar.scrollLeft,
              toolbarScrollMax: toolbar.scrollWidth - toolbar.clientWidth,
            };
          })()`,
          true,
        );
        expect(mutationStart.activeInToolbar).toBe(false);
        expect(mutationStart.toolbarScrollMax).toBeGreaterThan(0);
        expect(mutationStart.toolbarScrollLeft).toBe(mutationStart.toolbarScrollMax);

        for (const expectedId of reverseTabOrder) {
          await pressKey(cdp, 'Tab', 'Tab', 9, 8);
          const traceEntry = await measureToolbarFocusTarget();
          expect(traceEntry.id).toBe(expectedId);
          mutatedReverseTabTrace.push({
            ...traceEntry,
            width: 801,
            direction: 'reverse',
          });
        }
      } finally {
        await evaluate(
          cdp,
          `(() => {
            if (window.__reverseToolbarOriginalScrollIntoView) {
              Element.prototype.scrollIntoView = window.__reverseToolbarOriginalScrollIntoView;
              delete window.__reverseToolbarOriginalScrollIntoView;
            }
          })()`,
        );
      }
      expect(mutatedReverseTabTrace.map((entry) => entry.id)).toEqual(reverseTabOrder);
      expect(() =>
        assertToolbarFocusContainment(
          mutatedReverseTabTrace,
          REVERSE_TOOLBAR_FOCUS_CONTRACT,
        ),
      ).toThrow(REVERSE_TOOLBAR_FOCUS_CONTRACT);

      const pointerCases = [
        // Natural partial-visibility cases derive their viewport width from the
        // button's own measured midpoint, so brand or font metric changes can
        // never silently push the cut line off the button. At 800px and below
        // the toolbar wraps, so only buttons whose midpoint is past 800px can
        // be cut by the edge.
        { caseId: 'columnsBtn@mid', actionId: 'columnsBtn', referenceWidth: 1000 },
        { caseId: 'settingsBtn@mid', actionId: 'settingsBtn', referenceWidth: 1000 },
        {
          caseId: 'exportHarBtn@1000-sub-4px',
          width: 1000,
          actionId: 'exportHarBtn',
          forcedVisibleWidth: 2,
        },
      ];
      const pointerMeasurements = [];
      for (const pointerCase of pointerCases) {
        let pointerWidth = pointerCase.width;
        if (pointerWidth == null) {
          // Measure at a width where the toolbar overflows: packed positions
          // are width-independent, unlike the space-between spread layout.
          await cdp.send('Emulation.setDeviceMetricsOverride', {
            width: pointerCase.referenceWidth || 375,
            height: 800,
            deviceScaleFactor: 1,
            mobile: false,
          });
          const midpointExpression = `(async () => {
              document.body.focus();
              await document.fonts.ready;
              document.querySelector('.topbar').scrollLeft = 0;
              await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
              const rect = document.querySelector('#${pointerCase.actionId}').getBoundingClientRect();
              return Math.round((rect.left + rect.right) / 2);
            })()`;
          pointerWidth = await evaluate(cdp, midpointExpression, true);
          for (let settleAttempt = 0; settleAttempt < 10; settleAttempt++) {
            await delay(120);
            const nextWidth = await evaluate(cdp, midpointExpression, true);
            const settled = nextWidth === pointerWidth;
            pointerWidth = nextWidth;
            if (settled) break;
          }
        }
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width: pointerWidth,
          height: 800,
          deviceScaleFactor: 1,
          mobile: false,
        });
        const pointExpression = `(async () => {
            document.body.focus();
            const toolbar = document.querySelector('.topbar');
            toolbar.scrollLeft = 0;
            await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            const action = document.querySelector('#${pointerCase.actionId}');
            action.style.transform = '';
            const toolbarRect = toolbar.getBoundingClientRect();
            const toolbarLeft = toolbarRect.left + toolbar.clientLeft;
            const toolbarRight = toolbarLeft + toolbar.clientWidth;
            const toolbarTop = toolbarRect.top + toolbar.clientTop;
            const toolbarBottom = toolbarTop + toolbar.clientHeight;
            const forcedVisibleWidth = ${pointerCase.forcedVisibleWidth ?? 'null'};
            if (forcedVisibleWidth !== null) {
              const initialActionRect = action.getBoundingClientRect();
              action.style.transform =
                'translateX(' +
                (toolbarRight - forcedVisibleWidth - initialActionRect.left) +
                'px)';
            }
            const actionRect = action.getBoundingClientRect();
            const visibleLeft = Math.max(actionRect.left, toolbarLeft);
            const visibleRight = Math.min(actionRect.right, toolbarRight);
            const visibleTop = Math.max(actionRect.top, toolbarTop);
            const visibleBottom = Math.min(actionRect.bottom, toolbarBottom);
            const controller = new AbortController();
            window.__toolbarPointerProbeController?.abort();
            window.__toolbarPointerProbeController = controller;
            window.__toolbarPointerProbe = { actionDeliveries: 0, clickTargets: [] };
            document.addEventListener(
              'click',
              (event) => {
                const target = event.target;
                window.__toolbarPointerProbe.clickTargets.push(
                  target.id || target.className || target.tagName.toLowerCase(),
                );
              },
              { capture: true, signal: controller.signal },
            );
            action.addEventListener(
              'click',
              () => {
                window.__toolbarPointerProbe.actionDeliveries += 1;
              },
              { signal: controller.signal },
            );
            return {
              x: (visibleLeft + visibleRight) / 2,
              y: (visibleTop + visibleBottom) / 2,
              visibleWidth: Math.round(Math.max(0, visibleRight - visibleLeft)),
              actionWidth: Math.round(actionRect.width),
            };
          })()`;
        // Async settle work (font loads, deferred renders) can shift the row
        // between measuring and clicking; re-measure until two consecutive
        // reads agree so the dispatch coordinates match the final layout.
        let point = await evaluate(cdp, pointExpression, true);
        for (let settleAttempt = 0; settleAttempt < 10; settleAttempt++) {
          await delay(120);
          const nextPoint = await evaluate(cdp, pointExpression, true);
          const settled = nextPoint.x === point.x && nextPoint.y === point.y;
          point = nextPoint;
          if (settled) break;
        }
        await cdp.send('Input.dispatchMouseEvent', {
          type: 'mousePressed',
          x: point.x,
          y: point.y,
          button: 'left',
          clickCount: 1,
        });
        await delay(80);
        await cdp.send('Input.dispatchMouseEvent', {
          type: 'mouseReleased',
          x: point.x,
          y: point.y,
          button: 'left',
          clickCount: 1,
        });
        pointerMeasurements.push(
          await evaluate(
            cdp,
            `(async () => {
              await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
              const measurement = {
                caseId: '${pointerCase.caseId}',
                width: ${pointerWidth},
                actionId: '${pointerCase.actionId}',
                visibleWidth: ${point.visibleWidth},
                actionWidth: ${point.actionWidth},
                clickTargets: window.__toolbarPointerProbe.clickTargets,
                actionDeliveries: window.__toolbarPointerProbe.actionDeliveries,
                toolbarScrollLeft: document.querySelector('.topbar').scrollLeft,
              };
              window.__toolbarPointerProbeController.abort();
              document.querySelector('#${pointerCase.actionId}').style.transform = '';
              // Export opens the data-safety dialog and Settings its own dialog;
              // Columns opens its menu. Close each so the next case starts clean.
              for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
              if (document.querySelector('#columnsBtn').getAttribute('aria-expanded') === 'true') {
                document.querySelector('#columnsBtn').click();
              }
              return measurement;
            })()`,
            true,
          ),
        );
      }
      expect(
        pointerMeasurements.every(
          (measurement) => measurement.visibleWidth > 0 && measurement.visibleWidth < measurement.actionWidth,
        ),
      ).toBe(true);
      expect(
        pointerMeasurements.find((measurement) => measurement.caseId === 'exportHarBtn@1000-sub-4px').visibleWidth,
      ).toBe(2);
      expect(
        pointerMeasurements.map((measurement) => ({
          caseId: measurement.caseId,
          actionId: measurement.actionId,
          clickTargets: measurement.clickTargets,
          actionDeliveries: measurement.actionDeliveries,
          toolbarScrollLeft: measurement.toolbarScrollLeft,
        })),
      ).toEqual([
        {
          caseId: 'columnsBtn@mid',
          actionId: 'columnsBtn',
          clickTargets: ['columnsBtn'],
          actionDeliveries: 1,
          toolbarScrollLeft: 0,
        },
        {
          caseId: 'settingsBtn@mid',
          actionId: 'settingsBtn',
          clickTargets: ['settingsBtn'],
          actionDeliveries: 1,
          toolbarScrollLeft: 0,
        },
        {
          caseId: 'exportHarBtn@1000-sub-4px',
          actionId: 'exportHarBtn',
          clickTargets: ['exportHarBtn'],
          actionDeliveries: 1,
          toolbarScrollLeft: 0,
        },
      ]);
    } finally {
      if (cdp) await cdp.close();
      await stopBrowser(browserProcess);
      removeProfileDirectory(profileDirectory);
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'request-grid focus allowance matches the painted outline without disrupting pointer sorting or resizing',
  async () => {
    const { browserProcess, profileDirectory, browserWebSocketUrl } = await startPanelBrowser(
      'network-plus-grid-focus-dom-',
    );

    let cdp;
    try {
      const panelTarget = await findPanelTarget(browserWebSocketUrl);
      cdp = await connectCdp(panelTarget.webSocketDebuggerUrl);
      await cdp.send('Runtime.enable');
      await cdp.send('Page.bringToFront');
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1280,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await waitForSampleCaptureAction(cdp);
      await evaluate(
        cdp,
        `(async () => {
          if (document.readyState === 'loading') {
            await new Promise((resolve) => window.addEventListener('DOMContentLoaded', resolve, { once: true }));
          }
          const sampleButton = Array.from(document.querySelectorAll('button')).find(
            (button) => button.textContent.trim() === 'Explore sample capture',
          );
          if (!sampleButton) throw new Error('Sample capture action was not found.');
          sampleButton.click();
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        })()`,
        true,
      );

      const toolbarTabOrder = [
        'supportBtn',
        'searchToggleBtn',
        'filterBtn',
        'clearBtn',
        'importBtn',
        'exportHarBtn',
        'autoScrollBtn',
        'columnsBtn',
        'settingsBtn',
        'shortcutBtn',
      ];
      // The painted column set is a function of the wrap: below the stored
      // sum the grid drops columns by priority rather than scrolling. So the
      // Tab expectation is read from what is actually painted at each width —
      // every header and separator on screen, in order, none skipped — rather
      // than from a list that would silently stop covering the narrow widths.
      // What is painted is NOT left to the page to say, though: the set and
      // its accessible names are written out per viewport width below, so a
      // renamed column or a column that silently stops being dropped still
      // fails here. Each entry is arithmetic over the shipped stored widths
      // (pinned in tests/panel.test.js) against the wrap this viewport gives,
      // never a font measurement — the nearest boundary is 26px away, well
      // outside any scrollbar-width difference between platforms.
      const EXPECTED_PAINTED_COLUMNS = {
        // A compact row keeps its host below Path. At 300px even the
        // compact columns can need a small amount of horizontal scroll.
        300: [
          ['id', 'ID'],
          ['method', 'Method'],
          ['status', 'Status'],
          ['path', 'Path'],
        ],
        375: [
          ['id', 'ID'],
          ['method', 'Method'],
          ['status', 'Status'],
          ['path', 'Path'],
        ],
        500: [
          ['id', 'ID'],
          ['method', 'Method'],
          ['status', 'Status'],
          ['domain', 'Domain'],
          ['path', 'Path'],
        ],
        // Wide enough for the reading aids, not for Match or Client start.
        800: [
          ['id', 'ID'],
          ['method', 'Method'],
          ['status', 'Status'],
          ['domain', 'Domain'],
          ['path', 'Path'],
          ['type', 'Type'],
          ['duration', 'Duration'],
          ['size', 'Size'],
        ],
        // The inspector-first split gives 1280 less grid width than the
        // stacked 800px layout, so Type yields before Method/Status/Path.
        1280: [
          ['id', 'ID'],
          ['method', 'Method'],
          ['status', 'Status'],
          ['domain', 'Domain'],
          ['path', 'Path'],
          ['duration', 'Duration'],
          ['size', 'Size'],
        ],
      };
      const readPaintedColumns = () =>
        evaluate(
          cdp,
          `Array.from(document.querySelectorAll('thead th[data-col-id]')).map((th) => [
            th.dataset.colId,
            th.getAttribute('aria-label'),
          ])`,
        );
      const buildGridTargets = (paintedColumns) =>
        paintedColumns.flatMap(([columnId, label]) => [
          {
            key: `header:${columnId}`,
            role: 'columnheader',
            accessibleName: label,
          },
          {
            key: `separator:${columnId}`,
            role: 'separator',
            accessibleName: `Resize ${label} column`,
          },
        ]);
      const prepareGridFocusTransition = () =>
        evaluate(
          cdp,
          `(() => {
            const tableWrap = document.querySelector('#tableWrap');
            if (!Object.prototype.hasOwnProperty.call(tableWrap, 'scrollLeft')) {
              let prototype = tableWrap;
              let scrollLeftDescriptor = null;
              while (prototype && !scrollLeftDescriptor) {
                prototype = Object.getPrototypeOf(prototype);
                scrollLeftDescriptor = Object.getOwnPropertyDescriptor(prototype, 'scrollLeft');
              }
              if (!scrollLeftDescriptor) {
                throw new Error('Element.scrollLeft descriptor was not found.');
              }
              Object.defineProperty(tableWrap, 'scrollLeft', {
                configurable: true,
                get() {
                  return scrollLeftDescriptor.get.call(this);
                },
                set(value) {
                  const before = scrollLeftDescriptor.get.call(this);
                  const control = document.activeElement.closest('th[data-col-id], .col-resizer');
                  let minimumScrollLeft = before;
                  if (control && this.contains(control)) {
                    const tableRect = this.getBoundingClientRect();
                    const controlRect = control.getBoundingClientRect();
                    const style = getComputedStyle(control);
                    const outlineWidth = Number.parseFloat(style.outlineWidth) || 0;
                    const outlineOffset = Number.parseFloat(style.outlineOffset) || 0;
                    const paintedExternalFootprint = Math.max(0, outlineWidth + outlineOffset);
                    const visibleLeft = tableRect.left + this.clientLeft;
                    const visibleRight = visibleLeft + this.clientWidth;
                    let requiredDelta = 0;
                    if (controlRect.left - paintedExternalFootprint < visibleLeft) {
                      requiredDelta =
                        controlRect.left - paintedExternalFootprint - visibleLeft;
                    } else if (controlRect.right + paintedExternalFootprint > visibleRight) {
                      requiredDelta =
                        controlRect.right + paintedExternalFootprint - visibleRight;
                    }
                    minimumScrollLeft = Math.min(
                      this.scrollWidth - this.clientWidth,
                      Math.max(0, before + requiredDelta),
                    );
                  }
                  scrollLeftDescriptor.set.call(this, value);
                  window.__gridFocusScrollWrites.push({
                    actualScrollDelta: scrollLeftDescriptor.get.call(this) - before,
                    minimumScrollDelta: minimumScrollLeft - before,
                  });
                },
              });
            }
            window.__gridFocusScrollWrites = [];
          })()`,
          true,
        );
      const measureGridFocusTarget = () =>
        evaluate(
          cdp,
          `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => {
            const active = document.activeElement;
            const header = active.closest('th[data-col-id]');
            const tableWrap = document.querySelector('#tableWrap');
            const tableRect = tableWrap.getBoundingClientRect();
            const visibleLeft = tableRect.left + tableWrap.clientLeft;
            const visibleRight = visibleLeft + tableWrap.clientWidth;
            const activeRect = active.getBoundingClientRect();
            const style = getComputedStyle(active);
            const outlineWidth = Number.parseFloat(style.outlineWidth) || 0;
            const outlineOffset = Number.parseFloat(style.outlineOffset) || 0;
            const paintedExternalFootprint = Math.max(0, outlineWidth + outlineOffset);
            const tableStyle = getComputedStyle(tableWrap);
            const reservedInlineAllowance = Math.max(
              Number.parseFloat(tableStyle.paddingInlineStart) || 0,
              Number.parseFloat(tableStyle.paddingInlineEnd) || 0,
              Number.parseFloat(tableStyle.scrollPaddingInlineStart) || 0,
              Number.parseFloat(tableStyle.scrollPaddingInlineEnd) || 0,
            );
            const kind = active.classList.contains('col-resizer') ? 'separator' : 'header';
            resolve({
              key: kind + ':' + (header?.dataset.colId || ''),
              role: active.getAttribute('role'),
              accessibleName: active.getAttribute('aria-label'),
              inTableWrap: tableWrap.contains(active),
              focusVisible: active.matches(':focus-visible'),
              outlineStyle: style.outlineStyle,
              outlineWidth: style.outlineWidth,
              outlineOffset: style.outlineOffset,
              paintedExternalFootprint,
              reservedInlineAllowance,
              focusScrollWrites: window.__gridFocusScrollWrites.slice(),
              documentScrollLeft: document.scrollingElement.scrollLeft,
              documentScrollTop: document.scrollingElement.scrollTop,
              documentOverflow:
                document.documentElement.scrollWidth - document.documentElement.clientWidth,
              tableScrollLeft: tableWrap.scrollLeft,
              tableScrollMax: tableWrap.scrollWidth - tableWrap.clientWidth,
              fullyVisibleWithPaintedIndicator:
                activeRect.left - paintedExternalFootprint >= visibleLeft &&
                activeRect.right + paintedExternalFootprint <= visibleRight,
              leftEdgeClearance: activeRect.left - visibleLeft,
              rightEdgeClearance: visibleRight - activeRect.right,
              visibleWidth: Math.round(
                Math.max(
                  0,
                  Math.min(activeRect.right, visibleRight) -
                    Math.max(activeRect.left, visibleLeft),
                ),
              ),
              targetWidth: Math.round(activeRect.width),
              clippedSide:
                activeRect.left - paintedExternalFootprint < visibleLeft ? 'left' : 'right',
            });
          })))`,
          true,
        );
      const focusMeasurements = [];
      for (const width of GRID_FOCUS_VIEWPORT_WIDTHS) {
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width,
          height: 800,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await evaluate(
          cdp,
          `(async () => {
            document.body.tabIndex = -1;
            document.body.focus();
            document.querySelector('.topbar').scrollLeft = 0;
            document.querySelector('#tableWrap').scrollLeft = 0;
            await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          })()`,
          true,
        );
        const paintedColumns = await readPaintedColumns();
        // The literal pin: these ids and these accessible names, at this
        // width. Everything below builds on it, so a name the page changed
        // fails here rather than being adopted as the expectation.
        expect([width, paintedColumns]).toEqual([width, EXPECTED_PAINTED_COLUMNS[width]]);
        const expectedGridTargets = buildGridTargets(paintedColumns);
        const reverseGridTargets = expectedGridTargets.slice().reverse();
        // The compact row still carries its host if the Domain column yields.
        const compact = width <= 440;
        const required = compact ? GRID_PRIORITY_1_COLUMN_IDS.filter((id) => id !== 'domain') : GRID_PRIORITY_1_COLUMN_IDS;
        if (compact) {
          expect(await evaluate(cdp, "document.querySelector('.compact-request-host')?.textContent")).toBeTruthy();
        }
        for (const requiredId of required) {
          expect([width, requiredId, paintedColumns.map(([id]) => id).includes(requiredId)]).toEqual([
            width,
            requiredId,
            true,
          ]);
        }
        const traversedToolbar = [];
        for (const expectedId of toolbarTabOrder) {
          await pressKey(cdp, 'Tab', 'Tab', 9);
          const activeId = await evaluate(cdp, 'document.activeElement.id');
          expect(activeId).toBe(expectedId);
          traversedToolbar.push(activeId);
        }
        const forwardTabTrace = [];
        for (const expectedTarget of expectedGridTargets) {
          await prepareGridFocusTransition();
          await pressKey(cdp, 'Tab', 'Tab', 9);
          const traceEntry = completeGridFocusTransition(await measureGridFocusTarget());
          expect({
            key: traceEntry.key,
            role: traceEntry.role,
            accessibleName: traceEntry.accessibleName,
          }).toEqual(expectedTarget);
          forwardTabTrace.push(traceEntry);
        }
        await pressKey(cdp, 'Tab', 'Tab', 9);
        const reverseStart = await evaluate(
          cdp,
          `(() => ({
            focusedRowId:
              document.activeElement.closest('tr[data-row-id]')?.dataset.rowId || null,
            documentScrollLeft: document.scrollingElement.scrollLeft,
            documentScrollTop: document.scrollingElement.scrollTop,
          }))()`,
        );
        expect(reverseStart.focusedRowId).not.toBeNull();
        expect(reverseStart.documentScrollLeft).toBe(0);
        expect(reverseStart.documentScrollTop).toBe(0);

        const reverseTabTrace = [];
        for (const expectedTarget of reverseGridTargets) {
          await prepareGridFocusTransition();
          await pressKey(cdp, 'Tab', 'Tab', 9, 8);
          const traceEntry = completeGridFocusTransition(await measureGridFocusTarget());
          expect({
            key: traceEntry.key,
            role: traceEntry.role,
            accessibleName: traceEntry.accessibleName,
          }).toEqual(expectedTarget);
          reverseTabTrace.push(traceEntry);
        }
        focusMeasurements.push({
          width,
          paintedColumns,
          expectedGridTargets,
          reverseGridTargets,
          traversedToolbar,
          forwardTabTrace,
          reverseTabTrace,
        });
      }

      // Narrow really is narrower: the widest viewport in the matrix paints
      // at least one column the narrowest does not, so the loop above is not
      // measuring the same set four times over.
      const narrowest = focusMeasurements[0];
      const widest = focusMeasurements[focusMeasurements.length - 1];
      expect(narrowest.paintedColumns.length).toBeLessThan(widest.paintedColumns.length);
      for (const measurement of focusMeasurements) {
        expect(measurement.traversedToolbar).toEqual(toolbarTabOrder);
        expect(measurement.forwardTabTrace.map((entry) => entry.key)).toEqual(
          measurement.expectedGridTargets.map((target) => target.key),
        );
        expect(measurement.reverseTabTrace.map((entry) => entry.key)).toEqual(
          measurement.reverseGridTargets.map((target) => target.key),
        );
        expect(
          [...measurement.forwardTabTrace, ...measurement.reverseTabTrace].every(
            (entry) =>
              entry.inTableWrap &&
              entry.focusVisible &&
              entry.outlineStyle === 'solid' &&
              entry.outlineWidth === '2px' &&
              entry.focusScrollWrites.length <= 1 &&
              entry.documentScrollLeft === 0 &&
              entry.documentScrollTop === 0 &&
              entry.documentOverflow === 0 &&
              entry.tableScrollLeft >= 0 &&
              entry.tableScrollLeft <= entry.tableScrollMax,
          ),
        ).toBe(true);
      }
      const focusAllowanceMeasurements = focusMeasurements.flatMap((measurement) =>
        [
          ...measurement.forwardTabTrace.map((entry) => ({
            ...entry,
            direction: 'forward',
          })),
          ...measurement.reverseTabTrace.map((entry) => ({
            ...entry,
            direction: 'reverse',
          })),
        ]
          .map((entry) => ({
            width: measurement.width,
            direction: entry.direction,
            key: entry.key,
            actualScrollDelta: entry.actualScrollDelta,
            edgeClearance: entry.edgeClearance,
            fullyVisibleWithPaintedIndicator: entry.fullyVisibleWithPaintedIndicator,
            minimumScrollDelta: entry.minimumScrollDelta,
            outlineOffset: entry.outlineOffset,
            paintedExternalFootprint: entry.paintedExternalFootprint,
            reservedInlineAllowance: entry.reservedInlineAllowance,
            visibleWidth: entry.visibleWidth,
            targetWidth: entry.targetWidth,
            clippedSide: entry.clippedSide,
            tableScrollLeft: entry.tableScrollLeft,
          })),
      );
      await evaluate(
        cdp,
        `(() => {
          const tableWrap = document.querySelector('#tableWrap');
          delete tableWrap.scrollLeft;
          delete window.__gridFocusScrollWrites;
        })()`,
        true,
      );

      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 500,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
      });
      // Settled before the probe, not merely resized: this width drops columns
      // to fit, and that re-plan rebuilds the header row a frame later. The
      // probe holds on to the very <th> it listens on, so a rebuild landing
      // between the two would leave it listening on a detached element while
      // the click reached its replacement — a silent zero, not a failure.
      await settleLayout(cdp);
      const headerPointerPoint = await evaluate(
        cdp,
        `(async () => {
          document.body.focus();
          const tableWrap = document.querySelector('#tableWrap');
          tableWrap.scrollLeft = 0;
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          // Probe the LAST visible header: it is the final th in DOM order, so
          // once translated over the right edge it paints above the column that
          // naturally sits there. Method was only probe-safe while the old
          // default widths happened to place it across the 375px edge, and
          // Client start only while 375px still painted every column — at this
          // width the wrap drops everything but the four it must keep, and
          // Path is what is left at the end of the row.
          const header = document.querySelector('th[data-col-id="path"]');
          header.style.transform = '';
          const tableRect = tableWrap.getBoundingClientRect();
          const visibleLeft = tableRect.left + tableWrap.clientLeft;
          const visibleRight = visibleLeft + tableWrap.clientWidth;
          const forcedVisibleWidth = 2;
          const initialHeaderRect = header.getBoundingClientRect();
          header.style.transform =
            'translateX(' +
            (visibleRight - forcedVisibleWidth - initialHeaderRect.left) +
            'px)';
          const headerRect = header.getBoundingClientRect();
          const visibleHeaderLeft = Math.max(headerRect.left, visibleLeft);
          const visibleHeaderRight = Math.min(headerRect.right, visibleRight);
          const controller = new AbortController();
          window.__gridPointerProbeController?.abort();
          window.__gridPointerProbeController = controller;
          window.__gridPointerProbe = { clickTargets: [], headerDeliveries: 0 };
          document.addEventListener(
            'click',
            (event) => {
              const targetHeader = event.target.closest('th[data-col-id]');
              window.__gridPointerProbe.clickTargets.push({
                columnId: targetHeader?.dataset.colId || null,
                kind: event.target.classList.contains('col-resizer') ? 'separator' : 'header',
              });
            },
            { capture: true, signal: controller.signal },
          );
          header.addEventListener(
            'click',
            () => {
              window.__gridPointerProbe.headerDeliveries += 1;
            },
            { capture: true, signal: controller.signal },
          );
          const x = (visibleHeaderLeft + visibleHeaderRight) / 2;
          const y = headerRect.top + headerRect.height / 2;
          const hitTarget = document.elementFromPoint(x, y);
          return {
            x,
            y,
            columnId: hitTarget?.closest('th[data-col-id]')?.dataset.colId || null,
            hitHeader:
              hitTarget?.closest('th[data-col-id]') === header &&
              !hitTarget.classList.contains('col-resizer'),
            visibleWidth: Math.round(Math.max(0, visibleHeaderRight - visibleHeaderLeft)),
            headerWidth: Math.round(headerRect.width),
            tableScrollLeft: tableWrap.scrollLeft,
          };
        })()`,
        true,
      );
      expect(headerPointerPoint.visibleWidth).toBeGreaterThan(0);
      expect(headerPointerPoint.visibleWidth).toBeLessThan(headerPointerPoint.headerWidth);
      expect(headerPointerPoint.visibleWidth).toBe(2);
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: headerPointerPoint.x,
        y: headerPointerPoint.y,
        button: 'left',
        clickCount: 1,
      });
      await delay(80);
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: headerPointerPoint.x,
        y: headerPointerPoint.y,
        button: 'left',
        clickCount: 1,
      });
      const headerPointerMeasurement = await evaluate(
        cdp,
        `(async () => {
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const header = document.querySelector('th[data-col-id="path"]');
          const measurement = {
            clickTargets: window.__gridPointerProbe.clickTargets,
            headerDeliveries: window.__gridPointerProbe.headerDeliveries,
            ariaSort: header.getAttribute('aria-sort'),
            focusedColumnId: document.activeElement.closest('th[data-col-id]')?.dataset.colId || null,
            tableScrollLeft: document.querySelector('#tableWrap').scrollLeft,
            documentScrollLeft: document.scrollingElement.scrollLeft,
            documentScrollTop: document.scrollingElement.scrollTop,
          };
          window.__gridPointerProbeController.abort();
          header.style.transform = '';
          return measurement;
        })()`,
        true,
      );

      const separatorPointerPoint = await evaluate(
        cdp,
        `(async () => {
          document.body.focus();
          const tableWrap = document.querySelector('#tableWrap');
          tableWrap.style.transform = '';
          tableWrap.scrollLeft = tableWrap.scrollWidth - tableWrap.clientWidth - 3;
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          tableWrap.style.transform = 'translateX(2px)';
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          // Domain is painted as a column at 500px. Size is dropped, and a
          // separator that is not painted cannot be probed for pointer hits.
          const separator = document.querySelector('th[data-col-id="domain"] .col-resizer');
          separator.style.transform = '';
          // Header cells clip their overflow (wide fallback fonts); this probe
          // deliberately drags the separator outside its cell, so lift the clip
          // for the duration of the probe only.
          separator.closest('th').style.overflow = 'visible';
          const tableRect = tableWrap.getBoundingClientRect();
          const visibleLeft = tableRect.left + tableWrap.clientLeft;
          const visibleRight = visibleLeft + tableWrap.clientWidth;
          const forcedVisibleWidth = 0.5;
          const initialSeparatorRect = separator.getBoundingClientRect();
          separator.style.transform =
            'translateX(' +
            (visibleLeft + forcedVisibleWidth - initialSeparatorRect.right) +
            'px)';
          separator.style.clipPath =
            'inset(0 0 0 calc(100% - ' + forcedVisibleWidth + 'px))';
          const separatorRect = separator.getBoundingClientRect();
          const visibleSeparatorLeft = Math.max(separatorRect.left, visibleLeft);
          const visibleSeparatorRight = Math.min(separatorRect.right, visibleRight);
          const x = (visibleSeparatorLeft + visibleSeparatorRight) / 2;
          const y = separatorRect.top + separatorRect.height / 2;
          const hitTarget = document.elementFromPoint(x, y);
          const controller = new AbortController();
          window.__gridResizeProbeController?.abort();
          window.__gridResizeProbeController = controller;
          window.__gridResizeProbe = { mouseDownTargets: [], resizeDeliveries: 0 };
          document.addEventListener(
            'mousedown',
            (event) => {
              const targetHeader = event.target.closest('th[data-col-id]');
              window.__gridResizeProbe.mouseDownTargets.push({
                columnId: targetHeader?.dataset.colId || null,
                kind: event.target.classList.contains('col-resizer') ? 'separator' : 'header',
              });
            },
            { capture: true, signal: controller.signal },
          );
          separator.addEventListener(
            'mousedown',
            () => {
              window.__gridResizeProbe.resizeDeliveries += 1;
            },
            { capture: true, signal: controller.signal },
          );
          return {
            x,
            y,
            columnId: hitTarget?.closest('th[data-col-id]')?.dataset.colId || null,
            hitSeparator: hitTarget === separator,
            visibleWidth: Math.max(0, visibleSeparatorRight - visibleSeparatorLeft),
            separatorWidth: Math.round(separatorRect.width),
            columnWidth: Number(separator.getAttribute('aria-valuenow')),
            tableScrollLeft: tableWrap.scrollLeft,
          };
        })()`,
        true,
      );
      expect(separatorPointerPoint.visibleWidth).toBeGreaterThan(0);
      expect(separatorPointerPoint.visibleWidth).toBeLessThan(separatorPointerPoint.separatorWidth);
      expect(separatorPointerPoint.visibleWidth).toBeCloseTo(0.5, 5);
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: separatorPointerPoint.x,
        y: separatorPointerPoint.y,
        button: 'left',
        clickCount: 1,
      });
      await delay(80);
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: separatorPointerPoint.x + 20,
        y: separatorPointerPoint.y,
        button: 'left',
        buttons: 1,
      });
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: separatorPointerPoint.x + 20,
        y: separatorPointerPoint.y,
        button: 'left',
        clickCount: 1,
      });
      const separatorPointerMeasurement = await evaluate(
        cdp,
        `(() => {
          const separator = document.querySelector('th[data-col-id="domain"] .col-resizer');
          const measurement = {
            mouseDownTargets: window.__gridResizeProbe.mouseDownTargets,
            resizeDeliveries: window.__gridResizeProbe.resizeDeliveries,
            columnWidth: Number(separator.getAttribute('aria-valuenow')),
            tableScrollLeft: document.querySelector('#tableWrap').scrollLeft,
            documentScrollLeft: document.scrollingElement.scrollLeft,
            documentScrollTop: document.scrollingElement.scrollTop,
          };
          window.__gridResizeProbeController.abort();
          separator.style.transform = '';
          separator.style.clipPath = '';
          separator.closest('th').style.overflow = '';
          document.querySelector('#tableWrap').style.transform = '';
          return measurement;
        })()`,
      );
      expect({
        path: {
          columnId: headerPointerPoint.columnId,
          hitHeader: headerPointerPoint.hitHeader,
          ...headerPointerMeasurement,
          tableScrollDelta:
            headerPointerMeasurement.tableScrollLeft - headerPointerPoint.tableScrollLeft,
        },
        domain: {
          columnId: separatorPointerPoint.columnId,
          hitSeparator: separatorPointerPoint.hitSeparator,
          ...separatorPointerMeasurement,
          tableScrollDelta:
            separatorPointerMeasurement.tableScrollLeft - separatorPointerPoint.tableScrollLeft,
        },
      }).toEqual({
        path: {
          columnId: 'path',
          hitHeader: true,
          clickTargets: [{ columnId: 'path', kind: 'header' }],
          headerDeliveries: 1,
          ariaSort: 'ascending',
          focusedColumnId: 'path',
          tableScrollLeft: headerPointerPoint.tableScrollLeft,
          documentScrollLeft: 0,
          documentScrollTop: 0,
          tableScrollDelta: 0,
        },
        domain: {
          columnId: 'domain',
          hitSeparator: true,
          mouseDownTargets: [{ columnId: 'domain', kind: 'separator' }],
          resizeDeliveries: 1,
          columnWidth: separatorPointerPoint.columnWidth + 20,
          tableScrollLeft: separatorPointerPoint.tableScrollLeft,
          documentScrollLeft: 0,
          documentScrollTop: 0,
          tableScrollDelta: 0,
        },
      });
      assertGridFocusAllowancePolicy(focusAllowanceMeasurements);
    } finally {
      if (cdp) await cdp.close();
      await stopBrowser(browserProcess);
      removeProfileDirectory(profileDirectory);
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'workbench separators preserve inset focus rings across responsive themes and resizing inputs',
  async () => {
    const { browserProcess, profileDirectory, browserWebSocketUrl } = await startPanelBrowser(
      'network-plus-separator-focus-dom-',
    );

    let cdp;
    try {
      const panelTarget = await findPanelTarget(browserWebSocketUrl);
      cdp = await connectCdp(panelTarget.webSocketDebuggerUrl);
      await cdp.send('Runtime.enable');
      await cdp.send('Page.bringToFront');
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1280,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await waitForSampleCaptureAction(cdp);
      await evaluate(
        cdp,
        `(async () => {
          if (document.readyState === 'loading') {
            await new Promise((resolve) => window.addEventListener('DOMContentLoaded', resolve, { once: true }));
          }
          const sampleButton = Array.from(document.querySelectorAll('button')).find(
            (button) => button.textContent.trim() === 'Explore sample capture',
          );
          if (!sampleButton) throw new Error('Sample capture action was not found.');
          sampleButton.click();
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        })()`,
        true,
      );

      const accessibilityTree = await cdp.send('Accessibility.getFullAXTree');
      const getSeparatorAccessibility = (accessibleName) => {
        const node = accessibilityTree.nodes.find(
          (candidate) =>
            candidate.role?.value === 'separator' &&
            candidate.name?.value === accessibleName,
        );
        expect(node).toBeDefined();
        return Object.fromEntries(
          (node.properties || []).map((property) => [property.name, property.value?.value]),
        );
      };
      expect({
        main: getSeparatorAccessibility('Resize request list and request details'),
        inspector: getSeparatorAccessibility('Resize request and response inspectors'),
      }).toMatchObject({
        main: { focusable: true, orientation: 'vertical' },
        inspector: { focusable: true, orientation: 'horizontal' },
      });

      const applyScenario = async (width, theme) => {
        await cdp.send('Emulation.setEmulatedMedia', {
          features: [{ name: 'prefers-color-scheme', value: theme.mediaColorScheme }],
        });
        // 1400, not 800: the narrow widths in this matrix stack the workbench,
        // and at 800px of viewport the stacked details pane is short enough to
        // enter the short-pane column, where the inspector divider has no box
        // to focus or drag. The widths are the contract here; the height only
        // has to keep every separator present. At 320px the wrapped toolbar
        // takes four rows and the stacked details 55% of what is left, so
        // 1200 is no longer enough there; 1400 leaves room at every width.
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width,
          height: 1400,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await evaluate(
          cdp,
          `(async () => {
            const dataTheme = ${JSON.stringify(theme.dataTheme)};
            if (dataTheme == null) {
              document.documentElement.removeAttribute('data-theme');
            } else {
              document.documentElement.setAttribute('data-theme', dataTheme);
            }
            const tableWrap = document.querySelector('#tableWrap');
            const details = document.querySelector('#details');
            const requestPane = document.querySelector('#inspector-request');
            const responsePane = document.querySelector('#inspector-response');
            tableWrap.style.flexBasis = '';
            details.style.flexBasis = '';
            requestPane.style.flex = '';
            requestPane.style.height = '';
            responsePane.style.flex = '';
            responsePane.style.height = '';
            document.scrollingElement.scrollTo(0, 0);
            window.dispatchEvent(new Event('resize'));
            await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          })()`,
          true,
        );
      };

      const focusSeparatorFromAnchor = async (anchorSelector) => {
        await evaluate(cdp, `document.querySelector(${JSON.stringify(anchorSelector)}).focus()`);
        await pressKey(cdp, 'Tab', 'Tab', 9, 8);
      };

      const measureFocusedSeparator = (
        selector,
        containerSelector,
        primarySelector,
        axis,
        inlineProperty,
      ) =>
        evaluate(
          cdp,
          `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => {
            const separator = document.querySelector(${JSON.stringify(selector)});
            const container = document.querySelector(${JSON.stringify(containerSelector)});
            const primary = document.querySelector(${JSON.stringify(primarySelector)});
            const separatorRect = separator.getBoundingClientRect();
            const containerRect = container.getBoundingClientRect();
            const primaryRect = primary.getBoundingClientRect();
            const style = getComputedStyle(separator);
            const rootStyle = getComputedStyle(document.documentElement);
            const outlineWidth = Number.parseFloat(style.outlineWidth) || 0;
            const outlineOffset = Number.parseFloat(style.outlineOffset) || 0;
            const paintedExternalFootprint = Math.max(0, outlineWidth + outlineOffset);
            const accentProbe = document.createElement('span');
            accentProbe.style.color = 'var(--accent)';
            document.body.appendChild(accentProbe);
            const accentColor = getComputedStyle(accentProbe).color;
            accentProbe.remove();
            resolve({
              activeId: document.activeElement.id,
              focusVisible: separator.matches(':focus-visible'),
              outlineStyle: style.outlineStyle,
              outlineWidth: style.outlineWidth,
              outlineOffset: style.outlineOffset,
              outlineColor: style.outlineColor,
              accentColor,
              paintedExternalFootprint,
              contained:
                separatorRect.left - paintedExternalFootprint >= Math.max(0, containerRect.left) &&
                separatorRect.top - paintedExternalFootprint >= Math.max(0, containerRect.top) &&
                separatorRect.right + paintedExternalFootprint <= Math.min(innerWidth, containerRect.right) &&
                separatorRect.bottom + paintedExternalFootprint <= Math.min(innerHeight, containerRect.bottom),
              role: separator.getAttribute('role'),
              ariaLabel: separator.getAttribute('aria-label'),
              ariaControls: separator.getAttribute('aria-controls'),
              ariaOrientation: separator.getAttribute('aria-orientation'),
              ariaValueMin: separator.getAttribute('aria-valuemin'),
              ariaValueMax: separator.getAttribute('aria-valuemax'),
              ariaValueNow: separator.getAttribute('aria-valuenow'),
              ariaValueText: separator.getAttribute('aria-valuetext'),
              cursor: style.cursor,
              primarySize: ${JSON.stringify(axis)} === 'width' ? primaryRect.width : primaryRect.height,
              primaryInlineSize:
                Number.parseFloat(primary.style[${JSON.stringify(inlineProperty)}]) || null,
              separatorWidth: separatorRect.width,
              separatorHeight: separatorRect.height,
              dataTheme: document.documentElement.getAttribute('data-theme'),
              systemDark: matchMedia('(prefers-color-scheme: dark)').matches,
              accentToken: rootStyle.getPropertyValue('--accent').trim(),
              pageBackground: getComputedStyle(document.body).backgroundColor,
              documentScrollLeft: document.scrollingElement.scrollLeft,
              documentScrollTop: document.scrollingElement.scrollTop,
              documentOverflowX:
                document.documentElement.scrollWidth - document.documentElement.clientWidth,
              documentOverflowY:
                document.documentElement.scrollHeight - document.documentElement.clientHeight,
            });
          })))`,
          true,
        );

      const expectFocusContract = (measurement, expected) => {
        expect({
          activeId: measurement.activeId,
          focusVisible: measurement.focusVisible,
          outlineStyle: measurement.outlineStyle,
          outlineWidth: measurement.outlineWidth,
          outlineOffset: measurement.outlineOffset,
          paintedExternalFootprint: measurement.paintedExternalFootprint,
          contained: measurement.contained,
          role: measurement.role,
          ariaLabel: measurement.ariaLabel,
          ariaControls: measurement.ariaControls,
          ariaOrientation: measurement.ariaOrientation,
          ariaValueMin: measurement.ariaValueMin,
          ariaValueMax: measurement.ariaValueMax,
          cursor: measurement.cursor,
          documentScrollLeft: measurement.documentScrollLeft,
          documentScrollTop: measurement.documentScrollTop,
          documentOverflowX: measurement.documentOverflowX,
          documentOverflowY: measurement.documentOverflowY,
        }).toEqual({
          activeId: expected.id,
          focusVisible: true,
          outlineStyle: 'solid',
          outlineWidth: '2px',
          outlineOffset: '-2px',
          paintedExternalFootprint: 0,
          contained: true,
          role: 'separator',
          ariaLabel: expected.ariaLabel,
          ariaControls: expected.ariaControls,
          ariaOrientation: expected.orientation,
          ariaValueMin: '0',
          ariaValueMax: '100',
          cursor: expected.cursor,
          documentScrollLeft: 0,
          documentScrollTop: 0,
          documentOverflowX: 0,
          documentOverflowY: 0,
        });
        expect(measurement.outlineColor).toBe(measurement.accentColor);
        expect(Number(measurement.ariaValueNow)).toBeGreaterThanOrEqual(0);
        expect(Number(measurement.ariaValueNow)).toBeLessThanOrEqual(100);
        expect(measurement.ariaValueText).toMatch(expected.valueTextPattern);
        expect(measurement.separatorWidth).toBeGreaterThan(0);
        expect(measurement.separatorHeight).toBeGreaterThan(0);
      };

      const themeMeasurements = [];
      for (const theme of SEPARATOR_FOCUS_THEMES) {
        for (const width of SEPARATOR_FOCUS_VIEWPORT_WIDTHS) {
          await applyScenario(width, theme);
          const isNarrow = width <= 800;
          const mainAxis = isNarrow ? 'height' : 'width';
          const mainKey = isNarrow ? 'ArrowDown' : 'ArrowRight';
          const mainCode = isNarrow ? 'ArrowDown' : 'ArrowRight';
          const mainKeyCode = isNarrow ? 40 : 39;

          // Shift+Tab from the first header control (Copy URL sits before ✕)
          // must land on the main separator.
          await focusSeparatorFromAnchor('#detailsCopyUrlBtn');
          const mainBefore = await measureFocusedSeparator(
            '#resizer',
            '#content',
            '#tableWrap',
            mainAxis,
            'flexBasis',
          );
          expectFocusContract(mainBefore, {
            id: 'resizer',
            ariaLabel: 'Resize request list and request details',
            ariaControls: 'tableWrap details',
            orientation: isNarrow ? 'horizontal' : 'vertical',
            cursor: isNarrow ? 'row-resize' : 'col-resize',
            valueTextPattern: /^Request list \d+ percent$/,
          });
          expect(isNarrow ? mainBefore.separatorHeight : mainBefore.separatorWidth).toBe(4);
          await pressKey(cdp, mainKey, mainCode, mainKeyCode);
          const mainAfter = await measureFocusedSeparator(
            '#resizer',
            '#content',
            '#tableWrap',
            mainAxis,
            'flexBasis',
          );
          expectFocusContract(mainAfter, {
            id: 'resizer',
            ariaLabel: 'Resize request list and request details',
            ariaControls: 'tableWrap details',
            orientation: isNarrow ? 'horizontal' : 'vertical',
            cursor: isNarrow ? 'row-resize' : 'col-resize',
            valueTextPattern: /^Request list \d+ percent$/,
          });
          expect(mainAfter.primarySize).toBeGreaterThan(mainBefore.primarySize);
          expect(mainAfter.primaryInlineSize).toBe(Math.round(mainBefore.primarySize + 10));
          expect(Number(mainAfter.ariaValueNow)).toBeGreaterThan(Number(mainBefore.ariaValueNow));
          expect(mainAfter.ariaValueText).not.toBe(mainBefore.ariaValueText);

          await focusSeparatorFromAnchor('#inspector-response-toggle');
          const inspectorBefore = await measureFocusedSeparator(
            '#inspector-divider',
            '.inspector-panels',
            '#inspector-request',
            'height',
            'height',
          );
          expectFocusContract(inspectorBefore, {
            id: 'inspector-divider',
            ariaLabel: 'Resize request and response inspectors',
            ariaControls: 'inspector-request inspector-response',
            orientation: 'horizontal',
            cursor: 'row-resize',
            valueTextPattern: /^Request inspector \d+ percent$/,
          });
          expect(inspectorBefore.separatorHeight).toBe(3);
          await pressKey(cdp, 'ArrowDown', 'ArrowDown', 40);
          const inspectorAfter = await measureFocusedSeparator(
            '#inspector-divider',
            '.inspector-panels',
            '#inspector-request',
            'height',
            'height',
          );
          expectFocusContract(inspectorAfter, {
            id: 'inspector-divider',
            ariaLabel: 'Resize request and response inspectors',
            ariaControls: 'inspector-request inspector-response',
            orientation: 'horizontal',
            cursor: 'row-resize',
            valueTextPattern: /^Request inspector \d+ percent$/,
          });
          expect(inspectorAfter.primarySize).toBeGreaterThan(inspectorBefore.primarySize);
          expect(inspectorAfter.primaryInlineSize).toBe(
            Math.round(inspectorBefore.primarySize + 10),
          );
          expect(Number(inspectorAfter.ariaValueNow)).toBeGreaterThan(
            Number(inspectorBefore.ariaValueNow),
          );
          expect(inspectorAfter.ariaValueText).not.toBe(inspectorBefore.ariaValueText);

          themeMeasurements.push({
            theme: theme.name,
            width,
            dataTheme: mainBefore.dataTheme,
            systemDark: mainBefore.systemDark,
            accentToken: mainBefore.accentToken,
            pageBackground: mainBefore.pageBackground,
          });
        }
      }

      const systemTheme = themeMeasurements.filter((measurement) => measurement.theme === 'system');
      const darkTheme = themeMeasurements.filter((measurement) => measurement.theme === 'dark');
      const lightTheme = themeMeasurements.filter((measurement) => measurement.theme === 'light');
      for (const measurements of [systemTheme, darkTheme, lightTheme]) {
        expect(measurements).toHaveLength(SEPARATOR_FOCUS_VIEWPORT_WIDTHS.length);
        expect(new Set(measurements.map((measurement) => measurement.accentToken)).size).toBe(1);
        expect(new Set(measurements.map((measurement) => measurement.pageBackground)).size).toBe(1);
      }
      expect(systemTheme.every((measurement) => measurement.dataTheme === null && measurement.systemDark)).toBe(
        true,
      );
      expect(darkTheme.every((measurement) => measurement.dataTheme === 'dark' && !measurement.systemDark)).toBe(
        true,
      );
      expect(lightTheme.every((measurement) => measurement.dataTheme === 'light' && measurement.systemDark)).toBe(
        true,
      );
      expect(systemTheme[0].accentToken).toBe(darkTheme[0].accentToken);
      expect(systemTheme[0].pageBackground).toBe(darkTheme[0].pageBackground);
      expect(lightTheme[0].accentToken).not.toBe(darkTheme[0].accentToken);
      expect(lightTheme[0].pageBackground).not.toBe(darkTheme[0].pageBackground);

      const dragSeparator = async (selector, primarySelector, axis, delta) => {
        const before = await evaluate(
          cdp,
          `(() => {
            const separator = document.querySelector(${JSON.stringify(selector)});
            const primary = document.querySelector(${JSON.stringify(primarySelector)});
            const rect = separator.getBoundingClientRect();
            const controller = new AbortController();
            window.__workbenchSeparatorPointerProbe?.controller.abort();
            window.__workbenchSeparatorPointerProbe = {
              controller,
              deliveries: 0,
              mouseDownTargetIds: [],
            };
            document.addEventListener(
              'mousedown',
              (event) => {
                window.__workbenchSeparatorPointerProbe.mouseDownTargetIds.push(event.target.id);
              },
              { capture: true, signal: controller.signal },
            );
            separator.addEventListener(
              'mousedown',
              () => {
                window.__workbenchSeparatorPointerProbe.deliveries += 1;
              },
              { capture: true, signal: controller.signal },
            );
            const x = rect.left + rect.width / 2;
            const y = rect.top + rect.height / 2;
            return {
              x,
              y,
              hitTargetId: document.elementFromPoint(x, y)?.id || null,
              primarySize:
                ${JSON.stringify(axis)} === 'width'
                  ? primary.getBoundingClientRect().width
                  : primary.getBoundingClientRect().height,
              ariaValueNow: separator.getAttribute('aria-valuenow'),
              ariaValueText: separator.getAttribute('aria-valuetext'),
            };
          })()`,
        );
        await cdp.send('Input.dispatchMouseEvent', {
          type: 'mousePressed',
          x: before.x,
          y: before.y,
          button: 'left',
          clickCount: 1,
        });
        await delay(80);
        await cdp.send('Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          x: before.x + (axis === 'width' ? delta : 0),
          y: before.y + (axis === 'height' ? delta : 0),
          button: 'left',
          buttons: 1,
        });
        await cdp.send('Input.dispatchMouseEvent', {
          type: 'mouseReleased',
          x: before.x + (axis === 'width' ? delta : 0),
          y: before.y + (axis === 'height' ? delta : 0),
          button: 'left',
          clickCount: 1,
        });
        const after = await evaluate(
          cdp,
          `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => {
            const separator = document.querySelector(${JSON.stringify(selector)});
            const primary = document.querySelector(${JSON.stringify(primarySelector)});
            const probe = window.__workbenchSeparatorPointerProbe;
            resolve({
              deliveries: probe.deliveries,
              mouseDownTargetIds: probe.mouseDownTargetIds,
              primarySize:
                ${JSON.stringify(axis)} === 'width'
                  ? primary.getBoundingClientRect().width
                  : primary.getBoundingClientRect().height,
              ariaValueNow: separator.getAttribute('aria-valuenow'),
              ariaValueText: separator.getAttribute('aria-valuetext'),
              documentScrollLeft: document.scrollingElement.scrollLeft,
              documentScrollTop: document.scrollingElement.scrollTop,
              documentOverflowX:
                document.documentElement.scrollWidth - document.documentElement.clientWidth,
              documentOverflowY:
                document.documentElement.scrollHeight - document.documentElement.clientHeight,
            });
            probe.controller.abort();
          })))`,
          true,
        );
        expect({
          hitTargetId: before.hitTargetId,
          deliveries: after.deliveries,
          mouseDownTargetIds: after.mouseDownTargetIds,
          documentScrollLeft: after.documentScrollLeft,
          documentScrollTop: after.documentScrollTop,
          documentOverflowX: after.documentOverflowX,
          documentOverflowY: after.documentOverflowY,
        }).toEqual({
          hitTargetId: selector.slice(1),
          deliveries: 1,
          mouseDownTargetIds: [selector.slice(1)],
          documentScrollLeft: 0,
          documentScrollTop: 0,
          documentOverflowX: 0,
          documentOverflowY: 0,
        });
        expect(after.primarySize).toBeGreaterThan(before.primarySize);
        expect(Number(after.ariaValueNow)).toBeGreaterThan(Number(before.ariaValueNow));
        expect(after.ariaValueText).not.toBe(before.ariaValueText);
      };

      for (const width of [800, 801]) {
        await applyScenario(width, SEPARATOR_FOCUS_THEMES[0]);
        await dragSeparator(
          '#resizer',
          '#tableWrap',
          width <= 800 ? 'height' : 'width',
          20,
        );
        await dragSeparator('#inspector-divider', '#inspector-request', 'height', 20);
      }
    } finally {
      if (cdp) await cdp.close();
      await stopBrowser(browserProcess);
      removeProfileDirectory(profileDirectory);
    }
  },
  TEST_TIMEOUT_MS,
);

// DOM and geometry checks can still measure layout when a headless tab becomes
// occluded and Chromium suspends animation callbacks.
const SETTLE_LAYOUT_IN_PAGE = `
  const settleLayout = (delayMs = 50) => new Promise((resolve) => {
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        clearTimeout(frameDeadline);
        setTimeout(resolve, delayMs);
      });
    });
    const frameDeadline = setTimeout(() => {
      cancelAnimationFrame(frame);
      resolve();
    }, 300 + delayMs);
  });
`;

const settleLayout = (cdp) =>
  evaluate(cdp, `(() => {${SETTLE_LAYOUT_IN_PAGE} return settleLayout(); })()`, true);

// Reloads the already-open panel in another language. Everything the panel
// persists is cleared first, so the next pass starts from the same blank
// profile a second launchPanelPage() gave it — and the preference, read once
// at load, is the only thing that differs. This replaces a second browser
// spawn, and spawning is the suite's one flaky step.
const reloadInLanguage = async (page, language) => {
  await evaluate(page.cdp, "localStorage.clear(); localStorage.setItem('networkPlus.lang', '" + language + "'); true");
  await page.navigate();
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (await evaluate(page.cdp, "document.documentElement.lang === '" + language + "'")) return;
    await delay(50);
  }
  throw new Error('The panel never reloaded in ' + language + '.');
};

const activateSampleCapture = (cdp) =>
  evaluate(
    cdp,
    `(async () => {${WAIT_FOR_CAPTURE_ROWS_IN_PAGE}
      const sampleButton = document.querySelector('[data-action="explore-sample-capture"]');
      if (!sampleButton) throw new Error('Sample capture action was not found.');
      sampleButton.click();
      return waitForCaptureRows(2);
    })()`,
    true,
  );

const MAIN_SPLIT_MEASURE = `(() => {
  const content = document.querySelector('#content').getBoundingClientRect();
  const table = document.querySelector('#tableWrap').getBoundingClientRect();
  const details = document.querySelector('#details');
  return {
    detailsHidden: details.hidden,
    detailsFlexBasis: details.style.flexBasis,
    detailsWidth: Math.round(details.getBoundingClientRect().width),
    tableWidth: Math.round(table.width),
    contentWidth: Math.round(content.width),
    ariaValueNow: document.querySelector('#resizer').getAttribute('aria-valuenow'),
  };
})()`;

browserTest(
  'reopening the details pane re-clamps its remembered width to the narrower window',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      width: 1280,
      height: 800,
      initScript: "localStorage.setItem('networkPlus.detailsWidth.v1', '700');",
    });
    const { cdp } = page;
    try {
      await waitForSampleCaptureAction(cdp);
      expect(await activateSampleCapture(cdp)).toBeGreaterThan(1);
      await settleLayout(cdp);
      const restored = await evaluate(cdp, MAIN_SPLIT_MEASURE);
      expect(restored).toEqual({
        detailsHidden: false,
        detailsFlexBasis: '700px',
        detailsWidth: 700,
        tableWidth: 576,
        contentWidth: 1280,
        ariaValueNow: '45',
      });

      // Close the pane, shrink the window past what the remembered 700px
      // allows, then reopen it by selecting another row.
      await evaluate(cdp, "document.querySelector('#detailsCloseBtn').click()");
      await settleLayout(cdp);
      expect((await evaluate(cdp, MAIN_SPLIT_MEASURE)).detailsHidden).toBe(true);
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 900,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await settleLayout(cdp);
      await evaluate(cdp, "document.querySelectorAll('#tbody tr[data-row-id]')[1].click()");
      await settleLayout(cdp);
      const reopened = await evaluate(cdp, MAIN_SPLIT_MEASURE);
      // 900 - 4px resizer - 240px minimum grid = 656px, the widest pane that
      // still honours the minimum grid; the stale 700px would have left 196px.
      expect(reopened).toEqual({
        detailsHidden: false,
        detailsFlexBasis: '656px',
        detailsWidth: 656,
        tableWidth: 240,
        contentWidth: 900,
        ariaValueNow: '27',
      });
      expect(reopened.detailsWidth).toBeGreaterThanOrEqual(400);
      expect(reopened.detailsWidth).toBeLessThanOrEqual(900 - 4 - 240);
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

// A wide header font (Linux fallback faces, Verdana) once pushed the last
// label past the table edge and forced a horizontal scrollbar even though the
// grid filled the wrap exactly; header cells now clip their labels instead.
browserTest(
  'header labels wider than their column clip instead of forcing a horizontal scrollbar',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      width: 1280,
      height: 800,
      initScript:
        "document.addEventListener('DOMContentLoaded', () => { const style = document.createElement('style'); style.textContent = '.title-row th { font-size: 18px !important; letter-spacing: 2px !important; }'; document.head.appendChild(style); });",
    });
    const { cdp } = page;
    try {
      await waitForSampleCaptureAction(cdp);
      expect(await activateSampleCapture(cdp)).toBeGreaterThan(1);
      await evaluate(cdp, "document.querySelector('#detailsCloseBtn').click()");
      await settleLayout(cdp);
      const measured = await evaluate(
        cdp,
        `(() => {
          const wrap = document.querySelector('#tableWrap');
          const last = document.querySelector('th[data-col-id="clientStart"]');
          const label = last.querySelector('.column-header-label');
          return {
            horizontalScroll: wrap.scrollWidth > wrap.clientWidth,
            gridWidth: Math.round(document.querySelector('#grid').getBoundingClientRect().width),
            wrapClientWidth: wrap.clientWidth,
            labelWiderThanCell:
              label.getBoundingClientRect().width >
              last.clientWidth - parseFloat(getComputedStyle(last).paddingLeft) - parseFloat(getComputedStyle(last).paddingRight),
            headerOverflow: getComputedStyle(last).overflow,
          };
        })()`,
      );
      expect(measured.labelWiderThanCell).toBe(true);
      expect(measured).toMatchObject({
        horizontalScroll: false,
        gridWidth: measured.wrapClientWidth,
        headerOverflow: 'hidden',
      });
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

// Path's floor. Below this the grid scrolls instead of squeezing further, so
// it is the one constant these tests may state; every other width is read
// back from the page's own separators rather than restated here.
const ELASTIC_PATH_MIN_WIDTH = 120;
const GRID_PRIORITY_1_COLUMN_IDS = ['status', 'method', 'domain', 'path'];

const ELASTIC_GRID_MEASURE = `(() => {
  const tableWrap = document.querySelector('#tableWrap');
  const grid = document.querySelector('#grid');
  const headers = Array.from(document.querySelectorAll('thead th[data-col-id]'));
  const pathResizer = document.querySelector('th[data-col-id="path"] .col-resizer');
  const stored = JSON.parse(localStorage.getItem('networkPlus.cols') || '[]');
  return {
    wrapClientWidth: tableWrap.clientWidth,
    horizontalScroll: tableWrap.scrollWidth > tableWrap.clientWidth,
    gridStyleWidth: grid.style.width,
    gridWidth: Math.round(grid.getBoundingClientRect().width),
    headerIds: headers.map((th) => th.dataset.colId),
    headerWidths: Object.fromEntries(
      headers.map((th) => [th.dataset.colId, Math.round(th.getBoundingClientRect().width)]),
    ),
    // The stored width each column reports through its own separator: the
    // authority the rendered widths are checked against.
    storedByAria: Object.fromEntries(
      headers.map((th) => [
        th.dataset.colId,
        Number(th.querySelector('.col-resizer').getAttribute('aria-valuenow')),
      ]),
    ),
    firstRowCellIds: Array.from(
      document.querySelectorAll('#tbody tr[data-row-id]')[0]?.querySelectorAll('td[data-col-id]') || [],
    ).map((td) => td.dataset.colId),
    compactHost: document.querySelector('#tbody .compact-request-host')?.textContent ?? null,
    // Auto-hide is not a preference: this is the raw preference blob, and it
    // has to stay exactly what the reader's own actions put there.
    storedRaw: localStorage.getItem('networkPlus.cols'),
    pathAriaValueNow: pathResizer ? pathResizer.getAttribute('aria-valuenow') : null,
    storedPathWidth: (stored.find((column) => column.id === 'path') || {}).width ?? null,
  };
})()`;

// The grid's own elasticity, restated as arithmetic over what the page
// reports: every visible column renders at its stored width, and the elastic
// column alone carries whatever the wrap has spare — or, when it is Path, is
// short by, down to the floor.
function expectedElasticWidths(measure) {
  const ids = measure.headerIds;
  const storedSum = ids.reduce((sum, id) => sum + measure.storedByAria[id], 0);
  const slack = measure.wrapClientWidth - storedSum;
  const pathFloor = measure.wrapClientWidth <= 440 ? 100 : ELASTIC_PATH_MIN_WIDTH;
  const elasticId = ids.includes('path') ? 'path' : ids[ids.length - 1];
  const delta =
    slack >= 0
      ? slack
      : elasticId === 'path'
        ? Math.max(slack, pathFloor - measure.storedByAria.path)
        : 0;
  const expected = {};
  for (const id of ids) expected[id] = measure.storedByAria[id] + (id === elasticId ? delta : 0);
  return expected;
}

// Everything that has to hold at every wrap width, whatever the fonts do.
function expectElasticGridInvariants(measure, at) {
  const expected = expectedElasticWidths(measure);
  expect([at, measure.headerWidths]).toEqual([at, expected]);
  // Header and cells name the same columns in the same order, or the grid skews.
  expect([at, measure.firstRowCellIds]).toEqual([at, measure.headerIds]);
  // The compact row keeps its host under the path when Domain is hidden.
  for (const id of GRID_PRIORITY_1_COLUMN_IDS) {
    expect([at, id, measure.headerIds.includes(id) || (id === 'domain' && !!measure.compactHost)]).toEqual([at, id, true]);
  }
  const pathFloor = measure.wrapClientWidth <= 440 ? 100 : ELASTIC_PATH_MIN_WIDTH;
  expect([at, measure.headerWidths.path >= pathFloor]).toEqual([at, true]);
  const painted = Object.values(expected).reduce((sum, width) => sum + width, 0);
  expect([at, measure.gridStyleWidth]).toEqual([at, painted + 'px']);
  // Horizontal scroll exists exactly when the columns that may not be dropped
  // still do not fit, never merely because a droppable one is on screen.
  expect([at, measure.horizontalScroll]).toEqual([at, painted > measure.wrapClientWidth]);
}

browserTest(
  'the elastic Path column fills a wide wrap while the stored widths stay authoritative',
  async () => {
    const page = await launchPanelPage({ executable: browserExecutable, width: 1280, height: 800 });
    const { cdp } = page;
    try {
      await waitForSampleCaptureAction(cdp);
      // A synchronous style write inside the observer callback surfaces as
      // the "ResizeObserver loop completed with undelivered notifications"
      // window error; every layout change below must leave this list empty.
      await evaluate(
        cdp,
        `(() => {
          window.__resizeObserverErrors = [];
          window.addEventListener('error', (event) => {
            window.__resizeObserverErrors.push(event.message);
          });
        })()`,
      );
      expect(await activateSampleCapture(cdp)).toBeGreaterThan(1);
      await settleLayout(cdp);
      // Sample activation selects a row, so the pane is open: 1280 - 4 - the
      // stylesheet's clamp() basis leaves a wrap narrower than the stored sum,
      // and the grid answers by squeezing Path and dropping the columns that
      // still do not fit rather than growing a scrollbar.
      const paneOpen = await evaluate(cdp, ELASTIC_GRID_MEASURE);
      expect(paneOpen.wrapClientWidth).toBeLessThan(1096);
      expectElasticGridInvariants(paneOpen, 'pane open');
      expect(paneOpen).toMatchObject({
        horizontalScroll: false,
        gridStyleWidth: paneOpen.wrapClientWidth + 'px',
        gridWidth: paneOpen.wrapClientWidth,
        // The stored width is untouched by the squeeze.
        pathAriaValueNow: '260',
        // And nothing about the fit reached the reader's preferences.
        storedRaw: null,
      });

      // The one case where scrolling IS the answer, and the only place the
      // scroll invariant above is read in its true branch: a wrap narrower
      // than the columns that may never be dropped, with Path already at its
      // floor. Without a width like this the whole matrix only ever proves
      // that a grid which fits does not scroll.
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 320,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await settleLayout(cdp);
      const compact = await evaluate(cdp, ELASTIC_GRID_MEASURE);
      expectElasticGridInvariants(compact, 'compact row fits 320px');
      expect(compact.horizontalScroll).toBe(false);
      expect(compact.compactHost).toBeTruthy();
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 280,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await settleLayout(cdp);
      const overflowing = await evaluate(cdp, ELASTIC_GRID_MEASURE);
      expectElasticGridInvariants(overflowing, 'undroppable set wider than the wrap');
      expect(overflowing.horizontalScroll).toBe(true);
      // Everything droppable is gone: what is left is the row's sentence plus
      // the column the row order is explained by, and it still does not fit.
      expect(
        overflowing.headerIds.filter(
          (id) => !GRID_PRIORITY_1_COLUMN_IDS.includes(id) && id !== 'id',
        ),
      ).toEqual([]);
      expect(overflowing.headerWidths.path).toBe(100);
      expect(overflowing.gridWidth).toBeGreaterThan(overflowing.wrapClientWidth);
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1280,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await settleLayout(cdp);
      expect(await evaluate(cdp, ELASTIC_GRID_MEASURE)).toEqual(paneOpen);

      // Closing the pane widens the wrap past the sum: every dropped column
      // is back, the surplus lands on Path's rendered width only, and the
      // grid spans the wrap exactly.
      await evaluate(cdp, "document.querySelector('#detailsCloseBtn').click()");
      await settleLayout(cdp);
      const paneClosed = await evaluate(cdp, ELASTIC_GRID_MEASURE);
      expect(paneClosed.wrapClientWidth).toBeGreaterThan(1096);
      expectElasticGridInvariants(paneClosed, 'pane closed');
      expect(paneClosed).toMatchObject({
        horizontalScroll: false,
        gridStyleWidth: paneClosed.wrapClientWidth + 'px',
        gridWidth: paneClosed.wrapClientWidth,
        pathAriaValueNow: '260',
        storedRaw: null,
      });
      // The narrow wrap really had dropped columns, and the wide one has them
      // all back — asserted against each other, not against a column count.
      expect(paneOpen.headerIds.length).toBeLessThan(paneClosed.headerIds.length);
      expect(paneClosed.headerIds.filter((id) => paneOpen.headerIds.includes(id))).toEqual(
        paneOpen.headerIds,
      );

      // A keyboard resize on the elastic Path stores the new px (270) while
      // the rendered width keeps absorbing the recomputed surplus.
      await evaluate(
        cdp,
        `(() => {
          const resizer = document.querySelector('th[data-col-id="path"] .col-resizer');
          resizer.focus();
          resizer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
        })()`,
      );
      await settleLayout(cdp);
      const afterKeyboard = await evaluate(cdp, ELASTIC_GRID_MEASURE);
      expect(afterKeyboard).toMatchObject({
        horizontalScroll: false,
        gridWidth: paneClosed.wrapClientWidth,
        pathAriaValueNow: '270',
        storedPathWidth: 270,
      });
      const storedSum = Object.values(afterKeyboard.storedByAria).reduce((sum, width) => sum + width, 0);
      expect(afterKeyboard.headerWidths.path).toBe(270 + (paneClosed.wrapClientWidth - storedSum));
      expectElasticGridInvariants(afterKeyboard, 'after keyboard resize');

      // Path hidden: the surplus moves to the last visible column instead.
      await evaluate(
        cdp,
        `(() => {
          document.querySelector('#columnsBtn').click();
          const item = Array.from(document.querySelectorAll('#columnsMenu [role="menuitemcheckbox"]')).find(
            (button) => button.textContent.trim() === '☑ Path',
          );
          if (!item) throw new Error('The Path column toggle was not found.');
          item.click();
          document.querySelector('#columnsBtn').click();
        })()`,
      );
      await settleLayout(cdp);
      const pathHidden = await evaluate(cdp, ELASTIC_GRID_MEASURE);
      expect(pathHidden.headerWidths.path).toBeUndefined();
      expect(pathHidden).toMatchObject({
        horizontalScroll: false,
        gridWidth: pathHidden.wrapClientWidth,
        pathAriaValueNow: null,
      });
      expect(pathHidden.headerIds[pathHidden.headerIds.length - 1]).toBe('serverDone');
      expect(pathHidden.headerWidths.serverDone).toBeGreaterThan(pathHidden.storedByAria.serverDone);
      // Path hidden by hand is not Path dropped by the wrap: the surplus moves
      // on, the header and the cells still agree, and nothing scrolls.
      expect(pathHidden.firstRowCellIds).toEqual(pathHidden.headerIds);
      expect(pathHidden.headerWidths).toEqual(expectedElasticWidths(pathHidden));

      // Widening the wrap with the pane closed (window resize) re-applies the
      // surplus from the observer without tripping the loop-limit error.
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1920,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await settleLayout(cdp);
      const widened = await evaluate(cdp, ELASTIC_GRID_MEASURE);
      expect(widened.wrapClientWidth).toBeGreaterThan(pathHidden.wrapClientWidth);
      expect(widened).toMatchObject({ horizontalScroll: false, gridWidth: widened.wrapClientWidth });
      expect(widened.headerIds[widened.headerIds.length - 1]).toBe('serverDone');
      expect(widened.headerWidths.serverDone).toBeGreaterThan(pathHidden.headerWidths.serverDone);
      expect(widened.firstRowCellIds).toEqual(widened.headerIds);
      expect(widened.headerWidths).toEqual(expectedElasticWidths(widened));
      expect(await evaluate(cdp, 'window.__resizeObserverErrors')).toEqual([]);
      expect(await evaluate(cdp, "document.querySelector('#statusText').textContent")).not.toContain(
        'ResizeObserver',
      );
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

// Auto-hide, read back from the page rather than restated here. Which columns
// step aside is a function of the wrap, and the wrap is a function of the
// viewport, the details pane's clamp() and the platform's scrollbars — so
// every assertion below is a relation between measurements (this wrap against
// that one, the note against the columns actually missing, the plan against
// itself under a bigger font), never a column list or a count written down.
const AUTO_HIDE_MEASURE = `(() => {
  const menu = document.querySelector('#columnsMenu');
  const checkboxes = Array.from(menu.querySelectorAll('[role="menuitemcheckbox"]')).filter(
    (item) => item.dataset.columnId,
  );
  const tableWrap = document.querySelector('#tableWrap');
  const firstRow = document.querySelectorAll('#tbody tr[data-row-id]')[0];
  const note = menu.querySelector('.columns-autohide-note');
  return {
    wrapClientWidth: tableWrap.clientWidth,
    horizontalScroll: tableWrap.scrollWidth > tableWrap.clientWidth,
    headerIds: Array.from(document.querySelectorAll('thead th[data-col-id]')).map(
      (th) => th.dataset.colId,
    ),
    firstRowCellIds: Array.from(firstRow ? firstRow.querySelectorAll('td[data-col-id]') : []).map(
      (td) => td.dataset.colId,
    ),
    // The reader's own choice, straight from the box that carries it.
    checkedIds: checkboxes
      .filter((item) => item.getAttribute('aria-checked') === 'true')
      .map((item) => item.dataset.columnId),
    // Dimmed, never unchecked: the box still says the reader asked for it.
    dimmedIds: checkboxes
      .filter((item) => item.classList.contains('column-auto-hidden'))
      .map((item) => item.dataset.columnId),
    // The opt-out sits under the box it belongs to, and it is a row in two
    // states: the offer while the wrap is dropping the column, and the state
    // it produced once taken — which is the only place a pin can be undone.
    showAnywayIds: Array.from(menu.querySelectorAll('.columns-show-anyway'))
      .filter((button) => !button.classList.contains('column-pinned'))
      .map((button) => button.dataset.pinColumnId),
    pinnedRowIds: Array.from(menu.querySelectorAll('.columns-show-anyway.column-pinned')).map(
      (button) => button.dataset.pinColumnId,
    ),
    // Each row sits under the checkbox it belongs to, so the pair reads as one
    // entry rather than as a loose control after the list.
    pinRowsFollowTheirCheckbox: Array.from(menu.querySelectorAll('.columns-show-anyway')).every(
      (button) =>
        button.previousElementSibling &&
        button.previousElementSibling.dataset.columnId === button.dataset.pinColumnId,
    ),
    pinRowLabels: Array.from(menu.querySelectorAll('.columns-show-anyway')).map((button) => [
      button.dataset.pinColumnId,
      button.textContent,
      button.getAttribute('aria-label'),
    ]),
    // The sorted header and the arrow that explains the order.
    sortedColumnId:
      (
        document.querySelector('thead th[aria-sort="ascending"], thead th[aria-sort="descending"]') || {
          dataset: {},
        }
      ).dataset.colId ?? null,
    sortIndicatorColumnIds: Array.from(document.querySelectorAll('thead th .sort-indicator')).map(
      (indicator) => indicator.closest('th').dataset.colId,
    ),
    noteText: note ? note.textContent : null,
    // Auto-hide is a fit decision, not a preference, and must never reach one.
    storedCols: localStorage.getItem('networkPlus.cols'),
    storedVisibleIds: JSON.parse(localStorage.getItem('networkPlus.cols') || 'null')
      ?.filter((column) => column.visible)
      .map((column) => column.id) ?? null,
    storedPins: localStorage.getItem('networkPlus.colPins.v1'),
  };
})()`;

// Everything that has to hold about a dropped set, at any wrap, in any font:
// the reader's choice is intact, the difference between that choice and what
// is painted is stated where they chose it, and the grid does not skew.
// Returns the dropped ids so the caller can go on to relate two readings.
function expectAutoHideDifferenceIsVisible(measure, at) {
  const dropped = measure.checkedIds.filter((id) => !measure.headerIds.includes(id));
  // Nothing is painted that the reader did not ask for.
  expect([at, measure.headerIds.filter((id) => !measure.checkedIds.includes(id))]).toEqual([at, []]);
  // Header and cells name the same columns in the same order, or the grid skews.
  expect([at, measure.firstRowCellIds]).toEqual([at, measure.headerIds]);
  // No column the row's sentence needs is ever dropped.
  for (const id of GRID_PRIORITY_1_COLUMN_IDS) {
    expect([at, id, measure.headerIds.includes(id)]).toEqual([at, id, true]);
  }
  // The menu marks precisely the dropped columns and offers the opt-out on
  // precisely those: a dimmed box the grid still paints would be a lie, and a
  // column missing with no marker is the difference the reader cannot see.
  expect([at, measure.dimmedIds.slice().sort()]).toEqual([at, dropped.slice().sort()]);
  expect([at, measure.showAnywayIds.slice().sort()]).toEqual([at, dropped.slice().sort()]);
  // A pin is only ever offered or shown against the column it belongs to.
  expect([at, measure.pinRowsFollowTheirCheckbox]).toEqual([at, true]);
  // Every stored pin on a column the reader still wants says so in the menu:
  // a pin with no row is a one-way door, invisible and impossible to undo.
  const storedPins = JSON.parse(measure.storedPins || '[]');
  expect([at, measure.pinnedRowIds.slice().sort()]).toEqual([
    at,
    storedPins.filter((id) => measure.checkedIds.includes(id)).sort(),
  ]);
  // A pinned column is never among the dropped: that is what the pin buys.
  expect([at, measure.pinnedRowIds.filter((id) => dropped.includes(id))]).toEqual([at, []]);
  // Whatever the rows are ordered by is painted, with its arrow on screen.
  if (measure.sortedColumnId) {
    expect([at, measure.headerIds.includes(measure.sortedColumnId)]).toEqual([at, true]);
    expect([at, measure.sortIndicatorColumnIds]).toEqual([at, [measure.sortedColumnId]]);
  }
  // The note is present exactly when something was dropped, and counts them.
  expect([at, measure.noteText]).toEqual([
    at,
    dropped.length === 0 ? null : dropped.length + ' hidden to fit',
  ]);
  // Once anything has written the preferences, what they say is visible is the
  // reader's whole choice — the dropped columns included. Auto-hide is a fit
  // decision and a save taken while it is in force must not record it.
  if (measure.storedVisibleIds !== null) {
    expect([at, measure.storedVisibleIds.slice().sort()]).toEqual([
      at,
      measure.checkedIds.slice().sort(),
    ]);
  }
  return dropped;
}

browserTest(
  'the wrap drops columns by priority, says how many in the Columns menu, and pins one back on request',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      width: 1920,
      height: 800,
      // This test checks the English copy as well as the behavior.
      initScript: "localStorage.setItem('networkPlus.lang', 'en');",
    });
    const { cdp } = page;
    const resizeTo = async (width, height) => {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await settleLayout(cdp);
    };
    // The menu is built on open, so a reading taken through a menu left open
    // across a resize would describe the previous wrap. Closed, then opened.
    const readThroughFreshMenu = async () => {
      await evaluate(
        cdp,
        `(() => {
          const menu = document.querySelector('#columnsMenu');
          if (menu.classList.contains('show')) document.querySelector('#columnsBtn').click();
          document.querySelector('#columnsBtn').click();
          return true;
        })()`,
      );
      await settleLayout(cdp);
      const measure = await evaluate(cdp, AUTO_HIDE_MEASURE);
      await evaluate(cdp, "document.querySelector('#columnsBtn').click(); true");
      await settleLayout(cdp);
      return measure;
    };
    const droppedIn = (measure) => measure.checkedIds.filter((id) => !measure.headerIds.includes(id));
    // A render inside the ResizeObserver callback is a fresh chance to trip the
    // loop limit, and hiding a column removes the very scrollbar whose absence
    // can hand the width back. Re-armed after the reload below, which is a new
    // document and keeps none of this.
    const watchResizeObserverErrors = () =>
      evaluate(
        cdp,
        `(() => {
          window.__resizeObserverErrors = [];
          window.addEventListener('error', (event) => {
            window.__resizeObserverErrors.push(event.message);
          });
          return true;
        })()`,
      );
    try {
      await waitForSampleCaptureAction(cdp);
      await watchResizeObserverErrors();
      expect(await activateSampleCapture(cdp)).toBeGreaterThan(1);
      await settleLayout(cdp);

      // 1920 with the pane open: the wrap holds everything the reader chose,
      // so nothing is dropped, nothing is dimmed, and the menu says nothing.
      const wide = await readThroughFreshMenu();
      expect(expectAutoHideDifferenceIsVisible(wide, '1920 pane open')).toEqual([]);
      expect(wide).toMatchObject({ horizontalScroll: false, noteText: null, storedPins: null });

      // 1280 with the pane open, and 800 stacked. Which of the two is the
      // narrower wrap is the layout's business, not this test's: the pair is
      // compared by the wrap each actually produced, and the narrower wrap
      // must drop a superset of what the wider one dropped.
      await resizeTo(1280, 800);
      const narrow = await readThroughFreshMenu();
      const narrowDropped = expectAutoHideDifferenceIsVisible(narrow, '1280 pane open');
      expect(narrowDropped.length).toBeGreaterThan(0);
      expect(narrow.wrapClientWidth).toBeLessThan(wide.wrapClientWidth);
      expect(narrow.storedCols).toBeNull();

      // Nothing has written the preferences yet, so nothing has yet had the
      // chance to record the fit into them. A keyboard resize is the cheapest
      // action that saves them, and it is taken here precisely because columns
      // are dropped right now: from this point on every reading below checks
      // that the saved blob still calls the reader's whole choice visible.
      await evaluate(
        cdp,
        "document.querySelector('th[data-col-id=\"domain\"] .col-resizer').focus(); true",
      );
      await pressKey(cdp, 'ArrowRight', 'ArrowRight', 39);
      await settleLayout(cdp);
      const afterSave = await readThroughFreshMenu();
      expect(afterSave.storedCols).not.toBeNull();
      expectAutoHideDifferenceIsVisible(afterSave, '1280 after a save while columns are dropped');

      await resizeTo(800, 800);
      const stacked = await readThroughFreshMenu();
      expectAutoHideDifferenceIsVisible(stacked, '800 stacked');
      const byWrap = [wide, narrow, stacked].sort((a, b) => b.wrapClientWidth - a.wrapClientWidth);
      for (let index = 1; index < byWrap.length; index += 1) {
        const at = byWrap[index - 1].wrapClientWidth + ' then ' + byWrap[index].wrapClientWidth;
        const wider = droppedIn(byWrap[index - 1]);
        const narrower = droppedIn(byWrap[index]);
        expect([at, wider.every((id) => narrower.includes(id))]).toEqual([at, true]);
      }
      // And no amount of resizing rewrote the stored preferences: the blob is
      // byte-for-byte what the keyboard resize above left there.
      expect(stacked.storedCols).toBe(afterSave.storedCols);

      // CI renders with fallback fonts several tiers wider than this machine's.
      // The fit is decided on stored widths, never on measured text, so
      // tripling the header type must move nothing about what is dropped —
      // that invariance is the assertion, not any particular column set.
      await resizeTo(1280, 800);
      await evaluate(
        cdp,
        `(() => {
          const style = document.createElement('style');
          style.id = '__oversizedHeaderFont';
          style.textContent = '.title-row th{font-size:18px !important;letter-spacing:2px !important}';
          document.head.appendChild(style);
          return true;
        })()`,
      );
      await settleLayout(cdp);
      const oversized = await readThroughFreshMenu();
      expectAutoHideDifferenceIsVisible(oversized, '1280 under an oversized header font');
      expect(oversized.headerIds).toEqual(narrow.headerIds);
      await evaluate(cdp, "document.querySelector('#__oversizedHeaderFont').remove(); true");
      await settleLayout(cdp);

      // Match leads the drop order, so a wrap that dropped anything dropped it.
      expect(narrowDropped).toContain('match');
      // A keyword brings it back anyway — the chips have to be somewhere. The
      // header is rebuilt with the body, so the two still name the same
      // columns; a body-only render would skew the grid without throwing.
      await evaluate(cdp, "document.querySelector('#searchToggleBtn').click(); true");
      await settleLayout(cdp);
      const typeKeyword = async (query) => {
        await evaluate(
          cdp,
          `(() => {
            const input = document.querySelector('.search-keyword-input');
            input.value = ${JSON.stringify(query)};
            input.dispatchEvent(new Event('input', { bubbles: true }));
            return true;
          })()`,
        );
        await delay(600);
        await settleLayout(cdp);
      };
      await typeKeyword('sample');
      const searching = await readThroughFreshMenu();
      expect(searching.headerIds).toContain('match');
      expectAutoHideDifferenceIsVisible(searching, '1280 while a keyword exists');
      // Clearing the last keyword lets Match step aside again.
      await typeKeyword('');
      const cleared = await readThroughFreshMenu();
      expect(cleared.headerIds).not.toContain('match');
      const clearedDropped = expectAutoHideDifferenceIsVisible(cleared, '1280 after the keyword goes');

      // "Show anyway" pins a dropped column visible. It is a choice like
      // visibility, so it is stored — in its own key, leaving the column
      // preferences exactly as the reader's own actions left them.
      const pinnedId = clearedDropped[0];
      await evaluate(
        cdp,
        `(() => {
          const menu = document.querySelector('#columnsMenu');
          if (!menu.classList.contains('show')) document.querySelector('#columnsBtn').click();
          menu.querySelector('[data-column-id="' + ${JSON.stringify(pinnedId)} + '"]')
            .nextElementSibling.click();
          return true;
        })()`,
      );
      await settleLayout(cdp);
      const pinned = await readThroughFreshMenu();
      expect(pinned.headerIds).toContain(pinnedId);
      expect(pinned.dimmedIds).not.toContain(pinnedId);
      // What the row says once the pin is taken, and what a screen reader is
      // told it does. Measured before this and never asserted, so both strings
      // could have changed to anything without a test noticing.
      const pinnedLabel = pinned.pinRowLabels.find((row) => row[0] === pinnedId);
      expect(pinnedLabel).toEqual([pinnedId, 'Always shown — undo', expect.stringMatching(/^Stop always showing /)]);
      expectAutoHideDifferenceIsVisible(pinned, '1280 after Show anyway');
      expect(JSON.parse(pinned.storedPins)).toContain(pinnedId);
      expect(pinned.storedCols).toBe(cleared.storedCols);
      expect(await evaluate(cdp, "document.querySelector('#statusText').textContent")).toContain(
        'stays visible',
      );

      // Every relayout above went through the ResizeObserver, and a render
      // inside it is a fresh chance to trip the loop limit. Read before the
      // reload below, which is what the listener would not survive.
      expect(await evaluate(cdp, 'window.__resizeObserverErrors')).toEqual([]);
      expect(await evaluate(cdp, "document.querySelector('#statusText').textContent")).not.toContain(
        'ResizeObserver',
      );

      // The pin is the reader's, so it survives a reload; the auto-hidden set
      // around it is planned again from the wrap it finds.
      await page.navigate();
      await waitForSampleCaptureAction(cdp);
      await watchResizeObserverErrors();
      expect(await activateSampleCapture(cdp)).toBeGreaterThan(1);
      await settleLayout(cdp);
      const reloaded = await readThroughFreshMenu();
      expect(reloaded.headerIds).toContain(pinnedId);
      expect(JSON.parse(reloaded.storedPins)).toContain(pinnedId);
      expectAutoHideDifferenceIsVisible(reloaded, '1280 after a reload');
      // The fresh load plans the fit from scratch, so it is its own chance to
      // trip the loop limit — this listener is the reloaded page's own.
      expect(await evaluate(cdp, 'window.__resizeObserverErrors')).toEqual([]);
      expect(await evaluate(cdp, "document.querySelector('#statusText').textContent")).not.toContain(
        'ResizeObserver',
      );

      // The pin is undone from the row that set it. Not a second control: the
      // same row, which now names the state it produced. Without it the pin is
      // a one-way door — nothing on screen says it is in force and nothing
      // takes it back.
      const clickPinRow = async (columnId) => {
        await evaluate(
          cdp,
          `(() => {
            const menu = document.querySelector('#columnsMenu');
            if (!menu.classList.contains('show')) document.querySelector('#columnsBtn').click();
            menu.querySelector('[data-pin-column-id="' + ${JSON.stringify(columnId)} + '"]').click();
            return true;
          })()`,
        );
        await settleLayout(cdp);
      };
      expect(reloaded.pinnedRowIds).toContain(pinnedId);
      await clickPinRow(pinnedId);
      const unpinned = await readThroughFreshMenu();
      expect(JSON.parse(unpinned.storedPins || '[]')).not.toContain(pinnedId);
      // The offer standing, not taken: the other half of the pair.
      const offeredLabels = unpinned.pinRowLabels.filter((row) => row[1] !== 'Always shown — undo');
      expect(offeredLabels.length).toBeGreaterThan(0);
      for (const [columnId, text, ariaLabel] of offeredLabels) {
        expect([columnId, text]).toEqual([columnId, 'Show anyway']);
        expect([columnId, ariaLabel]).toEqual([columnId, expect.stringMatching(/ anyway$/)]);
      }
      expect(unpinned.pinnedRowIds).not.toContain(pinnedId);
      expect(unpinned.headerIds).not.toContain(pinnedId);
      expectAutoHideDifferenceIsVisible(unpinned, '1280 after undoing the pin');
      expect(await evaluate(cdp, "document.querySelector('#statusText').textContent")).toContain(
        'can be hidden to fit again',
      );

      // A column the reader hides by hand loses its pin with it. Left behind,
      // re-ticking the column would bring it back permanently exempt from the
      // fit, with nothing on screen saying why it never steps aside again.
      await clickPinRow(pinnedId);
      const repinned = await readThroughFreshMenu();
      expect(JSON.parse(repinned.storedPins)).toContain(pinnedId);

      // Reset restores the factory layout, and a pin is a choice like
      // visibility: it goes with it. Left behind, the column comes back
      // invisibly exempt from the fit with nothing on screen saying why.
      const afterReset = await evaluate(
        cdp,
        `(() => {
          document.querySelector('#columnsBtn').click();
          const menu = document.querySelector('#columnsMenu');
          const before = localStorage.getItem('networkPlus.colPins.v1');
          const reset = Array.from(menu.querySelectorAll('button')).find(
            (button) => button.textContent.trim() === 'Reset',
          );
          if (!reset) throw new Error('Reset was not found in the Columns menu.');
          reset.click();
          return { before, after: localStorage.getItem('networkPlus.colPins.v1') };
        })()`,
      );
      // Not vacuous: there was a pin for Reset to clear.
      expect(JSON.parse(afterReset.before)).toContain(pinnedId);
      expect(JSON.parse(afterReset.after || '[]')).toEqual([]);
      const clickCheckbox = async (columnId) => {
        await evaluate(
          cdp,
          `(() => {
            const menu = document.querySelector('#columnsMenu');
            if (!menu.classList.contains('show')) document.querySelector('#columnsBtn').click();
            menu.querySelector('[data-column-id="' + ${JSON.stringify(columnId)} + '"]').click();
            return true;
          })()`,
        );
        await settleLayout(cdp);
      };
      await clickCheckbox(pinnedId);
      const hiddenByHand = await readThroughFreshMenu();
      expect(hiddenByHand.checkedIds).not.toContain(pinnedId);
      expect(JSON.parse(hiddenByHand.storedPins || '[]')).not.toContain(pinnedId);
      await clickCheckbox(pinnedId);
      const reticked = await readThroughFreshMenu();
      expect(reticked.checkedIds).toContain(pinnedId);
      expect(JSON.parse(reticked.storedPins || '[]')).not.toContain(pinnedId);
      // Back to droppable, exactly as it was before it was ever pinned.
      expect(reticked.headerIds).toEqual(unpinned.headerIds);
      expectAutoHideDifferenceIsVisible(reticked, '1280 after hiding and re-showing a pinned column');

      // The opt-out row is indented past the ☑ glyph of the checkbox it hangs
      // under. Both measures are read back, never written down: a browser
      // minimum font size lifts every computed size in this menu at once, and
      // an indent that did not lift with the glyph would sit on top of it.
      const measurePinRowIndent = () =>
        evaluate(
          cdp,
          `(() => {
            const menu = document.querySelector('#columnsMenu');
            if (!menu.classList.contains('show')) document.querySelector('#columnsBtn').click();
            const row = menu.querySelector('.columns-show-anyway');
            const item = row.previousElementSibling;
            const range = document.createRange();
            // The checkbox glyph and the space after it, measured as painted.
            range.setStart(item.firstChild, 0);
            range.setEnd(item.firstChild, 2);
            const glyph = range.getBoundingClientRect();
            const rowBox = row.getBoundingClientRect();
            const rowStyle = getComputedStyle(row);
            return {
              glyphRight: Math.round(glyph.right),
              glyphWidth: Math.round(glyph.width),
              labelLeft: Math.round(rowBox.left + parseFloat(rowStyle.paddingLeft)),
              rowFontSize: Math.round(parseFloat(rowStyle.fontSize)),
              itemFontSize: Math.round(parseFloat(getComputedStyle(item).fontSize)),
            };
          })()`,
        );
      const indentAtDefault = await measurePinRowIndent();
      expect(['default font', indentAtDefault.labelLeft >= indentAtDefault.glyphRight]).toEqual([
        'default font',
        true,
      ]);
      await evaluate(
        cdp,
        `(() => {
          const style = document.createElement('style');
          style.id = '__oversizedMenuFont';
          // !important on purpose: a browser minimum font size lifts the row
          // and the checkbox together, and this is the only way to reproduce
          // that from a stylesheet.
          style.textContent = '.context-menu-item{font-size:22px !important}';
          document.head.appendChild(style);
          return true;
        })()`,
      );
      await settleLayout(cdp);
      const indentAtLargeFont = await measurePinRowIndent();
      expect(['22px font', indentAtLargeFont.labelLeft >= indentAtLargeFont.glyphRight]).toEqual([
        '22px font',
        true,
      ]);
      // Not vacuous: the glyph really did grow, so the indent really did have
      // to grow with it.
      expect(indentAtLargeFont.glyphWidth).toBeGreaterThan(indentAtDefault.glyphWidth);
      expect(indentAtLargeFont.rowFontSize).toBeGreaterThan(indentAtDefault.rowFontSize);
      await evaluate(cdp, "document.querySelector('#__oversizedMenuFont').remove(); true");
      await settleLayout(cdp);
      await evaluate(
        cdp,
        `(() => {
          const menu = document.querySelector('#columnsMenu');
          if (menu.classList.contains('show')) document.querySelector('#columnsBtn').click();
          return true;
        })()`,
      );

      // The column the rows are ordered by is the column that explains the
      // order, so the wrap may not drop it. Sorted at a width that holds
      // everything, then narrowed to one that does not.
      await resizeTo(1920, 800);
      await evaluate(cdp, "document.querySelector('th[data-col-id=\"duration\"]').click(); true");
      await settleLayout(cdp);
      const sortedWide = await readThroughFreshMenu();
      expect(sortedWide.sortedColumnId).toBe('duration');
      await resizeTo(980, 800);
      const sortedNarrow = await readThroughFreshMenu();
      expect(sortedNarrow.wrapClientWidth).toBeLessThan(sortedWide.wrapClientWidth);
      expect(sortedNarrow.sortedColumnId).toBe('duration');
      expect(sortedNarrow.headerIds).toContain('duration');
      expect(sortedNarrow.sortIndicatorColumnIds).toEqual(['duration']);
      expectAutoHideDifferenceIsVisible(sortedNarrow, '980 sorted by Duration');
      // Painted is not the same as legible, and legible is not the same as
      // attached. The arrow is the whole on-screen explanation of the order,
      // so it has to be inside the cell the browser paints AND beside the
      // label it annotates — parked against the right edge it survived the
      // ellipsis but sat a whole cell away on a wide column. Both are
      // measured, never written down: every number here is font-derived and
      // CI renders with fallback fonts wider than this machine's.
      const measureSortArrow = (columnId) =>
        evaluate(
          cdp,
          `(() => {
            const th = document.querySelector('thead th[data-col-id="${columnId}"]');
            const indicator = th.querySelector('.sort-indicator');
            const label = th.querySelector('.column-header-label');
            const thBox = th.getBoundingClientRect();
            const arrow = indicator.getBoundingClientRect();
            const labelBox = label.getBoundingClientRect();
            return {
              arrowWidth: Math.round(arrow.width),
              arrowRightInCell: Math.round(arrow.right - thBox.left),
              cellRight: th.clientWidth,
              // Positive and no wider than the arrow itself: beside the
              // label, in the reading order, not somewhere else in the cell.
              gapAfterLabel: Math.round(arrow.left - labelBox.right),
              labelEllipsised: label.scrollWidth > label.clientWidth + 1,
            };
          })()`,
        );
      const expectArrowBesideLabel = (measure, at) => {
        expect([at, 'inside the cell', measure.arrowRightInCell <= measure.cellRight]).toEqual([
          at,
          'inside the cell',
          true,
        ]);
        expect([at, 'after the label', measure.gapAfterLabel >= 0]).toEqual([
          at,
          'after the label',
          true,
        ]);
        expect([at, 'beside the label', measure.gapAfterLabel <= measure.arrowWidth]).toEqual([
          at,
          'beside the label',
          true,
        ]);
      };
      const arrowAtDefault = await measureSortArrow('duration');
      expectArrowBesideLabel(arrowAtDefault, 'default font, narrow column');
      // The label may or may not be ellipsised across browser/font
      // renderers; the geometry assertion above is the portable contract.
      await evaluate(
        cdp,
        `(() => {
          const style = document.createElement('style');
          style.id = '__oversizedSortFont';
          style.textContent = '.title-row th{font-size:20px !important;letter-spacing:2px !important}';
          document.head.appendChild(style);
          return true;
        })()`,
      );
      await settleLayout(cdp);
      const arrowAtLargeFont = await measureSortArrow('duration');
      expectArrowBesideLabel(arrowAtLargeFont, '20px font, narrow column');
      expect(arrowAtLargeFont.arrowWidth).toBeGreaterThan(arrowAtDefault.arrowWidth);
      await evaluate(cdp, "document.querySelector('#__oversizedSortFont').remove(); true");
      await settleLayout(cdp);

      // And on a wide column, which is where parking the arrow at the right
      // edge left it a whole cell away from the word it belongs to. Path is
      // the elastic column, so at 1920 it is the widest thing on screen.
      await resizeTo(1920, 800);
      await evaluate(cdp, "document.querySelector('th[data-col-id=\"path\"]').click(); true");
      await settleLayout(cdp);
      const arrowOnWideColumn = await measureSortArrow('path');
      expectArrowBesideLabel(arrowOnWideColumn, '1920 sorted by Path');
      // Not vacuous: the cell really does run on far past the arrow, so an
      // arrow at the right edge would have measured completely differently.
      expect([
        '1920 sorted by Path',
        arrowOnWideColumn.cellRight - arrowOnWideColumn.arrowRightInCell >
          arrowOnWideColumn.arrowWidth * 10,
      ]).toEqual(['1920 sorted by Path', true]);
      expect(['1920 sorted by Path', arrowOnWideColumn.labelEllipsised]).toEqual([
        '1920 sorted by Path',
        false,
      ]);
      // Back to the sort and the wrap the rest of this test expects. Duration
      // is chosen while the wide wrap still paints it: at 980 it is on screen
      // only because it is the sort key, so it cannot be clicked there.
      await evaluate(cdp, "document.querySelector('th[data-col-id=\"duration\"]').click(); true");
      await settleLayout(cdp);
      await resizeTo(980, 800);
      expect((await readThroughFreshMenu()).sortedColumnId).toBe('duration');

      // Not vacuous, and the protection is released the moment the reader
      // sorts by something else: at this very wrap, ordered by a column that
      // needs no exemption, Duration is one of the columns the wrap drops.
      await evaluate(cdp, "document.querySelector('th[data-col-id=\"domain\"]').click(); true");
      await settleLayout(cdp);
      const sortedByDomain = await readThroughFreshMenu();
      expect(sortedByDomain.sortedColumnId).toBe('domain');
      expect(sortedByDomain.wrapClientWidth).toBe(sortedNarrow.wrapClientWidth);
      expect(sortedByDomain.headerIds).not.toContain('duration');
      expectAutoHideDifferenceIsVisible(sortedByDomain, '980 sorted by Domain');

      // A column drag suppresses the re-plan, because a render mid-gesture
      // destroys the <th> the mousedown closed over. The release for that
      // suppression cannot live only in the document's mouseup: a pointer let
      // go outside the frame never delivers one, and the fit would then be
      // suppressed for the rest of the session.
      await resizeTo(1280, 800);
      const beforeDrag = await readThroughFreshMenu();
      expect(droppedIn(beforeDrag).length).toBeGreaterThan(0);
      await evaluate(
        cdp,
        `(() => {
          const resizer = document.querySelector('th[data-col-id="domain"] .col-resizer');
          const box = resizer.getBoundingClientRect();
          resizer.dispatchEvent(
            new MouseEvent('mousedown', { bubbles: true, clientX: Math.round(box.left), clientY: Math.round(box.top) }),
          );
          return true;
        })()`,
      );
      await resizeTo(1920, 800);
      const whileHeld = await readThroughFreshMenu();
      expect(whileHeld.wrapClientWidth).toBeGreaterThan(beforeDrag.wrapClientWidth);
      expect(whileHeld.headerIds).toEqual(beforeDrag.headerIds);
      // The frame taking the focus away is the release this gesture gets.
      await evaluate(cdp, "window.dispatchEvent(new Event('blur')); true");
      await settleLayout(cdp);
      const afterRelease = await readThroughFreshMenu();
      expect(afterRelease.headerIds.length).toBeGreaterThan(whileHeld.headerIds.length);
      expectAutoHideDifferenceIsVisible(afterRelease, '1920 after a drag released outside the frame');

      expect(await evaluate(cdp, 'window.__resizeObserverErrors')).toEqual([]);
      expect(await evaluate(cdp, "document.querySelector('#statusText').textContent")).not.toContain(
        'ResizeObserver',
      );
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

// Where the focus actually is, named by what holds it rather than by an id
// the header row does not have: 'th:<column>' for a header, 'resizer:<column>'
// for one of its separators, the element id otherwise, and the bare tag name
// for <body> — which is the answer this whole test exists to forbid.
const HEADER_FOCUS_MEASURE = `(() => {
  const active = document.activeElement;
  const resizer = active && active.classList && active.classList.contains('col-resizer');
  const header = active && active.closest ? active.closest('th[data-col-id]') : null;
  return {
    headerIds: Array.from(document.querySelectorAll('thead th[data-col-id]')).map(
      (th) => th.dataset.colId,
    ),
    focus: header ? (resizer ? 'resizer:' : 'th:') + header.dataset.colId : (active && active.id) || (active && active.tagName) || null,
    storedTypeWidth:
      (JSON.parse(localStorage.getItem('networkPlus.cols') || '[]').find(
        (column) => column.id === 'type',
      ) || {}).width ?? null,
    // The painted width, which exists before anything has saved a preference.
    typeStyleWidth: (() => {
      const th = document.querySelector('thead th[data-col-id="type"]');
      return th ? Math.round(parseFloat(th.style.width)) : null;
    })(),
    storedPins: localStorage.getItem('networkPlus.colPins.v1'),
  };
})()`;

// One concern per test: the original single journey ran five of them, took
// longer than the 90s budget, and reported one failure for whichever of the
// five broke. Each of these ends well inside the budget and names its own
// defect. The three share HEADER_FOCUS_MEASURE above.
browserTest(
  'the header row hands focus to a neighbour when the wrap drops the focused column',
  async () => {
    const page = await launchPanelPage({ executable: browserExecutable, width: 1600, height: 900 });
    const { cdp } = page;
    try {
      // The focus moves are the point of the test, so this is the focused
      // DevTools panel a reader is actually tabbing through.
      await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
      await waitForSampleCaptureAction(cdp);
      expect(await activateSampleCapture(cdp)).toBeGreaterThan(1);
      await settleLayout(cdp);

      const wide = await evaluate(cdp, HEADER_FOCUS_MEASURE);
      expect(wide.headerIds).toContain('type');
      await evaluate(cdp, "document.querySelector('thead th[data-col-id=\"type\"]').focus(); true");
      expect((await evaluate(cdp, HEADER_FOCUS_MEASURE)).focus).toBe('th:type');

      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 900,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await settleLayout(cdp);
      const afterDrop = await evaluate(cdp, HEADER_FOCUS_MEASURE);
      // Not vacuous: the column the focus was on really did go.
      expect(afterDrop.headerIds).not.toContain('type');
      // Left alone the browser drops focus to <body> and the reader loses
      // their place in the grid entirely.
      expect(afterDrop.focus).not.toBe('BODY');
      // Wherever it landed, it landed on a header that is really painted —
      // not on a separator, which would resize a column nobody asked about.
      expect(afterDrop.focus.startsWith('th:')).toBe(true);
      expect(afterDrop.headerIds).toContain(afterDrop.focus.slice('th:'.length));
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'a keyboard column resize keeps its column until the focus leaves the separator',
  async () => {
    const page = await launchPanelPage({ executable: browserExecutable, width: 1600, height: 900 });
    const { cdp } = page;
    try {
      await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
      await waitForSampleCaptureAction(cdp);
      expect(await activateSampleCapture(cdp)).toBeGreaterThan(1);
      await settleLayout(cdp);

      // Type is a P3 column and droppable at this wrap, so the re-plan below
      // has a reason to want it gone.
      const beforeGesture = await evaluate(cdp, HEADER_FOCUS_MEASURE);
      expect(beforeGesture.headerIds).toContain('type');
      await evaluate(cdp, "document.querySelector('thead th[data-col-id=\"type\"] .col-resizer').focus(); true");
      expect((await evaluate(cdp, HEADER_FOCUS_MEASURE)).focus).toBe('resizer:type');
      for (let step = 0; step < 12; step += 1) {
        // Shift is the large step: twelve of them take Type well past what
        // this wrap can hold.
        await pressKey(cdp, 'ArrowRight', 'ArrowRight', 39, 8);
      }
      await settleLayout(cdp);

      const duringGesture = await evaluate(cdp, HEADER_FOCUS_MEASURE);
      // A re-plan that drops the column under the reader's hand ends the
      // gesture and strands the focus that was stepping the width.
      expect(duringGesture.focus).toBe('resizer:type');
      expect(duringGesture.headerIds).toContain('type');
      // The steps really landed, and really made Type too wide for the wrap:
      // without that the re-plan had nothing to drop and this proves nothing.
      expect(duringGesture.typeStyleWidth).toBeGreaterThan(beforeGesture.typeStyleWidth);
      expect(duringGesture.storedTypeWidth).toBe(duringGesture.typeStyleWidth);
      // Other columns went instead — the exemption is one column wide.
      expect(duringGesture.headerIds.length).toBeLessThan(beforeGesture.headerIds.length);

      // And the exemption is scoped to the gesture, not latched onto the
      // column: the moment the focus leaves the separator, the next re-plan
      // drops the same over-wide column at the same wrap.
      await evaluate(cdp, "document.querySelector('#searchToggleBtn').focus(); true");
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1299,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await settleLayout(cdp);
      const afterGesture = await evaluate(cdp, HEADER_FOCUS_MEASURE);
      expect(afterGesture.focus).toBe('searchToggleBtn');
      expect(afterGesture.headerIds).not.toContain('type');
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'column pins drop ids that no longer exist, and hiding every column clears them',
  async () => {
    // Seeded before panel.js runs rather than written and reloaded: the
    // reload was the slowest step of the journey these tests were split out
    // of, and it proved nothing this seed does not.
    const page = await launchPanelPage({
      executable: browserExecutable,
      width: 1300,
      height: 900,
      initScript:
        "localStorage.setItem('networkPlus.colPins.v1', JSON.stringify(['type', 'ghostColumn', '']));",
    });
    const { cdp } = page;
    try {
      await waitForSampleCaptureAction(cdp);
      expect(await activateSampleCapture(cdp)).toBeGreaterThan(1);
      await settleLayout(cdp);

      // A pin for a column that no longer exists can never be seen or undone,
      // because the menu only ever lists real columns. Such ids are dropped
      // as the set is read, and the store converges instead of carrying them.
      const loaded = await evaluate(cdp, HEADER_FOCUS_MEASURE);
      expect(JSON.parse(loaded.storedPins)).toEqual(['type']);

      // 'Deselect all' hides every column, so it drops every pin — the same
      // thing the per-column untick and Reset already do. A pin left behind
      // comes back invisibly with the column and exempts it from the fit for
      // good, with nothing on screen saying why.
      const deselected = await evaluate(
        cdp,
        `(() => {
          document.querySelector('#columnsBtn').click();
          const menu = document.querySelector('#columnsMenu');
          const before = localStorage.getItem('networkPlus.colPins.v1');
          const deselect = Array.from(menu.querySelectorAll('button')).find(
            (button) => button.textContent.trim() === 'Deselect all',
          );
          if (!deselect) throw new Error('Deselect all was not found in the Columns menu.');
          deselect.click();
          return { before, after: localStorage.getItem('networkPlus.colPins.v1') };
        })()`,
      );
      // Not vacuous: there was a pin to clear.
      expect(JSON.parse(deselected.before)).toEqual(['type']);
      expect(JSON.parse(deselected.after)).toEqual([]);
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

const MATCH_GUTTER_MEASURE = `(() => {
  const th = document.querySelector('thead th[data-col-id="match"]');
  const label = th.querySelector('.column-header-label');
  const stored = JSON.parse(localStorage.getItem('networkPlus.cols') || '[]');
  return {
    order: Array.from(document.querySelectorAll('thead th[data-col-id]')).map((header) => header.dataset.colId).slice(0, 3),
    styleWidth: th.style.width,
    gutterHeader: th.classList.contains('gutter-header'),
    labelClipped: label.getBoundingClientRect().width <= 1,
    ariaLabel: th.getAttribute('aria-label'),
    title: th.title,
    storedMatchWidth: (stored.find((column) => column.id === 'match') || {}).width ?? null,
    storedVersion: localStorage.getItem('networkPlus.cols.v'),
  };
})()`;

browserTest(
  'the Match gutter takes the default width for v3 layouts but keeps a v4 custom width',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      width: 1280,
      height: 800,
      initScript: `if (!localStorage.getItem('__networkPlusSeeded')) {
        localStorage.setItem('__networkPlusSeeded', '1');
        localStorage.setItem('networkPlus.cols', JSON.stringify([
          { id: 'id', visible: true, width: 60 },
          { id: 'match', visible: true, width: 64 },
          { id: 'method', visible: true, width: 80 },
        ]));
        localStorage.setItem('networkPlus.cols.v', '3');
      }`,
    });
    const { cdp } = page;
    // Match is the first column the wrap drops, and 1280 with the details
    // pane open is narrow enough to drop it. This measure is about the
    // gutter's own contract, so it reads it at a width that holds it.
    const closeDetailsPane = async () => {
      await evaluate(
        cdp,
        `(() => {
          const closeButton = document.querySelector('#detailsCloseBtn');
          if (closeButton && !document.querySelector('#details').hidden) closeButton.click();
        })()`,
      );
      await settleLayout(cdp);
    };
    try {
      await waitForSampleCaptureAction(cdp);
      await closeDetailsPane();
      // v3 prefs: the version bump resets Match to the 36px gutter width and
      // keeps the saved order (ID before Match) and the other widths.
      expect(await evaluate(cdp, MATCH_GUTTER_MEASURE)).toEqual({
        order: ['id', 'match', 'method'],
        styleWidth: '36px',
        gutterHeader: true,
        labelClipped: true,
        ariaLabel: 'Match',
        title: 'Match: search and selection state; Alt+Left/Right Arrow to reorder',
        storedMatchWidth: 36,
        storedVersion: '5',
      });

      // v4 prefs: visibility resets, but a user-kept 64px Match width survives.
      await evaluate(
        cdp,
        `(() => {
          localStorage.setItem('networkPlus.cols', JSON.stringify([
            { id: 'match', visible: true, width: 64 },
            { id: 'id', visible: true, width: 60 },
          ]));
          localStorage.setItem('networkPlus.cols.v', '4');
        })()`,
      );
      await page.navigate();
      await waitForSampleCaptureAction(cdp);
      await closeDetailsPane();
      expect(await evaluate(cdp, MATCH_GUTTER_MEASURE)).toEqual({
        order: ['match', 'id', 'method'],
        styleWidth: '64px',
        gutterHeader: false,
        labelClipped: false,
        ariaLabel: 'Match',
        title: 'Match: search and selection state; Alt+Left/Right Arrow to reorder',
        storedMatchWidth: 64,
        storedVersion: '5',
      });

      // Factory defaults: the selected row's ✓ chip and one keyword chip both
      // fit inside the 36px gutter's content box without clipping.
      await evaluate(
        cdp,
        "localStorage.removeItem('networkPlus.cols'); localStorage.removeItem('networkPlus.cols.v');",
      );
      await page.navigate();
      await waitForSampleCaptureAction(cdp);
      expect(await activateSampleCapture(cdp)).toBeGreaterThan(1);
      await settleLayout(cdp);
      await evaluate(
        cdp,
        `(() => {
          const domain = document.querySelector('#tbody tr.selected td[data-col-id="domain"]').textContent.trim();
          document.querySelector('#searchToggleBtn').click();
          const input = document.querySelector('.search-keyword-input');
          input.value = domain;
          input.dispatchEvent(new Event('input', { bubbles: true }));
        })()`,
      );
      await delay(600);
      await settleLayout(cdp);
      const chips = await evaluate(
        cdp,
        `(() => {
          const td = document.querySelector('#tbody tr.selected td[data-col-id="match"]');
          const tdRect = td.getBoundingClientRect();
          const badges = Array.from(td.querySelectorAll('.row-state-badge')).map((badge) => {
            const rect = badge.getBoundingClientRect();
            return { text: badge.textContent.trim(), inside: rect.left >= tdRect.left && rect.right <= tdRect.right };
          });
          return {
            columnWidth: Math.round(tdRect.width),
            clipped: td.scrollWidth > td.clientWidth,
            badges,
          };
        })()`,
      );
      expect(chips).toEqual({
        columnWidth: 36,
        clipped: false,
        badges: [
          { text: '✓', inside: true },
          { text: '1', inside: true },
        ],
      });
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

// Tier 2 UX: the details header names the request in parts (method badge,
// host, middle-ellipsised pathname, query count), copies its sanitized URL,
// and a summary strip under it keeps the response facts visible on every tab.
const DETAILS_HEADER_MEASURE = `(() => {
  const title = document.querySelector('#detailsTitle');
  const pathEl = title.querySelector('.details-title-path');
  const summary = document.querySelector('#detailsSummary');
  const details = document.querySelector('#details').getBoundingClientRect();
  const summaryRect = summary.getBoundingClientRect();
  const badge = title.querySelector('.details-title-method');
  const query = title.querySelector('.details-title-query');
  return {
    text: title.textContent,
    titleAttr: title.getAttribute('title'),
    badge: badge ? { text: badge.textContent, className: badge.className } : null,
    host: title.querySelector('.details-title-host')?.textContent ?? null,
    path: pathEl ? pathEl.textContent : null,
    pathClipped: pathEl ? pathEl.scrollWidth > pathEl.clientWidth : null,
    titleClipped: title.scrollWidth > title.clientWidth,
    query: query ? { text: query.textContent, title: query.title } : null,
    copyHidden: document.querySelector('#detailsCopyUrlBtn').hidden,
    copyLabel: document.querySelector('#detailsCopyUrlBtn').getAttribute('aria-label'),
    summaryHidden: summary.hidden,
    summaryItems: Array.from(summary.children).map((item) => ({ text: item.textContent, className: item.className })),
    summaryInsidePane: summary.hidden || (summaryRect.left >= details.left && summaryRect.right <= details.right + 0.5),
    summaryOverflows: summary.scrollWidth > summary.clientWidth,
    responseInfoKeys: Array.from(document.querySelectorAll('#res-headers .kv .key')).map((key) => key.textContent),
    requestInfoKeys: Array.from(document.querySelector('#req-headers .kv').querySelectorAll(':scope > .key')).map(
      (key) => key.textContent,
    ),
  };
})()`;

// Read actual label and badge colors over their composited grounds. The
// tab background is translucent when active; the badge has its own ground.
// The inspector tabs that carry a count, pinned here as a literal. The
// marker expectation below is derived from THIS list, never read back from
// the data-count attribute that draws the marker: an expectation taken from
// its own driver agrees with whatever the panel does. Headers, Body and Raw
// hold one document or none, so an empty one takes an en dash rather than a
// "0" that would read as a count of zero items.
const COUNTED_INSPECTOR_TABS = ['req-query', 'req-cookies', 'res-cookies'];

const TAB_SIGNAL_PRESENTATION_MEASURE = `(() => {
  const parse = (value) => value.match(/[\\d.]+/g).map(Number);
  const composite = (front, back, opacity = 1) => {
    const alpha = (front[3] ?? 1) * opacity;
    return front.slice(0, 3).map((channel, index) => channel * alpha + back[index] * (1 - alpha));
  };
  const luminance = (rgb) =>
    rgb.slice(0, 3).reduce((total, channel, index) => {
      const srgb = channel / 255;
      const linear = srgb <= 0.03928 ? srgb / 12.92 : Math.pow((srgb + 0.055) / 1.055, 2.4);
      return total + linear * [0.2126, 0.7152, 0.0722][index];
    }, 0);
  const ratio = (a, b) => {
    const lighter = Math.max(luminance(a), luminance(b));
    const darker = Math.min(luminance(a), luminance(b));
    return (lighter + 0.05) / (darker + 0.05);
  };
  return Array.from(document.querySelectorAll('#req-tab-bar,#res-tab-bar')).flatMap((bar) => {
    const surface = parse(getComputedStyle(bar).backgroundColor);
    return Array.from(bar.querySelectorAll('.tab-btn')).map((button) => {
      const style = getComputedStyle(button);
      const signal = getComputedStyle(button, '::after');
      const labelGround = composite(parse(style.backgroundColor), surface);
      const labelInk = composite(parse(style.color), labelGround, Number(style.opacity));
      const signalGround = composite(parse(signal.backgroundColor), labelGround);
      const signalInk = composite(parse(signal.color), signalGround, Number(style.opacity) * Number(signal.opacity));
      return {
        tab: button.dataset.tab,
        label: button.textContent,
        count: button.dataset.count ?? null,
        counted: button.hasAttribute('data-count'),
        empty: button.classList.contains('is-empty'),
        active: button.classList.contains('active'),
        selected: button.getAttribute('aria-selected'),
        tabIndex: button.tabIndex,
        opacity: style.opacity,
        transitionProperty: style.transitionProperty,
        labelColor: style.color,
        labelRatio: Number(ratio(labelInk, labelGround).toFixed(2)),
        marker: signal.content,
        markerColor: signal.color,
        markerRatio: signal.content === 'none' ? null : Number(ratio(signalInk, signalGround).toFixed(2)),
        markerBackgroundOpaque: (parse(signal.backgroundColor)[3] ?? 1) === 1,
        markerBorderStyle: signal.borderStyle,
        markerBorderWidth: signal.borderLeftWidth,
        markerRadius: signal.borderRadius,
        markerMargin: signal.marginLeft,
      };
    });
  });
})()`;

// Counts ResizeObservers that are alive right now: constructed minus
// disconnected. A pane that builds a fresh observer per render leaks two to
// four per row selection, which is invisible in the DOM and only shows here.
const RESIZE_OBSERVER_CENSUS_INIT_SCRIPT = `(() => {
  const Native = window.ResizeObserver;
  let live = 0;
  globalThis.__networkPlusLiveResizeObservers = () => live;
  window.ResizeObserver = class extends Native {
    constructor(callback) {
      super(callback);
      this.__networkPlusCounted = true;
      live += 1;
    }
    disconnect() {
      if (this.__networkPlusCounted) {
        this.__networkPlusCounted = false;
        live -= 1;
      }
      return super.disconnect();
    }
  };
})();`;

const CLIPBOARD_CAPTURE_INIT_SCRIPT = `(() => {
  globalThis.__networkPlusCopied = [];
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText(text) {
        globalThis.__networkPlusCopied.push(text);
        return Promise.resolve();
      },
    },
  });
})();`;

// Waits, inside the page, for the thing an assertion is about instead of
// sleeping a fixed stretch against the 150ms pane-search debounce. The old
// stretch stays as the timeout, so the wait can only get shorter: when the
// observable never moves this degrades to exactly the sleep it replaced.
const WAIT_FOR_IN_PAGE = `
  const waitFor = async (predicate, timeoutMs) => {
    const deadline = Date.now() + timeoutMs;
    while (!predicate() && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    return predicate();
  };
`;

const WAIT_FOR_CAPTURE_ROWS_IN_PAGE = `${WAIT_FOR_IN_PAGE}
  const waitForCaptureRows = async (minimum) => {
    const countRows = () => document.querySelectorAll('#tbody tr[data-row-id]').length;
    if (!(await waitFor(() => countRows() >= minimum, 3000))) {
      throw new Error('Expected at least ' + minimum + ' captured rows; found ' + countRows() +
        ' with page visibility ' + document.visibilityState + '.');
    }
    return countRows();
  };
`;

const LIVE_CAPTURE_INIT_SCRIPT = `(() => {
  const chromeApi = globalThis.chrome || {};
  chromeApi.storage = {
    local: {
      get(_keys, callback) {
        callback({});
      },
      set(_value, callback) {
        if (callback) callback();
      },
    },
  };
  chromeApi.runtime = {
    lastError: null,
    getManifest() {
      return { version: '1.6.0' };
    },
  };
  chromeApi.devtools = {
    network: {
      onRequestFinished: {
        addListener(listener) {
          globalThis.__networkPlusLiveListener = listener;
        },
      },
    },
    panels: {
      openResource() {},
    },
  };
  globalThis.chrome = chromeApi;
})();`;

browserTest(
  'failed response prefetch stays on its row and recovers only on explicit retry',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      initScript: LIVE_CAPTURE_INIT_SCRIPT + "localStorage.setItem('networkPlus.lang', 'en');",
    });
    const { cdp } = page;
    const errors = [];
    cdp.onEvent('Runtime.consoleAPICalled', ({ type, args }) => {
      if (type === 'error') errors.push(args.map(({ value, description }) => value ?? description).join(' '));
    });
    cdp.onEvent('Runtime.exceptionThrown', ({ exceptionDetails }) => {
      errors.push(exceptionDetails.exception?.description || exceptionDetails.text);
    });
    const read = () => evaluate(cdp, `({
      rows: [...document.querySelectorAll('#tbody tr[data-row-id]')].map((row) => ({
        id: row.dataset.rowId,
        status: row.querySelector('[data-col-id="status"]').textContent.trim(),
        badges: row.querySelectorAll('.response-body-issue-badge').length,
      })),
      count: document.querySelector('#counter').textContent,
      successful: document.querySelector('[data-status-facet="2xx"] .analysis-count').textContent,
      bodyFailures: document.querySelector('#responseBodyIssuesFilter .analysis-count').textContent,
      bodyFilterPressed: document.querySelector('#responseBodyIssuesFilter').getAttribute('aria-pressed'),
      issue: Boolean(document.querySelector('#responseBodyIssue')?.getClientRects().length),
      reason: document.querySelector('#responseBodyIssueReason')?.textContent.trim() || '',
      canRetry: document.querySelector('#retryResponseBody')?.disabled === false &&
        document.querySelector('#retryResponseBody').getClientRects().length > 0,
      attempts: window.bodyRetryFixture.attempts,
      lateErrorReads: window.bodyRetryFixture.lateErrorReads,
      body: document.querySelector('#res-body').textContent,
      raw: document.querySelector('#res-raw').textContent,
    })`);
    const waitForState = async (description, isReady, timeoutMs = 2500) => {
      const deadline = Date.now() + timeoutMs;
      let observed;
      do {
        observed = await read();
        if (isReady(observed)) return observed;
        await delay(50);
      } while (Date.now() < deadline);
      throw new Error(description + '; last observed ' + JSON.stringify(observed));
    };
    try {
      await waitForLiveNetworkListener(cdp);
      await evaluate(cdp, `(() => {
        const fixture = window.bodyRetryFixture = { attempts: 0, lateErrorReads: 0 };
        const emit = (id, getContent) => window.__networkPlusLiveListener({
          startedDateTime: new Date(1704067200000 + id).toISOString(),
          time: 10,
          request: { method: 'GET', url: 'https://example.test/body-retry/' + id, headers: [] },
          response: {
            status: 200, statusText: 'OK', headers: [], bodySize: 21,
            content: { size: 21, mimeType: 'text/plain' },
          },
          timings: { wait: 10 },
          getContent,
        });
        const replyWithError = (callback, onRead) => {
          Object.defineProperty(chrome.runtime, 'lastError', {
            configurable: true,
            get() {
              if (onRead) onRead();
              return { message: 'Fixture DevTools error detail' };
            },
          });
          try {
            callback(undefined, '');
          } finally {
            Object.defineProperty(chrome.runtime, 'lastError', {
              configurable: true, writable: true, value: null,
            });
          }
        };
        emit(1, (callback) => {
          fixture.attempts += 1;
          if (fixture.attempts === 1) {
            fixture.replyAfterTimeout = () => replyWithError(callback, () => { fixture.lateErrorReads += 1; });
          } else if (fixture.attempts === 2) {
            replyWithError(callback);
          } else {
            callback('Recovered response content', '');
          }
        });
        emit(2, (callback) => callback('Other response content', ''));
      })()`);
      const first = await waitForState('both requests captured before the prefetch times out',
        ({ rows, attempts }) => rows.length === 2 && attempts === 1);
      expect(first).toMatchObject({
        rows: [{ id: '1', status: '200', badges: 0 }, { id: '2', status: '200', badges: 0 }],
        count: '2 requests', successful: '2', issue: false,
      });
      const timedOut = await waitForState('only the failed row marked after timeout',
        ({ rows, bodyFailures }) => rows[0]?.badges === 1 && bodyFailures === '1', 15000);
      expect(timedOut).toMatchObject({
        rows: [{ id: '1', status: '200', badges: 1 }, { id: '2', status: '200', badges: 0 }],
        count: first.count, successful: first.successful, issue: false, attempts: 1,
      });
      await evaluate(cdp, `window.bodyRetryFixture.replyAfterTimeout();
        document.querySelector('#tbody tr[data-row-id="1"]').click();`);
      const selected = await waitForState('selected failure exposes its retry',
        ({ issue, canRetry }) => issue && canRetry);
      expect(selected.attempts).toBe(1);
      expect(selected.lateErrorReads).toBeGreaterThan(0);
      expect(selected.reason).toMatch(/timed out|took too long/i);

      await evaluate(cdp, `window.__networkPlusLiveListener({
        startedDateTime: new Date(1704067200003).toISOString(),
        time: 10,
        request: { method: 'GET', url: 'wss://example.test/body-retry/3', headers: [] },
        response: { status: 101, headers: [], content: { size: 0, text: '' } },
      })`);
      await waitForState('the WebSocket request is available to select', ({ rows }) => rows.length === 3);
      expect(await evaluate(cdp, `document.querySelector('#request-row-3').click();
        document.querySelector('#responseBodyIssue').hidden &&
        !document.querySelector('#ws-messages-panel').hidden`)).toBe(true);
      await evaluate(cdp, "document.querySelector('#request-row-1').click()");
      const beforeRetry = await waitForState('reselecting the failed request restores its warning',
        ({ issue, canRetry }) => issue && canRetry);
      expect(beforeRetry.attempts).toBe(1);

      await evaluate(cdp, "document.querySelector('#responseBodyIssuesFilter').click()");
      const onlyFailed = await waitForState('failed-body filter keeps the successful HTTP status',
        ({ rows, bodyFilterPressed }) => rows.length === 1 && bodyFilterPressed === 'true');
      expect(onlyFailed.rows).toEqual(timedOut.rows.slice(0, 1));
      expect(onlyFailed).toMatchObject({ successful: '2', bodyFailures: '1' });

      await evaluate(cdp, "document.querySelector('#retryResponseBody').click()");
      const stillFailed = await waitForState('failed retry leaves the same request retryable',
        ({ attempts, issue, canRetry, reason }) => attempts === 2 && issue && canRetry && reason !== selected.reason);
      expect(stillFailed).toMatchObject({ rows: onlyFailed.rows, successful: first.successful, bodyFailures: '1' });
      expect(stillFailed.reason).toMatch(/devtools|browser/i);

      await evaluate(cdp, "document.querySelector('#retryResponseBody').click()");
      const recovered = await waitForState('successful retry restores the body and leaves the failed-body filter empty',
        ({ body, issue, rows, bodyFailures }) => body.includes('Recovered response content') && !issue && rows.length === 0 && bodyFailures === '0');
      expect(recovered).toMatchObject({ attempts: 3, successful: first.successful, bodyFilterPressed: 'true' });
      await evaluate(cdp, "document.querySelector('#responseBodyIssuesFilter').click()");
      expect((await read()).rows).toEqual(beforeRetry.rows.map((row) => ({ ...row, badges: 0 })));
      expect(recovered.raw).toContain('Recovered response content');
      expect(await evaluate(cdp, `(() => {
        document.querySelector('#settingsBtn').click();
        const open = document.querySelector('#settingsDialog').open;
        document.querySelector('#settingsCloseBtn').click();
        return open && !document.querySelector('#settingsDialog').open;
      })()`)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'an old-page body becomes unavailable only after DevTools confirms it is missing',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      initScript: LIVE_CAPTURE_INIT_SCRIPT + `
        localStorage.setItem('networkPlus.lang', 'en');
        window.bodyNavigationListeners = [];
        chrome.devtools.network.onNavigated = {
          addListener(listener) { window.bodyNavigationListeners.push(listener); },
        };
      `,
    });
    const { cdp } = page;
    const waitForState = async (predicate) => {
      const deadline = Date.now() + 6000;
      while (Date.now() < deadline) {
        if (await evaluate(cdp, predicate)) return true;
        await delay(30);
      }
      return false;
    };
    try {
      await waitForLiveNetworkListener(cdp);
      await evaluate(cdp, `(() => {
        const counts = window.bodyNavigationReads = [0, 0];
        const emit = (offset) => window.__networkPlusLiveListener({
          startedDateTime: new Date(1704067200000 + offset).toISOString(),
          time: 10,
          request: { method: 'GET', url: 'https://example.test/body-navigation/' + offset, headers: [] },
          response: { status: 200, headers: [], bodySize: 21, content: { size: 21, mimeType: 'text/plain' } },
          timings: { wait: 10 },
          getContent(callback) {
            if (++counts[offset] === 2 && offset === 1) {
              callback('Retained old-page body', '');
              return;
            }
            chrome.runtime.lastError = { message: counts[offset] === 1
              ? 'Temporary DevTools read failure' : 'No resource with given identifier found' };
            try { callback(undefined, ''); }
            finally { chrome.runtime.lastError = null; }
          },
        });
        emit(0);
        emit(1);
      })()`);
      expect(await waitForState("document.querySelectorAll('.response-body-issue-badge').length === 2")).toBe(true);
      await evaluate(cdp, `window.bodyNavigationListeners.forEach(listener => listener('https://example.test/next'));
        document.getElementById('request-row-1').click();`);
      expect(await evaluate(cdp, "!document.getElementById('retryResponseBody').hidden")).toBe(true);
      await evaluate(cdp, "document.getElementById('retryResponseBody').click()");
      expect(await waitForState(`document.getElementById('retryResponseBody').hidden &&
        document.getElementById('responseBodyIssueReason').textContent.includes('navigated')`)).toBe(true);
      expect(await evaluate(cdp, "document.getElementById('res-body').textContent")).toContain('navigated away');
      await evaluate(cdp, `document.getElementById('request-row-2').click();
        document.getElementById('retryResponseBody').click();`);
      expect(await waitForState("document.getElementById('res-body').textContent.includes('Retained old-page body')")).toBe(true);
      expect(await evaluate(cdp, 'window.bodyNavigationReads')).toEqual([2, 2]);
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

const SPA_NAVIGATION_INIT_SCRIPT = LIVE_CAPTURE_INIT_SCRIPT + `
  localStorage.setItem('networkPlus.lang', 'en');
  window.spaNavigationListeners = [];
  window.spaStaleReads = 0;
  window.spaHar = [];
  window.spaResources = [];
  window.spaResourceAnswers = [];
  chrome.devtools.network.onNavigated = {
    addListener(listener) { window.spaNavigationListeners.push(listener); },
  };
  chrome.devtools.network.getHAR = (callback) => setTimeout(() => callback({ entries: window.spaHar }), 0);
  chrome.devtools.inspectedWindow = {
    getResources: (callback) => window.spaResourceAnswers.push(() => callback(window.spaResources)),
  };
  window.spaEntry = (path, offset) => ({
    startedDateTime: new Date(1704067200000 + offset).toISOString(),
    time: 10,
    request: { method: 'GET', url: 'https://example.test/spa/' + path, headers: [] },
    response: { status: 200, headers: [], bodySize: 9, content: { size: 9, mimeType: 'text/plain' } },
    timings: { wait: 10 },
  });
  // DevTools no longer knows these request ids after the URL change.
  window.spaStale = (callback) => {
    window.spaStaleReads += 1;
    callback(null, '');
  };
`;

browserTest(
  'a URL change that keeps the page reads unread bodies back from DevTools page resources',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      initScript: SPA_NAVIGATION_INIT_SCRIPT,
    });
    const { cdp } = page;
    const waitForState = async (predicate) => {
      const deadline = Date.now() + 6000;
      while (Date.now() < deadline) {
        if (await evaluate(cdp, predicate)) return true;
        await delay(30);
      }
      return false;
    };
    const statusIs = (text) => waitForState(`document.getElementById('statusText').textContent === ${JSON.stringify(text)}`);
    const showBody = (id) => evaluate(cdp, `document.getElementById('request-row-${id}').click();
      document.getElementById('res-tab-body').click();`);
    const bodyShows = (text) => waitForState(`document.getElementById('res-body').textContent.includes(${JSON.stringify(text)})`);
    const answerResources = () => evaluate(cdp, 'window.spaResourceAnswers.splice(0).forEach((answer) => answer())');
    try {
      await waitForLiveNetworkListener(cdp);
      await evaluate(cdp, `(() => {
        // A URL fetched twice cannot name which request DevTools' resource
        // holds, and neither can one the page fetches again while its body
        // is read back.
        const requests = [spaEntry('named', 0), spaEntry('repeated', 1), spaEntry('repeated', 2), spaEntry('reused', 3)];
        window.spaHar = requests.slice();
        window.spaResources = [
          { url: requests[0].request.url, type: 'fetch', getContent: (callback) => callback('read back', '') },
          { url: requests[1].request.url, type: 'fetch', getContent: (callback) => callback('ambiguous', '') },
          {
            url: requests[3].request.url,
            type: 'fetch',
            getContent(callback) {
              const again = spaEntry('reused', 4);
              window.spaHar.push(again);
              window.__networkPlusLiveListener({ ...again, getContent: (read) => read('new reuse', '') });
              callback('old reuse', '');
            },
          },
        ];
        for (const request of requests) window.__networkPlusLiveListener({ ...request, getContent: spaStale });
        window.spaNavigationListeners.forEach((listener) => listener('https://example.test/spa/next'));
      })()`);
      expect(await statusIs('Page navigated; kept 4 requests; 4 response bodies were not retrieved in time.')).toBe(true);
      expect(await waitForState("document.querySelectorAll('#tbody tr[data-row-id]').length === 4")).toBe(true);
      await showBody(1);
      expect(await bodyShows('navigated away')).toBe(true);
      // The selected request shows its body once DevTools answers, without
      // another click.
      await answerResources();
      expect(await bodyShows('read back')).toBe(true);
      expect(await statusIs('Page navigated; kept 5 requests; 3 response bodies were not retrieved in time.')).toBe(true);
      for (const id of [2, 3, 4]) {
        await showBody(id);
        expect(await bodyShows('navigated away')).toBe(true);
      }
      // A request that ends between two samples gets its row at the next one.
      expect(await waitForState("document.getElementById('request-row-5') !== null")).toBe(true);
      await showBody(5);
      expect(await bodyShows('new reuse')).toBe(true);

      // A status shown after the navigation stays; the body still comes back.
      await evaluate(cdp, `(() => {
        const later = spaEntry('later', 5);
        window.spaHar.push(later);
        window.spaResources.push({ url: later.request.url, type: 'fetch', getContent: (callback) => callback('later ok!', '') });
        window.__networkPlusLiveListener({ ...later, getContent: spaStale });
        window.spaNavigationListeners.forEach((listener) => listener('https://example.test/spa/later'));
      })()`);
      expect(await statusIs('Page navigated; kept 6 requests; 1 response bodies were not retrieved in time.')).toBe(true);
      expect(await waitForState("document.getElementById('request-row-6') !== null")).toBe(true);
      await evaluate(cdp, "document.getElementById('pauseBtn').click()");
      expect(await statusIs('Paused')).toBe(true);
      await showBody(6);
      expect(await bodyShows('navigated away')).toBe(true);
      await answerResources();
      expect(await bodyShows('later ok!')).toBe(true);
      expect(await evaluate(cdp, "document.getElementById('statusText').textContent")).toBe('Paused');
      expect(await evaluate(cdp, 'window.spaStaleReads')).toBe(0);
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'a body read already under way when the URL changes is read back too',
  async () => {
    const page = await launchPanelPage({ executable: browserExecutable, initScript: SPA_NAVIGATION_INIT_SCRIPT });
    const { cdp } = page;
    const waitForState = async (predicate) => {
      const deadline = Date.now() + 6000;
      while (Date.now() < deadline) {
        if (await evaluate(cdp, predicate)) return true;
        await delay(30);
      }
      return false;
    };
    const status = () => evaluate(cdp, "document.getElementById('statusText').textContent");
    try {
      await waitForLiveNetworkListener(cdp);
      await evaluate(cdp, `(() => {
        window.spaReads = [];
        const request = spaEntry('in-flight', 0);
        window.spaHar = [request];
        window.spaResources = [{ url: request.request.url, type: 'fetch', getContent: (callback) => callback('in flight', '') }];
        window.__networkPlusLiveListener({ ...request, getContent: (callback) => window.spaReads.push(callback) });
      })()`);
      expect(await waitForState('window.spaReads.length === 1')).toBe(true);
      await evaluate(cdp, "window.spaNavigationListeners.forEach((listener) => listener('https://example.test/spa/next'))");
      const navigated = await status();
      expect(navigated).toMatch(/^Page navigated; kept 1 request/);
      // DevTools answers the read after it forgot the request.
      await evaluate(cdp, "window.spaReads.splice(0).forEach((callback) => callback(null, ''))");
      expect(await waitForState("document.querySelectorAll('.response-body-issue-badge').length === 1")).toBe(true);
      expect(await waitForState('window.spaResourceAnswers.length === 1')).toBe(true);
      await evaluate(cdp, 'window.spaResourceAnswers.splice(0).forEach((answer) => answer())');
      expect(await waitForState("document.querySelectorAll('.response-body-issue-badge').length === 0")).toBe(true);
      await evaluate(cdp, `document.getElementById('request-row-1').click();
        document.getElementById('res-tab-body').click();`);
      expect(await waitForState("document.getElementById('res-body').textContent.includes('in flight')")).toBe(true);
      expect(await status()).toBe(navigated);
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'the sorted column header stays pinned with the others while the rows scroll',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      initScript: LIVE_CAPTURE_INIT_SCRIPT + "localStorage.setItem('networkPlus.lang', 'en');",
    });
    const { cdp } = page;
    try {
      await waitForLiveNetworkListener(cdp);
      const headers = await evaluate(cdp, `(async () => {${WAIT_FOR_IN_PAGE}
        for (let i = 0; i < 200; i++) {
          window.__networkPlusLiveListener({
            startedDateTime: new Date(1704067200000 + i).toISOString(),
            time: 10,
            request: { method: 'GET', url: 'https://example.test/sticky/' + i, headers: [] },
            response: { status: i % 2 ? 200 : 404, headers: [], bodySize: 0, content: { size: 0, mimeType: 'text/plain' } },
            timings: { wait: 10 },
            getContent: (callback) => callback('', ''),
          });
        }
        const wrap = document.getElementById('tableWrap');
        if (!await waitFor(() => document.querySelectorAll('#tbody tr[data-row-id]').length === 200, 4000)) {
          throw new Error('The rows did not arrive.');
        }
        document.querySelector('.title-row th[data-col-id="status"]').click();
        if (!await waitFor(() => document.querySelector('.title-row th[data-col-id="status"].is-sorted'), 2000)) {
          throw new Error('The Status column did not sort.');
        }
        wrap.scrollTop = wrap.scrollHeight;
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const wrapTop = Math.round(wrap.getBoundingClientRect().top);
        const sorted = document.querySelector('.title-row th[data-col-id="status"]');
        const label = sorted.querySelector('.column-header-label').getBoundingClientRect();
        const arrow = sorted.querySelector('.sort-indicator').getBoundingClientRect();
        return {
          scrolled: wrap.scrollTop > 1000,
          tops: Array.from(document.querySelectorAll('.title-row th')).map((th) => [
            th.dataset.colId,
            Math.round(th.getBoundingClientRect().top) - wrapTop,
          ]),
          sortedDisplay: getComputedStyle(sorted).display,
          gapAfterLabel: Math.round(arrow.left - label.right),
          arrowWidth: Math.round(arrow.width),
          arrowInside: arrow.right <= sorted.getBoundingClientRect().right,
        };
      })()`, true);
      expect(headers.scrolled).toBe(true);
      expect(headers.sortedDisplay).toBe('table-cell');
      // Every header, the sorted one included, sits at the top of the grid.
      expect(headers.tops).toEqual(headers.tops.map(([id]) => [id, 0]));
      expect(headers.arrowInside).toBe(true);
      expect(headers.gapAfterLabel).toBeGreaterThanOrEqual(0);
      expect(headers.gapAfterLabel).toBeLessThanOrEqual(headers.arrowWidth);
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'request search finds archived response text outside the list filters and opens it without clearing them',
  async () => {
    const page = await launchPanelPage({ executable: browserExecutable, query: '?view=offline' });
    try {
      const observed = await evaluate(page.cdp, `(async () => {${WAIT_FOR_IN_PAGE}
        const query = 'global search marker';
        const entries = [
          [200, 'no-match', { text: 'ordinary success' }],
          [200, 'visible-hit', { text: query }],
          [503, 'hidden-hit', { text: 'x'.repeat(1280 * 1024) + query }],
          [503, 'hidden-binary', { text: 'AAECAwQF', encoding: 'base64' }],
        ].map(([status, path, content]) => ({
          startedDateTime: '2026-01-15T12:00:00Z', time: 1,
          request: { method: 'GET', url: 'https://example.test/' + path, headers: [] },
          response: { status, headers: [], content: { size: content.text.length, mimeType: 'text/plain', ...content } },
          timings: { send: 0, wait: 1, receive: 0 },
        }));
        const transfer = new DataTransfer();
        transfer.items.add(new File([JSON.stringify({ log: { version: '1.2', entries } })], 'global-search.har'));
        const fileInput = document.querySelector('#importFile');
        fileInput.files = transfer.files;
        fileInput.dispatchEvent(new Event('change', { bubbles: true }));
        const ids = () => [...document.querySelectorAll('#tbody tr[data-row-id]')].map((row) => row.dataset.rowId);
        if (!await waitFor(() => ids().length === 4, 4000)) throw new Error('The HAR did not load.');
        const facet = document.querySelector('[data-status-facet="2xx"]');
        facet.click();
        document.querySelector('#searchToggleBtn').click();
        const input = document.querySelector('.search-keyword-input');
        input.value = query;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        const count = document.querySelector('#searchCount');
        const notice = document.querySelector('#searchPanelNotice');
        if (!await waitFor(() => count.textContent === '2 matches' && notice.textContent.includes('1 binary body'), 5000)) {
          throw new Error('Unexpected global search result: ' + count.textContent + ' ' + notice.textContent);
        }
        const searched = {
          ids: ids(), count: count.textContent, notice: notice.textContent,
          footer: document.querySelector('#counter').textContent,
        };
        document.querySelector('#searchMatchesOnlyToggle').click();
        const next = () => document.querySelector('[data-search-direction="1"]').click();
        next();
        next();
        const picked = {
          ids: ids(),
          name: document.querySelector('#detailsTitle').textContent,
          outside: !document.querySelector('#analysisOutsideView').hidden,
          focusedGridRow: document.querySelector('#tbody tr[tabindex="0"]')?.dataset.rowId,
          filter: facet.getAttribute('aria-pressed'),
        };
        document.querySelector('#exportHarBtn').click();
        picked.displayedExportCount = document.querySelector('#dataSafetyScopeDisplayedCount').textContent;
        document.querySelector('#dataSafetyCancelBtn').click();
        const currentInput = document.querySelector('.search-keyword-input');
        currentInput.value = '';
        currentInput.dispatchEvent(new Event('input', { bubbles: true }));
        if (!await waitFor(() => count.textContent === '' && ids().length === 2, 2000)) {
          throw new Error('Clearing the query did not restore the filtered list.');
        }
        return { searched, picked, restored: { ids: ids(), filter: facet.getAttribute('aria-pressed') } };
      })()`, true);
      expect(observed.searched).toEqual({
        ids: ['1', '2'],
        count: '2 matches',
        notice: expect.stringContaining('Matches outside list filters (1)'),
        footer: '2 / 4 requests · 1 matching',
      });
      expect(observed.picked).toEqual({
        ids: ['2'],
        name: expect.stringContaining('/hidden-hit'),
        outside: true,
        focusedGridRow: '2',
        filter: 'true',
        displayedExportCount: '1',
      });
      expect(observed.restored).toEqual({ ids: ['1', '2'], filter: 'true' });
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'the search count and note read one item in the singular and the note reads Japanese in Japanese',
  async () => {
    const page = await launchPanelPage({ executable: browserExecutable, query: '?view=offline' });
    try {
      const observed = await evaluate(page.cdp, `(async () => {${WAIT_FOR_IN_PAGE}
        const query = 'singular note marker';
        const entry = (path, content) => ({
          startedDateTime: '2026-01-15T12:00:00Z', time: 1,
          request: { method: 'GET', url: 'https://example.test/' + path, headers: [] },
          response: { status: 200, headers: [], content: { size: content.text.length, mimeType: 'text/plain', ...content } },
          timings: { send: 0, wait: 1, receive: 0 },
        });
        const load = async (entries, name) => {
          const transfer = new DataTransfer();
          transfer.items.add(new File([JSON.stringify({ log: { version: '1.2', entries } })], name));
          const fileInput = document.querySelector('#importFile');
          fileInput.files = transfer.files;
          fileInput.dispatchEvent(new Event('change', { bubbles: true }));
          const rows = () => document.querySelectorAll('#tbody tr[data-row-id]').length;
          if (!await waitFor(() => rows() === entries.length, 4000)) throw new Error('The HAR did not load: ' + rows());
        };
        const count = document.querySelector('#searchCount');
        const notice = document.querySelector('#searchPanelNotice');
        const search = async (expectedCount) => {
          const input = document.querySelector('.search-keyword-input');
          input.value = query;
          input.dispatchEvent(new Event('input', { bubbles: true }));
          if (!await waitFor(() => count.textContent === expectedCount && notice.textContent.length > 0, 5000)) {
            throw new Error('Unexpected search result: ' + count.textContent + ' | ' + notice.textContent);
          }
          return { count: count.textContent, notice: notice.textContent };
        };
        document.querySelector('#searchToggleBtn').click();
        await load([
          entry('hit', { text: query }),
          entry('binary', { text: 'AAECAwQF', encoding: 'base64' }),
        ], 'one.har');
        const one = await search('1 match');
        document.querySelector('#searchMatchesOnlyToggle').click();
        await waitFor(() => notice.textContent.startsWith('Showing matches only'), 2000);
        const oneMatchesOnly = notice.textContent;
        const lang = document.getElementById('langSelect');
        lang.value = 'ja';
        lang.dispatchEvent(new Event('change', { bubbles: true }));
        await waitFor(() => document.documentElement.lang === 'ja', 3000);
        // The language change alone repaints the note; no new keystroke.
        await waitFor(() => notice.textContent.startsWith('一致のみ表示中'), 2000);
        const japanese = { count: count.textContent, notice: notice.textContent };
        lang.value = 'en';
        lang.dispatchEvent(new Event('change', { bubbles: true }));
        await waitFor(() => document.documentElement.lang === 'en', 3000);
        document.querySelector('#searchMatchesOnlyToggle').click();
        await load([
          entry('hit-a', { text: query }),
          entry('hit-b', { text: query + ' again' }),
          entry('binary-a', { text: 'AAECAwQF', encoding: 'base64' }),
          entry('binary-b', { text: 'BQQDAgEA', encoding: 'base64' }),
        ], 'two.har');
        const two = await search('2 matches');
        return { one, oneMatchesOnly, japanese, two };
      })()`, true);
      expect(observed.one).toEqual({ count: '1 match', notice: '1 body not searched · 1 binary body' });
      expect(observed.oneMatchesOnly).toBe('Showing matches only · 1 body not searched · 1 binary body');
      // The count beside the keywords stays English, like the request counter.
      expect(observed.japanese).toEqual({ count: '1 match', notice: '一致のみ表示中 · 本文未検索 1 件 · 1 件はバイナリ本文' });
      expect(observed.two).toEqual({ count: '2 matches', notice: '2 bodies not searched · 2 binary bodies' });
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'matches-only grid navigation and range selection exclude hidden rows and comparison Escape restores focus',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      width: 1280,
      height: 800,
      initScript: LIVE_CAPTURE_INIT_SCRIPT + CLIPBOARD_CAPTURE_INIT_SCRIPT,
    });
    try {
      await waitForLiveNetworkListener(page.cdp);
      const observed = await evaluate(page.cdp, `(async () => {${WAIT_FOR_IN_PAGE}
        // Withhold the native frame for this burst to exercise the visible-view fallback.
        const requestAnimationFrame = window.requestAnimationFrame;
        window.requestAnimationFrame = () => 0;
        try {
          for (const path of ['/hidden-first', '/match-a', '/hidden-middle', '/match-b', '/hidden-last']) {
            globalThis.__networkPlusLiveListener({
              startedDateTime: '2026-01-15T12:00:00.000Z', time: 20,
              request: { method: 'GET', url: 'https://example.test' + path, headers: [] },
              response: { status: 200, headers: [], content: { size: 0, mimeType: 'text/plain' } },
              getContent(callback) { callback('', ''); },
            });
          }
        } finally {
          window.requestAnimationFrame = requestAnimationFrame;
        }
        if (!await waitFor(() => document.querySelectorAll('#tbody tr[data-row-id]').length === 5, 1200)) {
          throw new Error('The five-row navigation fixture did not render.');
        }
        const rows = () => Array.from(document.querySelectorAll('#tbody tr[data-row-id]'));
        const row = (id) => document.querySelector('#tbody tr[data-row-id="' + id + '"]');
        document.querySelector('#searchToggleBtn').click();
        const input = document.querySelector('.search-keyword-input');
        const search = async (query, visibleIds) => {
          input.value = query;
          input.dispatchEvent(new Event('input', { bubbles: true }));
          if (!await waitFor(() => rows().map((tr) => tr.dataset.rowId).join(',') === visibleIds, 1200)) {
            throw new Error('Search did not show rows ' + visibleIds);
          }
        };
        document.querySelector('#searchMatchesOnlyToggle').click();
        await search('match', '2,4');
        const navigate = (from, key, select = true) => {
          if (select) row(from).click();
          row(from).focus();
          row(from).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
          return {
            key,
            focused: document.activeElement?.dataset?.rowId || null,
            selected: rows().filter((tr) => tr.getAttribute('aria-selected') === 'true').map((tr) => tr.dataset.rowId),
          };
        };
        const navigation = [
          [2, 'ArrowDown'], [4, 'ArrowUp'], [2, 'End'], [4, 'Home'],
          [2, 'PageDown'], [4, 'PageUp'], [2, 'ArrowUp'], [4, 'ArrowDown'],
        ].map(([from, key]) => navigate(from, key));
        document.querySelector('#searchMatchesOnlyToggle').click();
        const unfilteredNavigation = navigate(2, 'ArrowDown');
        document.querySelector('#searchMatchesOnlyToggle').click();
        // The selected third row is now hidden. Navigation must start from
        // the visible row receiving focus, not from that stale selection.
        const restoredNavigation = navigate(2, 'ArrowDown', false);
        document.querySelector('th[data-col-id="id"]').click();
        const sortedRows = rows().map((tr) => tr.dataset.rowId);
        const sortedNavigation = navigate(4, 'ArrowDown');

        row(4).click();
        row(2).dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
        const rangeCount = document.querySelector('#selectedSize').textContent;
        row(2).dispatchEvent(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true, cancelable: true }));
        if (!await waitFor(() => globalThis.__networkPlusCopied.length === 1, 1000)) {
          throw new Error('Selected-row copy did not finish.');
        }
        const copied = globalThis.__networkPlusCopied[0];
        document.querySelector('#exportHarBtn').click();
        const selectedExportCount = document.querySelector('#dataSafetyScopeSelectedCount').textContent;
        document.querySelector('#dataSafetyCancelBtn').click();
        if (document.activeElement?.id !== 'exportHarBtn') {
          throw new Error('The export dialog did not restore focus.');
        }

        const openComparison = async () => {
          row(2).click();
          for (const id of [2, 4]) {
            row(id).dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
          }
          row(2).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 100 }));
          const compare = Array.from(document.querySelectorAll('.context-menu-item'))
            .find((item) => item.textContent === 'Compare 2 selected requests');
          if (!compare) throw new Error('The two-row comparison action is missing.');
          compare.click();
          if (!await waitFor(() => document.activeElement?.classList.contains('compare-close-btn'), 1000)) {
            throw new Error('Comparison did not receive focus: ' + document.activeElement?.tagName);
          }
        };
        const escapeComparison = () => {
          const close = document.querySelector('.compare-close-btn');
          close.focus();
          close.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
          return {
            hidden: document.querySelector('#comparePanel').hidden,
            focusedRow: document.activeElement?.dataset?.rowId || null,
            fallback: document.activeElement?.matches('.empty-state-action, #clearBtn') || false,
          };
        };
        await openComparison();
        const originalInvoker = escapeComparison();
        await openComparison();
        await search('match-b', '4');
        const filteredInvoker = escapeComparison();
        await search('match', '4,2');
        await openComparison();
        await search('absent', '');
        const emptyGrid = escapeComparison();
        await search('', '5,4,3,2,1');
        const emptyQueryNavigation = navigate(4, 'ArrowDown');
        return {
          navigation, unfilteredNavigation, restoredNavigation, sortedRows, sortedNavigation,
          rangeCount, copied, selectedExportCount, originalInvoker, filteredInvoker, emptyGrid,
          emptyQueryNavigation,
        };
      })()`, true);

      const expectedRows = ['4', '2', '4', '2', '4', '2', '2', '4'];
      expect(observed).toMatchObject({
        navigation: expectedRows.map((id) => ({ focused: id, selected: [id] })),
        unfilteredNavigation: { focused: '3', selected: ['3'] },
        restoredNavigation: { focused: '4', selected: ['4'] },
        sortedRows: ['4', '2'],
        sortedNavigation: { focused: '2', selected: ['2'] },
        rangeCount: expect.stringContaining('2 selected'),
        selectedExportCount: '2',
        originalInvoker: { hidden: true, focusedRow: '2', fallback: false },
        filteredInvoker: { hidden: true, focusedRow: '4', fallback: false },
        emptyGrid: { hidden: true, focusedRow: null, fallback: true },
        emptyQueryNavigation: { focused: '3', selected: ['3'] },
      });
      expect(observed.copied).toContain('/match-a');
      expect(observed.copied).toContain('/match-b');
      expect(observed.copied).not.toContain('/hidden-');
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'timeline selection shares elapsed time with the ruler and zooms without changing the request filter',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      width: 320,
      height: 800,
      query: '?view=offline',
      initScript: LIVE_CAPTURE_INIT_SCRIPT + "localStorage.setItem('networkPlus.lang', 'en');",
    });
    const { cdp } = page;
    const readTimeline = () => evaluate(cdp, `(() => {
      const summary = document.querySelector('#overviewTimeReadout');
      const actions = document.querySelector('#overviewRangeControls');
      const zoom = document.querySelector('#overviewZoomTime');
      const clear = document.querySelector('#overviewClearTime');
      const lane = document.querySelector('.overview-request[data-overview-request="1"] .overview-request-bar');
      const root = actions.getBoundingClientRect();
      return {
        rows: [...document.querySelectorAll('#tbody tr[data-row-id]')].map(row => row.dataset.rowId),
        times: [...document.querySelectorAll('#overviewTimeBounds span')].map(tick => tick.textContent),
        summary: summary.textContent,
        absolute: summary.title,
        chip: document.querySelector('#analysisChips [data-filter-key="time"]')?.textContent || '',
        rangeHidden: actions.hidden,
        zoomLabel: zoom.textContent,
        zoomPressed: zoom.getAttribute('aria-pressed'),
        focus: document.activeElement.id || document.activeElement.dataset.overviewBin,
        bar: lane && [lane.style.getPropertyValue('--overview-start'), lane.style.getPropertyValue('--overview-width')],
        controlsFit: [summary, zoom, clear].every(control => {
          const rect = control.getBoundingClientRect();
          return rect.width > 0 && rect.left >= root.left && rect.right <= root.right + 1;
        }),
        width: innerWidth,
      };
    })()`);
    try {
      await evaluate(cdp, `(async () => {${WAIT_FOR_IN_PAGE}
        const base = Date.UTC(2026, 10, 17, 23, 59, 59);
        const entries = [[0, 60, 200], [40, 4, 503], [96, 48, 200]].map(([offset, time, status], index) => ({
          startedDateTime: new Date(base + offset).toISOString(),
          time,
          request: { method: 'GET', url: 'https://timing.example.test/request-' + index, headers: [] },
          response: { status, headers: [], content: { size: 0, mimeType: 'text/plain' } },
          timings: { wait: time },
        }));
        const transfer = new DataTransfer();
        transfer.items.add(new File([JSON.stringify({ log: { version: '1.2', entries } })], 'timeline.har'));
        const input = document.querySelector('#importFile');
        input.files = transfer.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        if (!await waitFor(() => document.querySelectorAll('#tbody tr[data-row-id]').length === 3, 2000)) {
          throw new Error('Timeline fixture did not import');
        }
        document.querySelector('#overviewToggleBtn').click();
        document.querySelector('[data-overview-bin="3"]').click();
      })()`, true);
      expect(await readTimeline()).toMatchObject({
        rows: ['1', '2'], times: ['0 ms', '+72 ms', '+144 ms'],
        summary: '+36 ms – +48 ms · 2 shown',
        absolute: '2026-11-17 23:59:59.036Z – 23:59:59.048Z',
        chip: expect.stringContaining('+36 ms – +48 ms'), rangeHidden: false,
        zoomLabel: 'Zoom to range', zoomPressed: 'false', bar: ['0%', '41.66666666666667%'],
        controlsFit: true, width: 320,
      });

      await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
      await evaluate(cdp, "document.querySelector('#overviewZoomTime').focus()");
      await pressKey(cdp, ' ', 'Space', 32);
      expect(await readTimeline()).toMatchObject({
        rows: ['1', '2'], times: ['+36 ms', '+42 ms', '+48 ms'], summary: '+36 ms – +48 ms · 2 shown',
        zoomLabel: 'Full timeline', zoomPressed: 'true', focus: 'overviewZoomTime', bar: ['0%', '100%'],
      });

      await pressKey(cdp, ' ', 'Space', 32);
      expect(await readTimeline()).toMatchObject({
        rows: ['1', '2'], times: ['0 ms', '+72 ms', '+144 ms'],
        zoomLabel: 'Zoom to range', zoomPressed: 'false', focus: 'overviewZoomTime',
      });
      await pressKey(cdp, ' ', 'Space', 32);
      await evaluate(cdp, "document.querySelector('#overviewClearTime').focus()");
      await pressKey(cdp, ' ', 'Space', 32);
      expect(await readTimeline()).toMatchObject({
        rows: ['1', '2', '3'], times: ['0 ms', '+72 ms', '+144 ms'], chip: '',
        rangeHidden: true, zoomPressed: 'false', focus: expect.stringMatching(/^\d+$/),
      });
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'the explicit offline workspace imports and inspects saved requests with localized scope and no capture controls',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      query: '?view=offline',
      initScript: LIVE_CAPTURE_INIT_SCRIPT + "localStorage.setItem('networkPlus.lang', 'en');",
    });
    try {
      const observed = await evaluate(page.cdp, `(async () => {${WAIT_FOR_IN_PAGE}
        const snapshot = () => ({
          view: document.documentElement.getAttribute('data-view'),
          scope: document.querySelector('#offlineViewStatus').textContent,
          scopeVisible: !document.querySelector('#offlineViewStatus').hidden,
          title: document.querySelector('.empty-state-title')?.textContent,
          description: document.querySelector('#empty-state-description')?.textContent,
          action: document.querySelector('.empty-state-action')?.textContent,
          pauseHidden: document.querySelector('#pauseBtn').hidden,
          pauseDisabled: document.querySelector('#pauseBtn').disabled,
          recording: document.querySelector('.topbar').classList.contains('recording'),
          streamHidden: document.querySelector('#wsCaptureBtn').hidden,
          popoutHidden: document.querySelector('#popoutBtn').hidden,
          liveListener: typeof globalThis.__networkPlusLiveListener,
        });
        const english = snapshot();
        const fileInput = document.querySelector('#importFile');
        let pickerOpened = 0;
        fileInput.click = () => { pickerOpened += 1; };
        document.querySelector('.empty-state-action').click();
        const language = document.querySelector('#langSelect');
        language.value = 'ja';
        language.dispatchEvent(new Event('change', { bubbles: true }));
        const japanese = snapshot();
        const entry = {
          startedDateTime: '2026-01-15T12:00:00.000Z', time: 1,
          request: { method: 'GET', url: 'https://offline.example.test/saved', headers: [] },
          response: { status: 200, headers: [], content: { size: 12, mimeType: 'text/plain', text: 'offline body' } },
          timings: { send: 0, wait: 1, receive: 0 },
        };
        const handshake = {
          ...entry,
          request: { method: 'GET', url: 'https://offline.example.test/socket', headers: [] },
          response: { status: 101, headers: [{ name: 'Upgrade', value: 'websocket' }], content: { size: 0 } },
        };
        const sanitized = {
          ...entry,
          request: { ...entry.request, url: 'https://offline.example.test/sanitized' },
          _networkPlus: { webSocketFramesOmitted: 12 },
        };
        const transfer = new DataTransfer();
        transfer.items.add(new File([JSON.stringify({ log: { version: '1.2', entries: [entry, handshake, sanitized] } })], 'offline.har'));
        fileInput.files = transfer.files;
        fileInput.dispatchEvent(new Event('change', { bubbles: true }));
        if (!await waitFor(() => document.querySelectorAll('#tbody tr[data-row-id]').length === 3, 2000)) {
          throw new Error('Offline HAR import did not complete: ' + document.querySelector('#statusText').textContent);
        }
        const [http, socket, redacted] = document.querySelectorAll('#tbody tr[data-row-id]');
        http.click();
        document.querySelector('#res-tab-body').click();
        if (!await waitFor(() => document.querySelector('#res-body').textContent.includes('offline body'), 2000)) {
          throw new Error('The imported response body did not render offline.');
        }
        document.querySelector('#exportHarBtn').click();
        const imported = {
          body: document.querySelector('#res-body').textContent,
          exportCount: document.querySelector('#dataSafetyScopeDisplayedCount').textContent,
          scope: document.querySelector('#offlineViewStatus').textContent,
          pauseHidden: document.querySelector('#pauseBtn').hidden,
          recording: document.querySelector('.topbar').classList.contains('recording'),
          httpTabsHidden: document.querySelector('#ws-detail-tabs').hidden,
        };
        document.querySelector('#dataSafetyDialog').close();
        document.querySelector('#webSocketOnlyBtn').click();
        const snapshotMessages = () => ({
          tab: document.querySelector('#ws-tab-messages').textContent,
          panelVisible: !document.querySelector('#ws-messages-panel').hidden,
          status: document.querySelector('#ws-messages-status').textContent,
        });
        document.querySelector('#tbody tr[data-row-id="' + socket.dataset.rowId + '"]').click();
        const absent = snapshotMessages();
        document.querySelector('#tbody tr[data-row-id="' + redacted.dataset.rowId + '"]').click();
        return { english, japanese, pickerOpened, imported, absent, sanitized: snapshotMessages(),
          promptHidden: document.querySelector('#wsCapturePrompt').hidden };
      })()`, true);
      expect(observed.english).toMatchObject({
        view: 'offline', scope: 'Offline · no live capture', scopeVisible: true,
        title: 'Inspect a saved capture.', action: 'Import HAR or SAZ',
        description: 'Import HAR or SAZ to inspect saved requests.',
        pauseHidden: true, pauseDisabled: true, recording: false,
        streamHidden: true, popoutHidden: true, liveListener: 'undefined',
      });
      expect(observed.japanese).toMatchObject({
        scope: 'オフライン · ライブキャプチャなし', title: '保存済みキャプチャを調べます。',
        action: 'HAR または SAZ をインポート',
        description: 'HAR または SAZ をインポートして保存済みリクエストを調べられます。',
      });
      expect(observed.pickerOpened).toBe(1);
      expect(observed.imported).toMatchObject({
        body: expect.stringContaining('offline body'), exportCount: '3',
        scope: 'オフライン · ライブキャプチャなし', pauseHidden: true, recording: false, httpTabsHidden: true,
      });
      expect(observed).toMatchObject({
        absent: { tab: 'メッセージ', panelVisible: true, status: expect.stringContaining('含まれていません') },
        sanitized: { tab: 'メッセージ', panelVisible: true, status: expect.stringContaining('12 件が省略') },
        promptHidden: true,
      });
      await page.navigate('');
      await waitForLiveNetworkListener(page.cdp);
      expect(await evaluate(page.cdp, `({
        offlineScopeHidden: document.querySelector('#offlineViewStatus').hidden,
        pauseHidden: document.querySelector('#pauseBtn').hidden,
        recording: document.querySelector('.topbar').classList.contains('recording'),
      })`)).toEqual({ offlineScopeHidden: true, pauseHidden: false, recording: true });
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'native WebSocket snapshots capture the first exchange and refresh the selected row across recording boundaries',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      initScript: LIVE_CAPTURE_INIT_SCRIPT + `
        window.__harEntries = [];
        window.__captureWrites = [];
        window.__sseWrapperRequested = false;
        const storageSet = chrome.storage.local.set;
        chrome.storage.local.set = (value, callback) => {
          if (value['networkPlus.webSocketCapture']) window.__captureWrites.push(value['networkPlus.webSocketCapture']);
          storageSet(value, callback);
        };
        chrome.devtools.network.getHAR = (callback) => callback({ entries: window.__harEntries });
        window.__wsNavigated = [];
        chrome.devtools.network.onNavigated = { addListener: (listener) => window.__wsNavigated.push(listener) };
        chrome.devtools.inspectedWindow = { eval(expression, callback) {
          if (expression.includes('function pageSseWrapper')) window.__sseWrapperRequested = true;
          callback('[]');
        } };
      `,
    });
    try {
      const result = await evaluate(page.cdp, `(async () => {${WAIT_FOR_IN_PAGE}
        const nextStamp = async () => {
          const mark = Date.now();
          if (!await waitFor(() => Date.now() > mark, 1000)) throw new Error('The clock did not advance');
          return Date.now();
        };
        const frame = (type, data, stamp) => ({ type, opcode: 1, time: stamp / 1000, data });
        const connection = (key, start, frames) => ({
          startedDateTime: new Date(start).toISOString(), time: 0,
          request: { method: 'GET', url: 'wss://example.test/messages/' + key,
            headers: [{ name: 'Sec-WebSocket-Key', value: key.repeat(22) + '==' }] },
          response: { status: 101, headers: [], content: {} },
          _webSocketMessages: frames,
        });
        const capture = document.querySelector('#wsCaptureBtn');
        if (!await waitFor(() => capture.getAttribute('aria-pressed') === 'true', 2000)) throw new Error('Capture was not on by default');
        await nextStamp();
        window.__wsNavigated.forEach((listener) => listener('https://example.test'));
        const startup = await nextStamp();
        const first = [frame('send', 'first message', startup), frame('receive', 'first reply', startup)];
        const entry = connection('A', startup, first);
        window.__harEntries = [entry];
        const rows = () => Array.from(document.querySelectorAll('#tbody tr[data-row-id]'));
        if (!await waitFor(() => rows().length === 1, 3000)) throw new Error('No native WebSocket connection');
        const id = rows()[0].dataset.rowId;
        rows()[0].click();
        const messages = () => Array.from(document.querySelectorAll('.ws-message-list .ws-message-snippet'),
          (element) => element.textContent);
        const initial = messages();
        capture.click();
        first.push(frame('send', 'while off', await nextStamp()));
        await nextStamp();
        capture.click();
        const pause = document.querySelector('#pauseBtn');
        pause.click();
        first.push(frame('receive', 'while paused', await nextStamp()));
        await nextStamp();
        pause.click();
        first.push(frame('receive', 'later reply', await nextStamp()));
        if (!await waitFor(() => messages().includes('later reply'), 3000)) throw new Error('Selected timeline did not refresh');
        window.__networkPlusLiveListener({ ...entry, time: 50 });
        await waitFor(() => rows()[0].querySelector('[data-col-id="status"]').textContent === 'Closed', 2000);
        return { id, initial, messages: messages(), stored: window.__captureWrites, sse: window.__sseWrapperRequested, rows: rows().map((row) => ({
          id: row.dataset.rowId, status: row.querySelector('[data-col-id="status"]').textContent,
        })) };
      })()`, true);
      expect(result.initial).toEqual(['first message', 'first reply']);
      expect(result.messages).toEqual(['first message', 'first reply', 'later reply']);
      expect(result.stored).toEqual(['off', 'on']);
      expect(result.sse).toBe(false);
      expect(result.rows).toEqual([{ id: result.id, status: 'Closed' }]);
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'event streams are recorded from DevTools own record by default and a pending fetch becomes its stream row',
  async () => {
    // Chrome's HAR lists EventSource and fetch event streams with their
    // events, open or finished. No page wrapper and no reload are needed.
    const page = await launchPanelPage({
      executable: browserExecutable,
      initScript: LIVE_CAPTURE_INIT_SCRIPT + `
        localStorage.setItem('networkPlus.lang', 'en');
        window.__harEntries = [];
        window.__wrappers = [];
        chrome.devtools.network.getHAR = (callback) => callback({ entries: window.__harEntries });
        chrome.devtools.network.onNavigated = { addListener: () => {} };
        chrome.devtools.inspectedWindow = { eval(source, callback) {
          if (source.includes('function pageEventSourceWrapper')) window.__wrappers.push('sse');
          if (source.includes('performance.timeOrigin')) callback(1000.5);
          else if (callback) callback('[]');
        } };
        // DevTools listed this stream before the panel opened; it may have ended.
        window.__harEntries.push({
          startedDateTime: new Date(Date.now() - 60000).toISOString(), time: 30,
          request: { method: 'GET', url: 'https://example.test/earlier', headers: [] },
          response: { status: 200, headers: [], content: { size: 0, mimeType: 'text/event-stream' } },
          _resourceType: 'eventsource',
          _eventSourceMessages: [{ time: (Date.now() - 59000) / 1000, eventName: 'message', eventId: '', data: 'old news' }],
        });
      `,
    });
    const phase = (body) => evaluate(page.cdp, `(async () => {${WAIT_FOR_IN_PAGE}
      const rows = () => Array.from(document.querySelectorAll('#tbody tr[data-row-id]'));
      const cell = (row, id) => row.querySelector('[data-col-id="' + id + '"]').textContent.trim();
      const view = () => rows().map((row) => [cell(row, 'method'), cell(row, 'status'), cell(row, 'path')].join(' '));
      const byPath = (path) => rows().find((row) => cell(row, 'path') === path);
      const events = async (path) => {
        byPath(path).click();
        await waitFor(() => false, 60);
        document.querySelector('#res-tab-body').click();
        await waitFor(() => false, 120);
        return document.querySelector('#res-body').innerText.split('\\n').map((line) => line.trim())
          .filter((line) => line.startsWith('↓')).map((line) => line.split(' ').slice(2).join(' '));
      };
      const nextStamp = async () => {
        const mark = Date.now();
        await waitFor(() => Date.now() > mark, 1000);
        return Date.now();
      };
      const message = (data, eventName = 'message') => ({ time: Date.now() / 1000, eventName, eventId: '', data });
      const live = (path, resourceType, extra = {}) => ({
        startedDateTime: new Date().toISOString(), time: 0,
        request: { method: resourceType === 'fetch' ? 'POST' : 'GET', url: 'https://example.test' + path, headers: [] },
        response: { status: 0, headers: [], content: {} },
        _resourceType: resourceType, ...extra,
      });
      const answer = (entry, messages) => Object.assign(entry, { time: 120,
        response: { status: 200, statusText: 'OK', httpVersion: 'HTTP/1.1', headers: [],
          content: { size: 0, mimeType: 'text/event-stream' } },
        _eventSourceMessages: messages });
      ${body}
    })()`, true);
    try {
      await waitForLiveNetworkListener(page.cdp);
      // A stream listed before the panel watched shows its status code, not
      // Open, until an event arrives while it is watched.
      expect(await phase(`
        if (!await waitFor(() => view().length === 1, 4000)) throw new Error('No earlier stream row');
        const settings = { option: document.querySelector('#sseCaptureOption').hidden,
          help: document.querySelector('#sseCaptureHelp').textContent };
        return { view: view(), events: await events('/earlier'), settings };
      `)).toEqual({
        view: ['SSE 200 /earlier'],
        events: ['old news'],
        settings: {
          option: true,
          help: "Event streams from EventSource and fetch are recorded from DevTools' own record, with no change to the page. " +
            'A stream that began before DevTools was open appears after a reload. Events that arrive while recording is paused are left out.',
        },
      });

      // An EventSource is a stream from its start; a fetch is pending until
      // its response says event-stream, and then keeps its row and ID.
      expect(await phase(`
        window.__fetch = live('/fetch', 'fetch');
        await nextStamp();
        window.__source = live('/source', 'eventsource');
        window.__harEntries.push(window.__fetch, window.__source);
        if (!await waitFor(() => view().length === 3, 4000)) throw new Error('No new rows: ' + view());
        const before = view();
        const pendingId = byPath('/fetch').dataset.rowId;
        answer(window.__fetch, [message('{"seq":1}')]);
        answer(window.__source, [message('tick', 'update')]);
        window.__harEntries[0]._eventSourceMessages.push(message('fresh news'));
        if (!await waitFor(() => view().every((line) => line.startsWith('SSE Open')), 4000)) throw new Error('Not open: ' + view());
        return { before, after: view(), sameId: byPath('/fetch').dataset.rowId === pendingId,
          fetch: await events('/fetch'), source: await events('/source'), earlier: await events('/earlier') };
      `)).toEqual({
        before: ['SSE 200 /earlier', 'POST Pending /fetch', 'SSE Connecting /source'],
        after: ['SSE Open /earlier', 'SSE Open /fetch', 'SSE Open /source'],
        sameId: true,
        fetch: ['{"seq":1}'],
        source: ['update: tick'],
        earlier: ['old news', 'fresh news'],
      });

      // Pause leaves out the events that arrive meanwhile.
      expect(await phase(`
        const pause = document.querySelector('#pauseBtn');
        pause.click();
        await nextStamp();
        window.__fetch._eventSourceMessages.push(message('{"seq":2}'));
        await waitFor(() => false, 1300);
        pause.click();
        await nextStamp();
        window.__fetch._eventSourceMessages.push(message('{"seq":3}'));
        // Two events of nine bytes each: the one sent while paused is not there.
        if (!await waitFor(() => cell(byPath('/fetch'), 'size') === '18 B', 4000)) throw new Error('Size ' + cell(byPath('/fetch'), 'size'));
        return events('/fetch');
      `)).toEqual(['{"seq":1}', '{"seq":3}']);

      // DevTools' finish closes the row; a page that closes its stream
      // cancels the request, which is a close too. A stream that finished
      // between two samples still gets its row and events.
      expect(await phase(`
        window.__networkPlusLiveListener({ ...window.__fetch, time: 1234 });
        window.__networkPlusLiveListener({ ...window.__source, time: 900,
          response: { ...window.__source.response, _error: 'net::ERR_ABORTED' } });
        const quick = answer(live('/quick', 'eventsource'), [message('only one')]);
        window.__networkPlusLiveListener(quick);
        const failed = live('/failed', 'eventsource');
        window.__networkPlusLiveListener({ ...failed, time: 5,
          response: { status: 500, headers: [], content: { size: 0, mimeType: 'text/plain' } } });
        if (!await waitFor(() => view().length === 5 && !view().some((line) => line.includes('Open /fetch')), 4000)) {
          throw new Error('Not finished: ' + view());
        }
        return { view: view(), duration: cell(byPath('/fetch'), 'duration'), quick: await events('/quick'),
          wrappers: window.__wrappers };
      `)).toEqual({
        view: ['SSE Open /earlier', 'SSE Closed /fetch', 'SSE Closed /source', 'SSE Closed /quick', 'SSE Error /failed'],
        duration: '1.23 s',
        quick: ['only one'],
        wrappers: [],
      });

      // A stream it cannot bound stays an ordinary request: pending until
      // DevTools reports its end, then a finished row.
      expect(await phase(`
        const path = '/long?' + 'q'.repeat(16 * 1024);
        window.__long = live(path, 'fetch');
        window.__harEntries.push(window.__long);
        // A response body issue may mark the path once the request ends.
        const long = () => rows().find((row) => cell(row, 'path').endsWith(path));
        if (!await waitFor(long, 4000)) throw new Error('No long row');
        answer(window.__long, [message('left out')]);
        await waitFor(() => false, 1300);
        const shown = () => [cell(long(), 'method'), cell(long(), 'status')].join(' ');
        const open = shown();
        window.__networkPlusLiveListener({ ...window.__long, time: 50 });
        if (!await waitFor(() => shown() === 'POST 200', 4000)) throw new Error('Still ' + shown());
        return { open, rows: view().length };
      `)).toEqual({ open: 'POST Pending', rows: 6 });
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'requests take their IDs in the order they started, wherever a sample finds them',
  async () => {
    // DevTools reports a request's end but not its start. A request that
    // starts and ends between two samples still takes its ID in start order.
    const page = await launchPanelPage({
      executable: browserExecutable,
      initScript: LIVE_CAPTURE_INIT_SCRIPT + `
        localStorage.setItem('networkPlus.lang', 'en');
        window.__harEntries = [];
        window.__samples = 0;
        chrome.devtools.network.getHAR = (callback) => {
          window.__samples += 1;
          callback({ entries: window.__harEntries });
        };
        chrome.devtools.network.onNavigated = { addListener: () => {} };
      `,
    });
    try {
      await waitForLiveNetworkListener(page.cdp);
      const result = await evaluate(page.cdp, `(async () => {${WAIT_FOR_IN_PAGE}
        const rows = () => Array.from(document.querySelectorAll('#tbody tr[data-row-id]'));
        const cell = (row, id) => row.querySelector('[data-col-id="' + id + '"]').textContent.trim();
        const view = () => rows().map((row) => [row.dataset.rowId, cell(row, 'status'), cell(row, 'path')].join(' '));
        const nextStamp = async () => {
          const mark = Date.now();
          await waitFor(() => Date.now() > mark, 1000);
          return Date.now();
        };
        const request = (path, start, done) => ({
          startedDateTime: new Date(start).toISOString(), time: done ? 20 : 0,
          request: { method: 'GET', url: 'https://example.test' + path, headers: [] },
          response: done
            ? { status: 200, statusText: 'OK', httpVersion: 'HTTP/1.1', headers: [], content: { size: 2, mimeType: 'text/plain', text: 'ok' } }
            : { status: 0, headers: [], content: {} },
        });
        // Right after a sample, a slow request starts, then a quick one that
        // ends before the next regular sample.
        const samples = window.__samples;
        if (!await waitFor(() => window.__samples > samples, 2000)) throw new Error('No sample');
        const slow = request('/slow', await nextStamp(), false);
        const quick = request('/quick', await nextStamp(), true);
        window.__harEntries.push(slow, quick);
        window.__networkPlusLiveListener(quick);
        const ended = Date.now();
        if (!await waitFor(() => view().length === 2, 3000)) throw new Error('Rows: ' + view());
        const shownAfter = Date.now() - ended;
        const ordered = view();
        // A request that ends just before Clear is cleared with the rest, and
        // Undo brings it back.
        const late = request('/late', await nextStamp(), true);
        window.__harEntries.push(late);
        window.__networkPlusLiveListener(late);
        document.querySelector('#clearBtn').click();
        const cleared = view();
        document.querySelector('#undoClearBtn').click();
        if (!await waitFor(() => view().length === 3, 3000)) throw new Error('Undo: ' + view());
        return { ordered, soon: shownAfter < 900, cleared, restored: view().map((line) => line.split(' ').slice(1).join(' ')) };
      })()`, true);
      expect(result).toEqual({
        ordered: ['1 Pending /slow', '2 200 /quick'],
        soon: true,
        cleared: [],
        restored: ['Pending /slow', '200 /quick', '200 /late'],
      });
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

// The request search narrows the list to a request; inside it, every
// occurrence is painted with the CSS Custom Highlight API (no <mark>, so the
// panes' text nodes stay whole), the tabs that hold one carry a dot, and the
// details header steps through them in tab order, switching tabs and
// scrolling each one into view.
browserTest(
  'request search keywords are highlighted across the detail panes and stepped through in tab order',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      initScript: LIVE_CAPTURE_INIT_SCRIPT + "localStorage.setItem('networkPlus.lang', 'en');",
    });
    const { cdp } = page;
    const errors = [];
    cdp.onEvent('Runtime.exceptionThrown', ({ exceptionDetails }) => {
      errors.push(exceptionDetails.exception?.description || exceptionDetails.text);
    });
    const read = () => evaluate(cdp, `(() => {
      const current = CSS.highlights.get('np-keyword-current');
      const range = current ? [...current][0] : null;
      let visible = null;
      if (range) {
        const rect = range.getBoundingClientRect();
        const scroller = range.startContainer.parentElement.closest('.tab-content-area');
        const box = scroller.getBoundingClientRect();
        visible = rect.height > 0 && rect.top >= box.top && rect.bottom <= box.bottom;
      }
      return {
        painted: [...CSS.highlights.keys()].filter((name) => name.startsWith('np-keyword-'))
          .map((name) => [name, CSS.highlights.get(name).size]).sort(),
        tabs: [...document.querySelectorAll('#details .tab-btn[data-search-hits]')]
          .map((button) => [button.id, button.dataset.searchHits, button.getAttribute('aria-description')]),
        navHidden: document.querySelector('#detailsSearchNav').hidden,
        count: document.querySelector('#detailsSearchCount').textContent,
        announced: document.querySelector('#detailsSearchStatus').textContent,
        stepDisabled: document.querySelector('#detailsSearchNext').disabled,
        marks: document.querySelectorAll('#details .tab-pane mark').length,
        selected: [...document.querySelectorAll('#details .tab-btn[data-tab][aria-selected="true"]')].map((button) => button.id),
        current: range && {
          text: range.toString(),
          pane: range.startContainer.parentElement.closest('.tab-pane').id,
          clamped: !!range.startContainer.parentElement.closest('.val--clamped'),
          visible,
        },
      };
    })()`);
    const search = (query) => evaluate(cdp, `(async () => {${WAIT_FOR_IN_PAGE}
      const input = document.querySelector('.search-keyword-input');
      input.value = ${JSON.stringify(query)};
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await waitFor(() => false, 400);
      return true;
    })()`, true);
    const step = (direction, times = 1) => evaluate(cdp, `(() => {
      for (let index = 0; index < ${times}; index++) document.querySelector('#detailsSearch${direction}').click();
      return true;
    })()`);
    const selectRow = (index) => evaluate(cdp, `(async () => {${WAIT_FOR_IN_PAGE}
      document.querySelectorAll('#tbody tr[data-row-id]')[${index}].click();
      await waitFor(() => false, 100);
      return true;
    })()`, true);
    try {
      await waitForLiveNetworkListener(cdp);
      const responseBody = JSON.stringify({
        filler: Array.from({ length: 120 }, (_, index) => 'line ' + index),
        deep: { session: { token: 'abc-session-token' } },
      }, null, 2);
      const plainBody = 'token '.repeat(1600);
      await evaluate(cdp, `(() => {
        window.__networkPlusLiveListener({
          startedDateTime: new Date().toISOString(), time: 25,
          request: {
            method: 'POST', url: 'https://api.example.test/v1/login?token_hint=1',
            headers: [
              { name: 'X-Auth-Token', value: 'secret' },
              { name: 'Content-Type', value: 'application/json' },
              // Past KV_CLAMP_CHARS: four lines show, the match is below them.
              { name: 'X-Trace', value: 'x'.repeat(600) + '-token' },
            ],
            postData: { mimeType: 'application/json', text: '{"username":"ada","remember_token":true}' },
          },
          response: { status: 200, headers: [{ name: 'Content-Type', value: 'application/json' }],
            content: { size: ${responseBody.length}, mimeType: 'application/json' } },
          getContent(callback) { callback(${JSON.stringify(responseBody)}, ''); },
        });
        window.__networkPlusLiveListener({
          startedDateTime: new Date().toISOString(), time: 25,
          request: { method: 'GET', url: 'https://api.example.test/v1/many', headers: [] },
          response: { status: 200, headers: [{ name: 'Content-Type', value: 'text/plain' }],
            content: { size: ${plainBody.length}, mimeType: 'text/plain' } },
          getContent(callback) { callback(${JSON.stringify(plainBody)}, ''); },
        });
        document.querySelector('#searchToggleBtn').click();
        return true;
      })()`);
      await search('token');
      await selectRow(0);
      await settleLayout(cdp);
      const initial = await read();
      expect(initial).toMatchObject({
        navHidden: false,
        count: '13 matches',
        announced: '',
        stepDisabled: false,
        marks: 0,
        current: null,
        painted: [['np-keyword-0', 13]],
      });
      expect(initial.tabs).toEqual([
        ['req-tab-headers', '3', '3 search matches in this tab'],
        ['req-tab-body', '1', '1 search match in this tab'],
        ['req-tab-query', '1', '1 search match in this tab'],
        ['req-tab-raw', '4', '4 search matches in this tab'],
        ['res-tab-body', '2', '2 search matches in this tab'],
        ['res-tab-raw', '2', '2 search matches in this tab'],
      ]);

      // Headers first, then the next tab with a match: the tab is opened by
      // the step and the match is the current one, scrolled into its pane.
      await step('Next');
      expect(await read()).toMatchObject({
        count: '1 / 13',
        announced: '1 / 13',
        current: { text: 'token', pane: 'req-headers', visible: true },
        painted: [['np-keyword-0', 13], ['np-keyword-current', 1]],
      });
      // The X-Trace match sits past the value's four-line clamp; the step
      // unclamps that value and nothing else.
      await step('Next', 2);
      expect(await read()).toMatchObject({
        count: '3 / 13',
        current: { text: 'token', pane: 'req-headers', clamped: false, visible: true },
      });
      await step('Next');
      expect(await read()).toMatchObject({
        count: '4 / 13',
        selected: ['req-tab-body', 'res-tab-headers'],
        current: { text: 'token', pane: 'req-body', visible: true },
      });
      // The response body's match sits past 120 lines of filler.
      await step('Next', 6);
      expect(await read()).toMatchObject({
        count: '10 / 13',
        selected: ['req-tab-raw', 'res-tab-body'],
        current: { text: 'token', pane: 'res-body', visible: true },
      });
      await step('Next', 3);
      expect((await read()).count).toBe('13 / 13');
      await step('Next');
      expect(await read()).toMatchObject({ count: '1 / 13', current: { pane: 'req-headers' } });
      await step('Prev');
      expect(await read()).toMatchObject({ count: '13 / 13', current: { pane: 'res-raw', visible: true } });

      // The Body/Raw pane search splits text nodes with its <mark>s; the
      // keyword ranges follow the re-rendered text, and the current match
      // stays the same occurrence.
      const paneSearch = await evaluate(cdp, `(async () => {${WAIT_FOR_IN_PAGE}
        const input = document.querySelector('#res-raw .pane-search-input');
        input.value = 'session';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await waitFor(() => document.querySelectorAll('#res-raw mark.pane-search-hit').length > 0, 600);
        // Live ranges into split nodes shrink or shift until the next frame's
        // pass replaces them.
        await waitFor(() => [...CSS.highlights.get('np-keyword-0')]
          .every((range) => range.startContainer.isConnected && range.toString().toLowerCase() === 'token'), 600);
        const ranges = [...CSS.highlights.get('np-keyword-0')];
        const current = [...CSS.highlights.get('np-keyword-current')][0];
        return {
          marks: document.querySelectorAll('#res-raw mark.pane-search-hit').length,
          texts: [...new Set(ranges.map((range) => range.toString().toLowerCase()))],
          connected: ranges.every((range) => range.startContainer.isConnected),
          size: ranges.length,
          count: document.querySelector('#detailsSearchCount').textContent,
          // "abc-session-token": the pane search's mark now sits right in
          // front of the current match's text node.
          current: [current.startContainer.previousSibling?.textContent, current.toString()],
        };
      })()`, true);
      expect(paneSearch).toEqual({
        marks: 2, texts: ['token'], connected: true, size: 13, count: '13 / 13', current: ['session', 'token'],
      });

      // Match case drops the two "Token" spellings of X-Auth-Token.
      await evaluate(cdp, "document.querySelector('#searchOptCaseBtn').click()");
      await evaluate(cdp, `(async () => {${WAIT_FOR_IN_PAGE} await waitFor(() => false, 400); return true; })()`, true);
      expect(await read()).toMatchObject({ count: '11 matches', current: null });
      await evaluate(cdp, "document.querySelector('#searchOptCaseBtn').click()");
      await evaluate(cdp, `(async () => {${WAIT_FOR_IN_PAGE} await waitFor(() => false, 400); return true; })()`, true);

      // Another request starts from its own count. A pane past the hit cap
      // says so instead of passing the cap off as the whole count.
      await selectRow(1);
      const many = await read();
      expect(many).toMatchObject({ navHidden: false, current: null });
      expect(many.count).toMatch(/^[\d,]+\+ matches$/);
      expect(many.tabs).toContainEqual(['res-tab-raw', '1500', '1,500+ search matches in this tab']);
      await selectRow(0);
      expect(await read()).toMatchObject({ count: '13 matches', current: null });

      // A keyword with no match leaves no dots, no ranges and no header control.
      await search('nothing-matches-this');
      expect(await read()).toMatchObject({ navHidden: true, tabs: [], painted: [] });
      await search('example');
      expect(await read()).toMatchObject({ navHidden: false, count: '1 match', tabs: [['req-tab-headers', '1', '1 search match in this tab']] });
      await search('');
      expect(await read()).toMatchObject({ navHidden: true, tabs: [], painted: [] });

      // The comparison covers the panes, so their highlights go with it.
      await search('token');
      expect((await read()).painted).toEqual([['np-keyword-0', 13]]);
      const compared = await evaluate(cdp, `(async () => {${WAIT_FOR_IN_PAGE}
        // A click can repaint the rows, so each gesture looks its row up again.
        const row = (index) => document.querySelectorAll('#tbody tr[data-row-id]')[index];
        row(0).click();
        for (const index of [0, 1]) row(index).dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
        row(0).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 100 }));
        const compare = [...document.querySelectorAll('.context-menu-item')]
          .find((item) => item.textContent === 'Compare 2 selected requests');
        if (!compare) return [...document.querySelectorAll('.context-menu-item')].map((item) => item.textContent);
        compare.click();
        return waitFor(() => !document.querySelector('#comparePanel').hidden, 1000);
      })()`, true);
      expect(compared).toBe(true);
      expect(await read()).toMatchObject({ navHidden: true, tabs: [], painted: [] });
      await evaluate(cdp, "document.querySelector('.compare-close-btn').click()");
      await selectRow(0);
      expect(await read()).toMatchObject({ navHidden: false, count: '13 matches' });

      // Closing the details drops the highlights with it.
      await evaluate(cdp, "document.querySelector('#detailsCloseBtn').click()");
      expect(await read()).toMatchObject({ navHidden: true, tabs: [], painted: [] });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

// The message search keeps the messages that match; the match itself is
// painted in each preview and, once a step opens the message, in its payload.
browserTest(
  'WebSocket message search highlights the matched text and steps into the opened payload',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      initScript: LIVE_CAPTURE_INIT_SCRIPT + "localStorage.setItem('networkPlus.lang', 'en');" + `
        window.__harEntries = [];
        chrome.devtools.network.getHAR = (callback) => callback({ entries: window.__harEntries });
        window.__wsNavigated = [];
        chrome.devtools.network.onNavigated = { addListener: (listener) => window.__wsNavigated.push(listener) };
        chrome.devtools.inspectedWindow = { eval(_expression, callback) { callback('[]'); } };
      `,
    });
    const { cdp } = page;
    const read = () => evaluate(cdp, `(() => {
      const all = CSS.highlights.get('np-ws-search');
      const current = CSS.highlights.get('np-ws-search-current');
      const range = current ? [...current][0] : null;
      return {
        texts: all ? [...all].map((hit) => hit.toString()) : [],
        current: range && {
          text: range.toString(),
          inPayload: !!range.startContainer.parentElement.closest('.ws-message-payload'),
          open: range.startContainer.parentElement.closest('details').open,
        },
      };
    })()`);
    try {
      const opened = await evaluate(cdp, `(async () => {${WAIT_FOR_IN_PAGE}
        const capture = document.querySelector('#wsCaptureBtn');
        if (!await waitFor(() => capture.getAttribute('aria-pressed') === 'true', 2000)) return 'capture off';
        const start = Date.now();
        await waitFor(() => Date.now() > start + 5, 100);
        window.__wsNavigated.forEach((listener) => listener('https://example.test'));
        const stamp = Date.now() + 5;
        const frame = (type, data) => ({ type, opcode: 1, time: stamp / 1000, data });
        window.__harEntries = [{
          startedDateTime: new Date(stamp).toISOString(), time: 0,
          request: { method: 'GET', url: 'wss://example.test/messages',
            headers: [{ name: 'Sec-WebSocket-Key', value: 'A'.repeat(22) + '==' }] },
          response: { status: 101, headers: [], content: {} },
          _webSocketMessages: [
            frame('send', 'hello Needle world'),
            frame('receive', 'nothing to see'),
            frame('receive', JSON.stringify({ id: 1, payload: { label: 'needle in json' } })),
          ],
        }];
        const rows = () => document.querySelectorAll('#tbody tr[data-row-id]');
        if (!await waitFor(() => rows().length === 1, 3000)) return 'no row';
        rows()[0].click();
        if (!await waitFor(() => document.querySelectorAll('.ws-message-list .ws-message').length === 3, 3000)) return 'no messages';
        document.querySelector('#ws-message-search-toggle').click();
        const input = document.querySelector('#ws-message-query');
        input.value = 'needle';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await waitFor(() => document.querySelectorAll('.ws-message-list .ws-message:not([hidden])').length === 2, 2000);
        // Hits are painted on the next frame after the list renders.
        if (!await waitFor(() => CSS.highlights.get('np-ws-search')?.size === 2, 1000)) return 'not painted';
        return 'ok';
      })()`, true);
      expect(opened).toBe('ok');
      expect(await read()).toEqual({ texts: ['Needle', 'needle'], current: null });

      await evaluate(cdp, "document.querySelector('#ws-message-next').click()");
      await delay(200);
      expect(await read()).toEqual({
        texts: ['Needle', 'Needle', 'needle'],
        current: { text: 'Needle', inPayload: true, open: true },
      });
      await evaluate(cdp, "document.querySelector('#ws-message-next').click()");
      await delay(200);
      expect((await read()).current).toEqual({ text: 'needle', inPayload: true, open: true });

      await evaluate(cdp, `(() => {
        const input = document.querySelector('#ws-message-query');
        input.value = '';
        input.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await delay(200);
      expect(await read()).toEqual({ texts: [], current: null });
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'a same-document URL change keeps open WebSocket and SSE rows, and a new document still ends them',
  async () => {
    // DevTools reports pushState, replaceState and fragment changes through
    // onNavigated too. The panel tells them apart by performance.timeOrigin.
    const page = await launchPanelPage({
      executable: browserExecutable,
      initScript: LIVE_CAPTURE_INIT_SCRIPT + `
        localStorage.setItem('networkPlus.lang', 'en');
        window.__queues = { ws: [], sse: [] };
        window.__navigation = [];
        window.__origin = 1000.25;
        window.__holdOrigin = false;
        window.__heldOrigins = [];
        window.__failReads = 0;
        window.__wrapperless = false;
        window.__holdDrains = false;
        window.__heldDrains = [];
        window.__drains = 0;
        window.__wrappers = [];
        chrome.devtools.network.onNavigated = { addListener: (listener) => window.__navigation.push(listener) };
        chrome.devtools.inspectedWindow = { eval(source, callback) {
          if (source.includes('function pageDrainStream')) {
            window.__drains += 1;
            const wire = JSON.stringify(window.__queues[source.includes('__networkPlusSSE__') ? 'sse' : 'ws'].splice(0));
            if (window.__holdDrains) window.__heldDrains.push(() => callback(wire));
            else callback(wire);
          } else if (source.includes('performance.timeOrigin')) {
            // The second read after an unanswered check names only a page
            // that has the wrappers; __wrapperless stands for one without.
            const wrappedOnly = source !== 'performance.timeOrigin';
            const answer = (origin) => {
              if (origin === 'error') callback(undefined, { isException: true, value: 'The inspected page is unavailable' });
              else callback(wrappedOnly && window.__wrapperless ? null : origin);
            };
            if (window.__failReads > 0) {
              window.__failReads -= 1;
              answer('error');
            } else if (window.__holdOrigin) window.__heldOrigins.push(answer);
            else answer(window.__origin);
          } else {
            if (source.includes('function pageWebSocketWrapper')) window.__wrappers.push('ws');
            if (source.includes('function pageEventSourceWrapper')) window.__wrappers.push('sse');
            if (callback) callback(undefined);
          }
        } };
      `,
    });
    // Each phase is its own evaluation so none nears the CDP command timeout.
    const phase = (body) => evaluate(page.cdp, `(async () => {
      const { sleep, waitFor, states, messages, push, open, navigate, holdOneDrainEach } = window.__phase;
      ${body}
    })()`, true);
    try {
      await waitForLiveNetworkListener(page.cdp);
      await evaluate(page.cdp, `(() => {${WAIT_FOR_IN_PAGE}
        const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        const rows = () => Array.from(document.querySelectorAll('#tbody tr[data-row-id]'));
        const states = () => rows().map((row) => row.querySelector('[data-col-id="status"]').textContent);
        // The WebSocket row lists its frames under Messages; the SSE row
        // keeps them as a transcript in the response Body.
        const messages = async (index) => {
          rows()[index].click();
          await sleep(50);
          if (index % 2 === 0) {
            document.querySelector('#ws-tab-messages').click();
            await sleep(50);
            return Array.from(document.querySelectorAll('.ws-message-list .ws-message-snippet'), (item) => item.textContent);
          }
          document.querySelector('#res-tab-body').click();
          await sleep(100);
          return document.querySelector('#res-body').innerText.split('\\n').map((line) => line.trim())
            .filter((line) => line.startsWith('↓')).map((line) => line.split(' ').slice(2).join(' '));
        };
        const push = (socketId, events) => {
          for (const event of events) {
            const at = Date.now();
            window.__queues.ws.push({ socketId, at, ...event,
              ...(event.url ? { url: 'wss://capture.example.test/socket/' + socketId } : {}) });
            window.__queues.sse.push({ socketId, at, ...event,
              ...(event.url ? { url: 'https://capture.example.test/events/' + socketId } : {}) });
          }
        };
        const open = (socketId) => push(socketId, [{ kind: 'ws-open-attempt', url: true }, { kind: 'ws-open' },
          { kind: 'ws-received', preview: 'before ' + socketId }]);
        const navigate = () => window.__navigation.forEach((listener) => listener('https://capture.example.test/chat/next'));
        const holdOneDrainEach = async () => {
          window.__holdDrains = true;
          if (!await waitFor(() => window.__heldDrains.length >= 2, 3000)) throw new Error('No drain was in flight');
          window.__holdDrains = false;
        };
        window.__phase = { sleep, waitFor, states, messages, push, open, navigate, holdOneDrainEach };
        return true;
      })()`);
      expect(await phase(`
        const capture = document.querySelector('#wsCaptureBtn');
        if (!await waitFor(() => !capture.hidden, 3000)) throw new Error('Stream capture is unavailable');
        if (capture.getAttribute('aria-pressed') !== 'true') capture.click();
        const sse = document.querySelector('#sseCaptureToggle');
        sse.checked = true;
        sse.dispatchEvent(new Event('change', { bubbles: true }));
        open(1);
        await waitFor(() => states().join() === 'Open,Open', 4000);
        window.__wrappersBefore = window.__wrappers.length;
        return states();
      `)).toEqual(['Open', 'Open']);

      // The same document: a drain answered during the check, and anything
      // the page queued meanwhile, still reaches the open rows.
      expect(await phase(`
        push(1, [{ kind: 'ws-received', preview: 'in flight' }]);
        await holdOneDrainEach();
        window.__holdOrigin = true;
        navigate();
        window.__heldDrains.splice(0).forEach((release) => release());
        push(1, [{ kind: 'ws-received', preview: 'during check' }]);
        const drainsAtCheck = window.__drains;
        await sleep(1300);
        return { drains: window.__drains - drainsAtCheck, states: states() };
      `)).toEqual({ drains: 0, states: ['Open', 'Open'] });
      expect(await phase(`
        window.__holdOrigin = false;
        window.__heldOrigins.splice(0).forEach((answer) => answer(window.__origin));
        let tries = 0;
        while (tries < 30 && !(await messages(0)).includes('during check')) tries += 1;
        while (tries < 60 && !(await messages(1)).includes('during check')) tries += 1;
        return { states: states(), ws: await messages(0), sse: await messages(1),
          wrappers: window.__wrappers.length - window.__wrappersBefore };
      `)).toEqual({
        states: ['Open', 'Open'],
        ws: ['before 1', 'in flight', 'during check'],
        sse: ['before 1', 'in flight', 'during check'],
        wrappers: 0,
      });

      // Back-to-back navigations: only the latest check decides, and it takes
      // over the drain answer the earlier one held.
      expect(await phase(`
        push(1, [{ kind: 'ws-received', preview: 'two checks' }]);
        await holdOneDrainEach();
        window.__holdOrigin = true;
        navigate();
        window.__heldDrains.splice(0).forEach((release) => release());
        navigate();
        const reads = window.__heldOrigins.splice(0);
        window.__holdOrigin = false;
        reads[0](9999.5);
        await sleep(100);
        const afterEarlier = states();
        reads[1](window.__origin);
        let tries = 0;
        while (tries < 30 && !(await messages(0)).includes('two checks')) tries += 1;
        while (tries < 60 && !(await messages(1)).includes('two checks')) tries += 1;
        return { reads: reads.length, afterEarlier, states: states(), ws: await messages(0), sse: await messages(1) };
      `)).toEqual({
        reads: 2,
        afterEarlier: ['Open', 'Open'],
        states: ['Open', 'Open'],
        ws: ['before 1', 'in flight', 'during check', 'two checks'],
        sse: ['before 1', 'in flight', 'during check', 'two checks'],
      });

      // A new document: its open rows end, and an answer that was in flight
      // for the old document is dropped.
      expect(await phase(`
        push(1, [{ kind: 'ws-received', preview: 'old document' }]);
        await holdOneDrainEach();
        window.__holdOrigin = true;
        navigate();
        window.__heldDrains.splice(0).forEach((release) => release());
        window.__origin = 2000.5;
        window.__holdOrigin = false;
        window.__heldOrigins.splice(0).forEach((answer) => answer(window.__origin));
        await waitFor(() => states().join() === 'Navigated,Navigated', 3000);
        return { states: states(), ws: await messages(0), sse: await messages(1),
          wrappers: window.__wrappers.slice(window.__wrappersBefore) };
      `)).toEqual({
        states: ['Navigated', 'Navigated'],
        ws: ['before 1', 'in flight', 'during check', 'two checks'],
        sse: ['before 1', 'in flight', 'during check', 'two checks'],
        wrappers: ['ws', 'sse'],
      });

      // A failed read, a non-number and a check that never answers each count
      // as a new document. After the failed read and the timeout, a second
      // read names the new document, so its rows survive the next URL change.
      expect(await phase(`
        open(2);
        await waitFor(() => states().slice(2).join() === 'Open,Open', 4000);
        window.__origin = 2500.5;
        window.__failReads = 1;
        navigate();
        await waitFor(() => states().slice(2).join() === 'Navigated,Navigated', 3000);
        const failed = states().slice(2);
        open(3);
        await waitFor(() => states().slice(4).join() === 'Open,Open', 4000);
        navigate();
        await sleep(300);
        return { failed, next: states().slice(4) };
      `)).toEqual({ failed: ['Navigated', 'Navigated'], next: ['Open', 'Open'] });
      expect(await phase(`
        window.__origin = '2500.5';
        navigate();
        await waitFor(() => states().slice(4).join() === 'Navigated,Navigated', 3000);
        return states().slice(4);
      `)).toEqual(['Navigated', 'Navigated']);
      expect(await phase(`
        window.__origin = 3000.75;
        navigate();
        await sleep(200);
        open(4);
        await waitFor(() => states().slice(6).join() === 'Open,Open', 4000);
        window.__holdOrigin = true;
        navigate();
        await sleep(500);
        return states().slice(6);
      `)).toEqual(['Open', 'Open']);
      expect(await phase(`
        await waitFor(() => states().slice(6).join() === 'Navigated,Navigated', 4000);
        const timedOut = states().slice(6);
        window.__holdOrigin = false;
        const reads = window.__heldOrigins.splice(0);
        reads.forEach((answer) => answer(window.__origin));
        await sleep(200);
        return { timedOut, reads: reads.length, all: states() };
      `)).toEqual({ timedOut: ['Navigated', 'Navigated'], reads: 2, all: Array(8).fill('Navigated') });

      // The late answer leaves nothing behind: drains resume for new rows,
      // and the second read lets them survive the next URL change.
      expect(await phase(`
        open(5);
        await waitFor(() => states().slice(8).join() === 'Open,Open', 4000);
        navigate();
        await sleep(300);
        return { states: states().slice(8), ws: await messages(8), sse: await messages(9) };
      `)).toEqual({ states: ['Open', 'Open'], ws: ['before 5'], sse: ['before 5'] });

      // The second read counts only a page that has the wrappers, and only
      // if no navigation was reported before it answered. Otherwise the
      // document stays unknown and the next URL change ends the rows.
      expect(await phase(`
        window.__failReads = 1;
        window.__wrapperless = true;
        navigate();
        await waitFor(() => states().slice(8).join() === 'Navigated,Navigated', 3000);
        window.__wrapperless = false;
        open(6);
        await waitFor(() => states().slice(10).join() === 'Open,Open', 4000);
        navigate();
        await waitFor(() => states().slice(10).join() === 'Navigated,Navigated', 3000);
        return states().slice(8);
      `)).toEqual(Array(4).fill('Navigated'));
      expect(await phase(`
        open(7);
        await waitFor(() => states().slice(12).join() === 'Open,Open', 4000);
        window.__failReads = 1;
        window.__holdOrigin = true;
        navigate();
        await waitFor(() => states().slice(12).join() === 'Navigated,Navigated', 3000);
        open(8);
        await waitFor(() => states().slice(14).join() === 'Open,Open', 4000);
        navigate();
        const reads = window.__heldOrigins.splice(0);
        window.__holdOrigin = false;
        reads.forEach((answer) => answer(window.__origin));
        await waitFor(() => states().slice(14).join() === 'Navigated,Navigated', 3000);
        return { reads: reads.length, states: states().slice(12) };
      `)).toEqual({ reads: 2, states: Array(4).fill('Navigated') });
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'pending requests update the same row and remain consistent across Clear and Undo',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      initScript: LIVE_CAPTURE_INIT_SCRIPT + `
        window.__harEntries = [];
        window.__harPolls = 0;
        chrome.devtools.network.getHAR = (callback) => {
          window.__harPolls += 1;
          callback({ entries: window.__harEntries });
        };
      `,
    });
    try {
      const result = await evaluate(page.cdp, `(async () => {${WAIT_FOR_IN_PAGE}
        const first = {
          startedDateTime: new Date().toISOString(), time: 0,
          request: { method: 'GET', url: 'https://example.test/delayed', headers: [] },
          response: { status: 0, headers: [], content: {} }, timings: {},
        };
        window.__harEntries = [first];
        const rows = () => Array.from(document.querySelectorAll('#tbody tr[data-row-id]'));
        const values = () => rows().map((row) => [row.dataset.rowId, row.querySelector('[data-col-id="status"]').textContent]);
        await waitFor(() => values()[0]?.[1] === 'Pending', 2400);
        const pending = values();
        rows()[0]?.click();
        document.getElementById('clearBtn').click();
        const nextPoll = window.__harPolls + 1;
        await waitFor(() => window.__harPolls >= nextPoll, 2400);
        const afterClear = values();
        document.getElementById('undoClearBtn').click();
        const afterUndoPoll = window.__harPolls + 1;
        await waitFor(() => window.__harPolls >= afterUndoPoll, 2400);
        const pendingAfterUndo = values();
        document.getElementById('clearBtn').click();
        const done = {
          ...first, time: 1500,
          response: { status: 200, statusText: 'OK', headers: [], content: { size: 2, text: 'ok', mimeType: 'text/plain' } },
        };
        window.__harEntries = [done];
        window.__networkPlusLiveListener(done);
        const clearedAfterCompletion = values();
        document.getElementById('undoClearBtn').click();
        return { pending, afterClear, pendingAfterUndo, clearedAfterCompletion, undone: values() };
      })()`, true);
      expect(result.pending).toEqual([['1', 'Pending']]);
      expect(result.afterClear).toEqual([]);
      expect(result.pendingAfterUndo).toEqual([['1', 'Pending']]);
      expect(result.clearedAfterCompletion).toEqual([]);
      expect(result.undone).toEqual([['1', '200']]);
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'requests DevTools finished before the panel opened are seeded once and finish in place',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      initScript: LIVE_CAPTURE_INIT_SCRIPT + `
        const startedAt = Date.now() - 5000;
        const at = (offset) => new Date(startedAt + offset).toISOString();
        const entry = (offset, url, status, extra) => ({
          startedDateTime: at(offset), time: status ? 40 : 0,
          request: { method: 'GET', url, headers: [] },
          response: { status, statusText: status ? 'OK' : '', headers: [], content: { size: 2, mimeType: 'text/plain' } },
          timings: {}, ...extra,
        });
        window.__streaming = entry(300, 'https://example.test/download', 200);
        window.__harEntries = [
          entry(0, 'https://example.test/', 200),
          entry(100, 'https://example.test/app.js', 200),
          entry(200, 'https://example.test/waiting', 0),
          window.__streaming,
          entry(400, 'wss://example.test/socket', 101),
          { ...entry(500, 'https://example.test/events', 200),
            response: { status: 200, headers: [], content: { size: 0, mimeType: 'text/event-stream' } } },
          entry(600, 'https://example.test/twice', 200),
          entry(600, 'https://example.test/twice', 200),
          { ...entry(700, 'https://example.test/refused', 0), time: 1, response: { status: 0, headers: [], content: {}, _error: 'net::ERR_CONNECTION_REFUSED' } },
        ];
        window.__harPolls = 0;
        // DevTools answers getHAR asynchronously, after init has finished.
        chrome.devtools.network.getHAR = (callback) => {
          window.__harPolls += 1;
          setTimeout(() => callback({ entries: window.__harEntries }), 0);
        };
      `,
    });
    try {
      const result = await evaluate(page.cdp, `(async () => {${WAIT_FOR_IN_PAGE}
        const rows = () => Array.from(document.querySelectorAll('#tbody tr[data-row-id]'));
        const values = () => rows().map((row) => [
          row.dataset.rowId,
          row.querySelector('[data-col-id="path"]').title,
          row.querySelector('[data-col-id="status"]').textContent,
        ]);
        const duration = (id) => document.querySelector('#tbody tr[data-row-id="' + id + '"] [data-col-id="duration"]').textContent;
        await waitFor(() => rows().length >= 7, 3000);
        // IDs follow the start order, the request still waiting included.
        const seededDuration = duration('4');
        const seeded = values().filter(([, path]) => path !== '/waiting');
        const waiting = values().filter(([, path]) => path === '/waiting');
        const status = document.querySelector('#statusText').textContent;
        const polls = window.__harPolls;
        await waitFor(() => window.__harPolls >= polls + 2, 3000);
        const afterPolls = values();
        window.__networkPlusLiveListener({ ...window.__streaming, time: 900,
          response: { ...window.__streaming.response, content: { size: 9, mimeType: 'text/plain' } } });
        window.__networkPlusLiveListener({ ...window.__harEntries[6], time: 80 });
        window.__networkPlusLiveListener({
          startedDateTime: new Date().toISOString(), time: 12,
          request: { method: 'GET', url: 'https://example.test/later', headers: [] },
          response: { status: 204, headers: [], content: { size: 0 } }, timings: {},
        });
        await waitFor(() => rows().length === afterPolls.length + 1 && duration('4') !== seededDuration, 3000);
        return { seeded, waiting, status, afterPolls, finished: values(), durations: [seededDuration, duration('4')] };
      })()`, true);
      expect(result.seeded).toEqual([
        ['1', '/', '200'],
        ['2', '/app.js', '200'],
        ['4', '/download', '200'],
        ['5', '/twice', '200'],
        ['6', '/twice', '200'],
        ['7', '/refused', 'Failed'],
      ]);
      expect(result.waiting).toEqual([['3', '/waiting', 'Pending']]);
      expect(result.status).toContain('6 requests');
      expect(result.afterPolls.filter(([, path]) => path !== '/waiting')).toEqual(result.seeded);
      expect(result.finished.filter(([, path]) => path !== '/waiting')).toEqual([
        ...result.seeded,
        [expect.any(String), '/later', '204'],
      ]);
      expect(result.durations).toEqual(['40 ms', '900 ms']);
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'failed requests show Failed or Canceled, count as Other, and explain the missing body',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      initScript: LIVE_CAPTURE_INIT_SCRIPT + "localStorage.setItem('networkPlus.lang', 'en');",
    });
    const { cdp } = page;
    try {
      await waitForLiveNetworkListener(cdp);
      const result = await evaluate(cdp, `(async () => {${WAIT_FOR_IN_PAGE}
        window.__failedReads = 0;
        const emit = (path, status, statusText, error) => window.__networkPlusLiveListener({
          startedDateTime: new Date().toISOString(), time: 3,
          request: { method: 'GET', url: 'https://example.test' + path, headers: [] },
          response: { status, statusText, headers: [], content: { size: 0, mimeType: 'x-unknown' }, _error: error },
          timings: {},
          getContent: (callback) => {
            if (error) window.__failedReads += 1;
            callback(error ? null : 'down', '');
          },
        });
        emit('/refused', 0, '', 'net::ERR_CONNECTION_REFUSED');
        emit('/cors', 200, 'OK', 'net::ERR_FAILED');
        emit('/aborted', 0, '', 'net::ERR_ABORTED');
        emit('/unavailable', 503, 'Service Unavailable', null);
        const rows = () => Array.from(document.querySelectorAll('#tbody tr[data-row-id]'));
        const find = (path) => rows().find((row) => row.querySelector('[data-col-id="path"]').title === path);
        await waitFor(() => rows().length === 4, 3000);
        const cells = () => rows().map((row) => {
          const cell = row.querySelector('[data-col-id="status"]');
          return [row.querySelector('[data-col-id="path"]').title, cell.textContent, cell.title, row.classList.contains('request-failed')];
        });
        const color = (path) => getComputedStyle(find(path).querySelector('[data-col-id="status"]')).color;
        const english = cells();
        const colors = { refused: color('/refused'), aborted: color('/aborted'), unavailable: color('/unavailable') };
        const counts = Object.fromEntries([...document.querySelectorAll('[data-status-facet]')].map((button) =>
          [button.dataset.statusFacet, Number(button.querySelector('.analysis-count').textContent)]));
        const details = async (path, text) => {
          find(path).click();
          document.getElementById('res-tab-body').click();
          await waitFor(() => document.getElementById('res-body').textContent.includes(text), 3000);
          const strip = document.getElementById('detailsSummary');
          return {
            status: [...strip.children].filter((item) => item.classList.contains('details-summary-status'))
              .map((item) => [item.textContent, item.title, item.classList.contains('details-summary-status--5xx')]),
            infoStatus: [...document.querySelectorAll('#res-headers .kv .key')]
              .filter((key) => key.textContent === 'Status').map((key) => key.nextElementSibling.textContent),
            body: document.getElementById('res-body').textContent.includes(text),
          };
        };
        const cors = await details('/cors', 'The request failed, so there is no response body.');
        const refused = await details('/refused', 'The request failed, so there is no response body.');
        document.querySelector('[data-status-facet="other"]').click();
        const other = rows().map((row) => row.querySelector('[data-col-id="path"]').title);
        document.querySelector('[data-status-facet="all"]').click();
        const language = document.getElementById('langSelect');
        language.value = 'ja';
        language.dispatchEvent(new Event('change', { bubbles: true }));
        await waitFor(() => document.documentElement.lang === 'ja', 3000);
        const japanese = cells().map(([path, text]) => [path, text]);
        const aborted = await details('/aborted', 'リクエストが失敗したため、レスポンス本文はありません。');
        await new Promise((resolve) => setTimeout(resolve, 300));
        return { english, colors, counts, cors, refused, other, japanese, aborted, failedReads: window.__failedReads };
      })()`, true);
      expect(result.english).toEqual([
        ['/refused', 'Failed', 'net::ERR_CONNECTION_REFUSED', true],
        ['/cors', 'Failed', 'net::ERR_FAILED · HTTP 200', true],
        ['/aborted', 'Canceled', 'net::ERR_ABORTED', true],
        ['/unavailable', '503', '503', false],
      ]);
      expect(result.colors.refused).toBe(result.colors.unavailable);
      expect(result.colors.aborted).toBe(result.colors.unavailable);
      expect(result.counts).toEqual({ all: 4, '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 1, other: 3, pending: 0 });
      expect(result.cors).toEqual({
        status: [['Failed · net::ERR_FAILED', 'net::ERR_FAILED · HTTP 200', true]],
        infoStatus: ['200 OK'],
        body: true,
      });
      expect(result.refused).toEqual({
        status: [['Failed · net::ERR_CONNECTION_REFUSED', 'net::ERR_CONNECTION_REFUSED', true]],
        infoStatus: [],
        body: true,
      });
      expect(result.other).toEqual(['/refused', '/cors', '/aborted']);
      expect(result.japanese).toEqual([
        ['/refused', '失敗'],
        ['/cors', '失敗'],
        ['/aborted', 'キャンセル'],
        ['/unavailable', '503'],
      ]);
      expect(result.aborted.status).toEqual([['キャンセル · net::ERR_ABORTED', 'net::ERR_ABORTED', true]]);
      expect(result.aborted.body).toBe(true);
      // DevTools has no body for a failed request, so none is read.
      expect(result.failedReads).toBe(0);
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'responses from a cache or a service worker say so and stay out of the transferred total',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      initScript: LIVE_CAPTURE_INIT_SCRIPT + "localStorage.setItem('networkPlus.lang', 'en');" +
        `localStorage.setItem('networkPlus.retention.v1', '{"requestLimit":100,"unlimited":false}');`,
    });
    const { cdp } = page;
    try {
      await waitForLiveNetworkListener(cdp);
      const result = await evaluate(cdp, `(async () => {${WAIT_FOR_IN_PAGE}
        // The fields Chrome 158 sets: _fromCache with bodySize 0 for a cache
        // hit, response._fetchedViaServiceWorker with bodySize -1.
        const emit = (path, bodySize, size, extra, response) => window.__networkPlusLiveListener({
          startedDateTime: new Date().toISOString(), time: 1, ...extra,
          request: { method: 'GET', url: 'https://example.test' + path, headers: [] },
          response: { status: 200, statusText: 'OK', headers: [], bodySize, content: { size, mimeType: 'application/json' }, ...response },
          timings: {},
          getContent: (callback) => callback('{}', ''),
        });
        emit('/disk', 0, 15, { _fromCache: 'disk' });
        emit('/memory', 0, 2048, { _fromCache: 'memory' });
        emit('/worker', -1, 53, {}, { _fetchedViaServiceWorker: true });
        emit('/network', 25, 15, {});
        const rows = () => Array.from(document.querySelectorAll('#tbody tr[data-row-id]'));
        const pathOf = (row) => row.querySelector('[data-col-id="path"]').title;
        await waitFor(() => rows().length === 4, 3000);
        const cells = () => rows().map((row) => {
          const cell = row.querySelector('[data-col-id="size"]');
          const tag = cell.querySelector('.served-from-tag');
          return [pathOf(row), cell.textContent, cell.title, Boolean(tag) && tag.scrollWidth <= cell.clientWidth];
        });
        const english = cells();
        const total = [document.getElementById('totalSize').textContent, document.getElementById('totalSize').title];
        const header = document.querySelector('.title-row th[data-col-id="size"]');
        header.click();
        await waitFor(() => header.classList.contains('is-sorted'), 3000);
        const ascending = rows().map(pathOf);
        header.click();
        await waitFor(() => rows().map(pathOf)[0] !== ascending[0], 3000);
        const descending = rows().map(pathOf);
        const strip = async (path) => {
          rows().find((row) => pathOf(row) === path).click();
          await waitFor(() => document.getElementById('detailsSummary').textContent.includes('B'), 3000);
          return [...document.getElementById('detailsSummary').children]
            .filter((item) => /details-summary-(size|served-from)/.test(item.className))
            .map((item) => [item.textContent, item.title]);
        };
        const disk = await strip('/disk');
        const network = await strip('/network');
        const language = document.getElementById('langSelect');
        language.value = 'ja';
        language.dispatchEvent(new Event('change', { bubbles: true }));
        await waitFor(() => document.documentElement.lang === 'ja', 3000);
        const japanese = cells().map(([path, text, title]) => [path, text, title]);
        const worker = await strip('/worker');
        // Back in ID order new rows are appended to the rendered table, and
        // retention then evicts the four oldest rows: only the transferred
        // bytes they added may come off the total.
        const idHeader = document.querySelector('.title-row th[data-col-id="id"]');
        idHeader.click();
        await waitFor(() => idHeader.classList.contains('is-sorted') && pathOf(rows()[0]) === '/disk', 3000);
        for (let index = 0; index < 96; index += 1) emit('/bulk-' + index, 100, 15, {});
        await waitFor(() => rows().length === 100, 5000);
        for (let index = 0; index < 4; index += 1) emit('/tail-' + index, 100, 15, {});
        await waitFor(() => rows().length === 100 && !rows().some((row) => pathOf(row) === '/disk'), 5000);
        await new Promise((resolve) => setTimeout(resolve, 300));
        const evicted = document.getElementById('totalSize').textContent;
        return { english, total, ascending, descending, disk, network, japanese, worker, evicted };
      })()`, true);
      expect(result.english).toEqual([
        ['/disk', 'disk', 'Served from the disk cache. Nothing came over the network.', true],
        ['/memory', 'memory', 'Served from the memory cache. Nothing came over the network.', true],
        ['/worker', 'SW', 'Answered by a service worker. A request the worker sent itself has its own row.', true],
        ['/network', '25 B', '25 B', false],
      ]);
      expect(result.total).toEqual(['25 B', '25 B transferred across visible requests']);
      // As in DevTools, responses that never came over the network sort first.
      expect(result.ascending).toEqual(['/disk', '/worker', '/memory', '/network']);
      expect(result.descending).toEqual(['/network', '/memory', '/worker', '/disk']);
      expect(result.disk).toEqual([
        ['15 B', ''],
        ['disk cache', 'Served from the disk cache. Nothing came over the network.'],
      ]);
      expect(result.network).toEqual([['25 B', '']]);
      // Still sorted by Size, descending.
      expect(result.japanese).toEqual([
        ['/network', '25 B', '25 B'],
        ['/memory', 'メモリ', 'メモリ キャッシュから返されました。通信はしていません。'],
        ['/worker', 'SW', 'Service Worker が返しました。Service Worker 自身が送ったリクエストは別の行にあります。'],
        ['/disk', 'ディスク', 'ディスク キャッシュから返されました。通信はしていません。'],
      ]);
      // 100 rows of 100 B. Subtracting the evicted rows' body sizes left 7.7 KB.
      expect(result.evicted).toBe('9.8 KB');
      expect(result.worker).toEqual([
        ['53 B', ''],
        ['Service Worker', 'Service Worker が返しました。Service Worker 自身が送ったリクエストは別の行にあります。'],
      ]);
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'a short panel shortens the open search panel and puts it on one line when it is wide enough',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      width: 1069,
      height: 272,
      initScript: LIVE_CAPTURE_INIT_SCRIPT + "localStorage.setItem('networkPlus.lang', 'en');",
    });
    const { cdp } = page;
    const resize = async (width, height = 272) => {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      await settleLayout(cdp);
    };
    const MEASURE = `(() => {
      const box = (element) => element.getBoundingClientRect();
      const round = (value) => Math.round(value * 10) / 10;
      const panel = document.getElementById('searchPanel');
      const rows = document.getElementById('searchRows');
      const footer = panel.querySelector('.search-panel-footer');
      const targets = Array.from(panel.querySelectorAll('button, input.search-keyword-input'))
        .filter((element) => element.getClientRects().length > 0)
        .map((element) => [element.id || element.className, round(box(element).height)]);
      const notice = document.getElementById('searchPanelNotice');
      // Every control stays inside the panel and clear of the others.
      const controls = Array.from(panel.querySelectorAll('button, input.search-keyword-input, .search-matches-only, .search-kw-count, #searchPanelNotice'))
        .filter((element) => element.getClientRects().length > 0)
        .map((element) => [element.id || element.className, box(element)]);
      const outer = box(panel);
      const outside = controls.filter(([, r]) => r.left < outer.left - 0.5 || r.right > outer.right + 0.5 || r.top < outer.top - 0.5 || r.bottom > outer.bottom + 0.5)
        .map(([name]) => name);
      const overlaps = [];
      controls.forEach(([a, r], i) => controls.slice(i + 1).forEach(([b, q]) => {
        if (Math.min(r.right, q.right) - Math.max(r.left, q.left) > 1 && Math.min(r.bottom, q.bottom) - Math.max(r.top, q.top) > 1) overlaps.push(a + ' / ' + b);
      }));
      return {
        density: document.documentElement.getAttribute('data-density'),
        height: round(box(panel).height),
        outside,
        overlaps,
        // One line: the footer starts level with the first keyword row.
        oneLine: Math.abs(box(footer).top - box(rows).top) < 1,
        footerBelowRows: box(footer).top >= box(rows).bottom - 0.5,
        input: round(box(panel.querySelector('.search-keyword-input')).width),
        notice: round(box(notice).width),
        smallTargets: targets.filter(([, value]) => value < 24),
      };
    })()`;
    try {
      await waitForLiveNetworkListener(cdp);
      await evaluate(cdp, `(() => { document.getElementById('searchToggleBtn').click(); })()`);
      await settleLayout(cdp);
      const wide = await evaluate(cdp, MEASURE);
      await evaluate(cdp, `(() => { document.getElementById('searchAddBtn').click(); })()`);
      await settleLayout(cdp);
      const wideTwo = await evaluate(cdp, MEASURE);
      // An invalid regular expression adds its error line under the keyword.
      const typeFirst = (value) => evaluate(cdp, `(() => {
        const input = document.querySelector('.search-keyword-input');
        input.value = ${JSON.stringify(value)};
        input.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await evaluate(cdp, `(() => { document.getElementById('searchOptRegexBtn').click(); })()`);
      await typeFirst('[');
      await settleLayout(cdp);
      const wideError = await evaluate(cdp, `(() => {
        const error = document.querySelector('.search-keyword-error:not(:empty)');
        const panel = document.getElementById('searchPanel').getBoundingClientRect();
        const box = error?.getBoundingClientRect();
        return { shown: !!error, inside: !!box && box.top >= panel.top && box.bottom <= panel.bottom + 0.5, measure: ${MEASURE} };
      })()`);
      await typeFirst('');
      await evaluate(cdp, `(() => { document.getElementById('searchOptRegexBtn').click(); })()`);
      await settleLayout(cdp);
      await resize(900);
      const narrower = await evaluate(cdp, MEASURE);
      await evaluate(cdp, `(() => {
        const select = document.getElementById('densitySelect');
        select.value = 'standard';
        select.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await settleLayout(cdp);
      await resize(1069);
      const standard = await evaluate(cdp, MEASURE);
      // Closing and reopening the panel keeps the layout the stylesheet gives it.
      await evaluate(cdp, `(() => {
        const select = document.getElementById('densitySelect');
        select.value = 'auto';
        select.dispatchEvent(new Event('change', { bubbles: true }));
        document.getElementById('searchToggleBtn').click();
      })()`);
      await settleLayout(cdp);
      const closed = await evaluate(cdp, `getComputedStyle(document.getElementById('searchPanel')).display`);
      await evaluate(cdp, `(() => { document.getElementById('searchToggleBtn').click(); })()`);
      await settleLayout(cdp);
      const reopened = await evaluate(cdp, MEASURE);

      const clear = { smallTargets: [], outside: [], overlaps: [] };
      expect(wide).toMatchObject({ density: 'compact', oneLine: true, ...clear });
      expect(wide.height).toBeLessThanOrEqual(36);
      // Room to type, and room for the note (it keeps its full text as a tooltip).
      expect(wide.input).toBeGreaterThanOrEqual(180);
      expect(wide.notice).toBeGreaterThanOrEqual(120);
      // A second keyword (with its remove button) adds one row; the controls
      // stay beside the first.
      expect(wideTwo).toMatchObject({ oneLine: true, ...clear });
      expect(wideTwo.height).toBeLessThanOrEqual(wide.height + 28);
      expect(wideError).toMatchObject({ shown: true, inside: true, measure: { oneLine: true, ...clear } });
      // Below the width the one-line layout needs, two tighter lines.
      expect(narrower).toMatchObject({ density: 'compact', oneLine: false, footerBelowRows: true, ...clear });
      expect(narrower.height).toBeLessThan(standard.height);
      // Standard keeps today's layout.
      expect(standard).toMatchObject({ density: null, oneLine: false, footerBelowRows: true, ...clear });
      expect(closed).toBe('none');
      expect(reopened).toMatchObject({ density: 'compact', oneLine: true });
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'a short panel keeps Close in view in Settings and fits it in columns when it is wide enough',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      width: 1069,
      height: 272,
      initScript: LIVE_CAPTURE_INIT_SCRIPT + "localStorage.setItem('networkPlus.lang', 'en');",
    });
    const { cdp } = page;
    const resize = async (width, height) => {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      await settleLayout(cdp);
    };
    const MEASURE = `(() => {
      const box = (element) => element.getBoundingClientRect();
      const dialog = document.getElementById('settingsDialog');
      const body = dialog.querySelector('.settings-body');
      const outer = box(dialog);
      const inside = (r, area) => r.left >= area.left - 0.5 && r.right <= area.right + 0.5 && r.top >= area.top - 0.5 && r.bottom <= area.bottom + 0.5;
      const sections = Array.from(dialog.querySelectorAll('.settings-section')).filter((section) => section.getClientRects().length > 0);
      const controls = Array.from(dialog.querySelectorAll('select, input, button')).filter((element) => element.getClientRects().length > 0);
      const close = box(document.getElementById('settingsCloseBtn'));
      const bodyScrolls = !!body && body.scrollHeight > body.clientHeight + 1;
      return {
        open: dialog.open,
        width: Math.round(outer.width),
        sections: sections.length,
        columns: new Set(sections.map((section) => Math.round(box(section).left))).size,
        dialogScrolls: dialog.scrollHeight > dialog.clientHeight + 1,
        bodyScrolls,
        bodyOverflow: body ? body.scrollHeight - body.clientHeight : 0,
        closeInView: inside(close, outer) && close.bottom <= innerHeight,
        closeBelowSections: close.top >= Math.max(...sections.map((section) => box(section).bottom)),
        // Every control outside a scrolling section list lies inside the dialog.
        outside: controls.filter((element) => !(bodyScrolls && body.contains(element)))
          .filter((element) => !inside(box(element), outer)).map((element) => element.id),
        smallTargets: controls.filter((element) => box(element).height < 24).map((element) => element.id),
        // No control, label or line of text sits on another (a nowrap Save
        // once overflowed its column onto the checkbox label).
        overlaps: (() => {
          const items = Array.from(dialog.querySelectorAll('select, input, button, label, p, h2, h3')).filter((element) => element.getClientRects().length > 0);
          const found = [];
          items.forEach((a, index) => items.slice(index + 1).forEach((b) => {
            if (a.contains(b) || b.contains(a)) return;
            const r = box(a);
            const q = box(b);
            if (Math.min(r.right, q.right) - Math.max(r.left, q.left) > 1 && Math.min(r.bottom, q.bottom) - Math.max(r.top, q.top) > 1) {
              found.push((a.id || a.className || a.tagName) + ' / ' + (b.id || b.className || b.tagName));
            }
          }));
          return found;
        })(),
        focus: document.activeElement && document.activeElement.id,
      };
    })()`;
    try {
      await waitForLiveNetworkListener(cdp);
      // Live DevTools sessions show the SSE section; this stub has no stream
      // capture, so show it the same way to measure the full dialog.
      await evaluate(cdp, `(() => {
        document.getElementById('sseCaptureSettings').hidden = false;
        document.getElementById('settingsBtn').click();
      })()`);
      await settleLayout(cdp);
      const wide = await evaluate(cdp, MEASURE);
      await evaluate(cdp, `(() => {
        const select = document.getElementById('langSelect');
        select.value = 'ja';
        select.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await settleLayout(cdp);
      const wideJa = await evaluate(cdp, MEASURE);
      await evaluate(cdp, `(() => {
        const select = document.getElementById('langSelect');
        select.value = 'en';
        select.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      // A session without the SSE section (an imported HAR, say).
      await evaluate(cdp, `(() => { document.getElementById('sseCaptureSettings').hidden = true; })()`);
      await settleLayout(cdp);
      const wideNoSse = await evaluate(cdp, MEASURE);
      await evaluate(cdp, `(() => { document.getElementById('sseCaptureSettings').hidden = false; })()`);
      await resize(1000, 272);
      const wideEdge = await evaluate(cdp, MEASURE);
      await resize(760, 272);
      const middle = await evaluate(cdp, MEASURE);
      await resize(554, 272);
      const narrow = await evaluate(cdp, MEASURE);
      // Scrolled to the end, Save is reachable and Close is still in view.
      const narrowEnd = await evaluate(cdp, `(() => {
        const body = document.querySelector('#settingsDialog .settings-body');
        if (body) body.scrollTop = body.scrollHeight;
        const save = document.getElementById('retentionSaveBtn').getBoundingClientRect();
        const area = (body || document.getElementById('settingsDialog')).getBoundingClientRect();
        return { saveInView: save.top >= area.top - 0.5 && save.bottom <= area.bottom + 0.5, measure: ${MEASURE} };
      })()`);
      await resize(1069, 900);
      const tall = await evaluate(cdp, MEASURE);
      await evaluate(cdp, `(() => { document.getElementById('settingsCloseBtn').click(); })()`);
      const closed = await evaluate(cdp, `document.getElementById('settingsDialog').open`);

      const clear = { outside: [], smallTargets: [], overlaps: [] };
      // Five sections: the fullest dialog a live session opens. From 1000px
      // wide Density and SSE take a column each, so the SSE help text fits too.
      expect(wide).toMatchObject({
        open: true,
        sections: 5,
        columns: 4,
        dialogScrolls: false,
        bodyScrolls: false,
        closeInView: true,
        focus: 'langSelect',
        ...clear,
      });
      // Japanese fits here too; the slack allows for other system fonts.
      expect(wideJa).toMatchObject({ columns: 4, dialogScrolls: false, closeInView: true, smallTargets: [], overlaps: [] });
      expect(wideJa.bodyOverflow).toBeLessThanOrEqual(16);
      // Without the SSE section the groups keep three columns.
      expect(wideNoSse).toMatchObject({ sections: 4, columns: 3, dialogScrolls: false, bodyScrolls: false, closeInView: true, ...clear });
      expect(wideEdge).toMatchObject({ sections: 5, columns: 4, dialogScrolls: false, bodyScrolls: false, closeInView: true, ...clear });
      // Narrower columns wrap more text; the sections may scroll, Close stays in view.
      expect(middle).toMatchObject({ columns: 3, dialogScrolls: false, closeInView: true, ...clear });
      // Too narrow for columns: the sections scroll under the title and Close.
      expect(narrow).toMatchObject({ columns: 1, dialogScrolls: false, bodyScrolls: true, closeInView: true, ...clear });
      expect(narrowEnd).toMatchObject({ saveInView: true, measure: { closeInView: true } });
      // Tall enough for one column: today's dialog, Close under the sections.
      expect(tall).toMatchObject({
        width: 420,
        columns: 1,
        dialogScrolls: false,
        bodyScrolls: false,
        closeInView: true,
        closeBelowSections: true,
        ...clear,
      });
      expect(closed).toBe(false);
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'the stacked layout gives the request list the whole height until a request is selected',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      width: 554,
      height: 543,
      initScript: LIVE_CAPTURE_INIT_SCRIPT +
        "localStorage.setItem('networkPlus.lang', 'en');" +
        `localStorage.setItem('networkPlus.retention.v1', '{"requestLimit":100,"unlimited":false}');`,
    });
    const { cdp } = page;
    const resize = async (width, height) => {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      await settleLayout(cdp);
    };
    const emit = async (from, to) => {
      await evaluate(cdp, `(() => {
        for (let id = ${from}; id <= ${to}; id += 1) {
          window.__networkPlusLiveListener({
            startedDateTime: new Date(1704067200000 + id * 1000).toISOString(),
            time: 12,
            request: { method: 'GET', url: 'https://example.test/stacked/' + id, headers: [] },
            response: { status: 200, statusText: 'OK', headers: [], bodySize: 2, content: { size: 2, mimeType: 'text/plain' } },
            timings: { wait: 12 },
            getContent(callback) { callback('ok', ''); },
          });
        }
      })()`);
    };
    const waitForRows = (predicate, description) => evaluate(cdp, `(async () => {
      ${WAIT_FOR_IN_PAGE}
      const ids = () => Array.from(document.querySelectorAll('#tbody tr[data-row-id]')).map((row) => Number(row.dataset.rowId));
      if (!(await waitFor(() => (${predicate})(ids()), 5000))) throw new Error(${JSON.stringify(description)} + ': ' + ids().length + ' rows');
    })()`, true);
    const MEASURE = `(() => {
      const shown = (element) => !!element && element.getClientRects().length > 0;
      const height = (id) => document.getElementById(id).getBoundingClientRect().height;
      const wrapElement = document.getElementById('tableWrap');
      const wrap = wrapElement.getBoundingClientRect();
      const top = document.querySelector('.title-row th').getBoundingClientRect().bottom;
      const rows = Array.from(document.querySelectorAll('#tbody tr[data-row-id]'));
      const inView = (row) => {
        const box = row.getBoundingClientRect();
        // clientHeight is whole pixels, the row edges are not: allow 1 px.
        return box.top >= top - 1 && box.bottom <= wrap.top + wrapElement.clientHeight + 1;
      };
      const selected = document.querySelector('#tbody tr[aria-selected="true"]');
      const active = document.activeElement;
      return {
        details: shown(document.getElementById('details')),
        resizer: shown(document.getElementById('resizer')),
        guidance: shown(document.getElementById('inspectorEmptyState')),
        // The list's share of the stacked column (list + divider + details).
        listShare: Math.round((wrap.height / (wrap.height + height('resizer') + height('details'))) * 100),
        visibleRows: rows.filter(inView).length,
        lastVisible: (rows.filter(inView).pop() || {}).dataset?.rowId || null,
        selected: selected ? selected.dataset.rowId : null,
        selectedInView: selected ? inView(selected) : null,
        focus: !active || active === document.body ? 'body' : active.dataset.rowId ? 'row' : active.id || active.className,
        basis: wrapElement.style.flexBasis,
        contentPadding: getComputedStyle(document.getElementById('content')).padding,
      };
    })()`;
    const clickRow = async (id) => {
      const point = await evaluate(cdp, `(() => {
        const box = document.querySelector('#tbody tr[data-row-id="${id}"] [data-col-id="path"], #tbody tr[data-row-id="${id}"] td').getBoundingClientRect();
        return { x: Math.round(box.left + Math.min(40, box.width / 2)), y: Math.round(box.top + box.height / 2) };
      })()`);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 });
      await settleLayout(cdp);
    };
    try {
      await waitForLiveNetworkListener(cdp);
      await emit(1, 60);
      await waitForRows('(ids) => ids.length === 60', 'all 60 rows');
      await evaluate(cdp, `document.getElementById('tableWrap').scrollTop = 0`);
      await settleLayout(cdp);
      // Nothing selected: no details pane or divider, the list takes the height.
      const empty = await evaluate(cdp, MEASURE);
      // The last row in view opens the pane below and stays in view as the list shortens.
      await clickRow(empty.lastVisible);
      const opened = await evaluate(cdp, MEASURE);
      // The divider resizes the split as before.
      await evaluate(cdp, `document.getElementById('resizer').focus()`);
      await pressKey(cdp, 'ArrowDown', 'ArrowDown', 40);
      await pressKey(cdp, 'ArrowDown', 'ArrowDown', 40);
      await settleLayout(cdp);
      const resized = await evaluate(cdp, MEASURE);
      // The retention limit evicts the selected row while focus is in the pane:
      // the pane goes and focus moves to the grid, not to the page.
      await evaluate(cdp, `document.getElementById('tableWrap').scrollTop = 0`);
      await settleLayout(cdp);
      await clickRow(1);
      await evaluate(cdp, `document.getElementById('detailsCloseBtn').focus()`);
      await emit(61, 101);
      await waitForRows('(ids) => ids.length === 100 && !ids.includes(1)', 'row 1 evicted');
      await evaluate(cdp, `(async () => {
        ${WAIT_FOR_IN_PAGE}
        await waitFor(() => document.activeElement && document.activeElement !== document.body &&
          !document.getElementById('details').contains(document.activeElement), 2000);
      })()`, true);
      await settleLayout(cdp);
      const evicted = await evaluate(cdp, MEASURE);
      // A window resize while nothing is selected keeps the split for the next selection.
      await resize(554, 500);
      await resize(554, 543);
      await evaluate(cdp, `document.querySelector('#tbody tr[data-row-id="50"]').scrollIntoView({ block: 'center' })`);
      await settleLayout(cdp);
      await clickRow(50);
      const reopened = await evaluate(cdp, MEASURE);
      // Closing a comparison empties the pane but keeps the selection; a later
      // repaint (here a language change) leaves the hidden pane closed.
      await evaluate(cdp, `(async () => {
        ${WAIT_FOR_IN_PAGE}
        for (const id of [50, 51]) {
          document.querySelector('#tbody tr[data-row-id="' + id + '"]')
            .dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
        }
        document.getElementById('analysisCompareBtn').click();
        if (!(await waitFor(() => document.activeElement?.classList.contains('compare-close-btn'), 2000))) {
          throw new Error('The comparison did not open.');
        }
      })()`, true);
      await settleLayout(cdp);
      const comparing = await evaluate(cdp, MEASURE);
      await evaluate(cdp, `(() => {
        document.querySelector('.compare-close-btn')
          .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        const select = document.getElementById('langSelect');
        select.value = 'ja';
        select.dispatchEvent(new Event('change', { bubbles: true }));
        select.value = 'en';
        select.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await settleLayout(cdp);
      const afterComparison = await evaluate(cdp, MEASURE);
      // Clear ends the selection; focus stays on Clear. Side by side, the pane
      // stays hidden too while nothing is selected.
      await evaluate(cdp, `document.getElementById('clearBtn').click()`);
      await emit(103, 110);
      await waitForRows('(ids) => ids.length === 8', 'new rows after Clear');
      const cleared = await evaluate(cdp, MEASURE);
      await resize(1069, 543);
      const wide = await evaluate(cdp, MEASURE);

      expect(empty).toMatchObject({ details: false, resizer: false, selected: null, focus: 'body' });
      expect(empty.listShare).toBe(100);
      expect(empty.visibleRows).toBeGreaterThanOrEqual(12);
      expect(opened).toMatchObject({ details: true, resizer: true, selected: empty.lastVisible, selectedInView: true });
      expect(opened.listShare).toBeLessThan(60);
      expect(resized.basis).toMatch(/^\d+px$/);
      expect(parseInt(resized.basis, 10)).toBeGreaterThan(0);
      expect(evicted).toMatchObject({ details: false, resizer: false, selected: null, focus: 'row' });
      expect(evicted.listShare).toBe(100);
      expect(reopened).toMatchObject({ details: true, resizer: true, selected: '50', selectedInView: true, basis: resized.basis });
      expect(comparing).toMatchObject({ details: true, resizer: true });
      expect(afterComparison).toMatchObject({ details: false, resizer: false });
      expect(cleared).toMatchObject({ details: false, resizer: false, selected: null, focus: 'clearBtn' });
      expect(wide).toMatchObject({ details: false, resizer: false, guidance: false, selected: null });
      // The marker class styles nothing but the stacked split: the workbench keeps its own padding.
      for (const measured of [empty, opened, evicted, cleared, wide]) expect(measured.contentPadding).toBe(opened.contentPadding);
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'side by side the request list takes the whole width until a request is selected',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      width: 1280,
      height: 700,
      initScript: LIVE_CAPTURE_INIT_SCRIPT +
        "localStorage.setItem('networkPlus.lang', 'en');" +
        `localStorage.setItem('networkPlus.retention.v1', '{"requestLimit":100,"unlimited":false}');`,
    });
    const { cdp } = page;
    const resize = async (width, height) => {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      await settleLayout(cdp);
    };
    const emit = async (from, to) => {
      await evaluate(cdp, `(() => {
        for (let id = ${from}; id <= ${to}; id += 1) {
          window.__networkPlusLiveListener({
            startedDateTime: new Date(1704067200000 + id * 1000).toISOString(),
            time: 12,
            request: { method: 'GET', url: 'https://example.test/side/' + id, headers: [] },
            response: { status: 200, statusText: 'OK', headers: [], bodySize: 2, content: { size: 2, mimeType: 'text/plain' } },
            timings: { wait: 12 },
            getContent(callback) { callback('ok', ''); },
          });
        }
      })()`);
    };
    const waitForRows = (predicate, description) => evaluate(cdp, `(async () => {
      ${WAIT_FOR_IN_PAGE}
      const ids = () => Array.from(document.querySelectorAll('#tbody tr[data-row-id]')).map((row) => Number(row.dataset.rowId));
      if (!(await waitFor(() => (${predicate})(ids()), 5000))) throw new Error(${JSON.stringify(description)} + ': ' + ids().length + ' rows');
    })()`, true);
    const MEASURE = `(() => {
      const shown = (element) => !!element && element.getClientRects().length > 0;
      const width = (id) => Math.round(document.getElementById(id).getBoundingClientRect().width);
      const selected = document.querySelector('#tbody tr[aria-selected="true"]');
      const active = document.activeElement;
      return {
        details: shown(document.getElementById('details')),
        resizer: shown(document.getElementById('resizer')),
        listWidth: width('tableWrap'),
        detailsWidth: shown(document.getElementById('details')) ? width('details') : 0,
        contentWidth: width('content'),
        columns: Array.from(document.querySelectorAll('#thead .title-row th[data-col-id]')).map((th) => th.dataset.colId),
        selected: selected ? selected.dataset.rowId : null,
        selectedTop: selected ? Math.round(selected.getBoundingClientRect().top) : null,
        focus: !active || active === document.body ? 'body' : active.dataset.rowId ? 'row' : active.id || active.className,
      };
    })()`;
    const rowTop = (id) => evaluate(cdp, `Math.round(document.querySelector('#tbody tr[data-row-id="${id}"]').getBoundingClientRect().top)`);
    const clickRow = async (id) => {
      const point = await evaluate(cdp, `(() => {
        const box = document.querySelector('#tbody tr[data-row-id="${id}"] [data-col-id="path"], #tbody tr[data-row-id="${id}"] td').getBoundingClientRect();
        return { x: Math.round(box.left + Math.min(40, box.width / 2)), y: Math.round(box.top + box.height / 2) };
      })()`);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 });
      await settleLayout(cdp);
    };
    try {
      await waitForLiveNetworkListener(cdp);
      await emit(1, 40);
      await waitForRows('(ids) => ids.length === 40', 'all 40 rows');
      await evaluate(cdp, `document.getElementById('tableWrap').scrollTop = 0`);
      await settleLayout(cdp);
      // Nothing selected: no details pane or divider, the list takes the width.
      const empty = await evaluate(cdp, MEASURE);
      // Selecting a row opens the pane beside the list; the row stays where it was.
      const topBefore = await rowTop(10);
      await clickRow(10);
      const opened = await evaluate(cdp, MEASURE);
      // The divider resizes the split as before and remembers the width.
      await evaluate(cdp, `document.getElementById('resizer').focus()`);
      await pressKey(cdp, 'ArrowLeft', 'ArrowLeft', 37);
      await pressKey(cdp, 'ArrowLeft', 'ArrowLeft', 37);
      await settleLayout(cdp);
      const resized = await evaluate(cdp, MEASURE);
      const storedWidth = Number(await evaluate(cdp, "localStorage.getItem('networkPlus.detailsWidth.v1')"));
      // The retention limit evicts the selected row while focus is in the pane:
      // the pane goes and focus moves to the grid, not to the page.
      await evaluate(cdp, `document.getElementById('tableWrap').scrollTop = 0`);
      await settleLayout(cdp);
      await clickRow(1);
      await evaluate(cdp, `document.getElementById('detailsCloseBtn').focus()`);
      await emit(41, 101);
      await waitForRows('(ids) => ids.length === 100 && !ids.includes(1)', 'row 1 evicted');
      await evaluate(cdp, `(async () => {
        ${WAIT_FOR_IN_PAGE}
        await waitFor(() => document.activeElement && document.activeElement !== document.body &&
          !document.getElementById('details').contains(document.activeElement), 2000);
      })()`, true);
      await settleLayout(cdp);
      const evicted = await evaluate(cdp, MEASURE);
      // A window that narrows while the pane is hidden re-clamps the remembered
      // width when a selection opens it again.
      await resize(900, 700);
      await evaluate(cdp, `document.querySelector('#tbody tr[data-row-id="50"]').scrollIntoView({ block: 'center' })`);
      await settleLayout(cdp);
      await clickRow(50);
      const reopened = await evaluate(cdp, MEASURE);
      // Clear ends the selection and hides the pane again; focus stays on Clear.
      await evaluate(cdp, `document.getElementById('clearBtn').click()`);
      await emit(103, 110);
      await waitForRows('(ids) => ids.length === 8', 'new rows after Clear');
      const cleared = await evaluate(cdp, MEASURE);

      expect(empty).toMatchObject({ details: false, resizer: false, selected: null, focus: 'body' });
      expect(empty.listWidth).toBe(empty.contentWidth);
      expect(opened).toMatchObject({ details: true, resizer: true, selected: '10', selectedTop: topBefore });
      expect(opened.listWidth + 4 + opened.detailsWidth).toBeGreaterThanOrEqual(opened.contentWidth - 1);
      expect(opened.listWidth + 4 + opened.detailsWidth).toBeLessThanOrEqual(opened.contentWidth + 1);
      // The full-width list shows columns the narrower one hides again.
      expect(opened.columns.length).toBeLessThan(empty.columns.length);
      expect(opened.columns.every((id) => empty.columns.includes(id))).toBe(true);
      expect(resized.detailsWidth).toBeGreaterThan(opened.detailsWidth);
      expect(Math.abs(storedWidth - resized.detailsWidth)).toBeLessThanOrEqual(1);
      expect(evicted).toMatchObject({ details: false, resizer: false, selected: null, focus: 'row' });
      expect(evicted.listWidth).toBe(evicted.contentWidth);
      expect(reopened).toMatchObject({ details: true, resizer: true, selected: '50', contentWidth: 900 });
      expect(reopened.listWidth).toBeGreaterThanOrEqual(240);
      expect(reopened.detailsWidth).toBeGreaterThanOrEqual(400);
      expect(reopened.listWidth + 4 + reopened.detailsWidth).toBeLessThanOrEqual(901);
      expect(cleared).toMatchObject({ details: false, resizer: false, selected: null, focus: 'clearBtn' });
      expect(cleared.listWidth).toBe(cleared.contentWidth);
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'the stacked layout opens the details at 45 percent and remembers a dragged split',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      width: 554,
      height: 543,
      initScript: LIVE_CAPTURE_INIT_SCRIPT + "localStorage.setItem('networkPlus.lang', 'en');",
    });
    const { cdp } = page;
    const KEY = 'networkPlus.stackedSplit.v1';
    const resize = async (width, height) => {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      await settleLayout(cdp);
    };
    // A fresh panel document with 30 live rows and the third one selected.
    const openWithSelection = async () => {
      await evaluate(cdp, `(async () => {
        ${WAIT_FOR_IN_PAGE}
        for (let id = 1; id <= 30; id += 1) {
          window.__networkPlusLiveListener({
            startedDateTime: new Date(1704067200000 + id * 1000).toISOString(),
            time: 12,
            request: { method: 'GET', url: 'https://example.test/split/' + id, headers: [] },
            response: { status: 200, statusText: 'OK', headers: [], bodySize: 2, content: { size: 2, mimeType: 'text/plain' } },
            timings: { wait: 12 },
            getContent(callback) { callback('ok', ''); },
          });
        }
        if (!(await waitFor(() => document.querySelectorAll('#tbody tr[data-row-id]').length === 30, 5000))) {
          throw new Error('rows did not arrive');
        }
        document.getElementById('tableWrap').scrollTop = 0;
        document.querySelector('#tbody tr[data-row-id="3"]').click();
      })()`, true);
      await settleLayout(cdp);
    };
    const reload = async () => {
      await evaluate(cdp, 'window.__beforeReload = true');
      await cdp.send('Page.reload', {});
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        try {
          if (await evaluate(cdp, "!window.__beforeReload && typeof window.__networkPlusLiveListener === 'function'")) break;
        } catch (error) {
          if (!error.message.includes('Execution context was destroyed')) throw error;
        }
        await delay(50);
      }
      await openWithSelection();
    };
    const MEASURE = `(() => {
      const height = (id) => document.getElementById(id).getBoundingClientRect().height;
      const list = height('tableWrap');
      const details = height('details');
      return {
        share: Math.round((list / (list + height('resizer') + details)) * 100),
        list: Math.round(list),
        details: Math.round(details),
        ariaValueNow: Number(document.getElementById('resizer').getAttribute('aria-valuenow')),
        stored: localStorage.getItem(${JSON.stringify(KEY)}),
        storedWidth: localStorage.getItem('networkPlus.detailsWidth.v1'),
      };
    })()`;
    try {
      await waitForLiveNetworkListener(cdp);
      await openWithSelection();
      const first = await evaluate(cdp, MEASURE);
      // Three steps down with the keyboard give the list 30 px more, and that share is stored.
      await evaluate(cdp, `document.getElementById('resizer').focus()`);
      for (let step = 0; step < 3; step += 1) await pressKey(cdp, 'ArrowDown', 'ArrowDown', 40);
      await settleLayout(cdp);
      const keyed = await evaluate(cdp, MEASURE);
      // The next panel document restores it.
      await reload();
      const reopened = await evaluate(cdp, MEASURE);
      // Side by side the width preference is untouched; stacked again, the share returns.
      await resize(1069, 543);
      const wide = await evaluate(cdp, MEASURE);
      await resize(554, 543);
      const narrowAgain = await evaluate(cdp, MEASURE);
      // A stored share the panel cannot fit still leaves the details their 160 px.
      await evaluate(cdp, `localStorage.setItem(${JSON.stringify(KEY)}, '95')`);
      await reload();
      const tooTall = await evaluate(cdp, MEASURE);
      // Anything unreadable falls back to the default.
      await evaluate(cdp, `localStorage.setItem(${JSON.stringify(KEY)}, 'tall')`);
      await reload();
      const unreadable = await evaluate(cdp, MEASURE);

      expect(first).toMatchObject({ stored: null, storedWidth: null });
      expect(Math.abs(first.share - 45)).toBeLessThanOrEqual(1);
      expect(Math.abs(first.ariaValueNow - 45)).toBeLessThanOrEqual(1);
      expect(keyed.list).toBe(first.list + 30);
      expect(keyed.stored).toBe(String(keyed.ariaValueNow));
      expect(keyed.storedWidth).toBe(null);
      expect(Math.abs(reopened.share - keyed.ariaValueNow)).toBeLessThanOrEqual(1);
      expect(Math.abs(reopened.list - keyed.list)).toBeLessThanOrEqual(2);
      expect(wide).toMatchObject({ stored: keyed.stored, storedWidth: null });
      expect(Math.abs(narrowAgain.list - keyed.list)).toBeLessThanOrEqual(2);
      expect(tooTall.details).toBeGreaterThanOrEqual(160);
      expect(tooTall.list).toBeGreaterThanOrEqual(120);
      expect(Math.abs(unreadable.share - 45)).toBeLessThanOrEqual(1);
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'a narrow panel wraps the toolbar only when it is tall enough to keep the stacked panes in view',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      width: 554,
      height: 450,
      initScript: LIVE_CAPTURE_INIT_SCRIPT + "localStorage.setItem('networkPlus.lang', 'en');",
    });
    const { cdp } = page;
    const MEASURE = `(() => {
      const toolbar = document.querySelector('.topbar');
      const tops = Array.from(toolbar.querySelectorAll('button'))
        .filter((button) => button.getClientRects().length)
        .map((button) => button.getBoundingClientRect().top)
        .sort((a, b) => a - b);
      return {
        toolbarOverflow: toolbar.scrollWidth - toolbar.clientWidth,
        actionRows: tops.filter((top, index) => index === 0 || top - tops[index - 1] > 12).length,
        documentOverflowY: document.documentElement.scrollHeight - document.documentElement.clientHeight,
        detailsBottom: Math.round(document.getElementById('details').getBoundingClientRect().bottom),
        statusTop: Math.round(document.querySelector('.statusbar').getBoundingClientRect().top),
      };
    })()`;
    try {
      await waitForLiveNetworkListener(cdp);
      await evaluate(cdp, `(async () => {
        ${WAIT_FOR_IN_PAGE}
        for (let id = 1; id <= 30; id += 1) {
          window.__networkPlusLiveListener({
            startedDateTime: new Date(1704067200000 + id * 1000).toISOString(),
            time: 12,
            request: { method: 'GET', url: 'https://example.test/toolbar/' + id, headers: [] },
            response: { status: 200, statusText: 'OK', headers: [], bodySize: 2, content: { size: 2, mimeType: 'text/plain' } },
            timings: { wait: 12 },
            getContent(callback) { callback('ok', ''); },
          });
        }
        if (!(await waitFor(() => document.querySelectorAll('#tbody tr[data-row-id]').length === 30, 5000))) {
          throw new Error('rows did not arrive');
        }
        document.querySelector('#tbody tr[data-row-id="3"]').click();
      })()`, true);
      await settleLayout(cdp);
      // From 510px wide the toolbar wraps from 540px tall (two rows), narrower
      // from 610px (up to four rows). A shorter panel keeps one row that
      // scrolls sideways: more rows would squeeze the stacked list and details
      // below their minimum heights and push the details under the status bar.
      // 554x543 is DevTools docked on the right of a maximized 1069x657 window;
      // at 510px the analysis bar below the toolbar wraps too.
      const cases = [
        { width: 554, height: 450, rows: 1 },
        { width: 554, height: 539, rows: 1 },
        { width: 554, height: 543, rows: 2 },
        { width: 510, height: 540, rows: 2 },
        { width: 375, height: 609, rows: 1 },
        { width: 375, height: 610, rows: 3 },
      ];
      const measured = [];
      for (const { width, height, rows } of cases) {
        await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        await settleLayout(cdp);
        measured.push({ width, height, rows, ...(await evaluate(cdp, MEASURE)) });
      }

      // Compared all at once, so a failure shows every size. Only a wrapped
      // toolbar is this layout's own: with one row the panel is the parent's,
      // whose stacked details already sit at their minimum height at 450px
      // and end a pixel under the status bar with the CI runner's fonts.
      const summarize = (result) => ({
        width: result.width,
        height: result.height,
        actionRows: result.actionRows,
        documentOverflowY: result.documentOverflowY,
        toolbarScrolls: result.toolbarOverflow > 0,
        ...(result.actionRows > 1 ? { detailsAboveStatus: result.detailsBottom <= result.statusTop } : {}),
      });
      expect(measured.map(summarize)).toEqual(cases.map(({ width, height, rows }) => ({
        width,
        height,
        actionRows: rows,
        documentOverflowY: 0,
        toolbarScrolls: rows === 1,
        ...(rows > 1 ? { detailsAboveStatus: true } : {}),
      })));
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'a short panel compacts itself and Settings fixes Standard or Compact whatever the height',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      height: 272,
      // The stub keeps what the panel saves, so the change listener can be
      // read back; loads still fall back to localStorage.
      initScript: LIVE_CAPTURE_INIT_SCRIPT + "localStorage.setItem('networkPlus.lang', 'en');" +
        'globalThis.__savedPrefs = []; chrome.storage.local.set = (value, callback) => {' +
        ' globalThis.__savedPrefs.push(value); if (callback) callback(); };',
    });
    const { cdp } = page;
    const resize = async (height) => {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height, deviceScaleFactor: 1, mobile: false });
      await settleLayout(cdp);
    };
    const MEASURE = `(() => {
      const height = (element) => Math.round(element.getBoundingClientRect().height * 10) / 10;
      const wrap = document.getElementById('tableWrap').getBoundingClientRect();
      const header = document.querySelector('.title-row th');
      const rows = Array.from(document.querySelectorAll('#tbody tr[data-row-id]'));
      const top = wrap.top + header.getBoundingClientRect().height;
      const targets = Array.from(document.querySelectorAll('.topbar button, .analysis-bar button, .statusbar button'))
        .filter((button) => button.getClientRects().length > 0)
        .map((button) => [button.id || button.dataset.statusFacet || button.className, height(button)]);
      return {
        density: document.documentElement.getAttribute('data-density'),
        select: document.getElementById('densitySelect').value,
        status: document.getElementById('statusText').textContent,
        topbar: height(document.querySelector('.topbar')),
        analysis: height(document.getElementById('analysisBar')),
        statusbar: height(document.querySelector('.statusbar')),
        header: height(header),
        row: height(rows[0]),
        rowHeights: Array.from(new Set(rows.map(height))),
        visibleRows: rows.filter((row) => {
          const box = row.getBoundingClientRect();
          return box.top >= top - 0.5 && box.bottom <= wrap.bottom + 0.5;
        }).length,
        smallTargets: targets.filter(([, value]) => value < 24),
        targetCount: targets.length,
      };
    })()`;
    const choose = async (value) => {
      await evaluate(cdp, `(() => {
        const select = document.getElementById('densitySelect');
        select.value = ${JSON.stringify(value)};
        select.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await settleLayout(cdp);
    };
    try {
      await waitForLiveNetworkListener(cdp);
      await evaluate(cdp, `(async () => {${WAIT_FOR_IN_PAGE}
        for (let index = 0; index < 20; index += 1) {
          window.__networkPlusLiveListener({
            startedDateTime: new Date().toISOString(), time: 1,
            request: { method: index % 2 ? 'POST' : 'GET', url: 'https://example.test/r' + index, headers: [] },
            response: { status: index === 3 ? 500 : 200, statusText: 'OK', headers: [], bodySize: 25, content: { size: 15, mimeType: 'application/json' } },
            timings: {},
            getContent: (callback) => callback('{}', ''),
          });
        }
        await waitFor(() => document.querySelectorAll('#tbody tr[data-row-id]').length === 20, 3000);
      })()`, true);
      await settleLayout(cdp);

      // Auto, the default, compacts a panel 272px tall.
      const shortAuto = await evaluate(cdp, MEASURE);
      await resize(800);
      const tallAuto = await evaluate(cdp, MEASURE);
      expect(shortAuto).toMatchObject({ density: 'compact', select: 'auto', smallTargets: [] });
      expect(tallAuto).toMatchObject({ density: null, select: 'auto', smallTargets: [] });
      expect(shortAuto.targetCount).toBe(tallAuto.targetCount);
      // Every bar and the rows get shorter, all rows alike, and more of them fit.
      for (const part of ['topbar', 'analysis', 'statusbar', 'header', 'row']) {
        expect([part, shortAuto[part] < tallAuto[part]]).toEqual([part, true]);
      }
      expect(shortAuto.rowHeights).toEqual([shortAuto.row]);
      expect(shortAuto.row).toBeLessThanOrEqual(22);
      expect(shortAuto.analysis).toBeGreaterThanOrEqual(24);
      await resize(272);

      // A fixed choice holds whatever the height; Auto follows it again.
      await choose('standard');
      const shortStandard = await evaluate(cdp, MEASURE);
      await resize(800);
      await choose('compact');
      const tallCompact = await evaluate(cdp, MEASURE);
      await resize(272);
      const shortCompact = await evaluate(cdp, MEASURE);
      await choose('auto');
      await resize(800);
      const tallAgain = await evaluate(cdp, MEASURE);
      expect(shortStandard).toMatchObject({ density: null, select: 'standard', status: 'Density set to Standard.' });
      expect(shortStandard.row).toBe(tallAuto.row);
      // At the same 272px, Standard fits fewer rows than Auto's compact layout.
      expect(shortStandard.visibleRows).toBeLessThan(shortAuto.visibleRows);
      expect(tallCompact).toMatchObject({ density: 'compact', select: 'compact', status: 'Density set to Compact.', smallTargets: [] });
      expect(tallCompact.row).toBe(shortAuto.row);
      expect(shortCompact).toMatchObject({ density: 'compact', select: 'compact' });
      expect(tallAgain).toMatchObject({ density: null, select: 'auto', status: 'Density set to Auto.' });
      expect(await evaluate(cdp, 'globalThis.__savedPrefs')).toEqual([
        { 'networkPlus.density': 'standard' },
        { 'networkPlus.density': 'compact' },
        { 'networkPlus.density': 'auto' },
      ]);

      // A stored choice applies on load, without an announcement.
      await evaluate(cdp, "localStorage.setItem('networkPlus.density', 'compact'); true");
      await page.navigate();
      await waitForLiveNetworkListener(cdp);
      await settleLayout(cdp);
      const reloaded = await evaluate(cdp, `({
        density: document.documentElement.getAttribute('data-density'),
        select: document.getElementById('densitySelect').value,
        status: document.getElementById('statusText').textContent,
      })`);
      expect(reloaded).toMatchObject({ density: 'compact', select: 'compact' });
      expect(reloaded.status).not.toContain('Density');
      // In Japanese the setting, its choices and its help read in Japanese.
      const japanese = await evaluate(cdp, `(async () => {${WAIT_FOR_IN_PAGE}
        const language = document.getElementById('langSelect');
        language.value = 'ja';
        language.dispatchEvent(new Event('change', { bubbles: true }));
        await waitFor(() => document.documentElement.lang === 'ja', 3000);
        const select = document.getElementById('densitySelect');
        select.value = 'standard';
        select.dispatchEvent(new Event('change', { bubbles: true }));
        return {
          heading: document.getElementById('densitySectionTitle').textContent,
          options: Array.from(select.options).map((option) => option.textContent),
          help: document.getElementById('densityHelp').textContent,
          status: document.getElementById('statusText').textContent,
        };
      })()`, true);
      expect(japanese).toMatchObject({
        heading: '📏 表示密度',
        options: ['自動', '標準', 'コンパクト'],
        status: '表示密度を「標準」に設定しました。',
      });
      expect(japanese.help).toContain('360px');
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'Pause or Clear before the first sample answers keeps earlier requests out',
  async () => {
    const outcomes = {};
    for (const action of ['pauseBtn', 'clearBtn']) {
      const page = await launchPanelPage({
        executable: browserExecutable,
        initScript: LIVE_CAPTURE_INIT_SCRIPT + `
          window.__harEntries = ['/', '/app.js'].map((path, index) => ({
            startedDateTime: new Date(Date.now() - 5000 + index * 100).toISOString(), time: 40,
            request: { method: 'GET', url: 'https://example.test' + path, headers: [] },
            response: { status: 200, headers: [], content: { size: 2, mimeType: 'text/plain' } },
            timings: {},
          }));
          // Hold every answer until the test releases it.
          window.__harCallbacks = [];
          chrome.devtools.network.getHAR = (callback) => { window.__harCallbacks.push(callback); };
          window.__releaseHar = () => {
            const callbacks = window.__harCallbacks.splice(0);
            for (const callback of callbacks) callback({ entries: window.__harEntries });
            return callbacks.length;
          };
        `,
      });
      try {
        outcomes[action] = await evaluate(page.cdp, `(async () => {${WAIT_FOR_IN_PAGE}
          const rows = () => document.querySelectorAll('#tbody tr[data-row-id]').length;
          await waitFor(() => window.__harCallbacks.length === 1, 3000);
          document.getElementById(${JSON.stringify(action)}).click();
          const released = window.__releaseHar();
          await new Promise((resolve) => setTimeout(resolve, 100));
          const afterFirst = rows();
          if (${JSON.stringify(action)} === 'pauseBtn') document.getElementById('pauseBtn').click();
          await waitFor(() => window.__harCallbacks.length > 0, 3000);
          const later = window.__releaseHar();
          await new Promise((resolve) => setTimeout(resolve, 100));
          return { released, afterFirst, later, afterLater: rows() };
        })()`, true);
      } finally {
        await page.close();
      }
    }
    expect(outcomes).toEqual({
      pauseBtn: { released: 1, afterFirst: 0, later: 1, afterLater: 0 },
      clearBtn: { released: 1, afterFirst: 0, later: 1, afterLater: 0 },
    });
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'responses DevTools has not finished show as receiving rows and finish in place',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      initScript: LIVE_CAPTURE_INIT_SCRIPT + `
        window.__harEntries = [];
        window.__harPolls = 0;
        chrome.devtools.network.getHAR = (callback) => {
          window.__harPolls += 1;
          setTimeout(() => callback({ entries: window.__harEntries }), 0);
        };
      `,
    });
    try {
      const result = await evaluate(page.cdp, `(async () => {${WAIT_FOR_IN_PAGE}
        const now = Date.now();
        const entry = (offset, url, status, time, extra = {}) => ({
          startedDateTime: new Date(now + offset).toISOString(), time,
          request: { method: 'GET', url, headers: [] },
          response: { status, statusText: status ? 'OK' : '', headers: [], content: { size: status ? 10 : 0, mimeType: 'text/plain' } },
          timings: {}, ...extra,
        });
        const rows = () => Array.from(document.querySelectorAll('#tbody tr[data-row-id]'));
        const cell = (row, id) => row.querySelector('[data-col-id="' + id + '"]');
        const view = () => rows().map((row) => [cell(row, 'path').title, cell(row, 'status').textContent, row.dataset.rowId]);
        const poll = async (count = 1) => {
          const target = window.__harPolls + count;
          await waitFor(() => window.__harPolls >= target, 4000);
          await new Promise((resolve) => setTimeout(resolve, 50));
        };
        const slow = entry(10, 'https://example.test/slow', 0, 0);
        window.__harEntries = [slow];
        await waitFor(() => view().length === 1, 4000);
        const waiting = view();
        const unread = entry(20, 'https://example.test/unread', 200, 1);
        const stream = entry(30, 'https://example.test/events', 200, 5,
          { response: { status: 200, headers: [], content: { size: 0, mimeType: 'text/event-stream' } } });
        const socket = entry(40, 'wss://example.test/socket', 101, 5);
        window.__harEntries = [{ ...slow, time: 300, response: { ...unread.response } }, unread, stream, socket];
        await waitFor(() => view().length === 2 && view()[0][1] === '200', 4000);
        await poll(2);
        const receiving = view();
        const slowRow = rows()[0];
        const title = cell(slowRow, 'status').title;
        const keep = rows()[1];
        window.__harEntries = [{ ...slow, time: 900, response: { ...unread.response } }, unread, stream, socket];
        // The Duration cell names the state; the time so far is its tooltip.
        await waitFor(() => cell(rows()[0], 'duration').title === 'Still receiving: 900 ms so far.', 4000);
        const receivingDuration = [cell(rows()[0], 'duration').textContent, cell(rows()[0], 'duration').title];
        const unrelatedKept = rows()[1] === keep;
        rows()[0].click();
        await waitFor(() => document.querySelector('.details-summary-status'), 4000);
        const summary = document.querySelector('.details-summary-status').textContent;
        const finished = { ...slow, time: 1200, response: { status: 200, statusText: 'OK', headers: [], content: { size: 12, mimeType: 'text/plain', text: 'done' } } };
        window.__harEntries = [finished, unread, stream, socket];
        window.__networkPlusLiveListener(finished);
        await waitFor(() => cell(rows()[0], 'duration').textContent === '1.20 s' || cell(rows()[0], 'duration').textContent === '1.2 s', 4000);
        await poll(2);
        return {
          waiting, receiving, title, receivingDuration, unrelatedKept, summary,
          done: view(), doneTitle: cell(rows()[0], 'status').title,
          doneDurationTitle: cell(rows()[0], 'duration').title,
        };
      })()`, true);
      expect(result.waiting).toEqual([['/slow', 'Pending', '1']]);
      expect(result.receiving).toEqual([['/slow', '200', '1'], ['/unread', '200', '2']]);
      expect(result.title).toContain('DevTools never finishes a response whose body the page does not read');
      expect(result.receivingDuration).toEqual(['receiving', 'Still receiving: 900 ms so far.']);
      expect(result.unrelatedKept).toBe(true);
      expect(result.summary).toBe('200 · receiving');
      expect(result.done).toEqual([['/slow', '200', '1'], ['/unread', '200', '2']]);
      expect(result.doneTitle).not.toContain('still arriving');
      expect(result.doneDurationTitle).not.toContain('Still receiving');
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'a receiving row is marked in the Status and Duration columns and the search note tells it from a pending one',
  async () => {
    // Wide enough that the search's Match column does not push Duration out.
    const page = await launchPanelPage({
      executable: browserExecutable,
      width: 1800,
      initScript: LIVE_CAPTURE_INIT_SCRIPT + `
        localStorage.setItem('networkPlus.lang', 'en');
        window.__harEntries = [];
        chrome.devtools.network.getHAR = (callback) => {
          setTimeout(() => callback({ entries: window.__harEntries }), 0);
        };
      `,
    });
    try {
      const result = await evaluate(page.cdp, `(async () => {${WAIT_FOR_IN_PAGE}
        const now = Date.now();
        const entry = (offset, path, status, time) => ({
          startedDateTime: new Date(now + offset).toISOString(), time,
          request: { method: 'GET', url: 'https://example.test' + path, headers: [] },
          response: { status, statusText: status ? 'OK' : '', headers: [], content: { size: status ? 10 : 0, mimeType: 'text/plain' } },
          timings: {},
        });
        const rows = () => Array.from(document.querySelectorAll('#tbody tr[data-row-id]'));
        const find = (path) => rows().find((row) => row.querySelector('[data-col-id="path"]').title === path);
        const duration = (path) => {
          const cell = find(path).querySelector('[data-col-id="duration"]');
          return [cell.textContent, cell.title];
        };
        // The dot after the status code, which stays when a narrow grid
        // hides the Duration column.
        const dot = (path) => {
          const cell = find(path).querySelector('[data-col-id="status"]');
          const after = getComputedStyle(cell, '::after');
          return { code: cell.textContent, receiving: cell.classList.contains('status-receiving'), dot: after.display + ' ' + after.width };
        };
        const notice = document.querySelector('#searchPanelNotice');
        const lang = document.getElementById('langSelect');
        const setLanguage = async (value) => {
          lang.value = value;
          lang.dispatchEvent(new Event('change', { bubbles: true }));
          await waitFor(() => document.documentElement.lang === value, 3000);
        };
        // One request without a response yet, and one whose response has
        // its status but is still arriving.
        window.__harEntries = [entry(10, '/waiting', 0, 0), entry(20, '/download', 200, 40)];
        await waitFor(() => find('/download')?.querySelector('[data-col-id="status"]').textContent === '200' && !!find('/waiting'), 4000);
        const receiving = duration('/download');
        const receivingDot = { download: dot('/download'), waiting: dot('/waiting') };
        await setLanguage('ja');
        const japaneseDuration = duration('/download')[0];
        await setLanguage('en');
        const searchToggle = document.querySelector('#searchToggleBtn');
        searchToggle.click();
        const input = document.querySelector('.search-keyword-input');
        input.value = 'receiving note marker';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await waitFor(() => notice.textContent.includes('not searched'), 5000);
        const english = notice.textContent;
        await setLanguage('ja');
        await waitFor(() => notice.textContent.startsWith('本文未検索'), 2000);
        const japanese = { note: notice.textContent, duration: japaneseDuration };
        await setLanguage('en');
        searchToggle.click();
        // The finished request shows its final duration.
        window.__networkPlusLiveListener(entry(20, '/download', 200, 120));
        await waitFor(() => find('/download')?.querySelector('[data-col-id="duration"]')?.textContent === '120 ms', 4000);
        return { receiving, receivingDot, english, japanese, finished: duration('/download'), finishedDot: dot('/download') };
      })()`, true);
      expect(result.receiving).toEqual(['receiving', 'Still receiving: 40 ms so far.']);
      expect(result.receivingDot.download).toEqual({ code: '200', receiving: true, dot: 'inline-block 6px' });
      expect(result.receivingDot.waiting.receiving).toBe(false);
      expect(result.english).toBe('2 bodies not searched · 1 response pending · 1 response still arriving');
      expect(result.japanese).toEqual({ note: '本文未検索 2 件 · 1 件はレスポンス待ち · 1 件は受信中', duration: '受信中' });
      expect(result.finished[0]).toBe('120 ms');
      expect(result.finished[1]).not.toContain('Still receiving');
      expect(result.finishedDot).toEqual({ code: '200', receiving: false, dot: 'inline auto' });
      // Forced colors would paint the dot's background as Canvas; it stays CanvasText.
      await page.cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'active' }] });
      const forced = await evaluate(page.cdp, `(() => {
        const cell = document.querySelector('#tbody tr[data-row-id] [data-col-id="status"]');
        cell.classList.add('status-receiving');
        const color = (value) => {
          const probe = document.createElement('span');
          probe.style.color = value;
          document.body.appendChild(probe);
          const computed = getComputedStyle(probe).color;
          probe.remove();
          return computed;
        };
        return { forced: matchMedia('(forced-colors: active)').matches, dot: getComputedStyle(cell, '::after').backgroundColor,
          canvasText: color('CanvasText'), canvas: color('Canvas') };
      })()`);
      expect(forced.forced).toBe(true);
      expect(forced.dot).toBe(forced.canvasText);
      expect(forced.dot).not.toBe(forced.canvas);
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'a receiving row whose status changes in place is repainted for an active search',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      initScript: LIVE_CAPTURE_INIT_SCRIPT + `
        window.__harEntries = [];
        chrome.devtools.network.getHAR = (callback) => {
          setTimeout(() => callback({ entries: window.__harEntries }), 0);
        };
      `,
    });
    try {
      const result = await evaluate(page.cdp, `(async () => {${WAIT_FOR_IN_PAGE}
        const now = Date.now();
        const receiving = (status, time) => ({
          startedDateTime: new Date(now + 10).toISOString(), time,
          request: { method: 'GET', url: 'https://example.test/download', headers: [] },
          response: { status, statusText: 'OK', headers: [], content: { size: 10, mimeType: 'text/plain' } },
          timings: {},
        });
        const rows = () => Array.from(document.querySelectorAll('#tbody tr[data-row-id]'));
        const row = () => rows()[0];
        const read = () => ({
          status: row()?.querySelector('[data-col-id="status"]').textContent,
          matched: !!row()?.classList.contains('search-match-row'),
          searchCount: document.querySelector('#searchCount').textContent,
          keywordCount: document.querySelector('.search-kw-count').textContent,
        });
        window.__harEntries = [receiving(200, 100)];
        await waitFor(() => row()?.querySelector('[data-col-id="status"]').textContent === '200', 4000);
        document.querySelector('#searchToggleBtn').click();
        const input = document.querySelector('.search-keyword-input');
        input.value = '206';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 600));
        const before = read();
        // DevTools now reports a partial response for the same request, still receiving.
        window.__harEntries = [receiving(206, 400)];
        await waitFor(() => read().status === '206' && read().matched, 4000);
        return { before, after: read() };
      })()`, true);
      expect(result.before).toEqual({ status: '200', matched: false, searchCount: 'No matches', keywordCount: '0' });
      expect(result.after).toEqual({ status: '206', matched: true, searchCount: '1 match', keywordCount: '0/1' });
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'receiving rows never duplicate reported requests and respect Pause, Clear and navigation',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      initScript: LIVE_CAPTURE_INIT_SCRIPT + `
        localStorage.setItem('networkPlus.retention.v1', '{"requestLimit":100,"unlimited":false}');
        window.__harEntries = [];
        window.__harPolls = 0;
        chrome.devtools.network.getHAR = (callback) => {
          window.__harPolls += 1;
          setTimeout(() => callback({ entries: window.__harEntries }), 0);
        };
        chrome.devtools.network.onNavigated = { addListener(listener) { window.__navigated = listener; } };
        window.__base = Date.now();
        window.__entry = (offset, url, status = 200) => ({
          startedDateTime: new Date(window.__base + offset).toISOString(), time: 3,
          request: { method: 'GET', url, headers: [] },
          response: { status, statusText: 'OK', headers: [], content: { size: 2, mimeType: 'text/plain' } },
          timings: {},
        });
      `,
    });
    const helpers = `${WAIT_FOR_IN_PAGE}
      const rows = () => Array.from(document.querySelectorAll('#tbody tr[data-row-id]'));
      const paths = () => rows().map((row) => row.querySelector('[data-col-id="path"]').title);
      const poll = async (count = 2) => {
        const target = window.__harPolls + count;
        await waitFor(() => window.__harPolls >= target, 6000);
        await new Promise((resolve) => setTimeout(resolve, 50));
      };`;
    try {
      // More finished requests than finishedKeys keeps, and more than
      // retention keeps; none may come back as a receiving row.
      const reported = await evaluate(page.cdp, `(async () => {${helpers}
        await poll(1);
        const requests = Array.from({ length: 4200 }, (_, index) => window.__entry(index, 'https://example.test/r/' + index));
        for (const request of requests) window.__networkPlusLiveListener(request);
        window.__harEntries = requests.slice();
        await waitFor(() => paths().includes('/r/4199'), 8000);
        await poll();
        return { count: rows().length, first: paths()[0], last: paths().at(-1) };
      })()`, true);
      const recording = await evaluate(page.cdp, `(async () => {${helpers}
        document.getElementById('pauseBtn').click();
        window.__harEntries.push(window.__entry(5000, 'https://example.test/during-pause'));
        await new Promise((resolve) => setTimeout(resolve, 300));
        document.getElementById('pauseBtn').click();
        await poll();
        const afterResume = paths().includes('/during-pause');
        window.__harEntries.push({ ...window.__entry(0, 'https://example.test/before-clear'),
          startedDateTime: new Date(Date.now() - 1000).toISOString() });
        document.getElementById('clearBtn').click();
        await poll();
        const afterClear = paths();
        const live = { ...window.__entry(0, 'https://example.test/live'), startedDateTime: new Date(Date.now() + 5).toISOString() };
        window.__harEntries.push(live);
        await waitFor(() => paths().includes('/live'), 4000);
        window.__navigated('https://example.test/next');
        await poll();
        const afterNavigation = rows().map((row) => [row.querySelector('[data-col-id="path"]').title, row.querySelector('[data-col-id="status"]').textContent]);
        window.__networkPlusLiveListener({ ...live, time: 50 });
        await new Promise((resolve) => setTimeout(resolve, 200));
        return { afterResume, afterClear, afterNavigation, finalRows: rows().length };
      })()`, true);
      expect(reported).toEqual({ count: 100, first: '/r/4100', last: '/r/4199' });
      expect(recording).toEqual({ afterResume: false, afterClear: [], afterNavigation: [['/live', '200']], finalRows: 1 });
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'receiving rows survive Clear and Undo, settle when DevTools drops them, and skip ambiguous keys',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      initScript: LIVE_CAPTURE_INIT_SCRIPT + `
        window.__harEntries = [];
        window.__harPolls = 0;
        chrome.devtools.network.getHAR = (callback) => {
          window.__harPolls += 1;
          setTimeout(() => callback({ entries: window.__harEntries }), 0);
        };
        window.__entry = (path, time, startedDateTime) => ({
          startedDateTime, time,
          request: { method: 'GET', url: 'https://example.test' + path, headers: [] },
          response: { status: 200, statusText: 'OK', headers: [], content: { size: 2, mimeType: 'text/plain' } },
          timings: {},
        });
      `,
    });
    const helpers = `${WAIT_FOR_IN_PAGE}
      const rows = () => Array.from(document.querySelectorAll('#tbody tr[data-row-id]'));
      const find = (path) => rows().filter((row) => row.querySelector('[data-col-id="path"]').title === path);
      const state = (path) => find(path).map((row) => {
        const cell = (id) => row.querySelector('[data-col-id="' + id + '"]');
        // A receiving row's Duration cell reads "receiving"; the time so far
        // is in its tooltip.
        const receivingTime = /^Still receiving: (.+) so far\\.$/.exec(cell('duration').title);
        const duration = receivingTime ? cell('duration').textContent + ' ' + receivingTime[1] : cell('duration').textContent;
        return [row.dataset.rowId, cell('status').textContent, cell('status').title.includes('still arriving'), duration];
      });
      const poll = async (count = 2) => {
        const target = window.__harPolls + count;
        await waitFor(() => window.__harPolls >= target, 6000);
        await new Promise((resolve) => setTimeout(resolve, 50));
      };`;
    try {
      const undo = await evaluate(page.cdp, `(async () => {${helpers}
        await poll(1);
        const started = new Date(Date.now() + 5).toISOString();
        const held = (time) => window.__entry('/held', time, started);
        window.__harEntries = [held(10)];
        await waitFor(() => find('/held').length === 1, 4000);
        const before = state('/held');
        document.getElementById('clearBtn').click();
        window.__harEntries = [held(40)];
        await poll();
        const whileCleared = state('/held');
        document.getElementById('undoClearBtn').click();
        await poll(1);
        const restored = state('/held');
        window.__networkPlusLiveListener(held(70));
        await waitFor(() => state('/held').length === 1 && !state('/held')[0][2], 4000);
        await poll(1);
        return { before, whileCleared, restored, finished: state('/held') };
      })()`, true);
      const dropped = await evaluate(page.cdp, `(async () => {${helpers}
        const started = new Date(Date.now() + 5).toISOString();
        const entry = window.__entry('/dropped', 20, started);
        window.__harEntries = [entry];
        await waitFor(() => find('/dropped').length === 1, 4000);
        const before = state('/dropped');
        // DevTools' own Clear drops the entry from the HAR.
        window.__harEntries = [];
        await waitFor(() => state('/dropped').length === 1 && !state('/dropped')[0][2], 4000);
        const settled = state('/dropped');
        find('/dropped')[0].click();
        document.getElementById('res-tab-body').click();
        await waitFor(() => document.getElementById('res-body').textContent.includes('DevTools never finished this response'), 4000);
        window.__networkPlusLiveListener({ ...entry, time: 60 });
        await waitFor(() => state('/dropped')[0][3] === '60 ms', 4000);
        await poll();
        return { before, settled, finished: state('/dropped') };
      })()`, true);
      const ambiguous = await evaluate(page.cdp, `(async () => {${helpers}
        const started = new Date(Date.now() + 5).toISOString();
        window.__harEntries = [window.__entry('/twin', 5, started), window.__entry('/twin', 6, started)];
        await poll();
        const both = find('/twin').length;
        window.__harEntries = [window.__entry('/twin', 7, started)];
        await poll();
        return { both, survivor: find('/twin').length };
      })()`, true);
      const settled = await evaluate(page.cdp, `(async () => {${helpers}
        // An error response that is still arriving is colored by its code.
        const errorStarted = new Date(Date.now() + 5).toISOString();
        window.__harEntries = [{ ...window.__entry('/error', 4, errorStarted),
          response: { status: 503, statusText: 'Service Unavailable', headers: [], content: { size: 2, mimeType: 'text/plain' } } }];
        await waitFor(() => find('/error').length === 1, 4000);
        const errorClass = find('/error')[0].className;
        // A second entry with the same key settles the row, and neither
        // finished event is attached to it.
        const started = new Date(Date.now() + 5).toISOString();
        window.__harEntries = [window.__entry('/solo', 8, started)];
        await waitFor(() => find('/solo').length === 1, 4000);
        window.__harEntries = [window.__entry('/solo', 8, started), window.__entry('/solo', 9, started)];
        await waitFor(() => state('/solo').length === 1 && !state('/solo')[0][2], 4000);
        window.__networkPlusLiveListener(window.__entry('/solo', 99, started));
        await poll(1);
        return { errorClass, solo: state('/solo').map((row) => row.slice(1)) };
      })()`, true);
      expect(undo.before).toEqual([['1', '200', true, 'receiving 10 ms']]);
      expect(undo.whileCleared).toEqual([]);
      expect(undo.restored).toEqual([['1', '200', true, 'receiving 40 ms']]);
      expect(undo.finished).toEqual([['1', '200', false, '70 ms']]);
      expect(dropped.before).toEqual([['2', '200', true, 'receiving 20 ms']]);
      expect(dropped.settled).toEqual([['2', '200', false, '20 ms']]);
      expect(dropped.finished).toEqual([['2', '200', false, '60 ms']]);
      expect(ambiguous).toEqual({ both: 0, survivor: 0 });
      expect(settled.errorClass).toContain('status-5xx');
      expect(settled.errorClass).not.toContain('status-pending');
      expect(settled.solo).toEqual([['200', false, '8 ms']]);
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'the stored language applies quietly on load and a change in Settings is announced',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      initScript: LIVE_CAPTURE_INIT_SCRIPT + `
        // chrome.storage answers after init, as it does in DevTools.
        chrome.storage.local.get = (_keys, callback) => {
          setTimeout(() => callback({ 'networkPlus.lang': 'ja' }), 0);
        };
      `,
    });
    try {
      const result = await evaluate(page.cdp, `(async () => {${WAIT_FOR_IN_PAGE}
        await waitFor(() => document.documentElement.lang === 'ja', 3000);
        await new Promise((resolve) => setTimeout(resolve, 100));
        const onLoad = document.querySelector('#statusText').textContent;
        const select = document.getElementById('langSelect');
        select.value = 'en';
        select.dispatchEvent(new Event('change', { bubbles: true }));
        await waitFor(() => document.documentElement.lang === 'en', 3000);
        return { onLoad, onChange: document.querySelector('#statusText').textContent };
      })()`, true);
      expect(result.onLoad).not.toContain('言語を');
      expect(result.onChange).toBe('Language set to en.');
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'the stored theme applies quietly on load and a change in Settings is announced',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      initScript: LIVE_CAPTURE_INIT_SCRIPT + `
        // chrome.storage answers after init, as it does in DevTools.
        chrome.storage.local.get = (_keys, callback) => {
          setTimeout(() => callback({ 'networkPlus.theme': 'dark', 'networkPlus.lang': 'en' }), 0);
        };
        // Record every status line written from the start, so a later
        // message cannot hide a theme announcement made on load.
        globalThis.__statusWrites = [];
        const textContent = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent');
        Object.defineProperty(Node.prototype, 'textContent', {
          ...textContent,
          set(value) {
            if (this.id === 'statusText') globalThis.__statusWrites.push(String(value));
            textContent.set.call(this, value);
          },
        });
      `,
    });
    try {
      const result = await evaluate(page.cdp, `(async () => {${WAIT_FOR_IN_PAGE}
        await waitFor(() => document.documentElement.getAttribute('data-theme') === 'dark', 3000);
        await new Promise((resolve) => setTimeout(resolve, 100));
        const onLoad = {
          status: document.querySelector('#statusText').textContent,
          writes: globalThis.__statusWrites.filter((text) => text.includes('Theme')),
          select: document.getElementById('themeSelect').value,
        };
        const select = document.getElementById('themeSelect');
        select.value = 'light';
        select.dispatchEvent(new Event('change', { bubbles: true }));
        await waitFor(() => document.documentElement.getAttribute('data-theme') === 'light', 3000);
        return { onLoad, onChange: document.querySelector('#statusText').textContent };
      })()`, true);
      expect(result.onLoad.select).toBe('dark');
      expect(result.onLoad.status).not.toContain('Theme set to');
      expect(result.onLoad.writes).toEqual([]);
      expect(result.onChange).toBe('Theme set to light.');
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'the details header names the request in parts and the summary strip survives tab changes',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      width: 1280,
      height: 800,
      initScript: CLIPBOARD_CAPTURE_INIT_SCRIPT,
    });
    const { cdp } = page;
    try {
      await waitForSampleCaptureAction(cdp);
      expect(await activateSampleCapture(cdp)).toBeGreaterThan(1);
      await settleLayout(cdp);

      // Nothing the sample selects should leave the strip hidden: the first
      // selected row is the 200, so the strip already shows.
      await evaluate(
        cdp,
        `(() => {
          const row = Array.from(document.querySelectorAll('#tbody tr[data-row-id]')).find((tr) =>
            tr.textContent.includes('503'),
          );
          if (!row) throw new Error('The sample 503 row was not found.');
          row.click();
          document.querySelector('#res-tab-body').click();
        })()`,
      );
      await settleLayout(cdp);
      const failed = await evaluate(cdp, DETAILS_HEADER_MEASURE);
      expect(failed).toEqual({
        text: 'POST checkout.network-plus.test/v1/orders/preview',
        titleAttr: 'POST https://checkout.network-plus.test/v1/orders/preview',
        badge: { text: 'POST', className: 'details-title-method method-POST' },
        host: 'checkout.network-plus.test',
        path: '/v1/orders/preview',
        pathClipped: false,
        titleClipped: false,
        query: null,
        copyHidden: false,
        copyLabel: 'Copy sanitized URL',
        summaryHidden: false,
        summaryItems: [
          { text: '503 Service Unavailable', className: 'details-summary-item details-summary-status details-summary-status--5xx' },
          { text: 'application/json', className: 'details-summary-item details-summary-type' },
          { text: '78 B', className: 'details-summary-item details-summary-size' },
          { text: '2.45 s', className: 'details-summary-item details-summary-duration' },
          { text: 'HTTP/2', className: 'details-summary-item details-summary-protocol' },
          { text: 'Retry-After: 30', className: 'details-summary-item details-summary-chip' },
        ],
        summaryInsidePane: true,
        summaryOverflows: false,
        // The strip already states status, protocol, size, and duration, so
        // Response > Headers no longer repeats them above the header list —
        // and Request > Headers drops the same Protocol row, keeping Method,
        // Operation and the URL breakdown.
        responseInfoKeys: expect.not.arrayContaining(['Status', 'Protocol', 'Size', 'Duration']),
        requestInfoKeys: ['Method', 'URL'],
      });
      expect(
        await evaluate(cdp, "document.querySelector('#res-body').classList.contains('active')"),
      ).toBe(true);

      // The status badge takes its colour from the same 5xx token as the grid.
      const colours = await evaluate(
        cdp,
        `(() => ({
          strip: getComputedStyle(document.querySelector('.details-summary-status--5xx')).color,
          grid: getComputedStyle(document.querySelector('#tbody tr.status-5xx .status-cell')).color,
          indicator: (() => {
            const status = document.querySelector('.details-summary-status--5xx');
            const pseudo = getComputedStyle(status, '::before');
            return {
              content: pseudo.content,
              width: pseudo.width,
              height: pseudo.height,
              color: pseudo.backgroundColor,
            };
          })(),
          badgeBg: getComputedStyle(document.querySelector('.details-title-method')).backgroundColor,
          gridBadgeBg: getComputedStyle(document.querySelector('#tbody tr.method-POST .method-badge')).backgroundColor,
        }))()`,
      );
      expect(colours.strip).toBe(colours.grid);
      expect(colours.indicator).toEqual({
        content: '""',
        width: '5px',
        height: '5px',
        color: colours.strip,
      });
      expect(colours.badgeBg).toBe(colours.gridBadgeBg);

      const requestSwitchReset = await evaluate(
        cdp,
        `(async () => {${WAIT_FOR_IN_PAGE}
          const tab = document.querySelector('#res-tab-body');
          tab.focus();
          tab.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'f', metaKey: true, bubbles: true, cancelable: true,
          }));
          const oldPane = document.querySelector('#res-body');
          const oldInput = oldPane.querySelector('.pane-search-input');
          oldInput.value = 'error';
          oldInput.dispatchEvent(new Event('input', { bubbles: true }));
          await waitFor(() => oldPane.querySelectorAll('mark.pane-search-hit').length > 0, 400);
          Array.from(document.querySelectorAll('#tbody tr[data-row-id]')).find((tr) =>
            tr.querySelector('.status-cell').textContent.trim().startsWith('200'),
          ).click();
          await waitFor(() => document.querySelector('.details-summary-status--2xx'), 400);
          const newPane = document.querySelector('#res-body');
          return {
            hidden: newPane.querySelector('.pane-search-controls').hidden,
            query: newPane.querySelector('.pane-search-input').value,
            hits: newPane.querySelectorAll('mark.pane-search-hit').length,
          };
        })()`,
        true,
      );
      expect(requestSwitchReset).toEqual({ hidden: true, query: '', hits: 0 });
      expect(
        await evaluate(
          cdp,
          `getComputedStyle(document.querySelector('.details-summary-status--2xx'), '::before').content`,
        ),
      ).toBe('none');
      await evaluate(
        cdp,
        `Array.from(document.querySelectorAll('#tbody tr[data-row-id]')).find((tr) =>
          tr.querySelector('.status-cell').textContent.trim().startsWith('503'),
        ).click()`,
      );

      // An empty pane's tab stays clickable, so its label is interactive text.
      // The signal is the marker after the label, never a dimmed label: the
      // old opacity:.55 composited the 12px/600 text below AA on the tab bar.
      // Counted tabs take a 0; Body and Raw count nothing and take an en dash.
      const emptyTabs = (await evaluate(cdp, TAB_SIGNAL_PRESENTATION_MEASURE)).filter((tab) => tab.empty);
      expect(emptyTabs.length).toBeGreaterThan(0);
      // Not vacuous: this state really does hold a counted empty tab, so the
      // "0" branch of the rule below is exercised here. The en-dash branch
      // belongs to Body and Raw and is exercised in the tabs test above,
      // which selects a row with neither a request body nor a response one.
      expect(emptyTabs.some((tab) => COUNTED_INSPECTOR_TABS.includes(tab.tab))).toBe(true);
      for (const tab of emptyTabs) {
        const counted = COUNTED_INSPECTOR_TABS.includes(tab.tab);
        expect([tab.tab, tab.opacity]).toEqual([tab.tab, '1']);
        // Both halves of the pair are checked against the literal: the
        // attribute the panel stamps, and the marker CSS draws from it.
        expect([tab.tab, tab.counted]).toEqual([tab.tab, counted]);
        expect([tab.tab, tab.marker]).toEqual([tab.tab, counted ? '"0"' : '"\u2013"']);
        expect([tab.tab, tab.labelRatio >= 4.5, tab.markerRatio >= 4.5]).toEqual([tab.tab, true, true]);
      }

      // At the 440px pane minimum the strip wraps. The separator is drawn on
      // the item before it, so no wrapped line can open on a dangling middot.
      await evaluate(cdp, "document.querySelector('#details').style.flexBasis = '440px'");
      await settleLayout(cdp);
      const wrappedStrip = await evaluate(
        cdp,
        `(() => {
          const strip = document.querySelector('#detailsSummary');
          const items = Array.from(strip.children);
          const rows = new Map();
          for (const item of items) {
            const top = Math.round(item.getBoundingClientRect().top);
            if (!rows.has(top)) rows.set(top, []);
            rows.get(top).push(item);
          }
          return {
            rowCount: rows.size,
            overflow: strip.scrollWidth - strip.clientWidth,
            leadingSeparators: Array.from(rows.values()).map(
              (row) => getComputedStyle(row[0], '::before').content,
            ),
            trailingSeparators: items.map((item) => getComputedStyle(item, '::after').content),
            firstOfEachRow: Array.from(rows.values()).map((row) => row[0].textContent),
          };
        })()`,
      );
      // How MANY rows the six items take is a font-metric outcome — CI's
      // fallback face wraps them into three where this machine takes two — so
      // the properties are pinned instead of the count: the strip wraps rather
      // than overflowing, and the status still opens it.
      expect(wrappedStrip.rowCount).toBeGreaterThan(1);
      expect(wrappedStrip.overflow).toBeLessThanOrEqual(0);
      expect(wrappedStrip.firstOfEachRow[0]).toBe('503 Service Unavailable');
      expect(wrappedStrip.firstOfEachRow).toHaveLength(wrappedStrip.rowCount);
      // Nothing draws a leading separator any more, so no wrapped line can
      // open on a dangling middot however many lines the face produces; every
      // item but the last draws a trailing one, so it travels with the item it
      // follows.
      expect(wrappedStrip.leadingSeparators).toEqual(['""', ...new Array(wrappedStrip.rowCount - 1).fill('none')]);
      expect(wrappedStrip.trailingSeparators).toEqual(['"·"', '"·"', '"·"', '"·"', '"·"', 'none']);
      await evaluate(cdp, "document.querySelector('#details').style.flexBasis = ''");
      await settleLayout(cdp);

      // Copy URL goes through the same sanitized payload and toast as the row menu.
      const copied = await evaluate(
        cdp,
        `(async () => {${WAIT_FOR_IN_PAGE}
          const before = globalThis.__networkPlusCopied.length;
          document.querySelector('#detailsCopyUrlBtn').click();
          await waitFor(() => globalThis.__networkPlusCopied.length > before, 100);
          const toast = document.querySelector('#copyToast');
          return {
            copied: globalThis.__networkPlusCopied,
            toast: toast.textContent,
            toastShown: toast.classList.contains('show'),
          };
        })()`,
        true,
      );
      expect(copied).toEqual({
        copied: ['https://checkout.network-plus.test/v1/orders/preview'],
        toast: 'Copied sanitized URL',
        toastShown: true,
      });

      // The 304 row: a bare code plus reason, the ETag row in monospace.
      await evaluate(
        cdp,
        `(() => {
          Array.from(document.querySelectorAll('#tbody tr[data-row-id]')).find((tr) => tr.textContent.includes('304')).click();
          document.querySelector('#res-tab-headers').click();
        })()`,
      );
      await settleLayout(cdp);
      const notModified = await evaluate(cdp, DETAILS_HEADER_MEASURE);
      expect(notModified.text).toBe('GET static.network-plus.test/assets/network-plus.css');
      expect(notModified.summaryItems.map((item) => item.text)).toEqual([
        '304 Not Modified',
        'text/css',
        '0 B',
        '24 ms',
        'HTTP/2',
      ]);
      expect(notModified.responseInfoKeys).not.toContain('Status');
      expect(notModified.requestInfoKeys).toEqual(['Method', 'URL']);
      const monoRows = await evaluate(
        cdp,
        `(() => {
          const rows = Array.from(document.querySelectorAll('#res-headers .kv .key')).map((key) => ({
            key: key.textContent,
            mono: key.nextElementSibling.classList.contains('val--mono'),
            font: getComputedStyle(key.nextElementSibling).fontFamily,
            fontSize: getComputedStyle(key.nextElementSibling).fontSize,
          }));
          return rows.filter((row) => row.key === 'ETag' || row.key === 'Cache-Control');
        })()`,
      );
      expect(monoRows).toEqual([
        {
          key: 'Cache-Control',
          mono: false,
          font: expect.not.stringContaining('Cascadia Code'),
          fontSize: '13px',
        },
        {
          key: 'ETag',
          mono: true,
          font: expect.stringContaining('Cascadia Code'),
          fontSize: '12px',
        },
      ]);

      // Leaving the sample clears the pane: the plain empty-state title comes
      // back and the request identity that belongs to nothing is hidden.
      await evaluate(cdp, "document.querySelector('#sampleExitBtn').click()");
      await settleLayout(cdp);
      const closed = await evaluate(
        cdp,
        `(() => {
          const title = document.querySelector('#detailsTitle');
          return {
            text: title.textContent,
            // #detailsTitle is a flex row, so the empty state cannot be a bare
            // text node: an anonymous flex item takes no overflow of its own
            // and pushed the pane instead of ellipsising. One element, and no
            // part of the previous request's identity beside it.
            childClasses: Array.from(title.children).map((child) => child.className),
            labelOverflow: getComputedStyle(title.querySelector('.details-title-text')).textOverflow,
            titleAttr: title.getAttribute('title'),
            summaryHidden: document.querySelector('#detailsSummary').hidden,
            copyHidden: document.querySelector('#detailsCopyUrlBtn').hidden,
          };
        })()`,
      );
      expect(closed).toEqual({
        text: 'Select a request...',
        childClasses: ['details-title-text'],
        labelOverflow: 'ellipsis',
        titleAttr: null,
        summaryHidden: true,
        copyHidden: true,
      });
      // At a pane far narrower than the label, the label clips itself and
      // paints the ellipsis; the row it sits in does not overflow.
      const narrowEmptyTitle = await evaluate(
        cdp,
        `(async () => {
          const details = document.querySelector('#details');
          const title = document.querySelector('#detailsTitle');
          const label = title.querySelector('.details-title-text');
          label.textContent = 'Select a request from the list on the left to inspect every part of it';
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          // The empty pane is hidden while nothing is selected; show it to measure the label.
          const content = document.querySelector('#content');
          const paneWasHidden = content.classList.contains('details-empty') && !details.getClientRects().length;
          content.classList.remove('details-empty');
          const before = { paneWidth: Math.round(details.getBoundingClientRect().width) };
          details.style.flexBasis = '440px';
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const result = {
            before,
            paneWasHidden,
            labelClipped: label.scrollWidth > label.clientWidth,
            labelInsideTitle:
              Math.round(label.getBoundingClientRect().right) <= Math.round(title.getBoundingClientRect().right),
            titleOverflows: title.scrollWidth > title.clientWidth,
          };
          details.style.flexBasis = '';
          content.classList.add('details-empty');
          return result;
        })()`,
        true,
      );
      expect(narrowEmptyTitle.paneWasHidden).toBe(true);
      expect(narrowEmptyTitle.labelClipped).toBe(true);
      expect(narrowEmptyTitle.labelInsideTitle).toBe(true);
      expect(narrowEmptyTitle.titleOverflows).toBe(false);
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'long URLs ellipsise in the header, break down in the URL row, and clamp long header values',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      width: 1280,
      height: 800,
      initScript: LIVE_CAPTURE_INIT_SCRIPT,
    });
    const { cdp } = page;
    try {
      await waitForLiveNetworkListener(cdp);
      const injected = await evaluate(
        cdp,
        `(async () => {${WAIT_FOR_CAPTURE_ROWS_IN_PAGE}
          const query = Array.from({ length: 31 }, (_u, i) => 'p' + i + '=' + 'v'.repeat(30) + i).join('&');
          const adUrl =
            'https://securepubads.example.test/gampad/ads/deep/nested/segments/for/ellipsis/final-segment.js?' + query;
          const cookie = Array.from({ length: 25 }, (_u, i) => 'c' + i + '=' + 'x'.repeat(8)).join(';');
          const entries = [
            {
              request: {
                method: 'GET',
                url: adUrl,
                headers: [
                  { name: 'Accept', value: 'text/html' },
                  { name: 'Cookie', value: cookie },
                  { name: 'Authorization', value: 'Bearer abc.def.ghi' },
                  { name: 'User-Agent', value: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36' },
                ],
              },
              response: { status: 200, statusText: 'OK', headers: [{ name: 'content-type', value: 'text/javascript; charset=utf-8' }] },
            },
            {
              request: { method: 'GET', url: 'https://app.example.test/dashboard', headers: [] },
              response: {
                status: 302,
                statusText: 'Found',
                headers: [{ name: 'Location', value: 'https://auth.example.test/login?next=%2Fdashboard' }],
              },
            },
            {
              request: { method: 'GET', url: 'https://api.example.test/customers/cus_8842', headers: [] },
              response: {
                status: 401,
                statusText: 'Unauthorized',
                headers: [
                  { name: 'content-type', value: 'application/problem+json' },
                  { name: 'www-authenticate', value: 'Bearer realm="api", error="invalid_token"' },
                ],
              },
            },
            {
              request: {
                method: 'POST',
                url: 'https://api.deep-nested-graphql-host.example.test/v1/graphql/gateway/edge',
                headers: [{ name: 'Content-Type', value: 'application/json' }],
                postData: {
                  mimeType: 'application/json',
                  text: JSON.stringify({ query: 'query ViewerProfileWithEverything { viewer { fullName } }' }),
                },
              },
              response: { status: 200, statusText: 'OK', headers: [{ name: 'content-type', value: 'application/json' }] },
            },
            {
              // A method is captured request data, and it reaches a class
              // attribute in both the grid and the details header. This one
              // carries a space and a quote so an unguarded className would
              // break out of its token.
              request: { method: 'GET" onload="x', url: 'https://api.example.test/v1/unknown-verb', headers: [] },
              response: { status: 200, statusText: 'OK', headers: [{ name: 'content-type', value: 'text/plain' }] },
            },
          ];
          entries.forEach((entry, index) => {
            globalThis.__networkPlusLiveListener({
              startedDateTime: new Date(1704067200000 + index * 1000).toISOString(),
              time: 40 + index,
              request: { ...entry.request, httpVersion: 'HTTP/2' },
              response: { ...entry.response, httpVersion: 'HTTP/2', content: { size: 9, mimeType: 'text/plain' } },
              getContent(callback) {
                callback('', '');
              },
            });
          });
          return { rows: await waitForCaptureRows(entries.length), cookieLength: cookie.length, adUrl };
        })()`,
        true,
      );
      expect(injected.rows).toBe(5);
      expect(injected.cookieLength).toBeGreaterThan(240);

      await evaluate(
        cdp,
        `(() => {
          document.querySelector('#tbody tr[data-row-id="1"]').click();
          document.querySelector('#req-tab-headers').click();
        })()`,
      );
      await settleLayout(cdp);
      const adHeader = await evaluate(cdp, DETAILS_HEADER_MEASURE);
      expect(adHeader.badge).toEqual({ text: 'GET', className: 'details-title-method method-GET' });
      expect(adHeader.host).toBe('securepubads.example.test');
      // The pathname is longer than the header can hold: the middle gives way
      // and the file name stays, and the span itself does not clip.
      expect(adHeader.path).toContain('…');
      expect(adHeader.path.endsWith('/final-segment.js')).toBe(true);
      expect(adHeader.path.length).toBeLessThan('/gampad/ads/deep/nested/segments/for/ellipsis/final-segment.js'.length);
      expect(adHeader.pathClipped).toBe(false);
      expect(adHeader.titleClipped).toBe(false);
      expect(adHeader.query).toEqual({ text: '?31', title: '31 query parameters' });
      // A URL past the tooltip budget is truncated at the tail, never at the
      // head: the method and the scheme survive, and the query is cut where
      // the budget runs out instead of being dropped whole. Dropping it made
      // the tooltip say less than the header for exactly the rows that need it.
      expect(injected.adUrl.length).toBeGreaterThan(300);
      expect(adHeader.titleAttr).toBe(('GET ' + injected.adUrl).slice(0, 300) + '…');
      expect(adHeader.titleAttr).toHaveLength(301);
      expect(
        adHeader.titleAttr.startsWith(
          'GET https://securepubads.example.test/gampad/ads/deep/nested/segments/for/ellipsis/final-segment.js?p0=',
        ),
      ).toBe(true);
      expect(adHeader.text).toBe('GET securepubads.example.test' + adHeader.path + '?31');

      // A narrower pane re-runs the ellipsis: the path shortens further but
      // still ends with the file name — the host gives way (it ellipsises)
      // before the endpoint name does.
      await evaluate(cdp, "document.querySelector('#details').style.flexBasis = '440px'");
      await settleLayout(cdp);
      const narrowHeader = await evaluate(cdp, DETAILS_HEADER_MEASURE);
      expect(narrowHeader.path.length).toBeLessThan(adHeader.path.length);
      expect(narrowHeader.path.endsWith('/final-segment.js')).toBe(true);
      expect(narrowHeader.pathClipped).toBe(false);
      expect(narrowHeader.titleClipped).toBe(false);
      expect(narrowHeader.host).toBe('securepubads.example.test');
      expect(narrowHeader.summaryInsidePane).toBe(true);
      expect(narrowHeader.summaryOverflows).toBe(false);
      await evaluate(cdp, "document.querySelector('#details').style.flexBasis = ''");
      await settleLayout(cdp);

      // The URL row: origin, pathname, a link into Query, and the raw string
      // behind a toggle.
      const breakdown = await evaluate(
        cdp,
        `(() => {
          const wrap = document.querySelector('#req-headers .url-breakdown');
          const val = wrap.closest('.val');
          const lines = Array.from(wrap.querySelectorAll('.url-breakdown-line'));
          const full = wrap.querySelector('.url-breakdown-full');
          const queryText = wrap.querySelector('.url-breakdown-query-text');
          const address = wrap.querySelector('.url-breakdown-address');
          return {
            mono: val.classList.contains('val--mono'),
            lines: lines.map((line) => ({
              className: line.className,
              // The value text of the line, with the interactive controls
              // taken out: that is what a drag-select can reach.
              value: Array.from(line.childNodes)
                .filter((node) => !(node.nodeType === 1 && node.tagName === 'BUTTON'))
                .map((node) => node.textContent)
                .join(''),
              control: (line.querySelector('button') || {}).textContent || null,
            })),
            hostWeight: getComputedStyle(wrap.querySelector('.url-breakdown-host')).fontWeight,
            addressText: address.textContent,
            addressBlocks: address.querySelectorAll('div,p,li').length,
            addressClamped: address.scrollHeight > address.clientHeight,
            addressLineClamp: getComputedStyle(address).webkitLineClamp,
            fullHidden: full.hidden,
            fullText: full.textContent,
            fullHasWbr: full.querySelectorAll('wbr').length > 30,
            toggleControls: wrap.querySelector('.url-breakdown-toggle-btn').getAttribute('aria-controls'),
            fullId: full.id,
            valHeight: Math.round(val.getBoundingClientRect().height),
          };
        })()`,
      );
      expect(breakdown.mono).toBe(true);
      // The address is one block; only the chrome that is NOT part of the URL
      // keeps a line of its own. A block boundary between the parts of an
      // address puts a newline inside the URL, and the selection below is the
      // assertion that says so.
      expect(breakdown.lines).toEqual([
        {
          className: 'url-breakdown-line url-breakdown-query-action',
          value: '',
          control: '?31 params — open Query',
        },
        { className: 'url-breakdown-line url-breakdown-toggle', value: '', control: 'Show full URL' },
      ]);
      expect(breakdown.addressText).toBe(injected.adUrl);
      expect(breakdown.addressBlocks).toBe(0);
      expect(breakdown.hostWeight).toBe('600');
      // Four lines of address, clipped by CSS, never truncated: the whole
      // string stays in the text nodes, which is why the selection below is
      // complete.
      expect(breakdown.addressLineClamp).toBe('4');
      expect(breakdown.addressClamped).toBe(true);
      // The reveal names the node it owns, so a pane-search hit inside the
      // hidden text presses this toggle and not some other collapsed control.
      expect(breakdown.toggleControls).toBe(breakdown.fullId);
      expect(breakdown.fullId).toMatch(/^urlBreakdownFull-\d+$/);
      // Drag-selecting the row copies the URL, not the chrome around it: the
      // two buttons are interactive controls, and a selection across them
      // used to yield "?31 params — open Query" and "Show full URL" glued to
      // the address. The query used to live ONLY inside that button label and
      // the hidden full text, so the selection was a silently incomplete URL:
      // scheme + host + path, with the query dropped and nothing saying so.
      const selected = await evaluate(
        cdp,
        `(() => {
          const wrap = document.querySelector('#req-headers .url-breakdown');
          const selection = window.getSelection();
          selection.removeAllRanges();
          const range = document.createRange();
          range.selectNodeContents(wrap);
          selection.addRange(range);
          const text = selection.toString();
          selection.removeAllRanges();
          return { text, buttonUserSelect: getComputedStyle(wrap.querySelector('button.link-btn')).userSelect };
        })()`,
      );
      expect(selected.buttonUserSelect).toBe('none');
      // Verbatim, with no normalisation: a selection that needs its newlines
      // stripped before it matches is not an address, and pasting it anywhere
      // that parses a URL fails.
      expect(selected.text).toBe(injected.adUrl);
      expect(selected.text).not.toContain('\n');
      expect(breakdown.fullHidden).toBe(true);
      expect(breakdown.fullText).toBe(injected.adUrl);
      expect(breakdown.fullHasWbr).toBe(true);

      // Headers has no pane search now. Its full URL stays available through
      // the existing reveal control, and the same captured URL is searchable
      // in Raw without indexing the hidden second copy in Headers.
      const headersWithoutSearch = await evaluate(
        cdp,
        `(() => ({
          bars: document.querySelectorAll('#req-headers .pane-search-bar').length,
          hits: document.querySelectorAll('#req-headers mark.pane-search-hit').length,
          fullUrl: document.querySelector('#req-headers .url-breakdown-full').textContent,
        }))()`,
      );
      expect(headersWithoutSearch).toEqual({ bars: 0, hits: 0, fullUrl: injected.adUrl });

      const revealed = await evaluate(
        cdp,
        `(() => {
          const toggle = document.querySelector('#req-headers .url-breakdown-toggle-btn');
          toggle.click();
          const full = document.querySelector('#req-headers .url-breakdown-full');
          return {
            label: toggle.textContent,
            expanded: toggle.getAttribute('aria-expanded'),
            fullHidden: full.hidden,
            fullVisible: full.getBoundingClientRect().height > 0,
            fullHeight: Math.round(full.getBoundingClientRect().height),
          };
        })()`,
      );
      expect(revealed.label).toBe('Hide full URL');
      expect(revealed.expanded).toBe('true');
      expect(revealed.fullHidden).toBe(false);
      expect(revealed.fullVisible).toBe(true);
      // The whole breakdown — origin, the pathname, the two clipped lines of
      // query, the Query control, the reveal — is shorter than the raw URL
      // alone, which is the row it replaced. Pinned against the raw string's
      // own measured height rather than a line count: at the column's width a
      // line count lands within a pixel of the bound and flips with the font.
      expect(breakdown.valHeight).toBeLessThan(revealed.fullHeight);

      const rawTailSearch = await evaluate(
        cdp,
        `(async () => {${WAIT_FOR_IN_PAGE}
          document.querySelector('#req-tab-raw').click();
          const input = document.querySelector('#req-raw .pane-search-input');
          input.value = 'vvv30';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          await waitFor(() => document.querySelector('#req-raw .pane-search-count').textContent === '1 / 1', 400);
          const result = {
            count: document.querySelector('#req-raw .pane-search-count').textContent,
            hits: document.querySelectorAll('#req-raw mark.pane-search-hit').length,
            headerHits: document.querySelectorAll('#req-headers mark.pane-search-hit').length,
          };
          document.querySelector('#req-tab-headers').click();
          return result;
        })()`,
        true,
      );
      expect(rawTailSearch).toEqual({ count: '1 / 1', hits: 1, headerHits: 0 });

      // Showing the hidden full URL still gives a copyable, exact address;
      // searching Raw no longer unfolds or changes the clipped Header row.
      const revealedSelection = await evaluate(
        cdp,
        `(() => {
          const address = document.querySelector('#req-headers .url-breakdown-address');
          const full = document.querySelector('#req-headers .url-breakdown-full');
          const selection = window.getSelection();
          selection.removeAllRanges();
          const range = document.createRange();
          range.selectNodeContents(full);
          selection.addRange(range);
          const text = selection.toString();
          selection.removeAllRanges();
          return { clipped: address.scrollHeight > address.clientHeight, fullVisible: !full.hidden, text };
        })()`,
      );
      expect(revealedSelection).toEqual({ clipped: true, fullVisible: true, text: injected.adUrl });
      expect(revealedSelection.text).not.toContain('\n');

      const opened = await evaluate(
        cdp,
        `(() => {
          document.querySelector('#req-headers .url-breakdown-query-btn').click();
          return {
            queryActive: document.querySelector('#req-query').classList.contains('active'),
            headersHidden: document.querySelector('#req-headers').hidden,
            tabSelected: document.querySelector('#req-tab-query').getAttribute('aria-selected'),
            focusedTab: document.activeElement?.id || '',
            queryRows: document.querySelectorAll('#req-query .kv .key').length,
          };
        })()`,
      );
      expect(opened).toEqual({
        queryActive: true,
        headersHidden: true,
        tabSelected: 'true',
        focusedTab: 'req-tab-query',
        queryRows: 31,
      });
      await evaluate(cdp, "document.querySelector('#req-tab-headers').click()");

      // Request headers: the 240+ character Cookie clamps to four lines with
      // a per-row toggle; Authorization and Cookie are monospace; a prose
      // User-Agent stays proportional; <wbr> leaves textContent untouched.
      const clamp = await evaluate(
        cdp,
        `(() => {
          const rows = Object.fromEntries(
            Array.from(document.querySelectorAll('#req-headers .kv .key')).map((key) => [key.textContent, key.nextElementSibling]),
          );
          const cookieVal = rows.Cookie;
          const textEl = cookieVal.querySelector('.val-text');
          const toggle = cookieVal.querySelector('.val-clamp-toggle');
          return {
            clampedCount: document.querySelectorAll('#req-headers .val--clamped').length,
            cookieMono: cookieVal.classList.contains('val--mono'),
            authorizationMono: rows.Authorization.classList.contains('val--mono'),
            userAgentMono: rows['User-Agent'].classList.contains('val--mono'),
            acceptMono: rows.Accept.classList.contains('val--mono'),
            textContent: textEl.textContent,
            wbrCount: textEl.querySelectorAll('wbr').length,
            clampedHeight: Math.round(textEl.getBoundingClientRect().height),
            clampedOverflow: textEl.scrollHeight > textEl.clientHeight,
            toggleLabel: toggle.textContent,
            toggleExpanded: toggle.getAttribute('aria-expanded'),
          };
        })()`,
      );
      expect(clamp.clampedCount).toBe(1);
      expect(clamp.cookieMono).toBe(true);
      expect(clamp.authorizationMono).toBe(true);
      expect(clamp.userAgentMono).toBe(false);
      expect(clamp.acceptMono).toBe(false);
      expect(clamp.textContent.length).toBe(injected.cookieLength);
      expect(clamp.wbrCount).toBe(24);
      expect(clamp.clampedHeight).toBe(4 * 18);
      expect(clamp.clampedOverflow).toBe(true);
      expect(clamp.toggleLabel).toBe('Show all (' + injected.cookieLength.toLocaleString('en-US') + ' chars)');
      expect(clamp.toggleExpanded).toBe('false');

      const expanded = await evaluate(
        cdp,
        `(() => {
          const toggle = document.querySelector('#req-headers .val-clamp-toggle');
          toggle.click();
          const textEl = toggle.previousElementSibling;
          return {
            clamped: textEl.classList.contains('val--clamped'),
            overflow: textEl.scrollHeight > textEl.clientHeight,
            taller: textEl.getBoundingClientRect().height > 4 * 18,
            toggleLabel: toggle.textContent,
            toggleExpanded: toggle.getAttribute('aria-expanded'),
          };
        })()`,
      );
      expect(expanded).toEqual({
        clamped: false,
        overflow: false,
        taller: true,
        toggleLabel: 'Show less',
        toggleExpanded: 'true',
      });

      // 3xx and 401 rows surface the header that explains the status.
      await evaluate(cdp, "document.querySelector('#tbody tr[data-row-id=\"2\"]').click()");
      await settleLayout(cdp);
      const redirect = await evaluate(cdp, DETAILS_HEADER_MEASURE);
      expect(redirect.summaryItems).toEqual([
        { text: '302 Found', className: 'details-summary-item details-summary-status details-summary-status--3xx' },
        { text: 'text/plain', className: 'details-summary-item details-summary-type' },
        { text: '9 B', className: 'details-summary-item details-summary-size' },
        { text: '41 ms', className: 'details-summary-item details-summary-duration' },
        { text: 'HTTP/2', className: 'details-summary-item details-summary-protocol' },
        {
          text: 'Location: https://auth.example.test/login?next=%2Fdashboard',
          className: 'details-summary-item details-summary-chip',
        },
      ]);
      expect(redirect.summaryOverflows).toBe(false);

      // https://app.example.test/dashboard has no query, no fragment and no
      // credentials, so the origin and path lines already show the whole URL:
      // the reveal would have disclosed the text beside it, so it is absent.
      const bareBreakdown = await evaluate(
        cdp,
        `(() => {
          const wrap = document.querySelector('#req-headers .url-breakdown');
          const lines = Array.from(wrap.querySelectorAll('.url-breakdown-line'));
          return {
            lines: lines.map((line) => ({ className: line.className, text: line.textContent })),
            toggles: wrap.querySelectorAll('.url-breakdown-toggle-btn').length,
            fulls: wrap.querySelectorAll('.url-breakdown-full').length,
            text: wrap.textContent,
          };
        })()`,
      );
      expect(bareBreakdown).toEqual({
        lines: [],
        toggles: 0,
        fulls: 0,
        text: 'https://app.example.test/dashboard',
      });

      await evaluate(cdp, "document.querySelector('#tbody tr[data-row-id=\"3\"]').click()");
      await settleLayout(cdp);
      const unauthorized = await evaluate(cdp, DETAILS_HEADER_MEASURE);
      expect(unauthorized.text).toBe('GET api.example.test/customers/cus_8842');
      expect(unauthorized.summaryItems.map((item) => item.text)).toEqual([
        '401 Unauthorized',
        'application/problem+json',
        '9 B',
        '42 ms',
        'HTTP/2',
        'WWW-Authenticate: Bearer',
      ]);
      expect(unauthorized.summaryItems[0].className).toContain('details-summary-status--4xx');

      // A GraphQL row on a long host at the 440px pane minimum. The operation
      // is the first thing to yield — the summary strip below already states
      // it — so the header does not degenerate into a capped host beside an
      // ellipsised operation with no readable endpoint between them.
      await evaluate(cdp, "document.querySelector('#tbody tr[data-row-id=\"4\"]').click()");
      await settleLayout(cdp);
      const OPERATION_MEASURE = `(() => {
        const title = document.querySelector('#detailsTitle');
        const pathEl = title.querySelector('.details-title-path');
        const hostEl = title.querySelector('.details-title-host');
        const operation = title.querySelector('.details-title-operation');
        return {
          detailsWidth: Math.round(document.querySelector('#details').getBoundingClientRect().width),
          operationHidden: operation.hidden,
          operationWidth: Math.round(operation.getBoundingClientRect().width),
          operationText: operation.textContent,
          path: pathEl.textContent,
          pathClipped: pathEl.scrollWidth > pathEl.clientWidth,
          titleClipped: title.scrollWidth > title.clientWidth,
          host: hostEl.textContent,
          hostClipped: hostEl.scrollWidth > hostEl.clientWidth,
          // Room the header row leaves unused: its content box minus the span
          // its visible parts actually occupy.
          titleRoomLeftOver: (() => {
            const parts = Array.from(title.children).filter((el) => !el.hidden);
            const first = parts[0].getBoundingClientRect();
            const last = parts[parts.length - 1].getBoundingClientRect();
            return title.clientWidth - (last.right - first.left);
          })(),
          pathLeadsWithEllipsis: pathEl.textContent.startsWith('\\u2026'),
          summaryOperation: document.querySelector('.details-summary-operation').textContent,
          text: title.textContent,
        };
      })()`;
      const fitOperationAtWidth = (width, hidden) => evaluate(cdp, `(async () => {${WAIT_FOR_IN_PAGE}
        document.querySelector('#details').style.flexBasis = '${width}px';
        if (!(await waitFor(() => document.querySelector('#detailsTitle .details-title-operation')?.hidden === ${hidden}, 2000))) {
          throw new Error('Request title did not refit at ${width}px; page visibility is ' + document.visibilityState);
        }
      })()`, true);
      await fitOperationAtWidth(900, false);
      const wideOperation = await evaluate(cdp, OPERATION_MEASURE);
      expect(wideOperation.detailsWidth).toBe(900);
      expect(wideOperation.operationHidden).toBe(false);
      expect(wideOperation.operationText).toBe('· ViewerProfileWithEverything');
      expect(wideOperation.path).toBe('/v1/graphql/gateway/edge');

      await fitOperationAtWidth(440, true);
      const narrowOperation = await evaluate(cdp, OPERATION_MEASURE);
      expect(narrowOperation.detailsWidth).toBe(440);
      expect(narrowOperation.operationHidden).toBe(true);
      expect(narrowOperation.operationWidth).toBe(0);
      // It is not lost, only moved: the strip below still names it, and the
      // header keeps the node in its DOM text. `hidden` takes that node out
      // of the accessibility tree, so the strip — not the header — is what
      // assistive tech reads the endpoint from at this width.
      expect(narrowOperation.summaryOperation).toBe('ViewerProfileWithEverything');
      expect(narrowOperation.text).toContain('ViewerProfileWithEverything');
      // What the reader keeps: the host and a path that still ends on the
      // endpoint, neither of them clipped.
      expect(narrowOperation.host).toBe('api.deep-nested-graphql-host.example.test');
      expect(narrowOperation.path.endsWith('/edge')).toBe(true);
      expect(narrowOperation.pathClipped).toBe(false);
      expect(narrowOperation.titleClipped).toBe(false);
      // The room the row has is read back from the container, not from the
      // path's own content box: the host takes every pixel the endpoint does
      // not need. That is the property the old "the host shows 96% of its own
      // text" ratio stood for, and this states it without a font metric —
      // the row leaves no room unused, so whatever the host gives up it gives
      // up to the endpoint, not to the 60% CSS cap that used to hold it short.
      expect(narrowOperation.titleRoomLeftOver).toBeLessThanOrEqual(2);
      // Not vacuous: the host really is the half under pressure at this width,
      // so a row where nothing was clipped could not satisfy the line above.
      expect(narrowOperation.hostClipped).toBe(true);
      // Each half carries its OWN mark, and neither stands in for the other.
      // The rule used to be "exactly one mark in the row", which is how the
      // path came to lose its leading '…' whenever the host happened to
      // CSS-ellipsise: across the whole 400-450px band the row then painted
      // 'api.deep-nested-graphql-host.example.test/edge' for a path that had
      // dropped '/v1/graphql/gateway'. Two marks side by side is the honest
      // render, and they do not in fact collide — the capped host stops short
      // of its own box, so a gap separates its bold mark from the path's muted
      // one. Which half gives way still turns on a layout branch at 440px, so
      // the pin stays the rule rather than the branch.
      expect(narrowOperation.path === '/v1/graphql/gateway/edge' || narrowOperation.pathLeadsWithEllipsis).toBe(
        true,
      );
      expect(narrowOperation.path).toBe(
        narrowOperation.pathLeadsWithEllipsis ? '…/edge' : '/v1/graphql/gateway/edge',
      );
      // Not vacuous: at this width the path really has lost its head, so the
      // line above is not satisfied by a row that was never shortened.
      expect(narrowOperation.pathLeadsWithEllipsis).toBe(true);
      await fitOperationAtWidth(900, false);
      // Widening gives the operation back: it yields, it is not discarded.
      // This one discriminates — fitDetailsTitle only unhides the operation
      // because it resets `hidden` before it re-measures. Its neighbour, the
      // `hostEl.style.maxWidth = ''` reset, is defence in depth and is not
      // pinned here: the cap is recomputed from the pool on every pass, so
      // removing the reset produces byte-identical values (measured).
      expect((await evaluate(cdp, OPERATION_MEASURE)).operationHidden).toBe(false);
      await evaluate(cdp, "document.querySelector('#details').style.flexBasis = ''");
      await settleLayout(cdp);

      // A method is captured request data that lands in a class attribute.
      // methodClassToken keeps the badge to the known method tokens, so a
      // method carrying a space and a quote contributes none of its own —
      // while the text itself still renders verbatim in both places.
      await evaluate(cdp, "document.querySelector('#tbody tr[data-row-id=\"5\"]').click()");
      await settleLayout(cdp);
      const unknownVerb = await evaluate(cdp, DETAILS_HEADER_MEASURE);
      expect(unknownVerb.badge).toEqual({
        text: 'GET" onload="x',
        className: 'details-title-method',
      });
      const unknownVerbRow = await evaluate(
        cdp,
        `(() => {
          const tr = document.querySelector('#tbody tr[data-row-id="5"]');
          return {
            rowClassTokens: tr.className.split(/\\s+/).filter(Boolean),
            cell: tr.querySelector('td .method-badge').textContent,
            cellClass: tr.querySelector('td .method-badge').className,
          };
        })()`,
      );
      expect(unknownVerbRow.rowClassTokens.filter((token) => token.startsWith('method-'))).toEqual([]);
      expect(unknownVerbRow.rowClassTokens.filter((token) => !/^[a-z0-9-]+$/.test(token))).toEqual([]);
      expect(unknownVerbRow.cellClass).toBe('method-badge');
      expect(unknownVerbRow.cell).toBe('GET" onload="x');
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

// Selecting the URL row and copying it must yield the address the request
// actually used, for every shape a URL can take. The row is assembled from
// parts, so any part the assembly forgets leaves a plausible-but-wrong URL
// behind with nothing saying so: URL.host excludes credentials, and the row
// rendered 'https://creds.example.test/vault/item?k=1' for a request made as
// 'https://alice:s3cret@creds.example.test/vault/item?k=1'.
// `names` is the query parameter names the segmented address must show apart
// from their values; `decoded` is the decoded reading of the query, written by
// hand rather than derived, and null where decoding changes nothing and the
// row must therefore show no decoded line at all.
// `segmented` says the parts spell the URL back byte for byte, so the address
// is painted as tinted spans rather than verbatim; `reveal` says the row
// offers "Show full URL". Both are written by hand, per shape, never derived
// from what the row renders.
const URL_ROW_FIXTURES = [
  { label: 'bare', url: 'https://app.example.test/dashboard', names: [], decoded: null, segmented: true, reveal: false },
  {
    label: 'query',
    url: 'https://api.example.test/search?q=beacon&page=2',
    names: ['q', 'page'],
    decoded: null,
    segmented: true,
    reveal: true,
  },
  {
    label: 'fragment',
    url: 'https://docs.example.test/guide/setup#step-three',
    names: [],
    decoded: null,
    segmented: true,
    reveal: true,
  },
  {
    label: 'credentialed',
    url: 'https://alice:s3cret@creds.example.test/vault/item?k=1',
    names: ['k'],
    decoded: null,
    segmented: true,
    reveal: true,
  },
  {
    label: 'credentialed-bare',
    url: 'https://svc@creds.example.test/vault',
    names: [],
    decoded: null,
    segmented: true,
    reveal: false,
  },
  {
    label: 'ported',
    url: 'http://api.example.test:8080/ported/endpoint?a=1&b=2',
    names: ['a', 'b'],
    decoded: null,
    segmented: true,
    reveal: true,
  },
  {
    label: 'ported-fragment',
    url: 'https://api.example.test:8443/v2/orders?status=open#totals',
    names: ['status'],
    decoded: null,
    segmented: true,
    reveal: true,
  },
  // Percent-encoded: the address must still be the string the request sent —
  // '?next=/dashboard' is a different URL from '?next=%2Fdashboard' and would
  // resolve elsewhere — while the decoded reading is offered beside it.
  {
    label: 'encoded',
    url: 'https://auth.example.test/login?next=%2Fdashboard%3Ftab%3Dbilling&lang=ja',
    names: ['next', 'lang'],
    decoded: '?next=/dashboard?tab=billing&lang=ja',
    segmented: true,
    reveal: true,
  },
  // A lone '%' is not an escape: decodeURIComponent throws on it, and the row
  // must fall back to the token as captured rather than show nothing.
  {
    label: 'undecodable',
    url: 'https://cdn.example.test/asset?discount=100%&size=4%20x',
    names: ['discount', 'size'],
    decoded: '?discount=100%&size=4 x',
    segmented: true,
    reveal: true,
  },
  // The parts cannot spell this one back — new URL() lowercases the host and
  // drops the default port — so the address is painted verbatim and a reveal
  // would be the SAME characters one line under them, behind a control
  // offering to show text already on screen.
  {
    label: 'unreconstructable',
    url: 'https://CB.Example.TEST:443/return?state=abc',
    names: [],
    decoded: null,
    segmented: false,
    reveal: false,
  },
  // The same shape, long enough for the address's four-line clip to hide the
  // end of it: there the reveal is the only way to the rest of the string, so
  // it stays.
  {
    label: 'unreconstructable-long',
    url: 'https://CB.Example.TEST:443/return?state=' + 'a'.repeat(260),
    names: [],
    decoded: null,
    segmented: false,
    reveal: true,
  },
];

const URL_ROW_FIXTURE_INJECT = `(async () => {${WAIT_FOR_CAPTURE_ROWS_IN_PAGE}
  const fixtures = ${JSON.stringify(URL_ROW_FIXTURES)};
  fixtures.forEach((fixture, index) => {
    globalThis.__networkPlusLiveListener({
      startedDateTime: new Date(1704067200000 + index * 1000).toISOString(),
      time: 40 + index,
      request: { method: 'GET', url: fixture.url, httpVersion: 'HTTP/2', headers: [] },
      response: {
        status: 200,
        statusText: 'OK',
        httpVersion: 'HTTP/2',
        headers: [{ name: 'content-type', value: 'text/plain' }],
        content: { size: 9, mimeType: 'text/plain' },
      },
      getContent(callback) {
        callback('', '');
      },
    });
  });
  return waitForCaptureRows(fixtures.length);
})()`;

// Selects the whole URL row the way a reader drags across it, and reports the
// text that selection carries plus the colours the parts are painted in.
const URL_ROW_SELECT_MEASURE = `(() => {
  const wrap = document.querySelector('#req-headers .url-breakdown');
  const selection = window.getSelection();
  selection.removeAllRanges();
  const range = document.createRange();
  range.selectNodeContents(wrap);
  selection.addRange(range);
  const text = selection.toString();
  selection.removeAllRanges();
  const colourOf = (target) => (target ? getComputedStyle(target).color : null);
  const fragmentLine = wrap.querySelector('.url-breakdown-fragment');
  const queryText = wrap.querySelector('.url-breakdown-query-text');
  const decoded = wrap.querySelector('.url-breakdown-decoded');
  // Every '&' inside the query must have a <wbr> immediately before it, so a
  // wrapped line opens on the separator; and the characters the query span
  // holds, concatenated, must still be the search string the URL carries.
  const queryChildren = queryText ? Array.from(queryText.childNodes) : [];
  const ampsBrokenBefore = queryChildren.every(
    (node, index) =>
      node.nodeType !== 3 ||
      node.nodeValue !== '&' ||
      (index > 0 && queryChildren[index - 1].nodeName === 'WBR'),
  );
  return {
    selected: text,
    queryTextContent: queryText ? queryText.textContent : null,
    queryNames: Array.from(wrap.querySelectorAll('.url-breakdown-query-name')).map((el) => el.textContent),
    queryNameColour: colourOf(wrap.querySelector('.url-breakdown-query-name')),
    queryValueColour: colourOf(wrap.querySelector('.url-breakdown-query-value')),
    ampsBrokenBefore,
    decodedText: decoded ? decoded.textContent : null,
    decodedSelect: decoded ? getComputedStyle(decoded).userSelect : null,
    decodedLabel: decoded ? decoded.querySelector('.url-breakdown-decoded-label').textContent : null,
    decodedLineClamp: decoded ? getComputedStyle(decoded).webkitLineClamp : null,
    lines: Array.from(wrap.querySelectorAll('.url-breakdown-line')).map((line) => line.className),
    addressBlocks: wrap.querySelectorAll('.url-breakdown-address div,.url-breakdown-address p').length,
    userinfoText: (wrap.querySelector('.url-breakdown-userinfo') || {}).textContent ?? null,
    fragmentText: fragmentLine ? fragmentLine.textContent : null,
    fragmentColour: colourOf(fragmentLine),
    schemeColour: colourOf(wrap.querySelector('.url-breakdown-scheme')),
    pathColour: colourOf(wrap.querySelector('.url-breakdown-path')),
    fragmentWrap: fragmentLine ? getComputedStyle(fragmentLine).overflowWrap : null,
    userinfoColour: colourOf(wrap.querySelector('.url-breakdown-userinfo')),
    toggleCount: wrap.querySelectorAll('.url-breakdown-toggle-btn').length,
    // Painted as parts, or verbatim: the tinted host span exists only in the
    // segmented rendering.
    addressSegmented: !!wrap.querySelector('.url-breakdown-host'),
    addressText: wrap.querySelector('.url-breakdown-address').textContent,
    revealHidden: wrap.querySelector('.url-breakdown-full')
      ? wrap.querySelector('.url-breakdown-full').hidden
      : null,
    revealText: wrap.querySelector('.url-breakdown-full')
      ? wrap.querySelector('.url-breakdown-full').textContent
      : null,
  };
})()`;

browserTest(
  'selecting the URL row yields the whole address for every URL shape, credentials and fragment included',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      width: 1280,
      height: 800,
      initScript: LIVE_CAPTURE_INIT_SCRIPT,
    });
    const { cdp } = page;
    try {
      await waitForLiveNetworkListener(cdp);
      expect(await evaluate(cdp, URL_ROW_FIXTURE_INJECT, true)).toBe(URL_ROW_FIXTURES.length);
      for (let index = 0; index < URL_ROW_FIXTURES.length; index += 1) {
        const fixture = URL_ROW_FIXTURES[index];
        await evaluate(cdp, `document.querySelector('#tbody tr[data-row-id="${index + 1}"]').click()`);
        await settleLayout(cdp);
        const measured = await evaluate(cdp, URL_ROW_SELECT_MEASURE);
        // The property, per shape: what a drag-select carries IS the URL —
        // verbatim, with no newline anywhere inside it, because the address is
        // one block of inline spans and not a stack of sibling blocks.
        expect([fixture.label, measured.selected]).toEqual([fixture.label, fixture.url]);
        expect([fixture.label, measured.addressBlocks]).toEqual([fixture.label, 0]);
        // The query is segmented: each parameter's name is its own span, and
        // the span holding the query still spells the search string exactly.
        // A URL the parts cannot rebuild byte for byte never reaches that
        // rendering — it is painted verbatim, so it has no part spans at all.
        expect([fixture.label, measured.addressSegmented]).toEqual([fixture.label, fixture.segmented]);
        expect([fixture.label, measured.addressText]).toEqual([fixture.label, fixture.url]);
        expect([fixture.label, measured.queryNames]).toEqual([fixture.label, fixture.names]);
        expect([fixture.label, measured.queryTextContent]).toEqual([
          fixture.label,
          fixture.segmented ? new URL(fixture.url).search || null : null,
        ]);
        expect([fixture.label, measured.ampsBrokenBefore]).toEqual([fixture.label, true]);
        // "Show full URL" is offered only where the reveal would add
        // something. On a verbatim address short enough to escape the
        // four-line clip it is the same characters twice, once behind a
        // control, and the row carried both.
        expect([fixture.label, measured.toggleCount]).toEqual([fixture.label, fixture.reveal ? 1 : 0]);
        if (fixture.names.length > 0) {
          expect([fixture.label, measured.queryNameColour === measured.queryValueColour]).toEqual([
            fixture.label,
            false,
          ]);
        }
        // A decoded reading appears only where decoding changes the query, it
        // says what it is, and it cannot be dragged into the selection above —
        // which is why `selected` is still the raw URL for the encoded shapes.
        expect([fixture.label, measured.decodedText]).toEqual([
          fixture.label,
          fixture.decoded === null ? null : 'Decoded:' + fixture.decoded,
        ]);
        if (fixture.decoded !== null) {
          expect([fixture.label, measured.decodedLabel]).toEqual([fixture.label, 'Decoded:']);
          expect([fixture.label, measured.decodedSelect]).toEqual([fixture.label, 'none']);
          // Clipped to four lines like the address, so the reading cannot grow
          // taller than the thing it explains; the '…' is the marker that says
          // there is more, and the Query tab holds the whole of it.
          expect([fixture.label, measured.decodedLineClamp]).toEqual([fixture.label, '4']);
          expect([fixture.label, measured.decodedText.includes(fixture.url)]).toEqual([fixture.label, false]);
        }
        // And where a reveal exists it holds the same string, so neither path
        // to the address disagrees with the other.
        if (fixture.reveal) {
          expect([fixture.label, measured.revealText]).toEqual([fixture.label, fixture.url]);
          expect([fixture.label, measured.revealHidden]).toEqual([fixture.label, true]);
        } else {
          expect([fixture.label, measured.revealText]).toEqual([fixture.label, null]);
        }
        const credentials = new URL(fixture.url).username
          ? new URL(fixture.url).username +
            (new URL(fixture.url).password ? ':' + new URL(fixture.url).password : '') +
            '@'
          : null;
        expect([fixture.label, measured.userinfoText]).toEqual([fixture.label, credentials]);
        const fragment = new URL(fixture.url).hash || null;
        expect([fixture.label, measured.fragmentText]).toEqual([fixture.label, fragment]);
        // The fragment line has a rule of its own: muted like the scheme, not
        // the value colour it inherited while no rule existed, and breakable.
        if (fragment) {
          expect([fixture.label, measured.fragmentColour]).toEqual([fixture.label, measured.schemeColour]);
          expect([fixture.label, measured.fragmentColour === measured.pathColour]).toEqual([fixture.label, false]);
          expect([fixture.label, measured.fragmentWrap]).toEqual([fixture.label, 'anywhere']);
        }
        if (credentials) {
          expect([fixture.label, measured.userinfoColour]).toEqual([fixture.label, measured.schemeColour]);
        }
      }
      // The shapes really are distinct, so the loop is not seven runs of one
      // case: a row with credentials, a row with a fragment, and a row with
      // neither all occur above.
      expect(URL_ROW_FIXTURES.some((fixture) => new URL(fixture.url).username)).toBe(true);
      expect(URL_ROW_FIXTURES.some((fixture) => new URL(fixture.url).hash)).toBe(true);
      expect(URL_ROW_FIXTURES.some((fixture) => new URL(fixture.url).port)).toBe(true);
      // Including the shapes the decoded reading exists for: one that decodes
      // cleanly, and one carrying a '%' that decodeURIComponent refuses.
      expect(URL_ROW_FIXTURES.filter((fixture) => fixture.decoded !== null).length).toBeGreaterThanOrEqual(2);
      expect(URL_ROW_FIXTURES.some((fixture) => /%[^0-9a-fA-F]/.test(fixture.url))).toBe(true);
      // And the shapes the reveal rule turns on: one address the parts rebuild
      // and one they cannot, one row that offers the reveal and one that does
      // not — so neither branch of the rule above is asserted about nothing.
      expect(URL_ROW_FIXTURES.some((fixture) => fixture.segmented)).toBe(true);
      expect(URL_ROW_FIXTURES.some((fixture) => !fixture.segmented)).toBe(true);
      expect(URL_ROW_FIXTURES.some((fixture) => fixture.reveal)).toBe(true);
      expect(URL_ROW_FIXTURES.some((fixture) => !fixture.reveal)).toBe(true);
      // A verbatim address on both sides of the clip: one short enough that
      // the reveal would only repeat it, one long enough that it would not.
      expect(URL_ROW_FIXTURES.some((fixture) => !fixture.segmented && fixture.reveal)).toBe(true);
      expect(URL_ROW_FIXTURES.some((fixture) => !fixture.segmented && !fixture.reveal)).toBe(true);
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS * 2,
);
// The Query pane, item by item: a value that is an absolute address renders as
// one, a value that is itself a query string files its pairs under a collapsed
// disclosure, a comma list may break after its commas, and the copy actions
// remain above the grid without a search bar. The values arrive already
// decoded by searchParams, so what is nested inside them is decoded once more
// — and none of that decoded text may reach a sanitized clipboard copy.
const QUERY_PANE_KEYWORDS = Array.from({ length: 12 }, (_unused, index) => 'kw' + index).join(',');

const QUERY_PANE_URL =
  'https://track.example.test/collect' +
  '?redirect=https%3A%2F%2Fauth.example.test%2Fcallback%3Fcode%3D9' +
  '&utm=utm_source%3Dnews%26utm_id%3D77%26cid%3Dabc' +
  // A nested value whose own value is a comma list: the sub-grid has to offer
  // the same break opportunities the pane's own values get, or 'kw9,kw10'
  // wraps in the middle of a token.
  '&deep=' +
  encodeURIComponent('kw=' + QUERY_PANE_KEYWORDS + '&page=2') +
  '&tags=alpha%2Cbeta%2Cgamma%2Cdelta' +
  '&plain=hello%20world' +
  '&token=abc123';

// The text of an element's FIRST rendered line, read from the line boxes the
// browser actually produced. Never a character count and never a <wbr> count:
// where a line ends moves with the font, and a <wbr> count would have passed
// on the very build whose visible break was still mid-token.
const FIRST_LINE_IN_PAGE = `
  const firstRenderedLine = (element) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const characters = [];
    while (walker.nextNode()) {
      const node = walker.currentNode;
      for (let index = 0; index < node.nodeValue.length; index++) characters.push([node, index]);
    }
    if (characters.length === 0) return '';
    const range = document.createRange();
    const topOf = ([node, index]) => {
      range.setStart(node, index);
      range.setEnd(node, index + 1);
      const rect = range.getClientRects()[0];
      return rect ? Math.round(rect.top) : null;
    };
    const first = topOf(characters[0]);
    if (first === null) return '';
    let line = '';
    for (const entry of characters) {
      if (topOf(entry) !== first) break;
      line += entry[0].nodeValue[entry[1]];
    }
    return line;
  };
`;

const QUERY_PANE_INJECT = `(async () => {
  const settle = () =>
    new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 60))));
  globalThis.__networkPlusLiveListener({
    startedDateTime: new Date(1704067200000).toISOString(),
    time: 40,
    request: {
      method: 'GET',
      url: ${JSON.stringify(QUERY_PANE_URL)},
      httpVersion: 'HTTP/2',
      headers: [{ name: 'Cookie', value: 'session=test-session' }],
    },
    response: {
      status: 200,
      statusText: 'OK',
      httpVersion: 'HTTP/2',
      headers: [
        { name: 'content-type', value: 'text/plain' },
        { name: 'set-cookie', value: 'session=test-session; Path=/' },
      ],
      content: { size: 0, mimeType: 'text/plain' },
    },
    getContent(callback) {
      callback('', '');
    },
  });
  await settle();
  document.querySelector('#tbody tr[data-row-id="1"]').click();
  await settle();
  document.querySelector('#req-tab-query').click();
  await settle();
  return document.querySelectorAll('#req-query .kv').length;
})()`;

const QUERY_PANE_MEASURE = `(() => {
  const pane = document.querySelector('#req-query');
  const grid = pane.querySelector(':scope > .kv');
  const cellOf = (name) =>
    Array.from(grid.querySelectorAll(':scope > .key')).find((key) => key.textContent === name).nextElementSibling;
  const select = (target) => {
    const selection = window.getSelection();
    selection.removeAllRanges();
    const range = document.createRange();
    range.selectNodeContents(target);
    selection.addRange(range);
    const text = selection.toString();
    selection.removeAllRanges();
    return text;
  };
  const redirect = cellOf('redirect');
  const utm = cellOf('utm');
  const tags = cellOf('tags');
  const address = redirect.querySelector('.url-breakdown-address');
  const details = utm.querySelector('.kv-nested-details');
  const nestedGrid = details.querySelector('.kv-nested');
  // Every ',' of the list ends a text node that a <wbr> follows, and the text
  // nodes still concatenate to the value the parameter holds.
  const tagNodes = Array.from(tags.childNodes);
  return {
    // The copy pair stays first without a search bar and keeps accessible names.
    firstElementClass: pane.firstElementChild.className,
    copyLabels: Array.from(pane.querySelectorAll(':scope > .copy-actions .copy-btn')).map((btn) => btn.textContent),
    copyNames: Array.from(pane.querySelectorAll(':scope > .copy-actions .copy-btn')).map((btn) => btn.getAttribute('aria-label')),
    searchBars: pane.querySelectorAll('.pane-search-bar').length,
    topCopyActions: pane.querySelectorAll(':scope > .copy-actions').length,
    outerKeys: Array.from(grid.querySelectorAll(':scope > .key')).map((key) => key.textContent),
    // Every row of this pane carries the row-end control, and it sits BESIDE
    // the value cell rather than inside it, so no line of a value can run
    // underneath it and a drag over the value cannot reach it.
    copyControls: Array.from(grid.querySelectorAll(':scope > .kv-copy-btn')).length,
    copyIsValuesSibling: Array.from(grid.querySelectorAll(':scope > .val')).every(
      (val) => val.nextElementSibling && val.nextElementSibling.classList.contains('kv-copy-btn'),
    ),
    copyInsideValues: grid.querySelectorAll(':scope > .val .kv-copy-btn').length,
    // One tab stop for the whole grid: the arrows move between the controls.
    copyTabStops: Array.from(grid.querySelectorAll(':scope > .kv-copy-btn')).filter(
      (button) => button.tabIndex === 0,
    ).length,
    // A value that parses as an absolute address is rendered as one.
    addressText: address ? address.textContent : null,
    addressNames: Array.from(redirect.querySelectorAll('.url-breakdown-query-name')).map((el) => el.textContent),
    addressBlocks: address ? address.querySelectorAll('div,p,li').length : null,
    redirectSelected: select(redirect),
    // A value that is itself a query string: its own text is untouched, and
    // the pairs inside it are behind a disclosure that starts closed.
    utmText: utm.textContent,
    utmSelected: select(utm),
    summaryText: details.querySelector('.kv-nested-summary').textContent,
    summarySelect: getComputedStyle(details.querySelector('.kv-nested-summary')).userSelect,
    detailsOpen: details.open,
    nestedBoxes: nestedGrid.getClientRects().length,
    nestedKeys: Array.from(nestedGrid.querySelectorAll(':scope > .key')).map((key) => key.textContent),
    nestedValues: Array.from(nestedGrid.querySelectorAll(':scope > .val')).map((val) => val.textContent),
    // The sub-grid inside a value keeps its opt-out: the control belongs to the
    // rows a pane lists, not to a disclosure nested inside one of them.
    nestedCopyControls: nestedGrid.querySelectorAll('.kv-copy-btn').length,
    // A plain value carrying no '=' pair nests nothing.
    plainNested: cellOf('plain').querySelectorAll('.kv-nested-details').length,
    tokenNested: cellOf('token').querySelectorAll('.kv-nested-details').length,
    tagsText: tags.textContent,
    tagsCommaBreaks: tagNodes.every(
      (node, index) =>
        node.nodeType !== 3 ||
        !/,$/.test(node.nodeValue) ||
        (tagNodes[index + 1] && tagNodes[index + 1].nodeName === 'WBR'),
    ),
    tagsWbr: tags.querySelectorAll('wbr').length,
  };
})()`;

const QUERY_PANE_COPY_FIT_MEASURE = `(() => {
  const pane = document.querySelector('#req-query');
  const copyActions = pane.querySelector(':scope > .copy-actions');
  return {
    paneWidth: Math.round(document.querySelector('#details').getBoundingClientRect().width),
    copyOverflow: Math.round(copyActions.scrollWidth - copyActions.clientWidth),
    copyButtonsVisible: Array.from(copyActions.querySelectorAll('.copy-btn')).every(
      (button) => button.getClientRects().length > 0 && button.getBoundingClientRect().width > 0,
    ),
    paneOverflow: Math.round(pane.scrollWidth - pane.clientWidth),
    gridOverflow: Math.round(pane.querySelector(':scope > .kv').scrollWidth - pane.clientWidth),
  };
})()`;

browserTest(
  'the Query pane segments URL values, nests query values and retains copy actions without search',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      width: 1280,
      height: 800,
      initScript: LIVE_CAPTURE_INIT_SCRIPT + CLIPBOARD_CAPTURE_INIT_SCRIPT,
    });
    const { cdp } = page;
    try {
      await waitForLiveNetworkListener(cdp);
      expect(await evaluate(cdp, QUERY_PANE_INJECT, true)).toBeGreaterThan(0);
      await settleLayout(cdp);
      const measured = await evaluate(cdp, QUERY_PANE_MEASURE);

      expect(measured.firstElementClass).toBe('copy-actions');
      expect(measured.copyLabels).toEqual(['Copy sanitized', 'Copy full...']);
      expect(measured.copyNames).toEqual(measured.copyLabels);
      expect(measured.topCopyActions).toBe(1);
      expect(measured.searchBars).toBe(0);
      expect(measured.outerKeys).toEqual(['redirect', 'utm', 'deep', 'tags', 'plain', 'token']);

      const searchPlacement = await evaluate(
        cdp,
        `(async () => {${WAIT_FOR_IN_PAGE}
          await waitFor(() => !!document.querySelector('#res-body .pane-search-bar'), 400);
          const searchable = ['req-body', 'req-raw', 'res-body', 'res-raw'];
          const withoutSearch = ['req-headers', 'req-query', 'req-cookies', 'res-headers', 'res-cookies', 'res-timing'];
          const bars = Object.fromEntries([...searchable, ...withoutSearch].map(
            (id) => [id, document.querySelectorAll('#' + id + ' .pane-search-bar').length],
          ));
          const requestEmpty = document.querySelector('#req-body .pane-empty').textContent;
          const responseEmpty = document.querySelector('#res-body .pane-empty').textContent;
          const requestInput = document.querySelector('#req-body .pane-search-input');
          const responseInput = document.querySelector('#res-body .pane-search-input');
          const initiallyHidden = Object.fromEntries(searchable.map((id) => [
            id,
            document.querySelector('#' + id + ' .pane-search-controls').hidden,
          ]));
          requestInput.value = requestEmpty;
          responseInput.value = responseEmpty;
          requestInput.dispatchEvent(new Event('input', { bubbles: true }));
          responseInput.dispatchEvent(new Event('input', { bubbles: true }));
          const reqCount = () => document.querySelector('#req-body .pane-search-count').textContent;
          const resCount = () => document.querySelector('#res-body .pane-search-count').textContent;
          await waitFor(() => reqCount() === 'No matches' && resCount() === 'No matches', 500);
          const tabShortcuts = [];
          for (const [tabId, paneId, modifier] of [
            ['req-tab-body', 'req-body', 'ctrlKey'],
            ['req-tab-raw', 'req-raw', 'metaKey'],
            ['res-tab-body', 'res-body', 'ctrlKey'],
            ['res-tab-raw', 'res-raw', 'metaKey'],
          ]) {
            const tab = document.getElementById(tabId);
            const input = document.querySelector('#' + paneId + ' .pane-search-input');
            tab.click();
            tab.focus();
            const visibleBefore = input.getClientRects().length > 0;
            tab.dispatchEvent(new KeyboardEvent('keydown', {
              key: 'f', [modifier]: true, bubbles: true, cancelable: true,
            }));
            tabShortcuts.push({
              tab: tabId,
              visibleBefore,
              visibleAfter: input.getClientRects().length > 0,
              focused: document.activeElement === input,
              globalSearchHidden: document.querySelector('#searchPanel').style.display === 'none',
            });
          }
          document.querySelector('#req-tab-query').click();
          document.querySelector('#res-tab-headers').click();
          return {
            bars,
            initiallyHidden,
            requestEmpty,
            responseEmpty,
            requestCount: reqCount(),
            responseCount: resCount(),
            requestHits: document.querySelectorAll('#req-body mark.pane-search-hit').length,
            responseHits: document.querySelectorAll('#res-body mark.pane-search-hit').length,
            requestNavDisabled: Array.from(document.querySelectorAll('#req-body .pane-search-nav:not(.pane-search-expand):not(.pane-search-close)')).every((button) => button.disabled),
            responseNavDisabled: Array.from(document.querySelectorAll('#res-body .pane-search-nav:not(.pane-search-expand):not(.pane-search-close)')).every((button) => button.disabled),
            cookieRows: [
              document.querySelectorAll('#req-cookies .cookie-table tbody > tr').length,
              document.querySelectorAll('#res-cookies .cookie-table tbody > tr').length,
            ],
            tabShortcuts,
          };
        })()`,
        true,
      );
      expect(searchPlacement).toEqual({
        bars: {
          'req-body': 1, 'req-raw': 1, 'res-body': 1, 'res-raw': 1,
          'req-headers': 0, 'req-query': 0, 'req-cookies': 0,
          'res-headers': 0, 'res-cookies': 0, 'res-timing': 0,
        },
        initiallyHidden: {
          'req-body': true, 'req-raw': true, 'res-body': true, 'res-raw': true,
        },
        requestEmpty: 'No request body',
        responseEmpty: '(no response body)',
        requestCount: 'No matches',
        responseCount: 'No matches',
        requestHits: 0,
        responseHits: 0,
        requestNavDisabled: true,
        responseNavDisabled: true,
        cookieRows: [1, 1],
        tabShortcuts: [
          { tab: 'req-tab-body', visibleBefore: false, visibleAfter: true, focused: true, globalSearchHidden: true },
          { tab: 'req-tab-raw', visibleBefore: false, visibleAfter: true, focused: true, globalSearchHidden: true },
          { tab: 'res-tab-body', visibleBefore: false, visibleAfter: true, focused: true, globalSearchHidden: true },
          { tab: 'res-tab-raw', visibleBefore: false, visibleAfter: true, focused: true, globalSearchHidden: true },
        ],
      });

      // Ctrl+F from a selected Headers tab or the Query copy pair uses global
      // request search, not the Body/Raw search in another tab.
      const shortcut = await evaluate(
        cdp,
        `(() => {
          const headers = document.querySelector('#req-tab-headers');
          headers.click();
          headers.focus();
          headers.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true }));
          const fromHeaders = {
            focused: document.activeElement.className,
            globalSearchVisible: getComputedStyle(document.querySelector('#searchPanel')).display !== 'none',
          };
          document.querySelector('#searchToggleBtn').click();
          document.querySelector('#req-tab-query').click();
          const button = document.querySelector('#req-query > .copy-actions .copy-btn');
          button.focus();
          button.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true }));
          const fromQuery = {
            focused: document.activeElement.className,
            globalSearchVisible: getComputedStyle(document.querySelector('#searchPanel')).display !== 'none',
          };
          document.querySelector('#searchToggleBtn').click();
          return { fromHeaders, fromQuery };
        })()`,
      );
      expect(shortcut).toEqual({
        fromHeaders: { focused: 'search-keyword-input', globalSearchVisible: true },
        fromQuery: { focused: 'search-keyword-input', globalSearchVisible: true },
      });

      // The pane where the row-end control matters most had none at all: the
      // items pass a prebuilt node, and a node-valued row has to state its
      // copy. Beside the value, never inside it, and one tab stop for the lot.
      expect(measured.copyControls).toBe(6);
      expect(measured.copyIsValuesSibling).toBe(true);
      expect(measured.copyInsideValues).toBe(0);
      expect(measured.copyTabStops).toBe(1);
      expect(measured.nestedCopyControls).toBe(0);

      // searchParams already decoded the value, so this parameter IS a URL:
      // it reads as one, in one block, and a drag over the cell carries the
      // address and nothing else.
      expect(measured.addressText).toBe('https://auth.example.test/callback?code=9');
      expect(measured.addressNames).toEqual(['code']);
      expect(measured.addressBlocks).toBe(0);
      expect(measured.redirectSelected).toBe('https://auth.example.test/callback?code=9');

      // The nested pairs start collapsed, the value's own text is unchanged,
      // and the summary is chrome: a drag over the cell must not pick it up.
      expect(measured.utmText).toBe(
        'utm_source=news&utm_id=77&cid=abc3 paramsutm_sourcenewsutm_id77cidabc',
      );
      expect(measured.utmSelected).toBe('utm_source=news&utm_id=77&cid=abc');
      expect(measured.summaryText).toBe('3 params');
      expect(measured.summarySelect).toBe('none');
      expect(measured.detailsOpen).toBe(false);
      expect(measured.nestedBoxes).toBe(0);
      expect(measured.plainNested).toBe(0);
      expect(measured.tokenNested).toBe(0);

      // A comma list may break after each comma, and the breaks add nothing to
      // the text: a <wbr> count would move with the font, the concatenation
      // cannot.
      expect(measured.tagsText).toBe('alpha,beta,gamma,delta');
      expect(measured.tagsCommaBreaks).toBe(true);
      expect(measured.tagsWbr).toBe(3);

      const opened = await evaluate(
        cdp,
        `(() => {
          document.querySelector('#req-query .kv-nested-summary').click();
          const nested = document.querySelector('#req-query .kv-nested');
          return {
            open: document.querySelector('#req-query .kv-nested-details').open,
            boxes: nested.getClientRects().length,
            keys: Array.from(nested.querySelectorAll(':scope > .key')).map((key) => key.textContent),
            values: Array.from(nested.querySelectorAll(':scope > .val')).map((val) => val.textContent),
          };
        })()`,
      );
      // Decoded once more than the pane's own values: the pairs inside the
      // value carry their own layer of encoding.
      expect(opened.open).toBe(true);
      expect(opened.boxes).toBeGreaterThan(0);
      expect(opened.keys).toEqual(['utm_source', 'utm_id', 'cid']);
      expect(opened.values).toEqual(['news', '77', 'abc']);

      // The copy reads the captured URL through the sanitizer. Not the decoded
      // text on screen: the sanitized payload redacts every query value, so
      // neither the decoded redirect nor the decoded space may appear in it.
      const copied = await evaluate(
        cdp,
        `(async () => {${WAIT_FOR_IN_PAGE}
          const before = globalThis.__networkPlusCopied.length;
          document.querySelector('#req-query > .copy-actions .copy-btn').click();
          await waitFor(() => globalThis.__networkPlusCopied.length > before, 100);
          return { text: globalThis.__networkPlusCopied.slice(-1)[0], toast: document.querySelector('#copyToast').textContent };
        })()`,
        true,
      );
      expect(copied.toast).toBe('Copied sanitized URL');
      expect(copied.text).toBe(
        'https://track.example.test/collect?redirect=%5BREDACTED%5D&utm=%5BREDACTED%5D&deep=%5BREDACTED%5D&tags=%5BREDACTED%5D&plain=%5BREDACTED%5D&token=%5BREDACTED%5D',
      );
      expect(copied.text).not.toContain('auth.example.test');
      expect(copied.text).not.toContain('hello');
      expect(copied.text).not.toContain('utm_source');

      // Full URL copy still requires its one-time warning; cancelling cannot
      // leak a value, and confirming returns the exact captured URL and focus.
      const fullCopy = await evaluate(
        cdp,
        `(async () => {${WAIT_FOR_IN_PAGE}
          const button = document.querySelector('#req-query > .copy-actions .copy-btn:last-child');
          const dialog = document.querySelector('#dataSafetyDialog');
          const before = globalThis.__networkPlusCopied.length;
          button.click();
          const warningVisible = dialog.open && !document.querySelector('#dataSafetyWarning').hidden;
          document.querySelector('#dataSafetyCancelBtn').click();
          await waitFor(() => !dialog.open && document.activeElement === button, 200);
          const cancelledCopies = globalThis.__networkPlusCopied.length - before;
          button.click();
          const reopened = dialog.open;
          document.querySelector('#dataSafetyConfirmBtn').click();
          await waitFor(() => globalThis.__networkPlusCopied.length > before, 300);
          await waitFor(() => document.activeElement === button, 200);
          return {
            warningVisible,
            cancelledCopies,
            reopened,
            confirmedCopies: globalThis.__networkPlusCopied.length - before,
            copied: globalThis.__networkPlusCopied.slice(-1)[0],
            focusReturned: document.activeElement === button,
          };
        })()`,
        true,
      );
      expect(fullCopy).toEqual({
        warningVisible: true,
        cancelledCopies: 0,
        reopened: true,
        confirmedCopies: 1,
        copied: QUERY_PANE_URL,
        focusReturned: true,
      });

      // And the row-end control on this pane passes the very same gate: every
      // Query value leaves as the redaction marker, whatever the cell renders.
      const rowCopies = await evaluate(
        cdp,
        `(async () => {${WAIT_FOR_IN_PAGE}
          const grid = document.querySelector('#req-query > .kv');
          const rows = [];
          for (const key of Array.from(grid.querySelectorAll(':scope > .key'))) {
            const button = key.nextElementSibling.nextElementSibling;
            const before = globalThis.__networkPlusCopied.length;
            button.click();
            await waitFor(() => globalThis.__networkPlusCopied.length > before, 300);
            rows.push([key.textContent, globalThis.__networkPlusCopied.slice(-1)[0]]);
          }
          return { rows, toast: document.querySelector('#copyToast').textContent };
        })()`,
        true,
      );
      expect(rowCopies.rows).toEqual([
        ['redirect', '[REDACTED]'],
        ['utm', '[REDACTED]'],
        ['deep', '[REDACTED]'],
        ['tags', '[REDACTED]'],
        ['plain', '[REDACTED]'],
        ['token', '[REDACTED]'],
      ]);
      expect(rowCopies.toast).toBe('Copied masked value');

      // The nested comma list breaks after its commas, like every other Query
      // value. Stated as a property of the rendered line — where a line ends
      // moves with the font, so a wrap point may never be a pinned number, and
      // a <wbr> count would have passed while the visible break was still
      // 'kw' / '9,kw10'. Swept across widths and under a face two sizes larger
      // than any local one; the sweep also has to prove it wrapped at all.
      await evaluate(
        cdp,
        `(() => {
          document.querySelectorAll('#req-query .kv-nested-details').forEach((details) => {
            details.open = true;
          });
          return true;
        })()`,
      );
      let wrappedSomewhere = false;
      for (const oversized of [false, true]) {
        if (oversized) {
          await evaluate(
            cdp,
            `(() => {
              const style = document.createElement('style');
              style.id = 'oversizedNestedProbe';
              style.textContent = '.kv,.kv .key,.kv .val{font-size:22px !important;line-height:28px !important}';
              document.head.appendChild(style);
            })()`,
          );
        }
        for (const width of [400, 460, 520, 640, 760]) {
          await evaluate(cdp, `document.querySelector('#details').style.flexBasis = '${width}px'`);
          await settleLayout(cdp);
          const wrap = await evaluate(
            cdp,
            `(() => {${FIRST_LINE_IN_PAGE}
              const nested = Array.from(document.querySelectorAll('#req-query .kv-nested'))
                .map((grid) => Array.from(grid.querySelectorAll(':scope > .key')).find((key) => key.textContent === 'kw'))
                .find(Boolean);
              const value = nested.nextElementSibling;
              return { whole: value.textContent, firstLine: firstRenderedLine(value) };
            })()`,
          );
          const at = (oversized ? 'oversized ' : '') + width + 'px';
          expect([at, wrap.whole]).toEqual([at, QUERY_PANE_KEYWORDS]);
          if (wrap.firstLine !== wrap.whole) {
            wrappedSomewhere = true;
            expect([at, wrap.firstLine.slice(-1)]).toEqual([at, ',']);
          }
        }
        if (oversized) await evaluate(cdp, "document.querySelector('#oversizedNestedProbe').remove()");
      }
      expect(wrappedSomewhere).toBe(true);
      await evaluate(cdp, "document.querySelector('#details').style.flexBasis = ''");
      await settleLayout(cdp);

      // Standalone Query copy controls remain visible and do not overflow
      // at any pane width in either language, without the former sticky bar.
      for (const language of ['en', 'ja']) {
        if (language !== 'en') {
          await reloadInLanguage(page, language);
          await waitForLiveNetworkListener(cdp);
          expect(await evaluate(cdp, QUERY_PANE_INJECT, true)).toBeGreaterThan(0);
          await settleLayout(cdp);
        }
        for (const width of [400, 460, 520, 600, 700, 820, 900]) {
          await evaluate(cdp, `document.querySelector('#details').style.flexBasis = '${width}px'`);
          await settleLayout(cdp);
          const fit = await evaluate(cdp, QUERY_PANE_COPY_FIT_MEASURE);
          const at = language + '@' + width;
          expect([at, fit.copyOverflow <= 0]).toEqual([at, true]);
          expect([at, fit.copyButtonsVisible]).toEqual([at, true]);
          expect([at, fit.paneOverflow <= 0]).toEqual([at, true]);
          expect([at, fit.gridOverflow <= 0]).toEqual([at, true]);
        }
        await evaluate(cdp, "document.querySelector('#details').style.flexBasis = ''");
      }
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS * 2,
);

// The header must never assert a URL the request did not have. This is stated
// as a property over the whole matrix rather than as a spot check, because
// three rounds of spot fixes each repaired one branch of the fit and broke
// another: at the 440px pane the ad-tech row painted
// "GET securepubads.example.test/final-segment.js" with an unclipped host and
// no ellipsis anywhere — a plausible URL the request never made.
//
// The invariant: what the header renders (method + host + path + query chip)
// either IS the request's own "METHOD host/pathname?N", or it carries at
// least one visible truncation marker — a '…' in the path text, or a CSS
// ellipsis on an element whose scrollWidth exceeds its clientWidth. There is
// no third case. The query chip is a COUNT, not query text, so it cannot lie
// about a query; that it stays a count is pinned here in the same pass.
const DETAILS_TITLE_PANE_WIDTHS = [400, 440, 538, 700, 900, 1280, 1920];
const DETAILS_TITLE_LANGUAGES = ['en', 'ja'];
const DETAILS_TITLE_INVARIANT_MEASURE = `(() => {
  const title = document.querySelector('#detailsTitle');
  const badge = title.querySelector('.details-title-method');
  const hostEl = title.querySelector('.details-title-host');
  const pathEl = title.querySelector('.details-title-path');
  const queryEl = title.querySelector('.details-title-query');
  const operationEl = title.querySelector('.details-title-operation');
  // A box whose text is wider than the room it has, while its own
  // text-overflow paints an ellipsis: that mark is what the reader sees in
  // place of the rest. Both widths are read fractionally — scrollWidth and
  // clientWidth are integers, so a sub-pixel clip rounded to "it all fits"
  // and the invariant read a truncated row as an exact one.
  const contentWidth = (el) => {
    const style = getComputedStyle(el);
    return (
      el.getBoundingClientRect().width -
      parseFloat(style.paddingLeft) -
      parseFloat(style.paddingRight) -
      parseFloat(style.borderLeftWidth) -
      parseFloat(style.borderRightWidth)
    );
  };
  const textWidth = (el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getBoundingClientRect().width;
  };
  const ellipsised = (el) =>
    !!el && textWidth(el) > contentWidth(el) + 0.05 && getComputedStyle(el).textOverflow === 'ellipsis';
  return {
    paneWidth: Math.round(document.querySelector('#details').getBoundingClientRect().width),
    method: badge ? badge.textContent : '',
    host: hostEl ? hostEl.textContent : '',
    path: pathEl ? pathEl.textContent : '',
    queryChip: queryEl ? queryEl.textContent : '',
    hostEllipsised: ellipsised(hostEl),
    pathEllipsised: ellipsised(pathEl),
    titleOverflows: title.scrollWidth > title.clientWidth,
    operationHidden: operationEl ? operationEl.hidden : null,
  };
})()`;

// The fixtures span every shape the fit has a branch for: a long multi-segment
// path, a long host beside a short path and an operation, a URL that fits
// whole at every width, a bare root path, and one unsplittable segment that
// is longer than the whole row.
const DETAILS_TITLE_FIXTURES = [
  {
    label: 'ad-tech',
    method: 'GET',
    host: 'securepubads.example.test',
    pathname: '/gampad/ads/deep/nested/segments/for/ellipsis/final-segment.js',
    queryCount: 31,
  },
  {
    label: 'graphql',
    method: 'POST',
    host: 'api.deep-nested-graphql-host.example.test',
    pathname: '/v1/graphql/gateway/edge',
    queryCount: 0,
  },
  { label: 'short', method: 'GET', host: 's.test', pathname: '/a', queryCount: 0 },
  { label: 'root', method: 'HEAD', host: 'api.example.test', pathname: '/', queryCount: 0 },
  {
    label: 'one-segment',
    method: 'GET',
    host: 'cdn.example.test',
    pathname: '/a-single-unsplittable-segment-longer-than-the-whole-header-row.min.js',
    queryCount: 2,
  },
];

const DETAILS_TITLE_FIXTURE_INJECT = `(async () => {
  const settle = () =>
    new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 60))));
  const fixtures = ${JSON.stringify(DETAILS_TITLE_FIXTURES)};
  fixtures.forEach((fixture, index) => {
    const query = fixture.queryCount
      ? '?' + Array.from({ length: fixture.queryCount }, (_u, i) => 'p' + i + '=' + 'v'.repeat(30) + i).join('&')
      : '';
    const isGraphql = fixture.label === 'graphql';
    globalThis.__networkPlusLiveListener({
      startedDateTime: new Date(1704067200000 + index * 1000).toISOString(),
      time: 40 + index,
      request: {
        method: fixture.method,
        url: 'https://' + fixture.host + fixture.pathname + query,
        httpVersion: 'HTTP/2',
        headers: isGraphql ? [{ name: 'Content-Type', value: 'application/json' }] : [],
        postData: isGraphql
          ? {
              mimeType: 'application/json',
              text: JSON.stringify({ query: 'query ViewerProfileWithEverything { viewer { fullName } }' }),
            }
          : undefined,
      },
      response: {
        status: 200,
        statusText: 'OK',
        httpVersion: 'HTTP/2',
        headers: [{ name: 'content-type', value: 'text/plain' }],
        content: { size: 9, mimeType: 'text/plain' },
      },
      getContent(callback) {
        callback('', '');
      },
    });
  });
  await settle();
  return document.querySelectorAll('#tbody tr[data-row-id]').length;
})()`;

// Two requests whose header values are the shapes this pane has to structure:
// a live token, an expired one, a Cookie header of fourteen pairs, and a CSP
// list. The expiry offsets carry a 30-second margin so the two-unit reading is
// the same at the start of the test and at the end of it.
const HEADER_STRUCTURE_INJECT = `(async () => {
  const settle = () =>
    new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 60))));
  const b64url = (value) => btoa(JSON.stringify(value)).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
  const makeToken = (payload) => b64url({ alg: 'HS256', typ: 'JWT' }) + '.' + b64url(payload) + '.sig-Az_09';
  const nowSeconds = Math.floor(Date.now() / 1000);
  const liveToken = makeToken({ sub: 'user-1', exp: nowSeconds + 2 * 3600 + 14 * 60 + 30 });
  const expiredToken = makeToken({ sub: 'user-1', exp: nowSeconds - 3 * 86400 - 30 });
  const cookie = Array.from({ length: 14 }, (_unused, index) => 'c' + index + '=' + 'x'.repeat(30) + index).join('; ');
  const csp =
    "default-src 'self'; script-src 'self' https://cdn.example.test; img-src 'self' data:; frame-ancestors 'none'";
  const entries = [
    {
      request: {
        method: 'GET',
        url: 'https://api.example.test/v1/profile',
        headers: [
          { name: 'Accept', value: 'application/json' },
          { name: 'Authorization', value: 'Bearer ' + liveToken },
          // The SAME token, echoed in a second header. The finder dedupes
          // across a header list; running it once per header threw that away
          // and decoded the token twice, under two rows.
          { name: 'X-Amz-Security-Token', value: liveToken },
          { name: 'Cookie', value: cookie },
          { name: 'Content-Type', value: 'application/json' },
        ],
      },
      response: {
        status: 200,
        statusText: 'OK',
        headers: [
          { name: 'content-type', value: 'application/json' },
          { name: 'content-security-policy', value: csp },
        ],
      },
    },
    {
      request: {
        method: 'GET',
        url: 'https://api.example.test/v1/stale',
        headers: [{ name: 'Authorization', value: 'Bearer ' + expiredToken }],
      },
      response: { status: 401, statusText: 'Unauthorized', headers: [{ name: 'content-type', value: 'application/json' }] },
    },
  ];
  entries.forEach((entry, index) => {
    globalThis.__networkPlusLiveListener({
      startedDateTime: new Date(1704067200000 + index * 1000).toISOString(),
      time: 40 + index,
      request: { ...entry.request, httpVersion: 'HTTP/2' },
      response: { ...entry.response, httpVersion: 'HTTP/2', content: { size: 9, mimeType: 'application/json' } },
      getContent(callback) {
        callback('', '');
      },
    });
  });
  await settle();
  return {
    rows: document.querySelectorAll('#tbody tr[data-row-id]').length,
    liveToken,
    expiredToken,
    cookie,
    cookieCount: 14,
    csp,
  };
})()`;

const HEADER_STRUCTURE_MEASURE = `(() => {
  const keyed = (paneId) =>
    Object.fromEntries(Array.from(document.querySelectorAll(paneId + ' .kv .key')).map((key) => [key.textContent, key]));
  const req = keyed('#req-headers');
  const authKey = req.Authorization;
  const authVal = authKey.nextElementSibling;
  const segments = Array.from(authVal.querySelectorAll('.jwt-seg'));
  const chip = authVal.querySelector('.jwt-chip');
  const cookieVal = req.Cookie.nextElementSibling;
  const cookieButton = cookieVal.querySelector('.kv-cookie-open-btn');
  const cookieText = cookieVal.querySelector('.val-text');
  const cookieToggle = cookieVal.querySelector('.val-clamp-toggle');
  // The control is a grid item of its own now, so it is the value's next
  // sibling and the sub-row follows it.
  const copyButton = authVal.nextElementSibling;
  const subRow = copyButton.nextElementSibling;
  const selection = window.getSelection();
  selection.removeAllRanges();
  const range = document.createRange();
  range.selectNodeContents(authVal);
  selection.addRange(range);
  const selected = selection.toString();
  selection.removeAllRanges();
  return {
    segmentClasses: segments.map((el) => el.className),
    segmentText: segments.map((el) => el.textContent).join('.'),
    segmentColors: segments.map((el) => getComputedStyle(el).color),
    distinctSegmentColors: new Set(segments.map((el) => getComputedStyle(el).color)).size,
    // What the three segments look like with the colour taken away. The tints
    // differ in hue and barely in luminance — measured 1.09, 1.25 and 1.14
    // against each other in dark and 1.20, 1.07 and 1.12 in light — so a
    // reader who cannot separate those hues had one undivided run.
    segmentWeights: segments.map((el) => getComputedStyle(el).fontWeight),
    segmentDecorations: segments.map((el) => getComputedStyle(el).textDecorationLine),
    distinctSegmentShapes: new Set(
      segments.map((el) => {
        const style = getComputedStyle(el);
        return [style.fontWeight, style.textDecorationLine, style.fontStyle].join('|');
      }),
    ).size,
    // .kv .key is painted with --text-muted, so it is the muted tint itself.
    mutedColor: getComputedStyle(authKey).color,
    dotBreaks: authVal.querySelectorAll('wbr').length,
    chipText: chip ? chip.textContent : null,
    chipExpired: chip ? chip.classList.contains('jwt-chip--expired') : null,
    chipUserSelect: chip ? getComputedStyle(chip).userSelect : null,
    contentTypeHasChip: req['Content-Type'].nextElementSibling.querySelector('.jwt-chip') !== null,
    acceptHasChip: req.Accept.nextElementSibling.querySelector('.jwt-chip') !== null,
    selected,
    valueIsKeysSibling: authKey.nextElementSibling.classList.contains('val'),
    subRowClass: subRow ? subRow.className : null,
    subRowStart: subRow ? getComputedStyle(subRow).gridColumnStart : null,
    subRowEnd: subRow ? getComputedStyle(subRow).gridColumnEnd : null,
    subRowOpen: subRow ? subRow.querySelector('details.jwt-details').open : null,
    subRowSummary: subRow ? subRow.querySelector('details.jwt-details summary').textContent : null,
    jwtSectionsOutsideSubRows: Array.from(document.querySelectorAll('#req-headers .jwt-section')).filter(
      (section) => !section.parentElement.classList.contains('kv-subrow'),
    ).length,
    cookieButtonText: cookieButton ? cookieButton.textContent : null,
    // A drag across the Cookie cell: the header value, and none of the count
    // line's words. It was the only new in-cell chrome that was selectable.
    cookieSelected: (() => {
      const range = document.createRange();
      range.selectNodeContents(cookieVal);
      selection.removeAllRanges();
      selection.addRange(range);
      const text = selection.toString();
      selection.removeAllRanges();
      return text;
    })(),
    cookieSummarySelect: getComputedStyle(cookieVal.querySelector('.kv-cookie-summary')).userSelect,
    cookieOpenSelect: getComputedStyle(cookieButton).userSelect,
    // One decoded section for a token echoed in two headers, filed under the
    // first header that carried it.
    jwtSections: document.querySelectorAll('#req-headers .jwt-section').length,
    jwtSummaries: Array.from(document.querySelectorAll('#req-headers details.jwt-details summary')).map(
      (el) => el.textContent,
    ),
    echoHasSubRow: (() => {
      const echo = req['X-Amz-Security-Token'];
      const after = echo.nextElementSibling.nextElementSibling;
      return !!(after && after.classList.contains('kv-subrow'));
    })(),
    echoHasChip: req['X-Amz-Security-Token'].nextElementSibling.querySelector('.jwt-chip') !== null,
    cookieRawLength: cookieText ? cookieText.textContent.length : null,
    cookieRawClamped: cookieText ? cookieText.classList.contains('val--clamped') : null,
    cookieToggleLabel: cookieToggle ? cookieToggle.textContent : null,
    cookieTogglePrevious: cookieToggle ? cookieToggle.previousElementSibling.className : null,
    copyClass: copyButton ? copyButton.className : null,
    copyLabel: copyButton ? copyButton.textContent : null,
    copyAria: copyButton ? copyButton.getAttribute('aria-label') : null,
    copyOpacity: copyButton ? getComputedStyle(copyButton).opacity : null,
    copyUserSelect: copyButton ? getComputedStyle(copyButton).userSelect : null,
    // No control lives inside a value cell any more: the row reserves a track
    // for it, so it can occlude no character of the value it copies.
    copyInsideValues: document.querySelectorAll('#req-headers .kv > .val .kv-copy-btn').length,
    // One tab stop per grid, not one per row: eleven rows used to cost eleven
    // Tab presses to walk past. The arrows move between the controls instead.
    headerGridCopyCount: authVal.parentElement.querySelectorAll(':scope > .kv-copy-btn').length,
    headerGridTabStops: Array.from(authVal.parentElement.querySelectorAll(':scope > .kv-copy-btn')).filter(
      (button) => button.tabIndex === 0,
    ).length,
    headerGridReachable: Array.from(authVal.parentElement.querySelectorAll(':scope > .kv-copy-btn')).every(
      (button) => button.tabIndex === 0 || button.tabIndex === -1,
    ),
    // The URL row's cell is a prebuilt breakdown, so it keeps no Copy control:
    // the pane title owns Copy URL and a drag over the row stays the address.
    urlValueCopyButtons: (() => {
      const urlVal = document.querySelector('#req-headers .url-breakdown').closest('.val');
      const next = urlVal.nextElementSibling;
      return next && next.classList.contains('kv-copy-btn') ? 1 : 0;
    })(),
  };
})()`;

// Fit, stated as properties rather than as pixel counts: nothing overflows its
// cell or its pane, and the two controls that sit at the value's end stay
// inside it. Both survive a font two sizes larger than any local face.
const HEADER_STRUCTURE_FIT_MEASURE = `(() => {
  const overflow = (el) => Math.round(el.scrollWidth - el.clientWidth);
  const within = (child, parent) =>
    Math.round(child.getBoundingClientRect().right) <= Math.round(parent.getBoundingClientRect().right) + 1;
  const find = (paneId, name) =>
    Array.from(document.querySelectorAll(paneId + ' .kv .key')).find((key) => key.textContent === name);
  const authVal = find('#req-headers', 'Authorization').nextElementSibling;
  const cookieVal = find('#req-headers', 'Cookie').nextElementSibling;
  const cspVal = find('#res-headers', 'content-security-policy').nextElementSibling;
  const chip = authVal.querySelector('.jwt-chip');
  const copyButton = authVal.nextElementSibling;
  // The control's box against every line box of the value it copies. This is
  // the property the third grid track exists for: absolutely positioned inside
  // the cell, the control painted over the tail of the first line — the very
  // characters the reader was about to copy.
  const overlapsValueText = (() => {
    const control = copyButton.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(authVal);
    return Array.from(range.getClientRects()).some(
      (rect) =>
        rect.width > 0 &&
        rect.right > control.left + 0.5 &&
        rect.left < control.right - 0.5 &&
        rect.bottom > control.top + 0.5 &&
        rect.top < control.bottom - 0.5,
    );
  })();
  return {
    requestPaneOverflow: overflow(document.querySelector('#req-headers')),
    responsePaneOverflow: overflow(document.querySelector('#res-headers')),
    authValueOverflow: overflow(authVal),
    cookieValueOverflow: overflow(cookieVal),
    cspValueOverflow: overflow(cspVal),
    chipInsideValue: within(chip, authVal),
    copyOverlapsValueText: overlapsValueText,
    copyInsidePane: within(copyButton, document.querySelector('#req-headers')),
    cookieButtonInsideValue: within(cookieVal.querySelector('.kv-cookie-open-btn'), cookieVal),
    // A CSP wraps at the spaces that follow every '; ' rather than clipping:
    // taller than a single line, and never wider than the cell it sits in.
    cspWrapped: Math.round(cspVal.getBoundingClientRect().height) > 24,
    cspCarriesLastDirective: cspVal.textContent.indexOf("frame-ancestors 'none'") !== -1,
  };
})()`;

browserTest(
  'header values carry a token in three tinted segments, a Cookie count, and a per-row copy that masks',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      width: 1280,
      height: 800,
      initScript: LIVE_CAPTURE_INIT_SCRIPT + CLIPBOARD_CAPTURE_INIT_SCRIPT,
    });
    const { cdp } = page;
    try {
      await waitForLiveNetworkListener(cdp);
      const injected = await evaluate(cdp, HEADER_STRUCTURE_INJECT, true);
      expect(injected.rows).toBe(2);
      await evaluate(
        cdp,
        `(() => {
          document.querySelector('#tbody tr[data-row-id="1"]').click();
          document.querySelector('#req-tab-headers').click();
        })()`,
      );
      await settleLayout(cdp);
      const measured = await evaluate(cdp, HEADER_STRUCTURE_MEASURE);

      // (a) Three segments, tinted apart, with a break opportunity after each
      // '.'. The concatenation is the assertion that matters: spans and <wbr>
      // add nothing, so the value on screen is still the value the row holds.
      expect(measured.segmentClasses).toEqual([
        'jwt-seg jwt-seg--header',
        'jwt-seg jwt-seg--payload',
        'jwt-seg jwt-seg--signature',
      ]);
      expect(measured.segmentText).toBe(injected.liveToken);
      expect(measured.distinctSegmentColors).toBe(3);
      expect(measured.segmentColors[2]).toBe(measured.mutedColor);
      expect(measured.dotBreaks).toBe(2);
      // The tints are not the only cue: the three segments differ from one
      // another with the colour taken away too, so the structure still reads
      // for someone who cannot separate those hues. Weights and decorations,
      // never a width — a bold run is wider on some faces and not on others.
      expect(measured.distinctSegmentShapes).toBe(3);
      expect(measured.segmentWeights).toEqual(['700', '400', '400']);
      expect(measured.segmentDecorations).toEqual(['none', 'none', 'underline']);
      // A drag across the cell carries the header value and nothing else: not
      // the chip beside it, not the word "Copy", and with no newline in it.
      expect(measured.selected).toBe('Bearer ' + injected.liveToken);
      expect(measured.selected).not.toContain('\n');
      expect(measured.chipUserSelect).toBe('none');
      expect(measured.copyUserSelect).toBe('none');

      // (b) The chip states the one fact the reader wants, and appears only
      // where a token with an exp claim really is.
      expect(measured.chipText).toBe('JWT · expires in 2h 14m');
      expect(measured.chipExpired).toBe(false);
      expect(measured.contentTypeHasChip).toBe(false);
      expect(measured.acceptHasChip).toBe(false);

      // (c) The decoded section is filed under the row that carries the token,
      // across both columns, collapsed — and the value cell is still the key's
      // next element sibling, which every pane probe depends on.
      expect(measured.valueIsKeysSibling).toBe(true);
      expect(measured.subRowClass).toBe('kv-subrow');
      expect(measured.subRowStart).toBe('1');
      expect(measured.subRowEnd).toBe('-1');
      expect(measured.subRowOpen).toBe(false);
      expect(measured.subRowSummary.startsWith('JWT in Authorization')).toBe(true);
      expect(measured.jwtSectionsOutsideSubRows).toBe(0);
      // The same token echoed in a second header decodes ONCE. The finder
      // dedupes across a header list, and calling it once per header rebuilt
      // that set each time: the token was decoded twice and spent two of the
      // findings budget. The echoing row keeps its chip — that is a reading of
      // its own value, not a second copy of the decoded section.
      expect(measured.jwtSections).toBe(1);
      expect(measured.jwtSummaries).toEqual([measured.subRowSummary]);
      expect(measured.echoHasSubRow).toBe(false);
      expect(measured.echoHasChip).toBe(true);

      // (d) The Cookie header leads with its count; the raw header is still
      // there in full, clamped rather than removed, with the Tier 2 toggle
      // adjacent to the text it clamps.
      expect(measured.cookieButtonText).toBe('14 cookies — open Cookies');
      expect(measured.cookieRawLength).toBe(injected.cookie.length);
      expect(measured.cookieRawClamped).toBe(true);
      expect(measured.cookieToggleLabel).toBe(
        'Show all (' + injected.cookie.length.toLocaleString('en-US') + ' chars)',
      );
      expect(measured.cookieTogglePrevious).toBe('val-text val--clamped');
      // And a drag across that cell carries the header value alone: the count
      // line was the only new in-cell chrome that a selection picked up.
      expect(measured.cookieSelected).toBe(injected.cookie);
      expect(measured.cookieSummarySelect).toBe('none');
      expect(measured.cookieOpenSelect).toBe('none');

      // The row-end copy control: present, labelled, named for its row, out of
      // sight until it is wanted, and beside the value rather than inside it.
      expect(measured.copyClass).toBe('link-btn kv-copy-btn');
      expect(measured.copyLabel).toBe('Copy');
      expect(measured.copyAria).toBe('Copy the Authorization value');
      expect(measured.copyOpacity).toBe('0');
      expect(measured.copyInsideValues).toBe(0);
      expect(measured.urlValueCopyButtons).toBe(0);
      // Five header rows, five controls, and ONE tab stop between them: the
      // rest are reachable through the arrows, not through Tab.
      expect(measured.headerGridCopyCount).toBe(5);
      expect(measured.headerGridTabStops).toBe(1);
      expect(measured.headerGridReachable).toBe(true);

      // Revealing it moves nothing: the row keeps its height and its position,
      // because the track it sits in is reserved whether it is visible or not.
      // And the arrows walk the rest of the controls from the one tab stop.
      const focused = await evaluate(
        cdp,
        `(() => {
          const key = Array.from(document.querySelectorAll('#req-headers .kv .key')).find(
            (candidate) => candidate.textContent === 'Authorization',
          );
          const val = key.nextElementSibling;
          const button = val.nextElementSibling;
          const grid = key.parentElement;
          const controls = Array.from(grid.querySelectorAll(':scope > .kv-copy-btn'));
          const box = () => ({
            grid: Math.round(grid.getBoundingClientRect().height),
            keyTop: Math.round(key.getBoundingClientRect().top),
            valWidth: Math.round(val.getBoundingClientRect().width),
          });
          const before = box();
          button.focus();
          const after = box();
          const revealedOpacity = getComputedStyle(button).opacity;
          const focusedIsButton = document.activeElement === button;
          // Focusing it makes it the grid's tab stop, and ArrowDown hands the
          // stop to the next one instead of adding a second.
          const tabStopsWhileFocused = controls.filter((control) => control.tabIndex === 0).length;
          button.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
          const movedTo = controls.indexOf(document.activeElement);
          const tabStopsAfterArrow = controls.filter((control) => control.tabIndex === 0).length;
          return {
            before,
            after,
            focusedIsButton,
            revealedOpacity,
            focusedIndex: controls.indexOf(button),
            tabStopsWhileFocused,
            movedTo,
            tabStopsAfterArrow,
            activeIsTabStop: document.activeElement.tabIndex === 0,
          };
        })()`,
      );
      expect(focused.focusedIsButton).toBe(true);
      expect(focused.revealedOpacity).toBe('1');
      expect(focused.after).toEqual(focused.before);
      expect(focused.tabStopsWhileFocused).toBe(1);
      expect(focused.movedTo).toBe(focused.focusedIndex + 1);
      expect(focused.tabStopsAfterArrow).toBe(1);
      expect(focused.activeIsTabStop).toBe(true);

      // The copy goes through the sensitivity gate, not through the text on
      // screen: an Authorization value leaves as the redaction marker.
      const maskedCopy = await evaluate(
        cdp,
        `(async () => {${WAIT_FOR_IN_PAGE}
          const before = globalThis.__networkPlusCopied.length;
          Array.from(document.querySelectorAll('#req-headers .kv .key'))
            .find((key) => key.textContent === 'Authorization')
            .nextElementSibling.nextElementSibling.click();
          await waitFor(() => globalThis.__networkPlusCopied.length > before, 200);
          return {
            text: globalThis.__networkPlusCopied.slice(-1)[0],
            toast: document.querySelector('#copyToast').textContent,
          };
        })()`,
        true,
      );
      expect(maskedCopy.text).toBe('[REDACTED]');
      expect(maskedCopy.text).not.toContain(injected.liveToken);
      expect(maskedCopy.toast).toBe('Copied masked value');

      const plainCopy = await evaluate(
        cdp,
        `(async () => {${WAIT_FOR_IN_PAGE}
          const before = globalThis.__networkPlusCopied.length;
          Array.from(document.querySelectorAll('#req-headers .kv .key'))
            .find((key) => key.textContent === 'Content-Type')
            .nextElementSibling.nextElementSibling.click();
          await waitFor(() => globalThis.__networkPlusCopied.length > before, 200);
          return {
            text: globalThis.__networkPlusCopied.slice(-1)[0],
            toast: document.querySelector('#copyToast').textContent,
          };
        })()`,
        true,
      );
      expect(plainCopy.text).toBe('application/json');
      expect(plainCopy.toast).toBe('Copied value');

      // The count in the header row and the rows in the tab it opens are the
      // same number, because they are the same reading of the same string.
      const opened = await evaluate(
        cdp,
        `(() => {
          document.querySelector('#req-headers .kv-cookie-open-btn').click();
          const pane = document.querySelector('#req-cookies');
          return {
            active: pane.classList.contains('active'),
            hidden: pane.hidden,
            tabSelected: document.querySelector('#req-tab-cookies').getAttribute('aria-selected'),
            focusedTab: document.activeElement ? document.activeElement.id : '',
            rows: pane.querySelectorAll('.cookie-table tbody > tr').length,
          };
        })()`,
      );
      // The chip remains readable and both populated Request tabs have no
      // pane-search controls; neither the summary nor decoded JWT rows are
      // silently turned into search hits.
      const headerTabs = await evaluate(
        cdp,
        `(() => ({
            chipShowsIt: document.querySelector('#req-headers .jwt-chip').textContent.indexOf('14m') !== -1,
            headersBars: document.querySelectorAll('#req-headers .pane-search-bar').length,
            cookiesBars: document.querySelectorAll('#req-cookies .pane-search-bar').length,
            headersHits: document.querySelectorAll('#req-headers mark.pane-search-hit').length,
          }))()`,
      );
      expect(headerTabs).toEqual({ chipShowsIt: true, headersBars: 0, cookiesBars: 0, headersHits: 0 });

      expect(opened).toEqual({
        active: true,
        hidden: false,
        tabSelected: 'true',
        focusedTab: 'req-tab-cookies',
        rows: injected.cookieCount,
      });
      await evaluate(cdp, "document.querySelector('#req-tab-headers').click()");
      await settleLayout(cdp);

      // An expired token says so, in the danger tint the decoded summary uses.
      await evaluate(cdp, "document.querySelector('#tbody tr[data-row-id=\"2\"]').click()");
      await settleLayout(cdp);
      const expired = await evaluate(
        cdp,
        `(() => {
          const probe = document.createElement('span');
          probe.style.color = 'var(--status-5xx-text)';
          document.body.appendChild(probe);
          const danger = getComputedStyle(probe).color;
          probe.remove();
          const chip = document.querySelector('#req-headers .jwt-chip');
          return {
            text: chip.textContent,
            expired: chip.classList.contains('jwt-chip--expired'),
            matchesDangerTint: getComputedStyle(chip).color === danger,
          };
        })()`,
      );
      expect(expired).toEqual({ text: 'JWT · expired 3d ago', expired: true, matchesDangerTint: true });

      await evaluate(cdp, "document.querySelector('#tbody tr[data-row-id=\"1\"]').click()");
      await settleLayout(cdp);

      // Nothing here may depend on a measured text width. Over a sweep of pane
      // widths, and again with a face two sizes larger than any local one, the
      // chip and the copy control stay inside their cell, no value and no pane
      // overflows, and the CSP list wraps at its spaces instead of clipping.
      for (const oversized of [false, true]) {
        if (oversized) {
          await evaluate(
            cdp,
            `(() => {
              const style = document.createElement('style');
              style.id = 'oversizedFontProbe';
              style.textContent =
                '.kv,.kv .key,.kv .val,.kv .jwt-chip,.kv .kv-copy-btn,.kv .val-clamp-toggle,.kv-cookie-open-btn{font-size:24px !important;line-height:30px !important}';
              document.head.appendChild(style);
            })()`,
          );
        }
        for (const width of [440, 520, 640, 760]) {
          await evaluate(cdp, `document.querySelector('#details').style.flexBasis = '${width}px'`);
          await settleLayout(cdp);
          const fit = await evaluate(cdp, HEADER_STRUCTURE_FIT_MEASURE);
          const at = (oversized ? 'oversized ' : '') + width + 'px';
          expect([at, fit.requestPaneOverflow <= 0]).toEqual([at, true]);
          expect([at, fit.responsePaneOverflow <= 0]).toEqual([at, true]);
          expect([at, fit.authValueOverflow <= 0]).toEqual([at, true]);
          expect([at, fit.cookieValueOverflow <= 0]).toEqual([at, true]);
          expect([at, fit.cspValueOverflow <= 0]).toEqual([at, true]);
          expect([at, fit.chipInsideValue]).toEqual([at, true]);
          // The property the third track exists for: no line box of the value
          // may intersect the control that copies it.
          expect([at, fit.copyOverlapsValueText]).toEqual([at, false]);
          expect([at, fit.copyInsidePane]).toEqual([at, true]);
          expect([at, fit.cookieButtonInsideValue]).toEqual([at, true]);
          expect([at, fit.cspWrapped]).toEqual([at, true]);
          expect([at, fit.cspCarriesLastDirective]).toEqual([at, true]);
        }
        if (oversized) {
          await evaluate(cdp, "document.querySelector('#oversizedFontProbe').remove()");
        }
      }
      await evaluate(cdp, `document.querySelector('#details').style.flexBasis = ''`);

      // Japanese repaints the chip, the count line and the copy control from
      // the same dictionary, with no English left behind in any of the three.
      await reloadInLanguage(page, 'ja');
      await waitForLiveNetworkListener(cdp);
      const jaInjected = await evaluate(cdp, HEADER_STRUCTURE_INJECT, true);
      expect(jaInjected.rows).toBe(2);
      await evaluate(
        cdp,
        `(() => {
          document.querySelector('#tbody tr[data-row-id="1"]').click();
          document.querySelector('#req-tab-headers').click();
        })()`,
      );
      await settleLayout(cdp);
      const japanese = await evaluate(
        cdp,
        `(() => {
          const req = Object.fromEntries(
            Array.from(document.querySelectorAll('#req-headers .kv .key')).map((key) => [key.textContent, key]),
          );
          const authVal = req.Authorization.nextElementSibling;
          const copyButton = authVal.nextElementSibling;
          const subRow = copyButton.nextElementSibling;
          return {
            chip: authVal.querySelector('.jwt-chip').textContent,
            copy: copyButton.textContent,
            copyAria: copyButton.getAttribute('aria-label'),
            cookieButton: req.Cookie.nextElementSibling.querySelector('.kv-cookie-open-btn').textContent,
            // The sub-row under the same chip: its summary, the key of the one
            // claim row it renders, and its two part headings. Before this the
            // chip was translated and everything below it was English.
            subRowSummary: subRow.querySelector('details.jwt-details summary').textContent,
            subRowHeadings: Array.from(subRow.querySelectorAll('.jwt-part-heading')).map((el) => el.textContent),
          };
        })()`,
      );
      expect(japanese.chip).toBe('JWT · あと2時間14分で失効');
      expect(japanese.copy).toBe('コピー');
      expect(japanese.copyAria).toBe('Authorization の値をコピー');
      expect(japanese.cookieButton).toBe('14 件の Cookie — Cookies を開く');
      expect(japanese.subRowSummary).toBe('Authorization の JWT · あと2時間で失効');
      expect(japanese.subRowHeadings).toEqual(['ヘッダー', 'ペイロード']);
      // The standing guard, now covering the sub-row: nothing this row paints
      // may be ASCII-only English once the proper nouns are struck out.
      const allowedLatin = ['Authorization', 'Cookies', 'Cookie', 'JWT'].sort((a, b) => b.length - a.length);
      const painted = [
        japanese.chip,
        japanese.copy,
        japanese.copyAria,
        japanese.cookieButton,
        japanese.subRowSummary,
        ...japanese.subRowHeadings,
      ];
      expect(painted.length).toBe(7);
      for (const value of painted) {
        const rest = allowedLatin.reduce((text, token) => text.split(token).join(''), value);
        expect([value, /[A-Za-z]/.test(rest)]).toEqual([value, false]);
        expect([value, /[\u3040-\u30ff\u3400-\u9fff]/.test(value)]).toEqual([value, true]);
      }
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS * 2,
);

// The data-safety table for the row-end Copy control, pressed for real in a
// real browser. Unit coverage over planKvCopyValue passed while the shipped
// pane leaked, because it asked about names no grid builds; this presses the
// control on every kv row there is and reads the clipboard back.
//
// Every value below is a secret the fixture plants, so a leak is a substring
// match rather than a judgement call.
const KV_COPY_SECRETS = [
  'ABCDEF0123456789SECRET',
  'rm-secret-token-value',
  'GA1.2.3.4',
  'HEADER-SECRET-TOKEN',
  'XAPI-SECRET-KEY',
  'REFERER-SECRET',
  'TRACE-SECRET-42',
  'QUERY-SECRET-TOKEN',
];

// 'next' decodes to an address new URL() would normalize (an upper-case host,
// an explicit default port); 'callback' decodes to one it would not touch.
// Both cells must read as the token the parameter carries.
const KV_COPY_QUERY_TOKENS = {
  next: 'https://CB.Example.TEST:443/return?a=1',
  callback: 'https://cb.example.test/return?a=1',
};

const KV_COPY_URL =
  'https://api.example.test/v1/profile' +
  '?access_token=QUERY-SECRET-TOKEN' +
  '&next=https%3A%2F%2FCB.Example.TEST%3A443%2Freturn%3Fa%3D1' +
  '&callback=https%3A%2F%2Fcb.example.test%2Freturn%3Fa%3D1' +
  '&plain=ok';

const KV_COPY_INJECT = `(async () => {
  const settle = () =>
    new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 60))));
  globalThis.__networkPlusLiveListener({
    startedDateTime: new Date(1704067200000).toISOString(),
    time: 40,
    request: {
      method: 'GET',
      url: ${JSON.stringify(KV_COPY_URL)},
      httpVersion: 'HTTP/2',
      headers: [
        { name: 'Accept', value: 'application/json' },
        { name: 'Authorization', value: 'Bearer HEADER-SECRET-TOKEN' },
        {
          name: 'Cookie',
          value: 'JSESSIONID=ABCDEF0123456789SECRET; remember_me=rm-secret-token-value; _ga=GA1.2.3.4',
        },
        { name: 'X-Api-Key', value: 'XAPI-SECRET-KEY' },
        { name: 'Referer', value: 'https://ref.example.test/page?token=REFERER-SECRET' },
        { name: 'Content-Type', value: 'application/json' },
      ],
    },
    response: {
      status: 200,
      statusText: 'OK',
      httpVersion: 'HTTP/2',
      headers: [
        { name: 'content-type', value: 'application/json' },
        { name: 'Set-Cookie', value: 'JSESSIONID=ABCDEF0123456789SECRET; Path=/; HttpOnly' },
        { name: 'Set-Cookie', value: 'remember_me=rm-secret-token-value; Path=/; Secure' },
        { name: 'x-internal-trace', value: 'TRACE-SECRET-42' },
      ],
      content: { size: 11, mimeType: 'application/json' },
    },
    timings: { blocked: 1, dns: 2, connect: 3, send: 4, wait: 20, receive: 5 },
    getContent(callback) {
      callback('{"ok":true}', '');
    },
  });
  await settle();
  document.querySelector('#tbody tr[data-row-id="1"]').click();
  await settle();
  return document.querySelectorAll('#tbody tr[data-row-id]').length;
})()`;

// Presses Copy on every row of one pane and reports what reached the
// clipboard. A row with no control is reported too, so the sweep can tell
// "redacted" apart from "there was nothing to press".
//
// A row is whatever names a datum: a kv grid's key, a timing table's phase
// name, or a cookie table's Name cell. The control is the row's own — inside
// the same <tr>, or the first .kv-copy-btn before the next row of a grid
// begins — so a row of six cells is walked the same way as a row of two.
const kvCopySweep = (paneId) => `(async () => {${WAIT_FOR_IN_PAGE}
  const pane = document.querySelector('${paneId}');
  const isRowStart = (node) =>
    node.classList.contains('key') || node.classList.contains('timing-name');
  const rows = [];
  const rowStarts = pane.querySelectorAll(
    '.kv > .key, .timing-table > .timing-name, .cookie-table tbody > tr > .cookie-cell--name',
  );
  for (const key of Array.from(rowStarts)) {
    let button = null;
    const tableRow = key.closest('tr');
    if (tableRow) {
      button = tableRow.querySelector('.kv-copy-btn');
    } else {
      for (let node = key.nextElementSibling; node; node = node.nextElementSibling) {
        if (isRowStart(node)) break;
        if (node.classList.contains('kv-copy-btn')) {
          button = node;
          break;
        }
      }
    }
    if (!button) {
      rows.push({ pane: '${paneId}', key: key.textContent, hasCopy: false, clipboard: '', toast: '' });
      continue;
    }
    const before = globalThis.__networkPlusCopied.length;
    button.click();
    await waitFor(() => globalThis.__networkPlusCopied.length > before, 300);
    rows.push({
      pane: '${paneId}',
      key: key.textContent,
      hasCopy: true,
      clipboard: globalThis.__networkPlusCopied.slice(-1)[0],
      toast: document.querySelector('#copyToast').textContent,
    });
  }
  return rows;
})()`;

const KV_COPY_PANES = [
  ['#req-headers', '#req-tab-headers'],
  ['#req-query', '#req-tab-query'],
  ['#req-cookies', '#req-tab-cookies'],
  ['#res-headers', '#res-tab-headers'],
  ['#res-cookies', '#res-tab-cookies'],
  ['#res-timing', '#res-tab-timing'],
];

// What each Query value cell reads as. textContent, not a measurement: the
// question is whether the rendering says what the parameter carries, and that
// answer may not move with the font or the pane width.
const KV_QUERY_RENDER_MEASURE = `(() => {
  const cells = Array.from(document.querySelectorAll('#req-query .kv > .key'));
  return Object.fromEntries(
    cells.map((key) => [key.textContent, key.nextElementSibling.textContent]),
  );
})()`;

browserTest(
  'every kv row copy leaves the sanitized form, and a Query URL value reads as the token it carries',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      width: 1280,
      height: 800,
      initScript: LIVE_CAPTURE_INIT_SCRIPT + CLIPBOARD_CAPTURE_INIT_SCRIPT,
    });
    const { cdp } = page;
    try {
      await waitForLiveNetworkListener(cdp);
      expect(await evaluate(cdp, KV_COPY_INJECT, true)).toBe(1);
      await settleLayout(cdp);

      const swept = [];
      for (const [paneId, tabId] of KV_COPY_PANES) {
        await evaluate(cdp, `document.querySelector('${tabId}').click()`);
        await settleLayout(cdp);
        swept.push(...(await evaluate(cdp, kvCopySweep(paneId), true)));
      }

      // (a) The property the whole table exists for: nothing a row copy writes
      // carries a planted secret. Stated over every row of every pane at once,
      // so a grid added later is covered without a new assertion.
      const leaked = swept.filter((row) =>
        KV_COPY_SECRETS.some((secret) => row.clipboard.indexOf(secret) !== -1),
      );
      expect(leaked).toEqual([]);

      // (b) And the sweep really pressed something: a pane that stopped
      // rendering its rows would otherwise pass (a) by copying nothing.
      const pressedIn = (paneId) => swept.filter((row) => row.pane === paneId && row.hasCopy).length;
      expect(pressedIn('#req-headers')).toBeGreaterThan(0);
      expect(pressedIn('#req-cookies')).toBe(3);
      expect(pressedIn('#res-headers')).toBe(4);
      expect(pressedIn('#res-cookies')).toBe(2);
      // Seven phases, the remainder no phase accounts for, and Total — less
      // the one phase this capture never reported, which has no duration to
      // copy at all.
      expect(pressedIn('#res-timing')).toBe(8);
      expect(
        swept
          .filter((row) => row.pane === '#res-timing' && !row.hasCopy)
          .map((row) => row.key),
      ).toEqual(['TLS (SSL)']);
      // The Query grid carries one per parameter now. It shipped with none at
      // all — the values are prebuilt nodes, and a node-valued row has to
      // state its copy — which left the pane where the control matters most
      // as the only one without it.
      expect(pressedIn('#req-query')).toBe(4);

      // (c) The five rows three reviewers copied verbatim before the fix, each
      // now leaving exactly what its pane's own Copy sanitized would leave.
      const copied = (paneId, key) => {
        const row = swept.find((entry) => entry.pane === paneId && entry.key === key);
        return row ? [row.clipboard, row.toast] : null;
      };
      expect(copied('#req-cookies', 'JSESSIONID')).toEqual(['[REDACTED]', 'Copied masked value']);
      expect(copied('#req-cookies', 'remember_me')).toEqual(['[REDACTED]', 'Copied masked value']);
      expect(copied('#req-cookies', '_ga')).toEqual(['[REDACTED]', 'Copied masked value']);
      // The response table names its rows after the cookies it parsed, and the
      // gate still judges the CAPTURED header name: 'JSESSIONID' is a name no
      // allowlist covers either, so what the row renders never decides this.
      expect(copied('#res-cookies', 'JSESSIONID')).toEqual(['[REDACTED]', 'Copied masked value']);
      expect(copied('#res-cookies', 'remember_me')).toEqual(['[REDACTED]', 'Copied masked value']);
      // A private header no denylist has heard of, and a Referer whose secret
      // is in its query rather than in its name.
      expect(copied('#res-headers', 'x-internal-trace')).toEqual(['[REDACTED]', 'Copied masked value']);
      expect(copied('#req-headers', 'Referer')).toEqual([
        'https://ref.example.test/page?token=%5BREDACTED%5D',
        'Copied masked value',
      ]);
      // A Query row copies the parameter as CAPTURED, through the gate that
      // redacts every query value — never the decoded reading its cell shows.
      expect(copied('#req-query', 'access_token')).toEqual(['[REDACTED]', 'Copied masked value']);
      expect(copied('#req-query', 'next')).toEqual(['[REDACTED]', 'Copied masked value']);
      expect(copied('#req-query', 'callback')).toEqual(['[REDACTED]', 'Copied masked value']);
      expect(copied('#req-query', 'plain')).toEqual(['[REDACTED]', 'Copied masked value']);

      // (d) The control is still worth pressing: an allowlisted header and a
      // panel-computed row copy their own value, unmasked.
      expect(copied('#req-headers', 'Accept')).toEqual(['application/json', 'Copied value']);
      expect(copied('#req-headers', 'Content-Type')).toEqual(['application/json', 'Copied value']);
      expect(copied('#res-headers', 'content-type')).toEqual(['application/json', 'Copied value']);
      // The phase rows read as the names the panel documents, not the HAR's
      // raw keys, and each copies the duration its own cell shows.
      expect(copied('#res-timing', 'Wait (TTFB)')).toEqual(['20 ms', 'Copied value']);
      expect(copied('#res-timing', 'Unaccounted')).toEqual(['5 ms', 'Copied value']);
      expect(copied('#res-timing', 'Total')).toEqual(['40 ms', 'Copied value']);
      expect(copied('#req-headers', 'Method')).toEqual(['GET', 'Copied value']);

      // (e) A Query value that is an address reads as the token the parameter
      // carries, not as what new URL() would normalize it to. Held over a
      // sweep of pane widths and again under a face two sizes larger than any
      // local one: a rendering that says the wrong thing may not become right
      // at some width, and nothing here may be derived from a measurement.
      await evaluate(cdp, "document.querySelector('#req-tab-query').click()");
      await settleLayout(cdp);
      for (const oversized of [false, true]) {
        if (oversized) {
          await evaluate(
            cdp,
            `(() => {
              const style = document.createElement('style');
              style.id = 'oversizedQueryProbe';
              style.textContent =
                '.kv,.kv .key,.kv .val,.kv .kv-copy-btn,.kv .val-clamp-toggle{font-size:24px !important;line-height:30px !important}';
              document.head.appendChild(style);
            })()`,
          );
        }
        for (const width of [440, 520, 640, 760]) {
          await evaluate(cdp, `document.querySelector('#details').style.flexBasis = '${width}px'`);
          await settleLayout(cdp);
          const rendered = await evaluate(cdp, KV_QUERY_RENDER_MEASURE);
          const at = (oversized ? 'oversized ' : '') + width + 'px';
          for (const [name, token] of Object.entries(KV_COPY_QUERY_TOKENS)) {
            expect([at, name, rendered[name]]).toEqual([at, name, token]);
          }
          expect([at, rendered.access_token]).toEqual([at, 'QUERY-SECRET-TOKEN']);
          expect([at, rendered.plain]).toEqual([at, 'ok']);
        }
        if (oversized) await evaluate(cdp, "document.querySelector('#oversizedQueryProbe').remove()");
      }
      await evaluate(cdp, "document.querySelector('#details').style.flexBasis = ''");

      // The one that survives the round trip keeps the segmented rendering;
      // the one that does not falls back to the plain value cell. Both say the
      // same thing, which is the point: the fallback costs colour, not truth.
      const shapes = await evaluate(
        cdp,
        `(() => {
          const cellOf = (name) =>
            Array.from(document.querySelectorAll('#req-query .kv > .key')).find(
              (key) => key.textContent === name,
            ).nextElementSibling;
          return {
            callbackSegments: cellOf('callback').querySelectorAll('.url-breakdown-host').length,
            nextSegments: cellOf('next').querySelectorAll('.url-breakdown-host').length,
          };
        })()`,
      );
      expect(shapes).toEqual({ callbackSegments: 1, nextSegments: 0 });
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS * 2,
);


// Item 5-7: both Cookies panes are tables — one row per cookie, the attributes
// in columns of their own instead of buried inside one blob per header.
//
// The capture carries every rendering the tables have to tell apart at once: a
// cookie with the full set of attributes and all four flags, a Max-Age the
// response dates (so the panel can work out an instant), a literal Expires, a
// name-only cookie with no '=' at all, a value past the shared clamp, and a
// second row whose response carries no `date` header, so the same Max-Age has
// nothing to anchor to.
const COOKIE_TABLE_LONG_VALUE = 'a1b2c3d4'.repeat(40);
const COOKIE_TABLE_DATE = 'Wed, 02 Sep 2026 09:00:01 GMT';

const COOKIE_TABLE_INJECT = `(async () => {${WAIT_FOR_CAPTURE_ROWS_IN_PAGE}
  const long = ${JSON.stringify(COOKIE_TABLE_LONG_VALUE)};
  const entries = [
    {
      url: 'https://shop.example.test/checkout/cart',
      requestHeaders: [
        { name: 'Accept', value: 'text/html' },
        { name: 'Cookie', value: 'session=' + long + '; pref=dark; optout' },
      ],
      responseHeaders: [
        { name: 'content-type', value: 'text/html' },
        { name: 'date', value: ${JSON.stringify(COOKIE_TABLE_DATE)} },
        {
          name: 'set-cookie',
          value:
            'session=' + long +
            '; Domain=.shop.example.test; Path=/checkout; Secure; HttpOnly; SameSite=Lax; Partitioned',
        },
        { name: 'set-cookie', value: 'cart=abc123; Path=/; Max-Age=3600' },
        { name: 'set-cookie', value: 'legacy=old; Expires=Wed, 09 Sep 2026 09:00:01 GMT' },
        { name: 'set-cookie', value: 'optout' },
        // Both expiry attributes at once: the browser reads Max-Age, but the
        // Expires the response sent is still part of the header.
        { name: 'set-cookie', value: 'promo=spring; Expires=Wed, 09 Sep 2026 09:00:01 GMT; Max-Age=60' },
      ],
    },
    {
      url: 'https://shop.example.test/checkout/ping',
      requestHeaders: [{ name: 'Accept', value: 'text/html' }],
      // No date header at all, so the same Max-Age has nothing to anchor to.
      responseHeaders: [
        { name: 'content-type', value: 'text/html' },
        { name: 'set-cookie', value: 'ping=1; Max-Age=120' },
      ],
    },
  ];
  entries.forEach((entry, index) => {
    globalThis.__networkPlusLiveListener({
      startedDateTime: new Date(1704067200000 + index * 1000).toISOString(),
      time: 40 + index,
      request: { method: 'GET', url: entry.url, httpVersion: 'HTTP/2', headers: entry.requestHeaders },
      response: {
        status: 200,
        statusText: 'OK',
        httpVersion: 'HTTP/2',
        headers: entry.responseHeaders,
        content: { size: 9, mimeType: 'text/html' },
      },
      getContent(callback) {
        callback('', '');
      },
    });
  });
  return { rows: await waitForCaptureRows(entries.length), long };
})()`;

// What the tables ARE, read off the DOM rather than off a screenshot: the
// element names, the header scopes, the row names, and how each cell reads.
const COOKIE_TABLE_MEASURE = `(() => {
  const uiTextProbeShowLess = 'Show less';
  const table = (paneId) => document.querySelector(paneId + ' .cookie-table');
  const headText = (paneId) =>
    Array.from(table(paneId).querySelectorAll('thead th')).map((th) => th.textContent);
  const headScopes = (paneId) =>
    Array.from(table(paneId).querySelectorAll('thead th')).map((th) => th.getAttribute('scope'));
  const bodyRows = (paneId) => Array.from(table(paneId).querySelectorAll('tbody > tr'));
  const cell = (tr, id) => tr.querySelector('.cookie-cell--' + id);
  const readRow = (tr) => ({
    nameTag: cell(tr, 'name').tagName,
    nameScope: cell(tr, 'name').getAttribute('scope'),
    name: cell(tr, 'name').textContent,
    value: cell(tr, 'value').textContent,
    domain: cell(tr, 'domain') ? cell(tr, 'domain').textContent : null,
    // A domain is dot-separated labels, so the cell offers a break after each
    // '.'. Counted, not measured: <wbr> adds nothing to textContent, so the
    // count says the opportunities are there while the assertion above says
    // the cell still holds the domain the response sent.
    domainBreaks: cell(tr, 'domain') ? cell(tr, 'domain').querySelectorAll('wbr').length : null,
    path: cell(tr, 'path') ? cell(tr, 'path').textContent : null,
    expiryLiteral: cell(tr, 'expires') && cell(tr, 'expires').querySelector('.cookie-expiry-literal')
      ? cell(tr, 'expires').querySelector('.cookie-expiry-literal').textContent
      : '',
    expiryComputed: cell(tr, 'expires') && cell(tr, 'expires').querySelector('.cookie-expiry-computed')
      ? cell(tr, 'expires').querySelector('.cookie-expiry-computed').textContent
      : '',
    // The Expires a response sent beside a Max-Age: kept and named, never
    // dropped for the attribute the browser happens to prefer.
    expirySent: cell(tr, 'expires') && cell(tr, 'expires').querySelector('.cookie-expiry-literal--sent')
      ? cell(tr, 'expires').querySelector('.cookie-expiry-literal--sent').textContent
      : '',
    flags: cell(tr, 'flags')
      ? Array.from(cell(tr, 'flags').querySelectorAll('.cookie-flag')).map((chip) => chip.textContent)
      : null,
    absent: cell(tr, 'flags')
      ? Array.from(tr.querySelectorAll('.cookie-absent')).map((el) => el.textContent)
      : [],
    hasCopy: !!tr.querySelector('.kv-copy-btn'),
  });
  // A drag across one cell must carry that cell's datum and nothing else: no
  // control label, no derived reading, and no newline inside one token.
  const selectionOf = (el) => {
    const selection = window.getSelection();
    selection.removeAllRanges();
    const range = document.createRange();
    range.selectNodeContents(el);
    selection.addRange(range);
    const text = selection.toString();
    selection.removeAllRanges();
    return text;
  };
  const resRows = bodyRows('#res-cookies');
  const sessionRow = resRows[0];
  const cartRow = resRows[1];
  const valueCell = cell(sessionRow, 'value');
  const computed = cell(cartRow, 'expires').querySelector('.cookie-expiry-computed');
  return {
    reqTag: table('#req-cookies').tagName,
    resTag: table('#res-cookies').tagName,
    reqHead: headText('#req-cookies'),
    resHead: headText('#res-cookies'),
    reqHeadScopes: headScopes('#req-cookies'),
    resHeadScopes: headScopes('#res-cookies'),
    reqRows: bodyRows('#req-cookies').map(readRow),
    resRows: resRows.map(readRow),
    // The count on the tab and the rows the tab lists are the same number.
    reqTabCount: document.querySelector('#req-tab-cookies').dataset.count,
    resTabCount: document.querySelector('#res-tab-cookies').dataset.count,
    reqRowCount: bodyRows('#req-cookies').length,
    resRowCount: resRows.length,
    // The clamp is a clip, not a truncation: the whole value is still in the
    // cell, and the toggle is the visible marker that it is being clipped.
    clampedText: valueCell.querySelector('.val-text.val--clamped') ? valueCell.querySelector('.val-text').textContent : '',
    clampToggle: valueCell.querySelector('.val-clamp-toggle')
      ? valueCell.querySelector('.val-clamp-toggle').textContent
      : '',
    // The clamp is scoped under .kv in the stylesheet, so the table has to
    // state it again for its own cells. Whether it did is a property, never a
    // height in px: clipped means the box shows less than it holds, and
    // pressing the toggle makes it show all of it.
    clampClips: (() => {
      const box = valueCell.querySelector('.val-text.val--clamped');
      return box ? box.scrollHeight > box.clientHeight : false;
    })(),
    clampExpands: (() => {
      const toggle = valueCell.querySelector('.val-clamp-toggle');
      if (!toggle) return false;
      toggle.click();
      const box = valueCell.querySelector('.val-text');
      const shown = box.scrollHeight <= box.clientHeight;
      const label = toggle.textContent;
      toggle.click();
      return shown && label === uiTextProbeShowLess;
    })(),
    // The code face is scoped under .kv too.
    valueFontFamily: getComputedStyle(valueCell).fontFamily,
    valueSelected: selectionOf(valueCell),
    expirySelected: selectionOf(cell(cartRow, 'expires')),
    // Both literals are the header's words and both select; the computed line
    // between them does not.
    bothExpirySelected: selectionOf(cell(resRows[4], 'expires')),
    computedUserSelect: getComputedStyle(computed).userSelect,
    absentUserSelect: getComputedStyle(document.querySelector('#res-cookies .cookie-absent')).userSelect,
    copyUserSelect: getComputedStyle(document.querySelector('#res-cookies .kv-copy-btn')).userSelect,
    // One tab stop for the whole table, the same roving a kv grid keeps.
    resTabStops: Array.from(document.querySelectorAll('#res-cookies .kv-copy-btn')).filter(
      (button) => button.tabIndex === 0,
    ).length,
    resCopyButtons: document.querySelectorAll('#res-cookies .kv-copy-btn').length,
  };
})()`;

// Nothing below may be derived from a measured text width. Over a sweep of
// pane widths, and again under a face two sizes larger than any local one: no
// cell clips, and the PANE never scrolls sideways. Six columns in a 420px pane
// cannot always fit, and the answer to that may not be a clipped heading — so
// the table's own wrapper takes the residue, and the property held at every
// width is that it is scrollable rather than clipping. That the shipped design
// fits without any scroll at all is stated once, where there is room for it.
const COOKIE_TABLE_FIT_MEASURE = `(() => {
  const overflow = (el) => Math.round(el.scrollWidth - el.clientWidth);
  const within = (child, parent) =>
    Math.round(child.getBoundingClientRect().right) <= Math.round(parent.getBoundingClientRect().right) + 1;
  const cells = Array.from(document.querySelectorAll('#res-cookies .cookie-cell'));
  const chips = Array.from(document.querySelectorAll('#res-cookies .cookie-flag'));
  const heads = Array.from(document.querySelectorAll('#res-cookies thead th'));
  const valueCell = document.querySelector('#res-cookies tbody > tr .cookie-cell--value');
  const copyButton = document.querySelector('#res-cookies .kv-copy-btn');
  // The column the reader came for has to be the widest text column, at any
  // pane width and under any face: an auto table sizes by minimum content
  // width, and the Value cell's overflow-wrap:anywhere gave it a one-character
  // minimum while every other column kept whole words, so at the 538px pane
  // Value got 79px of 509 while Expires had 105 and Flags 100.
  const columnWidths = Object.fromEntries(
    heads.map((th) => [th.className.replace('cookie-col cookie-col--', ''), th.getBoundingClientRect().width]),
  );
  const valueWidest = ['name', 'domain', 'path', 'expires', 'flags'].every(
    (column) => columnWidths.value > columnWidths[column],
  );
  // The in-cell "Show all" control is chrome, not value: it breaks between its
  // words or not at all. Each word is ranged on its own and asked how many line
  // boxes it occupies — a word broken across lines occupies two — so this is
  // a statement about where the breaks fall, never about a width.
  const toggle = valueCell.querySelector('.val-clamp-toggle');
  const toggleNode = toggle ? toggle.firstChild : null;
  let toggleWordsWhole = false;
  if (toggleNode && toggleNode.nodeType === Node.TEXT_NODE) {
    let index = 0;
    toggleWordsWhole = toggleNode.data.split(' ').every((word) => {
      const range = document.createRange();
      range.setStart(toggleNode, index);
      range.setEnd(toggleNode, index + word.length);
      index += word.length + 1;
      return range.getClientRects().length === 1;
    });
  }
  const toggleLines = toggle
    ? Math.round(toggle.getBoundingClientRect().height / parseFloat(getComputedStyle(toggle).lineHeight))
    : 0;
  return {
    columnWidths,
    valueWidest,
    toggleWordsWhole,
    toggleLines,
    paneOverflow: overflow(document.querySelector('#res-cookies')),
    reqPaneOverflow: overflow(document.querySelector('#req-cookies')),
    wrapperOverflow: overflow(document.querySelector('#res-cookies .cookie-table-scroll')),
    wrapperScrollable: getComputedStyle(document.querySelector('#res-cookies .cookie-table-scroll')).overflowX === 'auto',
    worstCellOverflow: Math.max(...cells.map(overflow)),
    worstHeadOverflow: Math.max(...heads.map(overflow)),
    chipsInsideCells: chips.every((chip) => within(chip, chip.closest('.cookie-cell'))),
    copyInsideTable: within(copyButton, document.querySelector('#res-cookies .cookie-table')),
    // The long value wraps rather than clipping: its text box holds at least
    // two of its own line boxes — measured against the computed line-height,
    // never a px constant: under the oversized probe a one-line cell was
    // 30px tall and read as wrapped against a 24px threshold — and the whole
    // string is still its textContent.
    valueLines: (() => {
      const valueText = valueCell.querySelector('.val-text') || valueCell;
      const lineHeight = parseFloat(getComputedStyle(valueText).lineHeight);
      return lineHeight > 0 ? valueText.getBoundingClientRect().height / lineHeight : NaN;
    })(),
    valueWrapped: (() => {
      const valueText = valueCell.querySelector('.val-text') || valueCell;
      const lineHeight = parseFloat(getComputedStyle(valueText).lineHeight);
      return lineHeight > 0 && valueText.getBoundingClientRect().height >= lineHeight * 2 - 0.5;
    })(),
    valueCarriesWholeString: valueCell.textContent.indexOf(${JSON.stringify(COOKIE_TABLE_LONG_VALUE)}) !== -1,
  };
})()`;

// A row whose every cell holds a single line is exactly as tall as the header
// row above it. A comparison of two boxes in the same table under the same
// font, never a height in px: whatever face CI resolves, the heading and a
// one-line row are one line each. This is what fails when a label the panel
// cannot break — 'コピー', which CJK line-breaking will split between any two
// characters — renders down three lines and drags the whole row with it.
const COOKIE_ROW_FITS = (paneId, value) => `(() => {
  const table = document.querySelector('${paneId} .cookie-table');
  const head = table.querySelector('thead tr').getBoundingClientRect().height;
  const row = Array.from(table.querySelectorAll('tbody > tr')).find(
    (tr) => tr.querySelector('.cookie-cell--value').textContent === ${JSON.stringify(value)},
  );
  return {
    found: !!row,
    fits: !!row && Math.round(row.getBoundingClientRect().height) <= Math.round(head) + 1,
  };
})()`;

browserTest(
  'both Cookies panes are tables whose cells wrap, mark a computed expiry, and copy the captured header',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      width: 1280,
      height: 800,
      initScript: LIVE_CAPTURE_INIT_SCRIPT + CLIPBOARD_CAPTURE_INIT_SCRIPT,
    });
    const { cdp } = page;
    try {
      await waitForLiveNetworkListener(cdp);
      const injected = await evaluate(cdp, COOKIE_TABLE_INJECT, true);
      expect(injected.rows).toBe(2);
      await evaluate(
        cdp,
        `(() => {
          document.querySelector('#tbody tr[data-row-id="1"]').click();
          document.querySelector('#req-tab-cookies').click();
          document.querySelector('#res-tab-cookies').click();
        })()`,
      );
      await settleLayout(cdp);
      const measured = await evaluate(cdp, COOKIE_TABLE_MEASURE);

      // (a) Real tables, so a screen reader can say which column a cell is in.
      // A kv grid could only ever label the row 'Set-Cookie #1'.
      expect(measured.reqTag).toBe('TABLE');
      expect(measured.resTag).toBe('TABLE');
      expect(measured.reqHead).toEqual(['Name', 'Value', 'Copy']);
      expect(measured.resHead).toEqual(['Name', 'Value', 'Domain', 'Path', 'Expires', 'Flags', 'Copy']);
      expect(measured.reqHeadScopes).toEqual(['col', 'col', 'col']);
      expect(measured.resHeadScopes).toEqual(['col', 'col', 'col', 'col', 'col', 'col', 'col']);
      expect(measured.resRows.map((row) => row.nameTag)).toEqual(['TH', 'TH', 'TH', 'TH', 'TH']);
      expect(measured.resRows.map((row) => row.nameScope)).toEqual(['row', 'row', 'row', 'row', 'row']);

      // (b) One row per Set-Cookie header, and the tab's count is that same
      // number — a parser that dropped a malformed cookie would disagree with
      // the tab that promised it.
      expect(measured.resRowCount).toBe(5);
      expect(measured.resTabCount).toBe('5');
      expect(measured.reqRowCount).toBe(3);
      expect(measured.reqTabCount).toBe('3');

      // (c) Every attribute in a column of its own, the flags as chips spelled
      // the way the wire spells them, and a name-only cookie keeping its name.
      expect(measured.resRows.map((row) => row.name)).toEqual(['session', 'cart', 'legacy', 'optout', 'promo']);
      expect(measured.resRows[0].domain).toBe('.shop.example.test');
      expect(measured.resRows[0].domainBreaks).toBe(3);
      expect(measured.resRows[0].path).toBe('/checkout');
      expect(measured.resRows[0].flags).toEqual(['Secure', 'HttpOnly', 'SameSite=Lax', 'Partitioned']);
      expect(measured.resRows[1].flags).toEqual([]);
      expect(measured.resRows[3].name).toBe('optout');
      // A name-only cookie states its absent value the way every other absent
      // attribute is stated: an empty cell would read the same as a value the
      // renderer dropped. Five dashes — value, domain, path, expires, flags.
      expect(measured.resRows[3].value).toBe('—');
      expect(measured.resRows[3].absent).toEqual(['—', '—', '—', '—', '—']);
      // Every response row has a control, because what it copies is the whole
      // captured header — a cookie with no '=' still came in a Set-Cookie the
      // reader may want. On the request side there is no header behind the
      // pair, so a name-only cookie carries no control rather than one that
      // copies an empty string.
      expect(measured.resRows.map((row) => row.hasCopy)).toEqual([true, true, true, true, true]);
      expect(measured.reqRows.map((row) => row.hasCopy)).toEqual([true, true, false]);
      // An attribute the response never sent is stated as absent, so "no
      // Domain" reads differently from a cell that failed to render.
      expect(measured.resRows[1].absent).toEqual(['—', '—']);
      expect(measured.reqRows.map((row) => row.name)).toEqual(['session', 'pref', 'optout']);
      expect(measured.reqRows[1].value).toBe('dark');
      expect(measured.reqRows[2].value).toBe('—');

      // (d) The one string in a cell the response did not send. Max-Age is a
      // duration; the instant it works out to is the panel's arithmetic, so it
      // is filed UNDER the literal, labelled, and left out of a drag entirely.
      expect(measured.resRows[1].expiryLiteral).toBe('Max-Age: 3600');
      expect(measured.resRows[1].expiryComputed).toBe('ComputedWed, 02 Sep 2026 10:00:01 GMT');
      expect(measured.expirySelected).toBe('Max-Age: 3600');
      expect(measured.computedUserSelect).toBe('none');
      expect(measured.absentUserSelect).toBe('none');
      expect(measured.copyUserSelect).toBe('none');
      // An Expires the response sent verbatim is not marked, because nothing
      // was computed from it.
      expect(measured.resRows[2].expiryLiteral).toBe('Wed, 09 Sep 2026 09:00:01 GMT');
      expect(measured.resRows[2].expiryComputed).toBe('');
      expect(measured.resRows[2].expirySent).toBe('');
      // Both attributes at once: the computed line reads from the Max-Age, the
      // rule a browser applies, but the Expires the response sent is still
      // rendered — named, so under the Max-Age literal it cannot be mistaken
      // for the instant the panel worked out — and a drag across the cell
      // carries both literals and not the computed line between them.
      expect(measured.resRows[4].expiryLiteral).toBe('Max-Age: 60');
      expect(measured.resRows[4].expirySent).toBe('Expires: Wed, 09 Sep 2026 09:00:01 GMT');
      expect(measured.resRows[4].expiryComputed).toBe('ComputedWed, 02 Sep 2026 09:01:01 GMT');
      expect(measured.bothExpirySelected.split('\n').filter((line) => line !== '')).toEqual([
        'Max-Age: 60',
        'Expires: Wed, 09 Sep 2026 09:00:01 GMT',
      ]);
      // The other rows carry no second literal: nothing was sent to show.
      expect(measured.resRows.slice(0, 4).map((row) => row.expirySent)).toEqual(['', '', '', '']);

      // (e) A value past the shared clamp is clipped, not truncated: the whole
      // string is still in the cell, the toggle is the visible marker that it
      // is being clipped, and a drag across the cell carries the value alone —
      // no toggle label, no "Copy", and no newline inside the token.
      expect(measured.clampedText).toBe(injected.long);
      expect(measured.clampToggle).toBe('Show all (320 chars)');
      expect(measured.clampClips).toBe(true);
      expect(measured.clampExpands).toBe(true);
      expect(measured.valueFontFamily).toContain('Cascadia Code');
      // And a row whose cells each hold one line is one line tall — the
      // reference the Japanese pass below is measured against.
      expect(await evaluate(cdp, COOKIE_ROW_FITS('#req-cookies', 'dark'))).toEqual({ found: true, fits: true });
      expect(measured.valueSelected).toBe(injected.long);
      expect(measured.valueSelected).not.toContain('\n');

      // (f) One tab stop for the whole table, the roving every kv grid keeps.
      expect(measured.resCopyButtons).toBe(5);
      expect(measured.resTabStops).toBe(1);

      // (h0) At the pane the panel ships at 1280x800, before any width is
      // forced: Value is the widest text column and the in-cell control breaks
      // between its words or not at all. The same two properties are held
      // across the sweep below; this is the one width a reader actually gets.
      const shipped = await evaluate(cdp, COOKIE_TABLE_FIT_MEASURE);
      expect(shipped.valueWidest).toBe(true);
      expect(shipped.toggleWordsWhole).toBe(true);
      expect(shipped.toggleLines).toBeLessThanOrEqual(2);

      // (g) The copy carries the CAPTURED header through the header gate, and
      // never the pieces the table parsed out of it — not the cookie name it
      // renders, and not the instant it computed.
      const copied = await evaluate(
        cdp,
        `(async () => {${WAIT_FOR_IN_PAGE}
          const before = globalThis.__networkPlusCopied.length;
          document
            .querySelectorAll('#res-cookies .cookie-table tbody > tr')[1]
            .querySelector('.kv-copy-btn')
            .click();
          await waitFor(() => globalThis.__networkPlusCopied.length > before, 300);
          return {
            text: globalThis.__networkPlusCopied.slice(-1)[0],
            toast: document.querySelector('#copyToast').textContent,
          };
        })()`,
        true,
      );
      expect(copied).toEqual({ text: '[REDACTED]', toast: 'Copied masked value' });

      // (h) The layout property, over a sweep of pane widths and again under a
      // face two sizes larger than any local one. No track is a fixed px
      // width, so the answer may not depend on a font: every cell wraps inside
      // its own box, no cell clips, and neither the pane nor the wrapper has
      // to scroll sideways.
      for (const oversized of [false, true]) {
        if (oversized) {
          await evaluate(
            cdp,
            `(() => {
              const style = document.createElement('style');
              style.id = 'oversizedCookieProbe';
              style.textContent =
                '.cookie-table,.cookie-table th,.cookie-table td,.cookie-flag,.cookie-table .kv-copy-btn,' +
                '.cookie-table .val-clamp-toggle,.cookie-expiry-computed{font-size:24px !important;line-height:30px !important}';
              document.head.appendChild(style);
            })()`,
          );
        }
        for (const width of [440, 520, 640, 760, 900]) {
          await evaluate(cdp, `document.querySelector('#details').style.flexBasis = '${width}px'`);
          await settleLayout(cdp);
          const fit = await evaluate(cdp, COOKIE_TABLE_FIT_MEASURE);
          const at = (oversized ? 'oversized ' : '') + width + 'px';
          expect([at, fit.paneOverflow <= 0]).toEqual([at, true]);
          expect([at, fit.reqPaneOverflow <= 0]).toEqual([at, true]);
          expect([at, fit.wrapperScrollable]).toEqual([at, true]);
          expect([at, fit.worstCellOverflow <= 0]).toEqual([at, true]);
          expect([at, fit.worstHeadOverflow <= 0]).toEqual([at, true]);
          expect([at, fit.chipsInsideCells]).toEqual([at, true]);
          expect([at, fit.copyInsideTable]).toEqual([at, true]);
          expect([at, fit.valueWrapped]).toEqual([at, true]);
          expect([at, fit.valueCarriesWholeString]).toEqual([at, true]);
          // The column the reader came for is the widest text column at every
          // width and under the oversized face too: its floor is in ch, so it
          // scales with whatever face the table renders in.
          expect([at, fit.valueWidest]).toEqual([at, true]);
          // And the control inside it never breaks inside a word. Two lines at
          // most: the floor is 14ch of the cell's own face and the control's
          // longest word is 11ch of it, so "Show all" and "(320 chars)" each
          // fit a line whatever the face — five lines was the defect.
          expect([at, fit.toggleWordsWhole]).toEqual([at, true]);
          expect([at, fit.toggleLines <= 2]).toEqual([at, true]);
          // Given room, the columns fit by wrapping rather than by scrolling.
          // Stated at the widest width of the sweep and at the shipped font,
          // so it is a statement about the design and not about a face: at
          // 900px the columns' own words take well under half the pane, and a
          // fallback face half again as wide still leaves the table inside it.
          if (!oversized && width === 900) {
            expect([at, fit.wrapperOverflow <= 0]).toEqual([at, true]);
          }
        }
        if (oversized) await evaluate(cdp, "document.querySelector('#oversizedCookieProbe').remove()");
      }
      await evaluate(cdp, "document.querySelector('#details').style.flexBasis = ''");

      // (i) The second capture's response carries no `date` header, so the
      // same Max-Age has nothing to anchor to and the literal stands alone —
      // the panel states the number the response sent instead of guessing an
      // instant from the clock.
      await evaluate(cdp, "document.querySelector('#tbody tr[data-row-id=\"2\"]').click()");
      await settleLayout(cdp);
      const unanchored = await evaluate(
        cdp,
        `(() => {
          const row = document.querySelector('#res-cookies .cookie-table tbody > tr');
          const expires = row.querySelector('.cookie-cell--expires');
          return {
            name: row.querySelector('.cookie-cell--name').textContent,
            literal: expires.querySelector('.cookie-expiry-literal').textContent,
            computed: expires.querySelectorAll('.cookie-expiry-computed').length,
          };
        })()`,
      );
      expect(unanchored).toEqual({ name: 'ping', literal: 'Max-Age: 120', computed: 0 });

      // (j) Japanese repaints the column names and the computed label from the
      // same dictionary. The flags are protocol tokens and stay as the wire
      // spells them: translating "HttpOnly" would name an attribute no
      // response ever sent.
      await reloadInLanguage(page, 'ja');
      await waitForLiveNetworkListener(cdp);
      expect((await evaluate(cdp, COOKIE_TABLE_INJECT, true)).rows).toBe(2);
      await evaluate(
        cdp,
        `(() => {
          document.querySelector('#tbody tr[data-row-id="1"]').click();
          document.querySelector('#req-tab-cookies').click();
          document.querySelector('#res-tab-cookies').click();
        })()`,
      );
      await settleLayout(cdp);
      // The same property, in the language whose line-breaking rules broke it:
      // every cell of this row still holds one line, control label included.
      expect(await evaluate(cdp, COOKIE_ROW_FITS('#req-cookies', 'dark'))).toEqual({ found: true, fits: true });
      const japanese = await evaluate(
        cdp,
        `(() => {
          const table = document.querySelector('#res-cookies .cookie-table');
          const rows = Array.from(table.querySelectorAll('tbody > tr'));
          return {
            head: Array.from(table.querySelectorAll('thead th')).map((th) => th.textContent),
            computedLabel: rows[1].querySelector('.cookie-expiry-computed-label').textContent,
            copy: rows[1].querySelector('.kv-copy-btn').textContent,
            flags: Array.from(rows[0].querySelectorAll('.cookie-flag')).map((chip) => chip.textContent),
          };
        })()`,
      );
      expect(japanese.head).toEqual(['名前', '値', 'ドメイン', 'パス', '有効期限', 'フラグ', 'コピー']);
      expect(japanese.computedLabel).toBe('計算値');
      expect(japanese.copy).toBe('コピー');
      expect(japanese.flags).toEqual(['Secure', 'HttpOnly', 'SameSite=Lax', 'Partitioned']);
      // The standing guard: nothing the panel WROTE here may be ASCII-only
      // English. The flags are excluded deliberately and asserted verbatim
      // above — they are the response's words, not the panel's.
      const painted = [...japanese.head, japanese.computedLabel, japanese.copy];
      expect(painted.length).toBe(9);
      for (const value of painted) {
        expect([value, /[A-Za-z]/.test(value)]).toEqual([value, false]);
        expect([value, /[぀-ヿ㐀-鿿]/.test(value)]).toEqual([value, true]);
      }
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS * 2,
);

// Item 5-4: the Timing pane is one table of phases, offset down a shared track.
//
// The capture is chosen so every rendering the table has to distinguish is on
// screen at once: a phase reported as a genuine zero, a phase under the
// formatter's own resolution, a phase the capture never reported at all, and a
// reported duration the phases fall short of.
const TIMING_TABLE_INJECT = `(async () => {${WAIT_FOR_CAPTURE_ROWS_IN_PAGE}
  globalThis.__networkPlusLiveListener({
    startedDateTime: new Date(1704067200000).toISOString(),
    time: 1000,
    request: {
      method: 'GET',
      url: 'https://timing.example.test/v1/report',
      httpVersion: 'HTTP/2',
      headers: [{ name: 'Accept', value: 'application/json' }],
    },
    response: {
      status: 200,
      statusText: 'OK',
      httpVersion: 'HTTP/2',
      headers: [{ name: 'content-type', value: 'application/json' }],
      content: { size: 11, mimeType: 'application/json' },
    },
    timings: { blocked: 0, dns: 0.4, connect: 40, ssl: -1, send: 10, wait: 800, receive: 50 },
    getContent(callback) {
      callback('{"ok":true}', '');
    },
  });
  await waitForCaptureRows(1);
  document.querySelector('#tbody tr[data-row-id="1"]').click();
  document.querySelector('#res-tab-timing').click();
  const countPhases = () => document.querySelectorAll('#res-timing .timing-table > .timing-name').length;
  await waitFor(() => countPhases() >= 9, 1500);
  return countPhases();
})()`;

// Everything the table claims, read back as fractions of its own rail and as
// text. Not one pixel width, row height or wrap point is returned: CI runs on
// a font this machine does not have, and the questions here — does it overflow,
// does it wrap rather than clip, does each bar start where the last one ended —
// have the same answer in every face.
const TIMING_TABLE_MEASURE = `(() => {
  const pane = document.querySelector('#res-timing');
  const table = pane.querySelector('.timing-table');
  const paneBox = pane.getBoundingClientRect();
  const rows = Array.from(table.querySelectorAll(':scope > .timing-name')).map((name) => {
    const track = name.nextElementSibling;
    const duration = track.nextElementSibling;
    const share = duration.nextElementSibling;
    const after = share.nextElementSibling;
    const rail = track.querySelector('.timing-rail');
    const bar = track.querySelector('.timing-bar-seg');
    const railBox = rail ? rail.getBoundingClientRect() : null;
    const barBox = bar ? bar.getBoundingClientRect() : null;
    const usable = railBox && railBox.width > 0 ? railBox.width : 0;
    const swatch = name.previousElementSibling;
    const dot = swatch ? swatch.querySelector('.timing-dot') : null;
    const copy = after !== null && after.classList.contains('kv-copy-btn') ? after : null;
    const ratio = (el) => {
      const style = getComputedStyle(el);
      return Math.round((parseFloat(style.lineHeight) / parseFloat(style.fontSize)) * 100) / 100;
    };
    return {
      name: name.textContent,
      duration: duration.textContent,
      share: share.textContent,
      title: name.title,
      // The swatch that keys the bar: every row that draws a bar has one.
      dotClass: dot ? dot.className : '',
      // The rail clips, so a 2px minimum at a high offset cannot run past it.
      railOverflow: rail ? getComputedStyle(rail).overflow : null,
      // The row-end control is also a .link-btn, whose later padding and border
      // rules used to win the cascade against the table's universal-child rule.
      // Read back against the name cell of the same row rather than as numbers.
      copyPaddingTop: copy ? getComputedStyle(copy).paddingTop : null,
      copyPaddingRight: copy ? getComputedStyle(copy).paddingRight : null,
      copyBorderBottom: copy ? getComputedStyle(copy).borderBottomWidth : null,
      namePaddingTop: getComputedStyle(name).paddingTop,
      nameBorderBottom: getComputedStyle(name).borderBottomWidth,
      // Line-height as a ratio of each cell's own font size: font-relative,
      // so a 22px face gets a 22px-shaped row instead of an 18px one.
      lineHeightRatios: [name, duration, share].concat(copy ? [copy] : []).map(ratio),
      titlesMatch:
        duration.title === name.title && share.title === name.title && track.title === name.title,
      muted: name.classList.contains('timing-row--muted'),
      total: name.classList.contains('timing-row--total'),
      hasBar: bar !== null,
      // The room between the duration's last glyph and the share's first. The
      // share's padding-left used to lose the cascade to the shared cell rule,
      // and right-alignment hid that until 100.0% filled its column and the two
      // numbers touched ("2.45 s100.0%").
      // null where there is nothing to touch: a phase that was never reported
      // leaves its share empty, and an empty range has no rectangle to measure.
      durationShareGap: (() => {
        if (!share.textContent.trim() || !duration.textContent.trim()) return null;
        const glyphs = (el) => { const range = document.createRange(); range.selectNodeContents(el); return range.getBoundingClientRect(); };
        return Math.round((glyphs(share).left - glyphs(duration).right) * 10) / 10;
      })(),
      sharePaddingLeft: getComputedStyle(share).paddingLeft,
      namePaddingRight: getComputedStyle(name).paddingRight,
      barPhaseClass: bar ? bar.className : '',
      hasCopy: after !== null && after.classList.contains('kv-copy-btn'),
      railWidth: usable,
      // What the bar was TOLD to be, and where it actually landed. The first
      // proves the waterfall arithmetic reached the DOM at any rail width; the
      // second proves nothing escapes the rail it was drawn in.
      declaredOffset: bar ? parseFloat(bar.style.marginLeft) : null,
      declaredWidth: bar ? parseFloat(bar.style.width) : null,
      offsetFraction: barBox && usable ? (barBox.left - railBox.left) / usable : null,
      endFraction: barBox && usable ? (barBox.right - railBox.left) / usable : null,
      durationAlign: getComputedStyle(duration).textAlign,
      shareAlign: getComputedStyle(share).textAlign,
      durationFigures: getComputedStyle(duration).fontVariantNumeric,
      shareFigures: getComputedStyle(share).fontVariantNumeric,
      // A clipped label is a lost label; a wrapped one is not.
      nameClipped: name.scrollWidth - name.clientWidth,
      durationClipped: duration.scrollWidth - duration.clientWidth,
      shareClipped: share.scrollWidth - share.clientWidth,
      pastPane: Math.max(
        name.getBoundingClientRect().right,
        duration.getBoundingClientRect().right,
        share.getBoundingClientRect().right,
      ) - paneBox.right,
    };
  });
  return {
    rows,
    paneOverflow: pane.scrollWidth - pane.clientWidth,
    tableOverflow: table.scrollWidth - table.clientWidth,
    // The separate bar and the legend it needed are gone.
    strayBars: pane.querySelectorAll('.timing-bar-wrap, .timing-legend').length,
    // A tab stop for the table, not one per row.
    tabStops: Array.from(table.querySelectorAll('.kv-copy-btn')).filter((b) => b.tabIndex === 0).length,
  };
})()`;

// A drag across one row has to yield the row's data and nothing else, and each
// datum has to survive it whole.
const TIMING_ROW_SELECTION = `(() => {
  const names = Array.from(document.querySelectorAll('#res-timing .timing-table > .timing-name'));
  const name = names.find((el) => el.textContent === 'Wait (TTFB)');
  const share = name.nextElementSibling.nextElementSibling.nextElementSibling;
  // Across the WHOLE row, the control at its end included: that is the drag a
  // reader makes, and the control has to fall out of what it yields.
  const last = share.nextElementSibling && share.nextElementSibling.classList.contains('kv-copy-btn')
    ? share.nextElementSibling
    : share;
  const selection = window.getSelection();
  selection.removeAllRanges();
  const range = document.createRange();
  range.setStartBefore(name);
  range.setEndAfter(last);
  selection.addRange(range);
  const selected = selection.toString();
  selection.removeAllRanges();
  return selected;
})()`;

// Where the caveat sits now: inside the guide, ahead of the definitions.
const TIMING_GUIDE_ORDER = `(() => {
  const pane = document.querySelector('#res-timing');
  const guide = pane.querySelector('.timing-guidance');
  const note = guide.querySelector('.timing-evidence-note');
  return {
    notesInPane: pane.querySelectorAll('.timing-evidence-note').length,
    noteInsideGuide: guide.contains(note),
    childOrder: Array.from(guide.children).map((el) => el.tagName.toLowerCase()),
    noteText: note.textContent,
    // The table comes before the guide, so the data is what the pane shows first.
    tableBeforeGuide:
      pane.querySelector('.timing-table').compareDocumentPosition(guide) ===
      Node.DOCUMENT_POSITION_FOLLOWING,
  };
})()`;

browserTest(
  'the Timing pane is one waterfall table whose bars, shares and muted phases hold at every width',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      width: 1280,
      height: 800,
      initScript: LIVE_CAPTURE_INIT_SCRIPT,
    });
    const { cdp } = page;
    try {
      await waitForLiveNetworkListener(cdp);
      // Seven phases, the unaccounted remainder, and Total.
      expect(await evaluate(cdp, TIMING_TABLE_INJECT, true)).toBe(9);
      await settleLayout(cdp);

      // The caveat is the guide's first paragraph and the table leads the pane.
      expect(await evaluate(cdp, TIMING_GUIDE_ORDER)).toEqual({
        notesInPane: 1,
        noteInsideGuide: true,
        childOrder: ['summary', 'p', 'dl'],
        noteText:
          'Browser-observed timing phases help locate reported delay. They do not prove packet loss, cabling or RF faults, or a definitive root cause on the server.',
        tableBeforeGuide: true,
      });

      // A drag across a row carries the datum, never the control beside it.
      const selected = await evaluate(cdp, TIMING_ROW_SELECTION);
      expect([
        selected.indexOf('Wait (TTFB)') !== -1,
        selected.indexOf('800 ms') !== -1,
        selected.indexOf('80.0%') !== -1,
        selected.indexOf('Copy') !== -1,
      ]).toEqual([true, true, true, false]);

      // The same questions at four pane widths and again under a face two
      // sizes larger than any this machine has. Nothing below is a number a
      // font can move.
      for (const oversized of [false, true]) {
        if (oversized) {
          await evaluate(
            cdp,
            `(() => {
              const style = document.createElement('style');
              style.id = 'oversizedTimingProbe';
              style.textContent =
                '.timing-table,.timing-name,.timing-duration,.timing-share,.timing-table > .kv-copy-btn{font-size:24px !important;line-height:30px !important}';
              document.head.appendChild(style);
            })()`,
          );
          await settleLayout(cdp);
        }
        for (const width of [440, 520, 640, 760]) {
          await evaluate(cdp, `document.querySelector('#details').style.flexBasis = '${width}px'`);
          await settleLayout(cdp);
          const measured = await evaluate(cdp, TIMING_TABLE_MEASURE);
          const at = { oversized, width };

          // (a) Nothing overflows and nothing is clipped: a long name wraps.
          expect({ ...at, paneOverflow: measured.paneOverflow <= 1 }).toEqual({
            ...at,
            paneOverflow: true,
          });
          expect({ ...at, tableOverflow: measured.tableOverflow <= 1 }).toEqual({
            ...at,
            tableOverflow: true,
          });
          expect({
            ...at,
            clipped: measured.rows
              .filter((row) => row.nameClipped > 1 || row.durationClipped > 1 || row.shareClipped > 1)
              .map((row) => row.name),
          }).toEqual({ ...at, clipped: [] });
          expect({
            ...at,
            pastPane: measured.rows.filter((row) => row.pastPane > 1).map((row) => row.name),
          }).toEqual({ ...at, pastPane: [] });
          // Two numbers never touch. Stated as a property of every row, not as
          // a px width, so it holds under any face; and the cells' own padding
          // is read back, because it was declared and silently overridden.
          expect({
            ...at,
            touching: measured.rows
              .filter((row) => row.durationShareGap !== null && !(row.durationShareGap > 0))
              .map((row) => row.name),
          }).toEqual({ ...at, touching: [] });
          expect({
            ...at,
            unpadded: measured.rows
              .filter((row) => row.sharePaddingLeft === '0px' || row.namePaddingRight === '0px')
              .map((row) => row.name),
          }).toEqual({ ...at, unpadded: [] });
          // Not vacuous: the widest share, the one that fills its column and so
          // exposed the defect, is among the rows measured.
          expect({ ...at, widestShare: measured.rows.some((row) => row.share === '100.0%') }).toEqual({
            ...at,
            widestShare: true,
          });

          // (b) The waterfall, stated on what each bar was told to be: a bar
          // begins exactly where every phase before it ended. Declared, not
          // measured — a phase too small to draw is held at a 2px minimum so
          // it stays visible, and on a narrow rail that minimum swallows the
          // pixel difference between "offset by the phases above" and "drawn
          // from zero", which is the defect this check exists to catch.
          const bars = measured.rows.filter((row) => row.hasBar);
          let accumulated = 0;
          const outOfOrder = [];
          for (const row of bars) {
            if (Math.abs(row.declaredOffset - accumulated) > 0.2) outOfOrder.push(row.name);
            accumulated += row.declaredWidth;
          }
          expect({ ...at, outOfOrder, accumulated: accumulated <= 100.2 }).toEqual({
            ...at,
            outOfOrder: [],
            accumulated: true,
          });

          // And nothing drawn leaves the rail it was drawn in, at any width.
          expect({
            ...at,
            escaped: bars
              .filter((row) => row.endFraction > 1 + Math.max(0.005, 1.5 / row.railWidth))
              .map((row) => row.name),
          }).toEqual({ ...at, escaped: [] });

          // (c) The numbers are right-aligned tabular figures in both columns.
          expect({
            ...at,
            ragged: measured.rows
              .filter(
                (row) =>
                  row.durationAlign !== 'right' ||
                  row.shareAlign !== 'right' ||
                  row.durationFigures.indexOf('tabular-nums') === -1 ||
                  row.shareFigures.indexOf('tabular-nums') === -1,
              )
              .map((row) => row.name),
          }).toEqual({ ...at, ragged: [] });

          // (d) What each row says, and it is the same at every width: a phase
          // reported as zero is a muted '0 ms', a phase the capture never
          // reported says so instead of reading as a measured zero, a phase
          // under the formatter's resolution is marked rather than rounded to
          // '0 ms', and no muted row draws a bar.
          expect({
            ...at,
            rows: measured.rows.map((row) => [row.name, row.duration, row.share, row.muted, row.hasBar]),
          }).toEqual({
            ...at,
            rows: [
              ['Blocked', '0 ms', '0.0%', true, false],
              ['DNS', '< 1 ms', '< 0.1%', false, true],
              ['Connect', '40 ms', '4.0%', false, true],
              ['TLS (SSL)', 'not reported', '', true, false],
              ['Send', '10 ms', '1.0%', false, true],
              ['Wait (TTFB)', '800 ms', '80.0%', false, true],
              ['Receive', '50 ms', '5.0%', false, true],
              ['Unaccounted', '100 ms', '10.0%', false, true],
              ['Total', '1.00 s', '100.0%', false, false],
            ],
          });

          // (e) The bar carries the phase's own colour class — the one the
          // grid's waterfall column uses — so the two surfaces cannot drift.
          expect({ ...at, barClasses: bars.map((row) => row.barPhaseClass) }).toEqual({
            ...at,
            barClasses: [
              'timing-bar-seg timing-phase-dns',
              'timing-bar-seg timing-phase-connect',
              'timing-bar-seg timing-phase-send',
              'timing-bar-seg timing-phase-wait',
              'timing-bar-seg timing-phase-receive',
              'timing-bar-seg timing-bar-seg--rest',
            ],
          });

          // (f) Hovering a row states what the phase measures, in the words
          // the guide below uses, and every cell of the row carries it.
          const waitRow = measured.rows.find((row) => row.name === 'Wait (TTFB)');
          expect({ ...at, title: waitRow.title, spread: waitRow.titlesMatch }).toEqual({
            ...at,
            title:
              'Time waiting for the response to start after sending the request (commonly called TTFB).',
            spread: true,
          });

          // (g) A phase with no duration has nothing to copy; every other row
          // does, and the table is still one tab stop.
          expect({
            ...at,
            withoutCopy: measured.rows.filter((row) => !row.hasCopy).map((row) => row.name),
            tabStops: measured.tabStops,
            strayBars: measured.strayBars,
          }).toEqual({ ...at, withoutCopy: ['TLS (SSL)'], tabStops: 1, strayBars: 0 });

          // (h) Every row that draws a bar keys it with a swatch, the
          // Unaccounted row included, in the same paint class its bar uses;
          // muted rows and Total draw neither.
          expect({ ...at, dots: measured.rows.map((row) => [row.name, row.dotClass]) }).toEqual({
            ...at,
            dots: [
              ['Blocked', ''],
              ['DNS', 'timing-dot timing-phase-dns'],
              ['Connect', 'timing-dot timing-phase-connect'],
              ['TLS (SSL)', ''],
              ['Send', 'timing-dot timing-phase-send'],
              ['Wait (TTFB)', 'timing-dot timing-phase-wait'],
              ['Receive', 'timing-dot timing-phase-receive'],
              ['Unaccounted', 'timing-dot timing-dot--rest'],
              ['Total', ''],
            ],
          });

          // (i) The rail clips what it holds, so the 2px minimum a tiny phase
          // is drawn at cannot overshoot the rail's end at a high offset.
          expect({
            ...at,
            unclipped: measured.rows.filter((row) => row.railOverflow !== null && row.railOverflow !== 'hidden').map((row) => row.name),
            rails: measured.rows.filter((row) => row.railOverflow !== null).length,
          }).toEqual({ ...at, unclipped: [], rails: 8 });

          // (j) The row-end control sits on the row's own padding and hairline:
          // the .link-btn rule later in the file no longer wins the cascade
          // and zeroes its top padding, adds 4px on the right, or drops its
          // border. Compared with the name cell of the same row, never pinned
          // as a number.
          expect({
            ...at,
            misaligned: measured.rows
              .filter(
                (row) =>
                  row.copyPaddingTop !== null &&
                  (row.copyPaddingTop !== row.namePaddingTop ||
                    row.copyPaddingRight !== '0px' ||
                    row.copyBorderBottom !== row.nameBorderBottom),
              )
              .map((row) => [row.name, row.copyPaddingTop, row.copyPaddingRight, row.copyBorderBottom]),
          }).toEqual({ ...at, misaligned: [] });

          // (k) Line-height is font-relative in every cell, the control
          // included. Only outside the probe: the probe pins 30px on purpose.
          if (!oversized) {
            expect({
              ...at,
              offRatio: measured.rows
                .filter((row) => row.lineHeightRatios.some((value) => Math.abs(value - 1.4) > 0.01))
                .map((row) => [row.name, row.lineHeightRatios]),
            }).toEqual({ ...at, offRatio: [] });
          }
        }
      }

      // A capture that reported no phase at all — a HAR entry with no timings
      // block — is one fact, and the pane states it once instead of seven
      // "not reported" rows under a bar that is 100% unaccounted. The guide
      // stays, since it is what explains the phases the capture would have
      // listed.
      await evaluate(cdp, "document.querySelector('#details').style.flexBasis = ''");
      const unreported = await evaluate(
        cdp,
        `(async () => {
          const settle = () =>
            new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 60))));
          globalThis.__networkPlusLiveListener({
            startedDateTime: new Date(1704067201000).toISOString(),
            time: 40,
            request: { method: 'GET', url: 'https://timing.example.test/v1/untimed', httpVersion: 'HTTP/2', headers: [] },
            response: {
              status: 200,
              statusText: 'OK',
              httpVersion: 'HTTP/2',
              headers: [{ name: 'content-type', value: 'application/json' }],
              content: { size: 2, mimeType: 'application/json' },
            },
            getContent(callback) {
              callback('{}', '');
            },
          });
          await settle();
          document.querySelector('#tbody tr[data-row-id="2"]').click();
          await settle();
          const pane = document.querySelector('#res-timing');
          return {
            tables: pane.querySelectorAll('.timing-table').length,
            notReported: Array.from(pane.querySelectorAll('*')).filter((el) => el.textContent === 'not reported').length,
            heading: pane.querySelector('.kv-group-heading').textContent,
            message: Array.from(pane.querySelectorAll('.pane-empty')).map((el) => el.textContent),
            guides: pane.querySelectorAll('.timing-guidance').length,
            order: Array.from(pane.children).map((el) => el.className),
          };
        })()`,
        true,
      );
      expect(unreported).toEqual({
        tables: 0,
        notReported: 0,
        heading: 'Timing Breakdown',
        message: ['No timing phases were reported for this request.'],
        guides: 1,
        order: ['kv-group-heading', 'pane-empty', 'timing-guidance'],
      });
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS * 2,
);

browserTest(
  'inspector-led details follow real selected rows, timing evidence, body states and sanitized copy',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      width: 1440,
      height: 800,
      initScript: LIVE_CAPTURE_INIT_SCRIPT + CLIPBOARD_CAPTURE_INIT_SCRIPT,
    });
    const { cdp } = page;
    try {
      await cdp.send('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
      });
      await waitForLiveNetworkListener(cdp);
      const evidence = await evaluate(
        cdp,
        `(async () => {
          const waitFor = async (predicate) => {
            for (let attempt = 0; attempt < 80; attempt += 1) {
              if (predicate()) return;
              await new Promise((resolve) => setTimeout(resolve, 20));
            }
            throw new Error('Inspector content did not settle for the selected request.');
          };
          const cases = [
            { status: 200, body: '{"record":"first-marker"}', mime: 'application/json', time: 20, timings: { wait: 15, receive: 5 } },
            { status: 304, body: '', mime: 'text/plain', time: 0, timings: {} },
            { status: 404, body: '<img src=x onerror=alert(1)>', mime: 'text/plain', time: 36, timings: { wait: -1, receive: 0 } },
            { status: 503, body: '{"error":"last-marker"}', mime: 'application/json', time: 120, timings: { blocked: 20, wait: 30, receive: 10 } },
            { status: 0, body: '', mime: 'text/plain', time: -1, timings: { wait: 25 } },
            { status: 200, body: 'AAECAwQFBgcICQ==', encoding: 'base64', mime: 'application/octet-stream', size: 10, time: 25, timings: { wait: 10, receive: 15 } },
            { status: 200, body: 'large-marker' + 'x'.repeat(4200), mime: 'text/plain', time: 30, timings: { wait: 30 } },
          ];
          cases.forEach((item, index) => {
            globalThis.__networkPlusLiveListener({
              startedDateTime: new Date(1704067200000 + index * 1000).toISOString(),
              time: item.time,
              request: {
                method: 'GET',
                url: 'https://synthetic.example.test/fixture-' + index,
                httpVersion: 'HTTP/2',
                headers: [{ name: 'Accept', value: item.mime }],
              },
              response: {
                status: item.status,
                statusText: String(item.status),
                httpVersion: 'HTTP/2',
                headers: [
                  { name: 'Content-Type', value: item.mime },
                  { name: 'Authorization', value: 'synthetic-fixture-do-not-copy' },
                ],
                bodySize: item.size ?? item.body.length,
                content: {
                  size: item.size ?? item.body.length,
                  mimeType: item.mime,
                  text: item.body,
                  encoding: item.encoding,
                },
              },
              timings: item.timings,
            });
          });
          await waitFor(() => document.querySelectorAll('#tbody tr[data-row-id]').length === cases.length);
          const seen = [];
          for (let index = 0; index < cases.length; index += 1) {
            document.querySelector('#tbody tr[data-row-id="' + (index + 1) + '"]').click();
            await waitFor(() => {
              const pane = document.querySelector('#res-body');
              const body = cases[index].body;
              return document.querySelector('#tbody tr.selected')?.dataset.rowId === String(index + 1) &&
                pane.querySelector('.response-preview-heading') &&
                (body === '' ? pane.textContent.includes('(no response body)') :
                  body.startsWith('AAEC') ? !!pane.querySelector('.hex-dump') :
                    body.startsWith('large-marker') ? pane.textContent.includes('large-marker') :
                      pane.textContent.includes(body.replace(/^[^:]+:/, '').replace(/[{}"<>]/g, '').slice(0, 10)));
            });
            const overview = document.querySelector('#detailsTimingOverview');
            seen.push({
              status: document.querySelector('#tbody tr.selected .status-cell')?.textContent || '',
              previewHeading: document.querySelector('#res-body .response-preview-heading').textContent,
              previewText: document.querySelector('#res-body').textContent.slice(0, 150),
              overviewHidden: overview.hidden,
              overviewHeading: overview.querySelector('.details-timing-heading span')?.textContent || '',
              phases: [...overview.querySelectorAll('.details-timing-segment')].map((segment) =>
                [segment.className, parseFloat(segment.style.width)]),
              isJsonTree: !!document.querySelector('#res-body .json-tree'),
              isHexDump: !!document.querySelector('#res-body .hex-dump'),
              noInjectedImage: !document.querySelector('#res-body img'),
              largeToggle: !!document.querySelector('#res-body button.link-btn'),
              emptyCopyButtons: document.querySelectorAll('#res-body .copy-actions .copy-btn').length,
            });
          }
          const failed = document.querySelector('#tbody tr[data-row-id="4"]');
          failed.click();
          await waitFor(() => document.querySelector('#res-body').textContent.includes('last-marker'));
          const header = [...document.querySelectorAll('#res-headers .kv .key')].find((key) => key.textContent === 'Authorization');
          const copy = header?.nextElementSibling?.nextElementSibling;
          if (!copy?.classList.contains('kv-copy-btn')) throw new Error('The response header Copy control is missing.');
          copy.focus();
          copy.click();
          await waitFor(() => globalThis.__networkPlusCopied.length > 0);
          const copyResult = { value: globalThis.__networkPlusCopied.at(-1), visible: getComputedStyle(copy).opacity === '1' };
          document.querySelector('#filterBtn').click();
          const filterOpened = document.querySelector('#filterBtn').getAttribute('aria-expanded') === 'true';
          document.querySelector('#filterBtn').click();
          const filterClosed = document.querySelector('#filterBtn').getAttribute('aria-expanded') === 'false';
          const keyboardRow = document.querySelector('#tbody tr[data-row-id="4"]');
          keyboardRow.focus();
          keyboardRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
          const keyboardSelection = document.querySelector('#tbody tr.selected')?.dataset.rowId;
          document.querySelector('#clearBtn').click();
          return {
            seen,
            copyResult,
            filterOpened,
            filterClosed,
            keyboardSelection,
            clearedRows: document.querySelectorAll('#tbody tr[data-row-id]').length,
            clearedOverview: document.querySelector('#detailsTimingOverview').hidden,
            emptyHint: !document.querySelector('#inspectorEmptyState').hidden,
            reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
            rootOverflow: document.documentElement.scrollWidth - innerWidth,
            rowHeight: document.querySelector('#tbody tr[data-row-id]')?.getBoundingClientRect().height ?? null,
          };
        })()`,
        true,
      );
      expect(evidence.seen.map((entry) => entry.status)).toEqual(['200', '304', '404', '503', '0', '200', '200']);
      const expectedPreviewHeading = await evaluate(
        cdp,
        "document.documentElement.lang === 'ja' ? 'レスポンスプレビュー' : 'Response preview'",
      );
      expect(evidence.seen.every((entry) => entry.previewHeading === expectedPreviewHeading)).toBe(true);
      expect(evidence.seen[0]).toMatchObject({ overviewHidden: false, isJsonTree: true });
      expect(evidence.seen[0].phases.map(([className]) => className)).toEqual([
        'details-timing-segment timing-phase-wait',
        'details-timing-segment timing-phase-receive',
      ]);
      expect(evidence.seen[1]).toMatchObject({ overviewHidden: true, emptyCopyButtons: 0 });
      expect(evidence.seen[2]).toMatchObject({ overviewHidden: false, noInjectedImage: true });
      expect(evidence.seen[2].phases[0][0]).toBe('details-timing-segment details-timing-segment--unaccounted');
      expect(evidence.seen[3].phases.at(-1)).toEqual([
        'details-timing-segment details-timing-segment--unaccounted',
        50,
      ]);
      expect(evidence.seen[4].overviewHeading).toBe('Reported phases');
      expect(evidence.seen[5]).toMatchObject({ isHexDump: true, overviewHidden: false });
      expect(evidence.seen[6]).toMatchObject({ largeToggle: true, overviewHidden: false });
      expect(evidence.copyResult).toEqual({ value: '[REDACTED]', visible: true });
      expect(evidence).toMatchObject({
        filterOpened: true,
        filterClosed: true,
        keyboardSelection: '3',
        clearedRows: 0,
        clearedOverview: true,
        emptyHint: true,
        reducedMotion: true,
        rootOverflow: 0,
      });
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

// One row of the invariant table. 'exact' means the header renders the whole
// truth; 'marked' means it renders less and says so. Anything else is a lie
// and is returned verbatim so the failure names the width that produced it.
//
// Marked is judged PER PART, never once for the whole row. Accepting a marker
// anywhere let a capped host license a silently shortened path: the ad-tech
// row painted "securepubads.example.test/final-segment.js" across the whole
// 400-440px band and this table called it 'marked', because the host's own
// CSS ellipsis stood in for the mark the path had lost.
function classifyDetailsTitleRender(fixture, measured) {
  const rendered = measured.method + ' ' + measured.host + measured.path + measured.queryChip;
  const truth =
    fixture.method + ' ' + fixture.host + fixture.pathname + (fixture.queryCount ? '?' + fixture.queryCount : '');
  if (rendered === truth) return 'exact';
  const hostMarked = measured.host === fixture.host || measured.hostEllipsised;
  const pathMarked =
    measured.path === fixture.pathname || measured.path.indexOf('…') !== -1 || measured.pathEllipsised;
  return hostMarked && pathMarked ? 'marked' : 'UNMARKED: ' + rendered;
}

browserTest(
  'the details header is either the whole URL or visibly truncated, at every pane width in both languages',
  async () => {
    const table = [];
    // One browser for both languages: the language is stored and the document
    // reloaded, which hands the second pass the same fresh page a second
    // launch handed it with one fewer spawn to fail on.
    const page = await launchPanelPage({
      executable: browserExecutable,
      width: 1280,
      height: 800,
      initScript: LIVE_CAPTURE_INIT_SCRIPT,
    });
    const { cdp } = page;
    try {
      for (const [languageIndex, language] of DETAILS_TITLE_LANGUAGES.entries()) {
        if (languageIndex > 0) {
          await reloadInLanguage(page, language);
          // The pane-width sweep leaves the window at its last size; the next
          // language starts from the same window a fresh launch started from.
          await cdp.send('Emulation.setDeviceMetricsOverride', {
            width: 1280,
            height: 800,
            deviceScaleFactor: 1,
            mobile: false,
          });
        }
        await waitForLiveNetworkListener(cdp);
        expect(await evaluate(cdp, DETAILS_TITLE_FIXTURE_INJECT, true)).toBe(DETAILS_TITLE_FIXTURES.length);
        expect(await evaluate(cdp, 'document.documentElement.lang')).toBe(language);
        for (let index = 0; index < DETAILS_TITLE_FIXTURES.length; index += 1) {
          const fixture = DETAILS_TITLE_FIXTURES[index];
          await evaluate(cdp, `document.querySelector('#tbody tr[data-row-id="${index + 1}"]').click()`);
          await settleLayout(cdp);
          for (const paneWidth of DETAILS_TITLE_PANE_WIDTHS) {
            // The pane cannot be wider than the window that holds it, so the
            // window grows with it; the grid keeps a constant share beside it.
            await cdp.send('Emulation.setDeviceMetricsOverride', {
              width: paneWidth + 480,
              height: 800,
              deviceScaleFactor: 1,
              mobile: false,
            });
            await settleLayout(cdp);
            await evaluate(cdp, `document.querySelector('#details').style.flexBasis = '${paneWidth}px'`);
            await settleLayout(cdp);
            const measured = await evaluate(cdp, DETAILS_TITLE_INVARIANT_MEASURE);
            table.push({
              row: fixture.label,
              lang: language,
              pane: measured.paneWidth,
              verdict: classifyDetailsTitleRender(fixture, measured),
              path: measured.path,
              hostMark: measured.hostEllipsised,
              // The chip is a count in every cell of the table, so it is not
              // a URL claim and cannot be the thing that lies.
              chip: measured.queryChip,
              titleOverflows: measured.titleOverflows,
            });
          }
        }
      }
    } finally {
      await page.close();
    }

    expect(table).toHaveLength(
      DETAILS_TITLE_LANGUAGES.length * DETAILS_TITLE_FIXTURES.length * DETAILS_TITLE_PANE_WIDTHS.length,
    );
    // The property. Every cell is one of the two legal cases and no cell
    // renders a URL the request never had.
    expect(table.filter((cell) => cell.verdict !== 'exact' && cell.verdict !== 'marked')).toEqual([]);
    // Both cases really occur, so the property is not vacuously satisfied by
    // a matrix in which nothing is ever truncated (or never fits).
    expect(table.some((cell) => cell.verdict === 'exact')).toBe(true);
    expect(table.some((cell) => cell.verdict === 'marked')).toBe(true);
    // The query chip is a count at every width — never the query text, which
    // is the one thing in the row that could claim parameters that never were.
    for (const cell of table) {
      const fixture = DETAILS_TITLE_FIXTURES.find((candidate) => candidate.label === cell.row);
      expect([cell.row, cell.pane, cell.lang, cell.chip]).toEqual([
        cell.row,
        cell.pane,
        cell.lang,
        fixture.queryCount ? '?' + fixture.queryCount : '',
      ]);
      // Nothing is pushed out of the header's own box at any width.
      expect([cell.row, cell.pane, cell.lang, cell.titleOverflows]).toEqual([cell.row, cell.pane, cell.lang, false]);
    }
    // The endpoint name is the token the rule protects: whenever the path is
    // shortened at all it either still ends on the whole last segment, or the
    // segment itself did not fit and its head gave way behind a leading '…'.
    for (const cell of table) {
      const fixture = DETAILS_TITLE_FIXTURES.find((candidate) => candidate.label === cell.row);
      const slash = fixture.pathname.lastIndexOf('/');
      const endpoint = slash > 0 ? fixture.pathname.slice(slash) : fixture.pathname;
      const keepsEndpoint =
        cell.path === fixture.pathname || cell.path.endsWith(endpoint) || cell.path.charAt(0) === '…';
      expect([cell.row, cell.pane, cell.lang, cell.path, keepsEndpoint]).toEqual([
        cell.row,
        cell.pane,
        cell.lang,
        cell.path,
        true,
      ]);
    }
  },
  TEST_TIMEOUT_MS * 3,
);

// Tier 2 tabs-and-panes: tabs signal what their pane holds and fall back to
// Headers for an empty pick, Body/Raw carry one top toolbar, the JSON tree
// aligns and folds, and Raw splits the request line above a highlighted body.
const TAB_SIGNAL_MEASURE = (barId) => `(() => {
  const bar = document.querySelector('#${barId}');
  return Array.from(bar.querySelectorAll('.tab-btn')).map((button) => ({
    tab: button.dataset.tab,
    count: button.dataset.count ?? null,
    empty: button.classList.contains('is-empty'),
    active: button.classList.contains('active'),
    selected: button.getAttribute('aria-selected'),
    label: button.textContent,
    opacity: getComputedStyle(button).opacity,
    marker: getComputedStyle(button, '::after').content,
  }));
})()`;

const PANE_EMPTY_MEASURE = (paneId) => `(() => {
  const pane = document.querySelector('#${paneId}');
  const message = pane.querySelector('.pane-empty');
  return message
    ? { text: message.textContent, fontSize: getComputedStyle(message).fontSize, color: getComputedStyle(message).color, muted: getComputedStyle(document.documentElement).getPropertyValue('--text-muted').trim() }
    : { text: pane.textContent.slice(0, 40), fontSize: null, color: null, muted: null };
})()`;

const TAB_SIGNAL_THEMES = [
  { name: 'system-light', dataTheme: null, systemTheme: 'light' },
  { name: 'system-dark', dataTheme: null, systemTheme: 'dark' },
  { name: 'forced-light', dataTheme: 'light', systemTheme: 'dark' },
  { name: 'forced-dark', dataTheme: 'dark', systemTheme: 'light' },
];

async function assertInspectorTabPresentation(cdp, phase) {
  for (const theme of TAB_SIGNAL_THEMES) {
    await cdp.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: theme.systemTheme }],
    });
    await evaluate(
      cdp,
      theme.dataTheme
        ? `document.documentElement.setAttribute('data-theme', '${theme.dataTheme}')`
        : "document.documentElement.removeAttribute('data-theme')",
    );
    await evaluate(
      cdp,
      'new Promise(resolve => requestAnimationFrame(() => setTimeout(() => requestAnimationFrame(resolve), 180)))',
      true,
    );
    const tabs = await evaluate(cdp, TAB_SIGNAL_PRESENTATION_MEASURE);
    expect([phase, theme.name, tabs.length]).toEqual([phase, theme.name, 10]);
    expect(tabs.filter((tab) => tab.counted).map((tab) => tab.tab)).toEqual(COUNTED_INSPECTOR_TABS);
    for (const tab of tabs) {
      expect({
        phase, theme: theme.name, tab: tab.tab, opacity: tab.opacity,
        labelRatio: tab.labelRatio, passes: tab.labelRatio >= 4.5,
      }).toEqual({
        phase, theme: theme.name, tab: tab.tab, opacity: '1',
        labelRatio: tab.labelRatio, passes: true,
      });
      expect([phase, theme.name, tab.tab, tab.transitionProperty.split(',').map((value) => value.trim()).includes('color')]).toEqual([
        phase, theme.name, tab.tab, false,
      ]);
      expect([tab.selected, tab.tabIndex]).toEqual([String(tab.active), tab.active ? 0 : -1]);
      if (!tab.counted && !tab.empty) {
        expect([phase, theme.name, tab.tab, tab.marker]).toEqual([phase, theme.name, tab.tab, 'none']);
        continue;
      }
      const expectedMarker = tab.counted ? JSON.stringify(tab.count) : '"\u2013"';
      expect([
        phase, theme.name, tab.tab, tab.marker, tab.markerRatio >= 4.5,
        tab.markerBackgroundOpaque, tab.markerBorderStyle, tab.markerBorderWidth,
        tab.markerRadius, tab.markerMargin,
      ]).toEqual([
        phase, theme.name, tab.tab, expectedMarker, true, true,
        tab.counted ? 'solid' : 'dashed', '1px', '6px', '6px',
      ]);
    }
    const nonzero = tabs.find((tab) => tab.counted && !tab.empty);
    const zero = tabs.find((tab) => tab.counted && tab.empty);
    if (nonzero && zero) expect(nonzero.markerColor).not.toBe(zero.markerColor);
  }
  await cdp.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-color-scheme', value: 'light' }],
  });
  await evaluate(cdp, "document.documentElement.removeAttribute('data-theme')");
}

browserTest(
  'tabs carry counts, mark an empty pane instead of dimming it, and fall back to Headers without losing the picked tab',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      width: 1280,
      height: 800,
      initScript: LIVE_CAPTURE_INIT_SCRIPT + CLIPBOARD_CAPTURE_INIT_SCRIPT,
    });
    const { cdp } = page;
    try {
      await waitForLiveNetworkListener(cdp);
      const injected = await evaluate(
        cdp,
        `(async () => {
          const settle = () =>
            new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 60))));
          const query = Array.from({ length: 31 }, (_u, i) => 'p' + i + '=v' + i).join('&');
          const operation = 'query Viewer {\\n  viewer {\\n    id\\n    name\\n  }\\n}';
          const body = JSON.stringify({
            query: operation,
            variables: { input: { filters: { deep: { level: 3 } } }, ids: Array.from({ length: 30 }, (_u, i) => i) },
            note: 'n'.repeat(130),
          });
          const entries = [
            {
              request: { method: 'GET', url: 'https://securepubads.example.test/gampad/ads?' + query, headers: [{ name: 'Accept', value: '*/*' }] },
              response: { status: 200, statusText: 'OK', headers: [{ name: 'content-type', value: 'text/javascript' }] },
              content: 'ok();',
            },
            {
              request: {
                method: 'POST',
                url: 'https://api.example.test/graphql',
                headers: [
                  { name: 'Content-Type', value: 'application/json' },
                  { name: 'Cookie', value: 'a=1; b=2; c=3' },
                ],
                postData: { mimeType: 'application/json', text: body },
              },
              response: {
                status: 200,
                statusText: 'OK',
                headers: [
                  { name: 'content-type', value: 'application/json' },
                  { name: 'set-cookie', value: 'sid=1; Path=/' },
                  { name: 'set-cookie', value: 'theme=dark; Path=/' },
                ],
              },
              content: '{"data":{"viewer":{"id":"u1","name":"Ada"}}}',
            },
            {
              request: { method: 'GET', url: 'https://api.example.test/ping', headers: [] },
              response: { status: 204, statusText: 'No Content', headers: [{ name: 'content-type', value: 'text/plain' }] },
              content: '',
            },
          ];
          entries.forEach((entry, index) => {
            globalThis.__networkPlusLiveListener({
              startedDateTime: new Date(1704067200000 + index * 1000).toISOString(),
              time: 40 + index,
              request: { ...entry.request, httpVersion: 'HTTP/1.1' },
              response: { ...entry.response, httpVersion: 'HTTP/1.1', content: { size: entry.content.length, mimeType: entry.response.headers[0].value } },
              getContent(callback) {
                callback(entry.content, '');
              },
            });
          });
          await settle();
          return { rows: document.querySelectorAll('#tbody tr[data-row-id]').length, body, operation };
        })()`,
        true,
      );
      expect(injected.rows).toBe(3);

      // The POST row: three cookies, no query string, a body.
      await evaluate(
        cdp,
        `(() => {
          document.querySelector('#tbody tr[data-row-id="2"]').click();
          document.querySelector('#req-tab-cookies').click();
          document.querySelector('#res-tab-cookies').click();
        })()`,
      );
      await settleLayout(cdp);
      const postTabs = await evaluate(cdp, TAB_SIGNAL_MEASURE('req-tab-bar'));
      expect(postTabs.map((tab) => [tab.tab, tab.count, tab.empty, tab.active])).toEqual([
        ['req-headers', null, false, false],
        ['req-body', null, false, false],
        ['req-query', '0', true, false],
        ['req-cookies', '3', false, true],
        ['req-raw', null, false, false],
      ]);
      // The count lives in CSS, so the accessible name stays the bare label.
      expect(postTabs.map((tab) => tab.label)).toEqual(['Headers', 'Body', 'Query', 'Cookies', 'Raw']);
      // The empty tab is signalled by the marker after its label, never by a
      // dimmed one: it stays clickable, so its label is interactive text and
      // opacity:.55 put it below AA in both themes. Query counts parameters,
      // so its empty marker is a real 0.
      expect(postTabs.find((tab) => tab.tab === 'req-query')).toMatchObject({ opacity: '1', marker: '"0"' });
      expect(postTabs.find((tab) => tab.tab === 'req-cookies')).toMatchObject({ opacity: '1', marker: '"3"' });
      expect(postTabs.find((tab) => tab.tab === 'req-headers')).toMatchObject({ opacity: '1', marker: 'none' });
      const postQuery = await evaluate(cdp, PANE_EMPTY_MEASURE('req-query'));
      expect(postQuery.text).toBe('No query parameters — this POST carries its data in Body');
      expect(postQuery.fontSize).toBe('12px');
      const postResTabs = await evaluate(cdp, TAB_SIGNAL_MEASURE('res-tab-bar'));
      expect(postResTabs.find((tab) => tab.tab === 'res-cookies')).toMatchObject({ count: '2', empty: false, active: true });
      await assertInspectorTabPresentation(cdp, 'counted-active');

      // The GET row has no cookies: the picked Cookies tabs take the empty
      // marker, Headers shows on both halves, and Query announces its 31
      // parameters.
      await evaluate(cdp, "document.querySelector('#tbody tr[data-row-id=\"1\"]').click()");
      await settleLayout(cdp);
      const getTabs = await evaluate(cdp, TAB_SIGNAL_MEASURE('req-tab-bar'));
      expect(getTabs.map((tab) => [tab.tab, tab.count, tab.empty, tab.active, tab.selected])).toEqual([
        ['req-headers', null, false, true, 'true'],
        ['req-body', null, true, false, 'false'],
        ['req-query', '31', false, false, 'false'],
        ['req-cookies', '0', true, false, 'false'],
        ['req-raw', null, false, false, 'false'],
      ]);
      expect(getTabs.find((tab) => tab.tab === 'req-cookies')).toMatchObject({ opacity: '1', marker: '"0"' });
      // Body counts nothing — it holds one document — so its empty marker is
      // an en dash, not a "0" that would read as a count of zero items.
      expect(getTabs.find((tab) => tab.tab === 'req-body')).toMatchObject({ opacity: '1', marker: '"\u2013"' });
      const getCookies = await evaluate(cdp, PANE_EMPTY_MEASURE('req-cookies'));
      expect(getCookies.text).toBe('No cookies were sent');
      expect(getCookies.fontSize).toBe('12px');
      expect(await evaluate(cdp, PANE_EMPTY_MEASURE('req-query'))).toMatchObject({ fontSize: null });
      const getResTabs = await evaluate(cdp, TAB_SIGNAL_MEASURE('res-tab-bar'));
      expect(getResTabs.find((tab) => tab.tab === 'res-cookies')).toMatchObject({ count: '0', empty: true, active: false });
      expect(getResTabs.find((tab) => tab.tab === 'res-headers').active).toBe(true);
      expect((await evaluate(cdp, PANE_EMPTY_MEASURE('res-cookies'))).text).toBe('No set-cookie headers');
      expect((await evaluate(cdp, PANE_EMPTY_MEASURE('req-body'))).text).toBe('No request body');
      // A tab marked empty still opens on click.
      await evaluate(cdp, "document.querySelector('#req-tab-cookies').click()");
      expect(await evaluate(cdp, "document.querySelector('#req-cookies').classList.contains('active')")).toBe(true);
      await evaluate(cdp, "document.querySelector('#req-tab-headers').click()");
      await evaluate(cdp, "document.querySelector('#req-tab-cookies').click()");
      await evaluate(cdp, "document.querySelector('#res-tab-cookies').click()");
      await assertInspectorTabPresentation(cdp, 'empty-active');

      // The response half stamps Body and Raw too, once the cached body has
      // landed — until this the bar was given only the cookies count, so an
      // empty response Body never took the marker the request Body does. A
      // 204 leaves Body with nothing; Raw still holds the status line and the
      // headers, so it is not empty.
      await evaluate(cdp, "document.querySelector('#tbody tr[data-row-id=\"3\"]').click()");
      await settleLayout(cdp);
      const emptyBodyTabs = await evaluate(cdp, TAB_SIGNAL_MEASURE('res-tab-bar'));
      // Five response tabs in reading order, Preview folded into Body: what
      // came back, then what it holds, then when and with what cookies, then
      // the wire. The array pins the order as well as the signals.
      expect(emptyBodyTabs.map((tab) => [tab.tab, tab.count, tab.empty])).toEqual([
        ['res-headers', null, false],
        ['res-body', null, true],
        ['res-timing', null, false],
        ['res-cookies', '0', true],
        ['res-raw', null, false],
      ]);
      // Body counts nothing, so its empty marker is the en dash — the same
      // rule the request half's Body follows.
      expect(emptyBodyTabs.find((tab) => tab.tab === 'res-body')).toMatchObject({
        opacity: '1',
        marker: '"\u2013"',
      });
      expect(emptyBodyTabs.find((tab) => tab.tab === 'res-raw')).toMatchObject({ marker: 'none' });
      await assertInspectorTabPresentation(cdp, 'uncounted-empty');

      // Back on the POST row the fallback has not overwritten the pick: the
      // Cookies tabs come back on both halves.
      await evaluate(cdp, "document.querySelector('#tbody tr[data-row-id=\"2\"]').click()");
      await settleLayout(cdp);
      expect(await evaluate(cdp, "document.querySelector('#req-cookies').classList.contains('active')")).toBe(true);
      expect(await evaluate(cdp, "document.querySelector('#res-cookies').classList.contains('active')")).toBe(true);

      // Badge spacing may make the bar scroll on a narrow panel, but cannot
      // grow the document or hide a tab reached by keyboard navigation.
      for (const width of [320, 375, 440, 1280]) {
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width, height: 800, deviceScaleFactor: 1, mobile: false,
        });
        await settleLayout(cdp);
        const frame = await evaluate(
          cdp,
          `(() => {
            const details = document.getElementById('details');
            return {
              documentOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
              detailsOverflow: details.scrollWidth - details.clientWidth,
            };
          })()`,
        );
        expect([width, frame.documentOverflow <= 1, frame.detailsOverflow <= 1]).toEqual([width, true, true]);
        for (const barId of ['req-tab-bar', 'res-tab-bar']) {
          await evaluate(cdp, `document.querySelector('#${barId} .tab-btn.active').focus()`);
          await pressKey(cdp, 'End', 'End', 35);
          await settleLayout(cdp);
          const end = await evaluate(
            cdp,
            `(() => {
              const bar = document.getElementById('${barId}');
              const selected = bar.querySelector('.tab-btn[aria-selected="true"]');
              const b = bar.getBoundingClientRect();
              const r = selected.getBoundingClientRect();
              return {
                focused: document.activeElement === selected,
                tab: selected.dataset.tab,
                visible: r.left >= b.left - 1 && r.right <= b.right + 1,
                scrollable: bar.scrollWidth > bar.clientWidth,
                scrollLeft: bar.scrollLeft,
              };
            })()`,
          );
          expect([width, barId, end.focused, end.tab, end.visible]).toEqual([
            width, barId, true, barId === 'req-tab-bar' ? 'req-raw' : 'res-raw', true,
          ]);
          if (end.scrollable) expect([width, barId, end.scrollLeft > 0]).toEqual([width, barId, true]);
          await pressKey(cdp, 'Home', 'Home', 36);
          await pressKey(cdp, 'ArrowRight', 'ArrowRight', 39);
          const next = await evaluate(
            cdp,
            `(() => {
              const bar = document.getElementById('${barId}');
              const selected = bar.querySelector('.tab-btn[aria-selected="true"]');
              return { focused: document.activeElement === selected, tab: selected.dataset.tab };
            })()`,
          );
          expect([width, barId, next.focused, next.tab]).toEqual([
            width, barId, true, barId === 'req-tab-bar' ? 'req-body' : 'res-body',
          ]);
        }
      }

      // Clearing the capture empties the panes and their tab signals, so
      // nothing stale survives into the next recording.
      await evaluate(cdp, "document.querySelector('#clearBtn').click()");
      await settleLayout(cdp);
      expect(await evaluate(cdp, "document.querySelectorAll('#tbody tr[data-row-id]').length")).toBe(0);
      const cleared = await evaluate(cdp, TAB_SIGNAL_MEASURE('req-tab-bar'));
      expect(cleared.every((tab) => tab.count === null && !tab.empty)).toBe(true);
      expect(await evaluate(cdp, "document.querySelector('#req-cookies').textContent")).toBe('');
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

const PANE_TOOLBAR_MEASURE = (paneId) => `(() => {
  const pane = document.querySelector('#${paneId}');
  const area = pane.parentElement;
  const bar = pane.firstElementChild;
  const barRect = bar.getBoundingClientRect();
  const areaRect = area.getBoundingClientRect();
  const content = bar.nextElementSibling;
  return {
    barClass: bar.className,
    position: getComputedStyle(bar).position,
    top: getComputedStyle(bar).top,
    barTopOffset: Math.round(barRect.top - areaRect.top),
    barLeftOffset: Math.round(barRect.left - areaRect.left),
    barWidthDelta: Math.round(area.clientWidth - barRect.width),
    barHeight: Math.round(barRect.height),
    copyLabels: Array.from(bar.querySelectorAll('.copy-actions .copy-btn')).map((button) => button.textContent),
    copyRight: Math.round(areaRect.left + area.clientWidth - bar.querySelector('.copy-actions').getBoundingClientRect().right),
    strayCopyActions: pane.querySelectorAll(':scope > .copy-actions').length,
    contentTopGap: content ? Math.round(content.getBoundingClientRect().top - barRect.bottom) : null,
    contentClass: content ? content.className : null,
    lastChildIsBar: pane.lastElementChild === bar,
    scrollTop: area.scrollTop,
    scrollable: area.scrollHeight > area.clientHeight,
  };
})()`;

// The 440px pane's toolbar, and the rows its parts land on. A cluster row is
// keyed on the vertical centre: the count is shorter than the buttons beside
// it, so its box top differs by a few pixels on the same row.
const PANE_TOOLBAR_NARROW_MEASURE = `(() => {
  const pane = document.querySelector('#res-body');
  const area = pane.parentElement;
  const bar = pane.firstElementChild;
  const barRect = bar.getBoundingClientRect();
  const copy = bar.querySelector('.copy-actions').getBoundingClientRect();
  const input = bar.querySelector('.pane-search-input').getBoundingClientRect();
  const copyButtons = Array.from(bar.querySelectorAll('.copy-btn'));
  const navButtons = Array.from(bar.querySelectorAll('.pane-search-nav:not(.pane-search-expand):not(.pane-search-close)'));
  const cluster = Array.from(bar.querySelectorAll('.pane-search-count,.pane-search-nav:not(.pane-search-close)')).filter(
    (element) => !element.hidden && element.getBoundingClientRect().width > 0,
  );
  const rowsOf = (elements) => {
    const centres = [];
    for (const element of elements) {
      const rect = element.getBoundingClientRect();
      const centre = rect.top + rect.height / 2;
      if (!centres.some((known) => Math.abs(known - centre) < 8)) centres.push(centre);
    }
    return centres.length;
  };
  return {
    detailsWidth: Math.round(document.querySelector('#details').getBoundingClientRect().width),
    expandHidden: bar.querySelector('.pane-search-expand').hidden,
    flexWrap: getComputedStyle(bar).flexWrap,
    barOverflow: bar.scrollWidth - bar.clientWidth,
    paneOverflow: pane.scrollWidth - pane.clientWidth,
    areaOverflow: area.scrollWidth - area.clientWidth,
    barHeight: Math.round(barRect.height),
    copyOnSecondRow: Math.round(copy.top) > Math.round(input.bottom),
    copyRight: Math.round(barRect.right - copy.right),
    scrollPaddingTop: getComputedStyle(area).scrollPaddingTop,
    // The labels are gone from the paint but not from the name: the Japanese
    // pair alone made this bar 63px tall in every pane, query or no query.
    copyLabelDisplay: copyButtons.map((button) => {
      const label = button.querySelector('.copy-btn-label');
      return label ? getComputedStyle(label).display : null;
    }),
    copyIcons: copyButtons.map((button) => getComputedStyle(button, '::before').content),
    copyNames: copyButtons.map((button) => button.getAttribute('aria-label')),
    copyTitles: copyButtons.map((button) => button.title),
    copyText: copyButtons.map((button) => button.textContent),
    // The count and its two nav buttons are one control: one row, or they
    // wrap together. Flat in the bar, the up arrow landed on row 1 and the
    // down arrow of the same control on row 2.
    navRows: rowsOf(navButtons),
    clusterRows: rowsOf(cluster),
    navGroupWraps: bar.querySelector('.pane-search-nav-group')
      ? getComputedStyle(bar.querySelector('.pane-search-nav-group')).flexWrap
      : null,
  };
})()`;

browserTest(
  'Body and Raw pane regex errors are visible, associated with their inputs and recover in both languages',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      width: 1280,
      height: 800,
      initScript: LIVE_CAPTURE_INIT_SCRIPT,
    });
    const { cdp } = page;
    try {
      await waitForLiveNetworkListener(cdp);
      const observed = await evaluate(
        cdp,
        `(async () => {${WAIT_FOR_IN_PAGE}
          const responseText = '{"result":"needle"}';
          globalThis.__networkPlusLiveListener({
            startedDateTime: '2026-01-15T12:00:00.000Z',
            time: 20,
            request: {
              method: 'POST',
              url: 'https://api.example.test/v1/search',
              headers: [{ name: 'content-type', value: 'application/json' }],
              postData: { mimeType: 'application/json', text: '{"query":"needle"}' },
            },
            response: {
              status: 200,
              statusText: 'OK',
              headers: [{ name: 'content-type', value: 'application/json' }],
              content: { size: responseText.length, mimeType: 'application/json' },
            },
            getContent(callback) { callback(responseText, ''); },
          });
          await waitFor(() => !!document.querySelector('#tbody tr[data-row-id="1"]'), 1200);
          document.querySelector('#tbody tr[data-row-id="1"]').click();
          const paneIds = ['req-body', 'req-raw', 'res-body', 'res-raw'];
          if (!await waitFor(() => paneIds.every((id) =>
            !!document.querySelector('#' + id + ' .pane-search-input')) &&
            document.querySelector('#res-raw').textContent.includes('needle'), 1200)) {
            throw new Error('The captured POST and JSON response did not populate all Body/Raw panes.');
          }
          document.querySelector('#searchOptRegexBtn').click();
          const regexPressed = document.querySelector('#searchOptRegexBtn').getAttribute('aria-pressed');
          const snapshot = (id) => {
            const pane = document.getElementById(id);
            const input = pane.querySelector('.pane-search-input');
            const descriptionId = input.getAttribute('aria-describedby');
            const error = descriptionId
              ? document.getElementById(descriptionId)
              : pane.querySelector('.pane-search-error');
            return {
              query: input.value,
              hidden: pane.querySelector('.pane-search-controls').hidden,
              errorClass: input.classList.contains('pane-search-input-error'),
              focusedTab: document.activeElement?.id || '',
              count: pane.querySelector('.pane-search-count').textContent,
              hits: pane.querySelectorAll('mark.pane-search-hit').length,
              navDisabled: Array.from(pane.querySelectorAll('.pane-search-nav:not(.pane-search-expand):not(.pane-search-close)'))
                .every((button) => button.disabled),
              invalid: input.getAttribute('aria-invalid'),
              descriptionId,
              description: error?.textContent || '',
              errorRole: error?.getAttribute('role') || null,
              errorVisible: !!error && error.getBoundingClientRect().height > 1,
              errorInPane: !!error && error.closest('.tab-pane') === pane,
              title: input.title,
              focused: document.activeElement === input,
            };
          };
          const type = async (id, value, ready) => {
            const pane = document.getElementById(id);
            const input = document.querySelector('#' + id + ' .pane-search-input');
            if (pane.querySelector('.pane-search-controls').hidden) {
              const tab = document.querySelector('#' + id.replace('-', '-tab-'));
              tab.focus();
              tab.dispatchEvent(new KeyboardEvent('keydown', {
                key: 'f', ctrlKey: true, bubbles: true, cancelable: true,
              }));
            }
            input.focus();
            input.value = value;
            input.dispatchEvent(new Event('input', { bubbles: true }));
            if (!await waitFor(() => ready(snapshot(id)), 1000)) {
              throw new Error('Pane search did not update for ' + id + ': ' + value +
                '; last state ' + JSON.stringify(snapshot(id)));
            }
            return snapshot(id);
          };
          const english = {};
          for (const id of paneIds) {
            document.querySelector('#' + id.replace('-', '-tab-')).click();
            const valid = await type(id, 'needle', (state) => state.hits === 1);
            const invalid = await type(id, '[', (state) =>
              state.title.startsWith('Invalid regular expression:') && state.hits === 0);
            const pane = document.getElementById(id);
            const input = pane.querySelector('.pane-search-input');
            const tab = document.querySelector('#' + id.replace('-', '-tab-'));
            const open = () => {
              tab.focus();
              tab.dispatchEvent(new KeyboardEvent('keydown', {
                key: 'f', ctrlKey: true, bubbles: true, cancelable: true,
              }));
            };
            pane.querySelector('.pane-search-close').click();
            const closed = snapshot(id);
            open();
            const reopened = snapshot(id);
            const corrected = await type(id, 'needle', (state) =>
              state.hits === 1 && state.invalid === null);
            await type(id, '[', (state) => state.invalid === 'true');
            const escape = () => input.dispatchEvent(new KeyboardEvent('keydown', {
              key: 'Escape', bubbles: true, cancelable: true,
            }));
            escape();
            const escapeCleared = snapshot(id);
            escape();
            const escapeClosed = snapshot(id);
            open();
            // Close while an invalid query is still waiting on the debounce.
            input.value = '[';
            input.dispatchEvent(new Event('input', { bubbles: true }));
            pane.querySelector('.pane-search-close').click();
            // Deliberately cross the 150ms debounce to detect stale callbacks.
            await new Promise((resolve) => setTimeout(resolve, 220));
            const delayedClosed = snapshot(id);
            const missing = await type(id, 'absent', (state) => state.count === 'No matches');
            english[id] = { valid, invalid, closed, reopened, corrected, escapeCleared, escapeClosed, delayedClosed, missing };
          }
          const language = document.querySelector('#langSelect');
          language.value = 'ja';
          language.dispatchEvent(new Event('change', { bubbles: true }));
          if (!await waitFor(() => document.documentElement.lang === 'ja' &&
            paneIds.every((id) => !!document.querySelector('#' + id + ' .pane-search-input')), 1200)) {
            throw new Error('The Japanese Body/Raw panes did not render.');
          }
          const japanese = {};
          for (const id of paneIds) {
            document.querySelector('#' + id.replace('-', '-tab-')).click();
            japanese[id] = await type(id, '[', (state) =>
              state.title.startsWith('正規表現が不正です:') && state.hits === 0);
          }
          document.querySelector('#searchOptRegexBtn').click();
          const literalUpdated = await waitFor(() => paneIds.every((id) =>
            snapshot(id).invalid === null && snapshot(id).count === '一致なし'), 1000);
          const literal = Object.fromEntries(paneIds.map((id) => [id, snapshot(id)]));
          document.querySelector('#searchOptRegexBtn').click();
          const regexRestored = await waitFor(() => paneIds.every((id) =>
            snapshot(id).invalid === 'true'), 1000);
          return { regexPressed, english, japanese, literalUpdated, literal, regexRestored };
        })()`,
        true,
      );
      expect(observed.regexPressed).toBe('true');
      const ids = ['req-body', 'req-raw', 'res-body', 'res-raw'];
      for (const id of ids) {
        const { valid, invalid, closed, reopened, corrected, escapeCleared, escapeClosed, delayedClosed, missing } = observed.english[id];
        const cleared = {
          query: '', count: '', hits: 0, navDisabled: true, invalid: null,
          descriptionId: null, description: '', title: '', errorClass: false, errorVisible: false,
        };
        for (const state of [closed, escapeClosed, delayedClosed]) {
          expect(state).toMatchObject({ ...cleared, hidden: true, focusedTab: id.replace('-', '-tab-') });
        }
        for (const state of [reopened, escapeCleared]) {
          expect(state).toMatchObject({ ...cleared, hidden: false, focused: true });
        }
        expect(valid).toMatchObject({
          count: '1 / 1', hits: 1, navDisabled: false, invalid: null, descriptionId: null,
          description: '', focused: true,
        });
        expect(invalid).toMatchObject({
          count: '', hits: 0, navDisabled: true, invalid: 'true',
          descriptionId: 'pane-search-error-' + id, errorRole: 'status',
          errorVisible: true, errorInPane: true, focused: true,
        });
        expect(invalid.description).toMatch(/^Invalid regular expression: /);
        expect(invalid.description).not.toMatch(/Invalid regular expression: Invalid regular expression:/);
        expect(invalid.title).toBe(invalid.description);
        expect(corrected).toMatchObject({
          count: '1 / 1', hits: 1, navDisabled: false, invalid: null, descriptionId: null,
          description: '', title: '', focused: true,
        });
        expect(missing).toMatchObject({
          count: 'No matches', hits: 0, navDisabled: true, invalid: null, descriptionId: null,
          description: '', title: '', focused: true,
        });
        expect(observed.japanese[id]).toMatchObject({
          count: '', hits: 0, navDisabled: true, invalid: 'true',
          descriptionId: 'pane-search-error-' + id, errorRole: 'status',
          errorVisible: true, errorInPane: true, focused: true,
        });
        expect(observed.japanese[id].description).toMatch(/^正規表現が不正です: /);
        expect(observed.japanese[id].title).toBe(observed.japanese[id].description);
        expect(observed.literal[id]).toMatchObject({
          count: '一致なし', hits: 0, navDisabled: true, invalid: null, descriptionId: null,
          description: '', title: '',
        });
      }
      expect(new Set(ids.map((id) => observed.english[id].invalid.descriptionId)).size).toBe(4);
      expect(observed.literalUpdated).toBe(true);
      expect(observed.regexRestored).toBe(true);

      const accessibilityTree = await cdp.send('Accessibility.getFullAXTree');
      const restoredError = observed.japanese['res-raw'].description;
      const accessibleInput = accessibilityTree.nodes.find(
        (node) => node.role?.value === 'textbox' && node.description?.value === restoredError,
      );
      expect(accessibleInput?.properties?.find((property) => property.name === 'invalid')?.value?.value)
        .toBe('true');
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'only Body and Raw carry a sticky search toolbar with copy actions',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      width: 1280,
      height: 800,
      initScript:
        LIVE_CAPTURE_INIT_SCRIPT + CLIPBOARD_CAPTURE_INIT_SCRIPT + RESIZE_OBSERVER_CENSUS_INIT_SCRIPT,
    });
    const { cdp } = page;
    try {
      await waitForLiveNetworkListener(cdp);
      const injected = await evaluate(
        cdp,
        `(async () => {
          const settle = () =>
            new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 60))));
          const body = JSON.stringify({
            query: 'query Viewer {\\n  viewer {\\n    fullName\\n  }\\n}',
            // Past the tree's 100-child limit, so the tail sits behind
            // "... Show all 140 items" and a search for it has something real
            // to reveal.
            variables: { ids: Array.from({ length: 140 }, (_u, i) => 'id-' + i) },
          });
          // A second row whose response body is plain text past the 2,000
          // character preview limit, with the needle only in the cut-off
          // tail: the pane can then decide on its own that matches are
          // hiding behind "Show full cached body".
          const cssBody = 'body{color:red}\\n' + 'a{margin:0}\\n'.repeat(400) + '\\n.needle-in-the-tail{}';
          globalThis.__networkPlusLiveListener({
            startedDateTime: new Date(1704067200000).toISOString(),
            time: 40,
            request: {
              method: 'POST',
              url: 'https://api.example.test/graphql',
              httpVersion: 'HTTP/1.1',
              headers: [{ name: 'Content-Type', value: 'application/json' }],
              postData: { mimeType: 'application/json', text: body },
            },
            response: {
              status: 200,
              statusText: 'OK',
              httpVersion: 'HTTP/1.1',
              headers: [{ name: 'content-type', value: 'application/json' }],
              content: { size: 30, mimeType: 'application/json' },
            },
            getContent(callback) {
              callback('{"data":{"viewer":{"id":"u1"}}}', '');
            },
          });
          globalThis.__networkPlusLiveListener({
            startedDateTime: new Date(1704067201000).toISOString(),
            time: 12,
            request: {
              method: 'GET',
              url: 'https://static.example.test/assets/app.css',
              httpVersion: 'HTTP/1.1',
              headers: [],
            },
            response: {
              status: 200,
              statusText: 'OK',
              httpVersion: 'HTTP/1.1',
              headers: [{ name: 'content-type', value: 'text/css' }],
              content: { size: cssBody.length, mimeType: 'text/css' },
            },
            getContent(callback) {
              callback(cssBody, '');
            },
          });
          await settle();
          document.querySelector('#tbody tr[data-row-id="1"]').click();
          document.querySelector('#req-tab-body').click();
          document.querySelector('#res-tab-raw').click();
          await settle();
          return { body, cssBodyLength: cssBody.length };
        })()`,
        true,
      );
      await settleLayout(cdp);

      const bodyBar = await evaluate(cdp, PANE_TOOLBAR_MEASURE('req-body'));
      expect(bodyBar).toMatchObject({
        barClass: 'pane-search-bar',
        position: 'sticky',
        top: '0px',
        barTopOffset: 0,
        barLeftOffset: 0,
        barWidthDelta: 0,
        copyLabels: ['Copy sanitized', 'Copy full...'],
        strayCopyActions: 0,
        contentClass: 'json-tree code-block',
        lastChildIsBar: false,
        scrollable: true,
      });
      expect(bodyBar.barHeight).toBeLessThanOrEqual(36);
      // Copy actions hug the right edge of the bar; content starts directly
      // under it (8px breathing room, no second band).
      expect(bodyBar.copyRight).toBeLessThanOrEqual(10);
      expect(bodyBar.contentTopGap).toBe(8);

      // Scrolling the pane keeps the bar at the top edge.
      await evaluate(cdp, "document.querySelector('#req-body').parentElement.scrollTop = 120");
      await settleLayout(cdp);
      const scrolled = await evaluate(cdp, PANE_TOOLBAR_MEASURE('req-body'));
      expect(scrolled.scrollTop).toBeGreaterThan(0);
      expect(scrolled.barTopOffset).toBe(0);
      await evaluate(cdp, "document.querySelector('#req-body').parentElement.scrollTop = 0");

      // Raw on both halves gets the same toolbar, even when no Body tab is selected.
      await evaluate(cdp, "document.querySelector('#req-tab-raw').click()");
      await settleLayout(cdp);
      expect(await evaluate(cdp, PANE_TOOLBAR_MEASURE('req-raw'))).toMatchObject({
        barClass: 'pane-search-bar',
        position: 'sticky',
        barTopOffset: 0,
        copyLabels: ['Copy sanitized', 'Copy full...'],
        strayCopyActions: 0,
        contentClass: 'code-block code-raw',
      });
      const rawKeyboard = await evaluate(
        cdp,
        `(async () => {${WAIT_FOR_IN_PAGE}
          const pane = document.querySelector('#req-raw');
          const input = pane.querySelector('.pane-search-input');
          const tab = document.querySelector('#req-tab-raw');
          tab.focus();
          tab.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true }),
          );
          const count = () => pane.querySelector('.pane-search-count').textContent;
          input.value = 'query';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          await waitFor(() => count() === '1 / 2', 400);
          input.focus();
          const press = (key, shiftKey = false) =>
            input.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }));
          const start = count();
          press('Enter', true);
          const previous = count();
          press('Enter');
          const wrapped = count();
          press('Enter');
          const next = count();
          press('Escape');
          const cleared = {
            query: input.value,
            count: count(),
            hits: pane.querySelectorAll('mark.pane-search-hit').length,
            focused: document.activeElement === input,
            searchVisible: input.getClientRects().length > 0,
          };
          press('Escape');
          return {
            start,
            previous,
            wrapped,
            next,
            cleared,
            closed: {
              hidden: pane.querySelector('.pane-search-controls').hidden,
              focusedTab: document.activeElement.id,
            },
          };
        })()`,
        true,
      );
      expect(rawKeyboard).toEqual({
        start: '1 / 2',
        previous: '2 / 2',
        wrapped: '1 / 2',
        next: '2 / 2',
        cleared: { query: '', count: '', hits: 0, focused: true, searchVisible: true },
        closed: { hidden: true, focusedTab: 'req-tab-raw' },
      });
      await evaluate(cdp, "document.querySelector('#req-tab-body').click()");
      expect(await evaluate(cdp, PANE_TOOLBAR_MEASURE('res-raw'))).toMatchObject({
        barClass: 'pane-search-bar',
        position: 'sticky',
        barTopOffset: 0,
        copyLabels: ['Copy sanitized', 'Copy full...'],
        strayCopyActions: 0,
        contentClass: 'code-block code-raw',
      });

      // The moved buttons still run the sanitized clipboard flow.
      const copied = await evaluate(
        cdp,
        `(async () => {${WAIT_FOR_IN_PAGE}
          const before = globalThis.__networkPlusCopied.length;
          document.querySelector('#req-body .pane-search-bar .copy-btn').click();
          await waitFor(() => globalThis.__networkPlusCopied.length > before, 100);
          return { copied: globalThis.__networkPlusCopied, toast: document.querySelector('#copyToast').textContent };
        })()`,
        true,
      );
      expect(copied.copied).toHaveLength(1);
      expect(JSON.parse(copied.copied[0])).toEqual(JSON.parse(injected.body));
      expect(copied.toast).toBe('Copied sanitized request body');

      // Ctrl+F with focus inside the pane goes to that pane's search input
      // and leaves the request search panel closed.
      const shortcut = await evaluate(
        cdp,
        `(() => {
          const button = document.querySelector('#req-body .pane-search-bar .copy-btn');
          button.focus();
          button.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true }));
          return {
            focused: document.activeElement.className,
            insidePane: !!document.activeElement.closest('#req-body'),
            searchPanelDisplay: document.querySelector('#searchPanel').style.display,
          };
        })()`,
      );
      expect(shortcut).toEqual({ focused: 'pane-search-input', insidePane: true, searchPanelDisplay: 'none' });
      // Search still walks the body text, and a hit on the third line of the
      // folded string (hidden by the fold) is revealed by navigating to it.
      const search = await evaluate(
        cdp,
        `(async () => {${WAIT_FOR_IN_PAGE}
          const count = () => document.querySelector('#req-body .pane-search-count').textContent;
          const input = document.querySelector('#req-body .pane-search-input');
          input.value = 'fullName';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          if (!(await waitFor(() => count() === '1 / 1', 1000))) {
            throw new Error('Body search did not reach one match; got ' + count() +
              ' with page visibility ' + document.visibilityState);
          }
          const str = document.querySelector('#req-body .json-tree-str');
          const before = str.classList.contains('json-tree-str--expanded');
          document.querySelector('#req-body .pane-search-nav[title="Next match (Enter)"]').click();
          return {
            count: document.querySelector('#req-body .pane-search-count').textContent,
            hits: document.querySelectorAll('#req-body mark.pane-search-hit').length,
            expandedBefore: before,
            expandedAfter: str.classList.contains('json-tree-str--expanded'),
          };
        })()`,
        true,
      );
      expect(search.hits).toBe(1);
      expect(search.count).toBe('1 / 1');
      expect(search.expandedBefore).toBe(false);
      expect(search.expandedAfter).toBe(true);

      // One expand-everything owner per pane. Request > Body renders a JSON
      // tree, and the tree's own Expand / Collapse controls do that job, so
      // the toolbar does not stack a second "Expand all" beside them.
      const treeOwnership = await evaluate(
        cdp,
        `(async () => {${WAIT_FOR_IN_PAGE}
          const count = () => document.querySelector('#req-body .pane-search-count').textContent;
          const input = document.querySelector('#req-body .pane-search-input');
          const tab = document.querySelector('#req-tab-body');
          tab.focus();
          tab.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'f', ctrlKey: true, bubbles: true, cancelable: true,
          }));
          const before = count();
          input.value = 'id-139';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          await waitFor(() => count() !== before, 400);
          return {
            treeControls: Array.from(document.querySelectorAll('#req-body .json-tree-controls button')).map(
              (button) => button.textContent,
            ),
            truncationControls: document.querySelectorAll('#req-body button.link-btn').length,
            toolbarExpandHidden: document.querySelector('#req-body .pane-search-expand').hidden,
            count: document.querySelector('#req-body .pane-search-count').textContent,
            hits: document.querySelectorAll('#req-body mark.pane-search-hit').length,
          };
        })()`,
        true,
      );
      expect(treeOwnership).toEqual({
        treeControls: ['Expand all', 'Collapse all'],
        truncationControls: 1,
        // The count still points at the hidden matches; only the second
        // button next to the tree's own controls is gone.
        toolbarExpandHidden: true,
        count: 'No matches (+1 collapsed)',
        hits: 0,
      });

      // The tree's Expand all is now the only owner, so it must reveal what
      // the toolbar button used to: it clicks through the truncation controls
      // and the pane search re-runs on what they rendered.
      const treeExpanded = await evaluate(
        cdp,
        `(async () => {${WAIT_FOR_IN_PAGE}
          const count = () => document.querySelector('#req-body .pane-search-count').textContent;
          const countBefore = count();
          const [expandAll] = document.querySelectorAll('#req-body .json-tree-controls button');
          expandAll.click();
          // The controls go first; the pane search re-running on what they
          // rendered is the thing this measures, and the count says so.
          await waitFor(() => count() !== countBefore, 200);
          return {
            truncationControls: document.querySelectorAll('#req-body button.link-btn:not([data-pane-search-expanded])').length,
            count: document.querySelector('#req-body .pane-search-count').textContent,
            hits: document.querySelectorAll('#req-body mark.pane-search-hit').length,
            toolbarExpandHidden: document.querySelector('#req-body .pane-search-expand').hidden,
          };
        })()`,
        true,
      );
      expect(treeExpanded).toEqual({
        truncationControls: 0,
        count: '1 / 1',
        hits: 1,
        toolbarExpandHidden: true,
      });
      await evaluate(
        cdp,
        `(async () => {${WAIT_FOR_IN_PAGE}
          const count = () => document.querySelector('#req-body .pane-search-count').textContent;
          const input = document.querySelector('#req-body .pane-search-input');
          const before = count();
          input.value = '';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          await waitFor(() => count() !== before, 400);
        })()`,
        true,
      );

      // Response > Body for the plain-text row is truncated at 2,000
      // characters behind "Show full cached body", and the query matches only
      // inside the part that was cut. The pane works that out for itself, so
      // Expand all appears because the product decided to show it.
      await evaluate(
        cdp,
        `(() => {
          document.querySelector('#tbody tr[data-row-id="2"]').click();
          document.querySelector('#res-tab-body').click();
        })()`,
      );
      await settleLayout(cdp);
      const collapsedHits = await evaluate(
        cdp,
        `(async () => {${WAIT_FOR_IN_PAGE}
          const tab = document.querySelector('#res-tab-body');
          tab.focus();
          tab.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'f', ctrlKey: true, bubbles: true, cancelable: true,
          }));
          const count = () => document.querySelector('#res-body .pane-search-count').textContent;
          const input = document.querySelector('#res-body .pane-search-input');
          const before = count();
          input.value = 'needle-in-the-tail';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          await waitFor(() => count() !== before, 400);
          const expand = document.querySelector('#res-body .pane-search-expand');
          return {
            truncationControls: document.querySelectorAll('#res-body button.link-btn').length,
            treeControls: document.querySelectorAll('#res-body .json-tree-controls').length,
            expandHidden: expand.hidden,
            expandLabel: expand.textContent,
            count: document.querySelector('#res-body .pane-search-count').textContent,
            renderedHits: document.querySelectorAll('#res-body mark.pane-search-hit').length,
          };
        })()`,
        true,
      );
      expect(injected.cssBodyLength).toBeGreaterThan(2000);
      expect(collapsedHits).toEqual({
        truncationControls: 1,
        treeControls: 0,
        expandHidden: false,
        expandLabel: 'Expand all',
        count: 'No matches (+1 collapsed)',
        renderedHits: 0,
      });

      // At the pane's 440px minimum (clamp(440px,42%,760px) bottoms out at a
      // 1000px viewport) the bar holds search + count + Expand all + two nav
      // buttons + two copy buttons — its widest state. The copy pair gives up
      // its labels for its icons, and then, if the row still cannot hold
      // everything, the copy pair is what gives way: it takes the second row
      // so the query field keeps a width its query can be read in. Nothing
      // overflows the pane either way, and the scrollport's sticky inset
      // follows the measured bar however many rows it takes.
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1000,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await settleLayout(cdp);
      const narrow = await evaluate(cdp, PANE_TOOLBAR_NARROW_MEASURE);
      expect(narrow.detailsWidth).toBe(490);
      expect(narrow.expandHidden).toBe(false);
      expect(narrow.flexWrap).toBe('wrap');
      expect(narrow.barOverflow).toBeLessThanOrEqual(0);
      expect(narrow.paneOverflow).toBeLessThanOrEqual(0);
      expect(narrow.areaOverflow).toBeLessThanOrEqual(0);
      // Right-aligned at the end of its row, inside the bar's 8px padding.
      expect(narrow.copyRight).toBe(8);
      // The inset is the measured bar, not the stylesheet's one-row fallback.
      expect(narrow.scrollPaddingTop).toBe(narrow.barHeight + 'px');
      expect(narrow.copyLabelDisplay).toEqual(['none', 'none']);
      // Two icons in a row have to be told apart: the second is the one that
      // opens the confirmation, and carries the same "..." as its label.
      expect(narrow.copyIcons).toEqual(['"⧉"', '"⧉…"']);
      expect(narrow.copyNames).toEqual(['Copy sanitized', 'Copy full...']);
      expect(narrow.copyTitles).toEqual(['Copy sanitized', 'Copy full...']);
      expect(narrow.copyText).toEqual(['Copy sanitized', 'Copy full...']);
      // The whole cluster, not just the two arrows: with the count as a flat
      // child of the wrapping bar this pane measured clusterRows 2 (count on
      // row 1, the arrows below it) — and at 440px the arrows split from each
      // other too, so both numbers move here.
      expect(narrow.navRows).toBe(1);
      expect(narrow.clusterRows).toBe(1);
      expect(narrow.navGroupWraps).toBe('nowrap');

      // Below the pane minimum the bar still has to wrap, and that is the
      // case the cluster has to survive: as flat children of the wrapping bar
      // the ↑ landed on row 1 and the ↓ of the same control on row 2.
      // 400px is where the split is a property of the band rather than of one
      // width: flattened, the cluster measures two rows at 420px and at every
      // narrower width, while navRows alone is back to 1 there. clusterRows
      // is therefore the number that catches the flat bar away from the 440px
      // turn, and neither number ever exceeds 1 with the group in place.
      await evaluate(cdp, "document.querySelector('#details').style.flexBasis = '400px'");
      await settleLayout(cdp);
      const wrapped = await evaluate(cdp, PANE_TOOLBAR_NARROW_MEASURE);
      expect(wrapped.detailsWidth).toBe(400);
      expect(wrapped.copyOnSecondRow).toBe(true);
      expect(wrapped.barOverflow).toBeLessThanOrEqual(0);
      expect(wrapped.navRows).toBe(1);
      expect(wrapped.clusterRows).toBe(1);
      expect(wrapped.navGroupWraps).toBe('nowrap');

      // One scrollport carries all the tabs of each half. A wrapped Body bar
      // must not leave its sticky scroll inset behind on bar-less Headers,
      // Query or Cookies; returning to Body must restore the measured inset.
      const insetAcrossTabs = await evaluate(
        cdp,
        `(() => {
          const resArea = document.querySelector('#res-headers').parentElement;
          const reqArea = document.querySelector('#req-body').parentElement;
          const read = (area) => getComputedStyle(area).scrollPaddingTop;
          document.querySelector('#res-tab-headers').click();
          const headers = read(resArea);
          const headersBars = document.querySelectorAll('#res-headers .pane-search-bar').length;
          document.querySelector('#res-tab-body').click();
          const backOnBody = read(resArea);
          const bodyBar = Math.round(document.querySelector('#res-body .pane-search-bar').getBoundingClientRect().height);
          document.querySelector('#req-tab-body').click();
          const requestBody = read(reqArea);
          const requestBodyBar = Math.round(document.querySelector('#req-body .pane-search-bar').getBoundingClientRect().height);
          const requestWithoutSearch = ['headers', 'query', 'cookies'].map((tab) => {
            document.querySelector('#req-tab-' + tab).click();
            return {
              tab,
              inset: read(reqArea),
              bars: document.querySelectorAll('#req-' + tab + ' .pane-search-bar').length,
            };
          });
          document.querySelector('#req-tab-body').click();
          return {
            headers,
            headersBars,
            backOnBody,
            bodyBar,
            requestBody,
            requestBodyBar,
            requestWithoutSearch,
            requestBackOnBody: read(reqArea),
            sameScrollport: resArea === document.querySelector('#res-body').parentElement,
          };
        })()`,
      );
      expect(insetAcrossTabs.sameScrollport).toBe(true);
      expect(insetAcrossTabs.headersBars).toBe(0);
      expect(insetAcrossTabs.headers).toBe('0px');
      expect(insetAcrossTabs.backOnBody).toBe(insetAcrossTabs.bodyBar + 'px');
      expect(insetAcrossTabs.bodyBar).toBeGreaterThan(0);
      expect(insetAcrossTabs.requestBody).toBe(insetAcrossTabs.requestBodyBar + 'px');
      expect(insetAcrossTabs.requestWithoutSearch).toEqual([
        { tab: 'headers', inset: '0px', bars: 0 },
        { tab: 'query', inset: '0px', bars: 0 },
        { tab: 'cookies', inset: '0px', bars: 0 },
      ]);
      expect(insetAcrossTabs.requestBackOnBody).toBe(insetAcrossTabs.requestBody);
      await evaluate(cdp, "document.querySelector('#details').style.flexBasis = ''");
      await settleLayout(cdp);

      // Rebuilding the four Body/Raw toolbars on every selection must not
      // accumulate observers.
      const observersAfterFirst = await evaluate(cdp, 'globalThis.__networkPlusLiveResizeObservers()');
      await evaluate(
        cdp,
        `(async () => {${WAIT_FOR_IN_PAGE}
          const rows = Array.from(document.querySelectorAll('#tbody tr[data-row-id]'));
          for (let round = 0; round < 12; round++) {
            const wanted = rows[round % rows.length].dataset.rowId;
            rows[round % rows.length].click();
            await waitFor(() => {
              const selected = document.querySelector('#tbody tr.selected');
              return !!selected && selected.dataset.rowId === wanted;
            }, 20);
          }
        })()`,
        true,
      );
      await settleLayout(cdp);
      const observersAfterMany = await evaluate(cdp, 'globalThis.__networkPlusLiveResizeObservers()');
      expect(observersAfterFirst).toBeGreaterThan(0);
      // One per pane that owns a toolbar, plus the details-title observer —
      // never one per render.
      expect(observersAfterMany).toBeLessThanOrEqual(observersAfterFirst);
      // Four pane owners plus the details-title observer: no observers are
      // constructed for Headers, Query or Cookies.
      expect(observersAfterMany).toBeLessThanOrEqual(5);

      await cdp.send('Emulation.clearDeviceMetricsOverride');
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

// Preview merged into Body, so one pane picks its renderer from the content.
// The two bodies with more than one honest reading — JSON (tree or flat text)
// and HTML (rendered or source) — carry that choice in the pane's one toolbar.
const BODY_VIEW_MEASURE = `(() => {
  const pane = document.querySelector('#res-body');
  const bar = pane.querySelector('.pane-search-bar');
  const toggle = bar ? bar.querySelector('.body-view-toggle') : null;
  const previewHeading = bar ? bar.nextElementSibling : null;
  const content = previewHeading ? previewHeading.nextElementSibling : null;
  const frame = pane.querySelector('iframe');
  const expand = bar ? bar.querySelector('.pane-search-expand') : null;
  const active = document.activeElement;
  // The toolbar's row count, the same way the Tier 2 band reads it: how many
  // distinct vertical centres its children occupy.
  const rowsOf = (elements) => {
    const centres = [];
    for (const element of elements) {
      const rect = element.getBoundingClientRect();
      if (!rect.width) continue;
      const centre = rect.top + rect.height / 2;
      if (!centres.some((known) => Math.abs(known - centre) < 8)) centres.push(centre);
    }
    return centres.length;
  };
  return {
    barRows: bar ? rowsOf(Array.from(bar.querySelectorAll(
      ':scope > .pane-search-controls > .pane-search-field, :scope > .pane-search-controls > .pane-search-nav-group, :scope > .body-view-toggle, :scope > .copy-actions',
    ))) : null,
    copyLabelShown: bar ? getComputedStyle(bar.querySelector('.copy-btn-label')).display !== 'none' : null,
    barWithView: bar ? bar.classList.contains('pane-search-bar--with-view') : null,
    bars: pane.querySelectorAll('.pane-search-bar').length,
    strayCopyActions: pane.querySelectorAll(':scope > .copy-actions').length,
    toggles: pane.querySelectorAll('.body-view-toggle').length,
    toggleInBar: !!toggle,
    previewHeading: previewHeading?.textContent || '',
    toggleName: toggle ? toggle.getAttribute('aria-label') : null,
    views: Array.from(pane.querySelectorAll('.body-view-btn')).map((button) => [
      button.textContent,
      button.getAttribute('aria-pressed'),
    ]),
    focusedView: active && active.classList.contains('body-view-btn') ? active.dataset.view : null,
    contentClass: content ? content.className : null,
    contentTag: content ? content.tagName : null,
    hasTree: !!pane.querySelector('.json-tree'),
    treeControls: pane.querySelectorAll('.json-tree-controls').length,
    flatJson: pane.querySelector('pre.code-json') ? pane.querySelector('pre.code-json').textContent : null,
    sourceText: pane.querySelector('pre.code-block:not(.code-json)')
      ? pane.querySelector('pre.code-block:not(.code-json)').textContent
      : null,
    frameSandbox: frame ? frame.getAttribute('sandbox') : null,
    // The frame's own ground. Transparent, the captured document painted its
    // default black text on --content-bg in the dark theme at about 1.2:1.
    frameBackground: frame ? getComputedStyle(frame).backgroundColor : null,
    frameTitle: frame ? frame.title : null,
    frameSrcdoc: frame ? frame.srcdoc : null,
    barOverflow: bar ? bar.scrollWidth - bar.clientWidth : null,
    paneOverflow: pane.scrollWidth - pane.clientWidth,
    expandHidden: expand ? expand.hidden : null,
    expandLabel: expand ? expand.textContent : null,
    count: bar ? bar.querySelector('.pane-search-count').textContent : null,
    marks: pane.querySelectorAll('mark.pane-search-hit').length,
  };
})()`;

// Denser than the JSON band it replaced, and reaching past the picker-bearing
// bar's own copy-label threshold: the last two widths are where the labels
// come back, and they have to come back beside a one-row bar.
const BODY_VIEW_WIDTHS = [400, 440, 520, 640, 700, 760, 880, 960, 1000];

browserTest(
  'the Body pane renders JSON, HTML and images itself, and says when a match is only in the source',
  async () => {
    const html =
      '<!doctype html><html><head><title>Checkout</title></head><body><p>needle-in-the-markup</p></body></html>';
    const page = await launchPanelPage({
      executable: browserExecutable,
      width: 1400,
      height: 900,
      initScript: LIVE_CAPTURE_INIT_SCRIPT,
    });
    const { cdp } = page;
    const band = [];
    try {
      for (const [languageIndex, language] of ['en', 'ja'].entries()) {
        if (languageIndex > 0) {
          await reloadInLanguage(page, language);
          await cdp.send('Emulation.setDeviceMetricsOverride', {
            width: 1400,
            height: 900,
            deviceScaleFactor: 1,
            mobile: false,
          });
        }
        expect(await evaluate(cdp, 'document.documentElement.lang')).toBe(language);
        await waitForLiveNetworkListener(cdp);
        await evaluate(
          cdp,
          `(async () => {
            const settle = () =>
              new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 60))));
            const send = (id, mime, payload, encoding) => {
              globalThis.__networkPlusLiveListener({
                startedDateTime: new Date(1704067200000 + id).toISOString(),
                time: 20,
                request: { method: 'GET', url: 'https://api.example.test/r' + id, httpVersion: 'HTTP/1.1', headers: [] },
                response: {
                  status: 200,
                  statusText: 'OK',
                  httpVersion: 'HTTP/1.1',
                  headers: [{ name: 'content-type', value: mime }],
                  content: { size: payload.length, mimeType: mime },
                },
                getContent(callback) {
                  callback(payload, encoding || '');
                },
              });
            };
            send(1, 'application/json', '{"ok":true,"needle":"tree-and-text"}');
            send(2, 'text/html', ${JSON.stringify(html)});
            await settle();
          })()`,
          true,
        );
        const openBody = async (rowId) => {
          await evaluate(
            cdp,
            `(() => {
              document.querySelector('#tbody tr[data-row-id="${rowId}"]').click();
              document.querySelector('#res-tab-body').click();
            })()`,
          );
          await settleLayout(cdp);
        };
        const clickView = async (view) => {
          await evaluate(cdp, `document.querySelector('#res-body .body-view-btn[data-view="${view}"]').click()`);
          await settleLayout(cdp);
        };

        await openBody(1);
        const jsonTree = await evaluate(cdp, BODY_VIEW_MEASURE);
        const expectedPreviewHeading = await evaluate(
          cdp,
          "document.documentElement.lang === 'ja' ? 'レスポンスプレビュー' : 'Response preview'",
        );
        // The picker is a child of the one toolbar, never a band of its own
        // between the toolbar and the content.
        expect(jsonTree).toMatchObject({
          bars: 1,
          strayCopyActions: 0,
          toggles: 1,
          toggleInBar: true,
          previewHeading: expectedPreviewHeading,
          contentClass: 'json-tree code-block',
          hasTree: true,
          flatJson: null,
        });
        await clickView('text');
        const jsonText = await evaluate(cdp, BODY_VIEW_MEASURE);
        expect(jsonText).toMatchObject({
          bars: 1,
          strayCopyActions: 0,
          toggles: 1,
          toggleInBar: true,
          contentClass: 'code-block code-json',
          contentTag: 'PRE',
          hasTree: false,
          // The tree's own Expand all went with the tree, so the toolbar owns
          // expansion again rather than showing a second one beside it.
          treeControls: 0,
          // The switch keeps the keyboard where the person pressed it.
          focusedView: 'text',
        });
        // The flat view is the pretty-printed body Preview used to show, not
        // the bytes as they arrived on one line.
        expect(jsonText.flatJson).toContain('\n  "ok": true');
        await clickView('tree');
        expect(await evaluate(cdp, BODY_VIEW_MEASURE)).toMatchObject({ hasTree: true, focusedView: 'tree' });

        await openBody(2);
        const htmlRendered = await evaluate(cdp, BODY_VIEW_MEASURE);
        expect(htmlRendered).toMatchObject({
          bars: 1,
          strayCopyActions: 0,
          toggleInBar: true,
          contentTag: 'IFRAME',
          // Captured markup renders with everything switched off.
          frameSandbox: '',
          // White in every theme block on purpose: the ground belongs to the
          // frame, not to the pane it sits in.
          frameBackground: 'rgb(255, 255, 255)',
          // The frame's accessible name is in the reader's language too.
          frameTitle: language === 'ja' ? 'レスポンス HTML プレビュー' : 'Response HTML preview',
        });
        expect(htmlRendered.frameSrcdoc).toContain('needle-in-the-markup');

        // A term the frame is showing cannot be walked by the pane search: the
        // frame is a separate document. Reporting a bare "No matches" would be
        // the pane disagreeing with what the reader can see, so the hit is
        // counted from the source and the toolbar offers the view that has it.
        const typeQuery = async (query) => {
          await evaluate(
            cdp,
            `(async () => {${WAIT_FOR_IN_PAGE}
              const tab = document.querySelector('#res-tab-body');
              tab.focus();
              tab.dispatchEvent(new KeyboardEvent('keydown', {
                key: 'f', metaKey: true, bubbles: true, cancelable: true,
              }));
              const input = document.querySelector('#res-body .pane-search-input');
              const count = () => document.querySelector('#res-body .pane-search-count').textContent;
              const before = count();
              input.value = ${JSON.stringify(query)};
              input.dispatchEvent(new Event('input', { bubbles: true }));
              await waitFor(() => count() !== before, 400);
            })()`,
            true,
          );
          await settleLayout(cdp);
        };
        await typeQuery('needle-in-the-markup');
        const hidden = await evaluate(cdp, BODY_VIEW_MEASURE);
        expect(hidden).toMatchObject({ marks: 0, expandHidden: false, contentTag: 'IFRAME' });
        // The marker is the count saying the matches are somewhere else, and a
        // control named for where they are.
        expect(hidden.count).not.toBe('');
        expect(hidden.count).toContain('1');
        // Named for what it does to the matches: "Source" alone would be the
        // same word as the picker button sitting beside it.
        expect([language, hidden.expandLabel]).toEqual([
          language,
          language === 'ja' ? 'ソースで表示' : 'Show in Source',
        ]);

        await evaluate(cdp, "document.querySelector('#res-body .pane-search-expand').click()");
        await settleLayout(cdp);
        const revealed = await evaluate(cdp, BODY_VIEW_MEASURE);
        expect(revealed).toMatchObject({ contentTag: 'PRE', expandHidden: true });
        expect(revealed.marks).toBeGreaterThan(0);
        expect(revealed.sourceText).toContain('needle-in-the-markup');
        expect(revealed.views.map((view) => view[1])).toEqual(['false', 'true']);

        // Both pickers are named in the reader's language; nothing here is a
        // width, so the assertion holds under any font.
        if (language === 'ja') {
          expect(revealed.views.map((view) => view[0])).toEqual(['レンダリング', 'ソース']);
          expect(revealed.toggleName).toBe('ボディの表示');
          await openBody(1);
          expect((await evaluate(cdp, BODY_VIEW_MEASURE)).views.map((view) => view[0])).toEqual([
            'ツリー',
            'テキスト',
          ]);
          await openBody(2);
        } else {
          expect(revealed.views.map((view) => view[0])).toEqual(['Rendered', 'Source']);
          expect(revealed.toggleName).toBe('Body view');
        }

        // The widest state of this toolbar — search text, a hidden-source hit
        // count, Show in Source and the picker, all beside the copy pair —
        // must fit the pane at every width the panel ships, in both languages.
        // Back to Rendered first. English stays on the same request, so its
        // query re-applies; the Japanese label check deliberately selected
        // two other requests, so the request-switch reset leaves search empty.
        // No label width is pinned: CI's fallback fonts are wider.
        await clickView('rendered');
        await typeQuery('needle-in-the-markup');
        expect(await evaluate(cdp, BODY_VIEW_MEASURE)).toMatchObject({
          contentTag: 'IFRAME',
          expandHidden: false,
          barWithView: true,
        });
        // The sweep runs at the shipped face and again under one two sizes
        // larger than any local face, like the cookie and timing bands do: the
        // wrap points move with the font, so a band at one face proves only
        // that face.
        for (const oversized of [false, true]) {
          if (oversized) {
            await evaluate(
              cdp,
              `(() => {
                const style = document.createElement('style');
                style.id = 'oversizedBodyBarProbe';
                style.textContent =
                  '#res-body .pane-search-bar,#res-body .pane-search-bar button,#res-body .pane-search-bar input,' +
                  '#res-body .pane-search-bar .pane-search-count{font-size:22px !important}';
                document.head.appendChild(style);
              })()`,
            );
            await settleLayout(cdp);
          }
          for (const paneWidth of BODY_VIEW_WIDTHS) {
            await cdp.send('Emulation.setDeviceMetricsOverride', {
              width: paneWidth + 520,
              height: 900,
              deviceScaleFactor: 1,
              mobile: false,
            });
            await settleLayout(cdp);
            await evaluate(cdp, `document.querySelector('#details').style.flexBasis = '${paneWidth}px'`);
            await settleLayout(cdp);
            band.push({ language, oversized, requested: paneWidth, ...(await evaluate(cdp, BODY_VIEW_MEASURE)) });
          }
          await evaluate(cdp, "document.querySelector('#details').style.flexBasis = ''");
          if (oversized) await evaluate(cdp, "document.querySelector('#oversizedBodyBarProbe').remove()");
        }
      }

      expect(band).toHaveLength(BODY_VIEW_WIDTHS.length * 4);
      for (const cell of band) {
        const at = cell.language + (cell.oversized ? ' oversized' : '') + ' @ ' + cell.requested + 'px';
        expect([at, cell.barOverflow <= 0]).toEqual([at, true]);
        expect([at, cell.paneOverflow <= 0]).toEqual([at, true]);
        // Non-vacuous: the picker really is in the bar being measured, and the
        // bar really is in its widest state.
        expect([at, cell.toggleInBar]).toEqual([at, true]);
        expect([at, cell.views.length]).toEqual([at, 2]);
        expect([at, cell.expandHidden]).toEqual([at, false]);
        // No row cap here: below the 440px shipped minimum this four-child
        // bar takes three rows in its widest state, which the monotonic check
        // below still governs. The two Tier 2 invariants are what carry over.
        // The Tier 2 invariant, on the bar Tier 2 never measured: the copy
        // pair's labels are painted only where the row can hold them. The
        // shared 730px threshold was measured for a three-child bar; with the
        // picker as a fourth child the labelled bar wrapped to 870px of pane
        // in Japanese, so labels came back at 740 beside a two-row bar.
        //
        // Stated under BOTH faces now. It used to hold only at the shipped
        // one, because a container width in px is a threshold measured against
        // a face: under the 22px probe the labelled bar still needed two rows
        // at 960px of pane, which is exactly where the 940px query paints the
        // labels — measured here, labels beside a two-row bar at 960, 1000 and
        // 1100. The bar is measured now (syncPaneSearchCopyLabels), so the
        // promise no longer depends on the reader's face.
        expect([at, cell.copyLabelShown && cell.barRows > 1]).toEqual([at, false]);
      }
      // Widening the pane never costs the reader a toolbar row — the property
      // one width cannot state — and the band is not vacuous in either
      // direction: it holds a width where the bar wraps, a width where it does
      // not, and a width where the labels are painted (so the threshold sits
      // above the band, not switched off).
      for (const language of ['en', 'ja']) {
        for (const oversized of [false, true]) {
          const face = language + (oversized ? ' oversized' : '');
          const languageBand = band.filter((cell) => cell.language === language && cell.oversized === oversized);
          expect([face, languageBand.length]).toEqual([face, BODY_VIEW_WIDTHS.length]);
          // The whole band under both faces. This check used to stop below the
          // 940px label threshold under the probe, because a px threshold is a
          // measurement of one face: a face 1.7x the shipped one regained a row
          // exactly where the labels came back (CI's wider Linux faces did: ja
          // oversized went 1 -> 2 rows from 880 to 960px). The labels are
          // withheld by measuring the bar now, so widening never costs a row at
          // any face and the band no longer needs a hole cut in it.
          const monotonicBand = languageBand;
          for (let index = 1; index < monotonicBand.length; index += 1) {
            expect([face, monotonicBand[index - 1].requested, monotonicBand[index].requested, monotonicBand[index].barRows]).toEqual([
              face,
              monotonicBand[index - 1].requested,
              monotonicBand[index].requested,
              Math.min(monotonicBand[index - 1].barRows, monotonicBand[index].barRows),
            ]);
          }
          // Not vacuous: the probe band still compares at least two widths.
          expect([face, monotonicBand.length >= 2]).toEqual([face, true]);
          // The band wraps somewhere under either face; it reaches one row and
          // paints the labels at the shipped face, where the threshold was
          // measured. Under the oversized face those two are not promised — a
          // 22px bar may still wrap at the widest pane — so they are stated
          // only where they are a claim about the design and not a face.
          expect([face, languageBand.some((cell) => cell.barRows >= 2)]).toEqual([face, true]);
          expect([face, languageBand.some((cell) => !cell.copyLabelShown)]).toEqual([face, true]);
          if (!oversized) {
            expect([face, languageBand.some((cell) => cell.barRows === 1)]).toEqual([face, true]);
            expect([face, languageBand.some((cell) => cell.copyLabelShown)]).toEqual([face, true]);
          }
        }
      }
      await cdp.send('Emulation.clearDeviceMetricsOverride');
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS * 2,
);

// The captured document paints its own default black text on a transparent
// canvas, so the frame has to bring a ground of its own: on the dark theme it
// sat on --content-bg at about 1.2:1, and the merge made Rendered the default
// view for every text/html body. Properties, not a screenshot: the frame is
// visible and its background is a painted colour, not transparent.
const HTML_FRAME_GROUND_MEASURE = `(() => {
  const frame = document.querySelector('#res-body iframe');
  const style = getComputedStyle(frame);
  const themeStyle = getComputedStyle(document.documentElement);
  const rect = frame.getBoundingClientRect();
  return {
    theme: document.documentElement.getAttribute('data-theme'),
    themeColor: themeStyle.color,
    themeColorScheme: themeStyle.colorScheme,
    paneColor: getComputedStyle(document.querySelector('#res-body')).color,
    background: style.backgroundColor,
    colorScheme: style.colorScheme,
    visible: frame.checkVisibility(),
    sized: rect.width > 0 && rect.height > 0,
    sandbox: frame.getAttribute('sandbox'),
  };
})()`;

browserTest(
  'the rendered HTML frame keeps a light ground of its own in the dark theme',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      width: 1280,
      height: 800,
      initScript: LIVE_CAPTURE_INIT_SCRIPT,
    });
    const { cdp } = page;
    try {
      await cdp.send('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-color-scheme', value: 'dark' }],
      });
      await evaluate(cdp, "document.documentElement.setAttribute('data-theme', 'dark'); true");
      await waitForLiveNetworkListener(cdp);
      await evaluate(
        cdp,
        `(async () => {
          const settle = () =>
            new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 60))));
          const html = '<!doctype html><html><body><h1>Order 42</h1><p>body copy</p></body></html>';
          globalThis.__networkPlusLiveListener({
            startedDateTime: new Date(1704067200000).toISOString(),
            time: 20,
            request: { method: 'GET', url: 'https://api.example.test/page', httpVersion: 'HTTP/1.1', headers: [] },
            response: {
              status: 200,
              statusText: 'OK',
              httpVersion: 'HTTP/1.1',
              headers: [{ name: 'content-type', value: 'text/html' }],
              content: { size: html.length, mimeType: 'text/html' },
            },
            getContent(callback) {
              callback(html, '');
            },
          });
          await settle();
          document.querySelector('#tbody tr[data-row-id="1"]').click();
          document.querySelector('#res-tab-body').click();
          await settle();
        })()`,
        true,
      );
      await settleLayout(cdp);
      const measured = await evaluate(cdp, HTML_FRAME_GROUND_MEASURE);
      // The pane really is painted in the dark palette — its text is the dark
      // theme's --fg — so the frame's ground below is measured against it and
      // not against a light theme that happened to leak in.
      expect(measured.theme).toBe('dark');
      expect(measured.themeColorScheme).toBe('dark');
      expect(measured.paneColor).toBe(measured.themeColor);
      expect(measured.sandbox).toBe('');
      expect(measured.visible).toBe(true);
      expect(measured.sized).toBe(true);
      expect(measured.background).not.toBe('rgba(0, 0, 0, 0)');
      expect(measured.background).toBe('rgb(255, 255, 255)');
      // And the frame declares the light scheme, so the captured document is
      // not asked to render dark against the white it now sits on.
      expect(measured.colorScheme).toBe('light');
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

// Two reveals of the shape the panel builds around hidden text ("Show full
// URL" and its kind), planted in a searchable pane. The first declares what it
// owns with aria-controls and sits behind a decoy that declares something
// else; the second declares nothing, so only a collapsed control that is a
// DIRECT sibling of the hidden node may be pressed — never one nested inside
// another element beside it. Both are built the way createUrlBreakdown builds
// its own: a link-btn with aria-expanded="false" and a hidden node holding the
// text, the toggle flipping both on click.
const PANE_SEARCH_REVEAL_FIXTURE = `(() => {
  const pane = document.querySelector('#res-body');
  globalThis.__networkPlusDecoyClicks = 0;
  const collapsedButton = (label) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'link-btn';
    button.textContent = label;
    button.setAttribute('aria-expanded', 'false');
    return button;
  };
  const revealPair = (button, target) => {
    button.addEventListener('click', () => {
      const reveal = target.hidden;
      target.hidden = !reveal;
      button.setAttribute('aria-expanded', String(reveal));
    });
  };

  const owned = document.createElement('div');
  owned.className = 'url-breakdown reveal-fixture-owned';
  const decoyToggle = collapsedButton('Show all (240 chars)');
  const decoyTarget = document.createElement('div');
  decoyTarget.id = 'revealFixtureDecoy';
  decoyTarget.hidden = true;
  decoyTarget.textContent = 'a value with no needle in it';
  decoyToggle.setAttribute('aria-controls', decoyTarget.id);
  decoyToggle.addEventListener('click', () => {
    globalThis.__networkPlusDecoyClicks += 1;
  });
  revealPair(decoyToggle, decoyTarget);
  const ownerToggle = collapsedButton('Show full URL');
  const ownedTarget = document.createElement('div');
  ownedTarget.id = 'revealFixtureFull';
  ownedTarget.hidden = true;
  ownedTarget.textContent = 'https://api.example.test/v1?token=reveal-needle-one';
  ownerToggle.setAttribute('aria-controls', ownedTarget.id);
  revealPair(ownerToggle, ownedTarget);
  // The decoy comes first, so a selector that takes the first collapsed
  // control in the row rather than the one that owns the node presses it.
  owned.appendChild(decoyToggle);
  owned.appendChild(decoyTarget);
  owned.appendChild(ownerToggle);
  owned.appendChild(ownedTarget);

  const undeclared = document.createElement('div');
  undeclared.className = 'url-breakdown reveal-fixture-undeclared';
  const nestedWrap = document.createElement('div');
  const nestedToggle = collapsedButton('Show all (900 chars)');
  nestedToggle.className += ' reveal-fixture-nested';
  nestedWrap.appendChild(nestedToggle);
  const siblingToggle = collapsedButton('Show full URL');
  siblingToggle.className += ' reveal-fixture-sibling';
  const undeclaredTarget = document.createElement('div');
  undeclaredTarget.hidden = true;
  undeclaredTarget.textContent = 'https://api.example.test/v2?token=reveal-needle-two';
  revealPair(siblingToggle, undeclaredTarget);
  undeclared.appendChild(nestedWrap);
  undeclared.appendChild(siblingToggle);
  undeclared.appendChild(undeclaredTarget);

  pane.appendChild(owned);
  pane.appendChild(undeclared);
  return { owned: owned.className, undeclared: undeclared.className };
})()`;

const PANE_SEARCH_REVEAL_MEASURE = `(() => {
  const read = (selector) => {
    const element = document.querySelector(selector);
    return { hidden: element.hidden, expanded: element.getAttribute('aria-expanded') };
  };
  const marks = Array.from(document.querySelectorAll('#res-body mark.pane-search-hit'));
  return {
    count: document.querySelector('#res-body .pane-search-count').textContent,
    marks: marks.length,
    markBoxes: marks.map((mark) => mark.getClientRects().length),
    owner: read('.reveal-fixture-owned .link-btn[aria-controls="revealFixtureFull"]'),
    ownedTarget: read('#revealFixtureFull'),
    decoy: read('.reveal-fixture-owned .link-btn[aria-controls="revealFixtureDecoy"]'),
    decoyTarget: read('#revealFixtureDecoy'),
    decoyClicks: globalThis.__networkPlusDecoyClicks,
    nested: read('.reveal-fixture-nested'),
    sibling: read('.reveal-fixture-sibling'),
    undeclaredTarget: {
      hidden: document.querySelector('.reveal-fixture-undeclared > div:last-child').hidden,
    },
  };
})()`;

browserTest(
  'a pane-search hit behind a reveal presses the control that owns the hidden node',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      width: 1280,
      height: 800,
      initScript: LIVE_CAPTURE_INIT_SCRIPT,
    });
    const { cdp } = page;
    try {
      await waitForLiveNetworkListener(cdp);
      await evaluate(
        cdp,
        `(async () => {
          const settle = () =>
            new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 60))));
          const body = 'plain response text with no needle in it';
          globalThis.__networkPlusLiveListener({
            startedDateTime: new Date(1704067200000).toISOString(),
            time: 12,
            request: { method: 'GET', url: 'https://api.example.test/v1/report', httpVersion: 'HTTP/1.1', headers: [] },
            response: {
              status: 200,
              statusText: 'OK',
              httpVersion: 'HTTP/1.1',
              headers: [{ name: 'content-type', value: 'text/plain' }],
              content: { size: body.length, mimeType: 'text/plain' },
            },
            getContent(callback) {
              callback(body, '');
            },
          });
          await settle();
          document.querySelector('#tbody tr[data-row-id="1"]').click();
          document.querySelector('#res-tab-body').click();
          await settle();
          return true;
        })()`,
        true,
      );
      await settleLayout(cdp);
      const planted = await evaluate(cdp, PANE_SEARCH_REVEAL_FIXTURE);
      expect(planted).toEqual({
        owned: 'url-breakdown reveal-fixture-owned',
        undeclared: 'url-breakdown reveal-fixture-undeclared',
      });

      // Both hidden nodes carry the term. The first hit is revealed by the
      // search itself: a match behind `hidden` has no box at all, so it is
      // obscured whether or not a jump was asked for.
      await evaluate(
        cdp,
        `(async () => {${WAIT_FOR_IN_PAGE}
          const tab = document.querySelector('#res-tab-body');
          tab.focus();
          tab.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'f', ctrlKey: true, bubbles: true, cancelable: true,
          }));
          const count = () => document.querySelector('#res-body .pane-search-count').textContent;
          const input = document.querySelector('#res-body .pane-search-input');
          const before = count();
          input.value = 'reveal-needle';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          await waitFor(() => count() !== before, 400);
        })()`,
        true,
      );
      await settleLayout(cdp);
      const first = await evaluate(cdp, PANE_SEARCH_REVEAL_MEASURE);
      expect(first.marks).toBe(2);
      expect(first.count).toBe('1 / 2');
      // The toggle that names the node is the one pressed, and the decoy
      // beside it — collapsed, first in the row, owning something else — is
      // neither pressed nor expanded.
      expect(first.owner).toEqual({ hidden: false, expanded: 'true' });
      expect(first.ownedTarget.hidden).toBe(false);
      expect(first.decoy).toEqual({ hidden: false, expanded: 'false' });
      expect(first.decoyTarget.hidden).toBe(true);
      expect(first.decoyClicks).toBe(0);
      // The second hit is still behind its own reveal, so it still has no box.
      expect(first.markBoxes).toEqual([1, 0]);
      expect(first.sibling.expanded).toBe('false');

      // Stepping to the second hit takes the fallback path: nothing declares
      // ownership there, so the direct sibling is pressed and the collapsed
      // control nested beside it is left alone.
      await evaluate(
        cdp,
        `(() => {
          document.querySelector('#res-body .pane-search-input').focus();
          document.querySelector('#res-body .pane-search-input').dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
          );
        })()`,
      );
      await settleLayout(cdp);
      const second = await evaluate(cdp, PANE_SEARCH_REVEAL_MEASURE);
      // Pressing any reveal re-runs the highlight (the pane re-applies its
      // hits after every link-btn click), so the cursor restarts at the first
      // match. What this step is about is which control was pressed.
      expect(second.marks).toBe(2);
      expect(second.sibling).toEqual({ hidden: false, expanded: 'true' });
      expect(second.undeclaredTarget.hidden).toBe(false);
      expect(second.nested).toEqual({ hidden: false, expanded: 'false' });
      expect(second.decoyClicks).toBe(0);
      // Both hits are on screen now, and neither reveal opened the other's.
      expect(second.markBoxes).toEqual([1, 1]);
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'the JSON tree aligns sibling keys, folds deep nodes and long strings, and Raw splits the request line',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      width: 1280,
      height: 800,
      initScript: LIVE_CAPTURE_INIT_SCRIPT,
    });
    const { cdp } = page;
    try {
      await waitForLiveNetworkListener(cdp);
      const injected = await evaluate(
        cdp,
        `(async () => {
          const settle = () =>
            new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 60))));
          // A quote and a backslash inside the value, so the folded form has
          // something to escape, and long enough that the escaped one-liner
          // wraps once unfolded.
          const operation =
            'query Viewer {\\n  viewer(alias: "a\\\\b") {\\n    id\\n    name\\n    email\\n    avatarUrl\\n    organizationRole\\n  }\\n}';
          // 'hint' is short but multi-line, so it folds like 'query' while
          // leaving room in the row: that is the only shape in which a value
          // box allowed to grow would carry the comma away from the value.
          const body = JSON.stringify({
            query: operation,
            variables: { input: { filters: { deep: { level: 4 } } } },
            hint: 'a\\nb',
            note: 'short',
          });
          globalThis.__networkPlusLiveListener({
            startedDateTime: new Date(1704067200000).toISOString(),
            time: 40,
            request: {
              method: 'POST',
              url: 'https://api.example.test/graphql?op=Viewer',
              httpVersion: 'HTTP/1.1',
              headers: [{ name: 'Content-Type', value: 'application/json' }],
              postData: { mimeType: 'application/json', text: body },
            },
            response: {
              status: 200,
              statusText: 'OK',
              httpVersion: 'HTTP/1.1',
              headers: [{ name: 'content-type', value: 'application/json' }],
              content: { size: 30, mimeType: 'application/json' },
            },
            getContent(callback) {
              callback('{"data":{"viewer":{"id":"u1"}}}', '');
            },
          });
          await settle();
          document.querySelector('#tbody tr[data-row-id="1"]').click();
          document.querySelector('#req-tab-body').click();
          document.querySelector('#res-tab-raw').click();
          await settle();
          return { body, operation };
        })()`,
        true,
      );
      await settleLayout(cdp);

      const tree = await evaluate(
        cdp,
        `(() => {
          const tree = document.querySelector('#req-body .json-tree');
          const rootChildren = tree.querySelector(':scope > details > .json-tree-children');
          const keyLeft = (el) => Math.round(el.querySelector('.syn-key').getBoundingClientRect().left * 10) / 10;
          const lineFor = (name) => Array.from(rootChildren.children).find((child) => (child.querySelector('.syn-key') || {}).textContent === JSON.stringify(name));
          const queryLine = lineFor('query');
          const variablesNode = lineFor('variables');
          const noteLine = lineFor('note');
          const str = queryLine.querySelector('.json-tree-str');
          const toggle = str.nextElementSibling;
          const lineHeight = parseFloat(getComputedStyle(queryLine).lineHeight);
          const rootClose = tree.querySelector(':scope > details > .json-tree-close');
          return {
            controls: Array.from(tree.querySelectorAll('.json-tree-controls button')).map((button) => button.textContent + ':' + button.className),
            controlsFirst: tree.firstElementChild.className,
            linkBtnCount: tree.querySelectorAll('button.link-btn').length,
            depths: Array.from(tree.querySelectorAll('details')).map((node) => node.dataset.depth + ':' + node.open),
            queryKeyLeft: keyLeft(queryLine),
            variablesKeyLeft: keyLeft(variablesNode.querySelector('summary')),
            noteKeyLeft: keyLeft(noteLine),
            linePadding: getComputedStyle(noteLine).paddingLeft,
            closePadding: getComputedStyle(rootClose).paddingLeft,
            closeDisplay: getComputedStyle(rootClose).display,
            strText: str.textContent,
            strHeight: Math.round(str.getBoundingClientRect().height),
            lineHeight,
            toggleText: toggle.textContent,
            toggleExpanded: toggle.getAttribute('aria-expanded'),
            queryLineDisplay: getComputedStyle(queryLine).display,
            noteText: noteLine.querySelector('.syn-str').textContent,
            // The gap the key's ': ' opens, on the folded flex row and on a
            // plain sibling, plus the separator's own width against a bare
            // colon's — that trailing space is what a flex container drops.
            sepGaps: [queryLine, noteLine].map((line) => {
              const key = line.querySelector('.syn-key').getBoundingClientRect();
              const value = line.querySelector('.syn-str').getBoundingClientRect();
              return Math.round((value.left - key.right) * 100) / 100;
            }),
            sepTexts: [queryLine, noteLine].map((line) => line.textContent),
            // The distance from the end of the value's own text to the comma,
            // on the folded row that does not already fill its line. Measured
            // against the text and not the box: the comma is the next flex
            // item either way, so only the box growing past its text moves it.
            commaGap: (() => {
              const line = lineFor('hint');
              const value = line.querySelector('.json-tree-str');
              const textRange = document.createRange();
              textRange.selectNodeContents(value);
              const comma = Array.from(line.childNodes).find(
                (child) => child.nodeType === 3 && child.textContent === ',',
              );
              const commaRange = document.createRange();
              commaRange.selectNodeContents(comma);
              return (
                Math.round(
                  (commaRange.getBoundingClientRect().left - textRange.getBoundingClientRect().right) * 100,
                ) / 100
              );
            })(),
            hintLineDisplay: getComputedStyle(lineFor('hint')).display,
          };
        })()`,
      );
      expect(tree.controls).toEqual(['Expand all:json-tree-ctl', 'Collapse all:json-tree-ctl']);
      expect(tree.controlsFirst).toBe('json-tree-controls');
      expect(tree.linkBtnCount).toBe(0);
      // Root, variables (1), input (2) open; filters (3) and deep (4) folded.
      expect(tree.depths).toEqual(['0:true', '1:true', '2:true', '3:false', '4:false']);
      // Sibling keys under the same parent share one x, whether the row is a
      // summary (marker + gap), a plain line, or a folded long string.
      expect(tree.variablesKeyLeft).toBe(tree.noteKeyLeft);
      expect(tree.queryKeyLeft).toBe(tree.noteKeyLeft);
      expect(tree.linePadding).toBe('11px');
      expect(tree.closePadding).toBe('11px');
      expect(tree.closeDisplay).toBe('block');
      expect(tree.queryLineDisplay).toBe('flex');
      // The folded string is escaped exactly the way a short one is, so a
      // value carrying a quote, a backslash or a newline reads unambiguously
      // and round-trips; one text node still holds all of it, clamped to one
      // line until unfolded.
      expect(tree.strText).toBe(JSON.stringify(injected.operation));
      expect(JSON.parse(tree.strText)).toBe(injected.operation);
      expect(tree.strText).toContain('\\"a\\\\b\\"');
      expect(tree.strText).not.toContain('\n');
      expect(tree.strHeight).toBeLessThanOrEqual(Math.ceil(tree.lineHeight) + 2);
      expect(tree.toggleText).toBe('▸');
      expect(tree.toggleExpanded).toBe('false');
      expect(tree.noteText).toBe('"short"');
      // The comma closes the value, so it sits immediately after the value
      // box. With the value box allowed to grow (flex:1 1 auto) it filled the
      // row and pushed the comma to the far right of the line.
      expect(tree.hintLineDisplay).toBe('flex');
      expect(Math.abs(tree.commaGap)).toBeLessThanOrEqual(1);
      // The space after the key's colon is in both rows, not only the plain
      // one. The characters are pinned first — so a separator that lost the
      // space everywhere cannot satisfy the equality below by symmetry — then
      // the room they take: the folded row is a flex container, and a bare
      // ': ' text node there is an anonymous item whose trailing space goes.
      expect(tree.sepTexts[0].startsWith('"query": ')).toBe(true);
      expect(tree.sepTexts[1].startsWith('"note": ')).toBe(true);
      expect(Math.abs(tree.sepGaps[0] - tree.sepGaps[1])).toBeLessThanOrEqual(0.5);

      // Drag-selecting a folded row copies the JSON and nothing else. The
      // three controls this pane added — Expand all / Collapse all, the long
      // string's fold caret, and the collapsed node's " N items " summary —
      // are chrome, and without a user-select rule they landed in the drag and
      // in the copy, which is the same defect the URL row's rule closes.
      const foldedSelection = await evaluate(
        cdp,
        `(() => {
          const tree = document.querySelector('#req-body .json-tree');
          const select = (node) => {
            const selection = window.getSelection();
            selection.removeAllRanges();
            const range = document.createRange();
            range.selectNodeContents(node);
            selection.addRange(range);
            const text = selection.toString();
            selection.removeAllRanges();
            // The folded row is a flex line, so the selection carries a break
            // between its boxes. Empty pieces are dropped and the rest joined:
            // nothing that was selected is removed, only the layout's breaks.
            return text.split('\\n').filter(Boolean).join('');
          };
          const rootChildren = tree.querySelector(':scope > details > .json-tree-children');
          const lineFor = (name) => Array.from(rootChildren.children).find((child) => (child.querySelector('.syn-key') || {}).textContent === JSON.stringify(name));
          const collapsed = tree.querySelector('details[data-depth="3"]');
          return {
            foldedStringRow: select(lineFor('query')),
            collapsedSummary: select(collapsed.querySelector('summary')),
            controls: select(tree.querySelector('.json-tree-controls')),
            caretUserSelect: getComputedStyle(tree.querySelector('.json-tree-str-toggle')).userSelect,
            previewUserSelect: getComputedStyle(tree.querySelector('.json-tree-preview')).userSelect,
            ctlUserSelect: getComputedStyle(tree.querySelector('.json-tree-ctl')).userSelect,
            collapsedOpen: collapsed.open,
            previewText: collapsed.querySelector('.json-tree-preview').textContent,
          };
        })()`,
      );
      // The row is really folded, and its summary really carries a preview,
      // so neither assertion below is about an element that is not there.
      expect(foldedSelection.collapsedOpen).toBe(false);
      expect(foldedSelection.previewText.length).toBeGreaterThan(0);
      // What the drag carries IS the JSON of that row — the fold caret is not
      // in it, and the string is the whole escaped value even though only its
      // first line is painted. The behaviour is asserted before the mechanism,
      // so a regression names the copied text rather than a style property.
      expect(foldedSelection.foldedStringRow).toBe('"query": ' + JSON.stringify(injected.operation) + ',');
      expect(foldedSelection.collapsedSummary).toBe('"filters": {');
      expect(foldedSelection.controls).toBe('');
      expect(foldedSelection.caretUserSelect).toBe('none');
      expect(foldedSelection.previewUserSelect).toBe('none');
      expect(foldedSelection.ctlUserSelect).toBe('none');

      // The whole document is in the DOM, so a hit inside a folded node is an
      // ordinary match with no layout box: the count read "1 / 1" while the
      // pane showed nothing and the collapsed suffix had nothing to point at.
      // Landing on a hit that has no box now opens what hides it.
      const foldedHit = await evaluate(
        cdp,
        `(async () => {${WAIT_FOR_IN_PAGE}
          const count = () => document.querySelector('#req-body .pane-search-count').textContent;
          const input = document.querySelector('#req-body .pane-search-input');
          const folded = document.querySelector('#req-body details[data-depth="4"]');
          const openedBefore = folded.open;
          const before = count();
          input.value = 'level';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          await waitFor(() => count() !== before, 400);
          const mark = document.querySelector('#req-body mark.pane-search-hit-current');
          return {
            openedBefore,
            count: document.querySelector('#req-body .pane-search-count').textContent,
            hits: document.querySelectorAll('#req-body mark.pane-search-hit').length,
            insideFolded: !!mark && folded.contains(mark),
            openedAfter: folded.open,
            hasLayoutBox: !!mark && mark.offsetParent !== null,
            markWidth: mark ? Math.round(mark.getBoundingClientRect().width) : 0,
          };
        })()`,
        true,
      );
      expect(foldedHit.openedBefore).toBe(false);
      expect(foldedHit.count).toBe('1 / 1');
      expect(foldedHit.hits).toBe(1);
      expect(foldedHit.insideFolded).toBe(true);
      expect(foldedHit.openedAfter).toBe(true);
      expect(foldedHit.hasLayoutBox).toBe(true);
      expect(foldedHit.markWidth).toBeGreaterThan(0);
      await evaluate(
        cdp,
        `(async () => {${WAIT_FOR_IN_PAGE}
          const count = () => document.querySelector('#req-body .pane-search-count').textContent;
          const input = document.querySelector('#req-body .pane-search-input');
          const before = count();
          input.value = '';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          await waitFor(() => count() !== before, 400);
        })()`,
        true,
      );

      // A hit inside a FOLDED long string is the case the reveal was written
      // for and the one it missed: -webkit-line-clamp keeps the mark's box in
      // layout, so offsetParent is not null and nothing unfolded. "Obscured"
      // now also means "an ancestor that can be unfolded clips it".
      const clippedHit = await evaluate(
        cdp,
        `(async () => {${WAIT_FOR_IN_PAGE}
          const count = () => document.querySelector('#req-body .pane-search-count').textContent;
          const input = document.querySelector('#req-body .pane-search-input');
          const str = document.querySelector('#req-body .json-tree-str');
          const before = {
            expanded: str.classList.contains('json-tree-str--expanded'),
            clipped: str.scrollHeight > str.clientHeight,
          };
          const beforeCount = count();
          input.value = 'organizationRole';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          await waitFor(() => count() !== beforeCount, 400);
          const mark = document.querySelector('#req-body mark.pane-search-hit-current');
          const markRect = mark ? mark.getBoundingClientRect() : null;
          const strRect = str.getBoundingClientRect();
          return {
            before,
            insideString: !!mark && str.contains(mark),
            // The mark always had a box; that is why offsetParent never fired.
            hasLayoutBox: !!mark && mark.getClientRects().length > 0,
            expandedAfter: str.classList.contains('json-tree-str--expanded'),
            markInsideBox:
              !!markRect && markRect.top >= strRect.top - 0.5 && markRect.bottom <= strRect.bottom + 0.5,
            toggleExpanded: str.nextElementSibling.getAttribute('aria-expanded'),
          };
        })()`,
        true,
      );
      expect(clippedHit.before).toEqual({ expanded: false, clipped: true });
      expect(clippedHit.insideString).toBe(true);
      expect(clippedHit.hasLayoutBox).toBe(true);
      expect(clippedHit.expandedAfter).toBe(true);
      expect(clippedHit.markInsideBox).toBe(true);
      expect(clippedHit.toggleExpanded).toBe('true');

      // The same query, stored, is re-applied to every Body/Raw pane on the
      // same-row render — including the three the reader is not looking at,
      // where a mark also has offsetParent === null. Revealing there opened
      // nodes and pressed controls in a pane nobody had on screen.
      const hiddenPane = await evaluate(
        cdp,
        `(async () => {${WAIT_FOR_IN_PAGE}
          const settle = () =>
            new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 80))));
          const count = () => document.querySelector('#req-body .pane-search-count').textContent;
          const input = document.querySelector('#req-body .pane-search-input');
          const tab = document.querySelector('#req-tab-body');
          tab.focus();
          tab.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'f', ctrlKey: true, bubbles: true, cancelable: true,
          }));
          const before = count();
          input.value = 'level';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          await waitFor(() => count() !== before, 400);
          // Move the reader to Raw, then re-render the row so Body is rebuilt
          // and re-highlighted while it is the hidden pane.
          document.querySelector('#req-tab-raw').click();
          await settle();
          document.querySelector('#tbody tr[data-row-id="1"]').click();
          await settle();
          const body = document.querySelector('#req-body');
          const folded = body.querySelector('details[data-depth="4"]');
          const mark = body.querySelector('mark.pane-search-hit-current');
          return {
            activePane: document.querySelector('#req-tab-raw').getAttribute('aria-selected'),
            bodyDisplayed: body.getClientRects().length > 0,
            hitExists: !!mark,
            hitInsideFolded: !!mark && folded.contains(mark),
            // Untouched: the node the reveal would have opened is still shut.
            foldedOpen: folded.open,
            openNodes: Array.from(body.querySelectorAll('details')).map((node) => node.open),
            count: body.querySelector('.pane-search-count').textContent,
          };
        })()`,
        true,
      );
      expect(hiddenPane.activePane).toBe('true');
      expect(hiddenPane.bodyDisplayed).toBe(false);
      expect(hiddenPane.hitExists).toBe(true);
      expect(hiddenPane.hitInsideFolded).toBe(true);
      expect(hiddenPane.foldedOpen).toBe(false);
      expect(hiddenPane.openNodes).toEqual([true, true, true, false, false]);
      expect(hiddenPane.count).toBe('1 / 1');
      await evaluate(
        cdp,
        `(async () => {${WAIT_FOR_IN_PAGE}
          document.querySelector('#req-tab-body').click();
          const count = () => document.querySelector('#req-body .pane-search-count').textContent;
          const input = document.querySelector('#req-body .pane-search-input');
          const before = count();
          input.value = '';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          await waitFor(() => count() !== before, 400);
        })()`,
        true,
      );
      await settleLayout(cdp);

      const unfolded = await evaluate(
        cdp,
        `(() => {
          const str = document.querySelector('#req-body .json-tree-str');
          str.nextElementSibling.click();
          return {
            height: Math.round(str.getBoundingClientRect().height),
            lineHeight: parseFloat(getComputedStyle(str).lineHeight),
            toggleText: str.nextElementSibling.textContent,
            clipped: str.scrollHeight > str.clientHeight,
          };
        })()`,
      );
      // Unfolded it wraps instead of clamping: more than the one line the
      // fold showed.
      expect(unfolded.height).toBeGreaterThanOrEqual(Math.floor(unfolded.lineHeight * 2));
      expect(unfolded.toggleText).toBe('▾');
      expect(unfolded.clipped).toBe(false);

      // Collapse all keeps only the root open; Expand all opens everything.
      const folding = await evaluate(
        cdp,
        `(() => {
          const tree = document.querySelector('#req-body .json-tree');
          const [expandAll, collapseAll] = tree.querySelectorAll('.json-tree-controls button');
          const state = () => Array.from(tree.querySelectorAll('details')).map((node) => node.open);
          collapseAll.click();
          const collapsed = state();
          expandAll.click();
          const expanded = state();
          return { collapsed, expanded };
        })()`,
      );
      expect(folding).toEqual({
        collapsed: [true, false, false, false, false],
        expanded: [true, true, true, true, true],
      });

      // A click that ends with a live selection across the summary text is
      // a selection, not a toggle; a plain click still toggles.
      const guard = await evaluate(
        cdp,
        `(() => {
          const node = document.querySelector('#req-body details[data-depth="1"]');
          const summary = node.querySelector('summary');
          const before = node.open;
          const selection = window.getSelection();
          selection.removeAllRanges();
          const range = document.createRange();
          range.selectNodeContents(summary.querySelector('.syn-key'));
          selection.addRange(range);
          summary.click();
          const afterSelectedClick = node.open;
          selection.removeAllRanges();
          summary.click();
          return { before, afterSelectedClick, afterPlainClick: node.open };
        })()`,
      );
      expect(guard).toEqual({ before: true, afterSelectedClick: true, afterPlainClick: false });

      // Raw: the request line splits into method / path / protocol, a
      // hairline divides headers from the body, the body is the original
      // JSON text highlighted in place, and there is no nested <pre>.
      await evaluate(cdp, "document.querySelector('#req-tab-raw').click()");
      await settleLayout(cdp);
      const raw = await evaluate(
        cdp,
        `(() => {
          const pre = document.querySelector('#req-raw .code-raw');
          const nodes = Array.from(pre.childNodes);
          const divider = pre.querySelector('.raw-body-divider');
          const dividerAt = nodes.indexOf(divider);
          const bodyText = nodes.slice(dividerAt + 1).map((node) => node.textContent).join('');
          const described = (node) => (node.nodeType === 1 ? node.className + '=' + node.textContent : JSON.stringify(node.textContent));
          return {
            head: nodes.slice(0, 6).map(described),
            dividerCount: pre.querySelectorAll('.raw-body-divider').length,
            dividerDisplay: getComputedStyle(divider).display,
            dividerBorder: getComputedStyle(divider).borderTopWidth,
            dividerHeight: Math.round(divider.getBoundingClientRect().height),
            bodyText,
            bodyKeys: Array.from(pre.querySelectorAll('.syn-key')).map((key) => key.textContent).slice(0, 3),
            nestedPre: pre.querySelectorAll('pre').length,
            weightMethod: getComputedStyle(nodes[0]).fontWeight,
            weightPath: getComputedStyle(nodes[2]).fontWeight,
            toolbarFirst: document.querySelector('#req-raw').firstElementChild.className,
          };
        })()`,
      );
      expect(raw.head).toEqual([
        'syn-status-line=POST',
        '" "',
        'syn-hdr-val=/graphql?op=Viewer',
        '" "',
        'syn-status-line=HTTP/1.1',
        '"\\r"',
      ]);
      expect(raw.dividerCount).toBe(1);
      expect(raw.dividerDisplay).toBe('block');
      expect(raw.dividerBorder).toBe('1px');
      expect(raw.dividerHeight).toBe(1);
      expect(raw.bodyText).toBe(injected.body);
      expect(raw.bodyKeys).toEqual(['"query"', '"variables"', '"input"']);
      expect(raw.nestedPre).toBe(0);
      expect(raw.weightMethod).toBe('700');
      expect(raw.weightPath).toBe('400');
      expect(raw.toolbarFirst).toBe('pane-search-bar');

      // The response status line stays one span; its JSON body is highlighted too.
      const resRaw = await evaluate(
        cdp,
        `(() => {
          const pre = document.querySelector('#res-raw .code-raw');
          return {
            first: pre.firstChild.className + '=' + pre.firstChild.textContent,
            dividerCount: pre.querySelectorAll('.raw-body-divider').length,
            keys: Array.from(pre.querySelectorAll('.syn-key')).map((key) => key.textContent),
          };
        })()`,
      );
      expect(resRaw).toEqual({
        first: 'syn-status-line=HTTP/1.1 200 OK',
        dividerCount: 1,
        keys: ['"data"', '"viewer"', '"id"'],
      });
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

// Tier 2 UX: collapsible inspector halves, the pane's guidance line, the
// status bar's 900px compact breakpoint, the reopened status text, the grouped
// Columns menu with Reset, and the four distinct row-state looks.
const INSPECTOR_HALVES_MEASURE = `(() => {
  const panels = document.querySelector('.inspector-panels');
  const request = document.querySelector('#inspector-request');
  const response = document.querySelector('#inspector-response');
  const divider = document.querySelector('#inspector-divider');
  const requestToggle = document.querySelector('#inspector-request-toggle');
  const responseToggle = document.querySelector('#inspector-response-toggle');
  return {
    panelsHeight: Math.round(panels.getBoundingClientRect().height),
    requestHeight: Math.round(request.getBoundingClientRect().height),
    responseHeight: Math.round(response.getBoundingClientRect().height),
    requestCollapsed: request.classList.contains('is-collapsed'),
    responseCollapsed: response.classList.contains('is-collapsed'),
    requestContentDisplay: getComputedStyle(document.querySelector('#inspector-request-content')).display,
    responseContentDisplay: getComputedStyle(document.querySelector('#inspector-response-content')).display,
    requestExpanded: requestToggle.getAttribute('aria-expanded'),
    responseExpanded: responseToggle.getAttribute('aria-expanded'),
    requestTitle: requestToggle.title,
    toggleTag: requestToggle.tagName,
    dividerValueNow: divider.getAttribute('aria-valuenow'),
    dividerValueText: divider.getAttribute('aria-valuetext'),
    dividerDisabled: divider.getAttribute('aria-disabled'),
    dividerCursor: getComputedStyle(divider).cursor,
    stored: localStorage.getItem('networkPlus.inspectorSplit.v1'),
  };
})()`;

// The pane toolbar's height must fall, never rise, as the pane widens, and the
// query field must stay wide enough to read the query in. Both were pinned at
// one width before, and one width is exactly what hid the defects: the copy
// pair switched to icons at 460px while the bar really wrapped past 700px in
// Japanese, so the toolbar was one row at 440px and two at 538px; and the
// field, at flex:1 1 60px, was ~62px at the 440px pane and showed "BEACON"
// for a typed "BEACONWORD". These are properties over the band, not values.
const PANE_TOOLBAR_BAND_WIDTHS = [400, 440, 480, 520, 560, 600, 640, 680, 720, 760, 800, 860, 900];
const PANE_TOOLBAR_BAND_QUERY = 'BEACONWORD';
const PANE_TOOLBAR_BAND_MEASURE = `(() => {
  const pane = document.querySelector('#res-body');
  const bar = pane.querySelector('.pane-search-bar');
  const input = bar.querySelector('.pane-search-input');
  const inputStyle = getComputedStyle(input);
  const context = document.createElement('canvas').getContext('2d');
  context.font = [inputStyle.fontStyle, inputStyle.fontWeight, inputStyle.fontSize, inputStyle.fontFamily].join(' ');
  // An <input> reports scrollWidth === clientWidth until it is scrolled, so
  // "does the typed query fit" is measured in the field's own font instead.
  const textWidth = context.measureText(input.value).width;
  // Input clientWidth can already exclude inline padding (CSSWG #13502).
  // Measure the rendered content box so padding is subtracted exactly once.
  const contentWidth = input.getBoundingClientRect().width
    - parseFloat(inputStyle.borderLeftWidth) - parseFloat(inputStyle.borderRightWidth)
    - parseFloat(inputStyle.paddingLeft) - parseFloat(inputStyle.paddingRight);
  const rowsOf = (elements) => {
    const centres = [];
    for (const element of elements) {
      const rect = element.getBoundingClientRect();
      if (!rect.width) continue;
      const centre = rect.top + rect.height / 2;
      if (!centres.some((known) => Math.abs(known - centre) < 8)) centres.push(centre);
    }
    return centres.length;
  };
  return {
    paneWidth: Math.round(document.querySelector('#details').getBoundingClientRect().width),
    barRows: rowsOf(Array.from(bar.querySelectorAll(
      ':scope > .pane-search-controls > .pane-search-field, :scope > .pane-search-controls > .pane-search-nav-group, :scope > .body-view-toggle, :scope > .copy-actions',
    ))),
    barHeight: Math.round(bar.getBoundingClientRect().height),
    queryFits: textWidth <= contentWidth,
    queryContentWidth: Math.round(contentWidth),
    expandShown: !bar.querySelector('.pane-search-expand').hidden,
    copyLabelShown: getComputedStyle(bar.querySelector('.copy-btn-label')).display !== 'none',
    barOverflow: Math.round(bar.scrollWidth - bar.clientWidth),
    paneOverflow: Math.round(pane.scrollWidth - pane.clientWidth),
  };
})()`;

browserTest(
  'the pane toolbar height only falls as the pane widens and the query field stays readable',
  async () => {
    // A plain-text body past the 2,000-character preview limit with the query
    // beyond the cut, so the bar carries its widest set: a hit count with the
    // collapsed suffix, Expand all, two nav buttons and the copy pair.
    const body = 'lorem ipsum ' + PANE_TOOLBAR_BAND_QUERY + ' dolor sit amet '.repeat(1);
    const table = [];
    const shippedPaneCeilings = [];
    // One browser for both languages: the language is stored and the document
    // reloaded, which hands the second pass the same fresh page a second
    // launch handed it with one fewer spawn to fail on.
    const page = await launchPanelPage({
      executable: browserExecutable,
      width: 1400,
      height: 800,
      initScript: LIVE_CAPTURE_INIT_SCRIPT,
    });
    const { cdp } = page;
    try {
      for (const [languageIndex, language] of ['en', 'ja'].entries()) {
        if (languageIndex > 0) {
          await reloadInLanguage(page, language);
          // The band sweep leaves the window at the 4000px ceiling probe; the
          // next language starts from the window a fresh launch started from.
          await cdp.send('Emulation.setDeviceMetricsOverride', {
            width: 1400,
            height: 800,
            deviceScaleFactor: 1,
            mobile: false,
          });
        }
        expect(await evaluate(cdp, 'document.documentElement.lang')).toBe(language);
        await waitForLiveNetworkListener(cdp);
        const injected = await evaluate(
          cdp,
          `(async () => {
            const settle = () =>
              new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 60))));
            const body = ${JSON.stringify(body)}.repeat(160);
            globalThis.__networkPlusLiveListener({
              startedDateTime: new Date(1704067200000).toISOString(),
              time: 40,
              request: { method: 'GET', url: 'https://api.example.test/beacon', httpVersion: 'HTTP/1.1', headers: [] },
              response: {
                status: 200,
                statusText: 'OK',
                httpVersion: 'HTTP/1.1',
                headers: [{ name: 'content-type', value: 'text/plain' }],
                content: { size: body.length, mimeType: 'text/plain' },
              },
              getContent(callback) {
                callback(body, '');
              },
            });
            await settle();
            return body.length;
          })()`,
          true,
        );
        expect(injected).toBeGreaterThan(2000);
        await evaluate(
          cdp,
          `(() => {
            document.querySelector('#tbody tr[data-row-id="1"]').click();
            document.querySelector('#res-tab-body').click();
          })()`,
        );
        await settleLayout(cdp);
        await evaluate(
          cdp,
          `(async () => {${WAIT_FOR_IN_PAGE}
            const tab = document.querySelector('#res-tab-body');
            tab.focus();
            tab.dispatchEvent(new KeyboardEvent('keydown', {
              key: 'f', ctrlKey: true, bubbles: true, cancelable: true,
            }));
            const count = () => document.querySelector('#res-body .pane-search-count').textContent;
            const input = document.querySelector('#res-body .pane-search-input');
            const before = count();
            input.value = ${JSON.stringify(PANE_TOOLBAR_BAND_QUERY)};
            input.dispatchEvent(new Event('input', { bubbles: true }));
            await waitFor(() => count() !== before, 400);
          })()`,
          true,
        );
        for (const paneWidth of PANE_TOOLBAR_BAND_WIDTHS) {
          await cdp.send('Emulation.setDeviceMetricsOverride', {
            width: paneWidth + 480,
            height: 800,
            deviceScaleFactor: 1,
            mobile: false,
          });
          await settleLayout(cdp);
          await evaluate(cdp, `document.querySelector('#details').style.flexBasis = '${paneWidth}px'`);
          await settleLayout(cdp);
          table.push({ language, requested: paneWidth, ...(await evaluate(cdp, PANE_TOOLBAR_BAND_MEASURE)) });
        }
        // The pane's own shipped ceiling, read back rather than restated: the
        // override above is what lets the band reach widths the layout cannot,
        // and the label threshold has to be reachable UNDER this number.
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width: 4000,
          height: 800,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await evaluate(cdp, "document.querySelector('#details').style.flexBasis = ''");
        await settleLayout(cdp);
        shippedPaneCeilings.push({
          language,
          ceiling: await evaluate(
            cdp,
            "Math.round(document.querySelector('#details').getBoundingClientRect().width)",
          ),
        });
      }
    } finally {
      await page.close();
    }

    expect(table).toHaveLength(2 * PANE_TOOLBAR_BAND_WIDTHS.length);
    for (const cell of table) {
      const at = [cell.language, cell.requested];
      // The widest bar state really is the one being measured.
      expect([...at, cell.expandShown]).toEqual([...at, true]);
      // The typed query is legible at every width in the band: this is the
      // field's floor doing its work, and the count or the copy pair giving
      // way instead of the field.
      expect([...at, cell.queryFits]).toEqual([...at, true]);
      expect([...at, cell.queryContentWidth >= 100]).toEqual([...at, true]);
      // Nothing is pushed out of the bar or the pane at any width.
      expect([...at, cell.barOverflow <= 0]).toEqual([...at, true]);
      expect([...at, cell.paneOverflow <= 0]).toEqual([...at, true]);
      expect([...at, cell.barRows <= 2]).toEqual([...at, true]);
      // The copy pair's labels are only painted where the row can hold them:
      // that is what the container query is for, and its threshold has to
      // cover the whole band where the bar really wraps. At 460px the labels
      // came back at 480 while the bar still needed two rows to 620 in
      // Japanese, which is the non-monotonic step this replaced.
      expect([...at, cell.copyLabelShown && cell.barRows > 1]).toEqual([...at, false]);
    }
    // Not vacuous, and this is the assertion the vacuity hid: the labels are
    // painted at a width the pane can actually reach. The threshold used to be
    // 760px while .details is flex:0 0 clamp(440px,42%,760px) and is its own
    // size container, so the labelled state existed only at the band widths
    // this test forces past the clamp — every shipped width showed icons and
    // the "never labels beside a wrapped bar" line above asserted nothing.
    expect(shippedPaneCeilings).toHaveLength(2);
    for (const { language, ceiling } of shippedPaneCeilings) {
      const reachable = table.filter((cell) => cell.language === language && cell.requested <= ceiling);
      expect([language, ceiling > 0]).toEqual([language, true]);
      expect([language, reachable.some((cell) => cell.copyLabelShown)]).toEqual([language, true]);
      // And the icon state is still reached, so the container query is doing
      // work at both ends rather than having been switched off outright.
      expect([language, reachable.some((cell) => !cell.copyLabelShown)]).toEqual([language, true]);
    }
    // The property that a single width cannot state: widening the pane never
    // costs the reader a toolbar row. The row count is what monotonicity is
    // about — a 1px change in a one-row bar between languages is not a step.
    for (const language of ['en', 'ja']) {
      const band = table.filter((cell) => cell.language === language);
      for (let index = 1; index < band.length; index += 1) {
        expect([language, band[index - 1].requested, band[index].requested, band[index].barRows]).toEqual([
          language,
          band[index - 1].requested,
          band[index].requested,
          Math.min(band[index - 1].barRows, band[index].barRows),
        ]);
      }
      // Not vacuous: the band really does contain a width where the bar wraps
      // and a width where it does not.
      expect([language, band.some((cell) => cell.barRows === 2)]).toEqual([language, true]);
      expect([language, band.some((cell) => cell.barRows === 1)]).toEqual([language, true]);
    }
  },
  TEST_TIMEOUT_MS * 3,
);

browserTest(
  'the inspector halves collapse from their labels, persist, and restore with a double-click',
  async () => {
    // A tall pane on purpose: the split this journey drags, keys and resets
    // only exists while the pane is taller than the short-pane column's
    // @container (max-height:480px) threshold. The column mode that owns the
    // short pane has its own journey below.
    const page = await launchPanelPage({ executable: browserExecutable, width: 1280, height: 800 });
    const { cdp } = page;
    try {
      await waitForSampleCaptureAction(cdp);
      expect(await activateSampleCapture(cdp)).toBeGreaterThan(1);
      await settleLayout(cdp);
      const open = await evaluate(cdp, INSPECTOR_HALVES_MEASURE);
      expect(open).toMatchObject({
        requestCollapsed: false,
        responseCollapsed: false,
        requestExpanded: 'true',
        responseExpanded: 'true',
        requestTitle: 'Collapse the Request inspector to its tabs',
        toggleTag: 'BUTTON',
        dividerDisabled: 'false',
        dividerCursor: 'row-resize',
        stored: null,
      });
      expect(Math.abs(open.requestHeight - open.responseHeight)).toBeLessThanOrEqual(1);

      // Collapse Request: label + tab bar remain (~50px) and Response takes the rest.
      await evaluate(cdp, "document.querySelector('#inspector-request-toggle').click()");
      await settleLayout(cdp);
      const requestCollapsed = await evaluate(cdp, INSPECTOR_HALVES_MEASURE);
      expect(requestCollapsed).toMatchObject({
        requestCollapsed: true,
        responseCollapsed: false,
        requestContentDisplay: 'none',
        responseContentDisplay: 'block',
        requestExpanded: 'false',
        responseExpanded: 'true',
        requestTitle: 'Expand the Request inspector',
        dividerValueNow: '0',
        dividerValueText: 'Request inspector collapsed',
        dividerDisabled: 'true',
        dividerCursor: 'default',
        stored: '{"percent":50,"collapsed":"request"}',
      });
      expect(requestCollapsed.requestHeight).toBeLessThanOrEqual(60);
      // Three heights rounded independently of one another, so the relation is
      // asserted to the pixel that rounding alone can move it.
      expect(
        Math.abs(
          requestCollapsed.responseHeight -
            (requestCollapsed.panelsHeight - requestCollapsed.requestHeight - 3),
        ),
      ).toBeLessThanOrEqual(1);
      expect(await evaluate(cdp, "document.querySelector('#statusText').textContent")).toBe(
        'Request inspector collapsed. Double-click the divider to restore 50/50.',
      );

      // Resizing is paused while a half is collapsed.
      await evaluate(cdp, "document.querySelector('#inspector-divider').focus()");
      await pressKey(cdp, 'ArrowDown', 'ArrowDown', 40);
      await settleLayout(cdp);
      expect((await evaluate(cdp, INSPECTOR_HALVES_MEASURE)).requestHeight).toBe(requestCollapsed.requestHeight);

      // Collapsing the other half re-expands the first: both collapsed is not allowed.
      await evaluate(cdp, "document.querySelector('#inspector-response-toggle').click()");
      await settleLayout(cdp);
      const responseCollapsed = await evaluate(cdp, INSPECTOR_HALVES_MEASURE);
      expect(responseCollapsed).toMatchObject({
        requestCollapsed: false,
        responseCollapsed: true,
        requestExpanded: 'true',
        responseExpanded: 'false',
        dividerValueNow: '100',
        dividerValueText: 'Response inspector collapsed',
        stored: '{"percent":50,"collapsed":"response"}',
      });
      expect(responseCollapsed.responseHeight).toBeLessThanOrEqual(60);

      // The collapsed half survives a reload.
      await page.navigate();
      await waitForSampleCaptureAction(cdp);
      expect(await activateSampleCapture(cdp)).toBeGreaterThan(1);
      await settleLayout(cdp);
      const restored = await evaluate(cdp, INSPECTOR_HALVES_MEASURE);
      expect(restored).toMatchObject({ requestCollapsed: false, responseCollapsed: true, responseExpanded: 'false' });
      expect(restored.responseHeight).toBeLessThanOrEqual(60);

      // Clicking a tab in the collapsed half opens it again.
      await evaluate(cdp, "document.querySelector('#res-tab-body').click()");
      await settleLayout(cdp);
      const reopenedByTab = await evaluate(cdp, INSPECTOR_HALVES_MEASURE);
      expect(reopenedByTab).toMatchObject({ responseCollapsed: false, responseExpanded: 'true', stored: '{"percent":50,"collapsed":null}' });
      expect(await evaluate(cdp, "document.querySelector('#res-tab-body').classList.contains('active')")).toBe(true);

      // A keyed split persists and is restored on the next load ...
      await evaluate(cdp, "document.querySelector('#inspector-divider').focus()");
      await pressKey(cdp, 'ArrowDown', 'ArrowDown', 40, 8);
      await settleLayout(cdp);
      const keyed = await evaluate(cdp, INSPECTOR_HALVES_MEASURE);
      expect(Number(keyed.dividerValueNow)).toBeGreaterThan(50);
      expect(keyed.stored).toBe('{"percent":' + keyed.dividerValueNow + ',"collapsed":null}');
      await page.navigate();
      await waitForSampleCaptureAction(cdp);
      expect(await activateSampleCapture(cdp)).toBeGreaterThan(1);
      await settleLayout(cdp);
      const restoredSplit = await evaluate(cdp, INSPECTOR_HALVES_MEASURE);
      expect(restoredSplit.dividerValueNow).toBe(keyed.dividerValueNow);
      // The pane's height differs between loads (the status bar wraps a
      // different message), so the restored split is checked as a share.
      expect(
        Math.abs(restoredSplit.requestHeight - (Number(keyed.dividerValueNow) / 100) * (restoredSplit.panelsHeight - 3)),
      ).toBeLessThanOrEqual(1);

      // ... and a double-click on the divider restores 50/50 with both halves open.
      await evaluate(
        cdp,
        "document.querySelector('#inspector-divider').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))",
      );
      await settleLayout(cdp);
      const reset = await evaluate(cdp, INSPECTOR_HALVES_MEASURE);
      expect(reset).toMatchObject({
        requestCollapsed: false,
        responseCollapsed: false,
        dividerValueNow: '50',
        dividerDisabled: 'false',
        stored: '{"percent":50,"collapsed":null}',
      });
      expect(Math.abs(reset.requestHeight - reset.responseHeight)).toBeLessThanOrEqual(1);
      expect(await evaluate(cdp, "document.querySelector('#statusText').textContent")).toBe(
        'Request and response inspectors restored to 50/50.',
      );
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

// Tier 3 UX: the short-pane column. Bottom-docked DevTools and the stacked
// layout leave each inspector about four rows tall, so under
// @container (max-height:480px) on .details the two peepholes become one
// scrolling column. Everything here is a property — a display keyword, a
// pinned label, an unclipped half, an absent inline height — because the row
// counts and label heights it is really about are font-derived, and CI renders
// with fallback fonts two tiers wider than this machine's.
const INSPECTOR_COLUMN_MEASURE = `(() => {
  const panels = document.querySelector('.inspector-panels');
  const request = document.querySelector('#inspector-request');
  const response = document.querySelector('#inspector-response');
  const requestArea = document.querySelector('#inspector-request-content');
  const responseArea = document.querySelector('#inspector-response-content');
  const requestLabel = document.querySelector('#inspector-request-toggle');
  const responseLabel = document.querySelector('#inspector-response-toggle');
  const divider = document.querySelector('#inspector-divider');
  const clipped = (area) => area.scrollHeight > area.clientHeight + 1;
  return {
    panelsDisplay: getComputedStyle(panels).display,
    panelsOverflowY: getComputedStyle(panels).overflowY,
    panelsScrolls: panels.scrollHeight > panels.clientHeight + 1,
    requestLabelPosition: getComputedStyle(requestLabel).position,
    responseLabelPosition: getComputedStyle(responseLabel).position,
    dividerDisplay: getComputedStyle(divider).display,
    dividerHeight: Math.round(divider.getBoundingClientRect().height),
    dividerValueNow: divider.getAttribute('aria-valuenow'),
    requestHeight: Math.round(request.getBoundingClientRect().height),
    responseHeight: Math.round(response.getBoundingClientRect().height),
    panelsHeight: Math.round(panels.getBoundingClientRect().height),
    requestInlineHeight: request.style.height || null,
    responseInlineHeight: response.style.height || null,
    requestAreaClipped: clipped(requestArea),
    responseAreaClipped: clipped(responseArea),
    requestCollapsed: request.classList.contains('is-collapsed'),
    documentOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    statusText: document.querySelector('#statusText').textContent,
    activeElementId: document.activeElement ? document.activeElement.id || document.activeElement.tagName : null,
    // One scrolling column, one sticky layer per half — the caption, and only
    // the caption. The tab bar and the pane toolbar deliberately ride with
    // their content instead: three pinned strips in a 276px column would
    // rebuild the peephole the column exists to remove, and the caption is the
    // one control the column still needs pinned, because it is the collapse
    // toggle that puts a half back.
    stickyDescendants: Array.from(panels.querySelectorAll('*'))
      .filter((element) => getComputedStyle(element).position === 'sticky')
      .map((element) => element.id || element.className),
    stored: localStorage.getItem('networkPlus.inspectorSplit.v1'),
  };
})()`;

// While its section is visible, the sticky caption stays clickable without
// another sticky control covering it. Scrolled to five positions rather than
// spot-checked at one: when the half stops being a scrollport the pane
// toolbar re-parents its stickiness to the column, and the collision it
// caused appeared part of the way down, not at the top.
const INSPECTOR_COLUMN_SCROLL_MATRIX = `(() => {
  const panels = document.querySelector('.inspector-panels');
  const requestLabel = document.querySelector('#inspector-request-toggle');
  const responseArea = document.querySelector('#inspector-response-content');
  const maximum = panels.scrollHeight - panels.clientHeight;
  const positions = [];
  for (const fraction of [0, 0.25, 0.5, 0.75, 1]) {
    panels.scrollTop = Math.round(maximum * fraction);
    const panelsBox = panels.getBoundingClientRect();
    const labelBox = requestLabel.getBoundingClientRect();
    const halfBox = requestLabel.closest('.inspector-half').getBoundingClientRect();
    const expectedTop = Math.min(panelsBox.top, halfBox.bottom - labelBox.height);
    const expectedVisible = Math.min(expectedTop + labelBox.height, panelsBox.bottom) -
      Math.max(expectedTop, panelsBox.top) >= 1;
    const visibleTop = Math.max(panelsBox.top, labelBox.top);
    const visibleBottom = Math.min(panelsBox.bottom, labelBox.bottom);
    const labelVisible = visibleBottom - visibleTop >= 1;
    const hit = labelVisible ? document.elementFromPoint(
      labelBox.left + labelBox.width / 2,
      (visibleTop + visibleBottom) / 2,
    ) : null;
    positions.push({
      fraction,
      labelTopOffset: Math.round(labelBox.top - panelsBox.top),
      expectedLabelTopOffset: Math.round(expectedTop - panelsBox.top),
      expectedVisible,
      labelVisible,
      // The caption is the collapse toggle, so being on top is not cosmetic.
      labelHit: Boolean(hit) && (hit === requestLabel || requestLabel.contains(hit)),
      scrollTop: panels.scrollTop,
      // Every pane toolbar rides with its own content: its offset from the top
      // of the column falls by exactly what was scrolled. A toolbar that has
      // re-stuck to the column instead stops dead at the caption and covers it,
      // which is a constant offset, not a falling one.
      barOffsets: Object.fromEntries(
        Array.from(panels.querySelectorAll('.pane-search-bar'))
          .filter((bar) => bar.getBoundingClientRect().height > 0)
          .map((bar) => [bar.parentElement.id, Math.round(bar.getBoundingClientRect().top - panelsBox.top)]),
      ),
      // The tab bars ride with their content for the same reason and are
      // measured the same way: this is the shipped answer to "should the tab
      // bar stick under the caption?", stated as a measurement rather than
      // left to a comment.
      tabBarOffsets: Object.fromEntries(
        Array.from(panels.querySelectorAll('.tab-bar'))
          .filter((bar) => bar.getBoundingClientRect().height > 0)
          .map((bar) => [bar.id, Math.round(bar.getBoundingClientRect().top - panelsBox.top)]),
      ),
      // At the bottom of the column the response half has to be all the way
      // in: that is the 503 whose response headers used to need a second drag.
      responseTailReached: Math.round(responseArea.getBoundingClientRect().bottom - panelsBox.bottom) <= 2,
    });
  }
  panels.scrollTop = 0;
  return positions;
})()`;

browserTest(
  'a short details pane becomes one scrolling column and the tall pane keeps its split',
  async () => {
    const page = await launchPanelPage({ executable: browserExecutable, width: 1280, height: 800 });
    const { cdp } = page;
    const resizeTo = async (width, height) => {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      await settleLayout(cdp);
    };
    try {
      // The focus hand-off below is driven by the divider's own blur, and a
      // document the browser does not consider focused dispatches no focus or
      // blur events at all. This is the focused DevTools panel a reader is
      // actually tabbing through.
      await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
      await waitForSampleCaptureAction(cdp);
      expect(await activateSampleCapture(cdp)).toBeGreaterThan(1);
      await settleLayout(cdp);

      // Tall: the split layout, untouched by the container query.
      const tall = await evaluate(cdp, INSPECTOR_COLUMN_MEASURE);
      expect(tall).toMatchObject({
        panelsDisplay: 'flex',
        panelsScrolls: false,
        requestLabelPosition: 'static',
        responseLabelPosition: 'static',
        dividerHeight: 3,
        requestInlineHeight: null,
        documentOverflowX: 0,
      });
      expect(tall.dividerDisplay).not.toBe('none');
      expect(Math.abs(tall.requestHeight - tall.responseHeight)).toBeLessThanOrEqual(1);

      // Drag the split lopsided while the pane is tall, so the column mode is
      // entered with inline px heights to dispose of.
      await evaluate(cdp, "document.querySelector('#inspector-divider').focus()");
      await pressKey(cdp, 'ArrowDown', 'ArrowDown', 40, 8);
      await pressKey(cdp, 'ArrowDown', 'ArrowDown', 40, 8);
      await settleLayout(cdp);
      const keyed = await evaluate(cdp, INSPECTOR_COLUMN_MEASURE);
      expect(Number(keyed.dividerValueNow)).toBeGreaterThan(50);
      expect(keyed.requestInlineHeight).not.toBeNull();
      expect(keyed.stored).toBe('{"percent":' + keyed.dividerValueNow + ',"collapsed":null}');

      // A middle short height, not only the extreme one: at 1440x420 the
      // stored split is impossible anyway and the old code cleared it by
      // accident, so 420 alone would pass over a live defect.
      await resizeTo(1440, 560);
      const middle = await evaluate(cdp, INSPECTOR_COLUMN_MEASURE);
      expect(middle).toMatchObject({
        panelsDisplay: 'block',
        requestInlineHeight: null,
        responseInlineHeight: null,
        requestAreaClipped: false,
        responseAreaClipped: false,
        documentOverflowX: 0,
      });

      // Bottom-docked DevTools: one scrolling column, sticky captions, no divider.
      await resizeTo(1440, 420);
      const column = await evaluate(cdp, INSPECTOR_COLUMN_MEASURE);
      expect(column).toMatchObject({
        panelsDisplay: 'block',
        panelsOverflowY: 'auto',
        panelsScrolls: true,
        requestLabelPosition: 'sticky',
        responseLabelPosition: 'sticky',
        dividerDisplay: 'none',
        dividerHeight: 0,
        requestInlineHeight: null,
        responseInlineHeight: null,
        // Neither half is a peephole any more: both are laid out in full and
        // the one column is what scrolls.
        requestAreaClipped: false,
        responseAreaClipped: false,
        documentOverflowX: 0,
      });

      // Headers is deliberately bar-less now. Inactive Body/Raw bars keep
      // sticky styles in the DOM but no layout box; only the captions of
      // the selected Headers panes can pin to the column.
      expect(
        await evaluate(cdp, "document.querySelectorAll('#req-headers .pane-search-bar,#res-headers .pane-search-bar').length"),
      ).toBe(0);
      expect(
        column.stickyDescendants.filter((name) => !name.startsWith('pane-search-bar')),
      ).toEqual(['inspector-request-toggle', 'inspector-response-toggle']);
      // Select Raw before measuring a pane toolbar's scroll movement.
      await evaluate(cdp, "document.querySelector('#req-tab-raw').click()");
      await settleLayout(cdp);
      expect(
        await evaluate(cdp, "document.querySelector('#req-raw .pane-search-bar').getClientRects().length"),
      ).toBeGreaterThan(0);
      const scrolled = await evaluate(cdp, INSPECTOR_COLUMN_SCROLL_MATRIX);
      expect(scrolled).toHaveLength(5);
      expect(Object.keys(scrolled[0].barOffsets)).toEqual(['req-raw']);
      expect(scrolled[0]).toMatchObject({ labelVisible: true, labelHit: true });
      for (const position of scrolled) {
        expect({
          fraction: position.fraction,
          labelVisible: position.labelVisible,
          labelHit: position.labelHit,
        }).toEqual({
          fraction: position.fraction,
          labelVisible: position.expectedVisible,
          labelHit: position.expectedVisible,
        });
        // At the very end a sticky caption can leave with its section while
        // the response remains reachable. Compare with its containing block.
        expect(Math.abs(position.labelTopOffset - position.expectedLabelTopOffset)).toBeLessThanOrEqual(1);
      }
      // Both loops below skip: a position the column did not actually scroll
      // to, and a bar the previous reading did not have. A column that stopped
      // scrolling, or a selector that stopped matching, would take every
      // assertion with it and still pass, so the skips are counted and the
      // counts are asserted afterwards.
      let measuredTransitions = 0;
      let measuredBarRides = 0;
      let measuredTabBarRides = 0;
      for (let index = 1; index < scrolled.length; index += 1) {
        const previous = scrolled[index - 1];
        const current = scrolled[index];
        const travelled = current.scrollTop - previous.scrollTop;
        if (travelled === 0) continue;
        measuredTransitions += 1;
        for (const paneId of Object.keys(current.barOffsets)) {
          if (!(paneId in previous.barOffsets)) continue;
          measuredBarRides += 1;
          expect({ paneId, moved: previous.barOffsets[paneId] - current.barOffsets[paneId] }).toEqual({
            paneId,
            moved: travelled,
          });
        }
        // Same for the tab bars: they ride, they do not pin. This is the
        // shipped answer to whether the tab bar should stick under the
        // caption — one scrolling column, one sticky layer — and it is
        // asserted rather than only written down in the checklist.
        for (const barId of Object.keys(current.tabBarOffsets)) {
          if (!(barId in previous.tabBarOffsets)) continue;
          measuredTabBarRides += 1;
          expect({ barId, moved: previous.tabBarOffsets[barId] - current.tabBarOffsets[barId] }).toEqual({
            barId,
            moved: travelled,
          });
        }
      }
      // The matrix really measured something: the column scrolled between
      // readings, and both kinds of bar were on screen while it did.
      expect({
        measuredTransitions: measuredTransitions > 0,
        measuredBarRides: measuredBarRides > 0,
        measuredTabBarRides: measuredTabBarRides > 0,
      }).toEqual({ measuredTransitions: true, measuredBarRides: true, measuredTabBarRides: true });
      // The Raw pane supplies the toolbar rides; both halves supply their tab
      // bars, not one tab bar measured over and over.
      expect(Object.keys(scrolled[0].tabBarOffsets).length).toBeGreaterThanOrEqual(2);
      expect(scrolled[scrolled.length - 1].responseTailReached).toBe(true);
      // Raw's toolbar rides with its own scrollport; no tab bar sticks to the
      // column and creates a third pinned strip.

      // The vertical split is off while the column is on. The divider has no box
      // to click or focus here, so the events are dispatched at it directly —
      // which is exactly the reach a stale focus would still have.
      // On the empty Cookies tab on purpose: with Headers showing, the request
      // half is naturally taller than the whole column and the split maths
      // refuses every step anyway, so an ungated handler would look innocent.
      // A short pane is where a keyed step really would land.
      await evaluate(cdp, "document.querySelector('#req-tab-cookies').click()");
      await settleLayout(cdp);
      await evaluate(
        cdp,
        "document.querySelector('#inspector-divider').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))",
      );
      // A whole pointer drag, aimed at the middle of the column where the split
      // maths would accept it.
      await evaluate(
        cdp,
        `(() => {
          const panels = document.querySelector('.inspector-panels');
          const box = panels.getBoundingClientRect();
          const middle = Math.round(box.top + box.height / 2);
          document
            .querySelector('#inspector-divider')
            .dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientY: middle }));
          document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientY: middle }));
          document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientY: middle }));
          return true;
        })()`,
      );
      await evaluate(
        cdp,
        "document.querySelector('#inspector-divider').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))",
      );
      await settleLayout(cdp);
      expect(await evaluate(cdp, INSPECTOR_COLUMN_MEASURE)).toMatchObject({
        panelsDisplay: 'block',
        requestInlineHeight: null,
        responseInlineHeight: null,
        statusText: column.statusText,
        stored: keyed.stored,
      });
      await evaluate(cdp, "document.querySelector('#req-tab-headers').click()");
      await settleLayout(cdp);

      // Collapsing a half still works in the column, and the column still scrolls.
      await evaluate(cdp, "document.querySelector('#inspector-request-toggle').click()");
      await settleLayout(cdp);
      const collapsed = await evaluate(cdp, INSPECTOR_COLUMN_MEASURE);
      expect(collapsed).toMatchObject({
        panelsDisplay: 'block',
        requestCollapsed: true,
        responseAreaClipped: false,
        requestInlineHeight: null,
      });
      expect(collapsed.requestHeight).toBeLessThan(column.requestHeight);
      // And the announcement names a control that is here. The split's
      // sentence sends the reader to the divider; in the column that divider
      // is display:none, so it names the caption they just clicked instead —
      // which is exactly the control that puts the half back.
      expect(collapsed.statusText).toBe(
        'Request inspector collapsed. Click Request again to restore it.',
      );
      // Expanding it again goes through the same restore path the reopened
      // details pane uses, and that path must not hand the remembered percent
      // back while the column is on. Read in the SAME turn as the click, before
      // a frame can run: ungated, the halves take inline heights for exactly one
      // frame and the observer then clears them, so a settled measurement sees
      // the tidied state and never the flash the reader would.
      expect(
        await evaluate(
          cdp,
          `(() => {
            document.querySelector('#inspector-request-toggle').click();
            const request = document.querySelector('#inspector-request');
            const response = document.querySelector('#inspector-response');
            return {
              requestCollapsed: request.classList.contains('is-collapsed'),
              requestInlineHeight: request.style.height || null,
              responseInlineHeight: response.style.height || null,
            };
          })()`,
        ),
      ).toEqual({ requestCollapsed: false, requestInlineHeight: null, responseInlineHeight: null });
      await settleLayout(cdp);

      // display:block on .inspector-panels must not out-rank the [hidden] rule:
      // the comparison view hides the column the same way it hid the split.
      expect(
        await evaluate(
          cdp,
          `(() => {
            const panels = document.querySelector('.inspector-panels');
            panels.hidden = true;
            const display = getComputedStyle(panels).display;
            panels.hidden = false;
            return display;
          })()`,
        ),
      ).toBe('none');

      // Tall again: the divider comes back and so does the remembered split.
      await resizeTo(1280, 800);
      const restored = await evaluate(cdp, INSPECTOR_COLUMN_MEASURE);
      expect(restored).toMatchObject({
        panelsDisplay: 'flex',
        panelsScrolls: false,
        requestLabelPosition: 'static',
        dividerHeight: 3,
        dividerValueNow: keyed.dividerValueNow,
        stored: keyed.stored,
      });
      expect(restored.dividerDisplay).not.toBe('none');
      expect(restored.requestInlineHeight).not.toBeNull();
      expect(
        Math.abs(restored.requestHeight - (Number(keyed.dividerValueNow) / 100) * (restored.panelsHeight - 3)),
      ).toBeLessThanOrEqual(1);
      // The other branch of the same sentence: with the divider back, the
      // announcement is the divider's again, byte for byte what it always was.
      await evaluate(cdp, "document.querySelector('#inspector-request-toggle').click()");
      await settleLayout(cdp);
      expect(await evaluate(cdp, "document.querySelector('#statusText').textContent")).toBe(
        'Request inspector collapsed. Double-click the divider to restore 50/50.',
      );
      await evaluate(cdp, "document.querySelector('#inspector-request-toggle').click()");
      await settleLayout(cdp);

      // The divider's focus across the threshold. Going short, the divider
      // loses its box and the browser drops the focus to <body>; the panel
      // hands it to the response caption, the control that still does the
      // divider's job in the column. Going tall again it hands it back.
      await evaluate(cdp, "document.querySelector('#inspector-divider').focus()");
      expect(await evaluate(cdp, INSPECTOR_COLUMN_MEASURE)).toMatchObject({
        panelsDisplay: 'flex',
        activeElementId: 'inspector-divider',
      });
      await resizeTo(1440, 420);
      expect(await evaluate(cdp, INSPECTOR_COLUMN_MEASURE)).toMatchObject({
        panelsDisplay: 'block',
        dividerDisplay: 'none',
        activeElementId: 'inspector-response-toggle',
      });
      await resizeTo(1280, 800);
      expect(await evaluate(cdp, INSPECTOR_COLUMN_MEASURE)).toMatchObject({
        panelsDisplay: 'flex',
        activeElementId: 'inspector-divider',
      });

      // Only while the caption still holds it: a reader who moved on keeps the
      // focus they chose, and the divider does not snatch it back on the way
      // up. Without this the hand-back is a focus steal on every resize.
      await evaluate(cdp, "document.querySelector('#inspector-divider').focus()");
      await resizeTo(1440, 420);
      expect(await evaluate(cdp, INSPECTOR_COLUMN_MEASURE)).toMatchObject({
        activeElementId: 'inspector-response-toggle',
      });
      await evaluate(cdp, "document.querySelector('#res-tab-headers').focus()");
      await resizeTo(1280, 800);
      expect(await evaluate(cdp, INSPECTOR_COLUMN_MEASURE)).toMatchObject({
        panelsDisplay: 'flex',
        activeElementId: 'res-tab-headers',
      });

      // The hand-over may not depend on which of the two events arrives
      // first. The mode change takes the divider's box away and the browser
      // drops its focus to <body>; nothing orders that drop against the
      // resize that runs the crossing, and a hand-over that reads
      // activeElement inside the crossing loses the focus for good whenever
      // the resize wins. Both orders are therefore forced here, in one task
      // each, by giving .details a short height (the container query is on
      // .details) and then firing the blur and the resize in the order named.
      // The assertion is the end state after the crossing settles, which is
      // the same sentence for both.
      const forceCrossingInOrder = (order) => `(() => {
        const details = document.querySelector('#details');
        const divider = document.querySelector('#inspector-divider');
        const panels = document.querySelector('.inspector-panels');
        divider.focus();
        const before = getComputedStyle(panels).display;
        details.style.height = '400px';
        const after = getComputedStyle(panels).display;
        if (${JSON.stringify(order)} === 'blur first') {
          divider.blur();
          window.dispatchEvent(new Event('resize'));
        } else {
          window.dispatchEvent(new Event('resize'));
          divider.blur();
        }
        return { before, after };
      })()`;
      for (const order of ['blur first', 'resize first']) {
        const forced = await evaluate(cdp, forceCrossingInOrder(order));
        // The crossing really happened, in this very task: without that the
        // assertion below would be about a pane that never changed mode.
        expect([order, forced]).toEqual([order, { before: 'flex', after: 'block' }]);
        await settleLayout(cdp);
        expect([order, (await evaluate(cdp, INSPECTOR_COLUMN_MEASURE)).activeElementId]).toEqual([
          order,
          'inspector-response-toggle',
        ]);
        await evaluate(
          cdp,
          `(() => {
            document.querySelector('#details').style.height = '';
            window.dispatchEvent(new Event('resize'));
            return true;
          })()`,
        );
        await settleLayout(cdp);
        // And back the other way, still without a real window resize.
        expect([order, (await evaluate(cdp, INSPECTOR_COLUMN_MEASURE)).activeElementId]).toEqual([
          order,
          'inspector-divider',
        ]);
      }

      // And a crossing the divider was never part of leaves the focus alone in
      // both directions, so the hand-off is owed only where it was taken.
      await evaluate(cdp, "document.querySelector('#detailsCloseBtn').focus()");
      await resizeTo(1440, 420);
      expect(await evaluate(cdp, INSPECTOR_COLUMN_MEASURE)).toMatchObject({
        panelsDisplay: 'block',
        activeElementId: 'detailsCloseBtn',
      });
      await resizeTo(1280, 800);
      expect(await evaluate(cdp, INSPECTOR_COLUMN_MEASURE)).toMatchObject({
        panelsDisplay: 'flex',
        activeElementId: 'detailsCloseBtn',
      });
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

const INSPECTOR_EMPTY_MEASURE = `(() => {
  const empty = document.querySelector('#inspectorEmptyState');
  const panels = document.querySelector('.inspector-panels');
  return {
    detailsHidden: document.querySelector('#details').hidden,
    // Hidden by .content.details-empty while nothing is selected, not by the hidden attribute.
    detailsShown: document.querySelector('#details').getClientRects().length > 0,
    emptyHidden: empty.hidden,
    emptyDisplay: getComputedStyle(empty).display,
    emptyText: empty.textContent,
    panelsHidden: panels.hidden,
    panelsDisplay: getComputedStyle(panels).display,
    panelsAriaHidden: panels.getAttribute('aria-hidden'),
    title: document.querySelector('#detailsTitle').textContent,
  };
})()`;

browserTest(
  'the details pane shows one guidance line until a request is selected',
  async () => {
    const page = await launchPanelPage({ executable: browserExecutable, width: 1280, height: 800 });
    const { cdp } = page;
    try {
      await waitForSampleCaptureAction(cdp);
      await settleLayout(cdp);
      expect(await evaluate(cdp, INSPECTOR_EMPTY_MEASURE)).toEqual({
        detailsHidden: false,
        detailsShown: false,
        emptyHidden: false,
        emptyDisplay: 'block',
        emptyText: 'Select a request to inspect it — click a row, ↑↓ to move, Enter to open',
        panelsHidden: true,
        panelsDisplay: 'none',
        panelsAriaHidden: 'true',
        title: 'Select a request...',
      });
      expect(await activateSampleCapture(cdp)).toBeGreaterThan(1);
      await settleLayout(cdp);
      expect(await evaluate(cdp, INSPECTOR_EMPTY_MEASURE)).toMatchObject({
        detailsHidden: false,
        detailsShown: true,
        emptyHidden: true,
        emptyDisplay: 'none',
        panelsHidden: false,
        panelsDisplay: 'flex',
        panelsAriaHidden: null,
      });
      // Leaving the sample clears the pane: the guidance line returns and the pane hides again.
      await evaluate(cdp, "document.querySelector('#sampleExitBtn').click()");
      await settleLayout(cdp);
      expect(await evaluate(cdp, INSPECTOR_EMPTY_MEASURE)).toMatchObject({
        detailsShown: false,
        emptyHidden: false,
        panelsHidden: true,
        title: 'Select a request...',
      });
      // The guidance line translates with the rest of the pane.
      await reloadInLanguage(page, 'ja');
      await settleLayout(cdp);
      expect(await evaluate(cdp, INSPECTOR_EMPTY_MEASURE)).toMatchObject({
        emptyHidden: false,
        emptyText: 'リクエストを選択すると内容を確認できます — 行をクリック、↑↓ で移動、Enter で開く',
        panelsHidden: true,
      });
      // Screen readers hear the same language as the tooltip: the header's
      // icon-only buttons translate their aria-label, not just their title.
      expect(
        await evaluate(
          cdp,
          `(() => {
            const describe = (id) => {
              const el = document.querySelector(id);
              return { label: el.getAttribute('aria-label'), title: el.title };
            };
            return { close: describe('#detailsCloseBtn'), copyUrl: describe('#detailsCopyUrlBtn') };
          })()`,
        ),
      ).toEqual({
        close: { label: 'リクエスト詳細を閉じる', title: 'リクエスト詳細を閉じる' },
        copyUrl: { label: 'サニタイズ済み URL をコピー', title: 'サニタイズ済み URL をコピー' },
      });
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'reopening the details pane by selection replaces the close notice with the new request',
  async () => {
    const page = await launchPanelPage({ executable: browserExecutable, width: 1280, height: 800 });
    const { cdp } = page;
    try {
      await waitForSampleCaptureAction(cdp);
      expect(await activateSampleCapture(cdp)).toBeGreaterThan(1);
      await settleLayout(cdp);
      const statusText = () => evaluate(cdp, "document.querySelector('#statusText').textContent");
      const before = await statusText();
      expect(before).toMatch(/^Local sample capture: 3 synthetic requests loaded\./);
      await evaluate(cdp, "document.querySelector('#detailsCloseBtn').click()");
      await settleLayout(cdp);
      expect(await statusText()).toBe('Request details closed. Select a request to reopen.');
      await evaluate(cdp, "document.querySelectorAll('#tbody tr[data-row-id]')[1].click()");
      await settleLayout(cdp);
      expect(await evaluate(cdp, "document.querySelector('#details').hidden")).toBe(false);
      // The notice is answered by the request that answered it, not by the
      // sample-capture line the notice happened to displace.
      expect(await statusText()).toBe('Selected POST · checkout.network-plus.test · 503 Service Unavailable.');
      expect(await statusText()).not.toBe(before);
      // That line names one request. Selecting another one must not leave the
      // bar naming the request that is no longer selected.
      await evaluate(cdp, "document.querySelectorAll('#tbody tr[data-row-id]')[2].click()");
      await settleLayout(cdp);
      const afterSecond = await statusText();
      expect(afterSecond).not.toContain('checkout.network-plus.test');
      expect(afterSecond).toBe('Selected GET · static.network-plus.test · 304 Not Modified.');
      await evaluate(cdp, "document.querySelectorAll('#tbody tr[data-row-id]')[0].click()");
      await settleLayout(cdp);
      expect(await statusText()).toBe('Selected GET · api.network-plus.test · 200 OK.');
      // A message written while the pane was closed is not replaced. It is
      // written through a real setStatus path (the Columns menu's Reset), so
      // the guard cannot pass on a hand-planted #statusText string.
      await evaluate(cdp, "document.querySelector('#detailsCloseBtn').click()");
      await settleLayout(cdp);
      expect(await statusText()).toBe('Request details closed. Select a request to reopen.');
      await evaluate(cdp, "document.querySelector('#columnsBtn').click()");
      await settleLayout(cdp);
      await evaluate(
        cdp,
        `(() => {
          Array.from(document.querySelectorAll('#columnsMenu .columns-header-action'))
            .find((button) => button.textContent === 'Reset')
            .click();
        })()`,
      );
      await settleLayout(cdp);
      const other = 'Columns reset to the default visibility and widths.';
      expect(await statusText()).toBe(other);
      expect(await evaluate(cdp, "document.querySelector('#details').hidden")).toBe(true);
      await evaluate(cdp, "document.querySelectorAll('#tbody tr[data-row-id]')[2].click()");
      await settleLayout(cdp);
      expect(await evaluate(cdp, "document.querySelector('#details').hidden")).toBe(false);
      expect(await statusText()).toBe(other);
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

const STATUS_ROW_MEASURE = `(() => {
  const statusbar = document.querySelector('.statusbar');
  const items = Array.from(statusbar.children)
    .filter((child) => !child.hidden && !child.classList.contains('sr-only'))
    .map((child) => child.getBoundingClientRect())
    .filter((rect) => rect.width > 0 && rect.height > 0);
  const wrapped = items.some((a) => items.some((b) => a.top >= b.bottom - 0.5));
  const toggle = document.querySelector('#statusDetailsToggle');
  const details = document.querySelector('#statusDetails');
  return {
    width: innerWidth,
    wrapped,
    rows: wrapped ? 2 : 1,
    toggleHidden: toggle.hidden,
    toggleDisplay: getComputedStyle(toggle).display,
    detailsHidden: details.hidden,
    detailsDisplay: getComputedStyle(details).display,
    spacerDisplay: getComputedStyle(statusbar.querySelector('.spacer')).display,
    stacked: getComputedStyle(document.querySelector('#content')).flexDirection === 'column',
    documentOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  };
})()`;

browserTest(
  'the status bar compacts to one row between 801 and 900px while the workbench stacks only at 800',
  async () => {
    // Live rows through a DevTools shim: the sample capture's own buttons
    // would fill the bar on their own, which is not the audit's complaint.
    const page = await launchPanelPage({
      executable: browserExecutable,
      width: 850,
      height: 800,
      initScript: `(() => {
        const chromeApi = globalThis.chrome || {};
        chromeApi.storage = { local: { get(_keys, callback) { callback({}); }, set(_value, callback) { if (callback) callback(); } } };
        chromeApi.runtime = { lastError: null, getManifest() { return { version: '1.6.0' }; } };
        chromeApi.devtools = {
          network: { onRequestFinished: { addListener(listener) { globalThis.__networkPlusLiveListener = listener; } } },
          panels: { openResource() {} },
        };
        globalThis.chrome = chromeApi;
      })();`,
    });
    const { cdp } = page;
    try {
      await waitForLiveNetworkListener(cdp);
      await evaluate(
        cdp,
        `(() => {
          for (let index = 0; index < 3; index += 1) {
            globalThis.__networkPlusLiveListener({
              startedDateTime: new Date(1704067200000 + index * 1000).toISOString(),
              time: 12,
              request: { method: 'GET', url: 'https://api.example.test/v1/items/' + index, headers: [] },
              response: {
                status: 200,
                statusText: 'OK',
                httpVersion: 'HTTP/2',
                headers: [{ name: 'content-type', value: 'application/json' }],
                content: { size: 1200, mimeType: 'application/json' },
              },
              getContent(callback) { callback('{"ok":true}', ''); },
            });
          }
        })()`,
      );
      await settleLayout(cdp);
      await evaluate(cdp, "document.querySelectorAll('#tbody tr[data-row-id]')[0].click()");
      await settleLayout(cdp);
      const setWidth = async (width) => {
        await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false });
        await settleLayout(cdp);
        return evaluate(cdp, STATUS_ROW_MEASURE);
      };
      expect(await evaluate(cdp, STATUS_ROW_MEASURE)).toEqual({
        width: 850,
        wrapped: false,
        rows: 1,
        toggleHidden: false,
        toggleDisplay: 'flex',
        detailsHidden: true,
        detailsDisplay: 'none',
        spacerDisplay: 'none',
        stacked: false,
        documentOverflow: 0,
      });
      expect(await setWidth(801)).toMatchObject({ rows: 1, toggleHidden: false, detailsHidden: true, stacked: false });
      expect(await setWidth(900)).toMatchObject({ rows: 1, toggleHidden: false, detailsHidden: true, stacked: false });
      // Wide: the details are inline again and the spacer separates message
      // and counter — and the bar is still one row. Measured at 901px with
      // the row selected: message 182px + spacer 120px + counter 56px = 358px
      // of 901px, so the inline details buy back the width, not a second row.
      expect(await setWidth(901)).toMatchObject({
        rows: 1,
        wrapped: false,
        toggleHidden: true,
        toggleDisplay: 'none',
        detailsHidden: false,
        detailsDisplay: 'contents',
        spacerDisplay: 'block',
        stacked: false,
        documentOverflow: 0,
      });
      // The layout breakpoint has not moved.
      expect(await setWidth(800)).toMatchObject({ rows: 1, toggleHidden: false, detailsHidden: true, stacked: true });
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

const COLUMNS_MENU_MEASURE = `(() => {
  const menu = document.querySelector('#columnsMenu');
  const rect = menu.getBoundingClientRect();
  const button = document.querySelector('#columnsBtn').getBoundingClientRect();
  const checkboxes = Array.from(menu.querySelectorAll('[role="menuitemcheckbox"]'));
  const stored = JSON.parse(localStorage.getItem('networkPlus.cols') || '[]');
  return {
    shown: menu.classList.contains('show'),
    inlineTop: menu.style.top,
    inlineMaxHeight: menu.style.maxHeight,
    top: Math.round(rect.top),
    bottom: Math.round(rect.bottom),
    buttonBottom: Math.round(button.bottom),
    viewportHeight: innerHeight,
    scrolls: menu.scrollHeight > menu.clientHeight + 1,
    headerActions: Array.from(menu.querySelectorAll('.columns-header-action')).map((item) => item.textContent),
    hints: Array.from(menu.querySelectorAll('.columns-preset-hint')).map((item) => item.textContent),
    firstOfEachGroup: Array.from(menu.querySelectorAll('.columns-group-hint')).map(
      (hint) => hint.nextElementSibling.textContent,
    ),
    checkboxCount: checkboxes.length,
    // The header-name field and the Apply button share one row: the menu-item
    // width:100% resolved Apply's flex basis to the whole row and left the
    // input 14px wide, too narrow to read its own placeholder.
    headerInputWidth: Math.round(menu.querySelector('#customHeaderNameInput').getBoundingClientRect().width),
    headerApplyWidth: Math.round(menu.querySelector('#customHeaderApplyBtn').getBoundingClientRect().width),
    headerRowWidth: Math.round(menu.querySelector('.columns-header-row').getBoundingClientRect().width),
    headerInputSameRow:
      Math.round(menu.querySelector('#customHeaderNameInput').getBoundingClientRect().top) ===
      Math.round(menu.querySelector('#customHeaderApplyBtn').getBoundingClientRect().top),
    pathChecked: checkboxes.find((item) => item.textContent.endsWith(' Path'))?.getAttribute('aria-checked'),
    storedPath: stored.find((column) => column.id === 'path') || null,
    pathHeader: !!document.querySelector('thead th[data-col-id="path"]'),
  };
})()`;

browserTest(
  'the Columns menu groups its checkboxes under the button and Reset restores the defaults',
  async () => {
    const page = await launchPanelPage({ executable: browserExecutable, width: 1280, height: 800 });
    const { cdp } = page;
    try {
      await waitForSampleCaptureAction(cdp);
      expect(await activateSampleCapture(cdp)).toBeGreaterThan(1);
      await settleLayout(cdp);
      const openMenu = async () => {
        await evaluate(cdp, "document.querySelector('#columnsBtn').click()");
        await settleLayout(cdp);
        return evaluate(cdp, COLUMNS_MENU_MEASURE);
      };
      const opened = await openMenu();
      expect(opened).toMatchObject({
        shown: true,
        headerActions: ['Select all', 'Deselect all', 'Reset'],
        hints: ['Identity', 'Timing', 'Payload', 'Header column', 'Domain summary', 'Saved view'],
        firstOfEachGroup: ['☑ Match', '☑ Client start', '☑ Type'],
        checkboxCount: 17,
        pathChecked: 'true',
      });
      // Anchored under the button and never past the bottom of the viewport.
      expect(opened.top).toBeGreaterThanOrEqual(opened.buttonBottom);
      expect(opened.bottom).toBeLessThanOrEqual(opened.viewportHeight);
      // The name field keeps a readable minimum and the Apply button takes
      // only its own text: they share the row instead of one swallowing it.
      expect(opened.headerInputSameRow).toBe(true);
      expect(opened.headerInputWidth).toBeGreaterThanOrEqual(110);
      expect(opened.headerApplyWidth).toBeLessThan(opened.headerRowWidth / 2);
      expect(opened.headerInputWidth + opened.headerApplyWidth).toBeLessThanOrEqual(opened.headerRowWidth);

      // Hide Path and widen it, then Reset: default visibility and width come back.
      await evaluate(
        cdp,
        `(() => {
          const item = Array.from(document.querySelectorAll('#columnsMenu [role="menuitemcheckbox"]')).find(
            (button) => button.textContent.trim() === '☑ Path',
          );
          item.click();
        })()`,
      );
      await settleLayout(cdp);
      const hidden = await evaluate(cdp, COLUMNS_MENU_MEASURE);
      expect(hidden).toMatchObject({ shown: true, pathChecked: 'false', pathHeader: false });
      expect(hidden.storedPath).toMatchObject({ visible: false });
      await evaluate(
        cdp,
        `(() => {
          Array.from(document.querySelectorAll('#columnsMenu .columns-header-action'))
            .find((button) => button.textContent === 'Reset')
            .click();
        })()`,
      );
      await settleLayout(cdp);
      const reset = await evaluate(cdp, COLUMNS_MENU_MEASURE);
      expect(reset).toMatchObject({ shown: true, pathChecked: 'true', pathHeader: true, checkboxCount: 17 });
      expect(reset.storedPath).toEqual({ id: 'path', visible: true, width: 260 });
      expect(await evaluate(cdp, "document.querySelector('#statusText').textContent")).toBe(
        'Columns reset to the default visibility and widths.',
      );
      expect(await evaluate(cdp, "document.activeElement.closest('#columnsMenu') !== null")).toBe(true);

      // Open, resize, reopen. The handler caps the menu only when there is
      // space below the button, so it clears top and maxHeight first: a cap
      // measured against a different viewport must never survive into the
      // next open and clip a menu that now fits.
      const closeMenu = async () => {
        await evaluate(cdp, "document.querySelector('#columnsBtn').click()");
        await settleLayout(cdp);
      };
      await closeMenu();
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1280,
        height: 220,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await settleLayout(cdp);
      const shortViewport = await openMenu();
      expect(shortViewport.shown).toBe(true);
      expect(shortViewport.bottom).toBeLessThanOrEqual(shortViewport.viewportHeight);
      expect(parseFloat(shortViewport.inlineMaxHeight)).toBeLessThan(220);
      await closeMenu();
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1280,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await settleLayout(cdp);
      const reopened = await openMenu();
      expect(reopened.shown).toBe(true);
      expect(reopened.inlineTop).toBe(opened.inlineTop);
      expect(reopened.inlineMaxHeight).toBe(opened.inlineMaxHeight);
      expect(parseFloat(reopened.inlineMaxHeight)).toBeGreaterThan(
        parseFloat(shortViewport.inlineMaxHeight),
      );
      expect(reopened.top).toBeGreaterThanOrEqual(reopened.buttonBottom);
      expect(reopened.bottom).toBeLessThanOrEqual(reopened.viewportHeight);
      await cdp.send('Emulation.clearDeviceMetricsOverride');
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'Server done defaults on, migrates v4 layouts, and remains hideable and responsive',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      width: 1920,
      initScript: "localStorage.setItem('networkPlus.lang', 'en');",
    });
    const { cdp } = page;
    const readColumns = async () => {
      await settleLayout(cdp);
      return evaluate(
        cdp,
        `(() => {
          const menu = document.querySelector('#columnsMenu');
          if (menu.classList.contains('show')) document.querySelector('#columnsBtn').click();
          document.querySelector('#columnsBtn').click();
          const timing = Object.fromEntries(['clientStart', 'serverDone'].map((id) => {
            const item = menu.querySelector('[data-column-id="' + id + '"]');
            if (!item) throw new Error('Missing timing column: ' + id);
            return [id, {
              checked: item.getAttribute('aria-checked') === 'true',
              dimmed: item.classList.contains('column-auto-hidden'),
            }];
          }));
          const pin = menu.querySelector('[data-pin-column-id="serverDone"]');
          const stored = localStorage.getItem('networkPlus.cols');
          return {
            timing,
            headers: Array.from(document.querySelectorAll('thead th[data-col-id]')).map((th) => th.dataset.colId),
            urlChecked: menu.querySelector('[data-column-id="url"]').getAttribute('aria-checked') === 'true',
            pinLabel: pin ? pin.textContent : null,
            stored: stored ? JSON.parse(stored) : null,
            version: localStorage.getItem('networkPlus.cols.v'),
          };
        })()`,
      );
    };
    const clickColumn = async (id) => {
      await evaluate(
        cdp,
        `(() => {
          const menu = document.querySelector('#columnsMenu');
          if (!menu.classList.contains('show')) document.querySelector('#columnsBtn').click();
          const item = menu.querySelector('[data-column-id="' + ${JSON.stringify(id)} + '"]');
          if (!item) throw new Error('Missing column: ' + ${JSON.stringify(id)});
          item.click();
        })()`,
      );
    };
    const clickServerPin = async () => {
      await evaluate(
        cdp,
        `(() => {
          const menu = document.querySelector('#columnsMenu');
          if (!menu.classList.contains('show')) document.querySelector('#columnsBtn').click();
          const pin = menu.querySelector('[data-pin-column-id="serverDone"]');
          if (!pin) throw new Error('Server done has no Show anyway control.');
          pin.click();
        })()`,
      );
    };
    try {
      await waitForSampleCaptureAction(cdp);
      const fresh = await readColumns();
      expect(fresh).toMatchObject({
        timing: {
          clientStart: { checked: true, dimmed: false },
          serverDone: { checked: true, dimmed: false },
        },
        stored: null,
        version: null,
      });
      expect(fresh.headers).toEqual(expect.arrayContaining(['clientStart', 'serverDone']));

      await evaluate(
        cdp,
        `(() => {
          localStorage.setItem('networkPlus.cols', JSON.stringify([
            { id: 'serverDone', visible: false, width: 137 },
            { id: 'clientStart', visible: false, width: 119 },
            { id: 'id', visible: true, width: 63 },
            { id: 'url', visible: true, width: 433 },
          ]));
          localStorage.setItem('networkPlus.cols.v', '4');
        })()`,
      );
      await page.navigate();
      const migrated = await readColumns();
      expect(migrated.version).toBe('5');
      expect(migrated.timing).toEqual({
        clientStart: { checked: true, dimmed: false },
        serverDone: { checked: true, dimmed: false },
      });
      expect(migrated.urlChecked).toBe(false);
      expect(migrated.stored.filter((column) => ['serverDone', 'clientStart', 'id', 'url'].includes(column.id)))
        .toEqual([
          { id: 'serverDone', visible: true, width: 137 },
          { id: 'clientStart', visible: true, width: 119 },
          { id: 'id', visible: true, width: 63 },
          { id: 'url', visible: false, width: 433 },
        ]);
      expect(migrated.headers).toEqual(expect.arrayContaining(['clientStart', 'serverDone']));

      await clickColumn('serverDone');
      await clickColumn('clientStart');
      const hidden = await readColumns();
      expect(hidden.timing).toMatchObject({
        clientStart: { checked: false },
        serverDone: { checked: false },
      });
      expect(hidden.headers).not.toContain('serverDone');
      expect(hidden.headers).not.toContain('clientStart');
      await page.navigate();
      const hiddenAfterReload = await readColumns();
      expect(hiddenAfterReload.stored).toEqual(hidden.stored);
      expect(hiddenAfterReload.timing).toMatchObject({
        clientStart: { checked: false },
        serverDone: { checked: false },
      });

      await clickColumn('serverDone');
      await clickColumn('clientStart');
      await page.navigate();
      const shownAfterReload = await readColumns();
      expect(shownAfterReload.timing).toMatchObject({
        clientStart: { checked: true },
        serverDone: { checked: true },
      });
      expect(shownAfterReload.headers).toEqual(expect.arrayContaining(['clientStart', 'serverDone']));
      expect(shownAfterReload.stored.find((column) => column.id === 'serverDone').width).toBe(137);

      await clickColumn('serverDone');
      await clickColumn('clientStart');
      await evaluate(
        cdp,
        `(() => {
          const menu = document.querySelector('#columnsMenu');
          const reset = Array.from(menu.querySelectorAll('.columns-header-action'))
            .find((button) => button.textContent === 'Reset');
          if (!reset) throw new Error('Columns Reset action is missing.');
          reset.click();
        })()`,
      );
      const reset = await readColumns();
      expect(reset.timing).toMatchObject({
        clientStart: { checked: true },
        serverDone: { checked: true },
      });
      expect(reset.stored.filter((column) => ['serverDone', 'clientStart'].includes(column.id))).toEqual([
        { id: 'serverDone', visible: true, width: 104 },
        { id: 'clientStart', visible: true, width: 104 },
      ]);
      expect(reset.stored.map((column) => column.id)).toEqual(migrated.stored.map((column) => column.id));

      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 800,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
      });
      const narrow = await readColumns();
      expect(narrow.timing).toEqual({
        clientStart: { checked: true, dimmed: true },
        serverDone: { checked: true, dimmed: true },
      });
      expect(narrow.headers).not.toContain('serverDone');
      expect(narrow.pinLabel).toBe('Show anyway');
      await clickServerPin();
      const pinned = await readColumns();
      expect(pinned.headers).toContain('serverDone');
      expect(pinned.timing.serverDone).toEqual({ checked: true, dimmed: false });
      expect(pinned.pinLabel).toBe('Always shown — undo');
      await page.navigate();
      expect((await readColumns()).pinLabel).toBe('Always shown — undo');
      await clickServerPin();
      const unpinned = await readColumns();
      expect(unpinned.headers).not.toContain('serverDone');
      expect(unpinned.pinLabel).toBe('Show anyway');
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1920,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
      });
      const wide = await readColumns();
      expect(wide.headers).toEqual(expect.arrayContaining(['clientStart', 'serverDone']));
      expect(wide.timing).toMatchObject({
        clientStart: { checked: true, dimmed: false },
        serverDone: { checked: true, dimmed: false },
      });
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

const ROW_STATES_MEASURE = `(() => {
  const describe = (tr) => {
    const style = getComputedStyle(tr);
    return {
      classes: Array.from(tr.classList).filter((name) => /^(selected|multi-selected|highlighted-row|hl-|search-)/.test(name)).sort(),
      boxShadow: style.boxShadow,
      background: style.backgroundColor,
      badges: Array.from(tr.querySelectorAll('.row-state-badge')).map((badge) => badge.textContent.trim()),
    };
  };
  const rows = Array.from(document.querySelectorAll('#tbody tr[data-row-id]'));
  return {
    accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
    yellow: getComputedStyle(document.documentElement).getPropertyValue('--search-yellow').trim(),
    rows: rows.map(describe),
  };
})()`;

browserTest(
  'primary, multi, highlighted, hit, and current-hit rows each carry their own look',
  async () => {
    const page = await launchPanelPage({ executable: browserExecutable, width: 1280, height: 800 });
    const { cdp } = page;
    try {
      await waitForSampleCaptureAction(cdp);
      expect(await activateSampleCapture(cdp)).toBeGreaterThan(1);
      await settleLayout(cdp);
      const toRgb = (hex) => {
        const value = parseInt(hex.slice(1), 16);
        return 'rgb(' + [value >> 16, (value >> 8) & 255, value & 255].join(', ') + ')';
      };
      // Search "503" (one hit among the three sample rows): make that row the
      // current hit, multi-select another row, highlight a third.
      await evaluate(
        cdp,
        `(() => {
          document.querySelector('#searchToggleBtn').click();
          const input = document.querySelector('.search-keyword-input');
          input.value = '503';
          input.dispatchEvent(new Event('input', { bubbles: true }));
        })()`,
      );
      await delay(600);
      await settleLayout(cdp);
      const navDeadline = Date.now() + 3000;
      while (Date.now() < navDeadline) {
        if (await evaluate(cdp, "!!document.querySelector('.search-kw-nav[data-search-direction=\"1\"]:not([disabled])')")) break;
        await delay(50);
      }
      await evaluate(
        cdp,
        `(() => {
          const rows = Array.from(document.querySelectorAll('#tbody tr[data-row-id]'));
          const next = document.querySelector('.search-kw-nav[data-search-direction="1"]');
          if (!next) {
            throw new Error(
              'The keyword navigation button was not rendered; search rows: ' +
                document.querySelectorAll('#searchRows > *').length +
                ', panel display: ' + getComputedStyle(document.querySelector('#searchPanel')).display,
            );
          }
          next.click();
          const others = rows.filter((tr) => !tr.classList.contains('search-match-row'));
          if (others.length < 2) throw new Error('Expected at least two rows outside the search hit.');
          others[0].dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true, metaKey: true }));
          const rect = others[1].getBoundingClientRect();
          others[1].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: rect.left + 5, clientY: rect.top + 5 }));
        })()`,
      );
      await settleLayout(cdp);
      await evaluate(
        cdp,
        `(() => {
          const swatch = document.querySelector('.context-menu .hl-swatch.hl-green');
          if (!swatch) throw new Error('The highlight swatch was not rendered in the row menu.');
          swatch.click();
        })()`,
      );
      await settleLayout(cdp);
      const observed = await evaluate(cdp, ROW_STATES_MEASURE);
      const accent = toRgb(observed.accent);
      const yellow = toRgb(observed.yellow);
      const byClasses = (needle) => observed.rows.find((row) => row.classes.includes(needle));
      const current = byClasses('search-match-current');
      const multi = byClasses('multi-selected');
      const highlighted = byClasses('highlighted-row');
      // Current hit (also the primary selection): accent bar + keyword ring, ✓ and keyword chips.
      expect(current.classes).toEqual(['search-match-current', 'search-match-row', 'search-row-0', 'selected']);
      expect(current.boxShadow).toBe(accent + ' 3px 0px 0px 0px inset, ' + yellow + ' 0px 0px 0px 2px inset');
      expect(current.badges).toEqual(['✓', '1']);
      // Multi-selection: tint and ✓, no ring. Highlight: tint and ★, no ring.
      expect(multi.classes).toEqual(['multi-selected']);
      expect(multi.boxShadow).toBe('none');
      expect(multi.background).not.toBe('rgba(0, 0, 0, 0)');
      expect(multi.badges).toEqual(['✓']);
      expect(highlighted.classes).toEqual(['highlighted-row', 'hl-green']);
      expect(highlighted.boxShadow).toBe('none');
      expect(highlighted.background).not.toBe('rgba(0, 0, 0, 0)');
      expect(highlighted.badges).toEqual(['★']);
      // Selecting another row leaves the current hit with only the keyword ring.
      await evaluate(cdp, "document.querySelector('#tbody tr.multi-selected').click()");
      await settleLayout(cdp);
      const after = await evaluate(cdp, ROW_STATES_MEASURE);
      const hit = after.rows.find((row) => row.classes.includes('search-match-current'));
      expect(hit.classes).toEqual(['search-match-current', 'search-match-row', 'search-row-0']);
      expect(hit.boxShadow).toBe(yellow + ' 0px 0px 0px 2px inset');
      const primary = after.rows.find((row) => row.classes.includes('selected'));
      expect(primary.boxShadow).toBe(accent + ' 3px 0px 0px 0px inset, ' + accent + ' 0px 0px 0px 2px inset');
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);


// Opens the row menu at its fullest — filters, select, highlight, unhighlight,
// clear, compare, keep/delete and both copy groups expanded — and reports every
// string it paints. Resend is absent by design: it needs a DevTools session,
// and its dictionary entries are pinned in tests/panel.test.js instead.
const ROW_MENU_STRINGS_BUILD = `(async () => {
  ${SETTLE_LAYOUT_IN_PAGE}
  const settle = () => settleLayout(120);
  const rows = () => Array.from(document.querySelectorAll('#tbody tr[data-row-id]'));
  const rightClickPath = (tr) => {
    const cell = tr.querySelector('td[data-col-id="path"]');
    const rect = tr.getBoundingClientRect();
    cell.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 60, clientY: Math.round(rect.top) }));
  };
  for (let index = 0; index < 2; index += 1) {
    // renderBody() replaces the <tr> after each highlight, so re-query it.
    rightClickPath(rows()[index]);
    await settle();
    document.querySelector('.context-menu .hl-swatch.hl-green').click();
    await settle();
  }
  for (const tr of rows().slice(0, 2)) {
    tr.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true, metaKey: true }));
  }
  await settle();
  rightClickPath(rows()[0]);
  await settle();
  for (const toggle of Array.from(document.querySelectorAll('.context-menu .context-menu-disclosure'))) {
    toggle.click();
    await settle();
  }
  const menu = document.querySelector('.context-menu');
  const rect = menu.getBoundingClientRect();
  return {
    ariaLabel: menu.getAttribute('aria-label'),
    labels: Array.from(menu.querySelectorAll('.context-menu-label')).map((el) => el.textContent),
    items: Array.from(menu.querySelectorAll('.context-menu-item'))
      .filter((el) => !el.closest('[hidden]'))
      .map((el) => el.textContent),
    swatchTitles: Array.from(menu.querySelectorAll('.hl-swatch')).map((el) => el.title),
    swatchLabels: Array.from(menu.querySelectorAll('.hl-swatch')).map((el) => el.getAttribute('aria-label')),
    groupLabels: Array.from(menu.querySelectorAll('.context-menu-submenu')).map((el) => el.getAttribute('aria-label')),
    colorGroupLabel: menu.querySelector('.context-menu-colors').getAttribute('aria-label'),
    width: Math.round(rect.width),
    tallestItem: Math.max(
      ...Array.from(menu.querySelectorAll('.context-menu-item'))
        .filter((el) => !el.closest('[hidden]'))
        .map((el) => Math.round(el.getBoundingClientRect().height)),
    ),
  };
})()`;

// Everything in the Japanese menu that may legitimately stay in Latin script:
// format and protocol proper nouns, plus the captured values the filter
// entries interpolate verbatim (they are request data, not UI copy).
const ROW_MENU_JA_ALLOWED_LATIN = [
  'PowerShell',
  'Markdown',
  'cURL',
  'fetch',
  'URL',
  'ID',
  'HTTP',
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
  'WS',
  'Authorization',
  'Content-Type',
];
const ROW_MENU_JA_CAPTURE_VALUES = ['/v1/projects/demo', 'api.network-plus.test'];

const openSampleCaptureInAnyLanguage = async (cdp, language) => {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const ready = await evaluate(
      cdp,
      "document.documentElement.lang === '" + language + "' && !!document.querySelector('.empty-state-action')",
    );
    if (ready) break;
    await delay(50);
  }
  await activateSampleCapture(cdp);
};

browserTest(
  'the row context menu speaks one language end to end',
  async () => {
    // The bug: one translated disclosure among a dozen pinned-English
    // siblings. English must be byte-identical to what it always was, and
    // Japanese must not leak a single English menu word.
    const page = await launchPanelPage({ executable: browserExecutable, width: 1280, height: 1000 });
    try {
      await openSampleCaptureInAnyLanguage(page.cdp, 'en');
      const englishObserved = await evaluate(page.cdp, ROW_MENU_STRINGS_BUILD, true);
      // The two measurements are checked by the bounds below, not folded into
      // the string comparison where they would assert against themselves.
      const { width: englishWidth, tallestItem: englishTallestItem, ...englishStrings } = englishObserved;
      expect(englishStrings).toEqual({
        ariaLabel: 'Request actions',
        labels: ['Filter', 'Highlight (2 rows)', 'Compare'],
        items: [
          'Only Path /v1/projects/demo',
          'Exclude Path /v1/projects/demo',
          'Only Domain api.network-plus.test',
          'Exclude Domain api.network-plus.test',
          'Deselect',
          'Unhighlight (2)',
          'Clear All Highlights',
          'Compare 2 selected requests',
          'Keep Selected (2)',
          'Delete Selected (2)',
          '▾ Copy sanitized',
          'Copy sanitized summary',
          'Copy sanitized URL',
          'Copy sanitized cURL',
          'Copy sanitized fetch',
          'Copy sanitized PowerShell',
          'Copy sanitized Markdown',
          'Copy sanitized Markdown table (2 rows)',
          '▾ Copy full (unsanitized)',
          'Copy full request summary',
          'Copy full URL',
          'Copy full cURL',
          'Copy full fetch',
          'Copy full PowerShell',
          'Copy full Markdown',
          'Copy full raw request',
          'Copy full request body',
        ],
        swatchTitles: ['Yellow', 'Red', 'Green', 'Blue', 'Purple', 'Orange'],
        swatchLabels: [
          'Highlight Yellow',
          'Highlight Red',
          'Highlight Green',
          'Highlight Blue',
          'Highlight Purple',
          'Highlight Orange',
        ],
        groupLabels: ['Copy sanitized', 'Copy full (unsanitized)'],
        colorGroupLabel: 'Highlight color',
      });
      // Localizing must not have widened or wrapped the menu.
      expect(englishWidth).toBeLessThanOrEqual(420);
      expect(englishTallestItem).toBeLessThanOrEqual(34);

      // The same journey again, in Japanese, on a document reloaded in place.
      await reloadInLanguage(page, 'ja');
      await openSampleCaptureInAnyLanguage(page.cdp, 'ja');
      const observed = await evaluate(page.cdp, ROW_MENU_STRINGS_BUILD, true);
      const { width, tallestItem, ...strings } = observed;
      expect(strings).toEqual({
        ariaLabel: 'リクエストの操作',
        labels: ['フィルター', 'ハイライト (2 行)', '比較'],
        items: [
          'パス: /v1/projects/demo のみ',
          'パス: /v1/projects/demo を除外',
          'ドメイン: api.network-plus.test のみ',
          'ドメイン: api.network-plus.test を除外',
          '選択解除',
          'ハイライト解除 (2)',
          'すべてのハイライトを解除',
          '選択した 2 件のリクエストを比較',
          '選択した行を残す (2)',
          '選択した行を削除 (2)',
          '▾ サニタイズ済みをコピー',
          'サニタイズ済みの概要をコピー',
          'サニタイズ済み URL をコピー',
          'サニタイズ済み cURL をコピー',
          'サニタイズ済み fetch をコピー',
          'サニタイズ済み PowerShell をコピー',
          'サニタイズ済み Markdown をコピー',
          'サニタイズ済み Markdown テーブルをコピー (2 行)',
          '▾ フル (未サニタイズ) でコピー',
          'リクエスト概要をフルコピー',
          'URL をフルコピー',
          'cURL をフルコピー',
          'fetch をフルコピー',
          'PowerShell をフルコピー',
          'Markdown をフルコピー',
          '生リクエストをフルコピー',
          'リクエストボディをフルコピー',
        ],
        swatchTitles: ['黄', '赤', '緑', '青', '紫', 'オレンジ'],
        // No ASCII space before the colour name: it is a Japanese noun the
        // frame slots in, and the English frame's space must not follow it.
        swatchLabels: [
          '黄でハイライト',
          '赤でハイライト',
          '緑でハイライト',
          '青でハイライト',
          '紫でハイライト',
          'オレンジでハイライト',
        ],
        groupLabels: ['サニタイズ済みをコピー', 'フル (未サニタイズ) でコピー'],
        colorGroupLabel: 'ハイライトの色',
      });
      expect(width).toBeLessThanOrEqual(420);
      expect(tallestItem).toBeLessThanOrEqual(34);

      // The standing guard: nothing the Japanese menu paints may be English
      // text. Longest allowed token first, so cURL is not shortened to "c".
      const allowed = [...ROW_MENU_JA_ALLOWED_LATIN, ...ROW_MENU_JA_CAPTURE_VALUES].sort(
        (a, b) => b.length - a.length,
      );
      const stripAllowed = (text) => allowed.reduce((rest, token) => rest.split(token).join(''), text);
      const painted = [
        observed.ariaLabel,
        observed.colorGroupLabel,
        ...observed.labels,
        ...observed.items,
        ...observed.swatchTitles,
        ...observed.swatchLabels,
        ...observed.groupLabels,
      ];
      expect(painted.length).toBe(46);
      for (const text of painted) {
        expect([text, /[\u3040-\u30ff\u3400-\u9fff]/.test(text)]).toEqual([text, true]);
        expect([text, /[A-Za-z]/.test(stripAllowed(text))]).toEqual([text, false]);
      }
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

// The same journey as the row menu, for the surfaces the Tier 2 pass created
// or restructured: the merged pane toolbar, the regrouped Columns menu, the
// inspector divider's value text and the tab bars' accessible names. It reads
// only what those surfaces paint, through the same clicks a person makes.
const LOCALIZED_SURFACES_BUILD = `(async () => {${WAIT_FOR_IN_PAGE}
  ${SETTLE_LAYOUT_IN_PAGE}
  const settle = () => settleLayout(120);
  const text = (el) => (el ? el.textContent : null);
  const statusText = () => document.querySelector('#statusText').textContent;

  // --- The detail-pane toolbar, reached the way a reader reaches it.
  document.querySelectorAll('#tbody tr[data-row-id]')[0].click();
  // What the three response panes say until the cached body lands. The click
  // writes it synchronously, so reading it in the same turn is not a race.
  const bodyLoading = text(document.querySelector('#res-body'));
  await settle();
  document.querySelector('#res-tab-raw').click();
  await settle();
  const bar = document.querySelector('#res-raw .pane-search-bar');
  const input = bar.querySelector('.pane-search-input');
  const rawTab = document.querySelector('#res-tab-raw');
  rawTab.focus();
  rawTab.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'f', ctrlKey: true, bubbles: true, cancelable: true,
  }));
  // A query with no hits is what makes the count line write its own words.
  const countText = () => text(bar.querySelector('.pane-search-count'));
  const countBefore = countText();
  input.value = 'zzqqxx-no-such-token';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
  await waitFor(() => countText() !== countBefore, 250);
  const expand = bar.querySelector('.pane-search-expand');
  const navButtons = Array.from(bar.querySelectorAll('.pane-search-nav')).filter((el) => el !== expand);
  const pane = {
    placeholder: input.placeholder,
    inputLabel: input.getAttribute('aria-label'),
    count: text(bar.querySelector('.pane-search-count')),
    expandText: text(expand),
    expandTitle: expand.title,
    expandLabel: expand.getAttribute('aria-label'),
    navTitles: navButtons.map((el) => el.title),
    navLabels: navButtons.map((el) => el.getAttribute('aria-label')),
    copyLabels: Array.from(bar.querySelectorAll('.copy-btn')).map(text),
  };
  // The sanitized copy button writes its own toast.
  const copiedBefore = globalThis.__networkPlusCopied.length;
  bar.querySelector('.copy-btn').click();
  await waitFor(() => globalThis.__networkPlusCopied.length > copiedBefore, 150);
  pane.copyToast = text(document.querySelector('#copyToast'));

  // --- The Headers panes either side of that toolbar. The leading grid names
  // request facts and the group heading sits above the captured header names:
  // both are panel nouns, so both have to follow the language the toolbar is
  // already speaking.
  // The Timing pane's own heading is a panel noun too; the phase names under
  // it are the untranslated proper nouns the guide uses and are not measured
  // here. The LAST row of the table is the exception: 'Total' is written by
  // the panel, not read from the HAR, so it belongs to the heading's language
  // and is measured with it.
  document.querySelector('#res-tab-timing').click();
  await settle();
  const timingHeading = text(document.querySelector('#res-timing .kv-group-heading'));
  const timingKeys = Array.from(document.querySelectorAll('#res-timing .timing-table > .timing-name')).map(text);
  const timingTotalKey = timingKeys[timingKeys.length - 1];
  document.querySelector('#res-tab-raw').click();
  await settle();
  const details = {
    bodyLoading,
    requestInfoKeys: Array.from(document.querySelector('#req-headers .kv').querySelectorAll(':scope > .key')).map(text),
    requestHeadersHeading: text(document.querySelector('#req-headers .kv-group-heading')),
    responseHeadersHeading: text(document.querySelector('#res-headers .kv-group-heading')),
    timingHeading,
    timingTotalKey,
  };

  // --- The inspector chrome the toolbar sits inside.
  const divider = document.querySelector('#inspector-divider');
  const inspector = {
    dividerValue: divider.getAttribute('aria-valuetext'),
    dividerLabel: divider.getAttribute('aria-label'),
    requestTabs: document.querySelector('#req-tab-bar').getAttribute('aria-label'),
    responseTabs: document.querySelector('#res-tab-bar').getAttribute('aria-label'),
    requestToggle: document.querySelector('#inspector-request-toggle').getAttribute('aria-label'),
    responseToggle: document.querySelector('#inspector-response-toggle').getAttribute('aria-label'),
    // The visible caption beside the localized name: WCAG 2.5.3 wants the
    // name to contain it, so both are read here rather than only the name.
    requestToggleText: text(document.querySelector('#inspector-request-toggle')),
    responseToggleText: text(document.querySelector('#inspector-response-toggle')),
    requestToggleTitle: document.querySelector('#inspector-request-toggle').title,
    responseToggleTitle: document.querySelector('#inspector-response-toggle').title,
  };
  // Keyboard resize writes the same sentence to the status bar.
  divider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
  await settle();
  inspector.resizeStatus = statusText();
  inspector.resizedValue = divider.getAttribute('aria-valuetext');

  // --- The Columns menu, opened from its own button.
  document.querySelector('#columnsBtn').click();
  await settle();
  const menu = document.querySelector('#columnsMenu');
  const presetButtons = () =>
    Array.from(menu.querySelectorAll('.columns-preset-section .context-menu-item')).map((el) => ({
      label: text(el),
      title: el.title,
    }));
  const columns = {
    menuLabel: menu.getAttribute('aria-label'),
    hints: Array.from(menu.querySelectorAll('.columns-preset-hint')).map(text),
    headerActions: Array.from(menu.querySelectorAll('.columns-header-action')).map((el) => ({
      label: text(el),
      title: el.title,
    })),
    checkboxes: Array.from(menu.querySelectorAll('[role="menuitemcheckbox"]')).map(text),
    headerInputLabel: menu.querySelector('#customHeaderNameInput').getAttribute('aria-label'),
    headerApply: text(menu.querySelector('#customHeaderApplyBtn')),
    presetButtons: presetButtons(),
  };
  // Saving a preset is what makes the third preset button exist.
  menu.querySelector('.columns-preset-update').click();
  await settle();
  columns.presetUpdatedStatus = statusText();
  columns.presetButtonsAfterSave = presetButtons();
  // The domain-summary toggle writes its own status line.
  menu.querySelector('#domainSummaryToggle').click();
  await settle();
  columns.domainSummaryStatus = statusText();
  // Binding the configurable column: its menu entry must quote the header
  // the reader typed, in either language — that name is request data, not a
  // UI noun, so it is the one column name the dictionary must not replace.
  document.querySelector('#columnsMenu #customHeaderNameInput').value = 'x-request-id';
  document.querySelector('#columnsMenu #customHeaderApplyBtn').click();
  await settle();
  columns.boundHeaderCheckbox = text(
    Array.from(document.querySelectorAll('#columnsMenu [role="menuitemcheckbox"]')).find((el) =>
      el.textContent.includes('x-request-id'),
    ),
  );
  return { pane, inspector, columns, details };
})()`;

// Latin that may legitimately survive in the Japanese rendering of these
// surfaces: the product name, the shortcut key names the tooltips quote, the
// English chrome caption the collapse toggles keep visible, and the format
// and column proper nouns the row-menu journey already allows.
const LOCALIZED_SURFACES_JA_ALLOWED_LATIN = [
  ...ROW_MENU_JA_ALLOWED_LATIN,
  'Network+ for DevTools',
  'Shift+Enter',
  'Enter',
  'Esc',
  'Request',
  'Response',
  'HAR',
  'SAZ',
  // The header name the Columns menu binds is captured request data.
  'x-request-id',
];

browserTest(
  'the pane toolbar, Columns menu, inspector divider and tab bars speak one language',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      width: 1280,
      height: 1000,
      initScript: CLIPBOARD_CAPTURE_INIT_SCRIPT,
    });
    try {
      await openSampleCaptureInAnyLanguage(page.cdp, 'en');
      const english = await evaluate(page.cdp, LOCALIZED_SURFACES_BUILD, true);
      // English is the byte-for-byte text these surfaces have always shown.
      expect(english.pane).toEqual({
        placeholder: 'Search in raw response',
        inputLabel: 'Search within the raw response view',
        count: 'No matches',
        expandText: 'Expand all',
        expandTitle:
          'Some matches are inside collapsed or truncated content. Expand everything to include them.',
        expandLabel: 'Expand collapsed content in the raw response view to reveal all matches',
        navTitles: ['Close pane search (Esc)', 'Previous match (Shift+Enter)', 'Next match (Enter)'],
        navLabels: [
          'Close search in the raw response view',
          'Previous match in the raw response view',
          'Next match in the raw response view',
        ],
        copyLabels: ['Copy sanitized', 'Copy full...'],
        copyToast: 'Copied sanitized raw response',
      });
      expect(english.details).toEqual({
        bodyLoading: 'Response preview(loading...)',
        requestInfoKeys: ['Method', 'URL'],
        requestHeadersHeading: 'Request Headers',
        responseHeadersHeading: 'Response Headers',
        timingHeading: 'Timing Breakdown',
        timingTotalKey: 'Total',
      });
      expect(english.inspector).toEqual({
        dividerValue: 'Request inspector 50 percent',
        dividerLabel: 'Resize request and response inspectors',
        requestTabs: 'Request details',
        responseTabs: 'Response details',
        requestToggle: 'Request',
        responseToggle: 'Response',
        requestToggleText: 'Request',
        responseToggleText: 'Response',
        requestToggleTitle: 'Collapse the Request inspector to its tabs',
        responseToggleTitle: 'Collapse the Response inspector to its tabs',
        resizeStatus: 'Request inspector 49 percent',
        resizedValue: 'Request inspector 49 percent',
      });
      expect(english.columns).toEqual({
        menuLabel: 'Visible columns',
        hints: ['Identity', 'Timing', 'Payload', 'Header column', 'Domain summary', 'Saved view'],
        headerActions: [
          { label: 'Select all', title: '' },
          { label: 'Deselect all', title: '' },
          { label: 'Reset', title: 'Restore the default column visibility and widths' },
        ],
        checkboxes: [
          '☑ Match',
          '☑ ID',
          '☑ Method',
          '☑ Status',
          '☑ Domain',
          '☑ Path',
          '☐ URL',
          '☐ Operation',
          '☐ Header',
          '☑ Client start',
          '☑ Server done',
          '☑ Duration',
          '☐ Waterfall',
          '☑ Type',
          '☑ Size',
          '☐ Initiator',
          '☐ Show domain summary',
        ],
        headerInputLabel: 'Header name for the configurable column',
        headerApply: 'Apply',
        presetButtons: [
          { label: 'Apply', title: 'Restore the default columns and clear filters' },
          { label: 'Update', title: 'Save the current columns and filters as the preset' },
        ],
        presetUpdatedStatus: 'Preset updated with the current view.',
        presetButtonsAfterSave: [
          { label: 'Apply', title: 'Restore your saved columns and filters' },
          { label: 'Update', title: 'Save the current columns and filters as the preset' },
          {
            label: 'Forget saved preset',
            title: 'Delete the saved preset — Apply then restores the default view',
          },
        ],
        domainSummaryStatus: 'Domain summary shown.',
        boundHeaderCheckbox: '☑ x-request-id',
      });

      // The same surfaces again in Japanese, on a document reloaded in place:
      // everything the English pass persisted is cleared with it.
      await reloadInLanguage(page, 'ja');
      await openSampleCaptureInAnyLanguage(page.cdp, 'ja');
      const observed = await evaluate(page.cdp, LOCALIZED_SURFACES_BUILD, true);
      expect(observed.pane).toEqual({
        placeholder: '生レスポンス内を検索',
        inputLabel: '生レスポンスビュー内を検索',
        count: '一致なし',
        expandText: 'すべて展開',
        expandTitle:
          '一部の一致は折りたたまれた内容や省略された内容の中にあります。すべて展開すると含まれます。',
        expandLabel: '生レスポンスビューの折りたたまれた内容を展開してすべての一致を表示',
        navTitles: ['ペイン内検索を閉じる (Esc)', '前の一致 (Shift+Enter)', '次の一致 (Enter)'],
        navLabels: [
          '生レスポンスビュー内の検索を閉じる',
          '生レスポンスビュー内の前の一致',
          '生レスポンスビュー内の次の一致',
        ],
        copyLabels: ['サニタイズ済みをコピー', 'フルでコピー...'],
        copyToast: 'サニタイズ済み生レスポンスをコピーしました',
      });
      expect(observed.details).toEqual({
        bodyLoading: 'レスポンスプレビュー（読み込み中...）',
        requestInfoKeys: ['メソッド', 'URL'],
        requestHeadersHeading: 'リクエストヘッダー',
        responseHeadersHeading: 'レスポンスヘッダー',
        timingHeading: 'タイミング内訳',
        timingTotalKey: '合計',
      });
      expect(observed.inspector).toEqual({
        // No ASCII space either side of the half's name: the noun is
        // Japanese, so nothing separates it from the word it qualifies.
        dividerValue: 'リクエストインスペクター 50 パーセント',
        dividerLabel: 'リクエストとレスポンスのインスペクターのサイズを変更',
        requestTabs: 'リクエストの詳細',
        responseTabs: 'レスポンスの詳細',
        // The name says the half the way its own tooltip and status line say
        // it, and still ends on the English caption the button paints, so
        // WCAG 2.5.3 label-in-name — what voice control matches — holds.
        requestToggle: 'リクエストインスペクター (Request)',
        responseToggle: 'レスポンスインスペクター (Response)',
        requestToggleText: 'Request',
        responseToggleText: 'Response',
        requestToggleTitle: 'リクエストインスペクターをタブだけに折りたたむ',
        responseToggleTitle: 'レスポンスインスペクターをタブだけに折りたたむ',
        resizeStatus: 'リクエストインスペクター 49 パーセント',
        resizedValue: 'リクエストインスペクター 49 パーセント',
      });
      expect(observed.columns).toEqual({
        menuLabel: '表示する列',
        hints: ['識別', 'タイミング', 'ペイロード', 'ヘッダー列', 'ドメイン別サマリー', '保存したビュー'],
        headerActions: [
          { label: 'すべて選択', title: '' },
          { label: 'すべて解除', title: '' },
          { label: 'リセット', title: '列の表示と幅を既定に戻す' },
        ],
        checkboxes: [
          '☑ マッチ',
          '☑ ID',
          '☑ メソッド',
          '☑ ステータス',
          '☑ ドメイン',
          '☑ パス',
          '☐ URL',
          '☐ オペレーション',
          '☐ ヘッダー',
          '☑ クライアント開始',
          '☑ サーバー完了',
          '☑ 所要時間',
          '☐ ウォーターフォール',
          '☑ 種別',
          '☑ サイズ',
          '☐ 呼び出し元',
          '☐ ドメイン別サマリーを表示',
        ],
        headerInputLabel: '設定可能な列に表示するヘッダー名',
        headerApply: '適用',
        presetButtons: [
          { label: '適用', title: '既定の列に戻し、フィルターを消去する' },
          { label: '更新', title: '現在の列とフィルターをプリセットとして保存する' },
        ],
        presetUpdatedStatus: '現在のビューでプリセットを更新しました。',
        presetButtonsAfterSave: [
          { label: '適用', title: '保存した列とフィルターを復元する' },
          { label: '更新', title: '現在の列とフィルターをプリセットとして保存する' },
          {
            label: '保存したプリセットを破棄',
            title: '保存したプリセットを削除する — 以後 [適用] は既定のビューに戻します',
          },
        ],
        domainSummaryStatus: 'ドメイン別サマリーを表示しました。',
        boundHeaderCheckbox: '☑ x-request-id',
      });

      // Switching language with a request still selected repaints the open
      // pane in place. Before this, the pane chrome was painted once per
      // selection, so the toolbar the reader was looking at stayed in the
      // previous language until they clicked another row. The tab they picked
      // survives the repaint, and so does the selection itself.
      const switched = await evaluate(
        page.cdp,
        `(async () => {${WAIT_FOR_IN_PAGE}
          const placeholder = () => {
            const input = document.querySelector('#res-raw .pane-search-bar .pane-search-input');
            return input ? input.placeholder : null;
          };
          const before = placeholder();
          const select = document.querySelector('#langSelect');
          select.value = 'en';
          select.dispatchEvent(new Event('change', { bubbles: true }));
          await new Promise((resolve) => requestAnimationFrame(resolve));
          // The pane chrome is repainted in place, so the toolbar's own text
          // changing is what says the repaint has run.
          await waitFor(() => placeholder() !== before, 250);
          const bar = document.querySelector('#res-raw .pane-search-bar');
          return {
            lang: document.documentElement.lang,
            activeTab: document.querySelector('#res-tab-bar .tab-btn.active').dataset.tab,
            selectedRows: document.querySelectorAll('#tbody tr.selected').length,
            placeholder: bar.querySelector('.pane-search-input').placeholder,
            copyLabels: Array.from(bar.querySelectorAll('.copy-btn')).map((el) => el.textContent),
            requestHeadersHeading: document.querySelector('#req-headers .kv-group-heading').textContent,
            requestInfoKeys: Array.from(
              document.querySelector('#req-headers .kv').querySelectorAll(':scope > .key'),
            ).map((el) => el.textContent),
          };
        })()`,
        true,
      );
      expect(switched).toEqual({
        lang: 'en',
        activeTab: 'res-raw',
        selectedRows: 1,
        placeholder: 'Search in raw response',
        copyLabels: ['Copy sanitized', 'Copy full...'],
        requestHeadersHeading: 'Request Headers',
        requestInfoKeys: ['Method', 'URL'],
      });

      // The standing guard: nothing these surfaces paint may be ASCII-only
      // English. Longest allowed token first, so Shift+Enter is stripped
      // whole rather than leaving a bare "Shift".
      const allowed = [...LOCALIZED_SURFACES_JA_ALLOWED_LATIN].sort((a, b) => b.length - a.length);
      const stripAllowed = (value) => allowed.reduce((rest, token) => rest.split(token).join(''), value);
      const flatten = (value) =>
        typeof value === 'string'
          ? [value]
          : Array.isArray(value)
            ? value.flatMap(flatten)
            : Object.values(value).flatMap(flatten);
      const painted = flatten(observed).filter((value) => value.trim() !== '');
      // 77 with the Timing pane's 'Total' key and the localized pane-search
      // close title/name, which the panel writes itself.
      expect(painted.length).toBe(77);
      for (const value of painted) {
        // No English word may survive the allow-list.
        expect([value, /[A-Za-z]/.test(stripAllowed(value))]).toEqual([value, false]);
        // And a label that is more than a bare proper noun ("☐ URL") has to
        // be Japanese, not an untranslated string that happens to be symbols.
        const bareProperNoun = stripAllowed(value).replace(/[\s☑☐]/g, '') === '';
        expect([value, bareProperNoun || /[\u3040-\u30ff\u3400-\u9fff]/.test(value)]).toEqual([
          value,
          true,
        ]);
      }
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

// The i18n follow-up surfaces: the status bar's composed lines, the comparison
// pane's own chrome, the search panel's colour swatches and the main workbench
// divider. Latin that may legitimately survive in the Japanese rendering of
// them: the product and format proper nouns the earlier journeys already
// allow, plus the stored preference tokens the theme and language
// confirmations quote back so a support report can name them.
const FOLLOWUP_LOCALIZED_JA_ALLOWED_LATIN = [
  ...LOCALIZED_SURFACES_JA_ALLOWED_LATIN,
  'system',
  'light',
  'dark',
  'ja',
  'en',
];

// The shared clipboard failure sentence — the one every copy control reaches —
// is only observable when the write itself fails, so the page is given a
// clipboard that refuses.
const CLIPBOARD_REJECT_INIT_SCRIPT = `(() => {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: () => Promise.reject(new Error('clipboard denied')) },
  });
})();`;

// One journey, parameterised by the language it runs in: the compare entry is
// matched by the label that language paints (menuCompareTwo, pinned by the row
// menu journey), and the language confirmation is triggered by re-selecting
// the language the panel is already in.
const followupLocalizedBuild = (compareLabel, ownLanguage) => `(async () => {
  const settle = async () => {
    await new Promise((resolve) => requestAnimationFrame(resolve));
    await new Promise((resolve) => requestAnimationFrame(resolve));
    await new Promise((resolve) => setTimeout(resolve, 120));
  };
  const statusText = () => document.querySelector('#statusText').textContent;
  const rows = () => Array.from(document.querySelectorAll('#tbody tr[data-row-id]'));
  const rightClickPath = (tr) => {
    const cell = tr.querySelector('td[data-col-id="path"]');
    const rect = tr.getBoundingClientRect();
    cell.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 60, clientY: Math.round(rect.top) }));
  };

  // --- status bar: a plain sentence and one that quotes a stored token ---
  const status = {};
  const themeSelect = document.querySelector('#themeSelect');
  themeSelect.value = 'dark';
  themeSelect.dispatchEvent(new Event('change', { bubbles: true }));
  await settle();
  status.theme = statusText();
  themeSelect.value = 'system';
  themeSelect.dispatchEvent(new Event('change', { bubbles: true }));
  await settle();

  // The shared clipboard failure path, reached here from the details header's
  // Copy URL control.
  rows()[0].dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await settle();
  document.querySelector('#detailsCopyUrlBtn').click();
  await settle();
  status.clipboardFailed = statusText();

  // --- the main workbench divider, beside the inspector one ---
  const resizer = document.querySelector('#resizer');
  const divider = { value: resizer.getAttribute('aria-valuetext') };
  resizer.focus();
  resizer.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39, bubbles: true }),
  );
  await settle();
  divider.resizedValue = resizer.getAttribute('aria-valuetext');
  divider.resizeStatus = statusText();

  // --- the search panel's colour controls ---
  document.querySelector('#searchToggleBtn').click();
  await settle();
  const colorTrigger = () => document.querySelector('#searchRows .search-color-btn');
  colorTrigger().click();
  await settle();
  const colorPopup = document.querySelector('#searchColorMenu');
  const search = {
    popupLabel: colorPopup.getAttribute('aria-label'),
    swatchTitles: Array.from(colorPopup.querySelectorAll('.search-color-swatch')).map((el) => el.title),
    swatchLabels: Array.from(colorPopup.querySelectorAll('.search-color-swatch')).map((el) =>
      el.getAttribute('aria-label'),
    ),
    changeTitle: colorTrigger().title,
    changeLabel: colorTrigger().getAttribute('aria-label'),
  };
  colorTrigger().click();
  await settle();
  document.querySelector('#searchToggleBtn').click();
  await settle();

  // --- the comparison pane ---
  for (const tr of rows().slice(0, 2)) {
    tr.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true, metaKey: true }));
  }
  await settle();
  rightClickPath(rows()[0]);
  await settle();
  const compareItem = Array.from(document.querySelectorAll('.context-menu-item')).find(
    (el) => el.textContent === ${JSON.stringify(compareLabel)},
  );
  if (!compareItem) throw new Error('The compare entry was missing from the row menu.');
  compareItem.click();
  await settle();
  const panel = document.querySelector('#comparePanel');
  const closeBtn = panel.querySelector('.compare-close-btn');
  const compare = {
    title: panel.querySelector('.compare-title').textContent,
    closeText: closeBtn.textContent,
    closeTitle: closeBtn.title,
    closeLabel: closeBtn.getAttribute('aria-label'),
    legendLabel: panel.querySelector('.compare-legend').getAttribute('aria-label'),
    sectionTitles: Array.from(panel.querySelectorAll('.compare-section-title')).map((el) => el.textContent),
    subsectionTitles: Array.from(panel.querySelectorAll('.compare-subsection-title')).map((el) => el.textContent),
  };

  // The language confirmation, written while the panel is already in this
  // language, so the sentence it reports is this language's.
  const langSelect = document.querySelector('#langSelect');
  langSelect.value = ${JSON.stringify(ownLanguage)};
  langSelect.dispatchEvent(new Event('change', { bubbles: true }));
  await settle();
  status.language = statusText();
  return { status, divider, search, compare };
})()`;

// Switching language with the comparison still open. Tier 2 documented this as
// a gap — the pane was left standing because its chrome was English either way
// — and the section headings are what prove it repaints now.
const followupComparisonSwitchBuild = (toLanguage) => `(async () => {
  const langSelect = document.querySelector('#langSelect');
  langSelect.value = ${JSON.stringify(toLanguage)};
  langSelect.dispatchEvent(new Event('change', { bubbles: true }));
  await new Promise((resolve) => requestAnimationFrame(resolve));
  await new Promise((resolve) => setTimeout(resolve, 120));
  const panel = document.querySelector('#comparePanel');
  return {
    lang: document.documentElement.lang,
    open: !panel.hidden,
    closeText: panel.querySelector('.compare-close-btn').textContent,
    sectionTitles: Array.from(panel.querySelectorAll('.compare-section-title')).map((el) => el.textContent),
  };
})()`;

browserTest(
  'comparison body notices follow language changes while captured text stays literal',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      query: '?view=offline',
      initScript: "localStorage.setItem('networkPlus.lang', 'en');",
    });
    const requestText = '<img src=x onerror=window.__bodyExecuted=true> request (no body) 日本 $&';
    const responseText = '<svg onload=window.__bodyExecuted=true>response (empty body) 日本</svg>';
    try {
      await evaluate(page.cdp, `(() => {
        const postData = (text) => ({ mimeType: 'text/plain', text });
        const content = (text) => ({ mimeType: 'text/plain', text, size: text.length });
        const bodies = [
          [null, { mimeType: 'text/plain' }],
          [postData(''), content('')],
          [postData(${JSON.stringify(requestText)}), content(${JSON.stringify(responseText)})],
          [postData('q'.repeat(2001)), content('r'.repeat(2001))],
          [postData('retained request'), content('x'.repeat(1100000))],
        ];
        const entries = bodies.map(([requestBody, responseBody], index) => ({
          startedDateTime: new Date(1700000000000 + index).toISOString(), time: 1,
          request: { method: 'POST', url: 'https://synthetic.invalid/comparison/' + index, headers: [], postData: requestBody },
          response: { status: 200, headers: [], content: responseBody }, timings: {},
        }));
        const files = new DataTransfer();
        files.items.add(new File([JSON.stringify({ log: { entries } })], 'comparison.har'));
        const input = document.querySelector('#importFile');
        input.files = files.files; input.dispatchEvent(new Event('change'));
        return true;
      })()`);
      const deadline = Date.now() + 15000;
      let imported = false;
      while (Date.now() < deadline) {
        imported = await evaluate(page.cdp, "document.querySelectorAll('#tbody tr[data-row-id]').length === 5 && !document.querySelector('#importBtn').disabled");
        if (imported) break;
        await delay(25);
      }
      expect(imported).toBe(true);
      await evaluate(page.cdp, `(() => {
        window.__comparePair = (first, second) => {
          const row = (index) => document.querySelectorAll('#tbody tr[data-row-id]')[index];
          row(first).dispatchEvent(new MouseEvent('click', { bubbles: true }));
          for (const index of [first, second]) {
            row(index).dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true, metaKey: true }));
          }
          row(first).querySelector('[data-col-id="path"]').dispatchEvent(new MouseEvent('contextmenu', {
            bubbles: true, clientX: 60, clientY: 100,
          }));
          const label = document.documentElement.lang === 'ja' ? '選択した 2 件のリクエストを比較' : 'Compare 2 selected requests';
          const action = Array.from(document.querySelectorAll('.context-menu-item')).find((item) => item.textContent === label);
          if (!action) throw new Error('Comparison fixture could not open the two-row comparison.');
          action.click();
        };
        window.__comparisonBodies = () => {
          const panel = document.querySelector('#comparePanel');
          return {
            open: !panel.hidden,
            blocks: Array.from(panel.querySelectorAll('.diff-body-block')).map((block) => ({
              notice: block.querySelector('.diff-body-notice')?.textContent || null,
              text: block.querySelector('.diff-body-pre')?.textContent ?? null,
            })),
            injectedElements: panel.querySelectorAll('.diff-body-content img,.diff-body-content svg').length,
            executed: window.__bodyExecuted === true,
          };
        };
        return true;
      })()`);
      const measure = async (language, pair) => evaluate(page.cdp, `(async () => {
        ${pair ? `window.__comparePair(${pair[0]}, ${pair[1]});` : ''}
        const select = document.querySelector('#langSelect');
        select.value = ${JSON.stringify(language)};
        select.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((resolve) => requestAnimationFrame(resolve));
        return window.__comparisonBodies();
      })()`, true);
      for (const [pair, kind] of [[[0, 1], 'absent'], [[2, 3], 'text'], [[0, 4], 'omitted']]) {
        for (const [index, language] of ['en', 'ja', 'en'].entries()) {
          const observed = await measure(language, index === 0 ? pair : null);
          expect(observed.open).toBe(true);
          expect(observed.injectedElements).toBe(0);
          expect(observed.executed).toBe(false);
          expect(observed.blocks).toHaveLength(4);
          const [requestA, requestB, responseA, responseB] = observed.blocks;
          if (kind === 'absent') {
            expect(requestA).toEqual({ notice: language === 'ja' ? '（本文なし）' : '(no body)', text: null });
            expect(requestB).toEqual({ notice: language === 'ja' ? '（本文は空です）' : '(empty body)', text: null });
            expect(responseA.notice.startsWith(language === 'ja' ? '（本文を取得できません' : '(body not available')).toBe(true);
            expect(responseA.text).toBeNull();
            expect(responseB).toEqual(requestB);
          } else if (kind === 'text') {
            expect(requestA).toEqual({ notice: null, text: requestText });
            expect(responseA).toEqual({ notice: null, text: responseText });
            for (const [block, character] of [[requestB, 'q'], [responseB, 'r']]) {
              expect(block.text).toBe(character.repeat(2000));
              expect(block.notice).toBe(language === 'ja'
                ? '（2,001 文字のうち 2,000 文字を表示。全文は詳細パネルで確認できます）'
                : '(showing 2,000 of 2,001 chars — view full body in the detail panel)');
            }
          } else {
            expect(responseB.notice).toBe(language === 'ja'
              ? '（本文を省略しました。本文1件あたりの保持上限 1 MiB を超えています）'
              : '(body omitted — exceeded the 1 MiB per-body retention limit)');
            expect(responseB.text).toBeNull();
            expect(requestB).toEqual({ notice: null, text: 'retained request' });
          }
        }
      }
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'the status bar, comparison pane, search colours and main divider speak one language',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      width: 1280,
      height: 1000,
      initScript: CLIPBOARD_REJECT_INIT_SCRIPT,
    });
    try {
      await openSampleCaptureInAnyLanguage(page.cdp, 'en');
      const english = await evaluate(
        page.cdp,
        followupLocalizedBuild('Compare 2 selected requests', 'en'),
        true,
      );
      // English is byte-for-byte what these surfaces have always shown, except
      // the two preference confirmations: "Theme=system" and "Language=en"
      // were debug shapes, and are sentences now in both languages.
      expect(english.status).toEqual({
        theme: 'Theme set to dark.',
        clipboardFailed: 'Clipboard copy failed. No data was copied.',
        language: 'Language set to en.',
      });
      // The frame, not the number: the split is a measured width, so the
      // percent moves with the pane's clamped default and the fallback font.
      expect(english.divider.value).toMatch(/^Request list \d+ percent$/);
      expect(english.divider.resizedValue).toMatch(/^Request list \d+ percent$/);
      expect(english.divider.resizedValue).not.toBe(english.divider.value);
      expect(english.divider.resizeStatus).toBe(english.divider.resizedValue);
      expect(english.search).toEqual({
        popupLabel: 'Search highlight color',
        swatchTitles: ['Yellow', 'Red', 'Green', 'Blue', 'Purple', 'Orange'],
        swatchLabels: [
          'Use Yellow search color',
          'Use Red search color',
          'Use Green search color',
          'Use Blue search color',
          'Use Purple search color',
          'Use Orange search color',
        ],
        changeTitle: 'Change color',
        changeLabel: 'Change color for search keyword 1',
      });
      expect(english.compare).toEqual({
        title: 'Comparing 2 requests',
        closeText: '✕ Close',
        closeTitle: 'Close comparison view',
        closeLabel: 'Close comparison view',
        legendLabel: 'Compared requests',
        sectionTitles: [
          'Overview',
          'URL',
          'Request Headers',
          'Response Headers',
          'Request Bodies',
          'Response Bodies',
        ],
        subsectionTitles: ['Query Parameters'],
      });

      // The comparison is still open; switching language repaints it in place.
      const switchedToJapanese = await evaluate(page.cdp, followupComparisonSwitchBuild('ja'), true);
      expect(switchedToJapanese).toEqual({
        lang: 'ja',
        open: true,
        closeText: '✕ 閉じる',
        sectionTitles: [
          '概要',
          'URL',
          'リクエストヘッダー',
          'レスポンスヘッダー',
          'リクエストボディ',
          'レスポンスボディ',
        ],
      });

      // The same journey again, in Japanese, on a document reloaded in place.
      await reloadInLanguage(page, 'ja');
      await openSampleCaptureInAnyLanguage(page.cdp, 'ja');
      const observed = await evaluate(
        page.cdp,
        followupLocalizedBuild('選択した 2 件のリクエストを比較', 'ja'),
        true,
      );
      expect(observed.status).toEqual({
        theme: 'テーマを dark に設定しました。',
        clipboardFailed: 'クリップボードへのコピーに失敗しました。データはコピーされていません。',
        language: '言語を ja に設定しました。',
      });
      // The same frame the inspector divider uses, with the grid's own noun:
      // no ASCII space either side of a Japanese noun.
      expect(observed.divider.value).toMatch(/^リクエスト一覧 \d+ パーセント$/);
      expect(observed.divider.resizedValue).toMatch(/^リクエスト一覧 \d+ パーセント$/);
      expect(observed.divider.resizedValue).not.toBe(observed.divider.value);
      expect(observed.divider.resizeStatus).toBe(observed.divider.resizedValue);
      // The colour names are the row menu's, from the one shared lookup.
      expect(observed.search).toEqual({
        popupLabel: '検索ハイライトの色',
        swatchTitles: ['黄', '赤', '緑', '青', '紫', 'オレンジ'],
        swatchLabels: [
          '検索色に黄を使う',
          '検索色に赤を使う',
          '検索色に緑を使う',
          '検索色に青を使う',
          '検索色に紫を使う',
          '検索色にオレンジを使う',
        ],
        changeTitle: '色を変更',
        changeLabel: '検索キーワード 1 の色を変更',
      });
      expect(observed.compare).toEqual({
        title: '2 件のリクエストを比較中',
        closeText: '✕ 閉じる',
        closeTitle: '比較ビューを閉じる',
        closeLabel: '比較ビューを閉じる',
        legendLabel: '比較中のリクエスト',
        sectionTitles: [
          '概要',
          'URL',
          'リクエストヘッダー',
          'レスポンスヘッダー',
          'リクエストボディ',
          'レスポンスボディ',
        ],
        subsectionTitles: ['クエリパラメーター'],
      });

      // And back: the repaint is a language switch in either direction.
      const switchedToEnglish = await evaluate(page.cdp, followupComparisonSwitchBuild('en'), true);
      expect(switchedToEnglish).toEqual({
        lang: 'en',
        open: true,
        closeText: '✕ Close',
        sectionTitles: [
          'Overview',
          'URL',
          'Request Headers',
          'Response Headers',
          'Request Bodies',
          'Response Bodies',
        ],
      });

      // The standing guard: nothing these surfaces paint in Japanese may be
      // ASCII-only English. Longest allowed token first, so 'Network+ for
      // DevTools' is stripped whole rather than leaving a bare 'for'.
      const allowed = [...FOLLOWUP_LOCALIZED_JA_ALLOWED_LATIN].sort((a, b) => b.length - a.length);
      const stripAllowed = (value) => allowed.reduce((rest, token) => rest.split(token).join(''), value);
      const flatten = (value) =>
        typeof value === 'string'
          ? [value]
          : Array.isArray(value)
            ? value.flatMap(flatten)
            : Object.values(value).flatMap(flatten);
      const painted = flatten(observed).filter((value) => value.trim() !== '');
      // 3 status lines, 3 divider strings, 15 from the search colour controls
      // and 12 from the comparison pane.
      expect(painted.length).toBe(33);
      for (const value of painted) {
        // No English word may survive the allow-list.
        expect([value, /[A-Za-z]/.test(stripAllowed(value))]).toEqual([value, false]);
        // And a string that is more than a bare proper noun ('URL') has to be
        // Japanese, not an untranslated string that happens to be symbols.
        const bareProperNoun = stripAllowed(value).replace(/[\s✕]/g, '') === '';
        expect([value, bareProperNoun || /[\u3040-\u30ff\u3400-\u9fff]/.test(value)]).toEqual([
          value,
          true,
        ]);
      }
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);


browserTest(
  'status summary chips align zero and growing counts without losing semantics or narrow wrapping',
  async () => {
    const page = await launchPanelPage({ executable: browserExecutable, width: 1280, height: 900 });
    try {
      await waitForSampleCaptureAction(page.cdp);
      await activateSampleCapture(page.cdp);
      await evaluate(page.cdp, "document.querySelector('#tbody tr[data-row-id]').click()");
      for (const width of [1280, 500, 320]) {
        await page.cdp.send('Emulation.setDeviceMetricsOverride', {
          width, height: 900, deviceScaleFactor: 1, mobile: false,
        });
        await settleLayout(page.cdp);
        await evaluate(page.cdp, `(() => {
          if (document.querySelector('#statusDetails').hidden) {
            document.querySelector('#statusDetailsToggle').click();
          }
        })()`);
        for (const theme of SEPARATOR_FOCUS_THEMES) {
          await page.cdp.send('Emulation.setEmulatedMedia', {
            features: [{ name: 'prefers-color-scheme', value: theme.mediaColorScheme }],
          });
          const requestIndicator = await evaluate(page.cdp, `(() => {
            _NetworkPlus.updateTableSummary();
            const counter = document.querySelector('#counter');
            const style = getComputedStyle(counter);
            const icon = getComputedStyle(counter, '::before');
            return {text:counter.textContent,title:counter.title,height:counter.getBoundingClientRect().height,
              icon:icon.content,iconWidth:icon.width,iconHeight:icon.height,alignItems:style.alignItems,
              ariaHidden:counter.getAttribute('aria-hidden')};
          })()`);
          expect(requestIndicator).toMatchObject({text:'3 requests',title:'3 requests',height:24,
            iconWidth:'14px',iconHeight:'18px',alignItems:'center',ariaHidden:'true'});
          expect(requestIndicator.icon).toContain('📋');
          for (const context of [
            {totalCount:0,shownCount:0},
            {totalCount:1000000,shownCount:999999},
          ]) {
            const countLayout = await evaluate(page.cdp, `(() => {
              const summary = _NetworkPlus.planRequestCountSummary(${JSON.stringify(context)});
              const counter = document.querySelector('#counter');
              counter.textContent = summary.text;
              counter.title = summary.accessibleText;
              return {text:counter.textContent,title:counter.title,expectedText:summary.text,
                expectedTitle:summary.accessibleText,height:counter.getBoundingClientRect().height,
                fits:counter.scrollWidth<=counter.clientWidth+1,
                pageOverflow:document.documentElement.scrollWidth>innerWidth};
            })()`);
            expect(countLayout).toMatchObject({height:24,fits:true,pageOverflow:false});
            expect(countLayout.text).toBe(countLayout.expectedText);
            expect(countLayout.title).toBe(countLayout.expectedTitle);
          }
          const observed = await evaluate(page.cdp, `(() => {
            const theme = ${JSON.stringify(theme.dataTheme)};
            if (theme === null) document.documentElement.removeAttribute('data-theme');
            else document.documentElement.dataset.theme = theme;
            const counts = { all: 1000000, '2xx': 999999, '3xx': 0, '4xx': 1, '5xx': 0, other: 0, pending: 0 };
            const luminance = (rgb) => rgb.match(/[\\d.]+/g).slice(0, 3).reduce((sum, value, index) => {
              const c = Number(value) / 255;
              return sum + (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)) * [0.2126, 0.7152, 0.0722][index];
            }, 0);
            const buttons = [...document.querySelectorAll('.analysis-status [data-status-facet]')];
            const fits = buttons.every(button => {
              const count = button.querySelector('.analysis-count');
              count.textContent = String(counts[button.dataset.statusFacet]);
              const box = button.getBoundingClientRect();
              return box.height >= 27 && box.right <= ${width} && button.scrollWidth <= button.clientWidth + 1;
            });
            const contrast = buttons.map(button => {
              const badge = getComputedStyle(button.querySelector('.analysis-count'));
              const a = luminance(badge.color);
              const b = luminance(badge.backgroundColor);
              return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
            });
            const footer = document.querySelector('#statsSummary');
            return { fits, pageOverflow: document.documentElement.scrollWidth > innerWidth,
              names: buttons.map(button => button.getAttribute('aria-label')),
              footerHasActions: !!footer.querySelector('button'), duration: footer.querySelector('.status-summary-duration').title,
              minimumContrast: Math.min(...contrast) };
          })()`);
          expect(observed).toMatchObject({ fits: true, pageOverflow: false, footerHasActions: false });
          expect(observed.names).toHaveLength(7);
          expect(observed.names).toEqual(['All: 3', '2xx: 1', '3xx: 1', '4xx: 0', '5xx: 1', 'Other: 0', 'Pending: 0']);
          expect(observed.duration).toMatch(/^avg .* · min .* · max /);
          expect(observed.minimumContrast).toBeGreaterThanOrEqual(4.5);
        }
      }
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);


browserTest(
  'popup forms allow keyboard traversal and preserve text editing keys',
  async () => {
    const page = await launchPanelPage({ executable: browserExecutable });
    const cdp = page.cdp;
    const press = async (key, code, windowsVirtualKeyCode, modifiers = 0) => {
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode, modifiers });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode, modifiers });
    };
    const measureFilter = () => evaluate(cdp, `(() => {
      const popup = document.getElementById('columnFilterPopup');
      const rect = popup.getBoundingClientRect();
      const groups = [...popup.querySelectorAll('.filter-status-row')];
      const positions = groups.map(group => {
        const labels = [...group.querySelectorAll('.filter-checkbox-inline')];
        const first = labels[0].getBoundingClientRect();
        const category = group.querySelector('.filter-status-category').getBoundingClientRect();
        return {
          left: first.left,
          stacked: first.top >= category.bottom - 0.5,
          fits: labels.every(label => label.getBoundingClientRect().right <= rect.right),
        };
      });
      return {
        aligned: new Set(positions.map(position => position.left)).size === 1,
        groups: positions.length,
        stacked: positions.every(position => position.stacked),
        fits: positions.every(position => position.fits) && popup.scrollWidth <= popup.clientWidth + 1,
        labelled: document.getElementById(popup.getAttribute('aria-labelledby')).textContent,
      };
    })()`);
    try {
      await evaluate(cdp, "document.querySelector('#filterBtn').click()");
      expect(await measureFilter()).toEqual({ aligned: true, groups: 4, stacked: false, fits: true, labelled: 'Column filters' });
      expect(await evaluate(cdp, "document.activeElement.getAttribute('aria-expanded')")).toBe('false');
      await evaluate(cdp, "document.activeElement.click()");
      await press('Tab', 'Tab', 9);
      expect(await evaluate(cdp, `({
        open: document.querySelector('#columnFilterPopup').classList.contains('show'),
        operator: document.activeElement.matches('select.filter-op'),
      })`)).toEqual({ open: true, operator: true });
      await press('Tab', 'Tab', 9);
      expect(await evaluate(cdp, "document.activeElement.matches('input.filter-value')")).toBe(true);
      await cdp.send('Input.insertText', { text: '42' });
      expect(await evaluate(cdp, "document.activeElement.value")).toBe('42');
      await press('Tab', 'Tab', 9, 8);
      expect(await evaluate(cdp, "document.activeElement.matches('select.filter-op')")).toBe(true);
      await press('Escape', 'Escape', 27);
      expect(await evaluate(cdp, "document.activeElement.id")).toBe('filterBtn');
      await evaluate(cdp, "document.querySelector('#filterBtn').click()");
      await press('Tab', 'Tab', 9, 8);
      expect(await evaluate(cdp, "document.querySelector('#columnFilterPopup').classList.contains('show')")).toBe(false);

      await evaluate(cdp, "document.querySelector('#columnsBtn').click()");
      let reachedHeader = false;
      for (let index = 0; index < 60; index += 1) {
        if (await evaluate(cdp, "document.activeElement.id === 'customHeaderNameInput'")) {
          reachedHeader = true;
          break;
        }
        await press('Tab', 'Tab', 9);
      }
      expect(reachedHeader).toBe(true);
      await cdp.send('Input.insertText', { text: 'x-request-id' });
      await press('Home', 'Home', 36);
      expect(await evaluate(cdp, "({ id: document.activeElement.id, start: document.activeElement.selectionStart })"))
        .toEqual({ id: 'customHeaderNameInput', start: 0 });
      await press('End', 'End', 35);
      expect(await evaluate(cdp, "document.activeElement.selectionStart")).toBe(12);
      await press('Tab', 'Tab', 9);
      expect(await evaluate(cdp, "document.activeElement.id")).toBe('customHeaderApplyBtn');
      await press('Tab', 'Tab', 9, 8);
      expect(await evaluate(cdp, "document.activeElement.id")).toBe('customHeaderNameInput');
      await press('Escape', 'Escape', 27);
      expect(await evaluate(cdp, "document.activeElement.id")).toBe('columnsBtn');

      // A simple action menu retains its familiar Tab-to-dismiss behavior.
      await evaluate(cdp, "document.querySelector('#searchToggleBtn').click(); document.querySelector('.search-color-btn').click()");
      await press('Tab', 'Tab', 9);
      expect(await evaluate(cdp, "document.querySelector('#searchColorMenu').classList.contains('show')")).toBe(false);

      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 320, height: 540, deviceScaleFactor: 1, mobile: false });
      await evaluate(cdp, "document.querySelector('#filterBtn').click()");
      expect(await measureFilter()).toEqual({ aligned: true, groups: 4, stacked: true, fits: true, labelled: 'Column filters' });
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'request Find shortcuts respect an open modal and work after dismissal',
  async () => {
    const page = await launchPanelPage({ executable: browserExecutable });
    const cdp = page.cdp;
    try {
      for (const modifiers of [2, 4]) {
        await evaluate(cdp, "document.querySelector('#settingsBtn').click()");
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'f', code: 'KeyF', windowsVirtualKeyCode: 70, modifiers });
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'f', code: 'KeyF', windowsVirtualKeyCode: 70, modifiers });
        expect(await evaluate(cdp, `({
          dialog: document.querySelector('#settingsDialog').open,
          focus: document.activeElement.id,
          search: getComputedStyle(document.querySelector('#searchPanel')).display,
        })`)).toEqual({ dialog: true, focus: 'langSelect', search: 'none' });
        await evaluate(cdp, "document.querySelector('#settingsCloseBtn').click()");
      }
      const afterClose = await evaluate(cdp, `(() => {
        const modalOpen = document.querySelector('#settingsDialog').open;
        const shortcutHandled = !document.activeElement.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'f', metaKey: true, bubbles: true, cancelable: true }),
        );
        return { modalOpen, shortcutHandled, focus: document.activeElement.classList.contains('search-keyword-input') };
      })()`);
      expect(afterClose).toEqual({ modalOpen: false, shortcutHandled: true, focus: true });
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'Find goes to the Body/Raw pane the pointer last pressed, and to request search otherwise',
  async () => {
    const page = await launchPanelPage({ executable: browserExecutable, width: 1280, height: 800 });
    const cdp = page.cdp;
    // Real input throughout: a synthetic click() moves no focus and fires no
    // pointerdown, which is the whole of what this routing reads.
    const press = async (selector, where) => {
      const point = await evaluate(cdp, `(async () => {${WAIT_FOR_IN_PAGE}
        const element = document.querySelector(${JSON.stringify(selector)});
        await waitFor(() => element.getClientRects().length > 0, 1000);
        const rect = element.getBoundingClientRect();
        // A pane can be taller than the scrollport that shows it.
        const scrollport = element.closest('.tab-content-area');
        const bottom = scrollport ? Math.min(rect.bottom, scrollport.getBoundingClientRect().bottom) : rect.bottom;
        const x = rect.left + rect.width / 2;
        const y = ${where === 'low' ? 'bottom - 6' : 'rect.top + rect.height / 2'};
        const hit = document.elementFromPoint(x, y);
        return { x, y, inside: !!hit && element.contains(hit), control: !!hit && !!hit.closest('button,input,a,summary') };
      })()`, true);
      expect({ selector, inside: point.inside }).toEqual({ selector, inside: true });
      if (where === 'low') expect({ selector, control: point.control }).toEqual({ selector, control: false });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 });
    };
    const find = async (modifiers) => {
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'f', code: 'KeyF', windowsVirtualKeyCode: 70, modifiers });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'f', code: 'KeyF', windowsVirtualKeyCode: 70, modifiers });
    };
    const escape = () => pressKey(cdp, 'Escape', 'Escape', 27);
    const where = () => evaluate(cdp, `(() => {
      const active = document.activeElement;
      const pane = active.closest('.tab-pane');
      return {
        focus: active.classList.contains('pane-search-input')
          ? 'pane:' + pane.id
          : active.classList.contains('search-keyword-input') ? 'requests' : active.id || active.tagName,
        open: ['req-body', 'req-raw', 'res-body', 'res-raw'].filter(
          (id) => !document.querySelector('#' + id + ' .pane-search-controls').hidden,
        ),
        requestSearch: getComputedStyle(document.querySelector('#searchPanel')).display !== 'none',
      };
    })()`);
    const closeRequestSearch = () => evaluate(cdp, `(() => {
      const panel = document.querySelector('#searchPanel');
      if (getComputedStyle(panel).display !== 'none') document.querySelector('#searchToggleBtn').click();
      document.activeElement.blur();
    })()`);
    try {
      await waitForSampleCaptureAction(cdp);
      await activateSampleCapture(cdp);
      await press('#tableWrap tbody tr[data-row-id]');
      await press('#res-tab-body');
      await press('#req-tab-body');

      // The report: reading a body, clicking into it, then Find. The click
      // leaves focus on the document body, and Find opened request search.
      await press('#res-body', 'low');
      expect(await evaluate(cdp, 'document.activeElement.tagName')).toBe('BODY');
      await find(2);
      expect(await where()).toEqual({ focus: 'pane:res-body', open: ['res-body'], requestSearch: false });

      // Closing has no control to return to, so the pane's tab takes focus.
      await escape();
      expect(await where()).toEqual({ focus: 'res-tab-body', open: [], requestSearch: false });

      // The last pane pressed wins, with either modifier.
      await press('#req-body', 'low');
      await find(4);
      expect(await where()).toEqual({ focus: 'pane:req-body', open: ['req-body'], requestSearch: false });
      await escape();

      // A search opened from a control returns there, and the next one,
      // opened from a click on the text, does not inherit that control.
      await evaluate(cdp, "document.querySelector('#res-body .copy-btn').focus()");
      await find(2);
      await escape();
      expect(await evaluate(cdp, "document.activeElement.classList.contains('copy-btn')")).toBe(true);
      await press('#res-body', 'low');
      await find(2);
      await escape();
      expect(await where()).toEqual({ focus: 'res-tab-body', open: [], requestSearch: false });

      // Dragging the scrollbar is a press on the scrollport, not in the pane.
      // Dispatched, because an overlay scrollbar has no pixel to aim at.
      await press('#tableWrap tbody tr[data-row-id]');
      await evaluate(cdp, `(() => {
        document.querySelector('#inspector-response-content').dispatchEvent(
          new PointerEvent('pointerdown', { bubbles: true, cancelable: true }),
        );
        document.activeElement.blur();
      })()`);
      await find(2);
      expect(await where()).toEqual({ focus: 'pane:res-body', open: ['res-body'], requestSearch: false });
      await escape();

      // A press in the request list is a press outside every pane.
      await press('#res-body', 'low');
      await press('#tableWrap tbody tr[data-row-id]');
      await find(2);
      expect(await where()).toEqual({ focus: 'requests', open: [], requestSearch: true });
      await closeRequestSearch();

      // A pane with no search of its own does not borrow its neighbour's.
      await press('#res-tab-headers');
      await press('#res-headers', 'low');
      await find(2);
      expect(await where()).toEqual({ focus: 'requests', open: [], requestSearch: true });
      await closeRequestSearch();

      // Focus that has moved on since the press outranks the press.
      await press('#res-tab-body');
      await press('#res-body', 'low');
      await evaluate(cdp, "document.querySelector('#filterBtn').focus()");
      await find(2);
      expect(await where()).toEqual({ focus: 'requests', open: [], requestSearch: true });
      await closeRequestSearch();

      // A remembered pane that is no longer showing is not a destination.
      await press('#res-body', 'low');
      await evaluate(cdp, "document.querySelector('#detailsCloseBtn').click(); document.activeElement.blur()");
      expect(await evaluate(cdp, "document.querySelector('#res-body').getClientRects().length")).toBe(0);
      await find(2);
      expect(await where()).toEqual({ focus: 'requests', open: [], requestSearch: true });
      await closeRequestSearch();

      // The toolbar button reaches request search whatever was pressed last.
      await press('#tableWrap tbody tr[data-row-id]');
      await press('#res-body', 'low');
      await press('#searchToggleBtn');
      expect(await where()).toEqual({ focus: 'requests', open: [], requestSearch: true });
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'a press on a request row survives a repaint of the list before the release',
  async () => {
    const page = await launchPanelPage({
      executable: browserExecutable,
      initScript: LIVE_CAPTURE_INIT_SCRIPT + `
        localStorage.setItem('networkPlus.lang', 'en');
        localStorage.setItem('networkPlus.cols.v', '5');
        localStorage.setItem('networkPlus.cols', JSON.stringify([{ id: 'initiator', visible: true, width: 120 }]));
        window.openedResources = [];
        chrome.devtools.panels.openResource = (url) => window.openedResources.push(url);
      `,
    });
    const { cdp } = page;
    const mouse = (type, point, modifiers = 0) =>
      cdp.send('Input.dispatchMouseEvent', { type, x: point.x, y: point.y, button: 'left', clickCount: 1, modifiers });
    const centerOf = (selector) => evaluate(cdp, `(() => {
      const rect = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`);
    const cell = (id) => centerOf(`#request-row-${id} [data-col-id="status"]`);
    // The list is sorted, so each request that arrives repaints every row.
    let sent = 0;
    const receive = async () => {
      sent += 1;
      await evaluate(cdp, `(async () => {${WAIT_FOR_IN_PAGE}
        const before = document.querySelector('#request-row-1');
        window.__networkPlusLiveListener({
          startedDateTime: new Date(1704067200000 + ${sent}).toISOString(),
          time: ${sent * 10},
          _initiator: { type: 'parser', url: 'https://example.test/index.html', lineNumber: 1 },
          request: { method: 'GET', url: 'https://example.test/press/${sent}', headers: [] },
          response: { status: 200, headers: [], content: { size: 2, mimeType: 'text/plain', text: 'ok' } },
          timings: { wait: 10 },
          getContent: (callback) => callback('ok', ''),
        });
        const painted = () => document.querySelectorAll('#tbody tr[data-row-id]').length === ${sent};
        if (!await waitFor(painted, 5000)) throw new Error('Request ${sent} was not painted.');
        if (before && before.isConnected) throw new Error('The list was not repainted, so this case proves nothing.');
      })()`, true);
    };
    const read = () => evaluate(cdp, `({
      selected: [...document.querySelectorAll('#tbody tr[aria-selected="true"]')].map((row) => row.dataset.rowId),
      details: document.querySelector('#details').getClientRects().length > 0,
      opened: window.openedResources.length,
    })`);
    try {
      await waitForLiveNetworkListener(cdp);
      await evaluate(cdp, `document.querySelector('.title-row th[data-col-id="duration"]').click()`);
      await receive();
      await receive();
      expect(await read()).toEqual({ selected: [], details: false, opened: 0 });

      // A release on another row, or off the list, is not a click.
      await mouse('mousePressed', await cell(1));
      await receive();
      await mouse('mouseReleased', await cell(2));
      await mouse('mousePressed', await cell(1));
      await receive();
      await mouse('mouseReleased', await centerOf('#counter'));
      expect(await read()).toEqual({ selected: [], details: false, opened: 0 });

      // The modifier of the click is kept. Cmd, as Ctrl opens the menu on a Mac.
      await mouse('mousePressed', await cell(1), 4);
      await receive();
      await mouse('mouseReleased', await cell(1), 4);
      expect(await read()).toEqual({ selected: ['1'], details: false, opened: 0 });

      // A link in the row still opens its source instead of the details.
      const link = await centerOf('#request-row-2 [data-col-id="initiator"] a');
      await mouse('mousePressed', link);
      await receive();
      await mouse('mouseReleased', link);
      expect(await read()).toEqual({ selected: ['1'], details: false, opened: 1 });

      await mouse('mousePressed', await cell(2));
      await receive();
      await mouse('mouseReleased', await cell(2));
      expect(await read()).toEqual({ selected: ['2'], details: true, opened: 1 });
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);

browserTest(
  'Japanese operational messages describe sample exit Clear Undo and sanitized export',
  async () => {
    const page = await launchPanelPage({ executable: browserExecutable });
    const cdp = page.cdp;
    try {
      await waitForSampleCaptureAction(cdp);
      await activateSampleCapture(cdp);
      await evaluate(cdp, `(() => {
        const language = document.querySelector('#langSelect');
        language.value = 'ja';
        language.dispatchEvent(new Event('change'));
        document.querySelector('#sampleExitBtn').click();
      })()`);
      expect(await evaluate(cdp, "document.querySelector('#statusText').textContent")).toBe(
        'ローカルサンプルを終了し、元の記録状態と列フィルターを復元しました。ライブ記録中です。',
      );
      await evaluate(cdp, "document.querySelector('.empty-state-action').click(); document.querySelector('#clearBtn').click()");
      expect(await evaluate(cdp, "document.querySelector('#statusText').textContent")).toBe(
        'ローカルサンプルキャプチャを消去し、ライブキャプチャを再開しました。 10 秒間は元に戻せます。',
      );
      await evaluate(cdp, "document.querySelector('#undoClearBtn').click()");
      expect(await evaluate(cdp, "document.querySelector('#statusText').textContent")).toBe(
        '直前のクリアからリクエスト 3 件を復元しました。',
      );
      await evaluate(cdp, "document.querySelector('#exportHarBtn').click(); document.querySelector('#dataSafetySanitizedBtn').click()");
      const deadline = Date.now() + 5000;
      let status = '';
      while (Date.now() < deadline) {
        status = await evaluate(cdp, "document.querySelector('#statusText').textContent");
        if (status.includes('エクスポートしました')) break;
        await delay(50);
      }
      expect(status).toMatch(/^3 件のリクエストをサニタイズ済み HAR としてエクスポートしました。値を \d+ 件伏せ字化し、ボディを \d+ 件省略しました。$/);
    } finally {
      await page.close();
    }
  },
  TEST_TIMEOUT_MS,
);
