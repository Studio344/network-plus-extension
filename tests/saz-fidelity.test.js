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

// Every copy the panel offers for these rows, in its sanitized form.
const sanitizedCopies = (rows) => rows.flatMap((row) =>
  ['summary', 'markdown', 'url', 'requestBody', 'responseBody', 'rawRequest', 'rawResponse', 'curl', 'fetch', 'powershell']
    .map((action) => np.buildClipboardPayload(action, row, { mode: 'sanitized', responseBody: row.responseContent || '' }).text));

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
      ['raw/7_c.txt', new Uint8Array(0)],
      ['raw/7_s.txt', text('HTTP/1.1 204 No Content')],
    ]);
    expect(np.listSazSessionIds(mixed)).toEqual(['2', '7', '10']);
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

  test.each([
    ['c', 'CONNECT api.example.test:443 HTTP/1.1', 'HTTP/1.1'],
    ['c', 'GET https://api.example.test/ HTTP/2', 'HTTP/2'],
    ['c', 'GET https://api.example.test/日本 HTTP/1.0', 'HTTP/1.0'],
    ['c', 'M-SEARCH * http/1.1', 'HTTP/1.1'],
    ['s', 'HTTP/2 204', 'HTTP/2'],
    ['s', 'HTTP/1.1 200 ', 'HTTP/1.1'],
    ['s', 'http/1.1 404 Not Found', 'HTTP/1.1'],
  ])('keep a lone %s half that starts with "%s"', (kind, startLine, protocol) => {
    // An empty value, a tab and text beyond ASCII are valid HTTP. The parser
    // skips the pseudo-header, so nothing of it can show.
    const head = startLine + '\r\n:authority: api.example.test\r\nX-Empty:\r\nX.Note: a\tb é 日本\r\n\r\n';
    const entries = new Map([[`raw/1_${kind}.txt`, strToU8(head)]]);
    expect(np.listSazSessionIds(entries)).toEqual(['1']);
    const row = np.createSazRow(entries, '1', IMPORTED_AT);
    expect(row.protocol).toBe(protocol);
    expect(kind === 'c' ? row.requestHeaders : row.responseHeaders).toEqual([
      { name: 'X-Empty', value: '' }, { name: 'X.Note', value: 'a\tb é 日本' },
    ]);
  });

  test('hold only a lone half to the exact form of HTTP', () => {
    // In a complete session such a line must not fail the whole import.
    const client = strToU8('GET https://api.example.test/a b h2\r\nX-Folded: a\r\n b\r\nno colon\r\n\r\n');
    const server = strToU8('h2 200 OK\r\nServer : odd\nend');
    const entries = new Map([
      ['raw/1_c.txt', client], ['raw/1_s.txt', server], ['raw/2_c.txt', client], ['raw/3_s.txt', server],
    ]);
    expect(np.listSazSessionIds(entries)).toEqual(['1']);
    const row = np.createSazRow(entries, '1', IMPORTED_AT);
    expect([row.method, row.url, row.status]).toEqual(['GET', 'https://api.example.test/a b', 200]);
    expect(row.requestHeaders).toEqual([{ name: 'X-Folded', value: 'a b' }]);
    expect(row.responseHeaders).toEqual([{ name: 'Server', value: 'odd\nend' }]);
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

  test('is not inflated when only the bodies are reread', async () => {
    // A search or a body re-opens the whole archive and needs no times. The
    // header declares one byte (8 bytes before the name), so only inflating
    // this entry can find it oversized.
    const archive = zipSync({ ...session, 'raw/1_m.xml': new Uint8Array(np.MAX_SAZ_ENTRY_BYTES + 1) });
    archive.set([1, 0, 0, 0], Buffer.from(archive).indexOf('raw/1_m.xml') - 8);
    const entries = await np.extractBoundedSazEntries(fflate, archive, { includeMetadata: false });
    expect(Array.from(entries.keys()).sort()).toEqual(['raw/1_c.txt', 'raw/1_s.txt']);
    await expect(np.extractBoundedSazEntries(fflate, archive)).rejects.toThrow('4 MiB');
  });

  test('still counts metadata against the per-entry limit', async () => {
    const archive = zipSync({ ...session, 'raw/1_m.xml': new Uint8Array(np.MAX_SAZ_ENTRY_BYTES + 1) });
    await expect(np.extractBoundedSazEntries(fflate, archive)).rejects.toThrow('4 MiB');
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
    const output = JSON.stringify([har, sanitizedCopies(rows.slice(1, 3))]);
    // The values are there to be redacted, and the diagnostics survive.
    const full = JSON.stringify(np.buildHarLogFromRows(rows));
    for (const secret of Object.values(SECRETS)) {
      expect(full).toContain(secret);
      expect(output).not.toContain(secret);
    }
    expect(output).toContain('upstream_gone');
    expect(output).toContain('/v1/aborted');
  });

  // A short credential has no shape to detect. It stays out of sanitized
  // output only because it sits in the value of its own header, so loose text
  // must not become a method, URL, protocol, status text or header name, or
  // the end of a header that is kept.
  const PASSWORD = 'hunter2pw';
  const REQUEST = 'GET https://api.example.test/ HTTP/1.1';
  const RESPONSE = 'HTTP/1.1 200 OK';
  test.each([
    ['a request without an HTTP version', 'c', 'GET https://api.example.test/cb?code=1 ' + PASSWORD + '\r\n\r\n'],
    ['a request with text after its version', 'c', REQUEST + ' ' + PASSWORD + '\r\n\r\n'],
    ['a request with text after its URL', 'c', 'GET https://api.example.test/ X-Api-User: ' + PASSWORD + ' HTTP/1.1\r\n\r\n'],
    ['a request with a header as its method', 'c', 'X-Api-User:' + PASSWORD + ' https://api.example.test/ HTTP/1.1\r\n\r\n'],
    ['a request with LF line ends', 'c', REQUEST + '\nX-Api-User: ' + PASSWORD + '\n\n'],
    ['a request with LF line ends that ends in a version', 'c', REQUEST + '\nX-Api-User: ' + PASSWORD + '\nVia: HTTP/1.1'],
    ['a request with an LF inside a kept header', 'c', REQUEST + '\r\nX-Request-Id: 7b1e\nX-Api-User: ' + PASSWORD + '\r\n\r\n'],
    ['a request with a CR inside a kept header', 'c', REQUEST + '\r\nX-Request-Id: 7b1e\rX-Api-User: ' + PASSWORD + '\r\n\r\n'],
    ['a request with an LF before a kept value', 'c', REQUEST + '\r\nAccept:\nX-Api-User: ' + PASSWORD + '\r\n\r\n'],
    ['a request with words before a colon', 'c', REQUEST + '\r\nlogin ' + PASSWORD + ' at 10:30\r\n\r\n'],
    ['a request with an LF inside a header name', 'c', REQUEST + '\r\n' + PASSWORD + '\nX-Request-Id: 7b1e\r\n\r\n'],
    ['a response without an HTTP version', 's', PASSWORD + ' 200 OK\r\n\r\n'],
    ['a response with LF line ends', 's', RESPONSE + '\nX-Api-User: ' + PASSWORD + '\n\nbody'],
    ['a response with a vertical tab in its first line', 's', RESPONSE + '\vX-Api-User: ' + PASSWORD + '\r\n\r\nbody'],
    ['a response with an LF inside a kept header', 's', RESPONSE + '\r\nContent-Type: text/plain\nX-Api-User: ' + PASSWORD + '\r\n\r\nbody'],
    ['a response with a header that has no colon', 's', RESPONSE + '\r\nVary: a\r\nX-Api-User\r\n ' + PASSWORD + '\r\n\r\nbody'],
    ['a response with an LF for its blank line', 's', RESPONSE + '\r\nVary: a\r\n\n' + PASSWORD + ': body\r\n\r\n'],
    ['a response with a space in its blank line', 's', RESPONSE + '\r\nVary: a\r\n \r\n' + PASSWORD + ': body\r\n\r\n'],
    ['a response without a blank line', 's', RESPONSE + '\r\nVary: a\r\n' + PASSWORD + ': body'],
  ])('keeps %s out when it has no other half', (_label, kind, text) => {
    const entries = new Map([[`raw/1_${kind}.txt`, strToU8(text)], ['raw/2_c.txt', strToU8(REQUEST + '\r\n\r\n')]]);
    // The other half is missing first, then present as a file of zero bytes.
    for (const other of [undefined, new Uint8Array(0)]) {
      if (other) entries.set(`raw/1_${kind === 'c' ? 's' : 'c'}.txt`, other);
      const rows = np.listSazSessionIds(entries).map((id) => np.createSazRow(entries, id, IMPORTED_AT));
      const output = JSON.stringify([np.sanitizeHar(np.buildHarLogFromRows(rows)), sanitizedCopies(rows)]);
      expect(output.toLowerCase()).not.toContain(PASSWORD);
      // Only its own session is skipped.
      expect(rows.map((row) => row.url)).toEqual(['https://api.example.test/']);
    }
  });

  test('keeps a lone half out when text stands anywhere in its HTTP version', () => {
    // Sanitized output copies the version as it is.
    for (const version of ['HTTP/1.1', 'HTTP/2']) {
      for (let at = 0; at <= version.length; at += 1) {
        for (const text of [PASSWORD, PASSWORD + ':', 'letmein', '48213377']) {
          const changed = version.slice(0, at) + text + version.slice(at);
          const entries = new Map([
            ['raw/1_c.txt', strToU8('GET https://api.example.test/ ' + changed + '\r\n\r\n')],
            ['raw/2_s.txt', strToU8(changed + ' 200 OK\r\n\r\n')],
          ]);
          expect([changed, np.listSazSessionIds(entries)]).toEqual([changed, []]);
        }
      }
    }
  });
});
