'use strict';

// Does chrome.devtools.network still lose response bodies when the page changes
// its URL without loading a document? Runs the extension in
// docs/chromium-proposal/repro in a real browser and prints what it observed.
//
//   node scripts/verify-devtools-getcontent.js [--browser <path>]
//
// Without --browser it takes the browser the test harness finds (EDGE_BIN,
// CHROME_BIN, then installed ones). The browser is headless, its profile is
// temporary, and the page is synthetic and served from 127.0.0.1.
//
// Exit codes:
//   0  REPRODUCED      every control passed, and getContent() lost a body DevTools still holds
//   1  NOT REPRODUCED  every control passed, and getContent() returned every body
//   2  INCONCLUSIVE    a control failed, or the run did not get that far

const EXIT_CODES = { REPRODUCED: 0, 'NOT REPRODUCED': 1, INCONCLUSIVE: 2 };

// Node exits with 1 after an uncaught error, which would read as NOT REPRODUCED.
process.on('uncaughtException', (error) => {
  console.error(error);
  process.exit(EXIT_CODES.INCONCLUSIVE);
});

const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { parseArgs } = require('node:util');
const harness = require('../tests/helpers/browser-harness.js');

const EXTENSION_DIRECTORY = path.join(harness.repositoryRoot, 'docs', 'chromium-proposal', 'repro');
const RESULT_TIMEOUT_MS = 30000;

async function runReproduction(executable, report) {
  const cleanups = [];
  try {
    const server = http.createServer((request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      response.end('Synthetic body of ' + request.url);
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    cleanups.push(() => {
      server.closeAllConnections();
      server.close();
    });
    const pageUrl = `http://127.0.0.1:${server.address().port}/`;

    const profileDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'devtools-getcontent-'));
    cleanups.push(() => harness.removeProfileDirectory(profileDirectory));
    const browserProcess = spawn(
      executable,
      [
        '--headless=new',
        '--remote-debugging-port=0',
        `--user-data-dir=${profileDirectory}`,
        '--disable-background-networking',
        '--no-default-browser-check',
        '--no-first-run',
        // As in the test harness: in a Linux container the browser's own sandbox may not start.
        ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
        pageUrl,
      ],
      { stdio: 'ignore' },
    );
    await once(browserProcess, 'spawn');
    cleanups.push(() => harness.stopBrowser(browserProcess));
    // An interrupted run fails on the stopped browser, so it still cleans up.
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => browserProcess.kill());

    const endpoint = await harness.waitForDevTools(browserProcess, profileDirectory);
    const browser = await harness.connectCdp(endpoint);
    cleanups.push(() => browser.close());
    report.browser = (await browser.send('Browser.getVersion')).product;
    const target = await harness.findPageTarget(endpoint, ({ url }) => url === pageUrl);
    const page = await harness.connectCdp(target.webSocketDebuggerUrl);
    cleanups.push(() => page.close());

    // The reproduction starts by itself when DevTools opens and leaves its result on the page.
    await browser.send('Extensions.loadUnpacked', { path: EXTENSION_DIRECTORY });
    await browser.send('Target.openDevTools', { targetId: target.id });
    const deadline = Date.now() + RESULT_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const result = await harness.evaluate(page, 'window.__getContentRepro');
      if (result) return result;
      await harness.delay(100);
    }
    throw new Error(`The reproduction extension reported nothing within ${RESULT_TIMEOUT_MS} ms.`);
  } finally {
    for (const cleanup of cleanups.reverse()) {
      // One failed cleanup must not skip the others or replace the verdict.
      try {
        await cleanup();
      } catch (error) {
        console.error(`Cleanup failed: ${error.message}`);
      }
    }
  }
}

async function main() {
  const report = { verdict: 'INCONCLUSIVE', browser: 'unknown browser' };
  try {
    const { values } = parseArgs({ options: { browser: { type: 'string' } } });
    const executable = values.browser || harness.findBrowserExecutable();
    if (!executable) throw new Error('No browser found. Pass --browser <path>.');
    Object.assign(report, await runReproduction(executable, report));
  } catch (error) {
    report.reason = error.message;
  }
  process.exitCode = EXIT_CODES[report.verdict] ?? EXIT_CODES.INCONCLUSIVE;
  console.log(`${report.verdict} in ${report.browser}: ${report.reason}`);
  if (report.text) console.log('\n' + report.text);
}

if (require.main === module) main();
