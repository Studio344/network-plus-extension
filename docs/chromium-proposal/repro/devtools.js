/* global chrome, setTimeout, URL */

// chrome.devtools.network: Request.getContent() stops returning the response
// body once the page changes its URL without loading a new document.
//
// To see it: load this folder as an unpacked extension, open any http(s) page
// such as https://example.com, open DevTools and read the page's Console. The
// result is also stored on the page as window.__getContentRepro.
//
// The only network activity is four fetches of the page's own URL, each with a
// different query string.

const { inspectedWindow, network } = chrome.devtools;
const TIMEOUT_MS = 15000;

const rows = []; // one per group of getContent() calls
const bodies = {}; // URL -> first body that getContent() returned for it
let step = 'starting';

// Runs an expression in the inspected page.
function evalInPage(expression) {
  return new Promise((resolve, reject) => {
    inspectedWindow.eval(expression, (value, problem) => {
      if (problem) reject(new Error('eval in the page failed: ' + JSON.stringify(problem)));
      else resolve(value);
    });
  });
}

// Fetches a URL from the page and returns the Request object that
// onRequestFinished hands out for it.
function fetchInPage(url) {
  return new Promise((resolve, reject) => {
    network.onRequestFinished.addListener(function listener(request) {
      if (request.request.url !== url) return;
      network.onRequestFinished.removeListener(listener);
      resolve(request);
    });
    evalInPage(`void fetch(${JSON.stringify(url)}).then((response) => response.text())`).catch(reject);
  });
}

// Changes the page's URL without loading a document and waits until DevTools
// has told extensions about it.
function pushStateInPage(url) {
  return new Promise((resolve, reject) => {
    network.onNavigated.addListener(function listener(newUrl) {
      if (newUrl !== url) return;
      network.onNavigated.removeListener(listener);
      resolve();
    });
    evalInPage(`history.pushState(null, '', ${JSON.stringify(url)})`).catch(reject);
  });
}

// Shows a value exactly as received, except that long strings are abbreviated.
function show(value) {
  if (typeof value !== 'string') return String(value);
  return value.length > 40 ? `<${value.length} characters>` : JSON.stringify(value);
}

// Calls getContent() both ways, with a callback and as a promise.
async function read(item) {
  const result = await new Promise((resolve) => {
    item.getContent((...args) => {
      const error = chrome.runtime.lastError;
      resolve({
        content: args[0],
        callback: `(${args.map(show).join(', ')})`,
        lastError: error ? `"${error.message}"` : 'not set',
      });
    });
  });
  try {
    const promise = item.getContent();
    if (promise) {
      const { content, encoding } = await promise;
      result.promise = `resolves with { content: ${show(content)}, encoding: ${show(encoding)} }`;
    } else {
      result.promise = 'returns no promise';
    }
  } catch (error) {
    result.promise = `rejects with "${error}"`;
  }
  return result;
}

// Reads a group of requests or resources, adds a row and returns how many of
// them gave their body.
async function readAll(label, items) {
  step = label;
  const results = await Promise.all(items.map(read));
  let count = 0;
  items.forEach((item, index) => {
    const url = item.url || item.request.url;
    const { content } = results[index];
    bodies[url] ||= content;
    if (content && content === bodies[url]) count += 1;
  });
  const distinct = (key) => [...new Set(results.map((result) => result[key]))].join(' or ');
  rows.push({
    calledOn: label,
    items: items.length,
    returned: count,
    callback: distinct('callback'),
    lastError: distinct('lastError'),
    promise: distinct('promise'),
  });
  return count;
}

async function run() {
  const pageUrl = await evalInPage('location.href');
  const id = Date.now();
  const urlFor = (name) => {
    const url = new URL(pageUrl);
    url.search = `getcontent-repro=${id}-${name}`;
    url.hash = '';
    return url.href;
  };

  step = 'fetching from the page';
  const requests = await Promise.all(['1', '2', '3'].map((name) => fetchInPage(urlFor(name))));
  const total = requests.length;
  const before = await readAll('before: Request objects (control)', requests);

  step = 'waiting for onNavigated';
  await pushStateInPage(urlFor('pushed'));
  const same = await readAll('after: the same Request objects', requests);

  step = 'getHAR()';
  const har = await new Promise((resolve) => network.getHAR(resolve));
  const listed = har.entries.filter((entry) => entry.request.url in bodies);
  const fresh = await readAll('after: getHAR() entries for them', listed);

  step = 'getResources()';
  const resources = await new Promise((resolve) => inspectedWindow.getResources(resolve));
  const held = await readAll(
    'after: getResources() entries (control)',
    resources.filter((resource) => resource.url in bodies),
  );

  step = 'fetching from the page again';
  const later = await readAll('after: a new request (control)', [await fetchInPage(urlFor('4'))]);

  // A service worker can add a second entry for a URL. Then it is unclear which one to judge.
  if (before < total || listed.length !== total || held < total || later < 1) {
    return { verdict: 'INCONCLUSIVE', reason: 'A control failed, so the other rows prove nothing.' };
  }
  if (same < total || fresh < total) {
    return {
      verdict: 'REPRODUCED',
      reason:
        `After pushState, getContent() returned ${same} of ${total} bodies on the same Request objects and ${fresh} of ` +
        `${total} on getHAR() entries, while getHAR() still lists the requests and getResources() still returns their bodies.`,
    };
  }
  return { verdict: 'NOT REPRODUCED', reason: 'getContent() returned every body, before and after pushState.' };
}

// The rows as plain text: readable in a narrow Console, and easy to copy.
function formatRows() {
  const line = (count, callback, calledOn) => `${count.padEnd(7)} ${callback.padEnd(23)} ${calledOn}`;
  const lines = [line('bodies', 'callback received', 'getContent() before/after pushState')];
  for (const row of rows) lines.push(line(`${row.returned} of ${row.items}`, row.callback, row.calledOn));
  const details = rows
    .filter((row) => row.returned < row.items)
    .map((row) => `chrome.runtime.lastError is ${row.lastError}; without a callback, getContent() ${row.promise}.`);
  for (const detail of new Set(details)) lines.push('', 'Where a body is missing: ' + detail);
  return lines.join('\n');
}

const timeout = new Promise((resolve, reject) => {
  setTimeout(() => reject(new Error('Timed out')), TIMEOUT_MS);
});

Promise.race([run(), timeout])
  .catch((error) => ({ verdict: 'INCONCLUSIVE', reason: `${error.message} (${step}).` }))
  .then((outcome) => {
    const result = { ...outcome, rows, text: formatRows() };
    return evalInPage(`{
      window.__getContentRepro = ${JSON.stringify(result)};
      console.log(${JSON.stringify(`${result.verdict}: ${result.reason}\n\n${result.text}`)});
    }`);
  });
