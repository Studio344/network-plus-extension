/**
 * The large-capture benchmark: its synthetic capture, arguments and report.
 * The timings themselves are measured by hand, not asserted here.
 */

const path = require('node:path');
const { buildEntry, formatReport, parseArguments, NEEDLE, NEEDLE_EVERY } = require('../scripts/capture-benchmark.js');

describe('capture benchmark', () => {
  test('entries are reproducible, have the requested size and plant the needle at a fixed interval', () => {
    for (const bytes of [1000, 100000]) {
      const text = buildEntry(NEEDLE_EVERY, bytes);
      expect(buildEntry(NEEDLE_EVERY, bytes)).toBe(text);
      expect(Math.abs(text.length - bytes)).toBeLessThan(20);
      expect(JSON.parse(text).response.content.text).toContain(NEEDLE);
      expect(buildEntry(NEEDLE_EVERY + 1, bytes)).not.toContain(NEEDLE);
    }
  });

  test('arguments fall back to defaults and reject what cannot be measured', () => {
    expect(parseArguments([])).toMatchObject({ entries: 100000, 'entry-bytes': 1000, timeout: 120, json: false });
    expect(parseArguments(['--entries', '20', '--panel', 'other', '--json'])).toMatchObject({
      entries: 20,
      panel: path.resolve('other'),
      json: true,
    });
    for (const bad of [['--entries', '0'], ['--entries', '1.5'], ['--entries'], ['--unknown', '1'], ['entries', '1']]) {
      expect(() => parseArguments(bad)).toThrow();
    }
  });

  test('a failed import is reported with the steps that ran', () => {
    const report = formatReport({
      panel: '.',
      entries: 50000,
      fileBytes: 1048576,
      heapBeforeBytes: 1048576,
      steps: { import: { ms: 12.3, longestBlockMs: 4, status: 'Import failed' } },
      failed: 'import: Import failed',
    });
    expect(report).toContain('entries=50,000  file=1 MiB');
    expect(report).toContain('Import:  12 ms  longest block 4 ms');
    expect(report).toContain('FAILED:  import: Import failed');
    expect(report).not.toContain('Search:');
  });
});
