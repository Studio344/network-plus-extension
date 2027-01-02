'use strict';
/** Fiddler SAZ: recorded times, one-sided sessions, and what must stay out. */

const fflate = require('../vendor/fflate');
const np = require('../panel.js');
const { FLAGS, SECRETS, UNSET, buildSaz, buildSazFiles, chunked, message, sessionXml } = require('./helpers/saz-fixture');

const { deflateSync, gzipSync, strToU8, zipSync, zlibSync } = fflate;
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

describe('SAZ body codings', () => {
  const REQUEST = ['GET https://api.example.test/v1/body HTTP/1.1', 'Host: api.example.test'];
  const TEXT = JSON.stringify({ rows: Array.from({ length: 200 }, (_unused, index) => 'row-' + index), note: '日本語' });
  const PLAIN = strToU8(TEXT);
  const JSON_TYPE = 'Content-Type: application/json';
  const GZIP = 'Content-Encoding: gzip';
  const CHUNKED = 'Transfer-Encoding: chunked';
  const decoder = (remaining = np.MAX_SAZ_TOTAL_DECODED_BODY_BYTES) => ({ fflate, remaining });
  const readEntry = (headers, body, options = decoder()) =>
    np.createSazHarEntry(message(REQUEST), message(['HTTP/1.1 200 OK', ...headers], body), IMPORTED_AT, undefined, options);
  const read = (...args) => readEntry(...args).response;
  const storedBytes = (response) => Array.from(np.base64ToBytes(response.content.text));
  // Bytes no charset reads as text.
  const BINARY = Uint8Array.from({ length: 600 }, (_unused, index) => [0x89, 0x50, 0x4e, 0x47, 0, 0xff, 0x1a][index % 7]);

  test.each([
    ['chunks', [CHUNKED], (body) => chunked(body, 7), false],
    ['chunks with extensions and a trailer', [CHUNKED], (body) => chunked(body, 100, ';name=value', 'Expires: never\r\n'), false],
    ['gzip', [GZIP], gzipSync, true],
    ['x-gzip in capitals', ['Content-Encoding: X-GZIP'], gzipSync, true],
    ['zlib deflate', ['Content-Encoding: deflate'], zlibSync, true],
    ['bare deflate', ['Content-Encoding: deflate'], deflateSync, true],
    ['gzip inside chunks', [CHUNKED, GZIP], (body) => chunked(gzipSync(body), 64), true],
    ['two codings', ['Content-Encoding: deflate, gzip'], (body) => gzipSync(zlibSync(body)), true],
    ['two coding headers', ['Content-Encoding: deflate', GZIP], (body) => gzipSync(zlibSync(body)), true],
    ['identity', ['Content-Encoding: identity', 'Transfer-Encoding: identity'], (body) => body, false],
    // Shorter than one 4 KiB piece, and longer than several.
    ['gzip members one after another', [GZIP], (body) =>
      new Uint8Array([...gzipSync(body.subarray(0, 9)), ...gzipSync(body.subarray(9, 1200)), ...gzipSync(body.subarray(1200))]), true],
  ])('read a body stored as %s', (_label, headers, encode, inflated) => {
    const stored = encode(PLAIN);
    const response = read([JSON_TYPE, ...headers], stored);
    expect(response.content.text).toBe(TEXT);
    expect(response.content.encoding).toBeUndefined();
    // The transfer size is what was stored; the content size, what it holds.
    expect([response.bodySize, response.content.size]).toEqual([stored.length, PLAIN.length]);
    expect(response.content.compression).toBe(inflated ? PLAIN.length - stored.length : undefined);
  });

  test('carry both sizes into the row and through a HAR export and import', () => {
    const stored = chunked(gzipSync(PLAIN), 64);
    const row = np.buildRowFromRequest(readEntry([JSON_TYPE, CHUNKED, GZIP], stored), 1);
    expect([row.size, row.responseBodySize, row.responseContentSize, row.responseCompression]).toEqual([
      stored.length, stored.length, PLAIN.length, PLAIN.length - stored.length,
    ]);
    expect([row.responseContent, row.responseContentEncoding]).toEqual([TEXT, '']);
    const exported = np.buildHarLogFromRows([row]).log.entries[0];
    expect(exported.response.bodySize).toBe(stored.length);
    expect(exported.response.content).toEqual(expect.objectContaining({
      size: PLAIN.length, compression: PLAIN.length - stored.length, text: TEXT,
    }));
    const again = np.buildRowFromRequest(np.normalizeHarEntry(exported), 2);
    expect([again.size, again.responseContentSize, again.responseContent]).toEqual([stored.length, PLAIN.length, TEXT]);
  });

  test('decode a compressed, chunked request body and keep its stored size', () => {
    const stored = chunked(gzipSync(PLAIN), 50);
    const { request } = np.createSazHarEntry(
      message(['POST https://api.example.test/v1/upload HTTP/1.1', JSON_TYPE, CHUNKED, GZIP], stored),
      message(['HTTP/1.1 204 No Content']), IMPORTED_AT, undefined, decoder(),
    );
    expect(request.postData).toEqual({ mimeType: 'application/json', text: TEXT });
    expect(request.bodySize).toBe(stored.length);
  });

  test.each([
    ['a coding fflate cannot read', ['Content-Encoding: br'], () => BINARY, decoder()],
    ['a cut-off gzip stream', [GZIP], () => gzipSync(PLAIN).subarray(0, 40), decoder()],
    ['gzip with a damaged block', [GZIP], () => gzipSync(PLAIN).fill(0xff, 12, 40), decoder()],
    ['gzip under a mislabeled outer coding', ['Content-Encoding: gzip, br'], () => gzipSync(PLAIN), decoder()],
    ['gzip and no codec', [GZIP], () => gzipSync(PLAIN), null],
    ['gzip and no codec in the decoder', [GZIP], () => gzipSync(PLAIN), {}],
    ['gzip followed by something else', [GZIP], () => new Uint8Array([...gzipSync(PLAIN), ...strToU8('trailing text')]), decoder()],
    // Readable as text, but still under a coding that was not undone.
    ['short text under an unread coding', ['Content-Encoding: zstd'], () => strToU8('plain enough'), decoder()],
  ])('keep the stored bytes of %s', (_label, headers, encode, options) => {
    const stored = encode();
    const response = read([JSON_TYPE, ...headers], stored, options);
    expect(response.content.encoding).toBe('base64');
    expect(storedBytes(response)).toEqual(Array.from(stored));
    expect([response.bodySize, response.content.size, response.content.compression]).toEqual([
      stored.length, stored.length, undefined,
    ]);
  });

  test.each([
    ['is not chunked', TEXT],
    ['stops inside a chunk', '1f4\r\n' + TEXT.slice(0, 80)],
    ['has no last chunk', '5\r\nhello\r\n'],
    ['has an overlong size', '000000005\r\nhello\r\n0\r\n\r\n'],
    ['has a chunk without its line end', '5\r\nhelloXX0\r\n\r\n'],
    ['only starts like a last chunk', '0\r\nnot chunked at all'],
    ['goes on after the last chunk', '5\r\nhello\r\n0\r\n\r\nmore'],
  ])('leave a body that claims chunks but %s as it is', (_label, text) => {
    const response = read([JSON_TYPE, CHUNKED], strToU8(text));
    expect(response.content.text).toBe(text);
    expect([response.bodySize, response.content.size]).toEqual([strToU8(text).length, strToU8(text).length]);
  });

  test('still inflate a body whose chunks cannot be read', () => {
    const stored = gzipSync(PLAIN);
    expect(read([JSON_TYPE, CHUNKED, GZIP], stored).content.text).toBe(TEXT);
  });

  test('hold an empty body under any coding', () => {
    const response = read([JSON_TYPE, CHUNKED, GZIP], new Uint8Array(0));
    expect(response.content).toEqual({ size: 0, mimeType: 'application/json', text: '' });
    expect(response.bodySize).toBe(0);
  });

  test('keep bytes that are not text as bytes', () => {
    const response = read(['Content-Type: image/png'], BINARY);
    expect(response.content).toEqual(expect.objectContaining({ size: BINARY.length, mimeType: 'image/png', encoding: 'base64' }));
    expect(storedBytes(response)).toEqual(Array.from(BINARY));
    const compressed = read(['Content-Type: application/octet-stream', GZIP], gzipSync(BINARY));
    expect(compressed.content.encoding).toBe('base64');
    expect(storedBytes(compressed)).toEqual(Array.from(BINARY));
    const row = np.buildRowFromRequest(readEntry(['Content-Type: image/png'], BINARY), 1);
    expect([row.responseContentEncoding, row.responseContentSize, row.size]).toEqual(['base64', BINARY.length, BINARY.length]);
    // A sanitized export holds no base64; a full one holds the same bytes.
    const full = np.buildHarLogFromRows([row]).log.entries[0].response.content;
    expect([full.encoding, full.text]).toEqual(['base64', response.content.text]);
    expect(JSON.stringify(np.sanitizeHar(np.buildHarLogFromRows([row])))).not.toContain(response.content.text);
  });

  test('count bytes, not re-encoded characters, and read a byte order mark', () => {
    // こんにちは in Shift_JIS is 10 bytes; in UTF-8 it would be 15.
    const shiftJis = Uint8Array.from([0x82, 0xb1, 0x82, 0xf1, 0x82, 0xc9, 0x82, 0xbf, 0x82, 0xcd]);
    const japanese = read(['Content-Type: text/plain; charset=Shift_JIS'], shiftJis);
    expect([japanese.content.text, japanese.bodySize, japanese.content.size]).toEqual(['こんにちは', 10, 10]);
    const utf16 = (littleEndian) => {
      const bytes = new Uint8Array(2 + TEXT.length * 2);
      const view = new DataView(bytes.buffer);
      view.setUint16(0, 0xfeff, littleEndian);
      for (let index = 0; index < TEXT.length; index++) view.setUint16(2 + index * 2, TEXT.charCodeAt(index), littleEndian);
      return bytes;
    };
    for (const littleEndian of [true, false]) {
      const response = read([JSON_TYPE], utf16(littleEndian));
      expect([response.content.text, response.content.encoding]).toEqual([TEXT, undefined]);
      expect(read([JSON_TYPE, GZIP], gzipSync(utf16(littleEndian))).content.text).toBe(TEXT);
    }
    // A declared charset is not overruled by the first two bytes.
    const latin1 = read(['Content-Type: text/plain; charset=iso-8859-1'], Uint8Array.from([0xff, 0xfe, 0x41, 0x42]));
    expect(latin1.content.text).toBe('ÿþAB');
  });

  test('bound what one body and one import may inflate', () => {
    const limit = np.MAX_SAZ_DECODED_BODY_BYTES;
    const spaces = (length) => gzipSync(new Uint8Array(length).fill(0x20));
    const atLimit = read(['Content-Type: text/plain', GZIP], spaces(limit));
    expect([atLimit.content.size, atLimit.content.encoding, atLimit.content.text.length]).toEqual([limit, undefined, limit]);
    const stored = spaces(limit + 1);
    const over = read(['Content-Type: text/plain', GZIP], stored);
    expect(over.content.encoding).toBe('base64');
    expect(storedBytes(over)).toEqual(Array.from(stored));

    // One import shares a budget: what no longer fits stays as stored.
    const shared = decoder(PLAIN.length + 20);
    expect(read([JSON_TYPE, GZIP], gzipSync(PLAIN), shared).content.text).toBe(TEXT);
    expect(shared.remaining).toBe(20);
    expect(read([JSON_TYPE, GZIP], gzipSync(strToU8('0123456789')), shared).content.text).toBe('0123456789');
    expect(shared.remaining).toBe(10);
    // An attempt that fails is paid for as well, so failing is not free.
    expect(read([JSON_TYPE, GZIP], gzipSync(PLAIN), shared).content.encoding).toBe('base64');
    expect(shared.remaining).toBe(0);
    expect(read([JSON_TYPE, GZIP], gzipSync(strToU8('0123456789')), shared).content.encoding).toBe('base64');
    // Rereading one body has no shared budget, only the limit of a body.
    expect(read([JSON_TYPE, GZIP], gzipSync(PLAIN), { fflate }).content.text).toBe(TEXT);
  });

  test('stop a decompression bomb before it is inflated, and inflate no more once the budget is spent', () => {
    const bomb = gzipSync(new Uint8Array(48 * 1024 * 1024));
    expect(bomb.length).toBeLessThan(64 * 1024);
    const work = { pushed: 0, produced: 0 };
    class CountingGunzip extends fflate.Gunzip {
      constructor(ondata) {
        super((chunk, final) => {
          work.produced += chunk.length;
          ondata(chunk, final);
        });
      }

      push(chunk, final) {
        work.pushed += chunk.length;
        super.push(chunk, final);
      }
    }
    const shared = { fflate: { ...fflate, Gunzip: CountingGunzip }, remaining: 1024 };
    const response = read(['Content-Type: text/plain', GZIP], bomb, shared);
    expect(storedBytes(response)).toEqual(Array.from(bomb));
    // One 4 KiB piece went in, and far less than the 48 MiB came out.
    expect(work.pushed).toBe(4096);
    expect(work.produced).toBeGreaterThan(1024);
    expect(work.produced).toBeLessThan(8 * 1024 * 1024);
    expect(shared.remaining).toBe(0);
    read(['Content-Type: text/plain', GZIP], bomb, shared);
    expect(work.pushed).toBe(4096);
  });

  test('do not hide an error that is not about the data', () => {
    class BrokenGunzip {
      constructor() {
        throw new TypeError('codec is broken');
      }
    }
    expect(() => read([JSON_TYPE, GZIP], gzipSync(PLAIN), { fflate: { Gunzip: BrokenGunzip } })).toThrow('codec is broken');
  });

  test('import an archive of coded bodies without failing on the damaged one', async () => {
    const session = (id, headers, body) => ({
      [`raw/${id}_c.txt`]: message([`GET https://api.example.test/v1/item/${id} HTTP/1.1`, 'Host: api.example.test']),
      [`raw/${id}_s.txt`]: message(['HTTP/1.1 200 OK', ...headers], body),
    });
    const archive = zipSync({
      ...session(1, [JSON_TYPE, CHUNKED, GZIP], chunked(gzipSync(PLAIN), 64)),
      ...session(2, [JSON_TYPE, GZIP], gzipSync(PLAIN).subarray(0, 40)),
      ...session(3, ['Content-Type: image/png'], BINARY),
    });
    const entries = await np.extractBoundedSazEntries(fflate, archive);
    const shared = decoder();
    const rows = np.listSazSessionIds(entries).map((id) => np.createSazRow(entries, id, IMPORTED_AT, shared));
    expect(rows.map((row) => [row.status, row.responseContentEncoding, row.responseContentSize])).toEqual([
      [200, '', PLAIN.length], [200, 'base64', 40], [200, 'base64', BINARY.length],
    ]);
    expect(rows[0].responseContent).toBe(TEXT);
    expect(shared.remaining).toBe(np.MAX_SAZ_TOTAL_DECODED_BODY_BYTES - PLAIN.length);
  });
});

describe('SAZ messages at the edges of the format', () => {
  const REQUEST = message(['GET https://api.example.test/v1/edge HTTP/1.1', 'Host: api.example.test']);
  const OK = message(['HTTP/1.1 200 OK']);
  const entryOf = (client, server) => np.createSazHarEntry(client, server, IMPORTED_AT, undefined, { fflate });
  const readResponse = (lines, body) => entryOf(REQUEST, message(['HTTP/1.1 200 OK', ...lines], body)).response;
  const concat = (...parts) => new Uint8Array(Buffer.concat(parts));

  test.each([
    ['a space', 'text/html ; charset=utf-8'],
    ['a tab', 'text/html\t;charset=utf-8'],
  ])('name the media type without %s before its parameters', (_label, value) => {
    const response = readResponse(['Content-Type: ' + value], strToU8('<p>ok</p>'));
    expect([response.content.mimeType, response.content.text]).toEqual(['text/html', '<p>ok</p>']);
    expect(response.headers).toEqual([{ name: 'Content-Type', value }]);
  });

  // RFC 9112 section 2.2 lets a recipient take a single LF as a line end.
  test.each([
    ['LF', '\n', '\n'],
    ['LF closed by CRLF', '\n', '\r\n'],
    ['CRLF closed by LF', '\r\n', '\n'],
  ])('read headers whose lines end in %s', (_label, end, last) => {
    const body = 'first\r\n\r\nsecond\n\nthird';
    const client = ['POST https://api.example.test/v1/lf HTTP/1.1', 'Host: api.example.test', 'Authorization: Bearer ' + SECRETS.bearer];
    const server = ['HTTP/1.1 201 Created', 'Content-Type: text/plain', 'X-Folded: one', ' two'];
    const { request, response } = entryOf(
      strToU8(client.join(end) + end + last + body), strToU8(server.join(end) + end + last + body),
    );
    // Read as one line, the URL would take in the credentials below it.
    expect([request.method, request.url, request.httpVersion]).toEqual(['POST', 'https://api.example.test/v1/lf', 'HTTP/1.1']);
    expect(request.headers.map(({ name }) => name)).toEqual(['Host', 'Authorization']);
    expect([request.postData.text, request.bodySize]).toEqual([body, body.length]);
    expect([response.status, response.statusText]).toEqual([201, 'Created']);
    expect(response.headers).toEqual([{ name: 'Content-Type', value: 'text/plain' }, { name: 'X-Folded', value: 'one two' }]);
    expect([response.content.text, response.bodySize]).toEqual([body, body.length]);
  });

  test('leave the first empty line of a CRLF message as the end of its headers', () => {
    const body = '\n\nlate\r\n\r\nlater';
    const { request, response } = entryOf(
      message(['POST https://api.example.test/v1/crlf HTTP/1.1'], strToU8(body)), message(['HTTP/1.1 200 OK'], strToU8(body)),
    );
    expect([request.postData.text, request.bodySize]).toEqual([body, body.length]);
    expect([response.content.text, response.bodySize]).toEqual([body, body.length]);
    // Headers that never end leave the size of the body unknown.
    expect(entryOf(strToU8('GET https://api.example.test/ HTTP/1.1\nHost: api.example.test\n'), OK).request).toEqual(
      expect.objectContaining({ headers: [{ name: 'Host', value: 'api.example.test' }], bodySize: -1 }),
    );
  });

  test.each(['\n', '\r\n', '\r\n\r\n'])('skip the empty lines %j before a start line', (lead) => {
    const { request, response } = entryOf(
      strToU8(lead + 'POST https://api.example.test/ HTTP/1.1\r\nHost: api.example.test\r\n\r\nsent'),
      strToU8(lead + 'HTTP/1.1 200\u00a0OK\r\nX-Test: 1\r\n\r\ngot'),
    );
    expect([request.method, request.url, request.headers.length, request.postData.text, request.bodySize]).toEqual([
      'POST', 'https://api.example.test/', 1, 'sent', 4,
    ]);
    expect([response.status, response.statusText, response.headers.length, response.content.text, response.bodySize]).toEqual([200, 'OK', 1, 'got', 3]);
    expect(() => entryOf(strToU8(lead), OK)).toThrow('SAZ HTTP start line is missing.');
  });

  test('carry the redirect target into a HAR, redacted when it is sanitized', () => {
    const rowOf = (...lines) => np.buildRowFromRequest(entryOf(REQUEST, message(lines)), 1);
    const redirectOf = (har) => har.log.entries[0].response.redirectURL;
    for (const target of ['https://login.example.test/start', '/start', 'start', '//login.example.test/start']) {
      const location = target + '?access_token=' + SECRETS.bearer;
      const row = rowOf('HTTP/1.1 302 Found', 'location: ' + location);
      const full = np.buildHarLogFromRows([row]);
      expect(redirectOf(full)).toBe(location);
      const sanitized = np.sanitizeHar(full);
      // A target that is relative to the page is left out as a whole.
      expect(redirectOf(sanitized)).toContain(target === 'start' ? 'OMITTED' : '/start');
      expect(JSON.stringify(sanitized)).not.toContain(SECRETS.bearer);
    }
    expect(redirectOf(np.buildHarLogFromRows([rowOf('HTTP/1.1 200 OK')]))).toBe('');
  });

  test('keep the spaces inside a URL and a reason phrase', () => {
    const url = 'https://api.example.test/search?q=a  b\u3000c';
    const { request, response } = entryOf(
      message(['GET ' + url + ' HTTP/1.1']), message(['HTTP/1.1 404 Not  found\u3000here']),
    );
    expect([request.method, request.url, request.httpVersion]).toEqual(['GET', url, 'HTTP/1.1']);
    expect([response.httpVersion, response.status, response.statusText]).toEqual(['HTTP/1.1', 404, 'Not  found\u3000here']);
    // Runs of blanks between the parts still separate them.
    const loose = entryOf(message(['GET \t https://api.example.test/ \t HTTP/1.1 ']), message(['HTTP/1.1  204 ']));
    expect([loose.request.method, loose.request.url, loose.request.httpVersion]).toEqual(['GET', 'https://api.example.test/', 'HTTP/1.1']);
    expect([loose.response.status, loose.response.statusText]).toEqual([204, '']);
  });

  test.each(['GET', 'GET HTTP/1.1', 'GET   HTTP/1.1'])('still reject the request line %j', (line) => {
    expect(() => entryOf(message([line]), OK)).toThrow('SAZ request start line is invalid.');
  });

  test.each(['HTTP/1.1', 'HTTP/1.1 20', 'HTTP/1.1 2000', 'HTTP/1.1 200OK', 'HTTP/1.1 OK 200'])('still reject the status line %j', (line) => {
    expect(() => entryOf(REQUEST, message([line]))).toThrow('SAZ response start line is invalid.');
  });

  test('read hostile start lines without stalling', () => {
    const blanks = ' '.repeat(2 * 1024 * 1024);
    const started = performance.now();
    expect(entryOf(strToU8('GET a' + blanks + 'b HTTP/1.1\r\n\r\n'), OK).request.url).toHaveLength(blanks.length + 2);
    expect(() => entryOf(REQUEST, strToU8('HTTP/1.1' + blanks + 'x\r\n\r\n'))).toThrow('SAZ response start line is invalid.');
    expect(entryOf(strToU8('\r\n'.repeat(1024 * 1024) + 'GET a HTTP/1.1' + '\nx'.repeat(1024 * 1024)), OK).request.bodySize).toBe(-1);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  // こん in Shift_JIS, which is not valid UTF-8.
  const KON = Uint8Array.from([0x82, 0xb1, 0x82, 0xf1]);
  const xml = (encoding, text) => concat(strToU8(`<?xml version="1.0" encoding=${encoding}?><a>`), text, strToU8('</a>'));

  test.each([
    ['text/xml', '"Shift_JIS"'],
    ['application/xml', "'shift_jis'"],
    ['application/soap+xml; action="x"', '"Shift_JIS"'],
    ['application/xhtml+xml', '"Shift_JIS"'],
  ])('read %s in the charset its declaration %s names', (type, encoding) => {
    expect(readResponse(['Content-Type: ' + type], xml(encoding, KON)).content.text).toBe(
      `<?xml version="1.0" encoding=${encoding}?><a>こん</a>`,
    );
  });

  test('let a header, a byte order mark and the bytes themselves overrule a declaration', () => {
    const utf8 = strToU8('日本語');
    const textOf = (type, bytes) => readResponse(['Content-Type: ' + type], bytes).content.text;
    expect(textOf('text/xml; charset=utf-8', xml('"Shift_JIS"', utf8))).toContain('<a>日本語</a>');
    expect(textOf('text/xml', concat(strToU8('\ufeff'), xml('"Shift_JIS"', utf8)))).toContain('<a>日本語</a>');
    // A declaration that can be read byte by byte is not in UTF-16.
    expect(textOf('text/xml', xml('"utf-16"', utf8))).toContain('<a>日本語</a>');
    expect(textOf('text/html', concat(strToU8('<meta charset="utf-16">'), utf8))).toContain('日本語');
    expect(textOf('text/xml', xml('"no-such-charset"', utf8))).toContain('<a>日本語</a>');
    // Only XML is read for an XML declaration.
    expect(textOf('text/plain', xml('"Shift_JIS"', utf8))).toContain('<a>日本語</a>');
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
    // Packing 32 MiB took up to 5.6 seconds on a busy CI runner.
  }, 30000);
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
