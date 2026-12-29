/**
 * The large-capture benchmark: its synthetic capture, arguments and report.
 * The timings themselves are measured by hand, not asserted here.
 */

const path = require('node:path');
const {
  buildEntry,
  formatReport,
  parseArguments,
  summarizeProfile,
  NEEDLE,
  NEEDLE_EVERY,
} = require('../scripts/capture-benchmark.js');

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
    expect(parseArguments([])).toMatchObject({
      entries: 100000,
      'entry-bytes': 1000,
      timeout: 120,
      json: false,
      profile: '',
    });
    expect(parseArguments(['--profile', 'import', '--entries', '20'])).toMatchObject({
      profile: 'import',
      entries: 20,
    });
    expect(parseArguments(['--entries', '20', '--panel', 'other', '--json'])).toMatchObject({
      entries: 20,
      panel: path.resolve('other'),
      json: true,
    });
    for (const bad of [
      ['--entries', '0'],
      ['--entries', '1.5'],
      ['--entries'],
      ['--unknown', '1'],
      ['entries', '1'],
      ['--profile'],
      ['--profile', 'dom'],
      ['--profile', '3'],
    ]) {
      expect(() => parseArguments(bad)).toThrow();
    }
  });

  test('a profile is summed by function over its call sites, without idle time', () => {
    const frame = (functionName, url = 'file:///work/panel.js', lineNumber = 9) => ({ functionName, url, lineNumber });
    const summary = summarizeProfile(
      {
        nodes: [
          { id: 1, callFrame: frame('(root)', '', -1) },
          { id: 2, callFrame: frame('(idle)', '', -1) },
          { id: 3, callFrame: frame('consume') },
          { id: 4, callFrame: frame('consume') },
          { id: 5, callFrame: frame('', 'file:///work/panel.js', 41) },
          { id: 6, callFrame: frame('(garbage collector)', '', -1) },
        ],
        samples: [1, 2, 3, 4, 5, 6, 3],
        timeDeltas: [500, 9000, 1000, 2000, 250, 4000, -50],
      },
      2,
    );
    expect(summary.totalMs).toBeCloseTo(7.25);
    expect(summary.functions).toEqual([
      { name: '(garbage collector)', selfMs: 4 },
      { name: 'consume panel.js:10', selfMs: 3 },
    ]);
    expect(summarizeProfile({ nodes: [], samples: [], timeDeltas: [] })).toEqual({ totalMs: 0, functions: [] });
  });

  test('a profiled step is listed under the timings', () => {
    const report = formatReport({
      panel: '.',
      entries: 1000,
      fileBytes: 1048576,
      steps: {},
      profile: {
        step: 'import',
        file: 'artifacts/capture-benchmark/capture-1000x1000-import.cpuprofile',
        totalMs: 1200.4,
        functions: [{ name: 'consume panel.js:10', selfMs: 210.2 }],
      },
    });
    expect(report).toContain(
      'Profile: import, 1200 ms of script (artifacts/capture-benchmark/capture-1000x1000-import.cpuprofile)',
    );
    expect(report).toContain('    210 ms  consume panel.js:10');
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
