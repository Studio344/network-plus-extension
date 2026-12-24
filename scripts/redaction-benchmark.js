'use strict';

// Redaction benchmark: the judge.
//
// It asks scripts/redaction-corpus.js for a seeded corpus, runs every request
// through the sanitized outputs the panel offers (the sanitized HAR and each
// sanitized copy), and reports two rates:
//   - leak rate: planted secrets that are still readable in any output;
//   - retention rate: planted diagnostics that are still readable in every
//     output that is meant to carry them.
//
// It returns scores only. Counts are broken down by kind, location and
// output, never by value, so a run cannot be used as an answer sheet. The seed
// is drawn at random unless one is given.
//
//   node scripts/redaction-benchmark.js [--seed <text>] [--runs <n>]
//                                       [--requests <n>] [--engine <dir>] [--json]

const crypto = require('node:crypto');
const path = require('node:path');
const { generateCorpus } = require('./redaction-corpus.js');

const CLIPBOARD_ACTIONS = [
  'summary',
  'markdown',
  'url',
  'requestBody',
  'responseBody',
  'rawRequest',
  'rawResponse',
  'curl',
  'fetch',
  'powershell',
];

// panel.js is a browser script. Loading it under Node needs the handful of
// globals it touches while it is being evaluated; none of them is used by the
// sanitizers themselves.
function installBrowserStubs() {
  if (typeof globalThis.document !== 'undefined') return;
  const noop = () => {};
  const element = () => ({
    style: {},
    dataset: {},
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    addEventListener: noop,
    removeEventListener: noop,
    setAttribute: noop,
    removeAttribute: noop,
    getAttribute: () => null,
    appendChild: noop,
    querySelector: () => element(),
    querySelectorAll: () => [],
    focus: noop,
  });
  globalThis.document = {
    querySelector: () => element(),
    querySelectorAll: () => [],
    documentElement: { setAttribute: noop, removeAttribute: noop },
    addEventListener: noop,
    removeEventListener: noop,
    createElement: () => element(),
    createDocumentFragment: () => ({ appendChild: noop }),
    createTextNode: (text) => ({ textContent: text }),
    body: { appendChild: noop },
  };
  globalThis.window = { addEventListener: noop };
  globalThis.localStorage = { getItem: () => null, setItem: noop, removeItem: noop };
  globalThis.chrome = {
    storage: { local: { get: noop, set: noop } },
    devtools: { network: { onRequestFinished: null }, panels: { openResource: noop } },
    runtime: { lastError: null },
  };
}

function loadEngine(directory) {
  installBrowserStubs();
  return require(path.resolve(directory || path.join(__dirname, '..'), 'panel.js'));
}

function renderOutputs(engine, item) {
  const outputs = {};
  const sanitizedHar = engine.sanitizeHar({ log: { version: '1.2', entries: [item.entry] } });
  outputs.har = JSON.stringify(sanitizedHar);
  for (const action of CLIPBOARD_ACTIONS) {
    outputs[action] = engine.buildClipboardPayload(action, item.row, {
      mode: 'sanitized',
      responseBody: item.row.responseContent,
    }).text;
  }
  const csv = engine.buildCsvPayload([item.row]);
  outputs.csv = csv.ok ? csv.text : '';
  // The table copy renders the same sanitized row as the Markdown copy; older
  // builds do not export its builder.
  if (typeof engine.buildMarkdownTablePayload === 'function') {
    const table = engine.buildMarkdownTablePayload([item.row]);
    outputs.markdownTable = table.ok ? table.text : '';
  }
  return outputs;
}

function jsonEscape(text) {
  return JSON.stringify(text).slice(1, -1);
}

// A secret written in a different encoding is still readable.
function needleVariants(needle) {
  const encoded = encodeURIComponent(needle);
  const escaped = jsonEscape(needle);
  return new Set([
    needle,
    encoded,
    encoded.replace(/%20/g, '+'),
    escaped,
    jsonEscape(escaped),
    needle.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
  ]);
}

function isLeaked(secret, text) {
  for (const needle of secret.needles) {
    for (const variant of needleVariants(needle)) {
      if (variant && text.includes(variant)) return true;
    }
  }
  // A card number is the same number with or without its separators.
  if (secret.digits && text.replace(/[ -]/g, '').includes(secret.digits)) return true;
  return false;
}

// The sanitized HAR is one JSON document: a header is a name/value pair in
// it and a body is a JSON string, so its text is escaped once more.
function isRetained(diagnostic, output, text) {
  if (output !== 'har') return text.includes(diagnostic.needle);
  if (diagnostic.harNeedle) return text.includes(diagnostic.harNeedle);
  return text.includes(diagnostic.needle) || text.includes(jsonEscape(diagnostic.needle));
}

function bump(table, key, field) {
  if (!table[key]) table[key] = { planted: 0, leaked: 0, retained: 0 };
  table[key][field] += 1;
}

function scoreCorpus(engine, corpus) {
  const score = {
    requests: corpus.length,
    secrets: { planted: 0, leaked: 0, byGroup: {}, byKind: {}, byLocation: {}, leaksByOutput: {} },
    diagnostics: { planted: 0, retained: 0, byKind: {}, missingByOutput: {} },
  };
  for (const item of corpus) {
    const outputs = renderOutputs(engine, item);
    for (const secret of item.secrets) {
      score.secrets.planted += 1;
      bump(score.secrets.byGroup, secret.group, 'planted');
      bump(score.secrets.byKind, secret.kind, 'planted');
      bump(score.secrets.byLocation, secret.location, 'planted');
      let leaked = false;
      for (const [name, text] of Object.entries(outputs)) {
        if (!isLeaked(secret, text)) continue;
        leaked = true;
        score.secrets.leaksByOutput[name] = (score.secrets.leaksByOutput[name] || 0) + 1;
      }
      if (!leaked) continue;
      score.secrets.leaked += 1;
      bump(score.secrets.byGroup, secret.group, 'leaked');
      bump(score.secrets.byKind, secret.kind, 'leaked');
      bump(score.secrets.byLocation, secret.location, 'leaked');
    }
    for (const diagnostic of item.diagnostics) {
      score.diagnostics.planted += 1;
      bump(score.diagnostics.byKind, diagnostic.kind, 'planted');
      let retained = true;
      for (const name of diagnostic.channels) {
        if (isRetained(diagnostic, name, outputs[name])) continue;
        retained = false;
        score.diagnostics.missingByOutput[name] = (score.diagnostics.missingByOutput[name] || 0) + 1;
      }
      if (!retained) continue;
      score.diagnostics.retained += 1;
      bump(score.diagnostics.byKind, diagnostic.kind, 'retained');
    }
  }
  return score;
}

function mergeTables(target, source, fields) {
  for (const [key, row] of Object.entries(source)) {
    if (typeof row === 'number') {
      target[key] = (target[key] || 0) + row;
      continue;
    }
    if (!target[key]) target[key] = { planted: 0, leaked: 0, retained: 0 };
    for (const field of fields) target[key][field] += row[field];
  }
}

function rate(part, whole) {
  return whole === 0 ? 0 : part / whole;
}

function runBenchmark(options) {
  const settings = options || {};
  const seed =
    settings.seed == null || settings.seed === '' ? crypto.randomBytes(6).toString('hex') : String(settings.seed);
  const runs = Number.isInteger(settings.runs) && settings.runs > 0 ? settings.runs : 1;
  const engine = settings.engine && typeof settings.engine === 'object' ? settings.engine : loadEngine(settings.engine);
  const total = {
    seed,
    runs,
    requests: 0,
    secrets: { planted: 0, leaked: 0, leakRate: 0, byGroup: {}, byKind: {}, byLocation: {}, leaksByOutput: {} },
    diagnostics: { planted: 0, retained: 0, retentionRate: 0, byKind: {}, missingByOutput: {} },
  };
  const fields = ['planted', 'leaked', 'retained'];
  for (let run = 0; run < runs; run += 1) {
    const corpus = generateCorpus({ seed: runs === 1 ? seed : seed + '#' + run, requests: settings.requests });
    const score = scoreCorpus(engine, corpus);
    total.requests += score.requests;
    total.secrets.planted += score.secrets.planted;
    total.secrets.leaked += score.secrets.leaked;
    total.diagnostics.planted += score.diagnostics.planted;
    total.diagnostics.retained += score.diagnostics.retained;
    for (const table of ['byGroup', 'byKind', 'byLocation', 'leaksByOutput']) {
      mergeTables(total.secrets[table], score.secrets[table], fields);
    }
    for (const table of ['byKind', 'missingByOutput']) {
      mergeTables(total.diagnostics[table], score.diagnostics[table], fields);
    }
  }
  total.secrets.leakRate = rate(total.secrets.leaked, total.secrets.planted);
  total.diagnostics.retentionRate = rate(total.diagnostics.retained, total.diagnostics.planted);
  return total;
}

function percent(value) {
  return (value * 100).toFixed(2) + '%';
}

function formatReport(result) {
  const lines = [
    'Redaction benchmark  seed=' + result.seed + '  runs=' + result.runs + '  requests=' + result.requests,
    'Leak rate:      ' +
      percent(result.secrets.leakRate) +
      '  (' +
      result.secrets.leaked +
      ' of ' +
      result.secrets.planted +
      ' planted secrets readable in a sanitized output)',
    'Retention rate: ' +
      percent(result.diagnostics.retentionRate) +
      '  (' +
      result.diagnostics.retained +
      ' of ' +
      result.diagnostics.planted +
      ' planted diagnostics readable where expected)',
  ];
  const leakTable = (title, table) => {
    const rows = Object.entries(table)
      .filter(([, row]) => row.leaked > 0)
      .sort((a, b) => b[1].leaked - a[1].leaked);
    lines.push('', title + (rows.length ? '' : ' none'));
    for (const [key, row] of rows) lines.push('  ' + key.padEnd(30) + row.leaked + ' / ' + row.planted);
  };
  leakTable('Leaks by secret group:', result.secrets.byGroup);
  leakTable('Leaks by secret kind:', result.secrets.byKind);
  leakTable('Leaks by location:', result.secrets.byLocation);
  const outputs = Object.entries(result.secrets.leaksByOutput).sort((a, b) => b[1] - a[1]);
  lines.push('', 'Leaks by output:' + (outputs.length ? '' : ' none'));
  for (const [key, count] of outputs) lines.push('  ' + key.padEnd(30) + count);
  const lost = Object.entries(result.diagnostics.byKind)
    .filter(([, row]) => row.retained < row.planted)
    .sort((a, b) => b[1].planted - b[1].retained - (a[1].planted - a[1].retained));
  lines.push('', 'Diagnostics not retained:' + (lost.length ? '' : ' none'));
  for (const [key, row] of lost) lines.push('  ' + key.padEnd(30) + (row.planted - row.retained) + ' / ' + row.planted);
  const missing = Object.entries(result.diagnostics.missingByOutput).sort((a, b) => b[1] - a[1]);
  lines.push('', 'Diagnostics missing by output:' + (missing.length ? '' : ' none'));
  for (const [key, count] of missing) lines.push('  ' + key.padEnd(30) + count);
  return lines.join('\n');
}

function parseArguments(argv) {
  const options = { json: false };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === '--json') {
      options.json = true;
      continue;
    }
    const value = argv[index + 1];
    if (value === undefined || !['--seed', '--runs', '--requests', '--engine'].includes(flag)) {
      throw new Error(
        'Usage: redaction-benchmark.js [--seed <text>] [--runs <n>] [--requests <n>] [--engine <dir>] [--json]',
      );
    }
    index += 1;
    if (flag === '--seed') options.seed = value;
    else if (flag === '--engine') options.engine = value;
    else {
      const number = Number(value);
      if (!Number.isInteger(number) || number <= 0) throw new Error(flag + ' needs a positive integer.');
      options[flag.slice(2)] = number;
    }
  }
  if (options.seed === undefined && process.env.REDACTION_BENCHMARK_SEED) {
    options.seed = process.env.REDACTION_BENCHMARK_SEED;
  }
  return options;
}

if (require.main === module) {
  try {
    const options = parseArguments(process.argv.slice(2));
    const result = runBenchmark(options);
    console.log(options.json ? JSON.stringify(result, null, 2) : formatReport(result));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
} else {
  module.exports = { runBenchmark, scoreCorpus, formatReport, parseArguments, loadEngine };
}
