/**
 * The redaction benchmark: a seeded generator that plants secrets and
 * diagnostics, and a judge that reports counts only.
 */

const crypto = require('node:crypto');
const path = require('node:path');
const { generateCorpus, createRng, luhnComplete } = require('../scripts/redaction-corpus.js');
const { runBenchmark, formatReport, parseArguments, loadEngine } = require('../scripts/redaction-benchmark.js');

const ROOT = path.join(__dirname, '..');
const needlesOf = (corpus) => corpus.flatMap((item) => item.secrets.flatMap((secret) => secret.needles));

describe('corpus generator', () => {
  test('the same seed gives the same corpus and another seed a different one', () => {
    const first = generateCorpus({ seed: 'fixed-seed', requests: 30 });
    const again = generateCorpus({ seed: 'fixed-seed', requests: 30 });
    const other = generateCorpus({ seed: 'other-seed', requests: 30 });
    expect(JSON.stringify(again)).toBe(JSON.stringify(first));
    expect(needlesOf(first).length).toBeGreaterThan(20);
    expect(JSON.stringify(needlesOf(other))).not.toBe(JSON.stringify(needlesOf(first)));
  });

  test('every request carries a row, a HAR entry and labelled plants', () => {
    const corpus = generateCorpus({ seed: 'shape-seed', requests: 200 });
    expect(corpus).toHaveLength(200);
    const planted = [];
    for (const item of corpus) {
      expect(item.entry.request.url).toBe(item.row.url);
      expect(item.secrets.length).toBeGreaterThanOrEqual(1);
      const raw = JSON.stringify([item.row, item.entry]);
      for (const secret of item.secrets) {
        expect(secret.needles.length).toBeGreaterThanOrEqual(1);
        for (const needle of secret.needles) expect(needle.length).toBeGreaterThanOrEqual(6);
        const escaped = (needle) => JSON.stringify(needle).slice(1, -1);
        planted.push({
          secret,
          present: secret.needles.some(
            (needle) => raw.includes(escaped(needle)) || raw.includes(encodeURIComponent(needle)),
          ),
        });
      }
      for (const diagnostic of item.diagnostics) {
        expect(typeof diagnostic.kind).toBe('string');
        expect(diagnostic.channels.length).toBeGreaterThanOrEqual(1);
      }
    }
    // A plant the raw capture does not contain could never leak, and would flatter the score.
    expect(planted.filter((plant) => !plant.present).map((plant) => plant.secret.location)).toEqual([]);
    expect(new Set(planted.map((plant) => plant.secret.kind)).size).toBeGreaterThan(20);
    expect(new Set(planted.map((plant) => plant.secret.location)).size).toBeGreaterThan(15);
    expect(new Set(corpus.flatMap((item) => item.diagnostics.map((diagnostic) => diagnostic.kind))).size).toBeGreaterThan(10);
  });

  test('the random source and the card check digit are deterministic', () => {
    const a = createRng('seed');
    const b = createRng('seed');
    expect([a.next(), a.next(), a.next()]).toEqual([b.next(), b.next(), b.next()]);
    expect(createRng('seed-2').next()).not.toBe(createRng('seed').next());
    expect(luhnComplete('411111111111111')).toBe('4111111111111111');
  });
});

describe('judge', () => {
  test('a run is reproducible from its seed and reports counts only', () => {
    const options = { seed: 'judge-seed', runs: 2, requests: 60, engine: ROOT };
    const result = runBenchmark(options);
    expect(runBenchmark(options)).toEqual(result);
    expect(result.seed).toBe('judge-seed');
    expect(result.requests).toBe(120);
    expect(result.secrets.planted).toBeGreaterThan(100);
    expect(result.diagnostics.planted).toBeGreaterThan(100);

    const output = formatReport(result) + JSON.stringify(result);
    for (let run = 0; run < 2; run += 1) {
      for (const needle of needlesOf(generateCorpus({ seed: 'judge-seed#' + run, requests: 60 }))) {
        expect(output).not.toContain(needle);
      }
    }
  });

  test('an engine that redacts nothing scores as leaking and one that removes everything as keeping nothing', () => {
    const engine = loadEngine(ROOT);
    const full = { mode: 'full', confirmed: true };
    const leaky = {
      ...engine,
      sanitizeHar: (har) => har,
      buildClipboardPayload: (action, row, options) => engine.buildClipboardPayload(action, row, { ...options, ...full }),
    };
    const leakyResult = runBenchmark({ seed: 'leaky-seed', runs: 1, requests: 80, engine: leaky });
    expect(leakyResult.secrets.leakRate).toBeGreaterThan(0.9);

    const blank = {
      sanitizeHar: () => ({}),
      buildClipboardPayload: () => ({ ok: true, text: '' }),
      buildCsvPayload: () => ({ ok: true, text: '' }),
    };
    const blankResult = runBenchmark({ seed: 'leaky-seed', runs: 1, requests: 80, engine: blank });
    expect(blankResult.secrets.leaked).toBe(0);
    expect(blankResult.diagnostics.retained).toBe(0);
  });

  test('reads its arguments and rejects malformed ones', () => {
    expect(parseArguments(['--seed', 'abc', '--runs', '3', '--requests', '50', '--json'])).toEqual(
      expect.objectContaining({ seed: 'abc', runs: 3, requests: 50, json: true }),
    );
    for (const argv of [['--runs', '0'], ['--runs', 'x'], ['--requests', '-1'], ['--seed'], ['--unknown', '1']]) {
      expect(() => parseArguments(argv)).toThrow();
    }
  });
});

describe('redaction targets', () => {
  // A fresh seed each run: the engine cannot be tuned to a corpus it has not seen.
  // On failure the message carries the seed, which reproduces the corpus.
  // Text, HTML and XML error bodies are omitted on purpose; the corpus still
  // counts what they carried as not retained, which is why the floor is 83%
  // (40 seeds at this size measured 84.5% to 86.0%).
  test('a fresh corpus leaks under 1% of planted secrets and keeps at least 83% of diagnostics', () => {
    const seed = process.env.REDACTION_BENCHMARK_SEED || crypto.randomBytes(6).toString('hex');
    const result = runBenchmark({ seed, runs: 8, requests: 120, engine: ROOT });
    const report = formatReport(result);
    expect({ report, leakRateUnderOnePercent: result.secrets.leakRate < 0.01 }).toEqual({
      report,
      leakRateUnderOnePercent: true,
    });
    expect({ report, retentionAtLeast83Percent: result.diagnostics.retentionRate >= 0.83 }).toEqual({
      report,
      retentionAtLeast83Percent: true,
    });
  });
});
