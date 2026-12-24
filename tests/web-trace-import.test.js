/**
 * Network+ Web: Playwright trace (trace.zip) to HAR conversion, checked
 * against the panel's own HAR import and sanitizer.
 */

const { strToU8, zipSync } = require('../vendor/fflate');
const fflate = require('../vendor/fflate');
const np = require('../panel.js');
const trace = require('../web/trace-import.js');

// Secret-shaped fixtures are assembled at run time so the repository holds no
// literal that a secret scanner would report.
const fill = (alphabet, length) => {
  let out = '';
  for (let index = 0; index < length; index += 1) out += alphabet[(index * 7 + 3) % alphabet.length];
  return out;
};
const ALNUM = 'aB3dE5gH7jK9mN2pQ4rS6tU8vW1xY0zCfLiOqT';
const base64url = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const JWT = [base64url({ alg: 'HS256', typ: 'JWT' }), base64url({ sub: 'trace-fixture' }), fill(ALNUM, 43)].join('.');
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe]);

const snapshot = (overrides = {}) => ({
  _frameref: 'frame@1',
  _monotonicTime: 1000,
  startedDateTime: '2026-12-24T01:00:00.000Z',
  time: 42,
  request: {
    method: 'GET',
    url: 'https://app.example.test/',
    httpVersion: 'HTTP/2.0',
    cookies: [],
    headers: [{ name: 'accept', value: '*/*' }],
    queryString: [],
    headersSize: -1,
    bodySize: 0,
  },
  response: {
    status: 200,
    statusText: 'OK',
    httpVersion: 'HTTP/2.0',
    cookies: [],
    headers: [{ name: 'content-type', value: 'text/html' }],
    content: { size: 0, mimeType: 'text/html' },
    headersSize: -1,
    bodySize: 0,
    redirectURL: '',
  },
  cache: {},
  timings: { dns: -1, connect: -1, ssl: -1, send: 0, wait: 40, receive: 2 },
  ...overrides,
});

const line = (entry) => JSON.stringify({ type: 'resource-snapshot', snapshot: entry });

function traceArchive() {
  const api = snapshot({
    startedDateTime: '2026-12-24T01:00:02.000Z',
    request: {
      ...snapshot().request,
      method: 'POST',
      url: 'https://api.example.test/v1/login?api-version=2',
      headers: [
        { name: 'authorization', value: 'Bearer ' + JWT },
        { name: 'content-type', value: 'application/json' },
      ],
      postData: { mimeType: 'application/json', params: [], _sha1: 'aa11.json' },
    },
    response: {
      ...snapshot().response,
      status: 401,
      headers: [{ name: 'content-type', value: 'application/json' }],
      content: { size: 31, mimeType: 'application/json', _sha1: 'bb22.json' },
    },
  });
  const image = snapshot({
    startedDateTime: '2026-12-24T01:00:01.000Z',
    request: { ...snapshot().request, url: 'https://app.example.test/logo.png' },
    response: { ...snapshot().response, content: { size: PNG.length, mimeType: 'image/png', _sha1: 'cc33.png' } },
  });
  const missing = snapshot({
    startedDateTime: '2026-12-24T01:00:03.000Z',
    request: { ...snapshot().request, url: 'https://app.example.test/late.js' },
    response: { ...snapshot().response, content: { size: 9, mimeType: 'text/javascript', _sha1: 'dd44.js' } },
  });
  return zipSync({
    'trace.trace': strToU8('{"type":"context-options","version":7}\n'),
    'trace.stacks': strToU8('{}'),
    // Out of order on purpose, with a second log the way a test-runner trace
    // splits them, a non-network event and a blank line.
    'trace.network': strToU8([line(api), '', '{"type":"something-else"}', line(image)].join('\n') + '\n'),
    '0-trace.network': strToU8([line(snapshot()), line(missing), 'not json'].join('\n')),
    'resources/aa11.json': strToU8('{"user":"dev","password":"hunter2-hunter2"}'),
    'resources/bb22.json': strToU8('{"error":"invalid_credentials"}'),
    'resources/cc33.png': PNG,
    'resources/screenshot-not-referenced.jpeg': new Uint8Array(4096),
  });
}

describe('Playwright trace to HAR', () => {
  test('rebuilds HAR entries in start order with bodies inlined from resources/', () => {
    const { har, stats } = trace.convertPlaywrightTrace(traceArchive(), fflate);
    const entries = har.log.entries;

    expect(har.log.version).toBe('1.2');
    expect(entries.map((entry) => entry.request.url)).toEqual([
      'https://app.example.test/',
      'https://app.example.test/logo.png',
      'https://api.example.test/v1/login?api-version=2',
      'https://app.example.test/late.js',
    ]);
    expect(stats).toEqual({
      entries: 4,
      inlinedBodies: 3,
      missingBodies: 1,
      omittedBodies: 0,
      droppedEntries: 0,
      unreadableLines: 1,
    });

    const [, image, api, missing] = entries;
    expect(api.response.content).toEqual({
      size: 31,
      mimeType: 'application/json',
      text: '{"error":"invalid_credentials"}',
    });
    expect(api.request.postData.text).toBe('{"user":"dev","password":"hunter2-hunter2"}');
    expect(image.response.content.encoding).toBe('base64');
    expect(Buffer.from(image.response.content.text, 'base64')).toEqual(Buffer.from(PNG));
    expect(missing.response.content.text).toBeUndefined();
    expect(missing.response.content.comment).toBe('Response body is not stored in this trace.');
    // No archive-internal reference survives into the HAR.
    expect(JSON.stringify(har)).not.toMatch(/_sha1|_file/);
  });

  test('produces a document the panel imports and sanitizes like any HAR', () => {
    const { har } = trace.convertPlaywrightTrace(traceArchive(), fflate);
    const roundTripped = JSON.parse(JSON.stringify(har));

    const entries = np.validateHarDocument(roundTripped);
    const rows = entries.map((entry) => np.normalizeHarEntry(entry));
    expect(rows).toHaveLength(4);

    const sanitized = JSON.stringify(np.sanitizeHar(roundTripped));
    expect(sanitized).not.toContain(JWT);
    expect(sanitized).not.toContain('hunter2-hunter2');
    expect(sanitized).toContain(np.REDACTION_MARKER);
    expect(sanitized).toContain('invalid_credentials');
    expect(sanitized).toContain('api-version=2');
  });

  test('keeps a body that is already inline and ignores unsafe resource names', () => {
    const inline = snapshot({
      response: { ...snapshot().response, content: { size: 2, mimeType: 'text/plain', text: 'hi', _sha1: 'ee55.txt' } },
    });
    const traversal = snapshot({
      startedDateTime: '2026-12-24T01:00:09.000Z',
      response: { ...snapshot().response, content: { size: 2, mimeType: 'text/plain', _sha1: '../trace.trace' } },
    });
    const archive = zipSync({
      'trace.network': strToU8(line(inline) + '\n' + line(traversal)),
      'trace.trace': strToU8('secret trace events'),
      'resources/ee55.txt': strToU8('different'),
    });
    const { har } = trace.convertPlaywrightTrace(archive, fflate);
    expect(har.log.entries[0].response.content).toEqual({ size: 2, mimeType: 'text/plain', text: 'hi' });
    expect(har.log.entries[1].response.content).toEqual({ size: 2, mimeType: 'text/plain' });
  });

  test.each([
    ['compressed', 6],
    ['stored', 0],
  ])('omits a %s body over the per-body limit and says so', (_kind, level) => {
    const big = snapshot({
      response: { ...snapshot().response, content: { size: 1, mimeType: 'text/plain', _sha1: 'ff66.txt' } },
    });
    const archive = zipSync({
      'trace.network': strToU8(line(big)),
      'resources/ff66.txt': [new Uint8Array(trace.MAX_BODY_BYTES + 1), { level }],
    });
    const { har, stats } = trace.convertPlaywrightTrace(archive, fflate);
    expect(stats.omittedBodies).toBe(1);
    expect(har.log.entries[0].response.content.text).toBeUndefined();
    expect(har.log.entries[0].response.content.comment).toMatch(/over the Network\+ Web trace import limit/);
  });

  test.each([
    ['not-a-zip', strToU8('{"log":{"entries":[]}}')],
    ['not-a-trace', zipSync({ 'notes.txt': strToU8('hello') })],
    ['no-requests', zipSync({ 'trace.network': strToU8('{"type":"something-else"}\n') })],
  ])('reports %s with a typed error', (code, archive) => {
    let thrown;
    try {
      trace.convertPlaywrightTrace(archive, fflate);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(trace.TraceImportError);
    expect(thrown.code).toBe(code);
  });

  test('counts a stored body at its real size when the directory understates it', () => {
    const body = new Uint8Array(trace.MAX_BODY_BYTES + 1).fill(0x61);
    const understated = snapshot({
      response: { ...snapshot().response, content: { size: 1, mimeType: 'text/plain', _sha1: 'ab77.txt' } },
    });
    const archive = zipSync({
      'trace.network': strToU8(line(understated)),
      'resources/ab77.txt': [body, { level: 0 }],
    });
    // Rewrite the uncompressed size of that entry to 0 in the central
    // directory, the field a size budget would otherwise trust.
    const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
    let patched = 0;
    for (let offset = archive.length - 46; offset >= 0; offset -= 1) {
      if (view.getUint32(offset, true) !== 0x02014b50) continue;
      const nameLength = view.getUint16(offset + 28, true);
      const name = Buffer.from(archive.subarray(offset + 46, offset + 46 + nameLength)).toString('utf8');
      if (name === 'resources/ab77.txt') {
        view.setUint32(offset + 24, 0, true);
        patched += 1;
      }
    }
    expect(patched).toBe(1);

    const { har, stats } = trace.convertPlaywrightTrace(archive, fflate);
    expect(stats).toMatchObject({ inlinedBodies: 0, omittedBodies: 1 });
    expect(har.log.entries[0].response.content.text).toBeUndefined();
  });

  test('does not let a __proto__ key in the trace replace an entry prototype', () => {
    const hostile =
      '{"type":"resource-snapshot","snapshot":' +
      JSON.stringify(snapshot()).replace(
        '"content":{',
        '"content":{"__proto__":{"text":"injected"},"_sha1":"cd88.txt",',
      ) +
      '}';
    const archive = zipSync({
      'trace.network': strToU8(hostile),
      'resources/cd88.txt': strToU8('real body'),
    });
    const { har } = trace.convertPlaywrightTrace(archive, fflate);
    const content = har.log.entries[0].response.content;
    expect(Object.getPrototypeOf(content)).toBe(Object.prototype);
    expect(content.text).toBe('real body');
    expect({}.text).toBeUndefined();
  });

  test('rejects input that is not bytes', () => {
    expect(() => trace.convertPlaywrightTrace('trace.zip', fflate)).toThrow(trace.TraceImportError);
  });
});
