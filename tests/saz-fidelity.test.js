'use strict';
/** Fiddler SAZ: recorded times, one-sided sessions, and what must stay out. */

const fflate = require('../vendor/fflate');
const np = require('../panel.js');
const { FLAGS, SECRETS, UNSET, buildSaz, buildSazFiles, sessionXml } = require('./helpers/saz-fixture');

const { strToU8, zipSync } = fflate;
const IMPORTED_AT = '2027-01-01T00:00:00.000Z';
const NO_RESPONSE = 'The SAZ capture has no response for this request.';
const NO_PHASES = { blocked: -1, dns: -1, connect: -1, ssl: -1, send: -1, wait: -1, receive: -1 };

const parseTimers = (timers) => np.parseSazSessionTimers(strToU8(sessionXml(1, timers)));

async function readRows() {
  const entries = await np.extractBoundedSazEntries(fflate, buildSaz());
  return [1, 2, 3, 4].map((id) => np.createSazRow(entries, id, IMPORTED_AT));
}

describe('Fiddler session timers', () => {
  test('restore the start, duration and HAR phases to the recorded tick', async () => {
    const [row] = await readRows();
    expect(row.startedDateTime).toBe('2026-12-24T01:00:00.123Z');
    expect(row.duration).toBe(250);
    expect(row.timings).toEqual({ blocked: -1, dns: 12, connect: 75, ssl: 45, send: 0.5, wait: 120, receive: 30 });
    expect(row._overviewUnknownStart).toBeUndefined();
    expect(row._overviewUnknownDuration).toBeUndefined();
    // HAR's connect contains the handshake; the table splits it back out.
    const plan = np.planTimingTable(row.timings, row.duration);
    expect(plan.rows.find((entry) => entry.phase === 'connect').duration).toBe(30);
    expect(plan.unaccounted).toBeCloseTo(12.5, 6);
  });

  test('keep the import time and mark both values unknown without metadata', async () => {
    const row = (await readRows())[3];
    expect(row.startedDateTime).toBe(IMPORTED_AT);
    expect(row.duration).toBe(0);
    expect(row._overviewUnknownStart).toBe(true);
    expect(row._overviewUnknownDuration).toBe(true);
    expect(row.timings).toEqual(NO_PHASES);
  });

  test.each([
    ['unset', UNSET],
    ['unset with an offset', '0001-01-01T00:00:00.0000000-06:00'],
    ['without an offset', '2026-12-24T10:00:00.0000000'],
    ['not a date', 'soon'],
    ['out of range', '2026-13-45T99:00:00Z'],
  ])('read a timer that is %s as unknown', (_label, value) => {
    expect(parseTimers({ ClientBeginRequest: value, ClientDoneResponse: '2026-12-24T10:00:01Z' })).toEqual(
      expect.objectContaining({ startedDateTime: '', duration: -1 }),
    );
  });

  test('do not turn a clock set back or a malformed count into a time', () => {
    const timers = parseTimers({
      ClientBeginRequest: '2026-12-24T10:00:05Z',
      ClientDoneResponse: '2026-12-24T10:00:04Z',
      DNSTime: '-3',
      TCPConnectTime: '1e3',
      HTTPSHandshakeTime: '',
    });
    expect(timers).toEqual({ startedDateTime: '2026-12-24T10:00:05.000Z', duration: -1, timings: NO_PHASES });
  });

  test.each([
    ['missing', undefined],
    ['empty', new Uint8Array(0)],
    ['without timers', strToU8('<Session SID="1" />')],
    ['truncated', strToU8('<Session><SessionTimers ClientBeginRequest="2026-12-24T10:00:00Z"')],
    ['binary', new Uint8Array([0xff, 0xfe, 0, 1, 2])],
  ])('treat metadata that is %s as no times', (_label, bytes) => {
    expect(np.parseSazSessionTimers(bytes)).toEqual({ startedDateTime: '', duration: -1, timings: NO_PHASES });
  });

  test.each([
    ['one long name', '<SessionTimers ' + 'a'.repeat(4 * 1024 * 1024 - 32) + '>'],
    ['repeated openings', '<SessionTimers '.repeat(270000)],
    ['repeated names', '<SessionTimers ' + 'a '.repeat(2000000) + '>'],
  ])('parse hostile metadata of %s without stalling', (_label, xml) => {
    const started = performance.now();
    expect(np.parseSazSessionTimers(strToU8(xml)).duration).toBe(-1);
    // Quadratic matching takes minutes here; linear matching, milliseconds.
    expect(performance.now() - started).toBeLessThan(2000);
  });

  test('keep a session without a start off the Waterfall axis', async () => {
    const rows = await readRows();
    const range = np.computeWaterfallRange(rows);
    expect([range.start, range.end]).toEqual([
      Date.parse('2026-12-24T01:00:00.123Z'), Date.parse('2026-12-24T01:00:02.040Z'),
    ]);
    expect(np.computeWaterfallBar(rows[0], range).widthPct).toBeCloseTo((250 / 1917) * 100, 6);
    expect(np.computeWaterfallBar(rows[3], range)).toBeNull();
    expect(np.computeWaterfallBar(rows[3], { start: 0, end: Date.parse(IMPORTED_AT) })).toBeNull();
  });

  test('survive a full HAR export and import', async () => {
    const [row] = await readRows();
    const entry = np.buildHarLogFromRows([row]).log.entries[0];
    const again = np.buildRowFromRequest(np.normalizeHarEntry(entry), 1);
    expect([again.startedDateTime, again.duration, again.timings]).toEqual([
      row.startedDateTime, row.duration, row.timings,
    ]);
  });
});

describe('one-sided SAZ sessions', () => {
  test('keep a request whose response was never recorded', async () => {
    const row = (await readRows())[1];
    expect([row.method, row.status, row.protocol]).toEqual(['POST', '', 'HTTP/1.1']);
    expect(row.url).toContain('/v1/aborted');
    expect(row.requestPostData.text).toContain('"item":7');
    expect([row.responseBodySize, row.responseContentSize, row.size]).toEqual([-1, -1, 0]);
    expect([row.responseContent, row.responseContentState, row.responseContentReason]).toEqual([
      null, 'unavailable', NO_RESPONSE,
    ]);
    // It started and was sent, but no end was recorded.
    expect(row.startedDateTime).toBe('2026-12-24T01:00:01.000Z');
    expect(row.timings.send).toBe(2);
    expect(row.timings.wait).toBe(-1);
    expect(row._overviewUnknownDuration).toBe(true);
    await expect(np.cacheResponseContent(row)).rejects.toThrow(NO_RESPONSE);
  });

  test('keep a response whose request is missing without inventing one', async () => {
    const row = (await readRows())[2];
    expect([row.method, row.url, row.status, row.statusText]).toEqual(['', '', 502, 'Bad Gateway']);
    expect([row.requestHeaders, row.requestPostData, row.requestBodySize]).toEqual([[], null, -1]);
    expect(row.responseContent).toContain('upstream_gone');
    expect(row.duration).toBe(40);
  });

  test('list every session with a readable half, in capture order', async () => {
    const entries = await np.extractBoundedSazEntries(fflate, buildSaz());
    expect(np.listSazSessionIds(entries)).toEqual(['1', '2', '3', '4']);
    const text = (value) => strToU8(value + '\r\n\r\n');
    const mixed = new Map([
      ['raw/10_c.txt', text('GET https://example.test/ HTTP/1.1')],
      ['raw/2_s.txt', text('HTTP/1.1 200 OK')],
      ['raw/3_c.txt', text('GET')],
      ['raw/4_s.txt', text('not a response')],
      ['raw/5_c.txt', text('GET')],
      ['raw/5_s.txt', new Uint8Array(0)],
      ['raw/6_m.xml', strToU8('<Session />')],
    ]);
    expect(np.listSazSessionIds(mixed)).toEqual(['2', '10']);
    // A complete session with a malformed half stays listed, and fails.
    const broken = new Map([['raw/1_c.txt', text('GET')], ['raw/1_s.txt', text('HTTP/1.1 200 OK')]]);
    expect(np.listSazSessionIds(broken)).toEqual(['1']);
    expect(() => np.createSazRow(broken, '1', IMPORTED_AT)).toThrow('SAZ request start line is invalid.');
  });

  test('reject a session with neither half and a malformed half', () => {
    const valid = strToU8('GET https://example.test/ HTTP/1.1\r\n\r\n');
    expect(() => np.createSazHarEntry(new Uint8Array(0), undefined, IMPORTED_AT)).toThrow('SAZ HTTP payload is invalid.');
    expect(() => np.createSazHarEntry(valid, strToU8('nope\r\n\r\n'), IMPORTED_AT)).toThrow('SAZ response start line is invalid.');
    expect(() => np.createSazHarEntry(strToU8('nope\r\n\r\n'), undefined, IMPORTED_AT)).toThrow('SAZ request start line is invalid.');
  });

  test('translate the missing-response reason only for display', () => {
    np.applyLanguage('ja');
    try {
      expect(np.localizeBodyReason(NO_RESPONSE)).toBe('この SAZ には、このリクエストに対するレスポンスが記録されていません。');
    } finally {
      np.applyLanguage('en');
    }
  });
});

describe('damaged SAZ metadata', () => {
  const files = buildSazFiles();
  const session = { 'raw/1_c.txt': files['raw/1_c.txt'], 'raw/1_s.txt': files['raw/1_s.txt'] };
  // The metadata is the last local entry, so its bytes sit just before the
  // central directory that starts with PK\x01\x02.
  const withMetadata = (change) => {
    const archive = zipSync({ ...session, 'raw/1_m.xml': files['raw/1_m.xml'] });
    const name = Buffer.from(archive).indexOf('raw/1_m.xml');
    change(archive, name);
    return archive;
  };

  test('leaves the session untimed instead of failing the import', async () => {
    const archive = withMetadata((bytes, name) => bytes.fill(0xff, name + 11, name + 60));
    const entries = await np.extractBoundedSazEntries(fflate, archive);
    expect(Array.from(entries.keys()).sort()).toEqual(['raw/1_c.txt', 'raw/1_s.txt']);
    expect(np.createSazRow(entries, 1, IMPORTED_AT)._overviewUnknownStart).toBe(true);
  });

  test('settles once when the damage is reported long before the entry ends', async () => {
    // Incompressible metadata spans many 16 KiB source chunks, and payloads
    // follow it, so extraction has to carry on after the first error.
    let seed = 1;
    const noise = Uint8Array.from({ length: 200000 }, () => {
      seed = (seed * 48271) % 2147483647;
      return seed & 0xff;
    });
    const archive = zipSync({ 'raw/1_m.xml': noise, ...session }, { level: 6 });
    const name = Buffer.from(archive).indexOf('raw/1_m.xml');
    archive.fill(0xff, name + 11, name + 60);
    const entries = await np.extractBoundedSazEntries(fflate, archive);
    expect(Array.from(entries.keys()).sort()).toEqual(['raw/1_c.txt', 'raw/1_s.txt']);
  });

  test('ignores an unsupported compression method on metadata only', async () => {
    // The method field is 22 bytes before the name in a local header.
    const archive = withMetadata((bytes, name) => { bytes[name - 22] = 99; });
    expect(Array.from((await np.extractBoundedSazEntries(fflate, archive)).keys()).sort()).toEqual(['raw/1_c.txt', 'raw/1_s.txt']);
    const payload = zipSync(session);
    payload[Buffer.from(payload).indexOf('raw/1_c.txt') - 22] = 99;
    await expect(np.extractBoundedSazEntries(fflate, payload)).rejects.toThrow('unsupported compression');
  });

  test('still counts metadata against the per-entry limit', async () => {
    const archive = zipSync({ ...session, 'raw/1_m.xml': new Uint8Array(np.MAX_SAZ_ENTRY_BYTES + 1) });
    await expect(np.extractBoundedSazEntries(fflate, archive)).rejects.toThrow('4 MiB');
  });

  test('counts metadata that hides its size, even after dropping it', async () => {
    // The streaming writer puts the size after the data, so only the inflated
    // bytes can show that the file is too large.
    const pack = (size) => {
      const parts = [];
      const zip = new fflate.Zip((error, chunk) => {
        if (error) throw error;
        parts.push(chunk);
      });
      for (const [name, bytes] of [['raw/1_m.xml', new Uint8Array(size)], ...Object.entries(session)]) {
        const file = new fflate.ZipDeflate(name);
        zip.add(file);
        file.push(bytes, true);
      }
      zip.end();
      return new Uint8Array(Buffer.concat(parts));
    };
    // 32 MiB of zeros takes more than one 16 KiB source chunk.
    await expect(np.extractBoundedSazEntries(fflate, pack(32 * 1024 * 1024))).rejects.toThrow('4 MiB');
    const entries = await np.extractBoundedSazEntries(fflate, pack(1024 * 1024));
    expect(Array.from(entries.keys()).sort()).toEqual(['raw/1_c.txt', 'raw/1_s.txt']);
  });
});

describe('SAZ redaction', () => {
  test('never carries session flags into a row, the mirror or a full export', async () => {
    const rows = await readRows();
    const carried = JSON.stringify([rows, rows.map(np.serializeRowForMirror), np.buildHarLogFromRows(rows)]);
    expect(carried).toContain('/v1/complete');
    for (const [name, value] of Object.entries(FLAGS)) {
      expect(carried).not.toContain(name);
      expect(carried).not.toContain(value);
    }
  });

  test('sanitizes one-sided sessions like any other in HAR and copies', async () => {
    const rows = await readRows();
    const har = np.sanitizeHar(np.buildHarLogFromRows(rows));
    expect(har.log._networkPlus.failedClosed).toBe(false);
    expect(har.log.entries).toHaveLength(4);
    expect(har.log.entries[0].timings.wait).toBe(120);
    const copies = rows.slice(1, 3).flatMap((row) =>
      ['summary', 'markdown', 'url', 'requestBody', 'responseBody', 'rawRequest', 'rawResponse', 'curl', 'fetch', 'powershell']
        .map((action) => np.buildClipboardPayload(action, row, { mode: 'sanitized', responseBody: row.responseContent || '' }).text));
    const output = JSON.stringify([har, copies]);
    // The values are there to be redacted, and the diagnostics survive.
    const full = JSON.stringify(np.buildHarLogFromRows(rows));
    for (const secret of Object.values(SECRETS)) {
      expect(full).toContain(secret);
      expect(output).not.toContain(secret);
    }
    expect(output).toContain('upstream_gone');
    expect(output).toContain('/v1/aborted');
  });
});
