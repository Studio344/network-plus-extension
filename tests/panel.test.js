/**
 * Unit tests for Network+ pure utility functions
 */

const fs = require('fs');
const path = require('path');
const vm = require('node:vm');

const np = require('../panel.js');
const { version: PACKAGE_VERSION } = require('../package.json');

const PANEL_SOURCE = fs.readFileSync(path.join(__dirname, '..', 'panel.js'), 'utf8');

describe('full payload search worker', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'payload-search.js'), 'utf8');
  const search = (text, rules, after = null, webSocketAliases = false) => {
    const self = { postMessage: jest.fn() };
    vm.runInNewContext(source, { self });
    self.onmessage({ data: { text, rules, after, webSocketAliases } });
    return self.postMessage.mock.calls[0][0];
  };

  test('matches full text without returning it to the request list', () => {
    const text = 'x'.repeat(40000) + ' Needle';
    expect(search(text, [{ source: '\\bneedle\\b', flags: 'gi' }, { source: 'needle', flags: 'g' }]))
      .toEqual([true, false]);
  });

  test('returns only bounded excerpts for matches extending past the preview', () => {
    const text = 'needle ' + 'x'.repeat(20000) + 'needle' + 'y'.repeat(200);
    const [result] = search(text, [{ source: 'needle', flags: 'g' }], 20010);
    expect(result.hits).toEqual([{ offset: 20007, before: 'x'.repeat(80), match: 'needle', after: 'y'.repeat(80) }]);
    expect(result.more).toBe(false);
    const [many] = search('a '.repeat(200), [{ source: 'a*', flags: 'g' }], 0);
    expect(many.hits).toHaveLength(100);
    expect(many.more).toBe(true);
  });

  test('matches an escaped emoji in a large framed message without decoding literal escapes', () => {
    const padding = 'x'.repeat(40000);
    const tail = '{"padding":"' + padding + '","match":"';
    const query = [{ source: '👋', flags: 'gi' }];
    const good = tail + String.raw`\uD83D\uDC4B` + '"}\u001e';
    const literal = tail + String.raw`\\uD83D\\uDC4B` + '"}\u001e';
    expect(search(good, query, 2048, true)[0].hits[0].match).toBe('👋');
    expect(search(literal, query, 2048, true)[0].hits).toEqual([]);
  });
});

describe('native WebSocket capture', () => {
  const start = Date.UTC(2026, 10, 17);
  const request = { method: 'GET', url: 'wss://example.test/socket' };
  const entry = {
    startedDateTime: new Date(start).toISOString(),
    request,
    _webSocketMessages: [],
  };

  test('identifies concurrent browser connections by their handshake nonce', () => {
    const withKey = (prefix) => ({
      ...entry,
      request: { ...request, headers: [{ name: 'Sec-WebSocket-Key', value: prefix.repeat(22) + '==' }] },
    });
    expect(np.getNativeWebSocketKey(withKey('A'))).not.toEqual(np.getNativeWebSocketKey(withKey('B')));
    expect(np.getNativeWebSocketKey(withKey('A'))).toEqual(np.getNativeWebSocketKey({
      ...withKey('A'), _webSocketMessages: [{ type: 'receive', time: start / 1000, opcode: 1, data: 'observed' }],
    }));
    expect(np.getNativeWebSocketKey({ ...entry, _webSocketMessages: undefined })).toEqual('');
    expect(np.getNativeWebSocketKey(entry)).toEqual('');
    expect(np.getNativeWebSocketKey({ ...entry, request: { ...request, url: 'https://example.test/socket' } })).toEqual('');
  });

  test('advances the snapshot cursor and keeps only eligible bounded payloads', () => {
    const source = {
      ...entry,
      _webSocketMessages: [
        { type: 'receive', opcode: 1, time: start / 1000, data: 'before recording' },
        { type: 'send', opcode: 1, time: (start + 1000) / 1000, data: 'a'.repeat(3000) },
        { type: 'receive', opcode: 2, time: (start + 1100) / 1000, data: 'AQIDBA==' },
        { type: 'send', opcode: 8, time: (start + 1200) / 1000, data: '' },
      ],
    };
    const result = np.planNativeWebSocketFrames(source, 0, 9, start);
    expect(result.events).toEqual([
      { kind: 'ws-sent', socketId: 9, at: start + 1000, binary: false, preview: 'a'.repeat(2048),
        truncated: true, fullIndex: 1, fullLength: 3000 },
      { kind: 'ws-received', socketId: 9, at: start + 1100, binary: true, preview: '[binary 4 bytes]', truncated: false },
    ]);
    expect(np.planNativeWebSocketFrames(source, result.cursor, 9, start)).toEqual({ events: [], cursor: 4, skipped: 0 });
    expect(np.planNativeWebSocketFrames(source, 5, 9, start)).toEqual({ events: [], cursor: 5, skipped: 0 });
  });
});

describe('native event streams', () => {
  const start = Date.UTC(2026, 11, 8);
  const stream = (response, extra) => ({
    startedDateTime: new Date(start).toISOString(),
    request: { method: 'GET', url: 'https://example.test/events' },
    response: { status: 200, headers: [], content: { size: 0, mimeType: 'text/plain' }, ...response },
    ...extra,
  });

  test('knows an EventSource from its start and a fetch stream from its response', () => {
    expect(np.isEventStreamHarEntry(stream({ status: 0, content: {} }, { _resourceType: 'eventsource' }))).toBe(true);
    expect(np.isEventStreamHarEntry(stream({ content: { mimeType: 'text/event-stream' } }, { _resourceType: 'fetch' }))).toBe(true);
    expect(np.isEventStreamHarEntry(stream({ headers: [{ name: 'Content-Type', value: 'text/event-stream; charset=utf-8' }] }))).toBe(true);
    expect(np.isEventStreamHarEntry(stream({}, { _eventSourceMessages: [] }))).toBe(true);
    expect(np.isEventStreamHarEntry(stream({ status: 0, content: {} }, { _resourceType: 'fetch' }))).toBe(false);
    expect(np.isEventStreamHarEntry(stream({ content: { mimeType: 'text/event-stream-ish' } }))).toBe(false);
    expect(np.isEventStreamHarEntry({ request: {} })).toBe(false);
  });

  test('leaves a stream it cannot key or bound as an ordinary request', () => {
    const eventSource = (request, extra) => stream({}, { _resourceType: 'eventsource', request, ...extra });
    expect(np.isRecordableEventStream(eventSource({ method: 'GET', url: 'https://example.test/events' }))).toBe(true);
    expect(np.isRecordableEventStream(eventSource({ method: 'GET', url: 'https://example.test/' + 'a'.repeat(16 * 1024) }))).toBe(false);
    expect(np.isRecordableEventStream(eventSource({ method: 'GET', url: 'https://example.test/events' }, { startedDateTime: 'never' }))).toBe(false);
    expect(np.isRecordableEventStream(eventSource(null))).toBe(false);
    expect(np.isRecordableEventStream(stream({}))).toBe(false);
  });

  test('writes each event as the page wrapper does and advances the cursor', () => {
    const at = (offset) => (start + offset) / 1000;
    const source = stream({}, {
      _eventSourceMessages: [
        { time: at(0), eventName: 'message', eventId: '', data: 'before Clear' },
        { time: at(100), eventName: 'message', eventId: '1', data: '{"seq":1}' },
        { time: at(200), eventName: 'update', eventId: '', data: 'b'.repeat(3000) },
        { time: at(300), eventName: '', eventId: '' },
        { time: 'never', eventName: 'message', data: 'no time' },
        null,
      ],
    });
    const result = np.planNativeEventStreamMessages(source, 0, 7, start);
    expect(result.events).toEqual([
      { kind: 'ws-received', socketId: 7, at: start + 100, preview: '{"seq":1}' },
      { kind: 'ws-received', socketId: 7, at: start + 200, preview: ('update: ' + 'b'.repeat(3000)).slice(0, 2048) },
      { kind: 'ws-received', socketId: 7, at: start + 300, preview: '' },
    ]);
    expect(result).toMatchObject({ cursor: 6, skipped: 0 });
    expect(np.planNativeEventStreamMessages(source, result.cursor, 7, start)).toEqual({ events: [], cursor: 6, skipped: 0 });
    expect(np.planNativeEventStreamMessages(stream(), 0, 7, 0)).toEqual({ events: [], cursor: 0, skipped: 0 });
  });
});

describe('start-ordered row IDs', () => {
  test('shares out the IDs in the order the requests started', () => {
    const at = 1800000000000;
    const rows = [
      { id: 4, clientStartEpoch: at + 30 },
      { id: 5, clientStartEpoch: at + 10, _nativeStreamKey: 'stream', _wsSocketId: 5 },
      { id: 7, clientStartEpoch: Number.MAX_SAFE_INTEGER },
      { id: 8, clientStartEpoch: at + 10 },
      { id: 9, clientStartEpoch: NaN },
    ];
    const ordered = np.renumberRowsInStartOrder(rows);
    expect(ordered.map((row) => [row.clientStartEpoch - at, row.id])).toEqual([
      [10, 4], [10, 5], [30, 7], [Number.MAX_SAFE_INTEGER - at, 8], [NaN, 9],
    ]);
    expect(rows[1]).toMatchObject({ id: 4, _wsSocketId: 4 });
    expect(np.renumberRowsInStartOrder([])).toEqual([]);
  });
});

describe('traffic overview', () => {
  test('groups absolute starts over midnight and keeps adjacent intervals half-open', () => {
    const base = Date.UTC(2026, 10, 17, 23, 59, 59, 994);
    const rows = [
      { clientStartEpoch: base, status: 404 },
      { clientStartEpoch: base + 6, status: 503 },
      { clientStartEpoch: base + 6, status: 429 },
      { clientStartEpoch: base + 11, status: 200 },
      { clientStartEpoch: base + 6, status: 500, _pendingRequest: true },
      { clientStartEpoch: base + 3, status: 500, _overviewUnknownStart: true },
      { clientStartEpoch: Number.MAX_SAFE_INTEGER, status: 500 },
    ];
    const model = np.computeTrafficTimeline(rows);
    expect(model.bins).toHaveLength(12);
    expect(model.bins.map((bin) => bin.count)).toEqual([1, 0, 0, 0, 0, 0, 3, 0, 0, 0, 0, 1]);
    expect(model).toMatchObject({ untimed: 2, range: { start: base, end: base + 12 }, peak: { start: base + 6, end: base + 7, errors: 2 } });
    expect(rows.filter((row) => np.requestOverlapsRange(row, { start: base, end: base + 6 }))).toEqual([rows[0]]);
    expect(rows.filter((row) => np.requestOverlapsRange(row, { start: base + 6, end: base + 12 }))).toEqual([
      rows[1], rows[2], rows[3], rows[4],
    ]);
    expect(np.computeTrafficTimeline([{ clientStartEpoch: 0 }]).bins).toEqual([{ start: 0, end: 1, count: 1, errors: 0 }]);
  });

  test('uses completion times for waterfall geometry and includes requests active within the selected range', () => {
    const rows = [
      { clientStartEpoch: 0, duration: 100, status: 200 },
      { clientStartEpoch: 25, duration: 75, status: 503 },
      { clientStartEpoch: 21, duration: 500, status: 0, _pendingRequest: true },
      { clientStartEpoch: 30, duration: 0 },
      { clientStartEpoch: 30, duration: 900, _overviewUnknownDuration: true },
      { clientStartEpoch: 31, duration: 0 },
      { clientStartEpoch: 40, duration: 0 },
    ];
    const { range } = np.computeTrafficTimeline(rows);
    expect(range).toEqual({ start: 0, end: 100 });
    expect([rows[0], rows[2], rows[1], ...rows.slice(3)].map((row) => np.buildOverviewRequestEntry(row, range)))
      .toMatchObject([
        { startsAt: 0, width: 1, duration: 100 },
        { startsAt: 0.21, width: 0, duration: null },
        { startsAt: 0.25, width: 0.75, statusClass: '5xx' },
        { startsAt: 0.3, width: 0, duration: 0 },
        { startsAt: 0.3, width: 0, duration: null },
        { startsAt: 0.31, width: 0 },
        { startsAt: 0.4, width: 0 },
      ]);
    expect(rows.filter((row) => np.requestOverlapsRange(row, { start: 26, end: 30 }))).toEqual(rows.slice(0, 2));
    expect(rows.filter((row) => np.requestOverlapsRange(row, { start: 100, end: 101 }))).toEqual([]);
    expect(rows.filter((row) => np.requestOverlapsRange(row, { start: 30, end: 31 }))).toEqual([rows[0], rows[1], rows[3], rows[4]]);
  });

  test('keeps a bounded waterfall window and clamps past the last request', () => {
    expect(np.planOverviewRequestWindow(0, 0)).toEqual({ start: 0, end: 0 });
    expect(np.planOverviewRequestWindow(5, 0)).toEqual({ start: 0, end: 5 });
    expect(np.planOverviewRequestWindow(1203, 25 * 700 + 3)).toEqual({ start: 697, end: 713 });
    expect(np.planOverviewRequestWindow(1203, 25 * 1203)).toEqual({ start: 1199, end: 1203 });
  });

  test('keeps measured zero and band boundaries, and excludes pending and unknown durations', () => {
    const rows = [0, 99, 100, 299, 300, 999, 1000, 2999, 3000].map((duration) => ({ duration }));
    const model = np.computeLatencyDistribution(rows.concat([
      { duration: 0, _pendingRequest: true },
      { duration: 0, _overviewUnknownDuration: true },
      { duration: -1 },
      { duration: 0, _mirrorStreamRevision: 1 },
    ]));
    expect(model).toEqual({ bands: [2, 2, 2, 2, 1], measured: 9, slowest: rows[8], pending: 1, unmeasured: 3 });
  });

  test('keeps timing provenance across normalized HAR and pop-out rows', () => {
    const source = { startedDateTime: '2026-11-17T23:59:59Z', request: { url: 'https://example.test' }, response: { status: 200 } };
    const measured = np.buildRowFromRequest(np.normalizeHarEntry({ ...source, time: 0 }), 1);
    const unknown = np.buildRowFromRequest(np.normalizeHarEntry({ ...source, _networkPlus: { overviewUnknownStart: true } }), 2);
    expect(np.computeLatencyDistribution([measured, unknown])).toMatchObject({ measured: 1, unmeasured: 1 });
    expect(np.serializeRowForMirror(unknown)).toMatchObject({ overviewUnknownStart: true, overviewUnknownDuration: true });
    const wire = np.serializeRowForMirror(unknown);
    expect(np.buildMirrorEntryFromWire(wire)).toMatchObject({ overviewUnknownStart: true, overviewUnknownDuration: true });
  });
});

describe('capture rendering after a hidden document becomes visible', () => {
  let originalWindow;
  let originalDocument;
  let frame;

  beforeEach(() => {
    jest.useFakeTimers();
    originalWindow = global.window;
    originalDocument = global.document;
    global.document = new EventTarget();
    global.window = {
      requestAnimationFrame: jest.fn((callback) => {
        frame = callback;
        return 42;
      }),
      cancelAnimationFrame: jest.fn(),
    };
  });

  afterEach(() => {
    global.window = originalWindow;
    global.document = originalDocument;
    jest.useRealTimers();
  });

  test.each([true, false])('repaints even if the queued frame stays suspended (starts hidden: %s)', (startsHidden) => {
    document.hidden = startsHidden;
    const render = jest.fn();
    np.scheduleCaptureRender(render);
    document.hidden = true;
    document.dispatchEvent(new Event('visibilitychange'));
    jest.runOnlyPendingTimers();
    expect(render).not.toHaveBeenCalled();

    document.hidden = false;
    document.dispatchEvent(new Event('visibilitychange'));
    jest.runOnlyPendingTimers();
    expect(render).toHaveBeenCalledTimes(1);
    expect(global.window.cancelAnimationFrame).toHaveBeenCalledWith(42);

    frame();
    document.dispatchEvent(new Event('visibilitychange'));
    expect(render).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  test('cancels the fallback and removes the visibility listener when the frame paints first', () => {
    document.hidden = false;
    const render = jest.fn();
    np.scheduleCaptureRender(render);
    frame();
    expect(render).toHaveBeenCalledTimes(1);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('incremental HAR reader', () => {
  const encoder = new TextEncoder();
  const entry = {
    request: { method: 'POST', url: 'https://example.test/日本語', postData: { text: '🌍' } },
    response: { status: 201, content: { text: 'braces } ] {, quote " and slash \\ \n' } },
    _webSocketMessages: [{ type: 'send', data: 'frame' }],
  };
  const source = JSON.stringify({ before: [true, null, -2.3e+40], log: { entries: [entry] }, after: {} });
  async function* chunks(value, size = 13) {
    const bytes = typeof value === 'string' ? encoder.encode(value) : value;
    for (let offset = 0; offset < bytes.length; offset += size) yield bytes.subarray(offset, offset + size);
  }

  test('preserves raw entries and frames across every byte boundary, including split UTF-8', async () => {
    const bytes = encoder.encode(source);
    for (let split = 0; split <= bytes.length; split += 1) {
      const rows = [];
      const count = await np.readHarEntries([bytes.subarray(0, split), bytes.subarray(split)], (row) => rows.push(row));
      expect(count).toBe(1);
      expect(rows).toEqual([entry]);
    }
    const rows = [];
    await expect(np.readHarEntries(chunks(source, 1), (row) => rows.push(row))).resolves.toBe(1);
    expect(rows).toEqual([entry]);
  });

  test('handles escaped structural keys, BOM, metadata, numbers, and duplicate nonstructural keys', async () => {
    const value = '\ufeff{"ignored":{"entries":[false]},"l\\u006fg":{"pages":[],"entr\\u0069es":[' +
      '{"request":null,"request":{},"response":{},"number":1e400}],"tail":[-0,0.12,1e2,1E-2,1E+2]},' +
      '"duplicate":1,"duplicate":2,"' + 'x'.repeat(100) + '":"discarded"} \r\n\t';
    const rows = [];
    await expect(np.readHarEntries(chunks(value, 1), (row) => rows.push(row))).resolves.toBe(1);
    expect(rows).toEqual([{ request: {}, response: {}, number: Infinity }]);
    await expect(np.readHarEntries(chunks('{"log":{"entries":[]}}'), () => {})).resolves.toBe(0);
  });

  test('indexes original UTF-8 spans and opens a late entry without rereading the prefix', async () => {
    const first = JSON.stringify(entry);
    const second = JSON.stringify({ request: { url: 'https://example.test/雪\ufffd' }, response: { content: { text: '🚀' } } });
    const prefix = '\ufeff{"前":"🎵","log":{"entries":[ ';
    const separator = ', \r\n';
    const bytes = encoder.encode(prefix + first + separator + second + ']}}');
    const byteIndex = { usable: true };
    const ranges = [];
    await np.readHarEntries(chunks(bytes, 1), (_entry, _chars, _nodes, range) => ranges.push(range), undefined, byteIndex);
    const secondStart = encoder.encode(prefix + first + separator).length;
    const range = [secondStart, secondStart + encoder.encode(second).length];
    expect(byteIndex.usable).toBe(true);
    expect(ranges).toEqual([[encoder.encode(prefix).length, encoder.encode(prefix + first).length], range]);

    const file = {
      size: bytes.length,
      stream() { throw new Error('Archived read opened the whole file'); },
      slice: jest.fn((firstByte, pastLastByte) => ({ stream: () => chunks(bytes.slice(firstByte, pastLastByte), 2) })),
    };
    await expect(np.readImportedHarEntry(file, 1, undefined, range)).resolves.toEqual(JSON.parse(second));
    expect(file.slice).toHaveBeenCalledTimes(1);
    expect(file.slice).toHaveBeenCalledWith(...range);
  });

  test('keeps the old sequential reader available when the decoder may have replaced bytes', async () => {
    const malformed = Buffer.concat([
      Buffer.from('{"log":{"entries":[{"request":{"url":"'), Buffer.from([0xff]),
      Buffer.from('"},"response":{}}]}}'),
    ]);
    const byteIndex = { usable: true };
    const entries = [];
    await np.readHarEntries(chunks(malformed, 1), (row) => entries.push(row), undefined, byteIndex);
    expect(byteIndex.usable).toBe(false);
    expect(entries).toEqual([{ request: { url: '\ufffd' }, response: {} }]);
    await expect(np.readImportedHarEntry({ stream: () => chunks(malformed) }, 0)).resolves.toEqual(entries[0]);
  });

  test.each([
    '', ' ', '{}', '[]', 'null', '{"log":[]}', '{"log":{}}', '{"log":{"entries":{}}}',
    '{"log":{"entries":[null]}}', '{"log":{"entries":[{}]}}',
    '{"log":{"entries":[{"request":[],"response":{}}]}}',
    '{"log":{"entries":[{"request":{},"response":null}]}}',
    '{"log":{"entries":[]},"log":{"entries":[]}}',
    '{"log":{"entries":[],"entr\\u0069es":[]}}',
    '{"log":{"entries":[]},"l\\u006fg":{"entries":[]}}',
  ])('rejects malformed or ambiguous HAR structure: %s', async (value) => {
    await expect(np.readHarEntries(chunks(value, 1), () => {})).rejects.toMatchObject({ name: 'ImportError' });
  });

  test.each([
    '01', '-01', '-', '1.', '1e', '1e+', '.1', '+1', 'NaN', 'Infinity', 'TRUE',
    'nul', 'truefalse', '[1,]', '[,1]', '{"a":1,}', '{a:1}', '{"a" 1}',
    '"\\x20"', '"\\u12xz"', '"\\u123"', '"unterminated', '"raw\nline"',
    '[}', '{]', 'false true', '\u00a0null', 'null/*comment*/',
  ])('validates ignored metadata after entries rather than accepting malformed JSON: %s', async (metadata) => {
    const value = '{"log":{"entries":[' + JSON.stringify(entry) + ']},"ignored":' + metadata + '}';
    const staged = [];
    await expect(np.readHarEntries(chunks(value, 3), (row) => staged.push(row))).rejects.toMatchObject({ name: 'ImportError' });
    expect(staged).toEqual([entry]);
  });

  test('rejects all truncated documents and non-whitespace trailing data', async () => {
    for (let end = 0; end < source.length; end += 1) {
      await expect(np.readHarEntries(chunks(source.slice(0, end), 7), () => {})).rejects.toMatchObject({ name: 'ImportError' });
    }
    for (const suffix of ['{}', 'false', ',', '\u0000', '\ufeff']) {
      await expect(np.readHarEntries(chunks(source + suffix), () => {})).rejects.toThrow('not valid JSON');
    }
  });

  test('emits before EOF, propagates stream failures, and closes the source on callback failure', async () => {
    const rows = [];
    const failure = new Error('source disconnected');
    async function* interrupted() {
      yield encoder.encode('{"log":{"entries":[' + JSON.stringify(entry));
      expect(rows).toEqual([entry]);
      throw failure;
    }
    await expect(np.readHarEntries(interrupted(), (row) => rows.push(row))).rejects.toBe(failure);
    let closed = false;
    async function* cancellable() {
      try {
        yield encoder.encode(source);
        throw new Error('must not read again');
      } finally {
        closed = true;
      }
    }
    await expect(np.readHarEntries(cancellable(), () => { throw failure; })).rejects.toBe(failure);
    expect(closed).toBe(true);
  });

  test('skips an oversized embedded response without losing its row or following entries', async () => {
    async function* oversized() {
      yield encoder.encode('{"log":{"entries":[{"request":{"url":"https://large.test/kept"},"response":{"content":{"\\u0074ext":"');
      const block = encoder.encode('A'.repeat(1024 * 1024));
      for (let index = 0; index < 9; index += 1) yield block;
      yield encoder.encode('","size":9437184}}},{"request":{},"response":{"content":{"text":"small"}}}]}}');
    }
    const rows = [];
    await expect(np.readHarEntries(oversized(), (entry, metadataChars) => rows.push({ entry, metadataChars })))
      .resolves.toBe(2);
    expect(rows[0].entry.request.url).toBe('https://large.test/kept');
    expect(rows[0].entry.response.content).toMatchObject({ size: 9437184, _networkPlus: { status: 'omitted' } });
    expect(rows[0].entry.response.content).not.toHaveProperty('text');
    expect(rows[0].metadataChars).toBeLessThan(300);
    expect(rows[1].entry.response.content.text).toBe('small');
  });

  test('rejects excessive nesting in ignored metadata and oversized structural entries', async () => {
    const nested = '{"ignored":' + '['.repeat(256) + ']'.repeat(256) + ',"log":{"entries":[]}}';
    await expect(np.readHarEntries(chunks(nested), () => {})).rejects.toThrow('nested too deeply');
    async function* oversized() {
      yield encoder.encode('{"log":{"entries":[{"request":{"url":"');
      const block = encoder.encode('A'.repeat(1024 * 1024));
      for (let index = 0; index < 17; index += 1) yield block;
      yield encoder.encode('"},"response":{}}]}}');
    }
    await expect(np.readHarEntries(oversized(), () => {})).rejects.toThrow('per-entry parsing budget');
    const manyNodes = '{"log":{"entries":[{"request":{"headers":[' + '{},'.repeat(66000) +
      '{}]},"response":{}}]}}';
    await expect(np.readHarEntries(chunks(manyNodes, 65536), () => {})).rejects.toThrow('too many JSON values');
  });

  test('reads more than the V8 string limit as 4096 meaningful entries without collecting the document', async () => {
    const body = '0123456789abcdef'.repeat(8274);
    let bytesRead = 0;
    async function* largeHar() {
      yield encoder.encode('{"log":{"version":"1.2","entries":[');
      for (let id = 0; id < 4096; id += 1) {
        const bytes = encoder.encode((id ? ',' : '') + JSON.stringify({
          startedDateTime: '2026-11-14T00:00:00.000Z',
          time: id + 1,
          request: { method: id % 2 ? 'POST' : 'GET', url: 'https://large.test/request/' + id },
          response: { status: id % 3 ? 200 : 404, content: { text: id + ':' + body + ':' + id } },
        }));
        bytesRead += bytes.byteLength;
        yield bytes;
      }
      yield encoder.encode(']}}');
    }
    let received = 0;
    const count = await np.readHarEntries(largeHar(), (row) => {
      const id = received++;
      expect(row.request.url).toBe('https://large.test/request/' + id);
      expect(row.time).toBe(id + 1);
      expect(row.response.content.text).toBe(id + ':' + body + ':' + id);
    });
    expect(count).toBe(4096);
    expect(received).toBe(4096);
    expect(bytesRead).toBeGreaterThan(542000000);
  }, 30000);

  // An entry that arrives whole in one chunk is delimited without the state
  // machine; an entry cut by a chunk is read by the state machine. Both must
  // report the same entries, sizes, value counts, byte spans and errors.
  describe('entries read whole and entries read in pieces agree', () => {
    const wrap = (...entries) => '{"log":{"version":"1.2","entries":[' + entries.join(',') + '],"pages":[]}}';
    const read = async (value, chunkBytes, limit) => {
      const calls = [];
      const byteIndex = { usable: true };
      try {
        const count = await np.readHarEntries(
          chunks(value, chunkBytes),
          (row, metadataChars, nodes, range) => calls.push({ row, metadataChars, nodes, range }),
          limit,
          byteIndex,
        );
        return { count, calls, usable: byteIndex.usable };
      } catch (error) {
        return { error: error.name + ': ' + error.message, calls };
      }
    };
    const expectAgreement = async (value, limit, pieces = 1) => {
      const whole = await read(value, encoder.encode(value).length + 1, limit);
      const cut = await read(value, pieces, limit);
      expect(whole).toEqual(cut);
      return whole;
    };
    const plain = '{"request":{"url":"https://a.test/"},"response":{"content":{"text":"body"}}}';

    test.each([
      ['a plain entry', plain],
      ['several entries with whitespace between them', plain + ' \r\n\t' + ',' + plain + ' , ' + plain],
      ['an indented entry', JSON.stringify(JSON.parse(plain), null, 2)],
      ['empty and nested containers',
        '{"request":{"headers":[],"cookies":[ ],"queryString":[{}],"a":[[],[[]],{"b":[1,[2,[3]]]}]},"response":{}}'],
      ['every scalar', '{"request":{"n":[0,-0,1.5,-2e+3,1E-2,true,false,null,""]},"response":{"status":200}}'],
      ['quotes and backslashes at the end of strings',
        '{"request":{"a":"\\\\","b":"\\"","c":"\\\\\\"","d":"x\\\\\\\\","e\\\\":"}{][,:"},"response":{"content":{"text":"\\"}]\\\\"}}}'],
      ['text beyond ASCII', '{"request":{"url":"https://例.test/雪🌍"},"response":{"content":{"text":"日本語 🚀 \\ud83d\\ude00"}}}'],
      ['escaped structural keys',
        '{"request":{},"resp\\u006fnse":{"c\\u006fntent":{"t\\u0065xt":"escaped keys","size":12}}}'],
      ['an escaped key that is not structural', '{"req\\u0075est":1,"request":{},"response":{"content":{"te\\u0078t":"x","text":"y"}}}'],
      ['a key of more than 44 characters', '{"request":{},"response":{},"' + 'k'.repeat(60) + '":{"content":{"text":"z"}}}'],
      ['repeated response and content objects',
        '{"request":{},"response":{"content":{"text":"first"}},"response":{"content":{"text":"second one"},"content":{}}}'],
      ['a response text that is not a string', '{"request":{},"response":{"content":{"text":42,"other":"text"}}}'],
      ['a text below the content object', '{"request":{},"response":{"content":{"x":{"text":"deep"},"y":["text","t"]}}}'],
      ['a text beside the content object', '{"request":{"text":"r"},"response":{"text":"s","content":[{"text":"t"}]},"text":"u"}'],
      ['a response that is an array', '{"request":{},"response":[{"content":{"text":"x"}}]}'],
      ['a response that is null', '{"request":{},"response":null}'],
      ['an entry that is not an object', '[]'],
      ['a trailing comma', '{"request":{},"response":{},}'],
      ['a missing colon', '{"request":{},"response" {}}'],
      ['mismatched brackets', '{"request":{},"response":{"a":[}]}'],
      ['a raw control character', '{"request":{},"response":{"a":"line\nbreak"}}'],
      ['a bad escape', '{"request":{},"response":{"a":"\\x41"}}'],
      ['a bad literal', '{"request":{},"response":{"a":nul}}'],
      ['a bad number', '{"request":{},"response":{"a":01}}'],
      ['a key that is not a string', '{"request":{},"response":{1:2}}'],
      ['a missing comma between values', '{"request":{},"response":{"a":[1 2]}}'],
      ['a second value after the entry', plain + plain],
      ['an unterminated string', '{"request":{},"response":{"a":"open}}'],
    ])('%s', async (_name, entryText) => {
      await expectAgreement(wrap(entryText));
      await expectAgreement(wrap(plain, entryText, plain));
    });

    test('a valid entry reports the same values whichever way it was read', async () => {
      const result = await expectAgreement(wrap(plain, JSON.stringify(entry)));
      expect(result.count).toBe(2);
      expect(result.calls[1].row).toEqual(entry);
      // The entry, request, url, response, content and text.
      expect(result.calls[0]).toMatchObject({ nodes: 6, metadataChars: plain.length - '"body"'.length });
      expect(result.calls[0].range).toEqual([wrap().indexOf(']'), wrap().indexOf(']') + plain.length]);
    });

    test('a response text over the limit is left out the same way', async () => {
      const long = '{"request":{},"response":{"content":{"size":1,"text":"' + 'A'.repeat(40) + '"}}}';
      for (const limit of [0, 6, 41, 42, 43, (index) => (index === 1 ? 100 : 0)]) {
        const result = await expectAgreement(wrap(plain, long, plain), limit);
        expect(result.count).toBe(3);
      }
      const kept = await expectAgreement(wrap(long), 42);
      expect(kept.calls[0].row.response.content.text).toBe('A'.repeat(40));
      const omitted = await expectAgreement(wrap(long), 41);
      expect(omitted.calls[0].row.response.content).toEqual({ size: 1, _networkPlus: { status: 'omitted', reason: expect.any(String) } });
    });

    test('the limits on depth, values and size hold for an entry read whole', async () => {
      // 128 levels are read: the document, log, entries array, entry and response leave 123.
      const nested = (depth) => '{"request":{},"response":{"a":' + '['.repeat(depth) + ']'.repeat(depth) + '}}';
      const deepest = await expectAgreement(wrap(nested(123)), undefined, 97);
      expect(deepest.count).toBe(1);
      expect((await expectAgreement(wrap(nested(124)), undefined, 97)).error).toContain('nested too deeply');
      // The entry, request, headers, response and 65532 header objects.
      const many = (headers) => '{"request":{"headers":[' + '{},'.repeat(headers - 1) + '{}]},"response":{}}';
      const most = await expectAgreement(wrap(many(65532)), undefined, 65536);
      expect(most.calls[0].nodes).toBe(65536);
      expect((await expectAgreement(wrap(many(65533)), undefined, 65536)).error).toContain('too many JSON values');
      const huge = '{"request":{"url":"' + 'A'.repeat(16 * 1024 * 1024) + '"},"response":{}}';
      expect((await expectAgreement(wrap(huge), undefined, 1024 * 1024)).error).toContain('per-entry parsing budget');
    }, 30000);

    test('every chunk size reports what a byte-by-byte read reports, with and without a byte index', async () => {
      const documents = [
        wrap(),
        '\ufeff' + wrap(plain, JSON.stringify(entry), plain),
        wrap(plain, '{"request":{},"response":{"content":{"text":"' + 'A'.repeat(40) + '"}}}', plain),
        wrap(plain, '{"request":{},"response":{"a":[1,]}}', plain),
        wrap(plain).slice(0, -3),
      ];
      for (const value of documents) {
        const bytes = encoder.encode(value);
        for (const limit of [undefined, 20]) {
          const reference = await read(value, 1, limit);
          for (let size = 2; size <= bytes.length + 1; size += 1) {
            expect({ size, ...(await read(value, size, limit)) }).toEqual({ size, ...reference });
          }
          const plainRead = async (size) => {
            const calls = [];
            try {
              return { count: await np.readHarEntries(chunks(value, size), (...args) => calls.push(args), limit), calls };
            } catch (error) {
              return { error: error.message, calls };
            }
          };
          expect(await plainRead(bytes.length)).toEqual(await plainRead(1));
        }
      }
    }, 30000);

    test('a callback failure and the entries before it are the same', async () => {
      const failure = new Error('stop at the second entry');
      for (const chunkBytes of [1, 4096]) {
        const seen = [];
        await expect(np.readHarEntries(chunks(wrap(plain, plain, plain), chunkBytes), (row) => {
          seen.push(row);
          if (seen.length === 2) throw failure;
        })).rejects.toBe(failure);
        expect(seen).toHaveLength(2);
      }
    });
  });
});

// Every uiTextFormat() call site in panel.js whose slot is filled from the
// dictionary, read out of the source rather than remembered. A frame that
// composes a translated noun into a translated sentence is exactly where an
// English space can survive around a Japanese word, and the coverage check in
// the composed-frames test fails the moment a new one is written.
const DICTIONARY_LOOKUPS = [
  'uiText',
  'uiTextFormat',
  'paneSearchLabel',
  'menuHighlightColorLabel',
  'searchColorLabel',
  'menuColumnLabel',
  'localizeBodyReason',
  'localizeImportReason',
  'localizeImportRetentionAction',
];
const DICTIONARY_CALL = new RegExp('\\b(?:' + DICTIONARY_LOOKUPS.join('|') + ')\\s*\\(');

function splitTopLevel(source, separator) {
  const pieces = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index <= source.length; index += 1) {
    const char = source[index];
    if (char && '([{'.indexOf(char) !== -1) depth += 1;
    else if (char && ')]}'.indexOf(char) !== -1) depth -= 1;
    if (index === source.length || (char === separator && depth === 0)) {
      pieces.push(source.slice(start, index));
      start = index + 1;
    }
  }
  return pieces;
}

// The literal keys a call site's first argument can take: a string, a ternary
// of strings, or a parameter of a local helper, resolved through that helper's
// own call sites.
function resolveFrameKeys(keyExpression, source) {
  const literals = keyExpression.match(/'([A-Za-z0-9_]+)'/g);
  if (literals) return literals.map((token) => token.slice(1, -1));
  const name = keyExpression.trim();
  if (!/^[A-Za-z0-9_]+$/.test(name)) return [];
  const helper = new RegExp('(?:const|let|var)\\s+([A-Za-z0-9_]+)\\s*=\\s*\\(\\s*' + name + '\\s*[,)]').exec(source);
  if (!helper) return [];
  const calls = source.match(new RegExp('\\b' + helper[1] + "\\('([A-Za-z0-9_]+)'", 'g')) || [];
  return Array.from(new Set(calls.map((call) => call.replace(/^[^']*'/, '').replace(/'$/, ''))));
}

function composedFrameCallSites(source = PANEL_SOURCE) {
  const sites = [];
  const opener = /uiTextFormat\(/g;
  let match;
  while ((match = opener.exec(source))) {
    const argsStart = match.index + match[0].length;
    let depth = 1;
    let end = argsStart;
    for (; end < source.length; end += 1) {
      if (source[end] === '(') depth += 1;
      else if (source[end] === ')') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    const [keyExpression, ...rest] = splitTopLevel(source.slice(argsStart, end), ',');
    const argument = rest.join(',').trim();
    if (!argument.startsWith('{')) continue;
    const line = source.slice(0, match.index).split(String.fromCharCode(10)).length;
    const keys = resolveFrameKeys(keyExpression, source);
    for (const piece of splitTopLevel(argument.replace(/^\{/, '').replace(/\}$/, ''), ',')) {
      const entry = piece.trim();
      if (!entry) continue;
      const colon = entry.indexOf(':');
      const slot = (colon < 0 ? entry : entry.slice(0, colon)).trim();
      const value = (colon < 0 ? entry : entry.slice(colon + 1)).trim();
      const composed =
        DICTIONARY_CALL.test(value) ||
        (/^[A-Za-z0-9_]+$/.test(value) &&
          new RegExp(
            '(?:const|let|var)\\s+' + value + '\\s*=\\s*[^;\n]*?\\b(?:' + DICTIONARY_LOOKUPS.join('|') + ')\\s*\\(',
          ).test(source));
      if (!composed) continue;
      for (const key of keys) sites.push({ key, slot, line });
    }
  }
  return sites;
}

describe('fmtBytes', () => {
  test('returns empty string for null/undefined/NaN', () => {
    expect(np.fmtBytes(null)).toBe('');
    expect(np.fmtBytes(undefined)).toBe('');
    expect(np.fmtBytes(NaN)).toBe('');
  });

  test('formats bytes correctly', () => {
    expect(np.fmtBytes(0)).toBe('0 B');
    expect(np.fmtBytes(500)).toBe('500 B');
    expect(np.fmtBytes(1024)).toBe('1.0 KB');
    expect(np.fmtBytes(1536)).toBe('1.5 KB');
    expect(np.fmtBytes(10240)).toBe('10 KB');
    expect(np.fmtBytes(1048576)).toBe('1.0 MB');
    expect(np.fmtBytes(1073741824)).toBe('1.0 GB');
  });
});

describe('fmtTime', () => {
  test('returns empty string for null/undefined/NaN', () => {
    expect(np.fmtTime(null)).toBe('');
    expect(np.fmtTime(undefined)).toBe('');
    expect(np.fmtTime(NaN)).toBe('');
  });

  test('formats milliseconds correctly', () => {
    expect(np.fmtTime(0)).toBe('0 ms');
    expect(np.fmtTime(50)).toBe('50 ms');
    expect(np.fmtTime(999)).toBe('999 ms');
    expect(np.fmtTime(1000)).toBe('1.00 s');
    expect(np.fmtTime(1500)).toBe('1.50 s');
    expect(np.fmtTime(12345)).toBe('12.35 s');
  });
});

describe('painted outline footprint', () => {
  test.each([
    ['2px', '-2px', 0],
    ['2px', '-1px', 1],
    ['2px', '0px', 2],
    ['2px', '1px', 3],
    ['none', '-2px', 0],
  ])('derives the external footprint from width %s and offset %s', (outlineWidth, outlineOffset, expected) => {
    expect(np.calculateExternalOutlineFootprint(outlineWidth, outlineOffset)).toBe(expected);
  });
});

describe('status announcement planning', () => {
  test('deduplicates automatic summaries but forces repeated user retry feedback', () => {
    const message = 'Response-body retry failed for request 42.';
    expect(np.planStatusAnnouncement(message, message, false)).toEqual({
      text: message,
      clearFirst: false,
      write: false,
    });
    expect(np.planStatusAnnouncement(message, message, true)).toEqual({
      text: message,
      clearFirst: true,
      write: true,
    });
    expect(np.planStatusAnnouncement('Capturing...', message, false)).toEqual({
      text: message,
      clearFirst: false,
      write: true,
    });
  });
});

describe('safe support summary', () => {
  const validInput = {
    version: '1.6.0',
    edgeMajor: '131',
    osFamily: 'macOS',
    theme: 'system',
    retentionPolicy: 'limited',
    retentionLimit: 5000,
    recording: 'recording',
    localSample: 'inactive',
    colorScheme: 'dark',
    reducedMotion: 'no-preference',
  };

  test('emits the exact allowlisted values in a stable order', () => {
    expect(np.buildSafeSupportSummary(validInput)).toBe(
      [
        'Network+ safe support summary',
        'Network+ version: 1.6.0',
        'Browser: Microsoft Edge 131',
        'OS family: macOS',
        'Theme: system',
        'Retention: limited (5,000 requests)',
        'Recording: recording',
        'Local sample: inactive',
        'Preferred color scheme: dark',
        'Reduced motion preference: no-preference',
        '',
        'This summary intentionally excludes captured traffic. Review it before posting to a public issue.',
      ].join('\n'),
    );
  });

  test('prefers reduced user-agent data and falls back to only Edg major and coarse OS', () => {
    const userAgent =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Edg/131.0.2903.86';
    expect(
      np.parseEdgeMajor(
        { brands: [{ brand: 'Microsoft Edge', version: '132.0.1.4' }], platform: 'macOS' },
        userAgent,
      ),
    ).toBe('132');
    expect(np.parseOsFamily({ platform: 'macOS' }, userAgent)).toBe('macOS');
    expect(np.parseEdgeMajor(null, userAgent)).toBe('131');
    expect(np.parseOsFamily(null, userAgent)).toBe('Windows');
    expect(np.parseOsFamily(null, 'Mozilla/5.0 (X11; Linux x86_64)')).toBe('Linux');
    expect(np.parseOsFamily(null, 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)')).toBe('Other/unknown');
  });

  test('normalizes unavailable media preferences without inspecting global browser state', () => {
    const preferences = np.readSupportMediaPreferences((query) => ({
      matches:
        query === '(prefers-color-scheme: light)' ||
        query === '(prefers-reduced-motion: reduce)',
    }));
    expect(preferences).toEqual({ colorScheme: 'light', reducedMotion: 'reduce' });
    expect(np.readSupportMediaPreferences(null)).toEqual({
      colorScheme: 'unknown',
      reducedMotion: 'unknown',
    });
  });

  test('bounds malformed values and never echoes representative sensitive input', () => {
    const sensitiveValues = [
      'https://customer.example/private?token=secret-value',
      'Authorization: Bearer support-secret',
      '{"password":"body-secret"}',
      'search=customer-name',
      'networkPlus.filterPresets.v1=/tenant/private',
      'Mozilla/5.0 device-42 Edg/131.0.2903.86',
      '/Users/customer/private.har',
    ];
    const summary = np.buildSafeSupportSummary({
      version: sensitiveValues[0],
      edgeMajor: sensitiveValues[5],
      osFamily: sensitiveValues[1],
      theme: sensitiveValues[2],
      retentionPolicy: sensitiveValues[3],
      retentionLimit: sensitiveValues[4],
      recording: sensitiveValues[6],
      localSample: sensitiveValues[0],
      colorScheme: sensitiveValues[1],
      reducedMotion: sensitiveValues[2],
      state: { rows: sensitiveValues },
      rows: sensitiveValues,
      userAgent: sensitiveValues[5],
      storage: sensitiveValues[4],
    });

    for (const sensitiveValue of sensitiveValues) {
      expect(summary).not.toContain(sensitiveValue);
    }
    expect(summary).toContain('Network+ version: unknown');
    expect(summary).toContain('Browser: Microsoft Edge unknown');
    expect(summary).toContain('OS family: Other/unknown');
    expect(summary).toContain('Theme: unknown');
    expect(summary).toContain('Retention: unknown');
    expect(summary).toContain('Recording: unknown');
    expect(summary).toContain('Local sample: unknown');
    expect(summary).toContain('Preferred color scheme: unknown');
    expect(summary).toContain('Reduced motion preference: unknown');
    expect(summary).not.toMatch(
      /(?:URL|Domain|Path|Query|Header|Cookie|Body|Status|Method|Timing|Size|Search|Filter|Preset|Selection|Storage|Error|Log|User-Agent|Platform|Account|Customer|Tenant|Device|Credential|File path):/i,
    );
  });

  test('never returns full browser versions or raw environment strings from parsers', () => {
    const injectedUa =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) customer=contoso.example Edg/131.0.2903.86 Authorization=secret';
    const edgeMajor = np.parseEdgeMajor(null, injectedUa);
    const osFamily = np.parseOsFamily(null, injectedUa);
    const summary = np.buildSafeSupportSummary({ ...validInput, edgeMajor, osFamily });

    expect(edgeMajor).toBe('131');
    expect(osFamily).toBe('macOS');
    expect(summary).not.toContain('131.0.2903.86');
    expect(summary).not.toContain('contoso.example');
    expect(summary).not.toContain('Authorization=secret');
  });

  test('fails malformed environment getters closed without echoing or throwing', () => {
    const hostileInput = {};
    for (const key of Object.keys(validInput)) {
      Object.defineProperty(hostileInput, key, {
        get() {
          throw new Error(`do-not-echo-${key}`);
        },
      });
    }
    const hostileBrand = {};
    Object.defineProperty(hostileBrand, 'brand', {
      get() {
        throw new Error('do-not-echo-brand');
      },
    });

    expect(np.parseEdgeMajor({ brands: [hostileBrand] }, '')).toBe('unknown');
    expect(np.buildSafeSupportSummary(hostileInput)).toBe(
      [
        'Network+ safe support summary',
        'Network+ version: unknown',
        'Browser: Microsoft Edge unknown',
        'OS family: Other/unknown',
        'Theme: unknown',
        'Retention: unknown',
        'Recording: unknown',
        'Local sample: unknown',
        'Preferred color scheme: unknown',
        'Reduced motion preference: unknown',
        '',
        'This summary intentionally excludes captured traffic. Review it before posting to a public issue.',
      ].join('\n'),
    );
  });
});

describe('guided local sample capture', () => {
  const baseTimestamp = Date.parse('2026-01-15T12:00:00.000Z');
  const createNavigationRows = () =>
    np.createSampleCaptureRequests(baseTimestamp).map((request, index) => {
      const row = np.buildRowFromRequest(request, [91, 7, 42][index]);
      row._captureSource = 'sample';
      return row;
    });

  test('generates exactly three deterministic HAR-shaped requests from an injected timestamp', () => {
    const first = np.createSampleCaptureRequests(baseTimestamp);
    const second = np.createSampleCaptureRequests(baseTimestamp);

    expect(first).toEqual(second);
    expect(first).toHaveLength(3);
    expect(first.map((request) => request.startedDateTime)).toEqual([
      '2026-01-15T12:00:00.000Z',
      '2026-01-15T12:00:00.500Z',
      '2026-01-15T12:00:03.500Z',
    ]);
    expect(np.createSampleCaptureRequests()).toEqual(first);
    expect(np.createSampleCaptureRequests(Infinity)).toEqual(first);
  });

  test('covers successful API, slow failure, and cached not-modified scenarios on reserved domains', () => {
    const requests = np.createSampleCaptureRequests(baseTimestamp);
    const [success, failure, cached] = requests;

    expect(requests.map((request) => [request.request.method, request.response.status, request.time])).toEqual([
      ['GET', 200, 184],
      ['POST', 503, 2450],
      ['GET', 304, 24],
    ]);
    for (const request of requests) {
      expect(new URL(request.request.url).hostname.endsWith('.test')).toBe(true);
      const timing = np.calculateTimingSegments(request.timings, request.time);
      expect(timing.segments.reduce((total, segment) => total + segment.duration, 0)).toBe(request.time);
    }
    expect(success.response.content.text).toContain('"source":"local-sample"');
    expect(failure.request.postData.text).toContain('"mode":"sample-preview"');
    expect(failure.response.content.text).toContain('"error":"service_unavailable"');
    expect(failure.timings.wait).toBe(2200);
    expect(cached.response.statusText).toBe('Not Modified');
    expect(cached.response.content.text).toBe('');
    expect(cached.request.headers).toContainEqual({
      name: 'If-None-Match',
      value: '"network-plus-sample-v1"',
    });
  });

  test('derives the guide reveal from the deterministic sample request evidence', () => {
    const evidence = np.deriveSampleGuideEvidence(np.createSampleCaptureRequests(baseTimestamp));

    expect(evidence).toEqual({
      method: 'POST',
      path: '/v1/orders/preview',
      status: 503,
      totalDurationMs: 2450,
      dominantPhase: 'wait',
      dominantPhaseLabel: 'Wait (TTFB)',
      dominantDurationMs: 2200,
      retryHeaderName: 'Retry-After',
      retryAfter: '30',
      limitation: np.TIMING_EVIDENCE_LIMITATION,
    });
    expect(evidence.limitation).toMatch(/definitive root cause on the server/i);
    expect(np.deriveSampleGuideEvidence([])).toBeNull();
    expect(np.deriveSampleGuideEvidence(null)).toBeNull();
  });

  test('plans Timing and Headers destinations from the bounded sample signature rather than row order or ID', () => {
    const rows = createNavigationRows().reverse();
    const timingPlan = np.planSampleEvidenceNavigation({
      sampleCaptureActive: true,
      rows,
      destination: 'timing',
    });
    const headersPlan = np.planSampleEvidenceNavigation({
      sampleCaptureActive: true,
      rows,
      destination: 'headers',
    });

    expect(timingPlan).toEqual({
      available: true,
      reason: '',
      targetRow: expect.objectContaining({
        id: 7,
        method: 'POST',
        domain: 'checkout.network-plus.test',
        path: '/v1/orders/preview',
        status: 503,
      }),
      tabId: 'res-timing',
      tabLabel: 'Timing',
      blockingFilterIds: [],
    });
    expect(headersPlan.targetRow).toBe(timingPlan.targetRow);
    expect(headersPlan.tabId).toBe('res-headers');
    expect(headersPlan.tabLabel).toBe('Headers');
  });

  test('reports only the sample-local column filters that hide the retained target', () => {
    const rows = createNavigationRows();
    const rules = np.deserializeFilterState({
      domain: { mode: 'multiText', conditions: [{ op: 'contains', value: 'api.network-plus.test' }] },
      method: { mode: 'methodSet', include: { GET: true, POST: false } },
      status: { op: 'lt', value: '500' },
      url: { mode: 'urlAdvanced', includeAny: 'network-plus.test', includeAll: '', excludeAny: '' },
    });
    const snapshot = JSON.stringify(rules);
    const plan = np.planSampleEvidenceNavigation({
      sampleCaptureActive: true,
      rows,
      destination: 'timing',
      columns: [{ id: 'domain' }, { id: 'method' }, { id: 'status' }, { id: 'url' }],
      columnFilterRules: rules,
    });

    expect(plan.available).toBe(true);
    expect(plan.blockingFilterIds).toEqual(['domain', 'method', 'status']);
    expect(JSON.stringify(rules)).toBe(snapshot);
  });

  test('does not release malformed regex drafts when navigating sample evidence', () => {
    const rules = np.deserializeFilterState({
      type: { op: 'regex', value: '[' },
      domain: {
        mode: 'multiText',
        conditions: [{ op: 'contains', value: 'api.network-plus.test' }, { op: 'regex', value: '[' }],
      },
    });
    const plan = np.planSampleEvidenceNavigation({
      sampleCaptureActive: true,
      rows: createNavigationRows(),
      destination: 'timing',
      columns: [{ id: 'type' }, { id: 'domain' }],
      columnFilterRules: rules,
    });

    expect(plan.blockingFilterIds).toEqual(['domain']);
    expect(rules.type.value).toBe('[');
    expect(rules.domain.conditions).toHaveLength(2);
  });

  test('fails closed for missing, ambiguous, inactive, real, imported, or non-reserved targets', () => {
    const rows = createNavigationRows();
    const failedRow = rows.find((row) => row.status === 503);
    const withoutFailure = rows.filter((row) => row !== failedRow);

    expect(np.planSampleEvidenceNavigation({
      sampleCaptureActive: false,
      rows,
      destination: 'timing',
    })).toEqual(expect.objectContaining({
      available: false,
      reason: 'sample-inactive',
      targetRow: null,
    }));
    expect(np.planSampleEvidenceNavigation({
      sampleCaptureActive: true,
      rows: withoutFailure,
      destination: 'headers',
    })).toEqual(expect.objectContaining({
      available: false,
      reason: 'target-unavailable',
      tabId: 'res-headers',
    }));

    for (const captureSource of ['live', 'import']) {
      const isolatedRows = createNavigationRows();
      isolatedRows.find((row) => row.status === 503)._captureSource = captureSource;
      expect(np.planSampleEvidenceNavigation({
        sampleCaptureActive: true,
        rows: isolatedRows,
        destination: 'timing',
      }).reason).toBe('target-unavailable');
    }

    const nonReservedRows = createNavigationRows();
    nonReservedRows.find((row) => row.status === 503).url =
      'https://checkout.example.com/v1/orders/preview';
    expect(np.planSampleEvidenceNavigation({
      sampleCaptureActive: true,
      rows: nonReservedRows,
      destination: 'timing',
    }).reason).toBe('target-unavailable');

    const duplicate = { ...failedRow, id: 999 };
    expect(np.planSampleEvidenceNavigation({
      sampleCaptureActive: true,
      rows: rows.concat(duplicate),
      destination: 'timing',
    }).reason).toBe('target-ambiguous');
    expect(np.planSampleEvidenceNavigation({
      sampleCaptureActive: true,
      rows,
      destination: 'preview',
    })).toEqual(expect.objectContaining({
      available: false,
      reason: 'unsupported-destination',
      tabId: null,
    }));
  });

  test('contains no secret-like or customer-like sample values', () => {
    const serialized = JSON.stringify(np.createSampleCaptureRequests(baseTimestamp));

    expect(serialized).not.toMatch(
      /authorization|bearer|password|passwd|client[_-]?secret|access[_-]?token|refresh[_-]?token|api[_-]?key|cookie|set-cookie|@/i,
    );
    expect(serialized).not.toMatch(/\b(?:Jane|John|Acme)\b/i);
  });

  test('builds rows that exercise search, timing, statistics, and sanitized HAR export', () => {
    const rows = np.createSampleCaptureRequests(baseTimestamp).map((request, index) =>
      np.buildRowFromRequest(request, index + 1),
    );

    expect(rows.map((row) => row.domain)).toEqual([
      'api.network-plus.test',
      'checkout.network-plus.test',
      'static.network-plus.test',
    ]);
    expect(np.deepSearchMatch(rows[0], 'local-sample', {
      url: true,
      reqBody: true,
      resBody: true,
      reqHeaders: true,
      resHeaders: true,
    })).toBe(true);
    expect(np.deepSearchMatch(rows[1], 'service_unavailable', {
      url: false,
      reqBody: false,
      resBody: true,
      reqHeaders: false,
      resHeaders: false,
    })).toBe(true);
    expect(np.computeStats(rows)).toEqual(expect.objectContaining({
      count: 3,
      avgDuration: 886,
      minDuration: 24,
      maxDuration: 2450,
    }));

    const sanitizedHar = np.sanitizeHar(np.buildHarLogFromRows(rows));
    expect(sanitizedHar.log.entries).toHaveLength(3);
    expect(sanitizedHar.log.entries.map((entry) => entry.response.status)).toEqual([200, 503, 304]);
    expect(JSON.stringify(sanitizedHar)).toContain(np.REDACTION_MARKER);
    expect(JSON.stringify(sanitizedHar)).not.toContain('local-only');
  });

  test('uses total rows rather than filtered rows to decide whether the sample action is available', () => {
    expect(np.getEmptyStateMode(0, 0)).toBe('capture');
    expect(np.getEmptyStateMode(0, 3)).toBe('capture');
    expect(np.getEmptyStateMode(3, 0)).toBe('filtered');
    expect(np.getEmptyStateMode(3, 2)).toBe('hidden');
  });

  test('removes grid controls from the tab order only for capture-empty state', () => {
    expect(np.getGridControlTabIndex(0, 0)).toBe(-1);
    expect(np.getGridControlTabIndex(0, 3)).toBe(-1);
    expect(np.getGridControlTabIndex(3, 0)).toBe(0);
    expect(np.getGridControlTabIndex(3, 2)).toBe(0);
  });

  test('plans guarded entry and restores either prior recording state on exit', () => {
    expect(np.planSampleCaptureTransition({
      active: false,
      paused: false,
      previousPaused: false,
      rowCount: 0,
    }, 'enter')).toEqual({
      active: true,
      paused: true,
      previousPaused: false,
      changed: true,
    });
    expect(np.planSampleCaptureTransition({
      active: false,
      paused: true,
      previousPaused: false,
      rowCount: 0,
    }, 'enter')).toEqual({
      active: true,
      paused: true,
      previousPaused: true,
      changed: true,
    });
    expect(np.planSampleCaptureTransition({
      active: true,
      paused: true,
      previousPaused: false,
      rowCount: 0,
    }, 'enter').changed).toBe(false);
    expect(np.planSampleCaptureTransition({
      active: false,
      paused: false,
      previousPaused: false,
      rowCount: 1,
    }, 'enter').changed).toBe(false);
    expect(np.planSampleCaptureTransition({
      active: true,
      paused: true,
      previousPaused: false,
      rowCount: 0,
    }, 'exit')).toEqual({
      active: false,
      paused: false,
      previousPaused: false,
      changed: true,
    });
    expect(np.planSampleCaptureTransition({
      active: true,
      paused: true,
      previousPaused: true,
      rowCount: 0,
    }, 'exit')).toEqual({
      active: false,
      paused: true,
      previousPaused: false,
      changed: true,
    });
  });

  test('plans an explicit exit only for the complete retained local sample signature', () => {
    const rows = createNavigationRows();

    expect(np.planSampleCaptureExit({
      sampleCaptureActive: true,
      rows,
    })).toEqual({
      available: true,
      reason: '',
      rows,
    });
    expect(np.planSampleCaptureExit({
      sampleCaptureActive: false,
      rows,
    })).toEqual({
      available: false,
      reason: 'sample-inactive',
      rows: [],
    });
    expect(np.planSampleCaptureExit({
      sampleCaptureActive: true,
      rows: rows.slice(0, 2),
    })).toEqual({
      available: false,
      reason: 'sample-incomplete',
      rows: [],
    });

    const importedRows = createNavigationRows();
    importedRows[0]._captureSource = 'import';
    expect(np.planSampleCaptureExit({
      sampleCaptureActive: true,
      rows: importedRows,
    }).reason).toBe('sample-provenance-mismatch');

    const alteredRows = createNavigationRows();
    alteredRows[0].url = 'https://api.example.com/v1/projects/demo?view=summary';
    expect(np.planSampleCaptureExit({
      sampleCaptureActive: true,
      rows: alteredRows,
    }).reason).toBe('sample-signature-mismatch');

    expect(np.planSampleCaptureExit({
      sampleCaptureActive: true,
      rows: [rows[0], rows[0], rows[2]],
    }).reason).toBe('sample-signature-mismatch');
  });

  test('temporarily defaults non-default filters and restores an isolated exact snapshot', () => {
    const currentRules = np.deserializeFilterState({
      url: { mode: 'urlAdvanced', includeAny: 'api', includeAll: '', excludeAny: 'health' },
      method: { mode: 'methodSet', include: { GET: true, POST: false } },
      status: { op: 'gte', value: '400' },
    });
    const entered = np.planSampleCaptureFilterTransition(currentRules, null, 'enter');

    expect(np.countActiveColumnFilters(currentRules)).toBe(3);
    expect(np.countActiveColumnFilters(entered.columnFilterRules)).toBe(0);
    expect(entered.previousColumnFilterRules).toEqual(currentRules);
    expect(entered.previousColumnFilterRules).not.toBe(currentRules);
    expect(entered.previousColumnFilterRules.url).not.toBe(currentRules.url);

    entered.columnFilterRules.url.value = 'temporary sample mutation';
    expect(entered.previousColumnFilterRules.url).toEqual(currentRules.url);

    const exited = np.planSampleCaptureFilterTransition(
      entered.columnFilterRules,
      entered.previousColumnFilterRules,
      'exit',
    );
    expect(exited.columnFilterRules).toEqual(currentRules);
    expect(exited.previousColumnFilterRules).toBeNull();
    expect(np.countActiveColumnFilters(exited.columnFilterRules)).toBe(3);
  });

  test('takes a fresh filter snapshot on every sample entry', () => {
    const firstRules = np.deserializeFilterState({
      domain: { mode: 'multiText', conditions: [{ op: 'contains', value: 'first.test' }] },
    });
    const firstEntry = np.planSampleCaptureFilterTransition(firstRules, null, 'enter');
    const firstExit = np.planSampleCaptureFilterTransition(
      firstEntry.columnFilterRules,
      firstEntry.previousColumnFilterRules,
      'exit',
    );
    const secondRules = np.deserializeFilterState(firstExit.columnFilterRules);
    secondRules.domain.conditions[0].value = 'second.test';
    const secondEntry = np.planSampleCaptureFilterTransition(
      secondRules,
      firstEntry.previousColumnFilterRules,
      'enter',
    );

    expect(secondEntry.previousColumnFilterRules.domain.conditions[0].value).toBe('second.test');
    expect(secondEntry.previousColumnFilterRules).not.toEqual(firstEntry.previousColumnFilterRules);
    expect(np.countActiveColumnFilters(secondEntry.columnFilterRules)).toBe(0);
  });

  test('formats accurate remaining counts after partial sample removal', () => {
    expect(np.formatSampleCaptureRemainingStatus(2)).toBe(
      'Local sample capture: 2 synthetic requests remain. Live recording is paused; Clear exits sample mode.',
    );
    expect(np.formatSampleCaptureRemainingStatus(1)).toBe(
      'Local sample capture: 1 synthetic request remains. Live recording is paused; Clear exits sample mode.',
    );
  });

  test('does not touch network or storage APIs while generating sample data', () => {
    const previousFetch = global.fetch;
    const previousXhr = global.XMLHttpRequest;
    global.fetch = jest.fn();
    global.XMLHttpRequest = jest.fn();
    jest.clearAllMocks();

    try {
      np.createSampleCaptureRequests(baseTimestamp);
      expect(global.fetch).not.toHaveBeenCalled();
      expect(global.XMLHttpRequest).not.toHaveBeenCalled();
      expect(chrome.storage.local.get).not.toHaveBeenCalled();
      expect(chrome.storage.local.set).not.toHaveBeenCalled();
      expect(localStorage.getItem).not.toHaveBeenCalled();
      expect(localStorage.setItem).not.toHaveBeenCalled();
    } finally {
      global.fetch = previousFetch;
      global.XMLHttpRequest = previousXhr;
    }
  });
});

describe('extractUrlParts', () => {
  test('extracts domain and path from valid URL', () => {
    const result = np.extractUrlParts('https://example.com/api/data?q=1');
    expect(result.domain).toBe('example.com');
    expect(result.path).toBe('/api/data?q=1');
  });

  test('handles URL with port', () => {
    const result = np.extractUrlParts('http://localhost:3000/test');
    expect(result.domain).toBe('localhost:3000');
    expect(result.path).toBe('/test');
  });

  test('returns fallback for invalid URL', () => {
    const result = np.extractUrlParts('not-a-url');
    expect(result.domain).toBe('');
    expect(result.path).toBe('not-a-url');
  });

  // A blob: URL embeds the origin that created it. Split as if it were
  // hierarchical it reads as a request to that origin, which never happened.
  test('names the scheme instead of blanking the domain for opaque URLs', () => {
    const blob = np.extractUrlParts('blob:https://cdn.example.test/5d76341a-9c1e-4f2b');
    expect(blob.domain).toBe('blob:');
    expect(blob.path).toBe('https://cdn.example.test/5d76341a-9c1e-4f2b');

    const data = np.extractUrlParts('data:text/html;base64,PGh0bWw+');
    expect(data.domain).toBe('data:');
    expect(data.path).toBe('text/html;base64,PGh0bWw+');

    expect(np.extractUrlParts('about:blank').domain).toBe('about:');
    // A real host still wins, including one that only differs by scheme.
    expect(np.extractUrlParts('https://cdn.example.test/a').domain).toBe('cdn.example.test');
  });

  // Plain http(s) URLs are split without parsing each one. What URL itself
  // reports stays the reference for every URL, plain or not.
  describe('agrees with URL', () => {
    const viaUrl = (url) => {
      let u;
      try {
        u = new URL(url);
      } catch (error) {
        expect(error).toBeInstanceOf(TypeError);
        return { domain: '', path: url };
      }
      const path = u.pathname + (u.search || '');
      return u.host ? { domain: u.host, path } : { domain: u.protocol, path };
    };
    const origins = [
      'https://example.test', 'http://example.test', 'https://EXAMPLE.Test', 'HTTPS://example.test', 'https://example.test:443',
      'http://example.test:80', 'https://example.test:8443', 'http://example.test:0080', 'https://example.test:99999',
      'https://user:secret@example.test', 'https://user@example.test:444', 'https://[::1]:3000', 'https://[2001:DB8::1]',
      'https://127.1', 'https://0x7f.1', 'https://1.2.3.4.5', 'https://例え.test', 'https://xn--r8jz45g.test', 'https://xn--.test',
      'https://ex%61mple.test', 'https://example.test.', 'https://a b.test', 'https://exa\tmple.test', 'https://a\\b.test',
      'https://', 'https:/example.test', 'https:example.test', 'http:///example.test', 'httpx://example.test', 'ftp://example.test',
      'ws://example.test', ' https://example.test', 'https://exam\u0001ple.test', 'https://example.test:port', 'https://a..b',
      'https://-a-.test', 'https://a_b.test', 'https://my--site.test',
    ];
    const rests = [
      '', '/', '/a', '/a/b.json', '/a//b', '//double/slash', '/a/', '/~user/file-name_1.v2', '/A/B/C', '/a?', '/a??', '/a?x=1',
      '/?x=1&y=%20z+w', '?x=1', '/a?x=/./b', '/a/./b', '/a/../b', '/a/.', '/a/..', '/.well-known/x', '/a/.hidden', '/a/...',
      '/a/%2e/b', '/a/%2E%2e/b', '/a%20b', '/a b', '/a"b', '/a<b>', '/a`b', '/a{b}', "/a'b", "/a?q='x'", '/a?q="x"', '/a?q=<x>',
      '/a?q=x y', '/a#frag', '/a?x=1#frag', '/a\\b', '/a\tb', '/a\nb', '/日本語', '/a?q=日本', '/a;p=1', '/a:b@c', '/a!$&()*+,=',
      '/a?x=!$()*,:;@', '/a?x=[1]', '/a?x={1}|^', '/a|b', '/a^b', '/a[b]', '/%', '/a?%', '/a?%zz',
    ];

    test('for every pairing of origin and path, including the ones URL rewrites or rejects', () => {
      for (const origin of origins) {
        for (const rest of rests) {
          const url = origin + rest;
          expect({ url, ...np.extractUrlParts(url) }).toEqual({ url, ...viaUrl(url) });
        }
      }
    });

    test('for generated URLs and for values that are not URLs', () => {
      const pieces = ['/', '/', 'a', 'B', '0', '-', '.', '..', '_', '~', '%', '%2e', '%41', '?', '&', '=', '+', ':', '@', ';', ',',
        '!', '$', '(', ')', '*', "'", '"', ' ', '#', '\\', '<', '{', '[', 'é', 'items', 'v1'];
      let seed = 20261229;
      // The high bits: the low bits of this generator repeat after a few steps.
      const next = (bound) => {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        return Math.floor((seed / 2147483648) * bound);
      };
      for (let round = 0; round < 4000; round += 1) {
        let url = origins[next(8)];
        for (let length = next(10); length > 0; length -= 1) url += pieces[next(pieces.length)];
        expect({ url, ...np.extractUrlParts(url) }).toEqual({ url, ...viaUrl(url) });
      }
      for (const value of ['', 'http', 'https', 'http:', 'https://', 'httpabc', null, undefined, 0, 42, {}, []]) {
        expect(np.extractUrlParts(value)).toEqual(viaUrl(value));
      }
    });

    test('parses a plain origin once and an origin with credentials every time', () => {
      const OriginalURL = global.URL;
      const parsed = [];
      global.URL = class CountedURL extends OriginalURL {
        constructor(value) {
          super(value);
          parsed.push(value);
        }
      };
      try {
        expect(np.extractUrlParts('https://once.example.test/a')).toEqual({ domain: 'once.example.test', path: '/a' });
        expect(np.extractUrlParts('https://once.example.test/b?x=1')).toEqual({ domain: 'once.example.test', path: '/b?x=1' });
        expect(parsed).toEqual(['https://once.example.test/']);
        parsed.length = 0;
        const secret = 'https://user:secret@once.example.test/a';
        expect(np.extractUrlParts(secret)).toEqual({ domain: 'once.example.test', path: '/a' });
        expect(np.extractUrlParts(secret)).toEqual({ domain: 'once.example.test', path: '/a' });
        expect(parsed).toEqual([secret, secret]);
        // Longer than a host name can be: parsed whole, every time.
        const long = 'https://' + 'a'.repeat(300) + '.example.test/a';
        np.extractUrlParts(long);
        np.extractUrlParts(long);
        expect(parsed.slice(2)).toEqual([long, long]);
        // An emptied list forgets the origins, on Clear as well as on removal.
        parsed.length = 0;
        np.forgetPlainUrlOrigins();
        expect(np.extractUrlParts('https://once.example.test/c')).toEqual({ domain: 'once.example.test', path: '/c' });
        expect(parsed).toEqual(['https://once.example.test/']);
        for (const name of ['removeRowsFromState', 'detachStoredRowsForClearUndo']) {
          const start = PANEL_SOURCE.indexOf('\n  function ' + name + '(');
          expect(start).toBeGreaterThan(0);
          expect(PANEL_SOURCE.slice(start, PANEL_SOURCE.indexOf('\n  }\n', start))).toContain('forgetPlainUrlOrigins();');
        }
      } finally {
        global.URL = OriginalURL;
      }
    });

    test('with more origins than are remembered', () => {
      for (let index = 0; index < 5000; index += 1) {
        const url = 'https://Host' + index + '.example.test:443/items/' + index + '?page=' + (index % 7);
        expect(np.extractUrlParts(url)).toEqual({ domain: 'host' + index + '.example.test', path: '/items/' + index + '?page=' + (index % 7) });
      }
      expect(np.extractUrlParts('https://Host1.example.test:443/again')).toEqual({ domain: 'host1.example.test', path: '/again' });
    });
  });
});

describe('formatInitiator', () => {
  test('returns "(unknown)" for null/undefined', () => {
    expect(np.formatInitiator(null)).toEqual({ text: '(unknown)', typeLabel: '' });
    expect(np.formatInitiator(undefined)).toEqual({ text: '(unknown)', typeLabel: '' });
  });

  test('returns "HTML Parser" for parser type', () => {
    expect(np.formatInitiator({ type: 'parser' })).toEqual({ text: 'HTML Parser', typeLabel: 'HTML' });
  });

  test('returns script info with call frames', () => {
    const result = np.formatInitiator({
      type: 'script',
      stack: {
        callFrames: [
          { functionName: 'fetchData', url: 'https://example.com/app.js', lineNumber: 42 },
        ],
      },
    });
    expect(result.text).toBe('JS: app.js:42');
    expect(result.url).toBe('https://example.com/app.js');
    expect(result.lineNumber).toBe(42);
    expect(result.typeLabel).toBe('JS');
  });

  test('returns "JavaScript" when no call frames', () => {
    expect(np.formatInitiator({ type: 'script' })).toEqual({ text: 'JavaScript', typeLabel: 'JS' });
    expect(np.formatInitiator({ type: 'script', stack: { callFrames: [] } })).toEqual({
      text: 'JavaScript',
      typeLabel: 'JS',
    });
  });

  test('returns descriptive text for known types', () => {
    expect(np.formatInitiator({ type: 'preflight' })).toEqual({ text: 'CORS Preflight', typeLabel: 'CORS' });
    expect(np.formatInitiator({ type: 'preload' })).toEqual({ text: 'Preload', typeLabel: 'Preload' });
  });
});

describe('parseQueryString', () => {
  test('parses query parameters from URL', () => {
    const result = np.parseQueryString('https://example.com/?foo=bar&baz=qux');
    expect(result).toEqual([
      { name: 'foo', value: 'bar' },
      { name: 'baz', value: 'qux' },
    ]);
  });

  test('returns empty array for URL without query', () => {
    expect(np.parseQueryString('https://example.com/')).toEqual([]);
  });

  test('returns empty array for invalid URL', () => {
    expect(np.parseQueryString('not-a-url')).toEqual([]);
  });
});

describe('guessMimeType', () => {
  test('extracts content-type from response headers', () => {
    const row = {
      responseHeaders: [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }],
      type: 'text/html',
    };
    expect(np.guessMimeType(row)).toBe('application/json');
  });

  test('falls back to row.type when no content-type header', () => {
    const row = { responseHeaders: [], type: 'text/html' };
    expect(np.guessMimeType(row)).toBe('text/html');
  });

  test('falls back to application/octet-stream when no type', () => {
    const row = { responseHeaders: [] };
    expect(np.guessMimeType(row)).toBe('application/octet-stream');
  });
});

describe('toHarHeaders', () => {
  test('converts header array to HAR format', () => {
    const headers = [
      { name: 'Content-Type', value: 'text/html' },
      { name: 'X-Custom', value: null },
    ];
    expect(np.toHarHeaders(headers)).toEqual([
      { name: 'Content-Type', value: 'text/html' },
      { name: 'X-Custom', value: '' },
    ]);
  });

  test('returns empty array for null/undefined', () => {
    expect(np.toHarHeaders(null)).toEqual([]);
    expect(np.toHarHeaders(undefined)).toEqual([]);
  });
});

describe('getRequestEpoch and compareRequestTimes', () => {
  test('uses captured ISO timestamps for chronological values', () => {
    const earlier = np.getRequestEpoch('2026-07-19T01:00:00.000Z');
    const later = np.getRequestEpoch('2026-07-19T12:00:00.000+09:00');
    expect(earlier).toBe(Date.parse('2026-07-19T01:00:00.000Z'));
    expect(later).toBe(Date.parse('2026-07-19T03:00:00.000Z'));
    expect(earlier).toBeLessThan(later);
  });

  test('supports stable numeric fallbacks for invalid timestamps', () => {
    expect(np.getRequestEpoch('not-a-date', 42)).toBe(42);
    expect(np.getRequestEpoch(null, 17)).toBe(17);
    expect(np.getRequestEpoch(undefined, NaN)).toBe(0);
  });

  test('compares client and server epochs for ascending and descending sorts', () => {
    const earlier = { clientStartEpoch: 1000, serverDoneEpoch: 1200 };
    const later = { clientStartEpoch: 2000, serverDoneEpoch: 2600 };
    expect(np.compareRequestTimes(earlier, later, 'clientStart')).toBeLessThan(0);
    expect(np.compareRequestTimes(earlier, later, 'serverDone')).toBeLessThan(0);
    expect(np.compareRequestTimes(earlier, later, 'clientStart') * -1).toBeGreaterThan(0);
    expect(np.compareRequestTimes({}, later, 'clientStart')).toBeGreaterThan(0);
    expect(np.compareRequestTimes(earlier, later, 'method')).toBe(0);
  });
});

describe('calculateTimingSegments', () => {
  test('subtracts SSL from connect without changing the captured total', () => {
    const result = np.calculateTimingSegments(
      { blocked: 10, dns: 20, connect: 100, ssl: 40, send: 5, wait: 60, receive: 25 },
      220,
    );
    const durations = Object.fromEntries(result.segments.map((segment) => [segment.label, segment.duration]));
    expect(durations.connect).toBe(60);
    expect(durations.ssl).toBe(40);
    expect(result.segments.reduce((sum, segment) => sum + segment.duration, 0)).toBe(220);
    expect(result.total).toBe(220);
    expect(result.segments.map((segment) => segment.label)).toEqual([
      'blocked',
      'dns',
      'connect',
      'ssl',
      'send',
      'wait',
      'receive',
    ]);
  });

  test('keeps connect intact without SSL and handles invalid values', () => {
    const result = np.calculateTimingSegments({ connect: 25, ssl: -1, wait: NaN }, NaN);
    const connect = result.segments.find((segment) => segment.label === 'connect');
    const ssl = result.segments.find((segment) => segment.label === 'ssl');
    expect(connect).toEqual({ label: 'connect', duration: 25, available: true });
    expect(ssl).toEqual({ label: 'ssl', duration: 0, available: false });
    expect(result.total).toBe(25);
  });

  test('never produces a negative exclusive connect duration', () => {
    const result = np.calculateTimingSegments({ connect: 10, ssl: 20 }, 20);
    expect(result.segments.find((segment) => segment.label === 'connect').duration).toBe(0);
  });
});

describe('planTimingTable', () => {
  // Every shape the pane can be handed: phases that account for the reported
  // duration exactly, phases that fall short of it, phases that overrun it,
  // a capture with nothing at all, and one whose only phase is a genuine zero.
  const SHAPES = [
    ['exact', { blocked: 10, dns: 20, connect: 100, ssl: 40, send: 5, wait: 60, receive: 25 }, 220],
    ['short of the reported duration', { blocked: 1, dns: 2, connect: 3, send: 4, wait: 20, receive: 5 }, 40],
    ['past the reported duration', { blocked: 50, wait: 100, receive: 50 }, 120],
    ['nothing reported', {}, 0],
    ['a single genuine zero', { wait: 0 }, 0],
    ['sub-millisecond phases', { dns: 0.4, wait: 0.6 }, 1],
  ];

  test.each(SHAPES)('shares sum to 100%% of the span for %s', (_name, timings, duration) => {
    const plan = np.planTimingTable(timings, duration);
    const sum = plan.rows.reduce((total, row) => total + row.sharePct, 0) + plan.unaccountedSharePct;
    // A span of zero has no whole to take a share of; anything else adds up.
    expect([plan.span > 0, Math.abs(sum - (plan.span > 0 ? 100 : 0)) < 1e-9]).toEqual([
      plan.span > 0,
      true,
    ]);
  });

  test.each(SHAPES)('offsets accumulate and no bar leaves the track for %s', (_name, timings, duration) => {
    const plan = np.planTimingTable(timings, duration);
    let runningTotal = 0;
    for (const row of plan.rows) {
      // Each row starts exactly where the phase before it ended — the previous
      // offset plus the previous share, not merely somewhere at or past it. A
      // monotonic check alone passed bars that crept forward by half a share.
      expect([row.phase, Math.abs(row.offsetPct - runningTotal) < 1e-9]).toEqual([row.phase, true]);
      expect([row.phase, row.offsetPct + row.widthPct <= 100 + 1e-9]).toEqual([row.phase, true]);
      runningTotal += row.sharePct;
    }
    // The remainder row starts where the last phase ended, for the same reason.
    expect(Math.abs(plan.unaccountedOffsetPct - runningTotal) < 1e-9).toBe(true);
    expect(plan.unaccountedOffsetPct + plan.unaccountedSharePct).toBeLessThanOrEqual(100 + 1e-9);
  });

  test('offsets are exactly the running total of the phases before each row', () => {
    const plan = np.planTimingTable(
      { blocked: 10, dns: 20, connect: 100, ssl: 40, send: 5, wait: 60, receive: 25 },
      220,
    );
    // connect is 100 - 40 of TLS, so the span is 220 and each offset is the
    // sum of the shares above it.
    expect(plan.span).toBe(220);
    expect(plan.rows.map((row) => Number(row.offsetPct.toFixed(4)))).toEqual([
      0,
      Number(((10 / 220) * 100).toFixed(4)),
      Number(((30 / 220) * 100).toFixed(4)),
      Number(((90 / 220) * 100).toFixed(4)),
      Number(((130 / 220) * 100).toFixed(4)),
      Number(((135 / 220) * 100).toFixed(4)),
      Number(((195 / 220) * 100).toFixed(4)),
    ]);
    expect(plan.hasUnaccounted).toBe(false);
    expect(plan.totalSharePct).toBe(100);
  });

  test('a phase never reported and a phase reported as zero are both muted but not the same claim', () => {
    const plan = np.planTimingTable({ blocked: 0, dns: -1, wait: 20 }, 20);
    const byPhase = Object.fromEntries(plan.rows.map((row) => [row.phase, row]));
    // Both are muted and neither draws a bar...
    expect([byPhase.blocked.muted, byPhase.dns.muted]).toEqual([true, true]);
    expect([byPhase.blocked.widthPct, byPhase.dns.widthPct]).toEqual([0, 0]);
    // ...but only one of them is a measurement the capture actually made.
    expect([byPhase.blocked.available, byPhase.dns.available]).toEqual([true, false]);
    expect(byPhase.wait.muted).toBe(false);
    expect(byPhase.wait.sharePct).toBe(100);
  });

  test('the duration no phase accounts for becomes a row rather than a gap', () => {
    const plan = np.planTimingTable({ blocked: 1, dns: 2, connect: 3, send: 4, wait: 20, receive: 5 }, 40);
    expect(plan.segmentTotal).toBe(35);
    expect(plan.span).toBe(40);
    expect(plan.hasUnaccounted).toBe(true);
    expect(plan.unaccounted).toBe(5);
    expect(plan.unaccountedSharePct).toBe(12.5);
    expect(plan.unaccountedOffsetPct).toBe(87.5);
    expect(plan.totalSharePct).toBe(100);
  });

  test('float residue under a microsecond is not reported as an unaccounted row', () => {
    const plan = np.planTimingTable({ wait: 19.9999995 }, 20);
    expect(plan.unaccounted).toBeGreaterThan(0);
    expect(plan.hasUnaccounted).toBe(false);
  });

  test('phases that sum past the reported duration show it in the Total share', () => {
    const plan = np.planTimingTable({ blocked: 50, wait: 100, receive: 50 }, 120);
    expect(plan.segmentTotal).toBe(200);
    expect(plan.span).toBe(200);
    expect(plan.hasUnaccounted).toBe(false);
    // The Total row still reports the row's own duration; its share is what
    // marks that the phases claim more time than the request took.
    expect(plan.total).toBe(120);
    expect(plan.totalSharePct).toBe(60);
  });

  test('a capture with no usable timing at all plans a table of muted rows', () => {
    const plan = np.planTimingTable(null, NaN);
    expect(plan.rows).toHaveLength(7);
    expect(plan.rows.every((row) => row.muted && !row.available && row.widthPct === 0)).toBe(true);
    expect([plan.span, plan.hasUnaccounted, plan.totalSharePct]).toEqual([0, false, 0]);
  });

  test('says whether any phase was reported, so the pane can collapse to one line when none was', () => {
    // No phases at all — with or without a reported duration — is one fact,
    // not seven "not reported" rows under a bar that is 100% unaccounted.
    expect(np.planTimingTable(null, NaN).phasesReported).toBe(false);
    expect(np.planTimingTable({}, 0).phasesReported).toBe(false);
    expect(np.planTimingTable({}, 40).phasesReported).toBe(false);
    expect(np.planTimingTable({ dns: -1, connect: -1 }, 40).phasesReported).toBe(false);
    // A single phase, even a genuine zero, is a report.
    expect(np.planTimingTable({ wait: 0 }, 0).phasesReported).toBe(true);
    expect(np.planTimingTable({ blocked: 1, dns: -1 }, 40).phasesReported).toBe(true);
  });
});

describe('planInspectorTimingOverview', () => {
  test.each([
    [null, NaN],
    [{}, 120],
    [{ blocked: -1, dns: -1 }, 120],
    [{ wait: 0 }, 0],
    [{ wait: -1, receive: 0 }, 0],
  ])('hides an overview without measured positive phases for %j', (timings, total) => {
    expect(np.planInspectorTimingOverview(timings, total)).toEqual({
      visible: false,
      segments: [],
    });
  });

  test('aligns an exact reported duration with the real phase data', () => {
    expect(np.planInspectorTimingOverview({ wait: 80, receive: 20 }, 100)).toEqual({
      visible: true,
      labelKey: 'detailsTimingOverview',
      duration: 100,
      segments: [
        { phase: 'wait', widthPct: 80 },
        { phase: 'receive', widthPct: 20 },
      ],
    });
  });

  test('leaves a visible unaccounted remainder rather than attributing missing time', () => {
    expect(np.planInspectorTimingOverview({ dns: 10, wait: 20 }, 40)).toEqual({
      visible: true,
      labelKey: 'detailsTimingOverview',
      duration: 40,
      segments: [
        { phase: 'dns', widthPct: 25 },
        { phase: 'wait', widthPct: 50 },
        { phase: 'unaccounted', widthPct: 25 },
      ],
    });
  });

  test('a canceled or incomplete capture never calls the phase sum a reported total', () => {
    for (const [timings, duration, sum] of [
      [{ blocked: 30, wait: 50 }, 40, 80],
      [{ blocked: 30, wait: 50 }, NaN, 80],
      [{ blocked: -1, wait: 50 }, -1, 50],
    ]) {
      const plan = np.planInspectorTimingOverview(timings, duration);
      expect(plan.visible).toBe(true);
      expect(plan.labelKey).toBe('detailsTimingPhaseSum');
      expect(plan.duration).toBe(sum);
      expect(plan.segments.reduce((value, segment) => value + segment.widthPct, 0)).toBeCloseTo(100);
    }
  });

  test('nonzero sub-millisecond evidence remains measurable instead of rounding to zero', () => {
    const plan = np.planInspectorTimingOverview({ dns: 0.4, wait: 0 }, 0.4);
    expect(plan).toMatchObject({
      visible: true,
      labelKey: 'detailsTimingOverview',
      duration: 0.4,
      segments: [{ phase: 'dns', widthPct: 100 }],
    });
    expect(np.formatTimingDuration(plan.duration)).toBe('< 1 ms');
  });
});

describe('timing table formatters', () => {
  // fmtTime rounds, so a phase that took time can render as '0 ms'. Stated
  // over a matrix rather than at one value: the property is that no non-zero
  // duration is ever rendered as a bare zero.
  const SUB_MS = [0.001, 0.04, 0.1, 0.25, 0.4, 0.49, 0.499];
  const ROUNDS_UP = [0.5, 0.51, 0.9, 1, 1.4];

  test.each(SUB_MS)('%p ms is marked as below the formatter resolution, never as 0 ms', (ms) => {
    expect(np.fmtTime(ms)).toBe('0 ms');
    expect(np.formatTimingDuration(ms)).toBe('< 1 ms');
  });

  test.each(ROUNDS_UP)('%p ms keeps the plain formatting', (ms) => {
    expect(np.formatTimingDuration(ms)).toBe(np.fmtTime(ms));
    expect(np.formatTimingDuration(ms)).not.toBe('< 1 ms');
  });

  test('a genuine zero is a zero, and an absent duration formats to nothing', () => {
    expect(np.formatTimingDuration(0)).toBe('0 ms');
    expect(np.formatTimingDuration(-1)).toBe('');
    expect(np.formatTimingDuration(NaN)).toBe('');
    expect(np.formatTimingDuration(null)).toBe('');
    expect(np.formatTimingDuration(1500)).toBe('1.50 s');
  });

  test.each([0.0001, 0.004, 0.01, 0.049])('a %p%% share is marked, never rendered as 0.0%%', (pct) => {
    expect(pct.toFixed(1)).toBe('0.0');
    expect(np.formatTimingShare(pct)).toBe('< 0.1%');
  });

  test.each([
    [0, '0.0%'],
    [0.05, '0.1%'],
    [12.5, '12.5%'],
    [99.62, '99.6%'],
    [100, '100.0%'],
  ])('a %p%% share renders as %p', (pct, expected) => {
    expect(np.formatTimingShare(pct)).toBe(expected);
  });

  test('an absent share formats to nothing', () => {
    expect(np.formatTimingShare(NaN)).toBe('');
    expect(np.formatTimingShare(-1)).toBe('');
    expect(np.formatTimingShare(null)).toBe('');
  });
});

describe('timing phase guidance', () => {
  test('defines each displayed phase without changing the timing calculation contract', () => {
    const expectedLabels = {
      blocked: 'Blocked',
      dns: 'DNS',
      connect: 'Connect',
      ssl: 'TLS (SSL)',
      send: 'Send',
      wait: 'Wait (TTFB)',
      receive: 'Receive',
    };
    for (const [phase, label] of Object.entries(expectedLabels)) {
      expect(np.getTimingPhaseGuidance(phase)).toEqual(
        expect.objectContaining({ label, description: expect.any(String) }),
      );
    }
    expect(np.getTimingPhaseGuidance('connect').description).toContain('not counted twice');
    expect(np.getTimingPhaseGuidance('wait').description).toContain('TTFB');
  });

  // The names are the table's key column now, not a collapsed guide's, so
  // they translate. English stays byte-identical to the guidance labels; the
  // acronyms are kept as they are in Japanese; an undocumented key is itself.
  test('the displayed phase names translate through the dictionary, acronyms kept', () => {
    np.applyLanguage('en');
    for (const phase of ['blocked', 'dns', 'connect', 'ssl', 'send', 'wait', 'receive']) {
      expect([phase, np.timingPhaseLabel(phase)]).toEqual([phase, np.getTimingPhaseGuidance(phase).label]);
    }
    expect(np.timingPhaseLabel('_blocked_queueing')).toBe('_blocked_queueing');
    np.applyLanguage('ja');
    expect(
      ['blocked', 'dns', 'connect', 'ssl', 'send', 'wait', 'receive'].map((phase) => np.timingPhaseLabel(phase)),
    ).toEqual(['ブロック', 'DNS', '接続', 'TLS (SSL)', '送信', '待機 (TTFB)', '受信']);
    // The sub-tenth share marker keeps the digit column's shape in both
    // languages: a numeral, not prose, right-aligned under the other shares.
    expect(np.formatTimingShare(0.04)).toBe('< 0.1%');
    np.applyLanguage('en');
    expect(np.formatTimingShare(0.04)).toBe('< 0.1%');
  });

  test('handles unknown phases and states the browser-evidence limitation', () => {
    expect(np.getTimingPhaseGuidance('unknown')).toBeNull();
    expect(np.getTimingPhaseGuidance(null)).toBeNull();
    expect(np.TIMING_EVIDENCE_LIMITATION).toMatch(/packet loss.*cabling or RF faults.*definitive root cause/i);
  });
});

describe('response content helpers', () => {
  const responseRowForPayloadTest = (id, getContent) => ({
    id,
    responseContent: null,
    responseContentEncoding: '',
    responseContentText: null,
    responseContentState: 'not-loaded',
    responseContentReason: '',
    responseContentError: null,
    _responseContentPromise: null,
    _responsePayloadPromise: null,
    _reqObj: { getContent },
  });

  test('decodes base64 only for display/search use', () => {
    expect(np.decodeResponseContent('eyJvayI6dHJ1ZX0=', 'base64')).toBe('{"ok":true}');
    expect(np.decodeResponseContent('plain text', '')).toBe('plain text');
    const unicodeText = 'caf\u00e9';
    const unicodeBase64 = Buffer.from(unicodeText, 'utf8').toString('base64');
    expect(np.decodeResponseContent(unicodeBase64, 'base64')).toBe(unicodeText);
    expect(np.decodeResponseContent(null, 'base64')).toBe('');
  });

  test('decodes base64 bodies with the declared charset instead of assuming UTF-8', () => {
    // "こんにちは" encoded as Shift_JIS bytes, then base64.
    const shiftJisBase64 = 'grGC8YLJgr+CzQ==';
    expect(np.decodeResponseContent(shiftJisBase64, 'base64', 'shift_jis')).toBe('こんにちは');
    // Without a charset the bytes are not valid UTF-8 and must not round-trip.
    expect(np.decodeResponseContent(shiftJisBase64, 'base64')).not.toBe('こんにちは');
    // Unknown labels fall back to UTF-8 without throwing.
    const utf8Base64 = Buffer.from('café', 'utf8').toString('base64');
    expect(np.decodeResponseContent(utf8Base64, 'base64', 'not-a-real-charset')).toBe('café');
    expect(np.decodeResponseContent(utf8Base64, 'base64', '')).toBe('café');
  });

  test('extractCharsetFromContentType parses charset parameters defensively', () => {
    expect(np.extractCharsetFromContentType('text/html; charset=Shift_JIS')).toBe('shift_jis');
    expect(np.extractCharsetFromContentType('application/json;charset=UTF-8')).toBe('utf-8');
    expect(np.extractCharsetFromContentType('text/html; charset="EUC-JP"')).toBe('euc-jp');
    expect(np.extractCharsetFromContentType('text/plain')).toBe('');
    expect(np.extractCharsetFromContentType('')).toBe('');
    expect(np.extractCharsetFromContentType(null)).toBe('');
    expect(np.extractCharsetFromContentType('text/html; charset = iso-2022-jp')).toBe('iso-2022-jp');
  });

  test('recognises bytes that survived the decoder only as replacement characters', () => {
    // The 1x1 transparent GIF a cookie-sync endpoint returns. Decoded as text
    // it reads `GIF89a` and then falls apart, which is the mojibake users see.
    const gif = 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
    expect(np.isUndecodableBodyText(np.decodeResponseContent(gif, 'base64'))).toBe(true);

    // Text stays text, including text that is mostly punctuation or CJK.
    expect(np.isUndecodableBodyText('{"ok":true,"items":[1,2,3]}')).toBe(false);
    expect(np.isUndecodableBodyText('<!doctype html>\n<html>\r\n\t<body>hi</body>\n</html>')).toBe(false);
    expect(np.isUndecodableBodyText('こんにちは、世界。')).toBe(false);
    expect(np.isUndecodableBodyText('')).toBe(false);
    expect(np.isUndecodableBodyText(null)).toBe(false);

    // One bad byte in an otherwise readable page must stay readable — that is
    // the difference between this and "contains any replacement character".
    expect(np.isUndecodableBodyText('a'.repeat(4000) + '\uFFFD')).toBe(false);
    // A NUL settles it on its own, wherever it appears.
    expect(np.isUndecodableBodyText('plain text\u0000more')).toBe(true);
  });

  test('lays binary bodies out as an offset/hex/printable dump', () => {
    const bytes = Uint8Array.from([
      0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00,
      0x01, 0x00, 0x80, 0x00, 0x00, 0x00, 0x00, 0x00,
      0xff, 0x00,
    ]);
    const dump = np.formatHexDump(bytes, 4096);
    const lines = dump.text.split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe('00000000  47 49 46 38 39 61 01 00  01 00 80 00 00 00 00 00  |GIF89a..........|');
    // A short final line keeps the gutter aligned by padding the hex columns.
    expect(lines[1]).toBe('00000010  ff 00                                             |..|');
    expect(dump.shownBytes).toBe(18);
    expect(dump.totalBytes).toBe(18);

    // The cap reports what it left out rather than silently ending early.
    const capped = np.formatHexDump(bytes, 8);
    expect(capped.shownBytes).toBe(8);
    expect(capped.totalBytes).toBe(18);
    expect(capped.text.split('\n')).toHaveLength(1);
  });

  test('base64ByteLength counts the decoded bytes without decoding', () => {
    for (const size of [0, 1, 2, 3, 4, 17, 42, 4096]) {
      const base64 = Buffer.alloc(size, 7).toString('base64');
      expect({ size, bytes: np.base64ByteLength(base64) }).toEqual({ size, bytes: size });
    }
    // Line-wrapped base64, as HAR files sometimes carry it.
    expect(np.base64ByteLength('AAAA\nAAAA')).toBe(6);
    expect(np.base64ByteLength(null)).toBe(0);
  });

  test('measureResponsePayload threads the charset into the decoded text', () => {
    const payload = np.measureResponsePayload('grGC8YLJgr+CzQ==', 'base64', 'shift_jis');
    expect(payload.text).toBe('こんにちは');
    expect(payload.encoding).toBe('base64');
  });

  test('handles base64 decode failures without exposing binary garbage', () => {
    const atobSpy = jest.spyOn(global, 'atob').mockImplementationOnce(() => {
      throw new Error('invalid base64');
    });
    expect(np.decodeResponseContent('invalid', 'base64')).toBe('');
    atobSpy.mockRestore();
  });

  test('preserves base64 text and encoding in HAR content', () => {
    const content = np.buildHarResponseContent({
      size: 12,
      type: 'application/octet-stream',
      responseHeaders: [],
      responseContent: 'AAEC/w==',
      responseContentEncoding: 'base64',
    });
    expect(content).toEqual({
      size: 12,
      mimeType: 'application/octet-stream',
      text: 'AAEC/w==',
      encoding: 'base64',
    });
  });

  test('keeps plain text plain and supplies safe empty fallbacks', () => {
    const plain = np.buildHarResponseContent({
      size: 4,
      type: 'text/plain',
      responseHeaders: [],
      responseContent: 'test',
      responseContentEncoding: '',
    });
    expect(plain).toEqual({ size: 4, mimeType: 'text/plain', text: 'test' });
    expect(np.buildHarResponseContent(null)).toEqual({
      size: 0,
      mimeType: 'application/octet-stream',
      _networkPlus: {
        status: 'unavailable',
        reason: 'Full response content is unavailable.',
      },
    });
  });

  test('clears a timed-out content promise so a later attempt can succeed', async () => {
    jest.useFakeTimers();
    try {
      const getContent = jest
        .fn()
        .mockImplementationOnce(() => {})
        .mockImplementationOnce((callback) => callback('retry succeeded', ''));
      const row = {
        id: 7,
        responseContent: null,
        responseContentEncoding: '',
        responseContentError: null,
        _responseContentPromise: null,
        _reqObj: { getContent },
      };

      const firstResult = np.cacheResponseContent(row, 25).then(
        () => null,
        (error) => error,
      );
      await jest.advanceTimersByTimeAsync(25);

      const timeoutError = await firstResult;
      expect(timeoutError.message).toContain('Timed out retrieving response content');
      expect(row._responseContentPromise).toBeNull();

      await expect(np.cacheResponseContent(row, 25)).resolves.toBe(row);
      expect(getContent).toHaveBeenCalledTimes(2);
      expect(row.responseContent).toBe('retry succeeded');
      expect(row.responseContentError).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  test('keeps successful base64 content cached without fetching it twice', async () => {
    const getContent = jest.fn((callback) => callback('AAEC/w==', 'base64'));
    const row = {
      id: 8,
      responseContent: null,
      responseContentEncoding: '',
      responseContentError: null,
      _responseContentPromise: null,
      _reqObj: { getContent },
    };

    const first = np.cacheResponseContent(row);
    await expect(first).resolves.toBe(row);
    const second = np.cacheResponseContent(row);
    await expect(second).resolves.toBe(row);

    expect(second).toBe(first);
    expect(getContent).toHaveBeenCalledTimes(1);
    expect(row.responseContent).toBe('AAEC/w==');
    expect(row.responseContentEncoding).toBe('base64');
  });

  test('skips admission of a known oversized response while explicit full HAR can read it', async () => {
    const original = 'x'.repeat(1024 * 1024) + 'source tail';
    const getContent = jest.fn((callback) => callback(original, ''));
    const row = {
      id: 28,
      responseContent: null,
      responseContentState: 'not-loaded',
      responseContentSize: original.length,
      responseHeaders: [],
      _managedRetention: true,
      _reqObj: { getContent },
    };
    await expect(np.cacheResponseContent(row)).rejects.toThrow('per-body cache limit');
    expect(getContent).not.toHaveBeenCalled();
    expect(row.responseContentState).toBe('omitted');
    expect((await np.resolveHarResponseContent(row)).text).toBe(original);
    expect(getContent).toHaveBeenCalledTimes(1);
  });

  test('normalizes thrown callback registration and runtime failures as rejected payloads', async () => {
    const thrownRow = responseRowForPayloadTest(21, () => {
      throw new Error('registration unavailable');
    });
    await expect(np.fetchResponsePayload(thrownRow, 25)).rejects.toThrow(
      'Failed to retrieve response content for request 21: registration unavailable',
    );
    expect(thrownRow._responsePayloadPromise).toBeNull();

    const runtimeRow = responseRowForPayloadTest(22, (callback) => {
      chrome.runtime.lastError = { message: 'request content unavailable' };
      callback('', '');
      chrome.runtime.lastError = null;
    });
    await expect(np.fetchResponsePayload(runtimeRow, 25)).rejects.toThrow(
      'Failed to retrieve response content for request 22: request content unavailable',
    );
    expect(runtimeRow._responsePayloadPromise).toBeNull();
  });

  test('rejects payload measurement failures without stranding the request timeout or promise', async () => {
    const OriginalTextEncoder = global.TextEncoder;
    let contentCallback;
    global.TextEncoder = class BrokenTextEncoder {
      encode() {
        throw new Error('encoding unavailable');
      }
    };
    try {
      const row = responseRowForPayloadTest(23, (callback) => {
        contentCallback = callback;
      });
      const pending = np.fetchResponsePayload(row, 25);
      contentCallback('body', '');
      await expect(pending).rejects.toThrow(
        'Failed to process response content for request 23: encoding unavailable',
      );
      expect(row._responsePayloadPromise).toBeNull();
    } finally {
      global.TextEncoder = OriginalTextEncoder;
    }
  });
});

describe('automatic live response prefetch', () => {
  const deferred = () => {
    let resolve;
    let reject;
    const promise = new Promise((resolvePromise, rejectPromise) => {
      resolve = resolvePromise;
      reject = rejectPromise;
    });
    return { promise, resolve, reject };
  };
  const flushScheduler = async () => {
    await Promise.resolve();
    await Promise.resolve();
  };
  const responseRow = (id, getContent) => ({
    id,
    responseContent: null,
    responseContentEncoding: '',
    responseContentText: null,
    responseContentState: 'not-loaded',
    responseContentReason: '',
    responseContentError: null,
    _responseContentPromise: null,
    _responsePayloadPromise: null,
    _reqObj: { getContent },
  });

  test('drains a 5,000-row burst FIFO with exactly four background operations and bounded storage', async () => {
    const rows = Array.from({ length: 5000 }, (_, index) => ({ id: index + 1 }));
    const activeRows = new Set(rows);
    const started = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const scheduler = np.createAutomaticResponsePrefetchScheduler({
      isEligible: (row) => activeRows.has(row),
      loadRow: (row) => {
        started.push(row.id);
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        return Promise.resolve(row).finally(() => {
          inFlight -= 1;
        });
      },
    });

    expect(scheduler.enqueue(rows[0])).toBe(true);
    expect(scheduler.enqueue(rows[0])).toBe(false);
    for (let index = 1; index < rows.length; index++) scheduler.enqueue(rows[index]);

    expect(started).toEqual([1, 2, 3, 4]);
    expect(scheduler.getSnapshot()).toEqual(
      expect.objectContaining({
        queued: 4996,
        queueStorage: 4996,
        backgroundInFlight: 4,
      }),
    );
    await scheduler.whenIdle();

    expect(maxInFlight).toBe(4);
    expect(started).toEqual(rows.map((row) => row.id));
    expect(scheduler.getSnapshot()).toEqual(
      expect.objectContaining({
        queued: 0,
        queueStorage: 0,
        backgroundInFlight: 0,
      }),
    );
  });

  test('skips queued rows that become inactive and suppresses stale settlement callbacks', async () => {
    const rows = Array.from({ length: 6 }, (_, index) => ({ id: index + 1 }));
    const activeRows = new Set(rows);
    const pending = new Map();
    const started = [];
    const settled = [];
    const scheduler = np.createAutomaticResponsePrefetchScheduler({
      isEligible: (row) => activeRows.has(row),
      loadRow: (row) => {
        const operation = deferred();
        pending.set(row, operation);
        started.push(row.id);
        return operation.promise;
      },
      onSettled: (row) => settled.push(row.id),
    });
    for (const row of rows) scheduler.enqueue(row);

    activeRows.delete(rows[0]);
    activeRows.delete(rows[4]);
    pending.get(rows[0]).resolve(rows[0]);
    await flushScheduler();

    expect(started).toEqual([1, 2, 3, 4, 6]);
    expect(settled).not.toContain(1);
    expect(started).not.toContain(5);

    scheduler.cancelRows(rows);
    for (const operation of pending.values()) operation.resolve();
    await scheduler.whenIdle();
    expect(settled).not.toContain(5);
  });

  test('releases queued references across Clear, import, and sample replacement transitions', async () => {
    const oldRows = Array.from({ length: 5000 }, (_, index) => ({ id: index + 1 }));
    const replacementRows = [{ id: 5001 }, { id: 5002 }];
    const activeRows = new Set(oldRows);
    const pending = new Map();
    const settled = [];
    const scheduler = np.createAutomaticResponsePrefetchScheduler({
      isEligible: (row) => activeRows.has(row),
      loadRow: (row) => {
        const operation = deferred();
        pending.set(row, operation);
        return operation.promise;
      },
      onSettled: (row) => settled.push(row.id),
    });
    for (const row of oldRows) scheduler.enqueue(row);

    activeRows.clear();
    scheduler.cancelRows(oldRows);
    expect(scheduler.getSnapshot()).toEqual(
      expect.objectContaining({
        queued: 0,
        queueStorage: 0,
        backgroundInFlight: 4,
      }),
    );

    for (const row of replacementRows) {
      activeRows.add(row);
      scheduler.enqueue(row);
    }
    for (const row of oldRows.slice(0, 4)) pending.get(row).resolve(row);
    await flushScheduler();
    expect(settled).toEqual([]);
    expect(Array.from(pending.keys()).filter((row) => replacementRows.includes(row))).toHaveLength(2);

    for (const row of replacementRows) pending.get(row).resolve(row);
    await scheduler.whenIdle();
    expect(settled).toEqual([5001, 5002]);
  });

  test('resumes canceled in-flight and queued work in original order after Undo', async () => {
    const rows = Array.from({ length: 6 }, (_, index) => ({ id: index + 1 }));
    const activeRows = new Set(rows);
    const pending = new Map();
    const started = [];
    const settled = [];
    const scheduler = np.createAutomaticResponsePrefetchScheduler({
      isEligible: (row) => activeRows.has(row),
      loadRow: (row) => {
        const operation = deferred();
        pending.set(row, operation);
        started.push(row.id);
        return operation.promise;
      },
      onSettled: (row) => settled.push(row.id),
    });
    for (const row of rows) scheduler.enqueue(row);
    expect(started).toEqual([1, 2, 3, 4]);

    activeRows.clear();
    scheduler.cancelRows(rows);
    for (const row of rows) activeRows.add(row);
    scheduler.resumeRows(rows);
    expect(scheduler.getSnapshot()).toEqual(
      expect.objectContaining({
        queued: 2,
        backgroundInFlight: 4,
      }),
    );

    for (const row of rows.slice(0, 4)) pending.get(row).resolve(row);
    await flushScheduler();
    expect(started).toEqual([1, 2, 3, 4, 5, 6]);
    pending.get(rows[4]).resolve(rows[4]);
    pending.get(rows[5]).resolve(rows[5]);
    await scheduler.whenIdle();
    expect(settled).toEqual(rows.map((row) => row.id));
  });

  test('handles retention pressure without starting any of the 100 evicted rows', async () => {
    const rows = Array.from({ length: 5100 }, (_, index) => ({ id: index + 1 }));
    const activeRows = new Set(rows.slice(0, 5000));
    const pending = new Map();
    const started = [];
    const scheduler = np.createAutomaticResponsePrefetchScheduler({
      isEligible: (row) => activeRows.has(row),
      loadRow: (row) => {
        const operation = deferred();
        pending.set(row, operation);
        started.push(row.id);
        return operation.promise;
      },
    });
    for (const row of rows.slice(0, 5000)) scheduler.enqueue(row);

    const evictedRows = rows.slice(0, 100);
    for (const row of evictedRows) activeRows.delete(row);
    scheduler.cancelRows(evictedRows);
    for (const row of rows.slice(5000)) {
      activeRows.add(row);
      scheduler.enqueue(row);
    }
    expect(scheduler.getSnapshot()).toEqual(
      expect.objectContaining({
        queued: 5000,
        backgroundInFlight: 4,
      }),
    );

    for (const row of rows.slice(0, 4)) pending.get(row).resolve(row);
    await flushScheduler();
    expect(started.slice(4)).toEqual([101, 102, 103, 104]);
    expect(started.filter((id) => id <= 100)).toEqual([1, 2, 3, 4]);
    expect(scheduler.getSnapshot().backgroundInFlight).toBe(4);

    activeRows.clear();
    scheduler.cancelRows(rows);
    for (const operation of pending.values()) operation.resolve();
    await scheduler.whenIdle();
    expect(scheduler.getSnapshot().queueStorage).toBe(0);
  });

  test('recovers every slot after timeout and permits an explicit retry', async () => {
    jest.useFakeTimers();
    try {
      const rows = Array.from({ length: 5 }, (_, index) =>
        responseRow(index + 1, jest.fn()),
      );
      const activeRows = new Set(rows);
      const scheduler = np.createAutomaticResponsePrefetchScheduler({
        isEligible: (row) => activeRows.has(row),
        loadRow: (row) => np.cacheResponseContent(row, 25),
        shouldReportFailure: () => false,
      });
      for (const row of rows) scheduler.enqueue(row);

      expect(rows.reduce((total, row) => total + row._reqObj.getContent.mock.calls.length, 0)).toBe(4);
      await jest.advanceTimersByTimeAsync(25);
      expect(rows.reduce((total, row) => total + row._reqObj.getContent.mock.calls.length, 0)).toBe(5);
      expect(scheduler.getSnapshot().backgroundInFlight).toBe(1);
      await jest.advanceTimersByTimeAsync(25);
      await scheduler.whenIdle();
      for (const row of rows) {
        expect(row._responseContentPromise).toBeNull();
        expect(row._responsePayloadPromise).toBeNull();
      }

      rows[0]._reqObj.getContent.mockImplementation((callback) => callback('retry succeeded', ''));
      expect(scheduler.enqueue(rows[0])).toBe(true);
      await scheduler.whenIdle();
      expect(rows[0]._reqObj.getContent).toHaveBeenCalledTimes(2);
      expect(rows[0].responseContent).toBe('retry succeeded');
    } finally {
      jest.useRealTimers();
    }
  });

  test('drains after synchronous throws and rejected loads without unhandled rejection', async () => {
    const rows = Array.from({ length: 8 }, (_, index) => ({ id: index + 1 }));
    const started = [];
    const settled = [];
    const scheduler = np.createAutomaticResponsePrefetchScheduler({
      isEligible: () => true,
      loadRow: (row) => {
        started.push(row.id);
        if (row.id === 1) throw new Error('registration failed');
        if (row.id === 2) return Promise.reject(new Error('runtime failed'));
        return Promise.resolve(row);
      },
      shouldReportFailure: () => false,
      onSettled: (row, error) => settled.push([row.id, error ? error.message : 'ok']),
    });
    for (const row of rows) scheduler.enqueue(row);

    await scheduler.whenIdle();
    expect(started).toEqual(rows.map((row) => row.id));
    expect(settled).toEqual([
      [1, 'registration failed'],
      [2, 'runtime failed'],
      [3, 'ok'],
      [4, 'ok'],
      [5, 'ok'],
      [6, 'ok'],
      [7, 'ok'],
      [8, 'ok'],
    ]);
    expect(scheduler.getSnapshot().backgroundInFlight).toBe(0);
  });

  test('lets foreground work overlap four background slots and reuses each queued row promise', async () => {
    const rows = Array.from({ length: 6 }, (_, index) => {
      let row;
      const getContent = jest.fn((callback) => {
        row.active = true;
        row.callback = callback;
      });
      row = responseRow(index + 1, getContent);
      return row;
    });
    const activeRows = new Set(rows);
    let currentTotal = 0;
    let maxTotal = 0;
    for (const row of rows) {
      const original = row._reqObj.getContent;
      row._reqObj.getContent = jest.fn((callback) => {
        currentTotal += 1;
        maxTotal = Math.max(maxTotal, currentTotal);
        original((content, encoding) => {
          currentTotal -= 1;
          callback(content, encoding);
        });
      });
    }
    const scheduler = np.createAutomaticResponsePrefetchScheduler({
      isEligible: (row) => activeRows.has(row),
      loadRow: (row) => np.cacheResponseContent(row),
    });
    for (const row of rows) scheduler.enqueue(row);

    const foreground = rows.slice(4).map((row) => {
      const promise = np.cacheResponseContent(row);
      expect(scheduler.observeForeground(row, promise)).toBe(true);
      expect(scheduler.enqueue(row)).toBe(false);
      return promise;
    });
    expect(scheduler.getSnapshot()).toEqual(
      expect.objectContaining({
        queued: 0,
        backgroundInFlight: 4,
        foregroundObserved: 2,
      }),
    );
    expect(maxTotal).toBe(6);

    for (const row of rows) row.callback('body-' + row.id, '');
    await Promise.all(foreground);
    await scheduler.whenIdle();
    expect(maxTotal).toBe(6);
    for (const row of rows) expect(row._reqObj.getContent).toHaveBeenCalledTimes(1);
  });

  test('observes a queued foreground timeout without automatically calling getContent again', async () => {
    jest.useFakeTimers();
    try {
      const callbacks = [];
      const backgroundRows = Array.from({ length: 4 }, (_, index) =>
        responseRow(index + 1, jest.fn((callback) => callbacks.push(callback))),
      );
      const foregroundGetContent = jest
        .fn()
        .mockImplementationOnce(() => {})
        .mockImplementationOnce((callback) => callback('foreground retry', ''));
      const foregroundRow = responseRow(5, foregroundGetContent);
      const rows = backgroundRows.concat(foregroundRow);
      const summary = jest.fn();
      const scheduler = np.createAutomaticResponsePrefetchScheduler({
        isEligible: () => true,
        loadRow: (row) => np.cacheResponseContent(row, 100),
        onFailureSummary: summary,
      });
      for (const row of rows) scheduler.enqueue(row);

      const foreground = np.cacheResponseContent(foregroundRow, 25);
      expect(scheduler.observeForeground(foregroundRow, foreground)).toBe(true);
      await jest.advanceTimersByTimeAsync(25);
      await expect(foreground).rejects.toThrow('Timed out retrieving response content');
      expect(foregroundGetContent).toHaveBeenCalledTimes(1);
      expect(scheduler.getSnapshot().queued).toBe(0);
      expect(summary).not.toHaveBeenCalled();

      await expect(np.cacheResponseContent(foregroundRow, 25)).resolves.toBe(foregroundRow);
      expect(foregroundGetContent).toHaveBeenCalledTimes(2);

      for (const callback of callbacks) callback('background response', '');
      await scheduler.whenIdle();
    } finally {
      jest.useRealTimers();
    }
  });

  test('shares one underlying getContent call between HAR preparation and detail caching', async () => {
    let callback;
    const getContent = jest.fn((contentCallback) => {
      callback = contentCallback;
    });
    const row = responseRow(12, getContent);

    const harContent = np.resolveHarResponseContent(row);
    const detailContent = np.cacheResponseContent(row);
    expect(getContent).toHaveBeenCalledTimes(1);
    callback('shared response', '');

    await expect(harContent).resolves.toEqual(
      expect.objectContaining({ text: 'shared response' }),
    );
    await expect(detailContent).resolves.toBe(row);
    expect(getContent).toHaveBeenCalledTimes(1);
    expect(row.responseContent).toBe('shared response');
  });

  test('coalesces burst failures into one sanitized count summary', async () => {
    jest.useFakeTimers();
    try {
      const rows = Array.from({ length: 7 }, (_, index) => ({ id: index + 1 }));
      const summaries = [];
      const scheduler = np.createAutomaticResponsePrefetchScheduler({
        isEligible: () => true,
        loadRow: (row) =>
          Promise.reject(new Error('secret response detail for request ' + row.id)),
        failureAnnounceMs: 25,
        onFailureSummary: (count) =>
          summaries.push(np.formatAutomaticResponsePrefetchFailureSummary(count)),
      });
      for (const row of rows) scheduler.enqueue(row);
      await scheduler.whenIdle();

      expect(summaries).toEqual([]);
      expect(scheduler.getSnapshot().pendingFailureCount).toBe(7);
      await jest.advanceTimersByTimeAsync(25);
      expect(summaries).toEqual([
        '7 body prefetches failed. Selecting a request retries its body.',
      ]);
      expect(summaries[0]).not.toContain('secret response detail');
    } finally {
      jest.useRealTimers();
    }
  });

  test('drops removed and recovered rows from a pending failure summary', async () => {
    jest.useFakeTimers();
    try {
      const rows = Array.from({ length: 3 }, (_, index) => ({ id: index + 1 }));
      const activeRows = new Set(rows);
      const summaries = [];
      const scheduler = np.createAutomaticResponsePrefetchScheduler({
        isEligible: (row) => activeRows.has(row),
        loadRow: () => Promise.reject(new Error('background failure')),
        failureAnnounceMs: 25,
        onFailureSummary: (count) => summaries.push(count),
      });
      for (const row of rows) scheduler.enqueue(row);
      await scheduler.whenIdle();
      activeRows.delete(rows[0]);
      scheduler.cancelRows([rows[0]]);
      expect(scheduler.markRecovered(rows[1])).toBe(true);

      await jest.advanceTimersByTimeAsync(25);
      expect(summaries).toEqual([1]);
      expect(scheduler.getSnapshot().pendingFailureCount).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  test('uses trailing debounce with a max wait for continuous failures', async () => {
    jest.useFakeTimers();
    try {
      const summaries = [];
      const scheduler = np.createAutomaticResponsePrefetchScheduler({
        isEligible: () => true,
        loadRow: () => Promise.reject(new Error('background failure')),
        failureAnnounceMs: 20,
        failureMaxWaitMs: 50,
        getFailureContext: () => 'status-generation-4',
        onFailureSummary: (count, context) => summaries.push([count, context]),
      });

      scheduler.enqueue({ id: 1 });
      await flushScheduler();
      await jest.advanceTimersByTimeAsync(15);
      scheduler.enqueue({ id: 2 });
      await flushScheduler();
      await jest.advanceTimersByTimeAsync(15);
      scheduler.enqueue({ id: 3 });
      await flushScheduler();
      await jest.advanceTimersByTimeAsync(15);
      expect(summaries).toEqual([]);
      await jest.advanceTimersByTimeAsync(5);
      expect(summaries).toEqual([[3, 'status-generation-4']]);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('capture retention helpers', () => {
  const rows = (count) => Array.from({ length: count }, (_, index) => ({ id: index + 1 }));

  test('publishes the safe default and exact response budgets', () => {
    expect(np.DEFAULT_REQUEST_RETENTION_LIMIT).toBe(20000);
    expect(np.AUTOMATIC_RESPONSE_PREFETCH_QUEUE_COMPACT_THRESHOLD).toBe(512);
    expect(np.MAX_RESPONSE_BODY_BYTES).toBe(1024 * 1024);
    expect(np.MAX_RESPONSE_CACHE_BYTES).toBe(32 * 1024 * 1024);
  });

  test('normalizes bounded and explicit unlimited settings without silent invalid fallback', () => {
    expect(np.normalizeRetentionSetting({ requestLimit: 2500, unlimited: false })).toEqual({
      setting: { requestLimit: 2500, unlimited: false },
      warning: '',
    });
    expect(np.normalizeRetentionSetting({ requestLimit: 0, unlimited: true })).toEqual({
      setting: { requestLimit: 20000, unlimited: true },
      warning: '',
    });
    const invalid = np.normalizeRetentionSetting({ requestLimit: 99, unlimited: false });
    expect(invalid.setting).toEqual({ requestLimit: 20000, unlimited: true });
    expect(invalid.warning).toContain('restored');
    // A reader who has never opened Settings keeps every request: the absent
    // setting resolves to unlimited, and silently — nothing was misread.
    expect(np.normalizeRetentionSetting(null)).toEqual({
      setting: { requestLimit: 20000, unlimited: true },
      warning: '',
    });
  });

  test.each([
    {
      mode: 'bounded',
      requestLimit: 5000,
      unlimited: false,
      expectedLabel: 'Retention: 5,000',
      expectedAccessibleName: 'Retention: 5,000 requests. Open retention settings',
    },
    {
      mode: 'unlimited',
      requestLimit: 5000,
      unlimited: true,
      expectedLabel: 'Retention: Unlimited',
      expectedAccessibleName: 'Retention: Unlimited. Open retention settings',
    },
  ])(
    'keeps the $mode button label in its accessible name',
    ({ requestLimit, unlimited, expectedLabel, expectedAccessibleName }) => {
      const presentation = np.getRetentionPresentation(requestLimit, unlimited);
      expect(presentation.buttonLabel).toBe(expectedLabel);
      expect(presentation.accessibleName).toBe(expectedAccessibleName);
      expect(presentation.accessibleName.startsWith(presentation.buttonLabel)).toBe(true);
    },
  );

  test('keeps one 5,000-row live frame batch identity-equivalent to iterative retention', () => {
    const retained = rows(5000);
    const incoming = Array.from({ length: 100 }, (_, index) => ({ id: 5001 + index }));
    let iterativeRows = retained;
    const iterativeEvictions = [];
    for (const row of incoming) {
      const plan = np.planClearUndoRetention([], iterativeRows, [row], 5000, false);
      iterativeRows = plan.retainedActiveRows;
      iterativeEvictions.push(...plan.evictedRows);
    }

    const batched = np.planClearUndoRetention([], retained, incoming, 5000, false);

    expect(batched.retainedActiveRows).toHaveLength(5000);
    expect(batched.evictedRows).toHaveLength(100);
    expect(batched.retainedActiveRows.every((row, index) => row === iterativeRows[index])).toBe(true);
    expect(batched.evictedRows.every((row, index) => row === iterativeEvictions[index])).toBe(true);
    expect(batched.evictedRows[0]).toBe(retained[0]);
    expect(batched.evictedRows.at(-1)).toBe(retained[99]);
    expect(batched.retainedIncomingRows.every((row, index) => row === incoming[index])).toBe(true);
  });

  test('counts held Clear rows inside retention and evicts them before newer active traffic', () => {
    const held = rows(3);
    const active = [{ id: 4 }];
    const incoming = [{ id: 5 }, { id: 6 }];
    const plan = np.planClearUndoRetention(held, active, incoming, 4, false);

    expect(plan.evictedRows).toEqual([held[0], held[1]]);
    expect(plan.retainedHeldRows).toEqual([held[2]]);
    expect(plan.retainedActiveRows).toEqual(active.concat(incoming));
    expect(plan.retainedIncomingRows).toEqual(incoming);
    expect(plan.retainedHeldRows[0]).toBe(held[2]);
    expect(np.planClearUndoRetention(held, active, incoming, 1, true)).toEqual({
      retainedHeldRows: held,
      retainedActiveRows: active.concat(incoming),
      retainedIncomingRows: incoming,
      evictedRows: [],
    });
  });

  test('makes Undo one-shot and isolates a cleared sample from the first live row', () => {
    const normalSnapshot = { sampleCaptureActive: false };
    const sampleSnapshot = { sampleCaptureActive: true };

    expect(np.CLEAR_UNDO_TIMEOUT_MS).toBe(10000);
    expect(np.planClearUndoAction(normalSnapshot, 'undo')).toEqual({
      disposition: 'restore',
      consume: true,
    });
    expect(np.planClearUndoAction(normalSnapshot, 'live')).toEqual({
      disposition: 'keep',
      consume: false,
    });
    expect(np.planClearUndoAction(sampleSnapshot, 'live')).toEqual({
      disposition: 'dispose',
      consume: true,
    });
    for (const action of ['clear', 'import', 'sample', 'timeout', 'retention-exhausted']) {
      expect(np.planClearUndoAction(normalSnapshot, action)).toEqual({
        disposition: 'dispose',
        consume: true,
      });
    }
    expect(np.planClearUndoAction(null, 'undo')).toEqual({
      disposition: 'none',
      consume: false,
    });
  });

  test('formats restored and released request counts truthfully', () => {
    expect(np.formatRequestCount(0)).toBe('0 requests');
    expect(np.formatRequestCount(1)).toBe('1 request');
    expect(np.formatRequestCount(5)).toBe('5 requests');
  });

  test('restores only retained row identities while rebuilding the prior working context', () => {
    const [evicted, retained, disposed] = rows(3);
    disposed._retentionDisposed = true;
    const filterRules = np.deserializeFilterState({
      status: { op: 'gte', value: '400' },
    });
    const previousSampleFilters = np.deserializeFilterState({
      domain: { mode: 'multiText', conditions: [{ op: 'contains', value: '.test' }] },
    });
    const snapshot = {
      rows: [evicted, retained, disposed],
      originalCount: 3,
      context: {
        columnFilterRules: filterRules,
        webSocketOnly: true,
        searchKeywords: [{ query: 'failure', colorIdx: 2 }],
        searchScope: {
          url: false,
          reqBody: true,
          resBody: true,
          reqHeaders: false,
          resHeaders: true,
        },
        searchCurrentRow: retained,
        searchPerKeywordCurrentRows: [[0, retained], [1, disposed]],
        selectedRow: evicted,
        focusedRow: retained,
        selectedRows: [evicted, retained],
        highlightedRows: [[evicted, 'hl-red'], [retained, 'hl-green']],
        comparedRows: [evicted, retained],
        comparisonInvokingRowId: String(retained.id),
        sort: { colId: 'duration', direction: 'desc' },
        paused: true,
        autoScroll: false,
        sampleCaptureActive: true,
        sampleCapturePreviousPaused: false,
        sampleCapturePreviousColumnFilterRules: previousSampleFilters,
        searchPanelVisible: true,
      },
    };

    const plan = np.createClearUndoRestorePlan(snapshot, new Set([retained, disposed]));

    expect(plan.rows).toEqual([retained]);
    expect(plan.rows[0]).toBe(retained);
    expect(plan.originalCount).toBe(3);
    expect(plan.selectedRow).toBeNull();
    expect(plan.focusedRow).toBe(retained);
    expect(plan.selectedRows).toEqual([retained]);
    expect(plan.highlightedRows).toEqual([[retained, 'hl-green']]);
    expect(plan.comparedRows).toBeNull();
    expect(plan.searchCurrentRow).toBe(retained);
    expect(plan.searchPerKeywordCurrentRows).toEqual([[0, retained]]);
    expect(plan.columnFilterRules).toEqual(filterRules);
    expect(plan.columnFilterRules).not.toBe(filterRules);
    expect(plan.webSocketOnly).toBe(true);
    expect(plan.searchKeywords).toEqual([{ query: 'failure', colorIdx: 2 }]);
    expect(plan.searchKeywords[0]).not.toBe(snapshot.context.searchKeywords[0]);
    expect(plan.searchScope.url).toBe(false);
    expect(plan.sort).toEqual({ colId: 'duration', direction: 'desc' });
    expect(plan).toEqual(expect.objectContaining({
      paused: true,
      autoScroll: false,
      sampleCaptureActive: true,
      sampleCapturePreviousPaused: false,
      searchPanelVisible: true,
    }));
    expect(plan.sampleCapturePreviousColumnFilterRules).toEqual(previousSampleFilters);
    expect(plan.sampleCapturePreviousColumnFilterRules).not.toBe(previousSampleFilters);
  });

  test('plans cleanup for selection, focus, search, and pending batches by identity', () => {
    const [first, second, third] = rows(3);
    const plan = np.createRowEvictionPlan([first, second], {
      allRows: [first, second, third],
      selectedRow: first,
      focusedRow: third,
      selectedRows: [first, third],
      searchMatches: [second, third],
      pendingRows: [first, third],
    });
    expect(plan).toEqual({
      selectedRowEvicted: true,
      focusedRowEvicted: false,
      retainedSelectedRows: [third],
      retainedSearchMatches: [third],
      retainedPendingRows: [third],
    });
  });

  test('accounts for encoded and decoded response payload memory', () => {
    expect(np.measureResponsePayload('test', '')).toEqual({
      content: 'test',
      encoding: '',
      text: 'test',
      bytes: 4,
    });
    const base64 = Buffer.from('hello', 'utf8').toString('base64');
    const measured = np.measureResponsePayload(base64, 'base64');
    expect(measured.text).toBe('hello');
    expect(measured.bytes).toBe(Buffer.byteLength(base64) + Buffer.byteLength('hello'));
  });

  test('counts response bodies that deep search cannot inspect', () => {
    expect(np.countUnsearchedResponseBodies([
      { responseContentState: 'cached' },
      { responseContentState: 'omitted' },
      { responseContentState: 'evicted' },
    ])).toBe(2);
  });

  test('shows pending, receiving, unavailable, over-budget and timed-out bodies separately', () => {
    const timeout = { responseContentState: 'error' };
    const found = { responseContentState: 'evicted' };
    const binary = { responseContentState: 'omitted' };
    const cachedBinary = {
      responseContentState: 'cached',
      responseContentEncoding: 'base64',
      responseContent: 'AP8=',
      responseContentText: '\u0000\ufffd',
    };
    const rows = [
      { responseContentState: 'cached' },
      { responseContentState: 'omitted' },
      { responseContentState: 'unavailable' },
      { responseContentState: 'not-loaded', _pendingRequest: true },
      // A response that has its status but is still arriving.
      { responseContentState: 'not-loaded', _pendingRequest: true, _receivingResponse: true },
      { responseContentState: 'evicted', _responseSearchSource: { index: 1 } },
      found, timeout, binary, cachedBinary,
    ];
    const search = { searched: new WeakSet([found]), reasons: new WeakMap([[timeout, 'timeout'], [binary, 'binary']]) };
    expect(np.getUnsearchedResponseBodyReasons(rows, search)).toEqual({
      overBudget: 1, missing: 1, pending: 1, receiving: 1, queued: 1, timeout: 1, binary: 2,
    });
  });

  test('defers an oversized archived entry to an explicit read even when the reported body size is zero', async () => {
    const read = jest.fn(async () => ({ response: { content: { text: 'explicit archive read' } } }));
    const row = {
      id: 77, _managedRetention: true, responseContentState: 'evicted', responseContentSize: 0,
      _originalHarHasBody: true, _readImportedHarEntry: read,
      _responseSearchSource: { byteRange: () => [0, 20 * np.MAX_RESPONSE_BODY_BYTES] },
    };
    await expect(np.cacheResponseContent(row)).rejects.toThrow('requires an explicit read');
    expect(row.responseContentState).toBe('omitted');
    expect(read).not.toHaveBeenCalled();
    await expect(np.resolveHarResponseContent(row)).resolves.toMatchObject({ text: 'explicit archive read' });
    expect(read).toHaveBeenCalledTimes(1);
  });

  test('can reopen an evicted local HAR body after its pop-out disconnects', async () => {
    const mirrorRead = jest.fn();
    const row = {
      id: 78,
      responseContentState: 'evicted',
      _mirrorBodyConnected: () => false,
      _mirrorFetchBody: mirrorRead,
      _originalHarHasBody: true,
      _readImportedHarEntry: async () => ({ response: { content: { text: 'local captured response' } } }),
    };
    await expect(np.cacheResponseContent(row)).resolves.toMatchObject({
      responseContentState: 'cached',
      responseContent: 'local captured response',
    });
    expect(mirrorRead).not.toHaveBeenCalled();
  });

  test('does not restore a managed row after it was removed before getContent resolves', async () => {
    const row = {
      id: 99,
      responseContent: null,
      responseContentState: 'not-loaded',
      responseContentReason: '',
      responseContentError: null,
      _responseContentPromise: null,
      _managedRetention: true,
      _reqObj: { getContent: (callback) => callback('late body', '') },
    };
    await expect(np.cacheResponseContent(row)).rejects.toThrow('after its request was evicted');
    expect(row.responseContent).toBeNull();
  });

  test('checks managed row liveness through constant-time Set membership', () => {
    const row = { id: 1, _retentionDisposed: false };
    const retainedRows = { has: jest.fn(() => true) };
    expect(np.isRetainedRow(row, retainedRows)).toBe(true);
    expect(retainedRows.has).toHaveBeenCalledTimes(1);
    row._retentionDisposed = true;
    expect(np.isRetainedRow(row, retainedRows)).toBe(false);
    expect(np.isRetainedRow(null, retainedRows)).toBe(false);
  });

  test('plans a 100k import window without constructing discarded rows', () => {
    expect(np.planImportRetention(100000, 5000, false)).toEqual({
      startIndex: 95000,
      retainedCount: 5000,
      skippedCount: 95000,
    });
    expect(np.planImportRetention(100000, 5000, true)).toEqual({
      startIndex: 0,
      retainedCount: 100000,
      skippedCount: 0,
    });
    expect(np.planImportRetention(-1, 5000, false)).toEqual({
      startIndex: 0,
      retainedCount: 0,
      skippedCount: 0,
    });
  });

  test('validates import format and source size before reading', () => {
    expect(np.createImportError('safe message')).toEqual(
      expect.objectContaining({ name: 'ImportError', message: 'safe message' }),
    );
    expect(np.getImportFormat('capture.HAR')).toBe('har');
    expect(np.getImportFormat('capture.saz')).toBe('saz');
    expect(np.getImportFormat('capture.zip')).toBe('');
    for (const size of [np.MAX_SAZ_SOURCE_BYTES + 1, 65 * 1024 * 1024, Number.MAX_SAFE_INTEGER]) {
      expect(np.validateImportSource('capture.HAR', size)).toEqual({ format: 'har', error: '' });
    }
    expect(np.validateImportSource('capture.saz', np.MAX_SAZ_SOURCE_BYTES)).toEqual({
      format: 'saz',
      error: '',
    });
    expect(np.validateImportSource('capture.saz', np.MAX_SAZ_SOURCE_BYTES + 1).error).toContain('32 MiB');
    expect(np.validateImportSource('capture.har', NaN).error).toContain('unavailable');
    expect(np.validateImportSource('capture.txt', 1).error).toContain('HAR and SAZ');
  });

  test('requires HAR structure and normalizes unsafe scalar and header values', () => {
    expect(np.isRecord({})).toBe(true);
    expect(np.isRecord([])).toBe(false);
    expect(np.isRecord(null)).toBe(false);
    expect(np.normalizeImportNumber(42, -1)).toBe(42);
    expect(np.normalizeImportNumber(Number.MAX_VALUE, -1)).toBe(-1);
    expect(() => np.validateHarDocument(null)).toThrow('log.entries array');
    expect(() => np.validateHarDocument({ log: { entries: {} } })).toThrow('log.entries array');
    expect(() => np.validateHarDocument({ log: { entries: [null] } })).toThrow('request and response');
    const hostileHeader = {
      name: { toString: () => { throw new Error('must not run'); } },
      value: Symbol('secret'),
    };
    expect(np.normalizeHarHeaders([hostileHeader, null, { name: true, value: 42 }])).toEqual([
      { name: '', value: '' },
      { name: '', value: '' },
      { name: 'true', value: '42' },
    ]);
    expect(np.normalizeImportString(1e308)).toBe('1e+308');
    expect(np.normalizeImportString(Infinity)).toBe('');
    expect(np.normalizeImportString({})).toBe('');
  });

  test('normalizes retained HAR entries for every downstream string consumer', () => {
    const source = {
      startedDateTime: 123,
      time: 'slow',
      request: {
        method: 7,
        url: false,
        httpVersion: {},
        headers: 'not-an-array',
        postData: { mimeType: 9, text: false, encoding: 'base64' },
      },
      response: {
        status: '200',
        statusText: true,
        httpVersion: 2,
        headers: [{ name: 'Content-Type', value: 99 }],
        bodySize: Number.MAX_VALUE,
        content: {
          size: -12,
          mimeType: ['json'],
          text: { hostile: true },
          _networkPlus: { status: false, reason: 404 },
        },
      },
      timings: { wait: 'forever', receive: 1e308 },
    };
    expect(np.validateHarDocument({ log: { entries: [source] } })).toEqual([source]);
    const normalized = np.normalizeHarEntry(source);
    expect(normalized).toEqual(
      expect.objectContaining({
        startedDateTime: '123',
        time: 0,
        request: {
          method: '7',
          url: 'false',
          httpVersion: '',
          headers: [],
          postData: { mimeType: '9', text: 'false', encoding: 'base64' },
        },
        response: expect.objectContaining({
          status: 0,
          statusText: 'true',
          httpVersion: '2',
          headers: [{ name: 'Content-Type', value: '99' }],
          content: {
            mimeType: '',
            _networkPlus: { status: 'false', reason: '404' },
          },
        }),
      }),
    );
    expect(normalized.timings.wait).toBe(-1);
    expect(normalized.timings.receive).toBe(-1);
  });

  test('restricts SAZ paths and enforces archive entry budgets', () => {
    expect(np.parseSazEntryPath('raw/123_c.txt')).toEqual({
      requestId: '123',
      kind: 'c',
      extension: 'txt',
    });
    expect(np.parseSazEntryPath('raw/123_m.xml')).toEqual({
      requestId: '123',
      kind: 'm',
      extension: 'xml',
    });
    for (const path of ['../raw/1_c.txt', 'raw/a_c.txt', 'raw/1_x.txt', 'raw/1_c.bin', 'other/1_c.txt']) {
      expect(np.parseSazEntryPath(path)).toBeNull();
    }
    const limits = { maxEntries: 2, maxEntryBytes: 5, maxTotalBytes: 8 };
    const first = np.validateSazArchiveEntryBudget(null, { originalSize: 4 }, limits);
    expect(first).toEqual({
      accepted: true,
      state: { entryCount: 1, totalUncompressedBytes: 4 },
      error: '',
    });
    expect(np.validateSazArchiveEntryBudget(null, {}, limits)).toEqual({
      accepted: true,
      state: { entryCount: 1, totalUncompressedBytes: 0 },
      error: '',
    });
    expect(np.validateSazArchiveEntryBudget(first.state, { originalSize: 6 }, limits).error).toContain('4 MiB');
    const second = np.validateSazArchiveEntryBudget(first.state, { originalSize: 4 }, limits);
    expect(second.accepted).toBe(true);
    expect(np.validateSazArchiveEntryBudget(second.state, { originalSize: 0 }, limits).error).toContain('20,000');
    expect(np.validateSazArchiveEntryBudget(first.state, { originalSize: 5 }, limits).error).toContain('64 MiB');
    expect(np.validateSazArchiveEntryBudget(first.state, { originalSize: Number.MAX_SAFE_INTEGER }, limits).accepted).toBe(false);
    expect(np.validateSazArchiveEntryBudget(first.state, { originalSize: -1 }, limits).error).toContain('metadata');
    expect(np.compareSazRequestIds('9007199254740992', '9007199254740993')).toBeLessThan(0);
    expect(np.compareSazRequestIds('10', '2')).toBeGreaterThan(0);
    expect(np.compareSazRequestIds('001', '1')).not.toBe(0);
  });

  test('streams only expected SAZ payloads without worker or recursion requirements', async () => {
    const fflate = require('../vendor/fflate');
    const encoder = new TextEncoder();
    const archiveEntries = {
      'raw/9007199254740993_c.txt': encoder.encode('GET /later HTTP/1.1\r\n\r\n'),
      'raw/9007199254740993_s.txt': encoder.encode('HTTP/1.1 200 OK\r\n\r\nlater'),
      'raw/9007199254740992_c.txt': encoder.encode('GET /first HTTP/1.1\r\n\r\n'),
      'raw/9007199254740992_s.txt': encoder.encode('HTTP/1.1 200 OK\r\n\r\nfirst'),
      'raw/1_m.xml': encoder.encode('<Session/>'),
      '../raw/1_c.txt': encoder.encode('ignored'),
      'other/payload.bin': encoder.encode('ignored'),
    };
    for (let index = 0; index < 3000; index++) {
      archiveEntries[`other/${index}.txt`] = encoder.encode('x');
    }
    const archive = fflate.zipSync(archiveEntries);
    const extracted = await np.extractBoundedSazEntries(fflate, archive);
    expect(Array.from(extracted.keys()).sort()).toEqual([
      'raw/1_m.xml',
      'raw/9007199254740992_c.txt',
      'raw/9007199254740992_s.txt',
      'raw/9007199254740993_c.txt',
      'raw/9007199254740993_s.txt',
    ]);
    expect(new TextDecoder().decode(extracted.get('raw/9007199254740992_s.txt'))).toContain('first');
  });

  test('accepts streaming SAZ entries whose sizes arrive through data descriptors', async () => {
    const fflate = require('../vendor/fflate');
    const encoder = new TextEncoder();
    const chunks = [];
    const archive = await new Promise((resolve, reject) => {
      const zip = new fflate.Zip((error, chunk, final) => {
        if (error) {
          reject(error);
          return;
        }
        chunks.push(chunk);
        if (!final) return;
        const size = chunks.reduce((total, part) => total + part.length, 0);
        const result = new Uint8Array(size);
        let offset = 0;
        for (const part of chunks) {
          result.set(part, offset);
          offset += part.length;
        }
        resolve(result);
      });
      const request = new fflate.ZipDeflate('raw/1_c.txt');
      const response = new fflate.ZipDeflate('raw/1_s.txt');
      zip.add(request);
      zip.add(response);
      request.push(encoder.encode('GET / HTTP/1.1\r\n\r\n'), true);
      response.push(encoder.encode('HTTP/1.1 200 OK\r\n\r\nok'), true);
      zip.end();
    });
    const extracted = await np.extractBoundedSazEntries(fflate, archive);
    expect(Array.from(extracted.keys()).sort()).toEqual(['raw/1_c.txt', 'raw/1_s.txt']);
  });

  test('parses complete SAZ HTTP pairs without exposing malformed payloads in errors', () => {
    const encoder = new TextEncoder();
    const entry = np.createSazHarEntry(
      encoder.encode('POST https://example.test/api HTTP/1.1\r\nContent-Type: application/json\r\nX-Test: one\r\n two\r\n\r\n{"ok":true}'),
      encoder.encode('HTTP/1.1 201 Created\r\nContent-Type: application/json; charset=utf-8\r\n\r\n{"id":1}'),
      '2026-01-01T00:00:00.000Z',
    );
    expect(entry.request).toEqual(
      expect.objectContaining({
        method: 'POST',
        url: 'https://example.test/api',
        httpVersion: 'HTTP/1.1',
        headers: [
          { name: 'Content-Type', value: 'application/json' },
          { name: 'X-Test', value: 'one two' },
        ],
        postData: { mimeType: 'application/json', text: '{"ok":true}' },
      }),
    );
    expect(entry.response).toEqual(
      expect.objectContaining({
        status: 201,
        statusText: 'Created',
        content: expect.objectContaining({ mimeType: 'application/json', text: '{"id":1}' }),
      }),
    );
    expect(np.getNormalizedHeaderValue(entry.response.headers, 'CONTENT-TYPE')).toBe(
      'application/json; charset=utf-8',
    );
    expect(np.getNormalizedHeaderValue([], 'content-type')).toBe('');
    expect(() =>
      np.createSazHarEntry(
        encoder.encode('hostile-payload-that-must-not-appear'),
        encoder.encode('HTTP/1.1 nope\r\n\r\n'),
        '',
      )).toThrow('SAZ request start line is invalid');
  });

  test('distinguishes embedded, empty, and unavailable imported HAR bodies', () => {
    expect(np.classifyImportedResponseContent({ response: { content: { text: '' } } })).toEqual({
      state: 'embedded',
      reason: '',
    });
    expect(np.classifyImportedResponseContent({ response: { content: { size: 0 }, bodySize: 0 } })).toEqual({
      state: 'empty',
      reason: '',
    });
    const missing = np.classifyImportedResponseContent({
      response: { content: { size: 512 }, bodySize: 512 },
    });
    expect(missing.state).toBe('unavailable');
    expect(missing.reason).toContain('512-byte');
    const reexported = np.buildHarResponseContent({
      size: 512,
      type: 'application/json',
      responseHeaders: [],
      responseContent: null,
      responseContentState: missing.state,
      responseContentReason: missing.reason,
    });
    expect(reexported.text).toBeUndefined();
    expect(reexported._networkPlus).toEqual({
      status: 'unavailable',
      reason: missing.reason,
    });
    const marked = np.classifyImportedResponseContent({
      response: { content: { _networkPlus: { status: 'omitted', reason: 'source limit' } } },
    });
    expect(marked).toEqual({
      state: 'unavailable',
      reason: 'Imported HAR body is omitted: source limit',
    });
    expect(np.classifyImportedResponseContent({ response: {} }).reason).toContain('explicit zero');
    const normalizedMissing = np.normalizeHarEntry({ request: {}, response: {} });
    expect(np.classifyImportedResponseContent(normalizedMissing).state).toBe('unavailable');
  });

  test('labels expected response retention states without treating them as errors', () => {
    expect(np.describeResponseContentState({
      responseContentState: 'omitted',
      responseContentReason: 'over the limit',
    })).toEqual({ label: 'omitted', reason: 'over the limit' });
    expect(np.describeResponseContentState({ responseContentState: 'row-evicted' })).toEqual({
      label: 'evicted',
      reason: 'Full response content is unavailable.',
    });
    expect(np.describeResponseContentState({ responseContentState: 'loading' }, new Error('fetch failed'))).toEqual({
      label: 'error',
      reason: 'fetch failed',
    });
  });

  test('preserves an imported unavailable reason without attempting retrieval', async () => {
    const row = {
      responseContent: null,
      responseContentState: 'unavailable',
      responseContentReason: 'The imported HAR omitted a declared body.',
      responseContentError: null,
      _responseContentPromise: null,
      _reqObj: null,
    };
    await expect(np.cacheResponseContent(row)).rejects.toThrow('The imported HAR omitted a declared body.');
    expect(row.responseContentState).toBe('unavailable');
    expect(row.responseContentReason).toBe('The imported HAR omitted a declared body.');

    row.responseContentState = 'evicted';
    row.responseContentReason = 'Evicted from the bounded cache.';
    await expect(np.cacheResponseContent(row)).rejects.toThrow('Evicted from the bounded cache.');
    expect(np.describeResponseContentState(row).label).toBe('evicted');
  });
});

describe('HAR body-size fidelity', () => {
  const exportSizes = (row) => {
    const full = np.buildHarLogFromRows([row]);
    const sanitized = np.sanitizeHar(full);
    return [full, sanitized].map((har) => {
      expect(har.log.entries).toHaveLength(1);
      const { request, response } = har.log.entries[0];
      return {
        request: request.bodySize,
        response: response.bodySize,
        content: response.content.size,
      };
    });
  };

  test.each([
    ['GET/204', 'GET', null],
    ['empty POST/204', 'POST', { mimeType: 'text/plain', text: '' }],
  ])('retains captured zero-byte sizes in full and sanitized HAR for %s', (_label, method, postData) => {
    const captured = {
      startedDateTime: '2026-01-01T00:00:00.000Z',
      request: { method, url: 'https://example.test/empty', headers: [], bodySize: 0, postData },
      response: {
        status: 204,
        bodySize: 0,
        content: { mimeType: 'text/plain', size: 0 },
      },
      getContent: (callback) => callback('', ''),
    };
    const row = np.buildRowFromRequest(captured, 1);
    row.responseContent = '';

    expect(exportSizes(row)).toEqual([
      { request: 0, response: 0, content: 0 },
      { request: 0, response: 0, content: 0 },
    ]);
  });

  test('round-trips imported declared zeros after releasing the source request', () => {
    const imported = np.normalizeHarEntry({
      request: { method: 'GET', url: 'https://example.test/import', bodySize: 0 },
      response: { status: 204, bodySize: 0, content: { mimeType: 'text/plain', size: 0 } },
    });
    expect(np.classifyImportedResponseContent(imported).state).toBe('empty');
    const row = np.buildRowFromRequest(imported, 2);
    row.responseContent = '';
    row._reqObj = null;

    expect(exportSizes(row)).toEqual([
      { request: 0, response: 0, content: 0 },
      { request: 0, response: 0, content: 0 },
    ]);
  });

  test('keeps a declared zero body size when imported response content is unavailable or contradictory', () => {
    const imported = np.normalizeHarEntry({
      request: { method: 'POST', url: 'https://example.test/import', bodySize: 0,
        postData: { mimeType: 'text/plain', text: 'unexpected' } },
      response: { status: 200, bodySize: 0, content: { mimeType: 'text/plain', size: 7 } },
    });
    const availability = np.classifyImportedResponseContent(imported);
    expect(availability.state).toBe('unavailable');
    const row = np.buildRowFromRequest(imported, 3);
    row.responseContentState = availability.state;
    row.responseContentReason = availability.reason;
    row._reqObj = null;

    expect(exportSizes(row)).toEqual([
      { request: 0, response: 0, content: 7 },
      { request: 0, response: 0, content: 7 },
    ]);
    expect(np.buildHarLogFromRows([row]).log.entries[0].response.content).toEqual(
      expect.objectContaining({ _networkPlus: expect.objectContaining({ status: 'unavailable' }) }),
    );
  });

  test.each([
    ['missing', {}, {}, -1],
    ['declared unknown', { bodySize: -1, postData: { mimeType: 'text/plain', text: 'data' } },
      { bodySize: -1, content: { mimeType: 'text/plain', size: 9 } }, 9],
  ])('does not invent body sizes for %s source metadata', (_label, requestFields, responseFields, contentSize) => {
    const imported = np.normalizeHarEntry({
      request: { method: 'POST', url: 'https://example.test/unknown', ...requestFields },
      response: { status: 200, ...responseFields },
    });
    const row = np.buildRowFromRequest(imported, 4);
    row._reqObj = null;

    expect(exportSizes(row)).toEqual([
      { request: -1, response: -1, content: contentSize },
      { request: -1, response: -1, content: contentSize },
    ]);
  });

  test('keeps declared positives and existing inferred positives when body sizes are missing', () => {
    const sources = [
      { request: { bodySize: 5, postData: { text: 'x' } }, response: { bodySize: 12, content: { size: 12 } } },
      { request: { postData: { text: 'data' } }, response: { content: { size: 12 } } },
    ];
    for (const source of sources) {
      const row = np.buildRowFromRequest({
        request: { method: 'POST', url: 'https://example.test/positive', ...source.request },
        response: { status: 200, ...source.response },
      }, 5);
      expect(exportSizes(row)).toEqual([
        { request: source.request.bodySize ?? source.request.postData.text.length, response: 12, content: 12 },
        { request: source.request.bodySize ?? source.request.postData.text.length, response: 12, content: 12 },
      ]);
    }
  });

  test('exports measured empty SAZ requests and responses as zero bytes', () => {
    const encoder = new TextEncoder();
    const responseBytes = encoder.encode('HTTP/1.1 204 No Content\r\n\r\n');
    const entry = np.createSazHarEntry(
      encoder.encode('POST https://example.test/empty HTTP/1.1\r\n\r\n'),
      responseBytes,
      '2026-01-01T00:00:00.000Z',
    );
    const row = np.buildRowFromRequest(entry, 6);
    row._reqObj = null;

    expect(exportSizes(row)).toEqual([
      { request: 0, response: 0, content: 0 },
      { request: 0, response: 0, content: 0 },
    ]);

    const utf8Entry = np.createSazHarEntry(
      encoder.encode('POST https://example.test/utf8 HTTP/1.1\r\n\r\n\u00e9'),
      responseBytes,
      '2026-01-01T00:00:00.000Z',
    );
    expect(exportSizes(np.buildRowFromRequest(utf8Entry, 7))).toEqual([
      { request: 2, response: 0, content: 0 },
      { request: 2, response: 0, content: 0 },
    ]);
  });
});

describe('active column filter helpers', () => {
  test('identifies Waterfall as a visual-only column', () => {
    expect(np.isVisualOnlyColumn('waterfall')).toBe(true);
    expect(np.isVisualOnlyColumn('duration')).toBe(false);
    expect(np.isVisualOnlyColumn(null)).toBe(false);
  });

  test('does not count inactive and default rules', () => {
    const allMethods = np.DEFAULT_METHOD_FILTERS();
    expect(np.isRuleActive({ op: 'contains', value: '   ' })).toBe(false);
    expect(np.isRuleActive({ op: 'equals', value: 0 })).toBe(true);
    expect(np.isRuleActive({ mode: 'methodSet', include: allMethods })).toBe(false);
    expect(np.isRuleActive({ mode: 'methodSet', include: { GET: true } })).toBe(true);
    expect(np.isRuleActive({ mode: 'statusSet', include: { '200': true } })).toBe(false);
    expect(np.isRuleActive({ mode: 'urlAdvanced', caseSensitive: true })).toBe(false);
    expect(np.isRuleActive({ mode: 'timeRange', start: '', end: '' })).toBe(false);
    expect(np.isRuleActive({ mode: 'multiText', conditions: [{ op: 'contains', value: '' }] })).toBe(false);
  });

  test('counts value-less multiText conditions as active', () => {
    expect(np.isRuleActive({ mode: 'multiText', conditions: [{ op: 'empty', value: '' }] })).toBe(true);
    expect(np.isRuleActive({ mode: 'multiText', conditions: [{ op: 'notempty', value: '' }] })).toBe(true);
  });

  test('keeps malformed regex drafts out of the applied filter count', () => {
    const malformed = { op: 'regex', value: '[' };
    expect(np.getFilterRegexError(malformed)).toMatch(/^Invalid regular expression:/);
    expect(np.getFilterRegexError({ op: 'regex', value: 'a+' })).toBe('');
    expect(np.getFilterRegexError({ op: 'regex', value: '   ' })).toBe('');
    expect(np.getFilterRegexError({ op: 'contains', value: '[' })).toBe('');
    expect(np.getApplicableFilterRule(malformed)).toBeNull();
    expect(np.isRuleActive(malformed)).toBe(false);
    expect(np.countActiveColumnFilters({ type: malformed })).toBe(0);
    expect(np.isRuleActive({ op: 'regex', value: 'a+' })).toBe(true);
  });

  test('applies valid multiText conditions without mutating an invalid regex draft', () => {
    const conditions = [
      { op: 'contains', value: 'api' },
      { op: 'regex', value: '[' },
      { op: 'regex', value: '\\.test$' },
    ];
    const rule = { mode: 'multiText', conditions };
    const applicable = np.getApplicableFilterRule(rule);
    expect(applicable.conditions).toEqual([conditions[0], conditions[2]]);
    expect(rule.conditions).toEqual(conditions);
    expect(np.isRuleActive(rule)).toBe(true);
    expect(np.evaluateFilterRule('api.test', applicable, false)).toBe(true);
    expect(np.evaluateFilterRule('web.test', applicable, false)).toBe(false);
    expect(np.isRuleActive({ mode: 'multiText', conditions: [conditions[1]] })).toBe(false);
    expect(np.countActiveColumnFilters({ domain: { mode: 'multiText', conditions: [conditions[1]] } })).toBe(0);
  });

  test('identifies value-less filter operators', () => {
    expect(np.isValuelessFilterOperator('empty')).toBe(true);
    expect(np.isValuelessFilterOperator('notempty')).toBe(true);
    expect(np.isValuelessFilterOperator('contains')).toBe(false);
    expect(np.isValuelessFilterOperator('')).toBe(false);
    expect(np.isValuelessFilterOperator(undefined)).toBe(false);
  });

  test('counts active columns once regardless of condition count', () => {
    const rules = {
      method: { mode: 'methodSet', include: { GET: true, POST: false } },
      status: { mode: 'statusSet', include: { '200': true, '404': false } },
      domain: {
        mode: 'multiText',
        conditions: [
          { op: 'contains', value: 'api' },
          { op: 'notcontains', value: 'internal' },
        ],
      },
      url: { mode: 'urlAdvanced', includeAny: '', includeAll: '', excludeAny: '' },
      size: { op: 'empty', value: '' },
      path: { op: 'contains', value: '' },
      waterfall: { op: 'notempty', value: '' },
    };
    expect(np.countActiveColumnFilters(rules)).toBe(4);
    expect(np.countActiveColumnFilters(null)).toBe(0);
  });
});

describe('release trust helpers', () => {
  test('detects only non-blank active search keywords', () => {
    expect(np.hasActiveSearchKeywords(null)).toBe(false);
    expect(np.hasActiveSearchKeywords([])).toBe(false);
    expect(np.hasActiveSearchKeywords([{ query: '   ' }, null])).toBe(false);
    expect(np.hasActiveSearchKeywords([{ query: 'needle' }])).toBe(true);
  });

  test('leaves malformed regex keywords as drafts while other valid keywords remain active', () => {
    const regex = { regex: true, caseSensitive: false, wholeWord: false };
    const invalid = { query: '[' };
    const valid = { query: 'api[.]example' };
    expect(np.isApplicableSearchKeyword(invalid, regex)).toBe(false);
    expect(np.hasActiveSearchKeywords([invalid], regex)).toBe(false);
    expect(np.hasActiveSearchKeywords([invalid, valid], regex)).toBe(true);
    expect(np.isApplicableSearchKeyword(valid, regex)).toBe(true);
    expect(np.isApplicableSearchKeyword(invalid, { regex: false })).toBe(true);
    expect(np.isApplicableSearchKeyword(null, regex)).toBe(false);
  });

  test('preserves the navigated row when new matches arrive before it', () => {
    const first = { id: 1 };
    const current = { id: 2 };
    const late = { id: 3 };
    expect(np.preserveMatchingRowIndex([first, current], 1, [late, first, current])).toBe(2);
  });

  test('clamps a missing navigated row without forcing first-match navigation', () => {
    expect(np.preserveMatchingRowIndex([{ id: 1 }], 4, [{ id: 2 }, { id: 3 }])).toBe(1);
    expect(np.preserveMatchingRowIndex([], -1, [{ id: 2 }])).toBe(-1);
    expect(np.preserveMatchingRowIndex([{ id: 1 }], 0, [])).toBe(-1);
  });

  test('plans forward and backward keyword navigation with wraparound', () => {
    const first = { id: 1 };
    const second = { id: 2 };
    const matches = [first, second];

    expect(np.planKeywordSearchNavigation(matches, 1, 1, matches)).toEqual({
      targetRow: first,
      keywordIndex: 0,
      globalIndex: 0,
    });
    expect(np.planKeywordSearchNavigation(matches, 0, -1, matches)).toEqual({
      targetRow: second,
      keywordIndex: 1,
      globalIndex: 1,
    });
    expect(np.planKeywordSearchNavigation(matches, -1, -1, matches).targetRow).toBe(second);
  });

  test('skips stale keyword matches and rejects missing navigation targets', () => {
    const stale = { id: 1 };
    const retained = { id: 2 };

    expect(np.planKeywordSearchNavigation([stale, retained], -1, 1, [retained])).toEqual({
      targetRow: retained,
      keywordIndex: 1,
      globalIndex: 0,
    });
    expect(np.planKeywordSearchNavigation([stale], 0, 1, [retained])).toBeNull();
    expect(np.planKeywordSearchNavigation([], -1, 1, [retained])).toBeNull();
    expect(np.planKeywordSearchNavigation([retained], -1, 0, [retained])).toBeNull();
  });

  test('plans navigation deterministically for the default retained-request scale', () => {
    const rows = Array.from({ length: 5000 }, (_, index) => ({ id: index + 1 }));
    const plan = np.planKeywordSearchNavigation(rows, rows.length - 1, 1, rows);

    expect(plan).toEqual({ targetRow: rows[0], keywordIndex: 0, globalIndex: 0 });
  });

  test('guards deferred detail rendering by selected row identity', () => {
    const rowA = { id: 1 };
    const rowB = { id: 2 };
    expect(np.shouldRenderSelectedRow(rowA, rowA)).toBe(true);
    expect(np.shouldRenderSelectedRow(rowB, rowA)).toBe(false);
    expect(np.shouldRenderSelectedRow(null, rowA)).toBe(false);
  });

  test('settles a deferred response callback into the shared row cache', async () => {
    let contentCallback;
    const row = {
      id: 9,
      responseContent: null,
      responseContentEncoding: '',
      responseContentText: null,
      responseContentError: null,
      _responseContentPromise: null,
      _reqObj: { getContent: jest.fn((callback) => { contentCallback = callback; }) },
    };

    const pending = np.cacheResponseContent(row);
    expect(row.responseContent).toBeNull();
    contentCallback('eyJsYXRlIjp0cnVlfQ==', 'base64');
    await expect(pending).resolves.toBe(row);
    expect(row.responseContent).toBe('eyJsYXRlIjp0cnVlfQ==');
    expect(row.responseContentEncoding).toBe('base64');
    expect(row.responseContentText).toBe('{"late":true}');
  });
});

describe('multi-keyword highlight planning', () => {
  test('prefers the longest overlapping literal at the same position', () => {
    expect(
      np.planKeywordHighlights('/api/v2/api', [
        { query: 'api', colorIdx: 1 },
        { query: 'api/v2', colorIdx: 4 },
      ]),
    ).toEqual([
      { start: 1, end: 7, colorIdx: 4, keywordIndex: 1 },
      { start: 8, end: 11, colorIdx: 1, keywordIndex: 0 },
    ]);
  });

  test('uses the earliest visible keyword for duplicate case-insensitive literals', () => {
    expect(
      np.planKeywordHighlights('API api', [
        { query: 'Api', colorIdx: 2 },
        { query: 'aPI', colorIdx: 5 },
      ]),
    ).toEqual([
      { start: 0, end: 3, colorIdx: 2, keywordIndex: 0 },
      { start: 4, end: 7, colorIdx: 2, keywordIndex: 0 },
    ]);
  });

  test('ignores empty keywords and escapes regex-special literals', () => {
    expect(np.planKeywordHighlights('a+b? then [x]', [{ query: '' }, { query: '   ' }])).toEqual([]);
    expect(
      np.planKeywordHighlights('a+b? then [x]', [
        { query: 'a+b?', colorIdx: 3 },
        { query: '[x]', colorIdx: 4 },
      ]),
    ).toEqual([
      { start: 0, end: 4, colorIdx: 3, keywordIndex: 0 },
      { start: 10, end: 13, colorIdx: 4, keywordIndex: 1 },
    ]);
  });
});

describe('bounded pane search', () => {
  test('keeps only the first 1,500 matches and one overflow marker in the range plan', () => {
    const source = 'x'.repeat(1024 * 1024);
    const ranges = np.planPaneSearchRanges(source, 'x', {}, 1500);
    expect(ranges).toHaveLength(1501);
    expect(ranges[0]).toEqual({ start: 0, end: 1 });
    expect(ranges.at(-1)).toEqual({ start: 1500, end: 1501 });
    expect(np.countPaneSearchHits(source, 'x', {})).toBe(source.length);
    expect(np.planPaneSearchRanges(source.slice(0, 1500), 'x', {}, 1500)).toHaveLength(1500);
    expect(np.planPaneSearchRanges('end', 'x', {}, 0)).toEqual([]);
    expect(np.planPaneSearchRanges('end x', 'x', {}, 0)).toEqual([{ start: 4, end: 5 }]);
  });

  test.each([
    ['aaaAA', 'aa', {}],
    ['id ids hid ID', 'id', { wholeWord: true }],
    ['ab+ Ab+ x', 'ab+', { caseSensitive: true }],
    ['🌍x🌍', '🌍', {}],
    ['axa', 'x*', { regex: true }],
    ['foo xfoo xfoo', '(?<=x)foo', { regex: true }],
    ['aaa', '(?=a)', { regex: true }],
    ['a', '[', { regex: true }],
  ])('matches the single-keyword planner for %j and %j', (source, query, options) => {
    const expected = np.planKeywordHighlights(source, [{ query }], options).map(({ start, end }) => ({ start, end }));
    expect(np.planPaneSearchRanges(source, query, options, 0)).toEqual(expected.slice(0, 1));
    expect(np.countPaneSearchHits(source, query, options)).toBe(expected.length);
    expect(np.planPaneSearchRanges(source, query, options, 1500)).toEqual(expected);
  });
});

describe('debounce', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test('delays function execution', () => {
    const fn = jest.fn();
    const debounced = np.debounce(fn, 100);
    debounced();
    expect(fn).not.toHaveBeenCalled();
    jest.advanceTimersByTime(100);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  test('resets timer on subsequent calls', () => {
    const fn = jest.fn();
    const debounced = np.debounce(fn, 100);
    debounced();
    jest.advanceTimersByTime(50);
    debounced();
    jest.advanceTimersByTime(50);
    expect(fn).not.toHaveBeenCalled();
    jest.advanceTimersByTime(50);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  test('drops a waiting call on cancel and takes the next one', () => {
    const fn = jest.fn();
    const debounced = np.debounce(fn, 100);
    debounced.cancel();
    debounced('dropped');
    debounced.cancel();
    jest.advanceTimersByTime(100);
    expect(fn).not.toHaveBeenCalled();
    debounced('kept');
    jest.advanceTimersByTime(100);
    expect(fn.mock.calls).toEqual([['kept']]);
  });
});
describe('getNextTabIndex', () => {
  test('moves and wraps between tabs', () => {
    expect(np.getNextTabIndex(0, 5, 'ArrowRight')).toBe(1);
    expect(np.getNextTabIndex(4, 5, 'ArrowRight')).toBe(0);
    expect(np.getNextTabIndex(0, 5, 'ArrowLeft')).toBe(4);
  });

  test('supports Home and End keys', () => {
    expect(np.getNextTabIndex(3, 5, 'Home')).toBe(0);
    expect(np.getNextTabIndex(1, 5, 'End')).toBe(4);
  });

  test('handles empty and unsupported navigation', () => {
    expect(np.getNextTabIndex(0, 0, 'ArrowRight')).toBe(-1);
    expect(np.getNextTabIndex(2, 5, 'Enter')).toBe(2);
  });
});


describe('getRowFilterValue [U3]', () => {
  test('returns initiator text for initiator column', () => {
    const row = { initiator: { text: 'app.js:42', url: 'https://example.com/app.js' } };
    expect(np.getRowFilterValue(row, 'initiator')).toBe('app.js:42');
  });

  test('returns empty string for null initiator', () => {
    const row = { initiator: null };
    expect(np.getRowFilterValue(row, 'initiator')).toBe('');
  });

  test('returns raw value for non-initiator columns', () => {
    const row = { method: 'GET', status: 200 };
    expect(np.getRowFilterValue(row, 'method')).toBe('GET');
    expect(np.getRowFilterValue(row, 'status')).toBe(200);
  });

  test('uses clientStartFilter for clientStart column', () => {
    const row = {
      clientStart: '18:00:00.000',
      clientStartFilter: '18:00',
    };
    expect(np.getRowFilterValue(row, 'clientStart')).toBe('18:00');
  });

  test('uses serverDoneFilter for serverDone column', () => {
    const row = {
      serverDone: '18:00:05.123',
      serverDoneFilter: '18:00',
    };
    expect(np.getRowFilterValue(row, 'serverDone')).toBe('18:00');
  });

  test('returns empty string for null values', () => {
    const row = { domain: null };
    expect(np.getRowFilterValue(row, 'domain')).toBe('');
  });
});

describe('rules the list filter leaves out', () => {
  test('a rule is left out only when it accepts every value', () => {
    const values = ['', ' ', 'GET', 'purge', 'https://a.test/x', '09:30', '200', '0', '404', 'x', null, undefined, 200, 0, NaN];
    const blanks = ['', '  ', null, undefined];
    const rules = [{}, { mode: 'unknown' }, ...Object.values(np.deserializeFilterState(null))];
    for (const op of [undefined, 'contains', 'notcontains', 'equals', 'notequals', 'startswith', 'endswith', 'regex', 'empty', 'notempty', 'gt', 'lte', 'odd']) {
      for (const value of [...blanks, 'x', '200', 0]) {
        rules.push({ op, value }, { mode: 'multiText', conditions: [{ op, value }, { op: 'contains', value: '' }] });
      }
    }
    rules.push(
      { mode: 'multiText' }, { mode: 'multiText', conditions: [] },
      { mode: 'methodSet' }, { mode: 'methodSet', include: { GET: true } },
      { mode: 'statusSet' }, { mode: 'statusSet', include: { 404: false } }, { mode: 'statusSet', excludedFamilies: ['4xx'] },
      { mode: 'timeRange' }, { mode: 'timeRange', start: '09:00', end: '' }, { mode: 'timeRange', start: '', end: '10:00' },
      { mode: 'urlAdvanced' }, { mode: 'urlAdvanced', includeAny: ' ', includeAll: '', excludeAny: null },
      { mode: 'urlAdvanced', includeAny: ',' }, { mode: 'urlAdvanced', includeAll: 'x' }, { mode: 'urlAdvanced', excludeAny: 'x' },
    );
    let left = 0;
    for (const rule of rules) {
      if (!np.acceptsEveryValue(rule)) continue;
      left += 1;
      for (const value of values) {
        for (const isNumeric of [false, true]) expect([rule, value, np.evaluateFilterRule(value, rule, isNumeric)]).toEqual([rule, value, true]);
      }
    }
    expect(left).toBeGreaterThan(40);
    // Every column starts with a rule that is left out.
    for (const rule of Object.values(np.deserializeFilterState(null))) expect(np.acceptsEveryValue(rule)).toBe(true);
    for (const rule of [{ op: 'empty', value: '' }, { op: 'contains', value: 'x' }, { mode: 'multiText', conditions: [{ op: 'notempty', value: '' }] }]) {
      expect(np.acceptsEveryValue(rule)).toBe(false);
    }
  });

  test('status classes come from whole codes alone', () => {
    const classOf = (status) => {
      const name = Number.isInteger(status) ? Math.floor(status / 100) + 'xx' : '';
      return ['2xx', '3xx', '4xx', '5xx'].includes(name) ? name : 'other';
    };
    for (const status of [...Array.from({ length: 800 }, (_, code) => code), -200, 2000, 200.5, NaN, '200', null, undefined]) {
      expect([status, np.classifyStatusClass(status)]).toEqual([status, classOf(status)]);
    }
  });
});

describe('evaluateFilterRule', () => {
  test('supports contains and notcontains', () => {
    expect(np.evaluateFilterRule('hello world', { op: 'contains', value: 'world' }, false)).toBe(true);
    expect(np.evaluateFilterRule('hello world', { op: 'notcontains', value: 'world' }, false)).toBe(false);
  });

  test('supports equals and notequals', () => {
    expect(np.evaluateFilterRule('GET', { op: 'equals', value: 'get' }, false)).toBe(true);
    expect(np.evaluateFilterRule('GET', { op: 'notequals', value: 'POST' }, false)).toBe(true);
  });

  test('supports startsWith / endsWith', () => {
    expect(np.evaluateFilterRule('https://example.com/api', { op: 'startswith', value: 'https://' }, false)).toBe(true);
    expect(np.evaluateFilterRule('https://example.com/api', { op: 'endswith', value: '/api' }, false)).toBe(true);
  });

  test('supports regex and invalid regex handling', () => {
    expect(np.evaluateFilterRule('microsoft.7389c30.js:188', { op: 'regex', value: 'microsoft\\..*js' }, false)).toBe(true);
    expect(np.evaluateFilterRule('abc', { op: 'regex', value: '[abc' }, false)).toBe(false);
  });

  test('supports numeric operators', () => {
    expect(np.evaluateFilterRule(204, { op: 'equals', value: '204' }, true)).toBe(true);
    expect(np.evaluateFilterRule(204, { op: 'gt', value: '200' }, true)).toBe(true);
    expect(np.evaluateFilterRule(204, { op: 'lt', value: '300' }, true)).toBe(true);
    expect(np.evaluateFilterRule(204, { op: 'lte', value: '203' }, true)).toBe(false);
  });

  test('supports empty / notempty', () => {
    expect(np.evaluateFilterRule('', { op: 'empty', value: '' }, false)).toBe(true);
    expect(np.evaluateFilterRule('x', { op: 'notempty', value: '' }, false)).toBe(true);
  });

  test('supports methodSet mode for multiple allowed methods', () => {
    const rule = {
      mode: 'methodSet',
      include: {
        GET: true,
        POST: true,
        PUT: false,
        DELETE: false,
        PATCH: false,
        HEAD: false,
        OPTIONS: false,
      },
    };
    expect(np.evaluateFilterRule('GET', rule, false)).toBe(true);
    expect(np.evaluateFilterRule('post', rule, false)).toBe(true);
    expect(np.evaluateFilterRule('PUT', rule, false)).toBe(false);
  });

  test('applies status-family defaults to future codes and preserves individual overrides', () => {
    const rule = { mode: 'statusSet', excludedFamilies: ['4xx', 'other'], include: { 404: true, 503: false } };
    const restored = np.deserializeFilterState(np.serializeFilterState({ status: rule })).status;
    expect(np.isRuleActive(restored)).toBe(true);
    expect([200, 304, 418, 499, 404, 503, 599, 101, 0].map((code) => np.evaluateFilterRule(code, restored, true)))
      .toEqual([true, true, false, false, true, false, true, false, false]);
    expect(np.isRuleActive({ mode: 'statusSet', excludedFamilies: ['4xx'], include: {} })).toBe(true);
  });

  test('supports statusSet mode for status code filtering', () => {
    const rule = {
      mode: 'statusSet',
      include: { '200': true, '201': true, '404': false, '500': false },
    };
    expect(np.evaluateFilterRule('200', rule, false)).toBe(true);
    expect(np.evaluateFilterRule('404', rule, false)).toBe(false);
    expect(np.evaluateFilterRule('302', rule, false)).toBe(true); // not in include = show
  });

  test('supports urlAdvanced include and exclude conditions', () => {
    const rule = {
      mode: 'urlAdvanced',
      includeAny: 'ZZZZZZZZ',
      includeAll: '',
      excludeAny: 'XXXXXXXX,YYYYYYYYYYYY',
      caseSensitive: false,
    };
    expect(np.evaluateFilterRule('https://contoso/api/ZZZZZZZZ/orders', rule, false)).toBe(true);
    expect(np.evaluateFilterRule('https://contoso/api/orders', rule, false)).toBe(false);
    expect(np.evaluateFilterRule('https://contoso/api/ZZZZZZZZ/XXXXXXXX', rule, false)).toBe(false);
  });

  test('supports urlAdvanced includeAll with case-sensitive option', () => {
    const rule = {
      mode: 'urlAdvanced',
      includeAny: '',
      includeAll: 'TenantA,Orders',
      excludeAny: '',
      caseSensitive: true,
    };
    expect(np.evaluateFilterRule('https://contoso/TenantA/Orders', rule, false)).toBe(true);
    expect(np.evaluateFilterRule('https://contoso/tenanta/orders', rule, false)).toBe(false);
  });

  test('supports timeRange mode with visual time input values', () => {
    const rule = {
      mode: 'timeRange',
      start: '09:00',
      end: '17:30',
    };
    expect(np.evaluateFilterRule('09:15', rule, false)).toBe(true);
    expect(np.evaluateFilterRule('18:00', rule, false)).toBe(false);
  });

  test('supports timeRange mode across midnight', () => {
    const rule = {
      mode: 'timeRange',
      start: '22:00',
      end: '02:00',
    };
    expect(np.evaluateFilterRule('23:45', rule, false)).toBe(true);
    expect(np.evaluateFilterRule('01:30', rule, false)).toBe(true);
    expect(np.evaluateFilterRule('12:00', rule, false)).toBe(false);
  });

  test('excludes missing and malformed times whenever a time range has a bound', () => {
    const bounds = [
      { start: '22:00', end: '02:00' },
      { start: '09:00', end: '17:30' },
      { start: '22:00', end: '' },
      { start: '', end: '02:00' },
    ];
    for (const bound of bounds) {
      const rule = { mode: 'timeRange', ...bound };
      for (const value of ['', null, undefined, ' ', 'invalid', '25:00', '12:60', '01:30:75']) {
        expect(np.evaluateFilterRule(value, rule, false)).toBe(false);
      }
    }
    for (const value of ['', null, 'invalid']) {
      expect(np.evaluateFilterRule(value, { mode: 'timeRange', start: '', end: '' }, false)).toBe(true);
    }
  });

  test('keeps valid single-sided, normal, and overnight time bounds inclusive', () => {
    const normal = { mode: 'timeRange', start: '09:00', end: '17:30' };
    expect(np.evaluateFilterRule('09:00', normal, false)).toBe(true);
    expect(np.evaluateFilterRule('17:30', normal, false)).toBe(true);
    expect(np.evaluateFilterRule('08:59', normal, false)).toBe(false);
    expect(np.evaluateFilterRule('17:31', normal, false)).toBe(false);

    const from = { mode: 'timeRange', start: '22:00', end: '' };
    expect(np.evaluateFilterRule('22:00', from, false)).toBe(true);
    expect(np.evaluateFilterRule('21:59', from, false)).toBe(false);
    const to = { mode: 'timeRange', start: '', end: '02:00' };
    expect(np.evaluateFilterRule('02:00', to, false)).toBe(true);
    expect(np.evaluateFilterRule('02:01', to, false)).toBe(false);

    const overnight = { mode: 'timeRange', start: '22:00', end: '02:00' };
    expect(np.evaluateFilterRule('23:45:59.123', overnight, false)).toBe(true);
    expect(np.evaluateFilterRule('01:30:00.000', overnight, false)).toBe(true);
  });

  test('does not match blank Server done or missing Client start from captured requests', () => {
    const overnight = { mode: 'timeRange', start: '22:00', end: '02:00' };
    const request = {
      startedDateTime: new Date(2026, 0, 15, 23, 45).toISOString(),
      time: 0,
      request: { method: 'GET', url: 'https://example.test/zero-duration' },
      response: { status: 304 },
    };
    const row = np.buildRowFromRequest(request, 1);
    expect(np.getRowFilterValue(row, 'clientStart')).toBe('23:45');
    expect(np.evaluateFilterRule(np.getRowFilterValue(row, 'clientStart'), overnight, false)).toBe(true);
    expect(np.getRowFilterValue(row, 'serverDone')).toBe('');
    expect(np.evaluateFilterRule(np.getRowFilterValue(row, 'serverDone'), overnight, false)).toBe(false);

    for (const startedDateTime of ['', 'not-a-date']) {
      const missingStart = np.buildRowFromRequest({ ...request, startedDateTime, time: 10 }, 2);
      expect(np.getRowFilterValue(missingStart, 'clientStart')).toBe(startedDateTime);
      expect(np.evaluateFilterRule(np.getRowFilterValue(missingStart, 'clientStart'), overnight, false)).toBe(false);
    }
  });

  test('supports multiText mode with multiple AND conditions', () => {
    const rule = {
      mode: 'multiText',
      conditions: [
        { op: 'contains', value: 'contoso' },
        { op: 'contains', value: 'api' },
      ],
    };
    expect(np.evaluateFilterRule('api.contoso.com', rule, false)).toBe(true);
    expect(np.evaluateFilterRule('www.contoso.com', rule, false)).toBe(false);
  });

  test('supports multiText mode with notcontains conditions', () => {
    const rule = {
      mode: 'multiText',
      conditions: [
        { op: 'contains', value: '/orders' },
        { op: 'notcontains', value: '/internal' },
      ],
    };
    expect(np.evaluateFilterRule('/api/orders/123', rule, false)).toBe(true);
    expect(np.evaluateFilterRule('/api/internal/orders/123', rule, false)).toBe(false);
  });

  test('supports empty / notempty inside multiText conditions', () => {
    const emptyRule = { mode: 'multiText', conditions: [{ op: 'empty', value: '' }] };
    expect(np.evaluateFilterRule('', emptyRule, false)).toBe(true);
    expect(np.evaluateFilterRule('contoso.com', emptyRule, false)).toBe(false);

    const notEmptyRule = { mode: 'multiText', conditions: [{ op: 'notempty', value: '' }] };
    expect(np.evaluateFilterRule('contoso.com', notEmptyRule, false)).toBe(true);
    expect(np.evaluateFilterRule('', notEmptyRule, false)).toBe(false);
  });

  test('combines value-less and text multiText conditions with AND semantics', () => {
    const rule = {
      mode: 'multiText',
      conditions: [
        { op: 'notempty', value: '' },
        { op: 'contains', value: 'api' },
      ],
    };
    expect(np.evaluateFilterRule('api.contoso.com', rule, false)).toBe(true);
    expect(np.evaluateFilterRule('www.contoso.com', rule, false)).toBe(false);
    expect(np.evaluateFilterRule('', rule, false)).toBe(false);
  });

  test('still treats blank-value text multiText conditions as match-all', () => {
    const rule = { mode: 'multiText', conditions: [{ op: 'contains', value: '   ' }] };
    expect(np.evaluateFilterRule('anything', rule, false)).toBe(true);
    expect(np.evaluateFilterRule('', rule, false)).toBe(true);
  });
});

describe('DEFAULT_METHOD_FILTERS', () => {
  test('returns a fresh object with all methods true', () => {
    const filters = np.DEFAULT_METHOD_FILTERS();
    expect(filters).toEqual({
      GET: true,
      POST: true,
      PUT: true,
      DELETE: true,
      PATCH: true,
      HEAD: true,
      OPTIONS: true,
    });
    // Ensure it returns a new object each time
    const filters2 = np.DEFAULT_METHOD_FILTERS();
    expect(filters).not.toBe(filters2);
  });
});

describe('deepSearchMatch', () => {
  const allScope = { reqBody: true, resBody: true, reqHeaders: true, resHeaders: true };
  const noScope = { reqBody: false, resBody: false, reqHeaders: false, resHeaders: false };

  const makeRow = (overrides) => ({
    requestPostData: null,
    responseContent: null,
    requestHeaders: [],
    responseHeaders: [],
    ...overrides,
  });

  test('returns false for empty query', () => {
    const row = makeRow({ responseContent: 'hello world' });
    expect(np.deepSearchMatch(row, '', allScope)).toBe(false);
  });

  test('matches request body (postData.text)', () => {
    const row = makeRow({ requestPostData: { text: '{"username":"admin"}' } });
    expect(np.deepSearchMatch(row, 'admin', allScope)).toBe(true);
    expect(np.deepSearchMatch(row, 'password', allScope)).toBe(false);
  });

  test('matches response body', () => {
    const row = makeRow({ responseContent: '{"result":"success","token":"abc123"}' });
    expect(np.deepSearchMatch(row, 'abc123', allScope)).toBe(true);
    expect(np.deepSearchMatch(row, 'failure', allScope)).toBe(false);
  });

  test('matches request headers', () => {
    const row = makeRow({
      requestHeaders: [
        { name: 'Authorization', value: 'Bearer tok_xyz' },
        { name: 'Content-Type', value: 'application/json' },
      ],
    });
    expect(np.deepSearchMatch(row, 'Bearer', allScope)).toBe(true);
    expect(np.deepSearchMatch(row, 'authorization', allScope)).toBe(true); // case-insensitive
    expect(np.deepSearchMatch(row, 'text/html', allScope)).toBe(false);
  });

  test('matches response headers', () => {
    const row = makeRow({
      responseHeaders: [
        { name: 'Set-Cookie', value: 'session=abc; Path=/' },
      ],
    });
    expect(np.deepSearchMatch(row, 'session=abc', allScope)).toBe(true);
    expect(np.deepSearchMatch(row, 'Set-Cookie', allScope)).toBe(true);
  });

  test('respects scope toggles', () => {
    const row = makeRow({
      requestPostData: { text: 'findme' },
      responseContent: 'findme',
      requestHeaders: [{ name: 'X-Find', value: 'findme' }],
      responseHeaders: [{ name: 'X-Find', value: 'findme' }],
    });
    // Only reqBody
    expect(np.deepSearchMatch(row, 'findme', { reqBody: true, resBody: false, reqHeaders: false, resHeaders: false })).toBe(true);
    // Only resBody
    expect(np.deepSearchMatch(row, 'findme', { reqBody: false, resBody: true, reqHeaders: false, resHeaders: false })).toBe(true);
    // Only reqHeaders
    expect(np.deepSearchMatch(row, 'findme', { reqBody: false, resBody: false, reqHeaders: true, resHeaders: false })).toBe(true);
    // Only resHeaders
    expect(np.deepSearchMatch(row, 'findme', { reqBody: false, resBody: false, reqHeaders: false, resHeaders: true })).toBe(true);
    // None
    expect(np.deepSearchMatch(row, 'findme', noScope)).toBe(false);
  });

  test('handles null/empty fields gracefully', () => {
    const row = makeRow({});
    expect(np.deepSearchMatch(row, 'anything', allScope)).toBe(false);
  });

  test('case-insensitive matching', () => {
    const row = makeRow({ responseContent: 'Hello World' });
    expect(np.deepSearchMatch(row, 'HELLO', allScope)).toBe(true);
    expect(np.deepSearchMatch(row, 'hello', allScope)).toBe(true);
  });

  test('matches URL, domain, path, method, status, type fields when url scope enabled', () => {
    const row = makeRow({ url: 'https://api.example.com/users?id=1', domain: 'api.example.com', path: '/users', method: 'POST', status: 201, type: 'xhr' });
    const urlScope = { url: true, reqBody: false, resBody: false, reqHeaders: false, resHeaders: false };
    expect(np.deepSearchMatch(row, 'example.com', urlScope)).toBe(true);
    expect(np.deepSearchMatch(row, '/users', urlScope)).toBe(true);
    expect(np.deepSearchMatch(row, 'POST', urlScope)).toBe(true);
    expect(np.deepSearchMatch(row, '201', urlScope)).toBe(true);
    expect(np.deepSearchMatch(row, 'xhr', urlScope)).toBe(true);
    expect(np.deepSearchMatch(row, 'notfound', urlScope)).toBe(false);
  });

  test('url scope disabled skips URL fields', () => {
    const row = makeRow({ url: 'https://api.example.com/test', domain: 'api.example.com', path: '/test', method: 'GET', status: 200 });
    const noUrlScope = { url: false, reqBody: false, resBody: false, reqHeaders: false, resHeaders: false };
    expect(np.deepSearchMatch(row, 'example.com', noUrlScope)).toBe(false);
  });
});

describe('formatRowSummary', () => {
  test('formats basic row summary', () => {
    const row = {
      id: 42,
      method: 'POST',
      url: 'https://api.example.com/users',
      status: 201,
      statusText: 'Created',
      type: 'application/json',
      duration: 150,
      size: 2048,
      clientStart: '14:30:05.123',
      serverDone: '14:30:05.273',
      domain: 'api.example.com',
      initiator: { text: 'JS: app.js:42' },
    };
    const text = np.formatRowSummary(row);
    expect(text).toContain('[42] POST https://api.example.com/users');
    expect(text).toContain('Status: 201 Created');
    expect(text).toContain('Type: application/json');
    expect(text).toContain('Duration: 150 ms');
    expect(text).toContain('Size: 2.0 KB');
    expect(text).toContain('Time: 14:30:05.123 - 14:30:05.273');
    expect(text).toContain('Domain: api.example.com');
    expect(text).toContain('Initiator: JS: app.js:42');
  });

  test('handles missing optional fields', () => {
    const row = {
      id: 1,
      method: 'GET',
      url: 'https://example.com/',
      status: 200,
      statusText: '',
      type: '',
      duration: 0,
      size: 0,
      clientStart: '',
      serverDone: '',
      domain: '',
      initiator: null,
    };
    const text = np.formatRowSummary(row);
    expect(text).toContain('[1] GET https://example.com/');
    expect(text).toContain('Status: 200');
    expect(text).toContain('Type: (none)');
    expect(text).not.toContain('Domain:');
    expect(text).not.toContain('Initiator:');
  });
});


describe('scale trust helpers', () => {
  const searchKey = (keywords, extra = {}) =>
    np.getSearchRenderKey({
      keywords,
      options: { caseSensitive: false, regex: false, wholeWord: false },
      scope: { url: true, reqBody: true, resBody: true },
      matchesOnly: false,
      ...extra,
    });
  const eligible = (
    sort,
    activeFilterCount = 0,
    keywords = [],
    renderedActiveFilterCount = activeFilterCount,
    renderedKeywords = keywords,
  ) =>
    np.isIncrementalAppendEligible(
      sort,
      activeFilterCount,
      searchKey(keywords),
      renderedActiveFilterCount,
      searchKey(renderedKeywords),
    );

  test('allows natural order with no sort or ID ascending', () => {
    expect(eligible(null)).toBe(true);
    expect(eligible({ colId: null, direction: null })).toBe(true);
    expect(eligible({ colId: 'id', direction: 'asc' })).toBe(true);
  });

  test('rejects ID descending and other active sorts', () => {
    expect(eligible({ colId: 'id', direction: 'desc' })).toBe(false);
    expect(eligible({ colId: 'status', direction: 'asc' })).toBe(false);
  });

  test('rejects active column filters', () => {
    expect(eligible({ colId: 'id', direction: 'asc' }, 1)).toBe(false);
  });

  test('rejects a relaxed filter until a full render synchronizes filtered rows', () => {
    expect(eligible({ colId: 'id', direction: 'asc' }, 0, [], 1)).toBe(false);
    expect(eligible({ colId: 'id', direction: 'asc' }, 0, [], 0)).toBe(true);
  });

  test('appends under the search the rows were rendered for', () => {
    const needle = [{ query: 'needle', colorIdx: 0 }];
    expect(eligible(null, 0, needle)).toBe(true);
    expect(eligible(null, 0, needle, 0, [])).toBe(false);
    expect(eligible(null, 0, [], 0, needle)).toBe(false);
    expect(eligible(null, 0, needle, 0, [{ query: 'needl', colorIdx: 0 }])).toBe(false);
    expect(eligible({ colId: 'status', direction: 'asc' }, 0, needle)).toBe(false);
    expect(eligible(null, 1, needle)).toBe(false);
    // A rendered key that was never recorded counts as no search.
    expect(np.isIncrementalAppendEligible(null, 0, '', 0, undefined)).toBe(true);
    expect(np.isIncrementalAppendEligible(null, 0, searchKey(needle), 0, undefined)).toBe(false);
  });

  test('keys a search by what it paints, ignoring blank and invalid keywords', () => {
    expect(searchKey([])).toBe('');
    expect(searchKey([{ query: '   ', colorIdx: 0 }])).toBe('');
    expect(searchKey([{ query: '[', colorIdx: 0 }], { options: { regex: true } })).toBe('');
    expect(searchKey([{ query: '[', colorIdx: 0 }, { query: 'api', colorIdx: 1 }], { options: { regex: true } })).not.toBe('');
    expect(np.getSearchRenderKey(null)).toBe('');
    const base = searchKey([{ query: 'api', colorIdx: 0 }]);
    expect(base).not.toBe('');
    expect(searchKey([{ query: 'api', colorIdx: 0 }])).toBe(base);
    expect(searchKey([{ query: 'api', colorIdx: 1 }])).not.toBe(base);
    expect(searchKey([{ query: 'Api', colorIdx: 0 }])).not.toBe(base);
    expect(searchKey([{ query: 'api', colorIdx: 0 }], { matchesOnly: true })).not.toBe(base);
    expect(searchKey([{ query: 'api', colorIdx: 0 }], { scope: { url: true } })).not.toBe(base);
    expect(searchKey([{ query: 'api', colorIdx: 0 }], { options: { caseSensitive: true } })).not.toBe(base);
    expect(searchKey([{ query: 'api', colorIdx: 0 }, { query: '', colorIdx: 1 }])).not.toBe(base);
  });

  test('re-evaluates changed state instead of trusting an earlier decision', () => {
    const schedulingState = { sort: null, filters: 0, keywords: [] };
    const rendered = [];
    expect(eligible(schedulingState.sort, schedulingState.filters, schedulingState.keywords, 0, rendered)).toBe(true);
    schedulingState.keywords.push({ query: 'changed before flush', colorIdx: 0 });
    expect(eligible(schedulingState.sort, schedulingState.filters, schedulingState.keywords, 0, rendered)).toBe(false);
  });

  describe('search matcher memo', () => {
    const scope = { url: true, reqBody: true, resBody: true, reqHeaders: false, resHeaders: false };
    const options = { caseSensitive: false, regex: false, wholeWord: false };
    const makeRow = (extra = {}) => ({
      url: 'https://example.test/api', domain: 'example.test', path: '/api', method: 'GET', status: 200,
      type: 'json', requestHeaders: [], responseHeaders: [], responseContentState: 'cached',
      responseContent: '{"token":"alpha"}', responseContentText: '{"token":"alpha"}', ...extra,
    });

    test('answers like deepSearchMatch', () => {
      const row = makeRow();
      const matcher = np.createSearchMatcher(null, scope, options, ['alpha', 'beta', 'api']);
      for (const query of ['alpha', 'beta', 'api']) {
        expect(matcher.matches(row, query)).toBe(np.deepSearchMatch(row, query, scope, options));
      }
    });

    test('reuses an answer while the searched fields are unchanged', () => {
      const row = makeRow();
      const first = np.createSearchMatcher(null, scope, options, ['alpha']);
      expect(first.matches(row, 'alpha')).toBe(true);
      // A cached answer survives a write the search cannot see.
      row.size = 999;
      const second = np.createSearchMatcher(first.memo, scope, options, ['alpha']);
      expect(second.memo.rows.size).toBe(0);
      expect(second.matches(row, 'alpha')).toBe(true);
      expect(second.memo.rows.get(row)).toBe(first.memo.rows.get(row));
    });

    test('searches a row again when a searched field changes', () => {
      const cases = [
        (row) => { row.responseContentText = '{"token":"beta"}'; row.responseContent = row.responseContentText; },
        (row) => { row.responseContent = null; row.responseContentText = null; row.responseContentState = 'evicted'; },
        (row) => { row.url = 'https://example.test/other'; },
        (row) => { row.status = 503; },
        (row) => { row.failureReason = 'net::ERR_FAILED'; },
        (row) => { row.requestPostData = { text: 'alpha=1' }; },
        (row) => { row.responseHeaders = [{ name: 'x-alpha', value: '1' }]; },
        (row) => { row.responseContentEncoding = 'base64'; },
      ];
      for (const change of cases) {
        const row = makeRow();
        const first = np.createSearchMatcher(null, { ...scope, resHeaders: true }, options, ['alpha']);
        first.matches(row, 'alpha');
        change(row);
        const second = np.createSearchMatcher(first.memo, { ...scope, resHeaders: true }, options, ['alpha']);
        expect(second.matches(row, 'alpha')).toBe(np.deepSearchMatch(row, 'alpha', { ...scope, resHeaders: true }, options));
        expect(second.memo.rows.get(row)).not.toBe(first.memo.rows.get(row));
      }
      const row = makeRow();
      const first = np.createSearchMatcher(null, scope, options, ['alpha']);
      expect(first.matches(row, 'alpha')).toBe(true);
      row.responseContent = null;
      row.responseContentText = null;
      expect(np.createSearchMatcher(first.memo, scope, options, ['alpha']).matches(row, 'alpha')).toBe(false);
    });

    test('lists the rows whose searched fields changed since the previous refresh', () => {
      const unchanged = makeRow();
      const changed = makeRow();
      const added = makeRow();
      const first = np.createSearchMatcher(null, scope, options, ['alpha']);
      first.matches(unchanged, 'alpha');
      first.matches(changed, 'alpha');
      expect(first.changedRows).toEqual([]);
      changed.responseHeaders = [{ name: 'x-new', value: '1' }];
      const second = np.createSearchMatcher(first.memo, scope, options, ['alpha']);
      for (const row of [unchanged, changed, added]) second.matches(row, 'alpha');
      // A row the previous refresh never saw is painted fresh, so it is not listed.
      expect(second.changedRows).toEqual([changed]);
    });

    test('starts over when the scope or options change', () => {
      const row = makeRow();
      const first = np.createSearchMatcher(null, scope, options, ['alpha']);
      expect(first.matches(row, 'alpha')).toBe(true);
      const urlOnly = np.createSearchMatcher(first.memo, { ...scope, resBody: false }, options, ['alpha']);
      expect(urlOnly.matches(row, 'alpha')).toBe(false);
      const caseSensitive = np.createSearchMatcher(first.memo, scope, { ...options, caseSensitive: true }, ['ALPHA']);
      expect(caseSensitive.matches(row, 'ALPHA')).toBe(false);
    });

    test('keeps only the rows and queries of the current refresh', () => {
      const kept = makeRow();
      const dropped = makeRow();
      const first = np.createSearchMatcher(null, scope, options, ['alpha', 'beta']);
      first.matches(kept, 'alpha');
      first.matches(kept, 'beta');
      first.matches(dropped, 'alpha');
      const second = np.createSearchMatcher(first.memo, scope, options, ['alpha']);
      second.matches(kept, 'alpha');
      expect([...second.memo.rows.keys()]).toEqual([kept]);
      expect(second.memo.queries).toEqual(['alpha']);
    });

    test('carries an answer to its new place when the queries change, without touching the previous memo', () => {
      const row = makeRow();
      const first = np.createSearchMatcher(null, scope, options, ['beta', 'alpha']);
      first.matches(row, 'beta');
      first.matches(row, 'alpha');
      const before = { ...first.memo.rows.get(row) };
      const second = np.createSearchMatcher(first.memo, scope, options, ['alpha', 'gamma']);
      expect(second.matches(row, 'alpha')).toBe(true);
      expect(second.memo.rows.get(row)).toMatchObject({ known: 1, hits: 1 });
      expect(second.matches(row, 'gamma')).toBe(false);
      expect(second.memo.rows.get(row)).toMatchObject({ known: 3, hits: 1 });
      expect(first.memo.rows.get(row)).toEqual(before);
    });

    test('answers more queries than the memo has bits for', () => {
      const row = makeRow({ responseContentText: 'q40 q3', responseContent: 'q40 q3' });
      const queries = Array.from({ length: 42 }, (_, index) => 'q' + index);
      const matcher = np.createSearchMatcher(null, scope, options, queries);
      expect(queries.filter((query) => matcher.matches(row, query))).toEqual(['q3', 'q4', 'q40']);
    });

    test('a resumed matcher keeps its memo and searches only the rows that changed since', () => {
      const kept = makeRow();
      const changed = makeRow();
      const matcher = np.createSearchMatcher(null, scope, options, ['alpha', 'beta']);
      for (const row of [kept, changed]) expect(matcher.matches(row, 'alpha')).toBe(true);
      const memo = matcher.memo;
      const keptEntry = memo.rows.get(kept);
      // Until it is resumed, an answer stands whatever happens to the row.
      changed.responseContent = '{"token":"beta"}';
      changed.responseContentText = '{"token":"beta"}';
      expect(matcher.matches(changed, 'alpha')).toBe(true);
      expect(matcher.resume({ ...scope }, { ...options }, ['alpha', 'beta'])).toBe(true);
      expect(matcher.memo).toBe(memo);
      expect(matcher.matches(kept, 'alpha')).toBe(true);
      expect(memo.rows.get(kept)).toBe(keptEntry);
      expect(matcher.changedRows).toEqual([]);
      expect(matcher.matches(changed, 'alpha')).toBe(false);
      expect(matcher.matches(changed, 'beta')).toBe(true);
      expect(matcher.changedRows).toEqual([changed]);
      // A row first asked about after the resume is searched as usual.
      const late = makeRow({ responseContent: 'beta', responseContentText: 'beta' });
      expect(matcher.matches(late, 'beta')).toBe(true);
      expect(memo.rows.size).toBe(3);
      // It answers like a matcher started from its memo.
      const fresh = np.createSearchMatcher(memo, scope, options, ['alpha', 'beta']);
      for (const row of [kept, changed, late]) {
        for (const query of ['alpha', 'beta']) expect(fresh.matches(row, query)).toBe(matcher.matches(row, query));
      }
    });

    test('the rows of a memo are kept apart whatever their ids', () => {
      const ids = [undefined, null, 'x', -1, 1.5, NaN, 0, 1, 1, 1023, 1024, 5000000, 2 ** 31, 2 ** 40, 7, 7, 7];
      const rows = ids.map((id, index) => makeRow({ id, url: 'https://example.test/row-' + index + '-' }));
      const queries = rows.map((_row, index) => 'row-' + index + '-');
      const matcher = np.createSearchMatcher(null, scope, options, queries);
      for (let pass = 0; pass < 2; pass += 1) {
        rows.forEach((row, at) => queries.forEach((query, index) => expect(matcher.matches(row, query)).toBe(index === at)));
        expect(matcher.memo.rows.size).toBe(rows.length);
      }
      expect(new Set(matcher.memo.rows.keys())).toEqual(new Set(rows));
      const { rows: table } = matcher.memo;
      expect(table.get(makeRow({ id: 7 }))).toBeUndefined();
      expect(table.delete(makeRow({ id: 7 }))).toBe(false);
      rows.forEach((row, at) => {
        expect([table.delete(row), table.delete(row), table.get(row), table.size]).toEqual([true, false, undefined, rows.length - at - 1]);
        for (const other of rows.slice(at + 1)) expect(table.get(other).row).toBe(other);
      });
      expect([...table.keys()]).toEqual([]);
      // The second row of an id keeps its entry when the first one leaves and comes back.
      const [first, second] = [makeRow({ id: 3 }), makeRow({ id: 3 })];
      for (const row of [first, second]) matcher.matches(row, queries[0]);
      const kept = table.get(second);
      table.delete(first);
      matcher.matches(second, queries[1]);
      matcher.matches(first, queries[1]);
      expect(table.get(second)).toBe(kept);
      expect(table.size).toBe(2);
    });

    test('a matcher is not resumed for another scope, option or list of keywords', () => {
      const row = makeRow();
      const others = [
        [{ ...scope, resBody: false }, options, ['alpha']],
        [scope, { ...options, caseSensitive: true }, ['alpha']],
        [scope, options, ['alpha', 'beta']],
        [scope, options, ['beta']],
        [scope, options, []],
      ];
      for (const [nextScope, nextOptions, nextQueries] of others) {
        const matcher = np.createSearchMatcher(null, scope, options, ['alpha']);
        expect(matcher.matches(row, 'alpha')).toBe(true);
        expect(matcher.resume(nextScope, nextOptions, nextQueries)).toBe(false);
      }
    });
  });

  describe('rows a search of the uncached bodies has dealt with', () => {
    test('an archive row carries the mark on its source and any other row is kept in a set', () => {
      const attempted = np.createResponseSearchMarks('attemptedBy');
      const searched = np.createResponseSearchMarks('searchedBy');
      const archived = { _responseSearchSource: { attemptedBy: null, searchedBy: null } };
      const live = {};
      for (const row of [archived, live]) {
        expect([attempted.has(row), searched.has(row)]).toEqual([false, false]);
        attempted.add(row);
        expect([attempted.has(row), searched.has(row)]).toEqual([true, false]);
        searched.add(row);
        expect([attempted.has(row), searched.has(row)]).toEqual([true, true]);
      }
      expect(Object.keys(live)).toEqual([]);
      // The next search starts with no row dealt with.
      const next = np.createResponseSearchMarks('searchedBy');
      expect([next.has(archived), next.has(live)]).toEqual([false, false]);
      next.add(archived);
      expect([next.has(archived), searched.has(archived), attempted.has(archived)]).toEqual([true, false, true]);
    });

    test('the coverage note reads the marks as it reads a set', () => {
      const searched = np.createResponseSearchMarks('searchedBy');
      const row = (extra = {}) => ({ responseContentState: 'unavailable', _responseSearchSource: { searchedBy: null }, ...extra });
      const rows = [row(), row(), row({ _responseSearchSource: null, _reqObj: { getContent() {} } })];
      const reasons = new WeakMap();
      expect(np.getUnsearchedResponseBodyReasons(rows, { searched, reasons })).toEqual({ queued: 3 });
      searched.add(rows[0]);
      searched.add(rows[2]);
      expect(np.getUnsearchedResponseBodyReasons(rows, { searched, reasons })).toEqual({ queued: 1 });
    });
  });

  test('returns only missing rows for one append batch', () => {
    const existingIds = Array.from({ length: 1000 }, (_, index) => index + 1);
    const queuedRows = [{ id: 1000 }, { id: 1001 }, { id: 1002 }, { id: 1002 }];
    const batch = np.getIncrementalAppendBatch(queuedRows, existingIds);
    expect(batch.map((row) => row.id)).toEqual([1001, 1002]);
    expect(batch).toHaveLength(2);
  });

  test('retains only current row identities without accepting stale clones', () => {
    const first = { id: 1 };
    const second = { id: 2 };
    const staleClone = { id: 2 };

    expect(np.retainRowsByIdentity([second, staleClone, first, second], [first, second]))
      .toEqual([second, first, second]);
  });
});

describe('clampPopupPosition', () => {
  test('clamps left and top overflow to the eight-pixel edge', () => {
    expect(np.clampPopupPosition(-20, -30, 120, 80, 500, 400)).toEqual({
      left: 8,
      top: 8,
      maxWidth: 484,
      maxHeight: 384,
    });
  });

  test('clamps right overflow after popup measurement', () => {
    const result = np.clampPopupPosition(470, 40, 120, 80, 500, 400);
    expect(result.left).toBe(372);
    expect(result.top).toBe(40);
  });

  test('clamps bottom overflow after popup measurement', () => {
    const result = np.clampPopupPosition(40, 370, 120, 80, 500, 400);
    expect(result.left).toBe(40);
    expect(result.top).toBe(312);
  });

  test('constrains oversized popups in small viewports', () => {
    expect(np.clampPopupPosition(90, 60, 400, 300, 100, 70)).toEqual({
      left: 8,
      top: 8,
      maxWidth: 84,
      maxHeight: 54,
    });
  });
});

describe('calculateMainSplit', () => {
  test('calculates a valid wide width split', () => {
    expect(np.calculateMainSplit(400, 1000, false)).toEqual({
      axis: 'width',
      primarySize: 400,
      detailsSize: 596,
      primaryPercent: 40,
    });
  });

  test('calculates a valid narrow height split', () => {
    expect(np.calculateMainSplit(200, 500, true)).toEqual({
      axis: 'height',
      primarySize: 200,
      detailsSize: 296,
      primaryPercent: 40,
    });
  });

  test('rejects splits that violate either pane minimum', () => {
    expect(np.calculateMainSplit(100, 1000, false)).toBeNull();
    expect(np.calculateMainSplit(350, 500, true)).toBeNull();
    expect(np.calculateMainSplit(NaN, 500, true)).toBeNull();
  });
});


describe('keyboard trust helpers', () => {
  test.each([
    ['Windows Ctrl+L', { key: 'l', ctrlKey: true }, 'Win32'],
    ['Linux Ctrl+L', { key: 'L', ctrlKey: true }, 'Linux x86_64'],
    ['macOS Cmd+K', { key: 'k', metaKey: true }, 'macOS'],
    ['legacy macOS Cmd+K', { key: 'K', metaKey: true }, 'MacIntel'],
  ])('recognizes the platform clear shortcut on %s', (_label, event, platform) => {
    expect(np.isClearNetworkLogShortcut(event, platform)).toBe(true);
  });

  test.each([
    ['Ctrl+L on macOS', { key: 'l', ctrlKey: true }, 'MacIntel'],
    ['Cmd+K on Windows', { key: 'k', metaKey: true }, 'Win32'],
    ['Ctrl+F', { key: 'f', ctrlKey: true }, 'Win32'],
    ['Cmd+F', { key: 'f', metaKey: true }, 'MacIntel'],
    ['extra Shift modifier', { key: 'l', ctrlKey: true, shiftKey: true }, 'Win32'],
    ['extra Alt modifier', { key: 'k', metaKey: true, altKey: true }, 'MacIntel'],
    ['both primary modifiers', { key: 'l', ctrlKey: true, metaKey: true }, 'Win32'],
    ['repeated keydown', { key: 'l', ctrlKey: true, repeat: true }, 'Win32'],
    ['composing keydown', { key: 'k', metaKey: true, isComposing: true }, 'MacIntel'],
  ])('rejects %s as a clear shortcut', (_label, event, platform) => {
    expect(np.isClearNetworkLogShortcut(event, platform)).toBe(false);
  });

  test('accepts Ctrl+Shift+M / ⌘+Shift+M as the pop-out shortcut', () => {
    expect(np.isPopoutShortcut({ key: 'M', ctrlKey: true, shiftKey: true }, 'Win32')).toBe(true);
    expect(np.isPopoutShortcut({ key: 'm', metaKey: true, shiftKey: true }, 'MacIntel')).toBe(true);
  });

  test.each([
    ['a missing shift', { key: 'm', ctrlKey: true }, 'Win32'],
    ['the wrong primary modifier', { key: 'm', metaKey: true, shiftKey: true }, 'Win32'],
    ['both primary modifiers', { key: 'm', ctrlKey: true, metaKey: true, shiftKey: true }, 'MacIntel'],
    ['an alt chord', { key: 'm', ctrlKey: true, shiftKey: true, altKey: true }, 'Win32'],
    ['a repeated keydown', { key: 'm', ctrlKey: true, shiftKey: true, repeat: true }, 'Win32'],
    ['a composing keydown', { key: 'm', metaKey: true, shiftKey: true, isComposing: true }, 'MacIntel'],
  ])('rejects %s as the pop-out shortcut', (_label, event, platform) => {
    expect(np.isPopoutShortcut(event, platform)).toBe(false);
  });

  test('exposes valid aria-sort values', () => {
    expect(np.getAriaSortValue({ colId: 'status', direction: 'asc' }, 'status')).toBe('ascending');
    expect(np.getAriaSortValue({ colId: 'status', direction: 'desc' }, 'status')).toBe('descending');
    expect(np.getAriaSortValue({ colId: 'status', direction: 'asc' }, 'method')).toBe('none');
    expect(np.getAriaSortValue(null, 'status')).toBe('none');
  });

  test('adjusts main split on the orientation-specific arrow keys', () => {
    expect(np.adjustMainSplitByKeyboard(400, 1000, false, 'ArrowRight', false)).toEqual({
      axis: 'width',
      primarySize: 410,
      detailsSize: 586,
      primaryPercent: 41,
    });
    expect(np.adjustMainSplitByKeyboard(200, 500, true, 'ArrowUp', true)).toEqual({
      axis: 'height',
      primarySize: 160,
      detailsSize: 336,
      primaryPercent: 32,
    });
    expect(np.adjustMainSplitByKeyboard(400, 1000, false, 'ArrowDown', false)).toBeNull();
  });

  test('keeps inspector panes above minimum height', () => {
    expect(np.calculateInspectorSplit(200, 500)).toEqual({
      requestSize: 200,
      responseSize: 297,
      requestPercent: 40,
    });
    expect(np.calculateInspectorSplit(70, 500)).toBeNull();
    expect(np.adjustInspectorSplitByKeyboard(200, 500, 'ArrowDown', true)).toEqual({
      requestSize: 240,
      responseSize: 257,
      requestPercent: 48,
    });
    expect(np.adjustInspectorSplitByKeyboard(200, 500, 'ArrowLeft', false)).toBeNull();
  });

  test('clamps and steps column widths', () => {
    expect(np.clampColumnWidth(5)).toBe(20);
    expect(np.clampColumnWidth(5000)).toBe(1200);
    expect(np.clampColumnWidth(NaN)).toBe(120);
    expect(np.adjustColumnWidth(100, 'ArrowLeft', false)).toBe(90);
    expect(np.adjustColumnWidth(100, 'ArrowRight', true)).toBe(140);
    expect(np.adjustColumnWidth(100, 'ArrowUp', false)).toBeNull();
  });

  test('finds adjacent visible columns without selecting hidden columns', () => {
    const columns = [
      { id: 'id', visible: true },
      { id: 'hidden', visible: false },
      { id: 'method', visible: true },
      { id: 'status', visible: true },
    ];
    expect(np.getAdjacentVisibleColumnId(columns, 'method', -1)).toBe('id');
    expect(np.getAdjacentVisibleColumnId(columns, 'method', 1)).toBe('status');
    expect(np.getAdjacentVisibleColumnId(columns, 'id', -1)).toBeNull();
  });

  test('reorder hops over a column the wrap dropped, not to a header that is not there', () => {
    const columns = [
      { id: 'id', visible: true },
      { id: 'match', visible: true },
      { id: 'method', visible: true },
    ];
    // Without the auto-hidden set the middle column is still a neighbour.
    expect(np.getAdjacentVisibleColumnId(columns, 'method', -1)).toBe('match');
    expect(np.getAdjacentVisibleColumnId(columns, 'id', 1)).toBe('match');
    // With it, the reorder lands on the column the reader can actually see.
    const dropped = new Set(['match']);
    expect(np.getAdjacentVisibleColumnId(columns, 'method', -1, dropped)).toBe('id');
    expect(np.getAdjacentVisibleColumnId(columns, 'id', 1, dropped)).toBe('method');
    expect(np.getAdjacentVisibleColumnId(columns, 'id', -1, dropped)).toBeNull();
  });

  // Elastic auto-hide. Every assertion below is a property of the plan over a
  // matrix of wrap widths, not a spot check on one arithmetic constant: the
  // stored widths this reads are free to change, the policy is not.
  describe('auto-hide plans a set that fits the wrap', () => {
    const WRAP_WIDTHS = [320, 375, 456, 500, 622, 738, 800, 900, 992, 1096, 1156, 1280, 1920];
    const P1_IDS = ['status', 'method', 'domain', 'path'];
    const defaults = () => np.DEFAULT_COLUMNS.map((column) => ({ ...column }));
    const surviving = (columns, hiddenIds) =>
      columns.filter((column) => column.visible && !hiddenIds.includes(column.id));
    const floorSum = (columns) =>
      columns.reduce((sum, column) => sum + np.minRenderedColumnWidth(column), 0);

    // The shipped default widths, written out. Every fit decision in this
    // file and in the browser suite is arithmetic over these numbers, so this
    // is the one place they are stated rather than read back: a silent change
    // to a default width has to fail a test, not quietly move a boundary.
    // None of them is a font measurement — they are the stored px the panel
    // ships with, identical on every platform.
    test('ships the default column widths it plans against', () => {
      expect(
        np.DEFAULT_COLUMNS.map((column) => [column.id, column.width, column.visible]),
      ).toEqual([
        ['match', 36, true],
        ['id', 60, true],
        ['method', 80, true],
        ['status', 70, true],
        ['domain', 140, true],
        ['path', 260, true],
        ['type', 90, true],
        ['operation', 150, false],
        ['customHeader', 160, false],
        ['duration', 80, true],
        ['size', 72, true],
        ['clientStart', 104, true],
        ['serverDone', 104, true],
        ['initiator', 220, false],
        ['url', 420, false],
        ['waterfall', 200, false],
      ]);
    });

    test('never drops a P1 column, and drops P3 before P2', () => {
      for (const wrapWidth of WRAP_WIDTHS) {
        const columns = defaults();
        const hiddenIds = np.planAutoHiddenColumns(columns, wrapWidth, {});
        const at = 'wrap ' + wrapWidth + ' -> ' + hiddenIds.join(',');
        for (const id of P1_IDS) {
          expect([at, hiddenIds.includes(id)]).toEqual([at, false]);
        }
        // A tier is only entered once the one below it is exhausted.
        const droppedTier2 = hiddenIds.filter((id) => np.columnAutoHidePriority(id) === 2);
        if (droppedTier2.length > 0) {
          const remainingTier3 = surviving(columns, hiddenIds).filter(
            (column) => np.columnAutoHidePriority(column.id) === 3,
          );
          expect([at, remainingTier3.map((column) => column.id)]).toEqual([at, []]);
        }
      }
    });

    // The order BETWEEN the tiers is asserted above; this is the order INSIDE
    // each one. The returned list is the drop order — the plan pushes ids as
    // it gives them up — so a wrap too narrow to hold even the undroppable set
    // reads out the whole queue at once, in the order the spec fixes it:
    // P3 Match, Client start, Server done, Type, then P2 ID, Duration, Size.
    test('drops in the specified order inside each tier, not merely tier by tier', () => {
      const columns = defaults();
      const kept = surviving(columns, np.planAutoHiddenColumns(columns, 150, {}));
      expect(kept.map((column) => column.id)).toEqual(['method', 'status', 'domain', 'path']);
      expect(np.planAutoHiddenColumns(columns, 150, {})).toEqual([
        'match',
        'clientStart',
        'serverDone',
        'type',
        'id',
        'duration',
        'size',
      ]);
      // Not an artefact of the extreme width: the same queue is walked from
      // the front at a wrap that stops part of the way through it.
      const partial = np.planAutoHiddenColumns(columns, 700, {});
      expect(partial).toEqual(['match', 'clientStart', 'serverDone', 'type']);
    });

    // The spec's last clause: an optional column the reader turned on is on no
    // drop list, and the planner ranks it last within P3 — after every listed
    // P3 column — and among those, right to left in the reader's own order.
    test('an optional column the reader enabled drops last in P3, right to left', () => {
      const columns = np.DEFAULT_COLUMNS.map((column) =>
        column.id === 'url' || column.id === 'initiator'
          ? { ...column, visible: true }
          : { ...column },
      );
      // Initiator sits left of URL in the reader's column order.
      expect(columns.filter((column) => column.visible).map((column) => column.id)).toEqual([
        'match',
        'id',
        'method',
        'status',
        'domain',
        'path',
        'type',
        'duration',
        'size',
        'clientStart',
        'serverDone',
        'initiator',
        'url',
      ]);
      // Every listed P3 column goes while both reader-enabled ones stay: what
      // they asked for outlasts what the defaults chose for them.
      expect(np.planAutoHiddenColumns(columns, 1300, {})).toEqual([
        'match',
        'clientStart',
        'serverDone',
        'type',
      ]);
      // Then the rightmost of the two, then the other.
      expect(np.planAutoHiddenColumns(columns, 1100, {})).toEqual([
        'match',
        'clientStart',
        'serverDone',
        'type',
        'url',
      ]);
      expect(np.planAutoHiddenColumns(columns, 700, {})).toEqual([
        'match',
        'clientStart',
        'serverDone',
        'type',
        'url',
        'initiator',
      ]);
      // And only once P3 is exhausted does P2 start, in its own order.
      expect(np.planAutoHiddenColumns(columns, 150, {})).toEqual([
        'match',
        'clientStart',
        'serverDone',
        'type',
        'url',
        'initiator',
        'id',
        'duration',
        'size',
      ]);
    });

    test('the surviving set fits the wrap unless only P1 is left', () => {
      for (const wrapWidth of WRAP_WIDTHS) {
        const columns = defaults();
        const hiddenIds = np.planAutoHiddenColumns(columns, wrapWidth, {});
        const kept = surviving(columns, hiddenIds);
        const at = 'wrap ' + wrapWidth + ' -> ' + kept.map((column) => column.id).join(',');
        // Horizontal scroll is left over for exactly one case: the columns
        // that may not be dropped do not fit, even with Path at its floor.
        const onlyUndroppable = kept.every((column) => np.columnAutoHidePriority(column.id) === 1);
        expect([at, floorSum(kept) <= wrapWidth || onlyUndroppable]).toEqual([at, true]);
      }
    });

    test('a wider wrap never hides more than a narrower one', () => {
      const columns = defaults();
      let previous = null;
      for (const wrapWidth of WRAP_WIDTHS) {
        const hiddenIds = np.planAutoHiddenColumns(columns, wrapWidth, {});
        const at = 'wrap ' + wrapWidth + ' -> ' + hiddenIds.join(',');
        if (previous) {
          expect([at, hiddenIds.every((id) => previous.includes(id))]).toEqual([at, true]);
        }
        previous = hiddenIds;
      }
      // And the widest wrap in the matrix hides nothing at all.
      expect(np.planAutoHiddenColumns(columns, 1920, {})).toEqual([]);
    });

    test('re-planning against the same wrap is stable, and restoring is stickier than hiding', () => {
      for (const wrapWidth of WRAP_WIDTHS) {
        const columns = defaults();
        const first = np.planAutoHiddenColumns(columns, wrapWidth, {});
        const second = np.planAutoHiddenColumns(columns, wrapWidth, { previousHiddenIds: first });
        const at = 'wrap ' + wrapWidth;
        expect([at, second]).toEqual([at, first]);
      }
      // Stability is not hysteresis. At every width in the matrix above a
      // small nudge sits inside a dead zone, so the plan is unchanged with the
      // constant at its shipped value AND with it set to zero — an assertion
      // over those widths says nothing about the constant at all. It only
      // decides where a restore is pending, so the pin goes there: at this
      // wrap Size is dropped, and 20px more is enough to take it back with no
      // hysteresis, which is exactly what the shipped constant refuses.
      const columns = defaults();
      const HYSTERESIS_WRAP = 462;
      const HYSTERESIS_NUDGE = 20;
      const pending = np.planAutoHiddenColumns(columns, HYSTERESIS_WRAP, {});
      expect(pending).toContain('size');
      expect(
        np.planAutoHiddenColumns(columns, HYSTERESIS_WRAP + HYSTERESIS_NUDGE, {
          previousHiddenIds: pending,
        }),
      ).toEqual(pending);
      expect(
        np.planAutoHiddenColumns(columns, HYSTERESIS_WRAP + HYSTERESIS_NUDGE, {
          previousHiddenIds: pending,
          hysteresis: 0,
        }),
      ).not.toContain('size');
      // And the whole of the constant is spent on that refusal: the wrap has
      // to grow by 16px more than a memoryless plan would need before the
      // column comes back, which is the shipped hysteresis, stated here as a
      // number rather than read back out of the module it guards.
      const smallestNudgeRestoringSize = (options) => {
        for (let nudge = 0; nudge <= 64; nudge += 1) {
          const plan = np.planAutoHiddenColumns(columns, HYSTERESIS_WRAP + nudge, {
            previousHiddenIds: pending,
            ...options,
          });
          if (!plan.includes('size')) return nudge;
        }
        return null;
      };
      expect(smallestNudgeRestoringSize({ hysteresis: 0 })).toBe(HYSTERESIS_NUDGE);
      expect(smallestNudgeRestoringSize({}) - smallestNudgeRestoringSize({ hysteresis: 0 })).toBe(16);
    });

    test('the column that explains the row order is undroppable for as long as it is the sort key', () => {
      const columns = defaults();
      // Duration is a P2 column: at a wrap this narrow the unprotected plan
      // drops it, taking the sort indicator and the aria-sort off the screen
      // with it and leaving the order with no explanation anywhere.
      const unsorted = np.planAutoHiddenColumns(columns, 536, {
        keepIds: np.planForcedVisibleColumnIds({ colId: null, direction: null }, []),
      });
      expect(unsorted).toContain('duration');
      const sorted = { colId: 'duration', direction: 'asc' };
      expect(np.planForcedVisibleColumnIds(sorted, [])).toEqual(['duration']);
      const protectedPlan = np.planAutoHiddenColumns(columns, 536, {
        keepIds: np.planForcedVisibleColumnIds(sorted, []),
      });
      expect(protectedPlan).not.toContain('duration');
      // Everything else the wrap could not hold still goes: the exemption is
      // one column wide, not a licence to overflow.
      expect(protectedPlan.length).toBeGreaterThan(0);
      // Sorting by another column releases the previous key in the same
      // breath, and clearing the sort releases it altogether.
      expect(np.planForcedVisibleColumnIds({ colId: 'size', direction: 'desc' }, [])).toEqual(['size']);
      expect(np.planForcedVisibleColumnIds({ colId: 'duration', direction: null }, [])).toEqual([]);
      expect(np.planForcedVisibleColumnIds(null, [])).toEqual([]);
      // Match is the search read-out and the sort key is the order's
      // explanation; both can be owed at once, and neither displaces the other.
      expect(np.planForcedVisibleColumnIds(sorted, [{ query: 'demo' }])).toEqual([
        'match',
        'duration',
      ]);
      expect(np.planForcedVisibleColumnIds(sorted, [{ query: '[' }], null, { regex: true })).toEqual(['duration']);
      expect(np.planForcedVisibleColumnIds(sorted, [{ query: '[' }, { query: 'api' }], null, { regex: true }))
        .toEqual(['match', 'duration']);
      // Sorting BY Match asks for one exemption, not two.
      expect(
        np.planForcedVisibleColumnIds({ colId: 'match', direction: 'asc' }, [{ query: 'demo' }]),
      ).toEqual(['match']);
    });

    test('the panel ships sorted by ID, so ID is the column the fit may never drop', () => {
      // The default order is ascending by ID, written out here rather than
      // read back from the constant: changing the shipped default changes
      // which column the auto-hide is forbidden to drop at every width, and
      // this line is what makes that change say so out loud.
      expect(np.DEFAULT_SORT).toEqual({ colId: 'id', direction: 'asc' });
      expect(np.planForcedVisibleColumnIds(np.DEFAULT_SORT, [])).toEqual(['id']);
      const columns = defaults();
      // ID is a P2 column: unprotected, this wrap drops it.
      expect(np.planAutoHiddenColumns(columns, 536, {})).toContain('id');
      // Out of the box it survives the same wrap, and the column that
      // explains the order is on screen with the rows it explains.
      expect(
        np.planAutoHiddenColumns(columns, 536, {
          keepIds: np.planForcedVisibleColumnIds(np.DEFAULT_SORT, []),
        }),
      ).not.toContain('id');
    });

    test('the column under a keyboard resize is undroppable until the gesture ends', () => {
      const columns = defaults();
      // Type is a P3 column and the widest thing the reader can grow with
      // Arrow: at this wrap, widened, the unprotected plan drops the very
      // column the gesture is resizing and the separator goes with it.
      const stretched = columns.map((column) =>
        column.id === 'type' ? { ...column, width: 570 } : column,
      );
      expect(np.planAutoHiddenColumns(stretched, 1000, {})).toContain('type');
      expect(np.planForcedVisibleColumnIds(null, [], 'type')).toEqual(['type']);
      const held = np.planAutoHiddenColumns(stretched, 1000, {
        keepIds: np.planForcedVisibleColumnIds(null, [], 'type'),
      });
      expect(held).not.toContain('type');
      // One column wide, like every other exemption: the wrap still drops
      // whatever else it cannot hold.
      expect(held.length).toBeGreaterThan(0);
      // The sort key and the resized column are owed at once and neither
      // displaces the other; asking twice for the same column asks once.
      expect(np.planForcedVisibleColumnIds({ colId: 'size', direction: 'asc' }, [], 'type')).toEqual([
        'size',
        'type',
      ]);
      expect(np.planForcedVisibleColumnIds({ colId: 'type', direction: 'asc' }, [], 'type')).toEqual([
        'type',
      ]);
      // No gesture in hand, no exemption: the protection is scoped to the
      // separator that holds the focus, not left latched on the column.
      expect(np.planForcedVisibleColumnIds(null, [], null)).toEqual([]);
      expect(np.planForcedVisibleColumnIds(null, [])).toEqual([]);
    });

    test('a header whose column is gone hands its focus to a neighbour, never to nothing', () => {
      const columns = defaults();
      const painted = ['id', 'method', 'status', 'domain', 'path'];
      // Client start sits last in the default order, so the only neighbour
      // still painted is to its left.
      expect(np.planHeaderFocusFallbackId(columns, 'clientStart', painted)).toBe('path');
      // Type sits between Path and Duration. With nothing to its right
      // painted the fallback goes left, and the moment Duration is back the
      // column that took Type's place on screen is the one that takes it.
      expect(np.planHeaderFocusFallbackId(columns, 'type', painted)).toBe('path');
      expect(np.planHeaderFocusFallbackId(columns, 'type', [...painted, 'duration'])).toBe('duration');
      // Match is first in the default order, so its fallback is to the right.
      expect(np.planHeaderFocusFallbackId(columns, 'match', painted)).toBe('id');
      // A Set reads the same as an array, and an unknown column has no place
      // in the row to fall back to.
      expect(np.planHeaderFocusFallbackId(columns, 'match', new Set(painted))).toBe('id');
      expect(np.planHeaderFocusFallbackId(columns, 'nosuch', painted)).toBeNull();
      expect(np.planHeaderFocusFallbackId(columns, 'match', [])).toBeNull();
      expect(np.planHeaderFocusFallbackId(null, 'match', painted)).toBeNull();
    });

    test('P1 plus the sort key overflows into a scrollbar rather than dropping the key', () => {
      const columns = defaults();
      const sorted = { colId: 'duration', direction: 'asc' };
      const keepIds = np.planForcedVisibleColumnIds(sorted, []);
      // A wrap narrower than the undroppable set itself: the plan has nothing
      // left to give and must leave the sort key painted, which is what puts
      // the grid into horizontal scroll instead of hiding the explanation.
      const hiddenIds = np.planAutoHiddenColumns(columns, 200, { keepIds });
      const kept = surviving(columns, hiddenIds);
      expect(kept.map((column) => column.id).sort()).toEqual([...P1_IDS, 'duration'].sort());
      expect(floorSum(kept)).toBeGreaterThan(200);
    });

    test('pinned and search-forced columns are never dropped, and the plan is not mutated into the columns', () => {
      const columns = defaults();
      const wrapWidth = 738;
      const plain = np.planAutoHiddenColumns(columns, wrapWidth, {});
      expect(plain.length).toBeGreaterThan(0);
      // Match comes back while a keyword exists, even from the dropped set.
      const withSearch = np.planAutoHiddenColumns(columns, wrapWidth, { keepIds: ['match'] });
      expect(withSearch).not.toContain('match');
      // "Show anyway" is the same exemption, asked for by hand.
      const pinnedId = plain[0];
      expect(np.planAutoHiddenColumns(columns, wrapWidth, { pinnedIds: [pinnedId] })).not.toContain(pinnedId);
      // Planning is pure: the reader's own visibility is untouched by it.
      expect(columns.map((column) => [column.id, column.visible])).toEqual(
        np.DEFAULT_COLUMNS.map((column) => [column.id, column.visible]),
      );
    });

    test('an unmeasured wrap hides nothing, and Path gives width before a column goes', () => {
      const columns = defaults();
      expect(np.planAutoHiddenColumns(columns, 0, {})).toEqual([]);
      expect(np.planAutoHiddenColumns(columns, NaN, {})).toEqual([]);
      // Path counts at its floor in the fit test, every other column at its
      // stored width — that is what buys the squeeze before the drop.
      const path = columns.find((column) => column.id === 'path');
      const domain = columns.find((column) => column.id === 'domain');
      expect(np.minRenderedColumnWidth(path)).toBe(120);
      expect(np.minRenderedColumnWidth(path)).toBeLessThan(np.clampColumnWidth(path.width));
      expect(np.minRenderedColumnWidth(domain)).toBe(np.clampColumnWidth(domain.width));
      // A Path already narrower than the floor keeps its own width.
      expect(np.minRenderedColumnWidth({ id: 'path', width: 80 })).toBe(80);
      // The squeeze is real: at a wrap between the floor sum and the stored
      // sum of the full default set, nothing has to be dropped at all.
      const visibleDefaults = columns.filter((column) => column.visible);
      const storedSum = visibleDefaults.reduce((sum, column) => sum + column.width, 0);
      const betweenWidth = Math.floor((floorSum(visibleDefaults) + storedSum) / 2);
      expect(np.planAutoHiddenColumns(columns, betweenWidth, {})).toEqual([]);
    });
  });

  test('cycles menu focus and supports Home and End', () => {
    expect(np.getNextMenuItemIndex(0, 3, 'ArrowDown')).toBe(1);
    expect(np.getNextMenuItemIndex(0, 3, 'ArrowUp')).toBe(2);
    expect(np.getNextMenuItemIndex(2, 3, 'Home')).toBe(0);
    expect(np.getNextMenuItemIndex(0, 3, 'End')).toBe(2);
    expect(np.getNextMenuItemIndex(0, 0, 'ArrowDown')).toBe(-1);
  });
});

describe('outbound sensitive-data policy', () => {
  const makeSensitiveRow = () => ({
    id: 7,
    method: 'POST',
    url: 'https://alice:login-secret@example.com/api?keep=1&TOKEN=first&token=second#access_token=fragment-secret',
    status: 200,
    statusText: 'OK',
    type: 'application/json',
    protocol: 'HTTP/2',
    size: 32,
    duration: 12,
    clientStart: '10:00:00.000',
    serverDone: '10:00:00.012',
    domain: 'example.com',
    initiator: { text: 'JS: app.js:1' },
    requestHeaders: [
      { name: 'Authorization', value: 'Bearer request-secret' },
      { name: 'proxy-authorization', value: 'Basic proxy-secret' },
      { name: 'X-API-KEY', value: 'api-secret' },
      { name: 'x-CsRf-ToKeN', value: 'csrf-secret' },
      { name: 'Cookie', value: 'sid=cookie-secret' },
      { name: 'Content-Type', value: 'application/json' },
    ],
    responseHeaders: [
      { name: 'Set-Cookie', value: 'sid=response-cookie-secret' },
      { name: 'Content-Type', value: 'application/json' },
    ],
    requestPostData: {
      mimeType: 'application/json',
      text: JSON.stringify({
        username: 'visible',
        password: 'body-secret',
        nested: [{ access_token: 'array-secret' }, { ok: true }],
      }),
    },
    responseContent: JSON.stringify({ result: 'visible', refresh_token: 'response-secret' }),
    responseContentEncoding: '',
    timings: { wait: 10, receive: 2 },
    startedDateTime: '2026-07-25T00:00:00.000Z',
  });

  test('matches case-insensitive secret key variants without matching ordinary names', () => {
    for (const key of [
      'password',
      'PASSWD',
      'access_token',
      'id-token',
      'refreshToken',
      'api key',
      'X-Api-Key',
      'client_secret',
      'signature',
      'auth',
      'authorization',
      'code',
      'X-CSRF-Token',
    ]) {
      expect(np.isSensitiveKey(key)).toBe(true);
    }
    expect(np.isSensitiveKey('content-type')).toBe(false);
    expect(np.isSensitiveKey('status-code')).toBe(false);
  });

  test('redacts sensitive headers and every HAR cookie without mutating inputs', () => {
    const headers = [
      { name: 'AUTHORIZATION', value: 'secret', extra: 'kept' },
      { name: 'Set-Cookie', value: 'sid=secret' },
      { name: 'Accept', value: 'application/json' },
    ];
    const cookies = [{ name: 'ordinaryName', value: 'cookie-secret', path: '/' }];
    const headerSnapshot = JSON.parse(JSON.stringify(headers));
    const cookieSnapshot = JSON.parse(JSON.stringify(cookies));
    const sanitizedHeaders = np.sanitizeHeaders(headers);
    const sanitizedCookies = np.sanitizeCookies(cookies);

    expect(sanitizedHeaders.value).toEqual([
      { name: 'AUTHORIZATION', value: np.REDACTION_MARKER },
      { name: 'Set-Cookie', value: np.REDACTION_MARKER },
      { name: 'Accept', value: 'application/json' },
    ]);
    expect(sanitizedCookies.value[0]).toEqual({
      name: 'ordinaryName',
      value: np.REDACTION_MARKER,
      path: '/',
    });
    expect(sanitizedHeaders.summary.redactedHeaders).toBe(2);
    expect(sanitizedCookies.summary.redactedCookies).toBe(1);
    expect(headers).toEqual(headerSnapshot);
    expect(cookies).toEqual(cookieSnapshot);
  });

  test('sanitizes URL userinfo, duplicate queries, and fragments while preserving shape', () => {
    const result = np.sanitizeUrl(
      'https://alice:password@example.com/path?keep=one&TOKEN=first&token=second#access_token=fragment',
    );
    const url = new URL(result.value);
    expect(result.value).not.toContain('alice');
    expect(result.value).not.toContain('password');
    expect(url.searchParams.get('keep')).toBe(np.REDACTION_MARKER);
    expect(url.searchParams.getAll('TOKEN').concat(url.searchParams.getAll('token'))).toEqual([
      np.REDACTION_MARKER,
      np.REDACTION_MARKER,
    ]);
    expect(new URLSearchParams(url.hash.substring(1)).get('access_token')).toBe(np.REDACTION_MARKER);
    expect(result.summary.redactedQueryValues).toBe(4);
    expect(result.summary.redactedUrlUsernames).toBe(1);
    expect(result.summary.redactedUrlPasswords).toBe(1);
    expect(result.summary.sanitizedUrls).toBe(1);

    const opaqueFragment = np.sanitizeUrl('https://example.com/#opaque-secret');
    expect(opaqueFragment.value).not.toContain('opaque-secret');
    expect(np.sanitizeUrl('not a URL').value).toBe(np.OMISSION_MARKER);
  });

  test('recursively redacts bounded JSON objects and arrays without mutating parsed values', () => {
    const source = {
      account: { password: 'secret', profile: { displayName: 'kept' } },
      values: [{ access_token: 'token' }, { ordinary: 2 }],
    };
    const snapshot = JSON.parse(JSON.stringify(source));
    const result = np.sanitizeBody(JSON.stringify(source), 'application/json', '');
    const parsed = JSON.parse(result.text);

    expect(parsed.account.password).toBe(np.REDACTION_MARKER);
    expect(parsed.account.profile.displayName).toBe(np.REDACTION_MARKER);
    expect(parsed.values[0].access_token).toBe(np.REDACTION_MARKER);
    expect(parsed.values[1].ordinary).toBe(2);
    expect(result.summary.redactedBodyValues).toBe(3);
    expect(result.omitted).toBe(false);
    expect(source).toEqual(snapshot);
  });

  test('redacts duplicate form fields and omits invalid form input', () => {
    const result = np.sanitizeBody(
      'keep=one&TOKEN=first&token=second&password=third',
      'application/x-www-form-urlencoded; charset=UTF-8',
      '',
    );
    const params = new URLSearchParams(result.text);
    expect(params.get('keep')).toBe(np.REDACTION_MARKER);
    expect(params.getAll('TOKEN').concat(params.getAll('token'))).toEqual([
      np.REDACTION_MARKER,
      np.REDACTION_MARKER,
    ]);
    expect(params.get('password')).toBe(np.REDACTION_MARKER);
    expect(result.summary.redactedBodyValues).toBe(4);

    const invalid = np.sanitizeBody('token=%GG', 'application/x-www-form-urlencoded', '');
    expect(invalid).toEqual(expect.objectContaining({
      text: np.OMISSION_MARKER,
      omitted: true,
      reason: expect.stringContaining('invalid percent'),
    }));
    expect(invalid.summary.failures).toBe(1);
  });

  test('omits invalid, opaque, multipart, base64, deep, large, and high-node bodies', () => {
    const cases = [
      np.sanitizeBody('{invalid', 'application/json', ''),
      np.sanitizeBody('plain secret', 'text/plain', ''),
      np.sanitizeBody('--boundary', 'multipart/form-data; boundary=x', ''),
      np.sanitizeBody('AAEC', 'application/octet-stream', 'base64'),
      np.sanitizeBody('{"a":{"b":{"c":1}}}', 'application/json', '', { maxDepth: 1 }),
      np.sanitizeBody('12345', 'application/json', '', { maxBytes: 4 }),
      np.sanitizeBody('[1,2,3]', 'application/json', '', { maxNodes: 2 }),
    ];
    for (const result of cases) {
      expect(result.text).toBe(np.OMISSION_MARKER);
      expect(result.omitted).toBe(true);
      expect(result.summary.omittedBodies).toBe(1);
    }
    expect(cases[3].reason).toContain('Base64');
    expect(cases[5].reason).toContain('byte limit');
  });

  test('omits huge ASCII before UTF-8 allocation and keeps exact multibyte limits', () => {
    const encodeSpy = jest.spyOn(TextEncoder.prototype, 'encode');
    try {
      encodeSpy.mockClear();
      const huge = np.sanitizeBody('a'.repeat(1024), 'application/json', '', { maxBytes: 32 });
      expect(huge.omitted).toBe(true);
      expect(huge.reason).toContain('byte limit');
      expect(encodeSpy).not.toHaveBeenCalled();

      const multibyte = np.sanitizeBody('"éé"', 'application/json', '', { maxBytes: 5 });
      expect(multibyte.omitted).toBe(true);
      expect(multibyte.reason).toContain('byte limit');
      expect(encodeSpy).toHaveBeenCalledTimes(1);
    } finally {
      encodeSpy.mockRestore();
    }
  });

  test('sanitizes post data and response content immutably with explicit omission metadata', () => {
    const postData = { mimeType: 'application/json', text: '{"client_secret":"secret"}' };
    const content = { size: 4, mimeType: 'application/octet-stream', text: 'AAEC', encoding: 'base64' };
    const postSnapshot = JSON.parse(JSON.stringify(postData));
    const contentSnapshot = JSON.parse(JSON.stringify(content));

    const postResult = np.sanitizeRequestPostData(postData, []);
    const contentResult = np.sanitizeResponseContent(content, []);
    expect(JSON.parse(postResult.value.text).client_secret).toBe(np.REDACTION_MARKER);
    expect(contentResult.value.text).toBeUndefined();
    expect(contentResult.value.encoding).toBeUndefined();
    expect(contentResult.value._networkPlus).toEqual(expect.objectContaining({ status: 'omitted' }));
    expect(postData).toEqual(postSnapshot);
    expect(content).toEqual(contentSnapshot);
  });

  test('keeps cURL, fetch, and PowerShell syntax valid after default sanitization', () => {
    const row = makeSensitiveRow();
    const curl = np.buildClipboardPayload('curl', row).text;
    const fetch = np.buildClipboardPayload('fetch', row).text;
    const powershell = np.buildClipboardPayload('powershell', row).text;
    const combined = curl + fetch + powershell;

    expect(curl).toMatch(/^curl --request 'POST' 'https:\/\//);
    expect(curl).toContain("--header 'Authorization: [REDACTED]'");
    expect(() => new Function(fetch)).not.toThrow();
    expect(fetch).toMatch(/^fetch\("https:\/\//);
    expect(powershell).toMatch(/^Invoke-WebRequest -UseBasicParsing -Uri 'https:\/\//);
    expect(powershell).toContain("'Authorization' = '[REDACTED]'");
    for (const secret of [
      'login-secret',
      'request-secret',
      'proxy-secret',
      'api-secret',
      'csrf-secret',
      'cookie-secret',
      'body-secret',
      'array-secret',
      'fragment-secret',
    ]) {
      expect(combined).not.toContain(secret);
    }
  });

  // Request headers as Chrome reports an HTTP/2 POST: pseudo-headers first.
  const makeHttp2Row = () => ({
    method: 'POST',
    url: 'https://example.com/api/items',
    protocol: 'h2',
    requestHeaders: [
      { name: ':authority', value: 'example.com' },
      { name: ':method', value: 'POST' },
      { name: ':path', value: '/api/items' },
      { name: ':scheme', value: 'https' },
      { name: 'accept', value: 'application/json' },
      { name: 'accept-encoding', value: 'gzip, deflate, br, zstd' },
      { name: 'content-length', value: '9' },
      { name: 'content-type', value: 'application/json' },
      { name: 'cookie', value: 'sid=1' },
      { name: 'origin', value: 'https://example.com' },
      { name: 'referer', value: 'https://example.com/list' },
      { name: 'sec-fetch-mode', value: 'cors' },
      { name: 'user-agent', value: 'Mozilla/5.0 Test' },
      { name: 'x-empty', value: '' },
    ],
    requestPostData: { mimeType: 'application/json', text: '{"a":"b"}' },
  });

  test('copies an HTTP/2 request as cURL without pseudo-headers or the headers curl sets itself', () => {
    const curl = np.generateCurl(makeHttp2Row());

    expect(curl).toBe(
      "curl --request 'POST' 'https://example.com/api/items'" +
        " --header 'accept: application/json'" +
        " --header 'content-type: application/json'" +
        " --header 'cookie: sid=1'" +
        " --header 'origin: https://example.com'" +
        " --header 'referer: https://example.com/list'" +
        " --header 'sec-fetch-mode: cors'" +
        " --header 'user-agent: Mozilla/5.0 Test'" +
        " --header 'x-empty;'" +
        " --data-raw '{\"a\":\"b\"}'",
    );
    // Fill from cURL reads the copy back, the empty header included.
    const parsed = np.parseCurlCommand(curl);
    expect(parsed.ok).toBe(true);
    expect(parsed.spec.headers).toContainEqual({ name: 'x-empty', value: '' });
    expect(parsed.spec.headers.map(({ name }) => name)).not.toContain('accept-encoding');
  });

  test('copies an HTTP/1.1 request as cURL without a redacted Host or a stale Content-Length', () => {
    const row = {
      method: 'POST',
      url: 'https://example.com/login',
      requestHeaders: [
        { name: 'Host', value: 'example.com' },
        { name: 'Content-Length', value: '24' },
        { name: 'Content-Type', value: 'application/json' },
      ],
      requestPostData: { mimeType: 'application/json', text: '{"password":"hunter2"}' },
    };
    const sanitized = np.buildClipboardPayload('curl', row).text;

    expect(sanitized).not.toMatch(/Host|Content-Length/i);
    expect(sanitized).toContain("--header 'Content-Type: application/json'");
    expect(sanitized).not.toContain('hunter2');
  });

  test('turns curl URL globbing off only for a URL with brackets or braces', () => {
    const bracketed = np.generateCurl({ method: 'GET', url: 'https://example.com/?filter[name]=a&ids={1,2}' });
    expect(bracketed).toBe("curl --globoff --request 'GET' 'https://example.com/?filter[name]=a&ids={1,2}'");
    expect(np.parseCurlCommand(bracketed).spec.url).toBe('https://example.com/?filter[name]=a&ids={1,2}');
    expect(np.generateCurl({ method: 'GET', url: 'https://example.com/?a=1' })).not.toContain('--globoff');
  });

  test('copies an HTTP/2 request as fetch with only the headers fetch can set', () => {
    const code = np.generateFetch(makeHttp2Row());
    let call = null;
    new Function('fetch', code)((url, options) => {
      call = { url, options };
    });

    expect(call.url).toBe('https://example.com/api/items');
    expect(call.options).toEqual({
      method: 'POST',
      headers: [
        ['accept', 'application/json'],
        ['content-type', 'application/json'],
        ['user-agent', 'Mozilla/5.0 Test'],
        ['x-empty', ''],
      ],
      body: '{"a":"b"}',
      referrer: 'https://example.com/list',
      credentials: 'include',
    });
    // fetch() throws "Invalid name" on a pseudo-header such as :authority.
    expect(() => new Headers(call.options.headers)).not.toThrow();
  });

  test('leaves fetch credentials and referrer alone when the request had none', () => {
    const code = np.generateFetch({ method: 'GET', url: 'https://example.com/', requestHeaders: [{ name: ':path', value: '/' }] });
    let options = null;
    new Function('fetch', code)((_url, value) => {
      options = value;
    });
    expect(options).toEqual({ method: 'GET' });
  });

  test('copies an HTTP/2 request as PowerShell with the parameters Invoke-WebRequest expects', () => {
    const powershell = np.generatePowerShell(makeHttp2Row());

    expect(powershell).toBe(
      "Invoke-WebRequest -UseBasicParsing -Uri 'https://example.com/api/items' -Method 'POST'" +
        " -UserAgent 'Mozilla/5.0 Test'" +
        " -Headers @{ 'accept' = 'application/json'; 'cookie' = 'sid=1';" +
        " 'origin' = 'https://example.com'; 'referer' = 'https://example.com/list';" +
        " 'sec-fetch-mode' = 'cors'; 'x-empty' = '' }" +
        " -ContentType 'application/json'" +
        " -Body '{\"a\":\"b\"}'",
    );
  });

  test('sends a non-ASCII PowerShell body as UTF-8 bytes', () => {
    const row = { method: 'POST', url: 'https://example.com/', requestPostData: { text: '{"name":"ネットワーク"}' } };
    expect(np.generatePowerShell(row)).toContain(
      "-Body ([System.Text.Encoding]::UTF8.GetBytes('{\"name\":\"ネットワーク\"}'))",
    );
    const ascii = { method: 'POST', url: 'https://example.com/', requestPostData: { text: 'a=1\nb=2' } };
    expect(np.generatePowerShell(ascii)).toContain("-Body 'a=1\nb=2'");
  });

  test('blocks full clipboard builders until explicit per-action confirmation', () => {
    const safeBuilder = jest.fn(() => 'safe');
    const fullBuilder = jest.fn(() => 'full');
    expect(np.createOutboundPayload({}, safeBuilder, fullBuilder)).toBe('safe');
    expect(fullBuilder).not.toHaveBeenCalled();
    expect(() => np.createOutboundPayload({ mode: 'full' }, safeBuilder, fullBuilder)).toThrow(
      'per-action confirmation',
    );
    expect(fullBuilder).not.toHaveBeenCalled();
    expect(np.createOutboundPayload({ mode: 'full', confirmed: true }, safeBuilder, fullBuilder)).toBe('full');
    expect(fullBuilder).toHaveBeenCalledTimes(1);
  });

  test('defaults clipboard payloads to sanitized and exposes full values only after confirmation', () => {
    const row = makeSensitiveRow();
    const sanitized = np.buildClipboardPayload('rawRequest', row);
    expect(sanitized.mode).toBe('sanitized');
    expect(sanitized.text).toContain(np.REDACTION_MARKER);
    expect(sanitized.text).not.toContain('request-secret');
    expect(() => np.buildClipboardPayload('rawRequest', row, { mode: 'full' })).toThrow();
    const full = np.buildClipboardPayload('rawRequest', row, { mode: 'full', confirmed: true });
    expect(full.mode).toBe('full');
    expect(full.text).toContain('request-secret');
  });

  test('sanitizes complete HAR structures with counts and incomplete-body metadata', () => {
    const row = makeSensitiveRow();
    const fullHar = np.buildHarLogFromRows(
      [row],
      new Map([[row, np.buildHarResponseContent(row)]]),
    );
    fullHar.log.entries[0].request.cookies = [{ name: 'sid', value: 'har-cookie-secret' }];
    fullHar.log.entries[0].response.cookies = [{ name: 'sid', value: 'har-response-secret' }];
    fullHar.log.entries[0]._networkPlus = {
      sourceUrl: 'https://example.com/?access_token=metadata-secret',
      client_secret: 'metadata-client-secret',
      note: 'arbitrary metadata secret',
    };
    const snapshot = JSON.parse(JSON.stringify(fullHar));
    const sanitized = np.sanitizeHar(fullHar);
    const serialized = JSON.stringify(sanitized);
    const metadata = sanitized.log._networkPlus;

    expect(serialized).not.toContain('request-secret');
    expect(serialized).not.toContain('har-cookie-secret');
    expect(serialized).not.toContain('metadata-secret');
    expect(serialized).not.toContain('metadata-client-secret');
    expect(serialized).not.toContain('arbitrary metadata secret');
    expect(sanitized.log.entries[0].request.cookies[0].value).toBe(np.REDACTION_MARKER);
    expect(sanitized.log.entries[0].response.cookies[0].value).toBe(np.REDACTION_MARKER);
    expect(metadata).toEqual(expect.objectContaining({
      sanitized: true,
      policyVersion: 2,
      failedClosed: false,
      redactionMarker: np.REDACTION_MARKER,
      omissionMarker: np.OMISSION_MARKER,
      counts: expect.objectContaining({
        redactedValues: expect.any(Number),
        redactedHeaders: expect.any(Number),
        redactedCookies: 2,
        redactedBodyValues: expect.any(Number),
        redactedMetadataValues: expect.any(Number),
      }),
      bodyCompleteness: expect.stringContaining('not complete'),
    }));
    expect(metadata.counts.redactedValues).toBeGreaterThan(10);
    expect(fullHar).toEqual(snapshot);
  });

  test('omits base64 and invalid HAR bodies but leaves full HAR behavior unchanged', () => {
    const row = makeSensitiveRow();
    const fullHar = np.buildHarLogFromRows([row], new Map([
      [row, { size: 3, mimeType: 'application/octet-stream', text: 'AAEC', encoding: 'base64' }],
    ]));
    const sanitized = np.sanitizeHar(fullHar);
    const content = sanitized.log.entries[0].response.content;
    expect(fullHar.log.entries[0].response.content).toEqual({
      size: 3,
      mimeType: 'application/octet-stream',
      text: 'AAEC',
      encoding: 'base64',
    });
    expect(content.text).toBeUndefined();
    expect(content.encoding).toBeUndefined();
    expect(content._networkPlus).toEqual(expect.objectContaining({ status: 'omitted' }));
    expect(sanitized.log._networkPlus.counts.omittedBodies).toBeGreaterThan(0);

    const invalidHar = JSON.parse(JSON.stringify(fullHar));
    invalidHar.log.entries[0].response.content = {
      size: 8,
      mimeType: 'application/json',
      text: '{invalid',
    };
    expect(np.sanitizeHar(invalidHar).log.entries[0].response.content._networkPlus.status).toBe('omitted');
  });

  test('fails closed to an empty explicit HAR instead of returning source data', () => {
    for (const invalid of [null, {}, { log: { entries: null } }]) {
      const result = np.sanitizeHar(invalid);
      expect(result.log.entries).toEqual([]);
      expect(result.log._networkPlus).toEqual(expect.objectContaining({
        sanitized: true,
        failedClosed: true,
        counts: expect.objectContaining({ failures: 1 }),
      }));
    }
  });

  test('covers conservative secret, credential, assertion, session, and PII key variants', () => {
    for (const key of [
      'x-amz-security-token',
      'x-amz-credential',
      'private-token',
      'x-secret',
      'x-forwarded-authorization',
      'sig',
      'key',
      'jwt',
      'saml-response',
      'assertion',
      'password-confirmation',
      'service-token',
      'database-secret',
      'cloud-credential',
      'forwarded-authorization',
      'ticket',
      'nonce',
      'state',
      'session',
      'sid',
      'email-address',
      'phone_number',
      'mobile',
      'street-address',
      'social-security-number',
      'tax-id',
      'national_id',
      'date-of-birth',
      'full-name',
      'user-name',
      'place-of-birth',
      'employee-ssn',
      'oauth-state',
      'user-sid',
    ]) {
      expect(np.isSensitiveKey(key)).toBe(true);
    }
  });

  test('redacts non-allowlisted headers and sanitizes simple URL-bearing headers', () => {
    const headers = [
      { name: 'Referer', value: 'https://example.com/source?access_token=secret&unknown=pii' },
      { name: 'Location', value: '/callback?code=secret&sig=unknown' },
      { name: 'Content-Location', value: 'https://example.com/item?sv=1&sp=read&se=tomorrow' },
      { name: 'X-Original-URL', value: '/private?account=person' },
      { name: 'X-Rewrite-URL', value: 'not a valid URL' },
      { name: 'X-Amz-Security-Token', value: 'aws-secret' },
      { name: 'X-Amz-Credential', value: 'aws-credential-secret' },
      { name: 'X-Forwarded-Authorization', value: 'forwarded-secret' },
      { name: 'private-token', value: 'private-secret' },
      { name: 'x-secret', value: 'custom-secret' },
      { name: 'x-client-cert', value: 'certificate-secret' },
      { name: 'Link', value: '<https://example.com/?token=secret>; rel=next' },
      { name: 'Refresh', value: '0; url=https://example.com/?code=secret' },
      { name: 'Content-Type', value: 'application/json' },
    ];
    const snapshot = JSON.parse(JSON.stringify(headers));
    const result = np.sanitizeHeaders(headers);
    const byName = Object.fromEntries(result.value.map((header) => [header.name, header.value]));

    expect(new URL(byName.Referer).searchParams.get('unknown')).toBe(np.REDACTION_MARKER);
    expect(new URL(byName.Referer).searchParams.get('access_token')).toBe(np.REDACTION_MARKER);
    expect(new URL(byName.Location, 'https://example.com').searchParams.get('code')).toBe(np.REDACTION_MARKER);
    expect(new URL(byName['Content-Location']).searchParams.get('sv')).toBe(np.REDACTION_MARKER);
    expect(new URL(byName['X-Original-URL'], 'https://example.com').searchParams.get('account')).toBe(
      np.REDACTION_MARKER,
    );
    for (const name of [
      'X-Rewrite-URL',
      'X-Amz-Security-Token',
      'X-Amz-Credential',
      'X-Forwarded-Authorization',
      'private-token',
      'x-secret',
      'x-client-cert',
      'Link',
      'Refresh',
    ]) {
      expect(byName[name]).toBe(np.REDACTION_MARKER);
    }
    expect(byName['Content-Type']).toBe('application/json');
    const serialized = JSON.stringify(result.value);
    for (const secret of [
      'aws-secret',
      'aws-credential-secret',
      'forwarded-secret',
      'private-secret',
      'custom-secret',
      'certificate-secret',
    ]) {
      expect(serialized).not.toContain(secret);
    }
    expect(headers).toEqual(snapshot);
  });

  test('redacts every URL query and form-like fragment value while preserving route shape', () => {
    const result = np.sanitizeUrl(
      'https://example.com/callback?sv=1&sp=read&se=tomorrow&unknown=person&unknown=duplicate#/oauth/callback?code=value&state=state-value',
    );
    const parsed = new URL(result.value);
    expect(parsed.pathname).toBe('/callback');
    expect(Array.from(parsed.searchParams.keys())).toEqual(['sv', 'sp', 'se', 'unknown', 'unknown']);
    expect(Array.from(parsed.searchParams.values())).toEqual(Array(5).fill(np.REDACTION_MARKER));
    expect(parsed.hash.startsWith('#/oauth/callback?')).toBe(true);
    expect(Array.from(new URLSearchParams(parsed.hash.split('?')[1]).values())).toEqual(
      Array(2).fill(np.REDACTION_MARKER),
    );
    expect(result.summary.redactedQueryValues).toBe(7);
    expect(new URL(np.sanitizeUrl('https://example.com/#/safe/route').value).hash).toBe('#/safe/route');
    expect(new URL(np.sanitizeUrl('https://example.com/#value%GG').value).hash).toContain(np.REDACTION_MARKER);
  });

  test('masks mixed form URL fragments and header aliases across sharing outputs', () => {
    const url = 'https://example.test/#access_token=fixture-secret&next=https://example.test/callback?view=1';
    const requestHeaders = [
      { name: 'Content_Type', value: 'header-secret' },
      { name: 'XOriginalURL', value: '/header-secret?code=1' },
      { name: 'CoNtEnT-TyPe', value: 'application/json' },
    ];
    const row = { method: 'GET', url, requestHeaders };
    const har = np.sanitizeHar({ log: { entries: [{ request: { url, headers: requestHeaders } }] } });
    const outputs = [
      np.buildClipboardPayload('url', row).text,
      np.buildClipboardPayload('powershell', row).text,
      np.buildCsvPayload([row]).text,
      JSON.stringify(har),
    ];
    for (const output of outputs) expect(output).not.toMatch(/fixture-secret|header-secret/);
    expect(har.log.entries[0].request.headers.map(({ value }) => value))
      .toEqual([np.REDACTION_MARKER, np.REDACTION_MARKER, 'application/json']);
    expect(np.sanitizeUrl('data:text/plain,private-payload').value).toBe(np.OMISSION_MARKER);
    expect(np.sanitizeUrl('mailto:private@example.test').value).toBe(np.OMISSION_MARKER);
    for (const fragment of [
      'bare-secret?mode=compact',
      'access_token=1&bare-secret',
      '/route?access_token=1&bare-secret',
      'access_token%3Dbare-secret&state=known',
      '/access_token%253Dbare-secret?state=known',
    ]) {
      expect(np.sanitizeUrl('https://example.test/#' + fragment).value).not.toContain('bare-secret');
    }
  });

  test('quotes every PowerShell single-quote delimiter as literal data', () => {
    const quoteCharacters = "'‘’‚‛";
    const escaped = "''‘‘’’‚‚‛‛";
    const output = np.generatePowerShell({
      method: 'POST',
      url: 'https://example.test/' + quoteCharacters,
      requestHeaders: [{ name: 'name' + quoteCharacters, value: 'value' + quoteCharacters }],
      requestPostData: { text: 'body' + quoteCharacters },
    });
    for (const value of ['https://example.test/', 'name', 'value', 'body']) {
      expect(output).toContain("'" + value + escaped + "'");
    }
  });

  test('redacts nested secret and PII body fields defensively', () => {
    const body = {
      profile: {
        email: 'person@example.com',
        phone_number: '555-0100',
        address: 'private address',
        fullName: 'Private Person',
        passwordConfirmation: 'password-copy',
      },
      items: [
        { jwt: 'jwt-secret' },
        { saml_response: 'saml-secret' },
        { assertion: 'assertion-secret' },
        { sig: 'signature-secret' },
        { key: 'key-secret' },
      ],
      flow: { nonce: 'nonce-secret', state: 'state-secret', session: 'session-secret', sid: 'sid-secret' },
      visible: 'kept',
    };
    const snapshot = JSON.parse(JSON.stringify(body));
    const sanitized = JSON.parse(np.sanitizeBody(JSON.stringify(body), 'application/json', '').text);
    expect(sanitized.profile).toEqual({
      email: np.REDACTION_MARKER,
      phone_number: np.REDACTION_MARKER,
      address: np.REDACTION_MARKER,
      fullName: np.REDACTION_MARKER,
      passwordConfirmation: np.REDACTION_MARKER,
    });
    expect(sanitized.items).toHaveLength(5);
    expect(Object.keys(sanitized.flow).sort()).toEqual(['nonce', 'session', 'sid', 'state']);
    expect(sanitized.items.every((item) => Object.values(item)[0] === np.REDACTION_MARKER)).toBe(true);
    expect(Object.values(sanitized.flow).every((value) => value === np.REDACTION_MARKER)).toBe(true);
    expect(sanitized.visible).toBe('kept');
    expect(body).toEqual(snapshot);
  });

  // One GraphQL request copied through every sanitized sink that prints the
  // operation label, next to the sanitized request body that carries the same
  // name. All four have to tell one story, or a reader comparing a copied
  // body against a copied row sees a name in one and a marker in the other.
  test('the operation label reads the same in every sanitized sink and inside a copied body', () => {
    const operation = 'GetUserProfile';
    const body = JSON.stringify({
      operationName: operation,
      query: 'query ' + operation + ' { viewer { id } }',
      variables: { first: 10, sessionToken: 'session-secret' },
    });
    const row = {
      id: 7,
      method: 'POST',
      url: 'https://api.example.test/graphql?token=SECRET123',
      status: 200,
      statusText: 'OK',
      type: 'application/json',
      operation,
      duration: 12,
      size: 34,
      requestHeaders: [{ name: 'Content-Type', value: 'application/json' }],
      requestPostData: { mimeType: 'application/json', text: body },
    };

    const rowView = np.sanitizeClipboardRow('markdown', row, '', { mode: 'sanitized' }).value;
    const markdownLines = np.formatRowMarkdown(rowView).split('\n');
    const csvLines = np.formatRowsCsv([rowView]).split('\r\n');
    const copiedBody = JSON.parse(np.buildClipboardPayload('requestBody', row, { mode: 'sanitized' }).text);

    // Structure first: each sink really produced an operation slot, so the
    // agreement below cannot be satisfied by four missing fields.
    const markdownOperationRows = markdownLines.filter((line) => line.startsWith('| Operation | '));
    expect(markdownOperationRows).toHaveLength(1);
    expect(csvLines[0].split(',')[6]).toBe('operation');
    expect(csvLines[1].split(',')).toHaveLength(10);
    expect(Object.keys(copiedBody).sort()).toEqual(['operationName', 'query', 'variables']);

    // The one story: the derived label and the body field spell the same name.
    expect({
      rowView: rowView.operation,
      markdown: markdownOperationRows[0],
      csv: csvLines[1].split(',')[6],
      body: copiedBody.operationName,
    }).toEqual({
      rowView: operation,
      markdown: '| Operation | ' + operation + ' |',
      csv: operation,
      body: operation,
    });

    // The evidence behind that contract, and the proof the sanitizer is still
    // switched on in the very same copies: the sibling `query` is not
    // sensitive and repeats the name anyway, while a real secret beside it and
    // the URL's query value are both still redacted.
    expect(copiedBody.query).toContain(operation);
    expect(copiedBody.variables).toEqual({ first: 10, sessionToken: np.REDACTION_MARKER });
    expect(rowView.url).toContain(encodeURIComponent(np.REDACTION_MARKER));
    expect(rowView.url).not.toContain('SECRET123');
  });

  // The carve-out is one protocol key, not a hole in the `…name$` PII rule.
  test('only operationName escapes the name suffix rule', () => {
    expect([np.isSensitiveKey('operationName'), np.isSensitiveKey('operation_name')]).toEqual([false, false]);
    expect(
      ['name', 'firstName', 'lastName', 'fullName', 'displayName', 'userName'].map((key) => np.isSensitiveKey(key)),
    ).toEqual([true, true, true, true, true, true]);
  });

  test('sanitizes only the surfaces required by each clipboard action', () => {
    const row = makeSensitiveRow();
    const summarySanitizers = {
      sanitizeUrl: jest.fn(np.sanitizeUrl),
      sanitizeHeaders: jest.fn(() => {
        throw new Error('headers-must-not-run');
      }),
      sanitizeRequestPostData: jest.fn(() => {
        throw new Error('request-body-must-not-run');
      }),
      sanitizeBody: jest.fn(() => {
        throw new Error('response-body-must-not-run');
      }),
    };
    expect(() => np.buildClipboardPayload('summary', row, { sanitizers: summarySanitizers })).not.toThrow();
    expect(() => np.buildClipboardPayload('url', row, { sanitizers: summarySanitizers })).not.toThrow();
    expect(summarySanitizers.sanitizeUrl).toHaveBeenCalledTimes(2);
    expect(summarySanitizers.sanitizeHeaders).not.toHaveBeenCalled();
    expect(summarySanitizers.sanitizeRequestPostData).not.toHaveBeenCalled();
    expect(summarySanitizers.sanitizeBody).not.toHaveBeenCalled();

    const requestSanitizers = {
      sanitizeUrl: jest.fn(np.sanitizeUrl),
      sanitizeHeaders: jest.fn(np.sanitizeHeaders),
      sanitizeRequestPostData: jest.fn(np.sanitizeRequestPostData),
      sanitizeBody: jest.fn(() => {
        throw new Error('response-body-must-not-run');
      }),
    };
    expect(() => np.buildClipboardPayload('rawRequest', row, { sanitizers: requestSanitizers })).not.toThrow();
    expect(requestSanitizers.sanitizeRequestPostData).toHaveBeenCalledTimes(1);
    expect(requestSanitizers.sanitizeBody).not.toHaveBeenCalled();

    const responseSanitizers = {
      sanitizeUrl: jest.fn(() => {
        throw new Error('url-must-not-run');
      }),
      sanitizeHeaders: jest.fn(np.sanitizeHeaders),
      sanitizeRequestPostData: jest.fn(() => {
        throw new Error('request-body-must-not-run');
      }),
      sanitizeBody: jest.fn(np.sanitizeBody),
    };
    expect(() =>
      np.buildClipboardPayload('rawResponse', row, {
        responseBody: row.responseContent,
        sanitizers: responseSanitizers,
      }),
    ).not.toThrow();
    expect(responseSanitizers.sanitizeUrl).not.toHaveBeenCalled();
    expect(responseSanitizers.sanitizeRequestPostData).not.toHaveBeenCalled();
    expect(responseSanitizers.sanitizeBody).toHaveBeenCalledTimes(1);
  });

  test('fails a multi-row clipboard build closed before any partial payload can escape', () => {
    const builder = jest.fn((action, row) => {
      if (row.id === 2) throw new Error('secret-bearing sanitizer detail');
      return { text: 'safe-' + action + '-' + row.id };
    });
    expect(np.buildMultiRowClipboardPayload([{ id: 1 }, { id: 2 }, { id: 3 }], 'summary', {}, builder)).toEqual({
      ok: false,
      text: '',
    });
    expect(builder).toHaveBeenCalledTimes(2);
    expect(np.buildMultiRowClipboardPayload([{ id: 1 }, { id: 3 }], 'summary', {}, builder)).toEqual({
      ok: true,
      text: 'safe-summary-1\n\n---\n\nsafe-summary-3',
    });
  });

  test('consumes each full-output confirmation action at most once', () => {
    const callback = jest.fn(() => 'completed');
    const action = np.createOneTimeConfirmationAction(callback);
    expect(action()).toBe('completed');
    expect(action()).toBeUndefined();
    expect(callback).toHaveBeenCalledTimes(1);
    expect(np.isFullOutputAuthorized({ mode: 'full', confirmed: true })).toBe(true);
    expect(np.isFullOutputAuthorized({ mode: 'full' })).toBe(false);
  });

  test('defers successful download cleanup and revokes the object URL exactly once', () => {
    const anchor = { href: '', download: '', click: jest.fn() };
    const revoke = jest.fn();
    const scheduled = [];
    np.triggerObjectUrlDownload('blob:success', 'network-plus-sanitized.har', {
      createAnchor: () => anchor,
      revoke,
      schedule: (callback, delay) => scheduled.push({ callback, delay }),
    });

    expect(anchor).toEqual(expect.objectContaining({
      href: 'blob:success',
      download: 'network-plus-sanitized.har',
    }));
    expect(anchor.click).toHaveBeenCalledTimes(1);
    expect(revoke).not.toHaveBeenCalled();
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0].delay).toBe(1000);
    scheduled[0].callback();
    scheduled[0].callback();
    expect(revoke).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith('blob:success');
  });

  test('revokes immediately and only once when the download click fails', () => {
    const revoke = jest.fn();
    const schedule = jest.fn();
    expect(() => np.triggerObjectUrlDownload('blob:failure', 'network-plus-sanitized.har', {
      createAnchor: () => ({
        click: () => { throw new Error('click-failed'); },
      }),
      revoke,
      schedule,
    })).toThrow('click-failed');
    expect(schedule).not.toHaveBeenCalled();
    expect(revoke).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith('blob:failure');
  });

  test('reads HAR creator versions from the extension runtime with a Node-test fallback', () => {
    expect(np.getExtensionVersion({ getManifest: () => ({ version: '9.8.7' }) })).toBe('9.8.7');
    expect(np.getExtensionVersion({ getManifest: () => { throw new Error('runtime-failed'); } })).toBe(PACKAGE_VERSION);
    expect(np.getExtensionVersion(null)).toBe(PACKAGE_VERSION);
  });

  test('uses the current extension version for full and sanitized HAR creators', () => {
    const row = makeSensitiveRow();
    const fullHar = np.buildHarLogFromRows([row], new Map([[row, np.buildHarResponseContent(row)]]));
    expect(fullHar.log.creator.version).toBe(PACKAGE_VERSION);
    expect(np.sanitizeHar(fullHar).log.creator.version).toBe(PACKAGE_VERSION);
  });
});

describe('method row classes', () => {
  test.each([
    ['GET', ['method-GET']],
    ['get', ['method-GET']],
    ['BREW', []],
  ])('renders method %s with row method classes %p', (method, expectedClasses) => {
    const renderedRow = np.createTableRow({ id: method, method }, jest.fn(), false);
    const methodClasses = renderedRow.classList.add.mock.calls
      .flat()
      .filter((className) => className.startsWith('method-'));

    expect(methodClasses).toEqual(expectedClasses);
  });
});

describe('status class statistics', () => {
  test.each([
    [200, '2xx'],
    [299, '2xx'],
    [300, '3xx'],
    [399, '3xx'],
    [400, '4xx'],
    [499, '4xx'],
    [500, '5xx'],
    [599, '5xx'],
  ])('classifies %p as %s', (status, expected) => {
    expect(np.classifyStatusClass(status)).toBe(expected);
  });

  test.each([undefined, null, '200', 200.5, 199, 600, NaN, Infinity, {}, []])(
    'classifies malformed or unsupported status %p as other',
    (status) => {
      expect(np.classifyStatusClass(status)).toBe('other');
    },
  );

  test('classifies request facets and counts pending independently from other', () => {
    expect([200, 302, 404, 503, 101, 0, undefined].map((status) => np.classifyRequestFacet({ status })))
      .toEqual(['2xx', '3xx', '4xx', '5xx', 'other', 'other', 'other']);
    expect(np.classifyRequestFacet({ status: 0, _pendingRequest: true })).toBe('pending');
    expect(np.classifyRequestFacet({ status: 200, _pendingRequest: false })).toBe('2xx');
  });

  describe('failed requests', () => {
    const failedEntry = (status, error, content = { mimeType: 'x-unknown', size: 0 }) => ({
      startedDateTime: '2026-01-01T00:00:00.000Z',
      time: 2,
      request: { method: 'GET', url: 'https://example.test/failed', headers: [] },
      response: { status, statusText: status ? 'OK' : '', headers: [], content, _error: error },
    });

    test('reads the DevTools network error and keeps a status code a CORS block left', () => {
      const refused = np.buildRowFromRequest(failedEntry(0, 'net::ERR_CONNECTION_REFUSED'), 1);
      expect(refused).toMatchObject({
        failureReason: 'net::ERR_CONNECTION_REFUSED',
        status: 0,
        responseContentState: 'unavailable',
        responseContentReason: 'The request failed, so there is no response body.',
      });
      const cors = np.buildRowFromRequest(failedEntry(200, 'net::ERR_FAILED'), 2);
      expect(cors).toMatchObject({ failureReason: 'net::ERR_FAILED', status: 200 });
      expect(np.classifyRequestFacet(cors)).toBe('other');
      expect(np.classifyRequestFacet({ ...cors, _pendingRequest: true })).toBe('pending');
      const ok = np.buildRowFromRequest(failedEntry(200, null), 3);
      expect(ok).toMatchObject({ failureReason: '', responseContentState: 'not-loaded', responseContentReason: '' });
      expect(np.classifyRequestFacet(ok)).toBe('2xx');
      expect(np.buildRowFromRequest(failedEntry(0, ' net::ERR_ABORTED '), 4).failureReason).toBe('net::ERR_ABORTED');
      expect(np.buildRowFromRequest(failedEntry(0, 'x'.repeat(500)), 5).failureReason).toHaveLength(200);
      expect(np.buildRowFromRequest(failedEntry(0, 42), 6).failureReason).toBe('');
      // A HAR that kept a body for a failed request still shows that body.
      expect(np.buildRowFromRequest(failedEntry(200, 'net::ERR_FAILED', { mimeType: 'text/plain', size: 2, text: 'ok' }), 7))
        .toMatchObject({ failureReason: 'net::ERR_FAILED', responseContentState: 'pending-admission', responseContent: 'ok' });
    });

    test('counts failed requests as errors in the overview', () => {
      const rows = [
        { clientStartEpoch: 0, duration: 10, status: 200 },
        { clientStartEpoch: 0, duration: 10, status: 200, failureReason: 'net::ERR_FAILED' },
        { clientStartEpoch: 0, duration: 10, status: 0, failureReason: 'net::ERR_ABORTED', _pendingRequest: true },
      ];
      const model = np.computeTrafficTimeline(rows);
      expect(model.bins[0]).toEqual({ start: 0, end: 1, count: 3, errors: 1 });
      expect(model.peak).toMatchObject({ start: 0, errors: 1 });
      expect(rows.map((row) => np.buildOverviewRequestEntry(row, model.range).statusClass))
        .toEqual(['2xx', 'failed', 'pending']);
    });

    test('carries the network error through export, import, sanitizing and the pop-out', () => {
      const row = np.buildRowFromRequest(failedEntry(200, 'net::ERR_FAILED'), 1);
      const har = np.buildHarLogFromRows([row]);
      const [exported] = har.log.entries;
      expect(exported.response._error).toBe('net::ERR_FAILED');
      expect(exported.response.content._networkPlus).toEqual({
        status: 'unavailable',
        reason: 'The request failed, so there is no response body.',
      });
      const imported = np.normalizeHarEntry(exported);
      expect(imported.response._error).toBe('net::ERR_FAILED');
      expect(np.buildRowFromRequest(imported, 2)).toMatchObject({ failureReason: 'net::ERR_FAILED', status: 200 });
      expect(np.sanitizeHar(har).log.entries[0].response._error).toBe('net::ERR_FAILED');
      // Sanitized output keeps only a network error code, never other text.
      const free = np.sanitizeHar({ log: { entries: [{ ...exported, response: { ...exported.response, _error: 'token=abc' } }] } });
      expect(free.log.entries[0].response).not.toHaveProperty('_error');
      const wire = np.serializeRowForMirror(row);
      expect(wire.response._error).toBe('net::ERR_FAILED');
      expect(np.buildRowFromRequest(np.buildMirrorEntryFromWire(wire), 3).failureReason).toBe('net::ERR_FAILED');
      const ok = np.buildRowFromRequest(failedEntry(200, null), 4);
      expect(np.buildHarLogFromRows([ok]).log.entries[0].response).not.toHaveProperty('_error');
      expect(np.serializeRowForMirror(ok).response).not.toHaveProperty('_error');
      expect(np.normalizeHarEntry(failedEntry(200, null)).response).not.toHaveProperty('_error');
      for (const error of ['net::err_failed', 'net::ERR_' + 'X'.repeat(65), 'ERR_FAILED', 'net::ERR_FAILED extra']) {
        const other = np.sanitizeHar({ log: { entries: [{ ...exported, response: { ...exported.response, _error: error } }] } });
        expect(other.log.entries[0].response).not.toHaveProperty('_error');
      }
    });

    test('names the failure in copies, the hosts summary and request search', () => {
      const cors = np.buildRowFromRequest(failedEntry(200, 'net::ERR_FAILED'), 1);
      const aborted = np.buildRowFromRequest(failedEntry(0, 'net::ERR_ABORTED'), 2);
      const ok = np.buildRowFromRequest(failedEntry(200, null), 3);
      expect(np.buildClipboardPayload('summary', cors).text).toContain('Status: Failed (net::ERR_FAILED · HTTP 200 OK)');
      expect(np.buildClipboardPayload('summary', aborted).text).toContain('Status: Canceled (net::ERR_ABORTED)');
      expect(np.buildClipboardPayload('summary', ok).text).toContain('Status: 200 OK');
      expect(np.buildClipboardPayload('markdown', cors).text).toContain('| Status | Failed (net::ERR_FAILED · HTTP 200 OK) |');
      expect(np.formatRowsMarkdownTable([aborted, ok])).toContain('| Canceled (net::ERR_ABORTED) |');
      // Copies keep only a network error code from an imported HAR.
      const imported = { ...cors, failureReason: 'see https://example.test/?token=abc' };
      expect(np.buildClipboardPayload('summary', imported).text).toContain('Status: 200 OK');
      expect(np.buildClipboardPayload('summary', { ...aborted, _pendingRequest: true }).text).toContain('Status: 0');
      expect(np.computeDomainSummary([cors, aborted, ok, { ...aborted, _pendingRequest: true }]))
        .toEqual([{ domain: 'example.test', count: 4, totalBytes: 0, errorCount: 2 }]);
      const scope = { url: true, reqBody: false, resBody: false, reqHeaders: false, resHeaders: false };
      expect(np.deepSearchMatch(cors, 'ERR_FAILED', scope)).toBe(true);
      expect(np.deepSearchMatch(ok, 'ERR_FAILED', scope)).toBe(false);
    });
  });

  describe('responses served without the network', () => {
    // Chrome 158 HAR: a disk-cache hit has _fromCache 'disk' and bodySize 0, a
    // reload's memory-cache hit _fromCache 'memory', and a service worker's
    // answer response._fetchedViaServiceWorker true with bodySize -1.
    const servedEntry = (extra = {}, response = {}) => ({
      startedDateTime: '2026-01-01T00:00:00.000Z',
      time: 1,
      ...extra,
      request: { method: 'GET', url: 'https://example.test/cached?q=1', headers: [] },
      response: { status: 200, statusText: 'OK', headers: [], bodySize: 0, content: { mimeType: 'application/json', size: 15 }, ...response },
    });

    test('reads where Chrome says the response came from, in the DevTools order', () => {
      expect(np.buildRowFromRequest(servedEntry({ _fromCache: 'disk' }), 1)).toMatchObject({ servedFrom: 'disk', size: 15 });
      expect(np.buildRowFromRequest(servedEntry({ _fromCache: 'memory' }), 2).servedFrom).toBe('memory');
      expect(np.buildRowFromRequest(servedEntry({}, { bodySize: -1, _fetchedViaServiceWorker: true }), 3).servedFrom)
        .toBe('service-worker');
      expect(np.getRequestServedFrom(servedEntry({ _fromCache: 'memory' }, { _fetchedViaServiceWorker: true }))).toBe('memory');
      expect(np.getRequestServedFrom(servedEntry({ _fromCache: 'disk' }, { _fetchedViaServiceWorker: true }))).toBe('service-worker');
      expect(np.buildRowFromRequest(servedEntry({}, { bodySize: 25 }), 4)).toMatchObject({ servedFrom: '', size: 25 });
      for (const extra of [{ _fromCache: 'Disk' }, { _fromCache: true }, { _fromCache: 'prefetch' }]) {
        expect(np.getRequestServedFrom(servedEntry(extra))).toBe('');
      }
      expect(np.getRequestServedFrom(servedEntry({}, { _fetchedViaServiceWorker: 'true' }))).toBe('');
      expect(np.getRequestServedFrom(null)).toBe('');
    });

    test('names the source in copies and leaves it out of the transferred bytes', () => {
      const disk = np.buildRowFromRequest(servedEntry({ _fromCache: 'disk' }), 1);
      const worker = np.buildRowFromRequest(servedEntry({}, { bodySize: -1, _fetchedViaServiceWorker: true }), 2);
      const network = np.buildRowFromRequest(servedEntry({}, { bodySize: 25 }), 3);
      expect(np.formatRowSizeText(disk)).toBe('15 B (disk cache)');
      expect(np.formatRowSizeText({ ...disk, servedFrom: 'memory' })).toBe('15 B (memory cache)');
      expect(np.formatRowSizeText(worker)).toBe('15 B (service worker)');
      expect(np.formatRowSizeText(network)).toBe('25 B');
      expect(np.formatRowSizeText({ ...network, servedFrom: 'elsewhere' })).toBe('25 B');
      expect(np.buildClipboardPayload('summary', disk).text).toContain('Size: 15 B (disk cache)');
      expect(np.buildClipboardPayload('summary', network).text).toContain('Size: 25 B');
      expect(np.buildClipboardPayload('markdown', worker).text).toContain('| Size | 15 B (service worker) |');
      expect(np.formatRowsMarkdownTable([disk, network])).toContain('| 15 B (disk cache) |');
      expect([disk, worker, network].map(np.getTransferredBytes)).toEqual([0, 0, 25]);
      expect(np.planDetailsSummary(disk)).toMatchObject({ size: '15 B', servedFrom: 'disk' });
      expect(np.planDetailsSummary(network).servedFrom).toBe('');
    });

    test('carries the source through export, import, sanitizing and the pop-out', () => {
      const rows = [
        np.buildRowFromRequest(servedEntry({ _fromCache: 'disk' }), 1),
        np.buildRowFromRequest(servedEntry({ _fromCache: 'memory' }), 2),
        np.buildRowFromRequest(servedEntry({}, { bodySize: -1, _fetchedViaServiceWorker: true }), 3),
        np.buildRowFromRequest(servedEntry({}, { bodySize: 25 }), 4),
      ];
      const har = np.buildHarLogFromRows(rows);
      const pick = (entry) => [entry._fromCache, entry.response._fetchedViaServiceWorker];
      expect(har.log.entries.map(pick)).toEqual([['disk', undefined], ['memory', undefined], [undefined, true], [undefined, undefined]]);
      expect(har.log.entries[3]).not.toHaveProperty('_fromCache');
      expect(har.log.entries[3].response).not.toHaveProperty('_fetchedViaServiceWorker');
      const imported = har.log.entries.map((entry, index) => np.buildRowFromRequest(np.normalizeHarEntry(entry), 10 + index));
      expect(imported.map((row) => row.servedFrom)).toEqual(['disk', 'memory', 'service-worker', '']);
      expect(np.sanitizeHar(har).log.entries.map(pick)).toEqual(har.log.entries.map(pick));
      // Sanitized output keeps only Chrome's own values.
      const odd = np.sanitizeHar({ log: { entries: [{ ...har.log.entries[0], _fromCache: 'token=abc',
        response: { ...har.log.entries[0].response, _fetchedViaServiceWorker: 'yes' } }] } });
      expect(odd.log.entries[0]).not.toHaveProperty('_fromCache');
      expect(odd.log.entries[0].response).not.toHaveProperty('_fetchedViaServiceWorker');
      expect(np.normalizeHarEntry({ ...har.log.entries[0], _fromCache: 'token=abc' })).not.toHaveProperty('_fromCache');
      const mirrored = rows.map((row) => np.buildRowFromRequest(np.buildMirrorEntryFromWire(np.serializeRowForMirror(row)), row.id));
      expect(mirrored.map((row) => row.servedFrom)).toEqual(['disk', 'memory', 'service-worker', '']);
      expect(np.serializeRowForMirror(rows[3])).not.toHaveProperty('_fromCache');
      expect(np.serializeRowForMirror(rows[3]).response).not.toHaveProperty('_fetchedViaServiceWorker');
    });
  });

  test.each([
    [599, ['status-5xx']],
    [600, []],
  ])('renders status %p with row status classes %p', (status, expectedClasses) => {
    const renderedRow = np.createTableRow({ id: status, status }, jest.fn(), false);
    const statusClasses = renderedRow.classList.add.mock.calls
      .flat()
      .filter((className) => /^status-\dxx$/.test(className));

    expect(statusClasses).toEqual(expectedClasses);
  });

  test('keeps average duration visible and the full duration range accessible in the footer', () => {
    const statsElement = { textContent: '', appendChild: jest.fn() };
    document.createElement.mockClear();

    np.renderStatsSummary(
      statsElement,
      {
        statusClassCounts: { '2xx': 2, '3xx': 0, '4xx': 0, '5xx': 1, other: 0 },
        measured: 3,
        avgDuration: 25,
        minDuration: 10,
        maxDuration: 40,
      },
    );

    const [accessibleSummary, duration] = statsElement.appendChild.mock.calls.map(([element]) => element);
    expect(document.createElement.mock.calls).toEqual([['span'], ['span']]);
    expect(accessibleSummary.textContent).toBe('avg 25 ms · min 10 ms · max 40 ms');
    expect(duration.textContent).toBe('avg 25 ms');
    expect(duration.title).toBe(accessibleSummary.textContent);
    expect(duration.setAttribute).toHaveBeenCalledWith('aria-hidden', 'true');

    // With nothing measured yet, such as requests still pending, no time is shown.
    np.renderStatsSummary(statsElement, {
      statusClassCounts: { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0, other: 1 },
      measured: 0, avgDuration: 0, minDuration: 0, maxDuration: 0,
    });
    expect(accessibleSummary.textContent).toBe('avg — · min — · max —');
    expect(duration.textContent).toBe('avg —');
  });

  test('counts every row exactly once, including malformed and missing statuses', () => {
    const rows = [
      { status: 200 },
      { status: 299 },
      { status: 300 },
      { status: 399 },
      { status: 400 },
      { status: 499 },
      { status: 500 },
      { status: 599 },
      { status: 199 },
      { status: 600 },
      { status: '200' },
      { status: 200.5 },
      {},
      null,
    ];
    const stats = np.computeStats(rows);
    expect(stats.statusClassCounts).toEqual({
      '2xx': 2,
      '3xx': 2,
      '4xx': 2,
      '5xx': 2,
      other: 6,
    });
    expect(Object.values(stats.statusClassCounts).reduce((sum, count) => sum + count, 0)).toBe(
      stats.count,
    );
  });
});

describe('computeStats', () => {
  const zeroStats = {
    count: 0,
    measured: 0,
    totalDuration: 0,
    avgDuration: 0,
    minDuration: 0,
    maxDuration: 0,
    totalSize: 0,
    statusClassCounts: { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0, other: 0 },
  };

  test('returns zero stats for empty array', () => {
    const stats = np.computeStats([]);
    expect(stats).toEqual(zeroStats);
  });

  test('returns zero stats for null/undefined input', () => {
    expect(np.computeStats(null)).toEqual(zeroStats);
    expect(np.computeStats(undefined)).toEqual(zeroStats);
  });

  test('computes correct stats for a single row', () => {
    const rows = [{ duration: 200, size: 1024 }];
    const stats = np.computeStats(rows);
    expect(stats.count).toBe(1);
    expect(stats.totalDuration).toBe(200);
    expect(stats.avgDuration).toBe(200);
    expect(stats.minDuration).toBe(200);
    expect(stats.maxDuration).toBe(200);
    expect(stats.totalSize).toBe(1024);
  });

  test('computes correct stats for multiple rows', () => {
    const rows = [
      { duration: 100, size: 500 },
      { duration: 300, size: 1500 },
      { duration: 200, size: 1000 },
    ];
    const stats = np.computeStats(rows);
    expect(stats.count).toBe(3);
    expect(stats.totalDuration).toBe(600);
    expect(stats.avgDuration).toBeCloseTo(200);
    expect(stats.minDuration).toBe(100);
    expect(stats.maxDuration).toBe(300);
    expect(stats.totalSize).toBe(3000);
  });

  test('averages only measured durations and treats a missing size as 0', () => {
    const rows = [
      { duration: undefined, size: NaN },
      { duration: null, size: undefined },
      { duration: 500, size: 2000 },
      { duration: 100, size: 10, _pendingRequest: true },
      { duration: 90000, size: 20, _wsSocketId: 4 },
      { duration: 60000, size: 30, _overviewUnknownDuration: true },
      { duration: 300, size: 40 },
    ];
    const stats = np.computeStats(rows);
    expect(stats).toMatchObject({ count: 7, measured: 2, totalDuration: 800, avgDuration: 400 });
    expect(stats.minDuration).toBe(300);
    expect(stats.maxDuration).toBe(500);
    expect(stats.totalSize).toBe(2100);
    expect(np.computeStats([{ duration: 100, _pendingRequest: true }])).toMatchObject({
      count: 1, measured: 0, avgDuration: 0, minDuration: 0, maxDuration: 0,
    });
  });
});

describe('computeWaterfallBar', () => {
  test('returns null for null/undefined inputs', () => {
    expect(np.computeWaterfallBar(null, { start: 0, end: 1000 })).toBeNull();
    expect(np.computeWaterfallBar({ clientStartEpoch: 100, duration: 50, timings: {} }, null)).toBeNull();
  });

  test('returns null when range is zero or negative', () => {
    const row = { clientStartEpoch: 100, duration: 50, timings: {} };
    expect(np.computeWaterfallBar(row, { start: 1000, end: 1000 })).toBeNull();
    expect(np.computeWaterfallBar(row, { start: 1000, end: 500 })).toBeNull();
  });

  test('returns null when row starts outside range', () => {
    const row = { clientStartEpoch: 2000, duration: 50, timings: {} };
    expect(np.computeWaterfallBar(row, { start: 0, end: 1000 })).toBeNull();
  });

  test('computes correct offsetPct and widthPct', () => {
    // Row starts at 200ms into a 1000ms range, takes 100ms
    const row = { clientStartEpoch: 200, duration: 100, timings: {} };
    const bar = np.computeWaterfallBar(row, { start: 0, end: 1000 });
    expect(bar).not.toBeNull();
    expect(bar.offsetPct).toBeCloseTo(20); // 200/1000 * 100
    expect(bar.widthPct).toBeCloseTo(10);  // 100/1000 * 100
  });

  test('enforces minimum widthPct of 0.5', () => {
    // Row with 0 duration should get minimum width
    const row = { clientStartEpoch: 0, duration: 0, timings: {} };
    const bar = np.computeWaterfallBar(row, { start: 0, end: 10000 });
    expect(bar).not.toBeNull();
    expect(bar.widthPct).toBeGreaterThanOrEqual(0.5);
  });

  test('returns segments from timings', () => {
    const row = {
      clientStartEpoch: 0,
      duration: 400,
      timings: { wait: 200, receive: 200, blocked: -1, dns: -1, connect: -1, ssl: -1, send: -1 },
    };
    const bar = np.computeWaterfallBar(row, { start: 0, end: 1000 });
    expect(bar).not.toBeNull();
    const labels = bar.segments.map((s) => s.label);
    expect(labels).toContain('wait');
    expect(labels).toContain('receive');
    // blocked, dns, connect, ssl, send are -1 so should not appear
    expect(labels).not.toContain('blocked');
  });

  test('returns empty segments array when no timing data', () => {
    const row = { clientStartEpoch: 0, duration: 200, timings: {} };
    const bar = np.computeWaterfallBar(row, { start: 0, end: 1000 });
    expect(bar).not.toBeNull();
    expect(bar.segments).toEqual([]);
  });

  test('offsetPct + widthPct never exceeds 100 for row near end of range', () => {
    // Row starts at 99.8% of a 1000ms range with 0 duration → minimum bar must not overflow
    const row = { clientStartEpoch: 998, duration: 0, timings: {} };
    const bar = np.computeWaterfallBar(row, { start: 0, end: 1000 });
    expect(bar).not.toBeNull();
    expect(bar.offsetPct + bar.widthPct).toBeLessThanOrEqual(100);
  });

  test('offsetPct + widthPct never exceeds 100 for a wide bar near end of range', () => {
    // Row starts at 50% and is very long — should be clamped to remaining 50%
    const row = { clientStartEpoch: 500, duration: 2000, timings: {} };
    const bar = np.computeWaterfallBar(row, { start: 0, end: 1000 });
    expect(bar).not.toBeNull();
    expect(bar.offsetPct + bar.widthPct).toBeLessThanOrEqual(100);
  });

  test('timing segment percentages never exceed 100% in total', () => {
    // Segments where each is 60% of dur — total 120%, must be normalized to 100%
    const row = {
      clientStartEpoch: 0,
      duration: 100,
      timings: { wait: 60, receive: 60, blocked: -1, dns: -1, connect: -1, ssl: -1, send: -1 },
    };
    const bar = np.computeWaterfallBar(row, { start: 0, end: 1000 });
    expect(bar).not.toBeNull();
    const totalPct = bar.segments.reduce((sum, seg) => sum + seg.pct, 0);
    expect(totalPct).toBeLessThanOrEqual(100 + 1e-9); // floating-point tolerance
  });
});

describe('computeWaterfallRange', () => {
  test('returns null for empty or null input', () => {
    expect(np.computeWaterfallRange([])).toBeNull();
    expect(np.computeWaterfallRange(null)).toBeNull();
    expect(np.computeWaterfallRange(undefined)).toBeNull();
  });

  test('returns null when no row has valid clientStartEpoch', () => {
    const rows = [
      { clientStartEpoch: -1, duration: 100 },
      { clientStartEpoch: 0, duration: 100 },
      { clientStartEpoch: null, duration: 100 },
    ];
    expect(np.computeWaterfallRange(rows)).toBeNull();
  });

  test('returns null when all start epochs are equal (range = 0)', () => {
    const rows = [
      { clientStartEpoch: 1000, duration: 0 },
      { clientStartEpoch: 1000, duration: 0 },
    ];
    expect(np.computeWaterfallRange(rows)).toBeNull();
  });

  test('computes correct range from a small set of rows', () => {
    const rows = [
      { clientStartEpoch: 1000, duration: 200 },
      { clientStartEpoch: 1050, duration: 300 },
      { clientStartEpoch: 1100, duration: 100 },
    ];
    const range = np.computeWaterfallRange(rows);
    expect(range).not.toBeNull();
    expect(range.start).toBe(1000);
    // latest end = 1050 + 300 = 1350
    expect(range.end).toBe(1350);
  });

  test('deterministic 1,000-row range computation', () => {
    // Build 1,000 rows with known start/duration values and verify range is correct
    const BASE = 1000000;
    const rows = Array.from({ length: 1000 }, (_, i) => ({
      clientStartEpoch: BASE + i * 10,   // 1000000, 1000010, … 1009990
      duration: 5,                        // each lasts 5 ms
    }));
    const range = np.computeWaterfallRange(rows);
    expect(range).not.toBeNull();
    expect(range.start).toBe(BASE);                 // first row starts at BASE
    expect(range.end).toBe(BASE + 999 * 10 + 5);   // last row ends at BASE + 9995
  });

  test('1,000-row computeStats correctness', () => {
    // All durations are known integers: 1, 2, …, 1000
    const rows = Array.from({ length: 1000 }, (_, i) => ({ duration: i + 1, size: 0 }));
    const stats = np.computeStats(rows);
    expect(stats.count).toBe(1000);
    expect(stats.minDuration).toBe(1);
    expect(stats.maxDuration).toBe(1000);
    // Sum of 1..1000 = 500500
    expect(stats.totalDuration).toBe(500500);
    expect(stats.avgDuration).toBeCloseTo(500.5);
  });
});

describe('loadThemePref', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    chrome.runtime.lastError = null;
  });

  test('async read failure falls back to localStorage value', (done) => {
    chrome.storage.local.get.mockImplementation((_keys, cb) => {
      chrome.runtime.lastError = { message: 'Storage unavailable' };
      cb({});
      chrome.runtime.lastError = null;
    });
    localStorage.getItem.mockReturnValue('dark');
    np.loadThemePref((theme) => {
      expect(theme).toBe('dark');
      done();
    });
  });

  test('async read failure falls back to system when localStorage also empty (no warning)', (done) => {
    chrome.storage.local.get.mockImplementation((_keys, cb) => {
      chrome.runtime.lastError = { message: 'Storage unavailable' };
      cb({});
      chrome.runtime.lastError = null;
    });
    localStorage.getItem.mockReturnValue(null);
    np.loadThemePref((theme, warn) => {
      expect(theme).toBe('system');
      expect(warn).toBeUndefined();
      done();
    });
  });

  test('double-callback prevention: cb is called at most once when both paths fire', (done) => {
    // Simulate both the async callback AND a sync throw to verify the at-most-once guard
    chrome.storage.local.get.mockImplementation((_keys, cb) => {
      cb({ 'networkPlus.theme': 'light' });
      throw new Error('also throws after callback');
    });
    const calls = [];
    np.loadThemePref((theme) => {
      calls.push(theme);
    });
    setTimeout(() => {
      expect(calls).toHaveLength(1);
      expect(calls[0]).toBe('light');
      done();
    }, 0);
  });

  test('reads value from extension storage when no error', (done) => {
    chrome.storage.local.get.mockImplementation((_keys, cb) => {
      cb({ 'networkPlus.theme': 'dark' });
    });
    np.loadThemePref((theme) => {
      expect(theme).toBe('dark');
      done();
    });
  });

  test('first-run: no saved value in extension storage returns system without warning', (done) => {
    chrome.storage.local.get.mockImplementation((_keys, cb) => {
      cb({});
    });
    localStorage.getItem.mockReturnValue(null);
    np.loadThemePref((theme, warn) => {
      expect(theme).toBe('system');
      expect(warn).toBeUndefined();
      done();
    });
  });

  test('total read failure (storage error + localStorage throws) returns system with load warning', (done) => {
    chrome.storage.local.get.mockImplementation((_keys, cb) => {
      chrome.runtime.lastError = { message: 'Storage unavailable' };
      cb({});
      chrome.runtime.lastError = null;
    });
    localStorage.getItem.mockImplementation(() => {
      throw new Error('localStorage unavailable');
    });
    np.loadThemePref((theme, warn) => {
      expect(theme).toBe('system');
      expect(warn).toBe('Theme preference could not be loaded.');
      done();
    });
  });

  test('load warning does not expose raw error message', (done) => {
    chrome.storage.local.get.mockImplementation((_keys, cb) => {
      chrome.runtime.lastError = { message: 'Internal extension error with sensitive details' };
      cb({});
      chrome.runtime.lastError = null;
    });
    localStorage.getItem.mockImplementation(() => {
      throw new Error('localStorage unavailable');
    });
    np.loadThemePref((theme, warn) => {
      expect(warn).not.toContain('Internal extension error');
      expect(warn).not.toContain('sensitive details');
      expect(warn).toBe('Theme preference could not be loaded.');
      done();
    });
  });

  test('primary read succeeds with no saved key but localStorage probe throws: returns system with no warning', (done) => {
    chrome.storage.local.get.mockImplementation((_keys, cb) => {
      cb({});
    });
    localStorage.getItem.mockImplementation(() => {
      throw new Error('localStorage unavailable');
    });
    np.loadThemePref((theme, warn) => {
      expect(theme).toBe('system');
      expect(warn).toBeUndefined();
      done();
    });
  });

  test('duplicate failing storage callbacks attempt localStorage fallback only once and emit one warning', (done) => {
    chrome.storage.local.get.mockImplementation((_keys, cb) => {
      chrome.runtime.lastError = { message: 'Storage unavailable' };
      cb({});
      cb({});
      chrome.runtime.lastError = null;
    });
    localStorage.getItem.mockImplementation(() => {
      throw new Error('localStorage unavailable');
    });
    const warnings = [];
    np.loadThemePref((_theme, warn) => {
      if (warn !== undefined) warnings.push(warn);
    });
    setTimeout(() => {
      expect(localStorage.getItem).toHaveBeenCalledTimes(1);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toBe('Theme preference could not be loaded.');
      done();
    }, 0);
  });
});

describe('saveThemePref', () => {
  // Two tests below swap document.querySelector for a #statusText stub. The
  // jest config sets neither restoreMocks nor resetMocks, and clearAllMocks
  // keeps implementations, so without this the stub answered every later
  // test in the file and turned one regression into several red tests.
  let previousQuerySelector;

  beforeAll(() => {
    previousQuerySelector = document.querySelector.getMockImplementation();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    chrome.runtime.lastError = null;
  });

  afterEach(() => {
    document.querySelector.mockImplementation(previousQuerySelector);
  });

  test('async write failure falls back to localStorage', (done) => {
    chrome.storage.local.set.mockImplementation((_data, cb) => {
      chrome.runtime.lastError = { message: 'Storage quota exceeded' };
      cb();
      chrome.runtime.lastError = null;
    });
    np.saveThemePref('dark');
    setTimeout(() => {
      expect(localStorage.setItem).toHaveBeenCalledWith('networkPlus.theme', 'dark');
      done();
    }, 0);
  });

  test('fallback success: localStorage receives value when extension storage fails async', (done) => {
    chrome.storage.local.set.mockImplementation((_data, cb) => {
      chrome.runtime.lastError = { message: 'Storage unavailable' };
      cb();
      chrome.runtime.lastError = null;
    });
    np.saveThemePref('light');
    setTimeout(() => {
      expect(localStorage.setItem).toHaveBeenCalledWith('networkPlus.theme', 'light');
      done();
    }, 0);
  });

  test('total persistence failure surfaces status warning, does not throw', (done) => {
    chrome.storage.local.set.mockImplementation((_data, cb) => {
      chrome.runtime.lastError = { message: 'Storage unavailable' };
      cb();
      chrome.runtime.lastError = null;
    });
    localStorage.setItem.mockImplementation(() => {
      throw new Error('localStorage full');
    });
    const statusEl = { textContent: '' };
    document.querySelector.mockImplementation((sel) =>
      sel === '#statusText'
        ? statusEl
        : { textContent: '', style: {}, appendChild: jest.fn(), setAttribute: jest.fn(), removeAttribute: jest.fn() }
    );
    np.saveThemePref('dark');
    setTimeout(() => {
      expect(statusEl.textContent).toBe('Theme preference could not be saved.');
      done();
    }, 0);
  });

  test('does not call localStorage when extension storage succeeds', (done) => {
    chrome.storage.local.set.mockImplementation((_data, cb) => {
      cb();
    });
    np.saveThemePref('dark');
    setTimeout(() => {
      expect(localStorage.setItem).not.toHaveBeenCalled();
      done();
    }, 0);
  });

  test('at-most-once guard: sync throw after successful callback does not write to localStorage', (done) => {
    // Simulate both the async success callback AND a sync throw; localStorage must not be written
    chrome.storage.local.set.mockImplementation((_data, cb) => {
      cb();
      throw new Error('also throws after callback');
    });
    np.saveThemePref('dark');
    setTimeout(() => {
      expect(localStorage.setItem).not.toHaveBeenCalled();
      done();
    }, 0);
  });

  test('does not expose raw error message in status warning', (done) => {
    chrome.storage.local.set.mockImplementation((_data, cb) => {
      chrome.runtime.lastError = { message: 'Internal extension error with sensitive details' };
      cb();
      chrome.runtime.lastError = null;
    });
    localStorage.setItem.mockImplementation(() => {
      throw new Error('localStorage full');
    });
    const statusEl = { textContent: '' };
    document.querySelector.mockImplementation((sel) =>
      sel === '#statusText'
        ? statusEl
        : { textContent: '', style: {}, appendChild: jest.fn(), setAttribute: jest.fn(), removeAttribute: jest.fn() }
    );
    np.saveThemePref('dark');
    setTimeout(() => {
      expect(statusEl.textContent).not.toContain('Internal extension error');
      expect(statusEl.textContent).not.toContain('sensitive details');
      expect(statusEl.textContent).toBe('Theme preference could not be saved.');
      done();
    }, 0);
  });

  test('duplicate failing storage callbacks attempt localStorage fallback only once', (done) => {
    chrome.storage.local.set.mockImplementation((_data, cb) => {
      chrome.runtime.lastError = { message: 'Storage unavailable' };
      cb();
      cb();
      chrome.runtime.lastError = null;
    });
    np.saveThemePref('dark');
    setTimeout(() => {
      expect(localStorage.setItem).toHaveBeenCalledTimes(1);
      done();
    }, 0);
  });
});

describe('loadLangPref / saveLangPref', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    chrome.runtime.lastError = null;
  });

  test('reads value from extension storage when no error', (done) => {
    chrome.storage.local.get.mockImplementation((_keys, cb) => {
      cb({ 'networkPlus.lang': 'ja' });
    });
    np.loadLangPref((lang) => {
      expect(lang).toBe('ja');
      done();
    });
  });

  test('first-run default is system without warning', (done) => {
    chrome.storage.local.get.mockImplementation((_keys, cb) => {
      cb({});
    });
    localStorage.getItem.mockReturnValue(null);
    np.loadLangPref((lang, warn) => {
      expect(lang).toBe('system');
      expect(warn).toBeUndefined();
      done();
    });
  });

  test('async read failure falls back to localStorage value', (done) => {
    chrome.storage.local.get.mockImplementation((_keys, cb) => {
      chrome.runtime.lastError = { message: 'Storage unavailable' };
      cb({});
      chrome.runtime.lastError = null;
    });
    localStorage.getItem.mockReturnValue('ja');
    np.loadLangPref((lang) => {
      expect(lang).toBe('ja');
      done();
    });
  });

  test('total read failure returns system with a load warning', (done) => {
    chrome.storage.local.get.mockImplementation((_keys, cb) => {
      chrome.runtime.lastError = { message: 'Storage unavailable' };
      cb({});
      chrome.runtime.lastError = null;
    });
    localStorage.getItem.mockImplementation(() => {
      throw new Error('localStorage unavailable');
    });
    np.loadLangPref((lang, warn) => {
      expect(lang).toBe('system');
      expect(warn).toBe('Language preference could not be loaded.');
      done();
    });
  });

  test('save prefers extension storage and skips localStorage on success', (done) => {
    chrome.storage.local.set.mockImplementation((_data, cb) => cb());
    np.saveLangPref('ja');
    setTimeout(() => {
      expect(chrome.storage.local.set).toHaveBeenCalledWith({ 'networkPlus.lang': 'ja' }, expect.any(Function));
      expect(localStorage.setItem).not.toHaveBeenCalled();
      done();
    }, 0);
  });

  test('async write failure falls back to localStorage', (done) => {
    chrome.storage.local.set.mockImplementation((_data, cb) => {
      chrome.runtime.lastError = { message: 'Storage unavailable' };
      cb();
      chrome.runtime.lastError = null;
    });
    np.saveLangPref('en');
    setTimeout(() => {
      expect(localStorage.setItem).toHaveBeenCalledWith('networkPlus.lang', 'en');
      done();
    }, 0);
  });
});

describe('resolveLanguage', () => {
  const originalNavigator = global.navigator;
  afterEach(() => {
    global.navigator = originalNavigator;
  });

  test('explicit choices pass through untouched', () => {
    expect(np.resolveLanguage('ja')).toBe('ja');
    expect(np.resolveLanguage('en')).toBe('en');
  });

  test('system resolves to ja for Japanese browser locales', () => {
    global.navigator = { language: 'ja' };
    expect(np.resolveLanguage('system')).toBe('ja');
    global.navigator = { language: 'ja-JP' };
    expect(np.resolveLanguage('system')).toBe('ja');
  });

  test('system resolves to en for every other locale, including lookalikes', () => {
    global.navigator = { language: 'en-US' };
    expect(np.resolveLanguage('system')).toBe('en');
    // "jam" must not match the ja prefix test.
    global.navigator = { language: 'jam' };
    expect(np.resolveLanguage('system')).toBe('en');
  });

  test('system falls back to the languages list, then to en without a navigator', () => {
    global.navigator = { language: '', languages: ['ja-JP', 'en-US'] };
    expect(np.resolveLanguage('system')).toBe('ja');
    global.navigator = undefined;
    expect(np.resolveLanguage('system')).toBe('en');
  });

  test('junk preferences behave like system', () => {
    global.navigator = { language: 'en-US' };
    expect(np.resolveLanguage('klingon')).toBe('en');
  });
});

describe('uiText and display-time reason localization', () => {
  afterEach(() => {
    np.applyLanguage('en');
  });

  test('uiText follows the active language and falls back safely', () => {
    np.applyLanguage('en');
    expect(np.uiText('emptyCapturePausedTitle')).toBe('Recording is paused.');
    expect(np.uiText('timingEvidenceLimitation')).toBe(np.TIMING_EVIDENCE_LIMITATION);
    np.applyLanguage('ja');
    expect(np.uiText('emptyCapturePausedTitle')).toBe('記録は一時停止中です。');
    // An unknown key degrades to empty text instead of throwing.
    expect(np.uiText('noSuchKey')).toBe('');
  });

  // The details header, URL breakdown, and clamp toggle compose their labels
  // at render time; every one of them must have a Japanese frame.
  test('details header and kv value strings translate', () => {
    np.applyLanguage('en');
    expect(np.uiText('detailsEmptyTitle')).toBe('Select a request...');
    expect(np.uiText('titleDetailsCopyUrl')).toBe('Copy sanitized URL');
    expect(np.uiText('detailsQueryCount')).toBe('{count} query parameters');
    expect(np.uiText('urlBreakdownOpenQuery')).toBe('?{count} params — open Query');
    expect(np.uiText('urlBreakdownShowFull')).toBe('Show full URL');
    expect(np.uiText('kvShowAll')).toBe('Show all ({count} chars)');
    expect(np.uiText('timingNoPhasesReported')).toBe('No timing phases were reported for this request.');
    expect(np.uiText('bodyPreviewHeading')).toBe('Response preview');
    expect(np.uiText('detailsTimingPhaseSum')).toBe('Reported phases');
    expect(np.uiText('cookieExpiresLiteral')).toBe('Expires: {value}');
    np.applyLanguage('ja');
    expect(np.uiText('timingNoPhasesReported')).toBe('このリクエストではタイミングフェーズが報告されていません。');
    expect(np.uiText('bodyPreviewHeading')).toBe('レスポンスプレビュー');
    expect(np.uiText('detailsTimingOverview')).toBe('タイミング概要');
    // A wire token, so it reads the same in both languages, like Max-Age.
    expect(np.uiText('cookieExpiresLiteral')).toBe('Expires: {value}');
    expect(np.uiText('detailsEmptyTitle')).toBe('リクエストを選択してください...');
    expect(np.uiText('titleDetailsCopyUrl')).toBe('サニタイズ済み URL をコピー');
    expect(np.uiText('detailsQueryCount')).toBe('クエリパラメーター {count} 件');
    expect(np.uiText('detailsQueryCountOne')).toBe('クエリパラメーター 1 件');
    expect(np.uiText('urlBreakdownOpenQuery')).toBe('?{count} 件のパラメーター — Query を開く');
    expect(np.uiText('urlBreakdownOpenQueryOne')).toBe('?1 件のパラメーター — Query を開く');
    expect(np.uiText('urlBreakdownShowFull')).toBe('完全な URL を表示');
    expect(np.uiText('urlBreakdownHideFull')).toBe('完全な URL を隠す');
    expect(np.uiText('kvShowAll')).toBe('すべて表示（{count} 文字）');
    expect(np.uiText('kvShowLess')).toBe('折りたたむ');
  });

  test('fixed body reasons translate at display time; stored rows stay English', () => {
    np.applyLanguage('ja');
    const translated = np.localizeBodyReason(np.NAVIGATION_BODY_UNAVAILABLE_REASON);
    expect(translated).toBe('検査中のページが移動したため、このレスポンスボディは取得できませんでした。');
    expect(np.localizeBodyReason(np.BODY_EVICTED_REASON)).toContain('キャッシュ');
    // Free-form reasons (error messages, HAR-composed text) pass through.
    expect(np.localizeBodyReason('custom failure text')).toBe('custom failure text');
    // The stored canonical constant itself never changes.
    expect(np.NAVIGATION_BODY_UNAVAILABLE_REASON).toBe(
      'The inspected page navigated away before this response body was retrieved.',
    );
  });

  test('known disconnected response errors localize without changing canonical rows or exports', () => {
    const cause = 'The DevTools session is disconnected, so response content cannot be retrieved.';
    const reason = 'Failed to retrieve response content for request 5: ' + cause;
    const row = { type: 'text/plain', size: 20, responseContentState: 'error', responseContentReason: reason };
    const canonicalContent = np.buildHarResponseContent(row);
    np.applyLanguage('ja');
    expect(np.localizeBodyReason(reason)).toBe(
      'リクエスト 5 のレスポンス内容を取得できませんでした：DevTools セッションの接続が切れているため、レスポンス内容を取得できません。',
    );
    expect(np.localizeBodyReason(cause)).toBe(
      'DevTools セッションの接続が切れているため、レスポンス内容を取得できません。',
    );
    expect(row.responseContentReason).toBe(reason);
    expect(np.buildHarResponseContent(row)).toEqual(canonicalContent);
    const unknown = 'Failed to retrieve response content for request 5: unknown browser detail';
    expect(np.localizeBodyReason(unknown)).toBe(unknown);
    np.applyLanguage('en');
    expect(np.localizeBodyReason(reason)).toBe(reason);
  });

  test('localizeBodyReason is the identity in English', () => {
    np.applyLanguage('en');
    expect(np.localizeBodyReason(np.BODY_RETRIEVAL_FAILED_REASON)).toBe(
      np.BODY_RETRIEVAL_FAILED_REASON,
    );
    expect(np.localizeBodyReason(np.BODY_UNAVAILABLE_REASON)).toBe(np.BODY_UNAVAILABLE_REASON);
    expect(np.localizeBodyReason(np.IMPORT_BODY_MISSING_REASON)).toBe(
      np.IMPORT_BODY_MISSING_REASON,
    );
  });

  test('the timing evidence limitation localizes only its known constant', () => {
    np.applyLanguage('ja');
    expect(np.localizeTimingLimitation(np.TIMING_EVIDENCE_LIMITATION)).toContain('パケットロス');
    expect(np.localizeTimingLimitation('other note')).toBe('other note');
    np.applyLanguage('en');
    expect(np.localizeTimingLimitation(np.TIMING_EVIDENCE_LIMITATION)).toBe(
      np.TIMING_EVIDENCE_LIMITATION,
    );
  });
});

describe('custom header column', () => {
  afterEach(() => {
    np.saveCustomHeaderColumnName('');
  });

  test('binds to a named header with response precedence, case-insensitively', () => {
    np.saveCustomHeaderColumnName('X-Request-Id');
    const row = {
      requestHeaders: [{ name: 'x-request-id', value: 'from-request' }],
      responseHeaders: [{ name: 'X-REQUEST-ID', value: 'from-response' }],
    };
    expect(np.getRowHeaderColumnValue(row)).toBe('from-response');
    expect(np.getRowHeaderColumnValue({ requestHeaders: [{ name: 'x-request-id', value: 'only-request' }] })).toBe(
      'only-request',
    );
    expect(np.getRowHeaderColumnValue({})).toBe('');
  });

  test('an empty name yields empty values and clears persistence', () => {
    np.saveCustomHeaderColumnName('  ');
    expect(np.getRowHeaderColumnValue({ responseHeaders: [{ name: 'a', value: 'b' }] })).toBe('');
    expect(localStorage.removeItem).toHaveBeenCalledWith('networkPlus.customHeaderColumn.v1');
  });

  test('the name persists and reloads through localStorage', () => {
    np.saveCustomHeaderColumnName('X-Cache');
    expect(localStorage.setItem).toHaveBeenCalledWith('networkPlus.customHeaderColumn.v1', 'X-Cache');
    localStorage.getItem.mockReturnValue(' etag ');
    np.loadCustomHeaderColumnName();
    expect(np.getRowHeaderColumnValue({ responseHeaders: [{ name: 'ETag', value: '"abc"' }] })).toBe('"abc"');
  });
});

describe('computeDomainSummary', () => {
  test('aggregates count, bytes, and 4xx/5xx errors per domain', () => {
    const rows = [
      { domain: 'api.example.test', size: 100, status: 200 },
      { domain: 'api.example.test', size: 50, status: 404 },
      { domain: 'cdn.example.test', size: 2048, status: 304 },
      { domain: 'api.example.test', size: 'not-a-number', status: 503 },
    ];
    expect(np.computeDomainSummary(rows)).toEqual([
      { domain: 'api.example.test', count: 3, totalBytes: 150, errorCount: 2 },
      { domain: 'cdn.example.test', count: 1, totalBytes: 2048, errorCount: 0 },
    ]);
  });

  test('orders by count descending, then domain ascending, keeping a no-host bucket', () => {
    const rows = [
      { domain: 'b.test', size: 1, status: 200 },
      { domain: 'a.test', size: 1, status: 200 },
      { domain: '', size: 1, status: 200 },
      { domain: 'a.test', size: 1, status: 200 },
    ];
    expect(np.computeDomainSummary(rows).map((entry) => entry.domain)).toEqual([
      'a.test',
      '',
      'b.test',
    ]);
  });

  test('tolerates junk input without throwing', () => {
    expect(np.computeDomainSummary(null)).toEqual([]);
    expect(np.computeDomainSummary('rows')).toEqual([]);
    expect(np.computeDomainSummary([null, 42, {}])).toEqual([
      { domain: '', count: 3, totalBytes: 0, errorCount: 0 },
    ]);
  });
});

describe('domain summary preference', () => {
  test('defaults hidden, round-trips the shown flag, and clears on hide', () => {
    localStorage.getItem.mockReturnValueOnce(null);
    expect(np.loadDomainSummaryPref()).toBe(false);
    localStorage.getItem.mockReturnValueOnce('yes');
    expect(np.loadDomainSummaryPref()).toBe(false);
    localStorage.getItem.mockReturnValueOnce('1');
    expect(np.loadDomainSummaryPref()).toBe(true);
    np.saveDomainSummaryPref(true);
    expect(localStorage.setItem).toHaveBeenCalledWith('networkPlus.domainSummary.v1', '1');
    np.saveDomainSummaryPref(false);
    expect(localStorage.removeItem).toHaveBeenCalledWith('networkPlus.domainSummary.v1');
  });

  test('a throwing localStorage degrades to hidden without throwing', () => {
    localStorage.getItem.mockImplementationOnce(() => {
      throw new Error('denied');
    });
    expect(np.loadDomainSummaryPref()).toBe(false);
    localStorage.setItem.mockImplementationOnce(() => {
      throw new Error('denied');
    });
    expect(() => np.saveDomainSummaryPref(true)).not.toThrow();
  });
});

describe('details pane width preference', () => {
  test('round-trips a rounded px width and rejects anything below the 400px floor', () => {
    expect(np.DETAILS_WIDTH_KEY).toBe('networkPlus.detailsWidth.v1');
    localStorage.getItem.mockReturnValueOnce(null);
    expect(np.loadDetailsWidthPref()).toBeNull();
    localStorage.getItem.mockReturnValueOnce('wide');
    expect(np.loadDetailsWidthPref()).toBeNull();
    localStorage.getItem.mockReturnValueOnce('399');
    expect(np.loadDetailsWidthPref()).toBeNull();
    localStorage.getItem.mockReturnValueOnce('400');
    expect(np.loadDetailsWidthPref()).toBe(400);
    localStorage.getItem.mockReturnValueOnce('612.4');
    expect(np.loadDetailsWidthPref()).toBe(612);
    np.saveDetailsWidthPref(537.6);
    expect(localStorage.setItem).toHaveBeenCalledWith('networkPlus.detailsWidth.v1', '538');
  });

  test('a throwing localStorage degrades to the stylesheet default without throwing', () => {
    localStorage.getItem.mockImplementationOnce(() => {
      throw new Error('denied');
    });
    expect(np.loadDetailsWidthPref()).toBeNull();
    localStorage.setItem.mockImplementationOnce(() => {
      throw new Error('denied');
    });
    expect(() => np.saveDetailsWidthPref(500)).not.toThrow();
  });
});

describe('stacked split preference', () => {
  test('round-trips the list share as a whole percent and ignores anything outside 1 to 99', () => {
    expect(np.STACKED_SPLIT_KEY).toBe('networkPlus.stackedSplit.v1');
    localStorage.getItem.mockReturnValueOnce(null);
    expect(np.loadStackedSplitPref()).toBeNull();
    localStorage.getItem.mockReturnValueOnce('');
    expect(np.loadStackedSplitPref()).toBeNull();
    localStorage.getItem.mockReturnValueOnce('tall');
    expect(np.loadStackedSplitPref()).toBeNull();
    localStorage.getItem.mockReturnValueOnce('0');
    expect(np.loadStackedSplitPref()).toBeNull();
    localStorage.getItem.mockReturnValueOnce('100');
    expect(np.loadStackedSplitPref()).toBeNull();
    localStorage.getItem.mockReturnValueOnce('-5');
    expect(np.loadStackedSplitPref()).toBeNull();
    localStorage.getItem.mockReturnValueOnce('NaN');
    expect(np.loadStackedSplitPref()).toBeNull();
    // Rounding comes first, so a share that rounds to 0 or 100 is never used.
    localStorage.getItem.mockReturnValueOnce('0.4');
    expect(np.loadStackedSplitPref()).toBeNull();
    localStorage.getItem.mockReturnValueOnce('99.6');
    expect(np.loadStackedSplitPref()).toBeNull();
    localStorage.getItem.mockReturnValueOnce('0.6');
    expect(np.loadStackedSplitPref()).toBe(1);
    localStorage.getItem.mockReturnValueOnce('51.4');
    expect(np.loadStackedSplitPref()).toBe(51);
    localStorage.getItem.mockReturnValueOnce('95');
    expect(np.loadStackedSplitPref()).toBe(95);
    np.saveStackedSplitPref(47.6);
    expect(localStorage.setItem).toHaveBeenCalledWith('networkPlus.stackedSplit.v1', '48');
  });

  test('a throwing localStorage degrades to the stylesheet default without throwing', () => {
    localStorage.getItem.mockImplementationOnce(() => {
      throw new Error('denied');
    });
    expect(np.loadStackedSplitPref()).toBeNull();
    localStorage.setItem.mockImplementationOnce(() => {
      throw new Error('denied');
    });
    expect(() => np.saveStackedSplitPref(45)).not.toThrow();
  });
});

describe('inspector split preference', () => {
  test('normalizes the percent and the collapsed half from an allow-list', () => {
    expect(np.INSPECTOR_SPLIT_KEY).toBe('networkPlus.inspectorSplit.v1');
    expect(np.normalizeInspectorSplitPref(null)).toEqual({ percent: null, collapsed: null });
    expect(np.normalizeInspectorSplitPref({ percent: 40.4, collapsed: 'request' })).toEqual({
      percent: 40,
      collapsed: 'request',
    });
    expect(np.normalizeInspectorSplitPref({ percent: '65', collapsed: 'response' })).toEqual({
      percent: 65,
      collapsed: 'response',
    });
    // Nothing may leave one pane without room, and only the two halves exist.
    expect(np.normalizeInspectorSplitPref({ percent: 0, collapsed: 'both' })).toEqual({ percent: null, collapsed: null });
    expect(np.normalizeInspectorSplitPref({ percent: 100, collapsed: 1 })).toEqual({ percent: null, collapsed: null });
    expect(np.normalizeInspectorSplitPref({ percent: 'wide' })).toEqual({ percent: null, collapsed: null });
  });

  test('round-trips through localStorage as JSON and degrades to the default', () => {
    localStorage.getItem.mockReturnValueOnce(null);
    expect(np.loadInspectorSplitPref()).toEqual({ percent: null, collapsed: null });
    localStorage.getItem.mockReturnValueOnce('{"percent":35,"collapsed":"response"}');
    expect(np.loadInspectorSplitPref()).toEqual({ percent: 35, collapsed: 'response' });
    localStorage.getItem.mockReturnValueOnce('not json');
    expect(np.loadInspectorSplitPref()).toEqual({ percent: null, collapsed: null });
    np.saveInspectorSplitPref({ percent: 72.6, collapsed: 'request', extra: true });
    expect(localStorage.setItem).toHaveBeenCalledWith(
      'networkPlus.inspectorSplit.v1',
      '{"percent":73,"collapsed":"request"}',
    );
    localStorage.getItem.mockImplementationOnce(() => {
      throw new Error('denied');
    });
    expect(np.loadInspectorSplitPref()).toEqual({ percent: null, collapsed: null });
    localStorage.setItem.mockImplementationOnce(() => {
      throw new Error('denied');
    });
    expect(() => np.saveInspectorSplitPref({ percent: 50, collapsed: null })).not.toThrow();
  });

  test('collapsing a half re-expands the other and clicking it again expands it', () => {
    expect(np.planInspectorCollapse(null, 'request')).toBe('request');
    expect(np.planInspectorCollapse('request', 'request')).toBeNull();
    // Both collapsed is not allowed: the second click hands the space over.
    expect(np.planInspectorCollapse('request', 'response')).toBe('response');
    expect(np.planInspectorCollapse('response', 'request')).toBe('request');
    expect(np.planInspectorCollapse('response', 'sidebar')).toBe('response');
    expect(np.planInspectorCollapse(undefined, 'sidebar')).toBeNull();
  });

  test('the short-pane column clears the inline heights and the tall pane gets them back', () => {
    const plan = (state) => np.planInspectorSplitApplication(state);
    // In the column the stylesheet owns both heights, so an inline px height
    // must go — it out-ranks the container block's height:auto and paints the
    // request half straight through the response section.
    expect(plan({ columnMode: true, wasColumnMode: false, collapsedHalf: null, hasInlineHeight: true })).toBe('clear');
    expect(plan({ columnMode: true, wasColumnMode: true, collapsedHalf: null, hasInlineHeight: false })).toBe('clear');
    // The column wins over both of the split's own cases.
    expect(plan({ columnMode: true, wasColumnMode: false, collapsedHalf: 'request', hasInlineHeight: true })).toBe('clear');
    // Tall again: the percent the column had to drop goes back on, collapsed
    // half included — restoring is what knows the collapsed case.
    expect(plan({ columnMode: false, wasColumnMode: true, collapsedHalf: null, hasInlineHeight: false })).toBe('restore');
    expect(plan({ columnMode: false, wasColumnMode: true, collapsedHalf: 'response', hasInlineHeight: false })).toBe('restore');
    // Unchanged split behaviour: a collapsed half hands its height to flex, a
    // dragged one is re-fitted, and an untouched 50/50 is left alone.
    expect(plan({ columnMode: false, wasColumnMode: false, collapsedHalf: 'request', hasInlineHeight: true })).toBe('clear');
    expect(plan({ columnMode: false, wasColumnMode: false, collapsedHalf: null, hasInlineHeight: true })).toBe('rescale');
    expect(plan({ columnMode: false, wasColumnMode: false, collapsedHalf: null, hasInlineHeight: false })).toBe('none');
  });
});

describe('row state classes', () => {
  test('each state carries its own look and the current hit adds its ring class', () => {
    expect(np.planRowStateClasses({})).toEqual([]);
    expect(np.planRowStateClasses({ primary: true })).toEqual(['selected']);
    expect(np.planRowStateClasses({ multi: true })).toEqual(['multi-selected']);
    expect(np.planRowStateClasses({ highlightColor: 'hl-green' })).toEqual(['highlighted-row', 'hl-green']);
    expect(np.planRowStateClasses({ searchColorIdx: 2 })).toEqual(['search-match-row', 'search-row-2']);
    expect(np.planRowStateClasses({ searchColorIdx: 0, searchCurrent: true })).toEqual([
      'search-match-row',
      'search-row-0',
      'search-match-current',
    ]);
    // The current hit is normally also the primary selection.
    expect(
      np.planRowStateClasses({ primary: true, multi: true, highlightColor: 'hl-red', searchColorIdx: 4, searchCurrent: true }),
    ).toEqual(['selected', 'multi-selected', 'highlighted-row', 'hl-red', 'search-match-row', 'search-row-4', 'search-match-current']);
    // Without a search colour there is no hit, so there is no current hit either.
    expect(np.planRowStateClasses({ searchColorIdx: null, searchCurrent: true })).toEqual([]);
  });

  const stampedStateClasses = (row, rowState) =>
    np
      .createTableRow(row, jest.fn(), false, rowState)
      .classList.add.mock.calls.flat()
      .filter((className) => /^(selected|multi-selected|highlighted-row|hl-|search-)/.test(className));

  test('createTableRow stamps the planned classes on the row', () => {
    expect(stampedStateClasses({ id: 'plain', method: 'GET' })).toEqual([]);
  });

  test('createTableRow stamps selected, highlighted and search-hit rows with their real classes', () => {
    // The negative case alone would still pass with planRowStateClasses
    // unwired, so seed the row state each look depends on through
    // createTableRow's own seam and read the row back.
    const primary = { id: 'primary', method: 'GET' };
    const highlighted = { id: 'highlighted', method: 'GET' };
    const currentHit = { id: 'current-hit', method: 'GET' };
    const plainHit = { id: 'plain-hit', method: 'GET' };
    const seeded = {
      selectedRow: primary,
      selectedRows: new Set([primary, highlighted]),
      highlightedRows: new Map([[highlighted, 'hl-green']]),
      search: {
        keywords: [{ query: 'a', colorIdx: 2 }],
        rowColors: new Map([
          [currentHit, new Set([2])],
          [plainHit, new Set([2])],
        ]),
        rowKeywords: new Map([
          [currentHit, new Set([0])],
          [plainHit, new Set([0])],
        ]),
        matches: [currentHit, plainHit],
        currentIndex: 0,
      },
    };
    expect(stampedStateClasses(primary, seeded)).toEqual(['selected', 'multi-selected']);
    expect(stampedStateClasses(highlighted, seeded)).toEqual(['multi-selected', 'highlighted-row', 'hl-green']);
    expect(stampedStateClasses(currentHit, seeded)).toEqual([
      'search-match-row',
      'search-row-2',
      'search-match-current',
    ]);
    // Same hit colour, but not the one the navigation is sitting on.
    expect(stampedStateClasses(plainHit, seeded)).toEqual(['search-match-row', 'search-row-2']);
    // Selected and the current hit at once: both looks land together.
    const selectedHit = { ...seeded, selectedRow: currentHit, selectedRows: new Set() };
    expect(stampedStateClasses(currentHit, selectedHit)).toEqual([
      'selected',
      'search-match-row',
      'search-row-2',
      'search-match-current',
    ]);
    // Omitting the seam falls back to the live module state, which stamps nothing.
    expect(stampedStateClasses({ id: 'plain', method: 'GET' })).toEqual([]);
  });
});

describe('method class tokens', () => {
  test('only an allow-listed method becomes a class token', () => {
    for (const method of ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS', 'WS', 'SSE']) {
      expect([method, np.methodClassToken(method)]).toEqual([method, 'method-' + method]);
      expect([method, np.methodClassToken(method.toLowerCase())]).toEqual([method, 'method-' + method]);
    }
    // A method carrying a space would otherwise split into two class tokens,
    // and one carrying a quote would break out of the attribute it lands in.
    expect(np.methodClassToken('GET selected')).toBe('');
    expect(np.methodClassToken('GET evil-row-class')).toBe('');
    expect(np.methodClassToken('GET"')).toBe('');
    expect(np.methodClassToken('"GET"')).toBe('');
    expect(np.methodClassToken('GET" onload="x')).toBe('');
    expect(np.methodClassToken('PROPFIND')).toBe('');
    expect(np.methodClassToken('')).toBe('');
    expect(np.methodClassToken(null)).toBe('');
    expect(np.methodClassToken(undefined)).toBe('');
  });
});

describe('column layout reset', () => {
  test('restores both timing columns after manual hiding without changing their order', () => {
    const columns = np.DEFAULT_COLUMNS.map((column) => ({ ...column }));
    const clientStart = columns.find((column) => column.id === 'clientStart');
    const serverDone = columns.find((column) => column.id === 'serverDone');
    expect([clientStart.visible, serverDone.visible]).toEqual([true, true]);
    clientStart.visible = false;
    serverDone.visible = false;
    clientStart.width = 120;
    serverDone.width = 140;
    const order = columns.map((column) => column.id);

    np.applyDefaultColumnLayout(columns, np.DEFAULT_COLUMNS);

    expect(columns.map((column) => column.id)).toEqual(order);
    expect([clientStart.visible, clientStart.width, serverDone.visible, serverDone.width]).toEqual([
      true, 104, true, 104,
    ]);
  });

  test('restores the default visibility and widths while keeping order and labels', () => {
    const columns = [
      { id: 'path', label: 'Path', width: 300, visible: false },
      { id: 'customHeader', label: 'x-request-id', width: 90, visible: true },
      { id: 'match', label: 'Match', width: 64, visible: true },
      { id: 'legacy', label: 'Legacy', width: 50, visible: true },
    ];
    const result = np.applyDefaultColumnLayout(columns, [
      { id: 'match', label: 'Match', width: 36, visible: true },
      { id: 'path', label: 'Path', width: 260, visible: true },
      { id: 'customHeader', label: 'Header', width: 160, visible: false },
    ]);
    expect(result).toBe(columns);
    expect(columns).toEqual([
      { id: 'path', label: 'Path', width: 260, visible: true },
      { id: 'customHeader', label: 'x-request-id', width: 160, visible: false },
      { id: 'match', label: 'Match', width: 36, visible: true },
      { id: 'legacy', label: 'Legacy', width: 50, visible: true },
    ]);
  });
});

describe('details reopen status', () => {
  const closedTexts = ['Request details closed. Select a request to reopen.', '閉じました'];

  test('replaces only the closed notice, and only with what it displaced', () => {
    expect(np.planDetailsReopenStatus(closedTexts[0], closedTexts, 'Local sample capture: 3 requests.')).toBe(
      'Local sample capture: 3 requests.',
    );
    expect(np.planDetailsReopenStatus(closedTexts[1], closedTexts, '')).toBe('');
    expect(np.planDetailsReopenStatus(closedTexts[0], closedTexts, undefined)).toBe('');
    // Any other message (a copy result, a filter summary) stays untouched.
    expect(np.planDetailsReopenStatus('Copied sanitized URL', closedTexts, 'older')).toBeNull();
    expect(np.planDetailsReopenStatus(closedTexts[0], null, 'older')).toBeNull();
  });

  test('the reopened bar names the newly selected request, not the displaced message', () => {
    expect(
      np.planRowSelectionStatus({
        method: 'GET',
        url: 'https://api.example.test/v1/items/0?page=2',
        status: 200,
        statusText: 'OK',
      }),
    ).toBe('GET · api.example.test · 200 OK');
    // A status without its reason phrase, and a pending row with no status.
    expect(np.planRowSelectionStatus({ method: 'POST', url: 'https://api.example.test/graphql', status: 503 })).toBe(
      'POST · api.example.test · 503',
    );
    expect(np.planRowSelectionStatus({ method: 'POST', url: 'https://api.example.test/graphql', status: 0 })).toBe(
      'POST · api.example.test',
    );
    // An opaque scheme keeps the scheme as its host; an empty row says nothing.
    expect(np.planRowSelectionStatus({ method: 'GET', url: 'data:text/plain,hi' })).toBe('GET · data:');
    expect(np.planRowSelectionStatus({})).toBe('');
    expect(np.planRowSelectionStatus(null)).toBe('');
    np.applyLanguage('en');
    expect(np.uiTextFormat('statusRowSelected', { request: 'GET · api.example.test · 200 OK' })).toBe(
      'Selected GET · api.example.test · 200 OK.',
    );
    np.applyLanguage('ja');
    expect(np.uiTextFormat('statusRowSelected', { request: 'GET · api.example.test · 200 OK' })).toBe(
      'GET · api.example.test · 200 OK を選択しました。',
    );
    np.applyLanguage('en');
  });

  test('the notice, the collapse strings, and the menu labels translate', () => {
    np.applyLanguage('en');
    expect(np.uiText('statusDetailsClosed')).toBe('Request details closed. Select a request to reopen.');
    expect(np.uiText('inspectorEmptyHint')).toBe('Select a request to inspect it — click a row, ↑↓ to move, Enter to open');
    expect([np.uiText('inspectorHalfRequest'), np.uiText('inspectorHalfResponse')]).toEqual(['Request', 'Response']);
    expect(np.uiTextFormat('inspectorCollapseHalfTitle', { half: np.uiText('inspectorHalfRequest') })).toBe(
      'Collapse the Request inspector to its tabs',
    );
    expect(np.uiTextFormat('inspectorHalfCollapsedValue', { half: np.uiText('inspectorHalfResponse') })).toBe(
      'Response inspector collapsed',
    );
    expect(np.uiText('columnsSavedView')).toBe('Saved view');
    expect(np.uiText('menuCopySanitized')).toBe('Copy sanitized');
    np.applyLanguage('ja');
    expect(np.uiText('statusDetailsClosed')).toBe('リクエスト詳細を閉じました。リクエストを選択すると再び開きます。');
    expect(np.uiText('inspectorEmptyHint')).toBe(
      'リクエストを選択すると内容を確認できます — 行をクリック、↑↓ で移動、Enter で開く',
    );
    // The half name translates with the sentence it sits in: an English noun
    // inside a Japanese tooltip was the bug.
    expect([np.uiText('inspectorHalfRequest'), np.uiText('inspectorHalfResponse')]).toEqual([
      'リクエスト',
      'レスポンス',
    ]);
    expect(np.uiTextFormat('inspectorExpandHalfTitle', { half: np.uiText('inspectorHalfRequest') })).toBe(
      'リクエストインスペクターを展開する',
    );
    expect(np.uiTextFormat('inspectorHalfCollapsedStatus', { half: np.uiText('inspectorHalfResponse') })).toBe(
      'レスポンスインスペクターを折りたたみました。仕切りをダブルクリックすると 50/50 に戻ります。',
    );
    expect(np.uiText('inspectorSplitResetStatus')).toBe('リクエストとレスポンスのインスペクターを 50/50 に戻しました。');
    expect([np.uiText('columnsSelectAll'), np.uiText('columnsDeselectAll'), np.uiText('columnsReset')]).toEqual([
      'すべて選択',
      'すべて解除',
      'リセット',
    ]);
    expect([np.uiText('columnsGroupIdentity'), np.uiText('columnsGroupTiming'), np.uiText('columnsGroupPayload')]).toEqual([
      '識別',
      'タイミング',
      'ペイロード',
    ]);
    expect(np.uiText('columnsSavedView')).toBe('保存したビュー');
    expect(np.uiText('menuCopySanitized')).toBe('サニタイズ済みをコピー');
    np.applyLanguage('en');
  });

  test('every row context menu string carries both languages', () => {
    // The mixed-language menu was the bug: one translated toggle among a
    // dozen English siblings. English must stay byte-identical, so the pins
    // below double as the "English users see no change" contract.
    const ENGLISH = {
      menuRequestActions: 'Request actions',
      menuFilter: 'Filter',
      menuSelect: 'Select',
      menuDeselect: 'Deselect',
      menuHighlight: 'Highlight',
      menuHighlightColor: 'Highlight color',
      menuUnhighlight: 'Unhighlight',
      menuClearHighlights: 'Clear All Highlights',
      menuCompare: 'Compare',
      menuCompareTwo: 'Compare 2 selected requests',
      menuCopySanitizedSummary: 'Copy sanitized summary',
      menuCopySanitizedUrl: 'Copy sanitized URL',
      menuCopySanitizedCurl: 'Copy sanitized cURL',
      menuCopySanitizedFetch: 'Copy sanitized fetch',
      menuCopySanitizedPowershell: 'Copy sanitized PowerShell',
      menuCopySanitizedMarkdown: 'Copy sanitized Markdown',
      menuCopyFull: 'Copy full (unsanitized)',
      menuResend: 'Resend',
      menuResendUnchanged: 'Resend unchanged',
      menuResendEdit: 'Edit and resend...',
      menuColorYellow: 'Yellow',
      menuColorRed: 'Red',
      menuColorGreen: 'Green',
      menuColorBlue: 'Blue',
      menuColorPurple: 'Purple',
      menuColorOrange: 'Orange',
    };
    const JAPANESE = {
      menuRequestActions: 'リクエストの操作',
      menuFilter: 'フィルター',
      menuSelect: '選択',
      menuDeselect: '選択解除',
      menuHighlight: 'ハイライト',
      menuHighlightColor: 'ハイライトの色',
      menuUnhighlight: 'ハイライト解除',
      menuClearHighlights: 'すべてのハイライトを解除',
      menuCompare: '比較',
      menuCompareTwo: '選択した 2 件のリクエストを比較',
      menuCopySanitizedSummary: 'サニタイズ済みの概要をコピー',
      menuCopySanitizedUrl: 'サニタイズ済み URL をコピー',
      menuCopySanitizedCurl: 'サニタイズ済み cURL をコピー',
      menuCopySanitizedFetch: 'サニタイズ済み fetch をコピー',
      menuCopySanitizedPowershell: 'サニタイズ済み PowerShell をコピー',
      menuCopySanitizedMarkdown: 'サニタイズ済み Markdown をコピー',
      menuCopyFull: 'フル (未サニタイズ) でコピー',
      menuResend: '再送',
      menuResendUnchanged: 'そのまま再送',
      menuResendEdit: '編集して再送...',
      menuColorYellow: '黄',
      menuColorRed: '赤',
      menuColorGreen: '緑',
      menuColorBlue: '青',
      menuColorPurple: '紫',
      menuColorOrange: 'オレンジ',
    };
    np.applyLanguage('en');
    for (const [key, text] of Object.entries(ENGLISH)) expect([key, np.uiText(key)]).toEqual([key, text]);
    expect(np.uiTextFormat('menuFilterOnly', { column: 'Domain', value: 'api.test' })).toBe('Only Domain api.test');
    expect(np.uiTextFormat('menuFilterExclude', { column: 'Path', value: '/v1' })).toBe('Exclude Path /v1');
    expect(np.uiTextFormat('analysisSingleColumnFilter', { column: 'Status' })).toBe('Status filter');
    expect(np.uiTextFormat('menuHighlightRows', { count: 3 })).toBe('Highlight (3 rows)');
    expect(np.uiTextFormat('menuUnhighlightRows', { count: 3 })).toBe('Unhighlight (3)');
    expect(np.uiTextFormat('menuKeepSelected', { count: 2 })).toBe('Keep Selected (2)');
    expect(np.uiTextFormat('menuDeleteSelected', { count: 2 })).toBe('Delete Selected (2)');
    expect(np.uiTextFormat('menuCopySanitizedTable', { count: 4 })).toBe('Copy sanitized Markdown table (4 rows)');
    expect(np.uiTextFormat('menuHighlightColorNamed', { color: np.uiText('menuColorGreen') })).toBe('Highlight Green');
    // The copy-full frames wrap the name of the pane the button sits in.
    // English spaces around the slot; these are byte-identical to what the
    // dialog and the toast have always said.
    const COPY_FULL_FRAMES = ['copyFullTitle', 'copyFullDetail', 'copyFullConfirm', 'statusCopiedFullConfirmed'];
    expect(
      COPY_FULL_FRAMES.map((key) => np.uiTextFormat(key, { label: np.uiText('paneNameResponseBody') })),
    ).toEqual([
      'Copy full response body?',
      'The full response body may include captured credentials or body content.',
      'Copy full response body',
      'Copied full response body after confirmation',
    ]);
    // Capture-derived data (URL paths, domains, cell values, header names)
    // goes through these slots verbatim. String.replace would have read $&,
    // $`, $', $$ and $<name> in a value as replacement patterns.
    for (const value of ['$&', '$`', "$'", '$$', '$<column>', 'a$&b$`c', '$&$&']) {
      expect([value, np.uiTextFormat('menuFilterOnly', { column: 'Path', value })]).toEqual([
        value,
        'Only Path ' + value,
      ]);
      expect([value, np.uiTextFormat('menuFilterExclude', { column: value, value: 'v' })]).toEqual([
        value,
        'Exclude ' + value + ' v',
      ]);
    }
    // The eight full-copy labels are byte-identical to what the menu had.
    const fullCopyKeys = [
      'menuCopyFullSummary',
      'menuCopyFullUrl',
      'menuCopyFullCurl',
      'menuCopyFullFetch',
      'menuCopyFullPowershell',
      'menuCopyFullMarkdown',
      'menuCopyFullRawRequest',
      'menuCopyFullRequestBody',
    ];
    expect(fullCopyKeys.map((key) => np.uiText(key))).toEqual([
      'Copy full request summary',
      'Copy full URL',
      'Copy full cURL',
      'Copy full fetch',
      'Copy full PowerShell',
      'Copy full Markdown',
      'Copy full raw request',
      'Copy full request body',
    ]);
    // The column names the filter sentence interpolates must match the grid's
    // own DEFAULT_COLUMNS labels exactly, so English reads as it always did.
    for (const column of np.DEFAULT_COLUMNS) {
      expect([column.id, np.menuColumnLabel(column.id, '')]).toEqual([column.id, column.label]);
    }
    // syncCustomHeaderColumnLabel renames the custom-header column at runtime
    // to the header it shows, so that configured name — not the dictionary's
    // generic "Header" — is what the sentence must quote, in every language.
    // The binding goes through the same call the Columns menu makes, because
    // "is it configured" is now read from that state rather than guessed from
    // the label text.
    np.saveCustomHeaderColumnName('x-request-id');
    expect(np.menuColumnLabel('customHeader', 'x-request-id')).toBe('x-request-id');
    expect(np.uiTextFormat('menuFilterOnly', { column: np.menuColumnLabel('customHeader', 'x-request-id'), value: 'r-42' })).toBe(
      'Only x-request-id r-42',
    );

    np.applyLanguage('ja');
    for (const [key, text] of Object.entries(JAPANESE)) expect([key, np.uiText(key)]).toEqual([key, text]);
    expect(np.uiTextFormat('menuFilterOnly', { column: np.menuColumnLabel('domain', 'Domain'), value: 'api.test' })).toBe(
      'ドメイン: api.test のみ',
    );
    expect(np.uiTextFormat('menuFilterExclude', { column: np.menuColumnLabel('path', 'Path'), value: '/v1' })).toBe(
      'パス: /v1 を除外',
    );
    expect(np.menuColumnLabel('customHeader', 'x-request-id')).toBe('x-request-id');
    expect(np.uiTextFormat('menuFilterOnly', { column: np.menuColumnLabel('customHeader', 'x-request-id'), value: 'r-42' })).toBe(
      'x-request-id: r-42 のみ',
    );
    // Japanese does not space around an inserted noun. These four frames
    // inherited the ASCII spaces that surrounded the English {label} and
    // rendered "完全版 レスポンスボディ をコピーしますか？".
    const japaneseLabel = np.uiText('paneNameResponseBody');
    expect(japaneseLabel).toBe('レスポンスボディ');
    const japaneseFrames = COPY_FULL_FRAMES.map((key) => np.uiTextFormat(key, { label: japaneseLabel }));
    expect(japaneseFrames).toEqual([
      '完全版レスポンスボディをコピーしますか？',
      '完全版レスポンスボディには、キャプチャされた資格情報やボディの内容が含まれることがあります。',
      '完全版レスポンスボディをコピー',
      '確認のうえ完全版レスポンスボディをコピーしました',
    ]);
    // Stated as the rule, not just as four literals: no space survives on
    // either side of the slot the pane name lands in.
    for (const rendered of japaneseFrames) {
      expect([rendered, / レスポンスボディ|レスポンスボディ /.test(rendered)]).toEqual([rendered, false]);
    }
    // And stated over every frame that composes, not just this one. Each row
    // below mirrors a uiTextFormat call site in panel.js whose slot receives
    // a uiText() result: the frame translates, the noun in it translates, and
    // the English spaces that separated them must not come along. A new
    // composed frame belongs in this table.
    const PANE_NAME_KEYS = [
      'paneNameRequestBody',
      'paneNameRawRequest',
      'paneNameQuery',
      'paneNameRequestHeaders',
      'paneNameRequestCookies',
      'paneNameResponseBody',
      'paneNameRawResponse',
      'paneNameResponseHeaders',
      'paneNameFallback',
    ];
    const INSPECTOR_HALF_KEYS = ['inspectorHalfRequest', 'inspectorHalfResponse'];
    const COLOR_NAME_KEYS = [
      'menuColorYellow',
      'menuColorRed',
      'menuColorGreen',
      'menuColorBlue',
      'menuColorPurple',
      'menuColorOrange',
    ];
    const BODY_STATE_KEYS = ['bodyStateOmitted', 'bodyStateEvicted', 'bodyStateUnavailable', 'bodyStateError'];
    const BODY_REASON_KEYS = [
      'reasonNavigationBodyUnavailable',
      'reasonBodyEvicted',
      'reasonImportNoContent',
      'reasonBodyRetrievalFailed',
      'reasonBodyUnavailable',
    ];
    const PANE_SEARCH_FRAMES = [
      'paneSearchPlaceholder',
      'paneSearchInputLabel',
      'paneSearchPrevLabel',
      'paneSearchNextLabel',
      'paneSearchCloseLabel',
      'paneSearchExpandLabel',
      'paneSearchSourceLabel',
    ];
    // The Body pane's renderer picker names the view each button switches to.
    const BODY_VIEW_KEYS = ['bodyViewTree', 'bodyViewText', 'bodyViewRendered', 'bodyViewSource'];
    const INSPECTOR_HALF_FRAMES = [
      'inspectorCollapseHalfTitle',
      'inspectorExpandHalfTitle',
      'inspectorHalfCollapsedStatus',
      'inspectorHalfCollapsedColumnStatus',
      'inspectorHalfExpandedStatus',
      'inspectorHalfCollapsedValue',
    ];
    // Every column name the filter sentence can quote, taken from the panel's
    // own column list through the same call the menu makes.
    const COLUMN_LABELS = np.DEFAULT_COLUMNS.map((column) => np.menuColumnLabel(column.id, column.label));
    const COMPOSED_JAPANESE_FRAMES = [
      ...COPY_FULL_FRAMES.map((key) => ({ key, slot: 'label', values: PANE_NAME_KEYS })),
      // The toast the same control writes once the copy lands: it names the
      // pane the way the confirmation above it did.
      { key: 'statusCopiedFullUnsanitized', slot: 'label', values: PANE_NAME_KEYS },
      { key: 'menuFilterOnly', slot: 'column', texts: COLUMN_LABELS, others: { value: 'r-42' } },
      { key: 'menuFilterExclude', slot: 'column', texts: COLUMN_LABELS, others: { value: 'r-42' } },
      { key: 'analysisSingleColumnFilter', slot: 'column', texts: COLUMN_LABELS },
      // The auto-hide opt-out names the column it pins back, in both places.
      { key: 'columnsShowAnywayLabel', slot: 'column', texts: COLUMN_LABELS },
      { key: 'columnsShowAnywayStatus', slot: 'column', texts: COLUMN_LABELS },
      // And the undo it becomes once the column is pinned.
      { key: 'columnsShowAnywayUndoLabel', slot: 'column', texts: COLUMN_LABELS },
      { key: 'columnsShowAnywayUndoStatus', slot: 'column', texts: COLUMN_LABELS },
      ...PANE_SEARCH_FRAMES.map((key) => ({ key, slot: 'pane', values: PANE_NAME_KEYS })),
      ...INSPECTOR_HALF_FRAMES.map((key) => ({ key, slot: 'half', values: INSPECTOR_HALF_KEYS })),
      { key: 'inspectorHalfPercentValue', slot: 'half', values: INSPECTOR_HALF_KEYS, others: { percent: 50 } },
      { key: 'menuHighlightColorNamed', slot: 'color', values: COLOR_NAME_KEYS },
      // The search panel's swatches name the same six colours through the
      // same lookup, so its frame is held to the same spacing rule.
      { key: 'searchColorUse', slot: 'color', values: COLOR_NAME_KEYS },
      { key: 'bodyViewButtonTitle', slot: 'view', values: BODY_VIEW_KEYS },
      { key: 'bodyPaneFrame', slot: 'label', values: BODY_STATE_KEYS, others: { reason: np.uiText('reasonBodyEvicted') } },
      { key: 'bodyPaneFrame', slot: 'reason', values: BODY_REASON_KEYS, others: { label: np.uiText('bodyStateEvicted') } },
      { key: 'statusImportFailed', slot: 'reason', values: ['importReasonHarEntriesMissing', 'importReasonSessionTimeout'] },
      { key: 'reasonResponseRetrievalFailed', slot: 'reason', values: ['importReasonSessionDisconnected', 'importReasonSessionDisconnectedBeforeResponse'], others: { id: 5 } },
      { key: 'importRetentionSummary', slot: 'action', values: ['importRetentionBodyOmitted'] },
      { key: 'analysisRemove', slot: 'filter', values: ['analysisSearchOnly'] },
      // The Settings density choice, named the way its option reads.
      { key: 'statusDensityApplied', slot: 'density', values: ['settingsDensityAuto', 'settingsDensityStandard', 'settingsDensityCompact'] },
    ];
    for (const frame of COMPOSED_JAPANESE_FRAMES) {
      // A row names either the dictionary keys whose text can land in the slot
      // or, where the value is composed by the panel itself, the texts.
      const entries = frame.texts
        ? frame.texts.map((text) => [text, text])
        : frame.values.map((valueKey) => [valueKey, np.uiText(valueKey)]);
      for (const [name, value] of entries) {
        const at = frame.key + ' <- ' + name;
        const rendered = np.uiTextFormat(frame.key, { ...(frame.others || {}), [frame.slot]: value });
        // Not vacuous: the entry really does land inside the frame.
        expect([at, value.length > 0 && rendered.includes(value)]).toEqual([at, true]);
        expect([at, rendered.includes(' ' + value)]).toEqual([at, false]);
        expect([at, rendered.includes(value + ' ')]).toEqual([at, false]);
      }
    }
    // The table is no longer maintained by memory: every uiTextFormat call
    // site in panel.js whose slot is filled from the dictionary has to appear
    // above, so a new composed frame fails here until its row is written.
    const callSites = composedFrameCallSites();
    const covered = new Set(COMPOSED_JAPANESE_FRAMES.map((frame) => frame.key + ' <- {' + frame.slot + '}'));
    expect(callSites.length).toBeGreaterThanOrEqual(20);
    for (const site of callSites) {
      const at = 'panel.js:' + site.line + ' ' + site.key + ' <- {' + site.slot + '}';
      expect([at, covered.has(site.key + ' <- {' + site.slot + '}')]).toEqual([at, true]);
    }
    // A header whose name happens to be "Header" is bound like any other. The
    // old string comparison against the default label sent exactly this
    // column back to the dictionary and quoted a translated UI noun where the
    // captured header name belonged.
    np.saveCustomHeaderColumnName('Header');
    expect(np.menuColumnLabel('customHeader', 'Header')).toBe('Header');
    expect(np.uiTextFormat('menuFilterOnly', { column: np.menuColumnLabel('customHeader', 'Header'), value: 'r-42' })).toBe(
      'Header: r-42 のみ',
    );
    // Unconfigured, the column is still called "Header" and still translates.
    np.saveCustomHeaderColumnName('');
    expect(np.menuColumnLabel('customHeader', 'Header')).toBe('ヘッダー');
    expect(np.uiTextFormat('menuKeepSelected', { count: 2 })).toBe('選択した行を残す (2)');
    expect(np.uiTextFormat('menuDeleteSelected', { count: 2 })).toBe('選択した行を削除 (2)');
    expect(fullCopyKeys.map((key) => np.uiText(key))).toEqual([
      'リクエスト概要をフルコピー',
      'URL をフルコピー',
      'cURL をフルコピー',
      'fetch をフルコピー',
      'PowerShell をフルコピー',
      'Markdown をフルコピー',
      '生リクエストをフルコピー',
      'リクエストボディをフルコピー',
    ]);
    expect(np.uiTextFormat('menuHighlightColorNamed', { color: np.uiText('menuColorGreen') })).toBe('緑でハイライト');
    np.applyLanguage('en');
  });
});

describe('WebSocket frame HAR export', () => {
  const wsContext = (row) => ({ createRow: () => {}, getRow: () => row });

  test('live capture retains a structured frame array on WS rows only', () => {
    const wsRow = { method: 'WS', startedDateTime: new Date(1000).toISOString() };
    np.ingestWsEvents(
      [
        { socketId: 1, kind: 'ws-sent', at: 2000, preview: 'hello' },
        { socketId: 1, kind: 'ws-received', at: 3000, preview: '[binary 12 bytes]', binary: true },
      ],
      wsContext(wsRow),
    );
    expect(wsRow._wsFrames).toEqual([
      { type: 'send', time: 2000, binary: false, data: 'hello' },
      { type: 'receive', time: 3000, binary: true, data: '' },
    ]);
    const sseRow = { method: 'SSE', startedDateTime: new Date(1000).toISOString() };
    np.ingestWsEvents([{ socketId: 2, kind: 'ws-received', at: 2000, preview: 'data: x' }], wsContext(sseRow));
    expect(sseRow._wsFrames).toBeUndefined();
  });

  test('live frame previews keep their positive HAR sizes on the host and mirror', () => {
    const row = np.buildRowFromRequest({
      request: { method: 'WS', url: 'wss://example.test/socket', postData: { mimeType: 'text/plain', text: '' } },
      response: { bodySize: 0, content: { size: 0, mimeType: 'websocket', text: '' } },
    }, 31);
    row._wsSocketId = 1;
    np.ingestWsEvents([
      { kind: 'ws-sent', socketId: 1, at: 1000, preview: 'ping' },
      { kind: 'ws-received', socketId: 1, at: 2000, preview: 'pong' },
    ], { getRow: () => row });

    const wire = JSON.parse(JSON.stringify(np.serializeRowForMirror(row)));
    const viewerRow = np.buildRowFromRequest(np.buildMirrorEntryFromWire(wire), wire.id);
    for (const exportedRow of [row, viewerRow]) {
      const entry = np.buildHarLogFromRows([exportedRow]).log.entries[0];
      expect(entry.request.bodySize).toBe(row.requestPostData.text.length);
      expect(entry.response.bodySize).toBe(row.size);
      expect(entry.response.content.size).toBe(row.size);
    }
  });

  test('export writes Chrome-shaped _webSocketMessages with honest fidelity notes', () => {
    const row = {
      id: 1,
      method: 'WS',
      url: 'wss://live.example.test/socket',
      startedDateTime: new Date(1000).toISOString(),
      _wsFrames: [
        { type: 'send', time: 2000, binary: false, data: 'ping' },
        { type: 'receive', time: 2500, binary: true, data: '' },
      ],
      _wsFramesDropped: 3,
    };
    const har = np.buildHarLogFromRows([row], new Map());
    const entry = har.log.entries[0];
    expect(entry._webSocketMessages).toEqual([
      { type: 'send', time: 2, opcode: 1, data: 'ping' },
      { type: 'receive', time: 2.5, opcode: 2 },
    ]);
    expect(entry._networkPlus.webSocketExport).toEqual({
      droppedFrames: 3,
      binaryFramesWithoutPayload: 1,
      textPreviewLimit: np.WS_FRAME_PREVIEW_CHARS,
    });
    // A row without frames never gets the key.
    const plain = np.buildHarLogFromRows([{ id: 2, method: 'GET', url: 'https://a.test/' }], new Map());
    expect(plain.log.entries[0]._webSocketMessages).toBeUndefined();
  });

  test('an imported conversation survives a re-export round-trip', () => {
    const row = { id: 3, method: 'GET', url: 'wss://a.test/ws', startedDateTime: new Date(0).toISOString() };
    np.applyHarWebSocketMessages(row, [
      { type: 'send', time: 1.5, opcode: 1, data: 'one' },
      { type: 'receive', time: 2.5, opcode: 1, data: 'two' },
    ]);
    const har = np.buildHarLogFromRows([row], new Map());
    expect(har.log.entries[0]._webSocketMessages).toEqual([
      { type: 'send', time: 1.5, opcode: 1, data: 'one' },
      { type: 'receive', time: 2.5, opcode: 1, data: 'two' },
    ]);
  });

  test('preserves WebSocket omission metadata through the mirror and HAR re-export', () => {
    const row = np.buildRowFromRequest({
      startedDateTime: new Date(0).toISOString(),
      time: 1,
      request: { method: 'GET', url: 'https://a.test/ws' },
      response: { status: 200 },
      wsArchive: true,
      wsArchiveOmitted: 7,
    }, 1);
    const wire = np.serializeRowForMirror(row);
    expect(wire.webSocket).toBeUndefined();
    const mirrored = np.buildRowFromRequest(np.buildMirrorEntryFromWire(wire), wire.id);
    expect(mirrored).toMatchObject({ _wsArchive: true, _wsArchiveOmitted: 7 });
    const exported = np.sanitizeHar(np.buildHarLogFromRows([mirrored])).log.entries[0];
    expect(exported._networkPlus.webSocketFramesOmitted).toBe(7);
    expect(exported._webSocketMessages).toBeUndefined();
  });

  test('sanitized export omits the frames and marks the omission per entry', () => {
    const har = {
      log: {
        version: '1.2',
        entries: [
          {
            startedDateTime: new Date(0).toISOString(),
            time: 1,
            request: { method: 'GET', url: 'wss://a.test/ws', headers: [] },
            response: { status: 101, statusText: '', headers: [], content: { mimeType: '', text: '' } },
            timings: {},
            _webSocketMessages: [
              { type: 'send', time: 1, opcode: 1, data: 'token=secret' },
              { type: 'receive', time: 2, opcode: 1, data: 'ok' },
            ],
          },
        ],
      },
    };
    const sanitized = np.sanitizeHar(har, { mode: 'sanitized' });
    expect(sanitized.log._networkPlus.failedClosed).toBe(false);
    const entry = sanitized.log.entries[0];
    expect(entry._webSocketMessages).toBeUndefined();
    expect(entry._networkPlus.webSocketFramesOmitted).toBe(2);
    expect(JSON.stringify(sanitized)).not.toContain('token=secret');
  });
});

describe('cURL command import', () => {
  test('tokenizes quoting styles, escapes, and line continuations', () => {
    expect(np.tokenizeShellCommand("curl 'https://a.test/x y' -H \"Accept: a/b\"")).toEqual([
      'curl',
      'https://a.test/x y',
      '-H',
      'Accept: a/b',
    ]);
    expect(np.tokenizeShellCommand('curl \\\n  https://a.test/')).toEqual(['curl', 'https://a.test/']);
    expect(np.tokenizeShellCommand("curl $'a\\nb'")).toEqual(['curl', 'a\nb']);
    expect(np.tokenizeShellCommand('curl "say \\"hi\\""')).toEqual(['curl', 'say "hi"']);
    expect(() => np.tokenizeShellCommand("curl 'unterminated")).toThrow('single-quoted');
  });

  test("parses Chrome's Copy-as-cURL shape into a resend spec", () => {
    const parsed = np.parseCurlCommand(
      "curl 'https://api.example.test/v1/users' \\\n" +
        "  -H 'accept: application/json' \\\n" +
        "  -H 'content-type: application/json' \\\n" +
        "  --data-raw '{\"name\":\"a\"}' \\\n" +
        '  --compressed',
    );
    expect(parsed.ok).toBe(true);
    expect(parsed.spec.method).toBe('POST');
    expect(parsed.spec.url).toBe('https://api.example.test/v1/users');
    expect(parsed.spec.headers).toEqual([
      { name: 'accept', value: 'application/json' },
      { name: 'content-type', value: 'application/json' },
    ]);
    expect(parsed.spec.body).toBe('{"name":"a"}');
    expect(parsed.notes.join(' ')).toContain('--compressed');
  });

  test('supports method flags, joined data, -G queries, and basic auth', () => {
    expect(np.parseCurlCommand('curl -XDELETE https://a.test/x').spec.method).toBe('DELETE');
    const joined = np.parseCurlCommand('curl -d a=1 -d b=2 https://a.test/x');
    expect(joined.spec.body).toBe('a=1&b=2');
    expect(joined.spec.method).toBe('POST');
    const asQuery = np.parseCurlCommand('curl -G -d a=1 -d b=2 https://a.test/x');
    expect(asQuery.spec.url).toBe('https://a.test/x?a=1&b=2');
    expect(asQuery.spec.method).toBe('GET');
    const auth = np.parseCurlCommand('curl -u user:pass https://a.test/x');
    expect(auth.spec.headers).toEqual([{ name: 'Authorization', value: 'Basic dXNlcjpwYXNz' }]);
    expect(np.parseCurlCommand('curl --head https://a.test/x').spec.method).toBe('HEAD');
  });

  test('fails closed on unsupported flags, file bodies, and bad shapes', () => {
    expect(np.parseCurlCommand('curl -F field=@file https://a.test/').error).toContain('-F is not supported');
    expect(np.parseCurlCommand('curl -d @body.json https://a.test/').error).toContain('paste the body itself');
    expect(np.parseCurlCommand('curl https://a.test/ https://b.test/').error).toContain('more than one URL');
    expect(np.parseCurlCommand('wget https://a.test/').error).toContain('must start with curl');
    expect(np.parseCurlCommand('curl ftp://a.test/').error).toContain('absolute http(s) URL');
    expect(np.parseCurlCommand('curl -H').error).toContain('missing its value');
  });

  test('notes browser-managed cookies and strips a leading prompt', () => {
    const parsed = np.parseCurlCommand("$ curl -b 'sid=abc' https://a.test/x");
    expect(parsed.ok).toBe(true);
    expect(parsed.spec.headers).toEqual([{ name: 'Cookie', value: 'sid=abc' }]);
    expect(parsed.notes.join(' ')).toContain('browser manages cookies');
  });
});

describe('CSV export payload', () => {
  test('escapes commas, quotes, and newlines per RFC 4180', () => {
    expect(np.escapeCsvField('plain')).toBe('plain');
    expect(np.escapeCsvField('a,b')).toBe('"a,b"');
    expect(np.escapeCsvField('say "hi"')).toBe('"say ""hi"""');
    expect(np.escapeCsvField('line\nbreak')).toBe('"line\nbreak"');
    expect(np.escapeCsvField(null)).toBe('');
  });

  test('builds a sanitized metadata table with numeric duration and size', () => {
    const rows = [
      {
        id: 2,
        method: 'POST',
        url: 'https://api.example.test/v1/users?token=secret-value',
        status: 201,
        statusText: 'Created',
        type: 'xhr',
        operation: 'CreateUser',
        duration: 12.6,
        size: 345,
        requestHeaders: [],
        responseHeaders: [],
      },
      {
        id: 1,
        method: 'GET',
        url: 'https://cdn.example.test/app.js',
        status: 200,
        statusText: 'OK',
        type: 'script',
        duration: 3,
        size: 1024,
        requestHeaders: [],
        responseHeaders: [],
      },
    ];
    const payload = np.buildCsvPayload(rows);
    expect(payload.ok).toBe(true);
    const lines = payload.text.trim().split('\r\n');
    expect(lines[0]).toBe('id,method,status,statusText,domain,type,operation,durationMs,sizeBytes,url');
    // Rows sort by id like the Markdown table, and the query value is
    // redacted before any CSV text exists.
    expect(lines[1].startsWith('1,GET,200,OK,cdn.example.test,script,')).toBe(true);
    expect(lines[2]).toContain('2,POST,201,Created,api.example.test,xhr,CreateUser,13,345,');
    expect(payload.text).not.toContain('secret-value');
    // The sanitizer's redaction marker survives URL re-encoding.
    expect(lines[2]).toContain('%5BREDACTED%5D');
  });
});

describe('serializeFilterState', () => {
  test('returns empty object for empty input', () => {
    expect(np.serializeFilterState({})).toEqual({});
  });

  test('deep-clones a simple filter rule', () => {
    const rules = { url: { op: 'contains', value: 'api' } };
    const serialized = np.serializeFilterState(rules);
    expect(serialized).toEqual(rules);
    // Mutation of original must not affect serialized copy
    rules.url.value = 'changed';
    expect(serialized.url.value).toBe('api');
  });

  test('round-trips a complex methodSet rule', () => {
    const rules = { method: { mode: 'methodSet', include: { GET: true, POST: false } } };
    const serialized = np.serializeFilterState(rules);
    expect(serialized).toEqual(rules);
  });

  test('returns empty object when JSON.stringify throws (circular reference guard)', () => {
    const circular = {};
    circular.self = circular;
    expect(np.serializeFilterState(circular)).toEqual({});
  });
});

describe('deserializeFilterState', () => {
  test('returns defaults for null/undefined/non-object input', () => {
    // Every column defined in DEFAULT_COLUMNS should have a key
    const result = np.deserializeFilterState(null);
    expect(typeof result).toBe('object');
    expect(Array.isArray(result)).toBe(false);
    expect(result).toHaveProperty('url');
    expect(result).toHaveProperty('method');
    expect(result).toHaveProperty('status');
  });

  test('returns defaults for array input', () => {
    const result = np.deserializeFilterState([{ op: 'contains', value: 'test' }]);
    expect(typeof result).toBe('object');
    expect(Array.isArray(result)).toBe(false);
  });

  test('fills missing columns with defaults', () => {
    // Only provide 'url' key; all other columns should get their defaults
    const result = np.deserializeFilterState({ url: { op: 'contains', value: 'test' } });
    expect(result.url).toEqual({ op: 'contains', value: 'test' });
    expect(result).toHaveProperty('method');
    expect(result).toHaveProperty('status');
  });

  test('round-trips through serializeFilterState', () => {
    const original = {
      url: { op: 'contains', value: 'api' },
      method: { mode: 'methodSet', include: { GET: true, POST: true } },
      status: { op: 'equals', value: '200' },
    };
    const serialized = np.serializeFilterState(original);
    const deserialized = np.deserializeFilterState(serialized);
    expect(deserialized.url).toEqual(original.url);
    expect(deserialized.method).toEqual(original.method);
    expect(deserialized.status).toEqual(original.status);
  });
});

describe('planRequestCountSummary', () => {
  const summary = (overrides) =>
    np.planRequestCountSummary({
      shownCount: 1967,
      totalCount: 1967,
      matchedCount: 0,
      hasActiveSearch: false,
      matchesOnly: false,
      activeFilterCount: 0,
      ...overrides,
    });

  test('states a single total when nothing narrows the grid', () => {
    expect(summary().text).toBe('1,967 requests');
  });

  test('shows the narrowed count against the captured total', () => {
    expect(summary({ shownCount: 120, activeFilterCount: 2 }).text).toBe(
      '120 / 1,967 requests · 2 column filters',
    );
  });

  test('reports search matches even while every row stays visible', () => {
    // The complaint this guards: a search was typed and the counter still read
    // "1967 / 1967", saying nothing about what the search selected.
    expect(summary({ hasActiveSearch: true, matchedCount: 12 }).text).toBe('1,967 requests · 12 matching');
  });

  test('says matches only when the search is doing the narrowing', () => {
    expect(summary({ shownCount: 12, hasActiveSearch: true, matchesOnly: true, matchedCount: 12 }).text).toBe(
      '12 / 1,967 requests · matches only',
    );
  });

  test('uses singular wording for one column filter', () => {
    expect(summary({ shownCount: 4, activeFilterCount: 1 }).text).toBe('4 / 1,967 requests · 1 column filter');
  });

  test('spoken text spells the relationship out for screen readers', () => {
    const spoken = summary({ shownCount: 120, hasActiveSearch: true, matchedCount: 12, activeFilterCount: 2 })
      .accessibleText;
    expect(spoken).toBe('showing 120 of 1,967 requests, 12 matching the search, 2 active column filters');
  });

  test('treats missing or negative counts as zero', () => {
    expect(np.planRequestCountSummary({}).text).toBe('0 requests');
    expect(summary({ shownCount: -5, totalCount: -2 }).text).toBe('0 requests');
  });

  test('says nothing about narrowing before anything is captured', () => {
    const empty = summary({ shownCount: 0, totalCount: 0, hasActiveSearch: true, activeFilterCount: 2 });
    expect(empty.text).toBe('0 requests');
    expect(empty.accessibleText).toBe('0 requests');
  });
});

describe('normalizeViewPreset', () => {
  test('returns null for non-object input', () => {
    expect(np.normalizeViewPreset(null)).toBeNull();
    expect(np.normalizeViewPreset(undefined)).toBeNull();
    expect(np.normalizeViewPreset('text')).toBeNull();
    expect(np.normalizeViewPreset([1, 2])).toBeNull();
  });

  test('keeps only known column ids with boolean visibility', () => {
    const preset = np.normalizeViewPreset({
      columns: { url: true, method: false, bogusColumn: true, id: 'yes' },
      filterRules: {},
    });
    expect(preset.columns).toEqual({ url: true, method: false });
  });

  test('missing columns/filterRules become an empty map and default rules', () => {
    const preset = np.normalizeViewPreset({});
    expect(preset.columns).toEqual({});
    expect(preset.filterRules).toHaveProperty('url');
    expect(preset.filterRules).not.toHaveProperty('_extra');
  });

  test('strips unknown filterRules keys through the known serializer path', () => {
    const preset = np.normalizeViewPreset({
      filterRules: { url: { op: 'contains', value: 'api', __unknown: true }, _extra: 'drop' },
    });
    expect(preset.filterRules).not.toHaveProperty('_extra');
    expect(preset.filterRules.url).toEqual({ op: 'contains', value: 'api', __unknown: true });
  });
});

describe('loadViewPreset / saveViewPreset / clearViewPreset', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    localStorage.getItem.mockReturnValue(null);
  });

  // --- loadViewPreset ---

  test('returns { preset: null, error: null } when nothing is stored', () => {
    expect(np.loadViewPreset()).toEqual({ preset: null, error: null });
  });

  test('returns error string for malformed JSON', () => {
    localStorage.getItem.mockReturnValue('not-json{{{');
    const { preset, error } = np.loadViewPreset();
    expect(preset).toBeNull();
    expect(typeof error).toBe('string');
    expect(error.length).toBeGreaterThan(0);
  });

  test('returns error string when stored value is not an object', () => {
    localStorage.getItem.mockReturnValue(JSON.stringify([{ columns: {} }]));
    const { preset, error } = np.loadViewPreset();
    expect(preset).toBeNull();
    expect(typeof error).toBe('string');
  });

  test('returns error string when stored blob is oversized (ASCII)', () => {
    localStorage.getItem.mockReturnValue('x'.repeat(np.MAX_PRESET_TOTAL_BYTES * 2 + 1));
    const { preset, error } = np.loadViewPreset();
    expect(preset).toBeNull();
    expect(typeof error).toBe('string');
  });

  test('returns error string when stored blob exceeds 2×MAX_PRESET_TOTAL_BYTES in UTF-8 bytes (multibyte regression)', () => {
    // Each '日' encodes to 3 UTF-8 bytes but 1 JS char.
    const multibyteCount = Math.floor((np.MAX_PRESET_TOTAL_BYTES * 2) / 3) + 1;
    localStorage.getItem.mockReturnValue('日'.repeat(multibyteCount));
    const { preset, error } = np.loadViewPreset();
    expect(preset).toBeNull();
    expect(typeof error).toBe('string');
  });

  test('returns generic error on localStorage read failure without echoing the exception', () => {
    localStorage.getItem.mockImplementation(() => { throw new Error('SecurityError'); });
    const { preset, error } = np.loadViewPreset();
    expect(preset).toBeNull();
    expect(typeof error).toBe('string');
    expect(error).not.toContain('SecurityError');
  });

  test('round-trips a stored preset, dropping unknown fields', () => {
    localStorage.getItem.mockImplementation((key) =>
      key === np.VIEW_PRESET_KEY
        ? JSON.stringify({
            columns: { url: true, ghost: false },
            filterRules: { status: { op: 'gte', value: '400' }, _extra: 'drop' },
            _junk: 1,
          })
        : null,
    );
    const { preset, error } = np.loadViewPreset();
    expect(error).toBeNull();
    expect(preset.columns).toEqual({ url: true });
    expect(preset.filterRules.status).toEqual({ op: 'gte', value: '400' });
    expect(preset.filterRules).not.toHaveProperty('_extra');
    expect(preset).not.toHaveProperty('_junk');
  });

  // --- legacy multi-preset migration ---

  test('adopts the first legacy filter preset when no view preset is stored', () => {
    const legacy = [
      { name: 'Errors only', filterRules: { status: { op: 'gte', value: '400' } } },
      { name: 'Second', filterRules: { url: { op: 'contains', value: 'api' } } },
    ];
    localStorage.getItem.mockImplementation((key) =>
      key === np.LEGACY_FILTER_PRESET_KEY ? JSON.stringify(legacy) : null,
    );
    const { preset, error } = np.loadViewPreset();
    expect(error).toBeNull();
    expect(preset.filterRules.status).toEqual({ op: 'gte', value: '400' });
    expect(preset.columns).toEqual({});
    // Legacy store is removed and the migrated preset is written to the new key.
    expect(localStorage.removeItem).toHaveBeenCalledWith(np.LEGACY_FILTER_PRESET_KEY);
    expect(localStorage.setItem).toHaveBeenCalledWith(
      np.VIEW_PRESET_KEY,
      expect.stringContaining('"gte"'),
    );
  });

  test('invalid legacy store yields null preset without an error', () => {
    localStorage.getItem.mockImplementation((key) =>
      key === np.LEGACY_FILTER_PRESET_KEY ? 'broken{{{' : null,
    );
    expect(np.loadViewPreset()).toEqual({ preset: null, error: null });
    expect(localStorage.removeItem).toHaveBeenCalledWith(np.LEGACY_FILTER_PRESET_KEY);
  });

  // --- saveViewPreset ---

  test('writes the normalized preset to the view-preset key', () => {
    const ok = np.saveViewPreset({
      columns: { url: true, bogus: true },
      filterRules: { status: { op: 'gte', value: '400' } },
    });
    expect(ok).toBe(true);
    const [key, value] = localStorage.setItem.mock.calls[0];
    expect(key).toBe(np.VIEW_PRESET_KEY);
    const stored = JSON.parse(value);
    expect(stored.columns).toEqual({ url: true });
    expect(stored.filterRules.status).toEqual({ op: 'gte', value: '400' });
  });

  test('returns false for invalid preset input without writing', () => {
    expect(np.saveViewPreset(null)).toBe(false);
    expect(np.saveViewPreset('nope')).toBe(false);
    expect(localStorage.setItem).not.toHaveBeenCalled();
  });

  test('returns false and does not throw when localStorage throws', () => {
    localStorage.setItem.mockImplementation(() => { throw new Error('QuotaExceededError'); });
    expect(np.saveViewPreset({ columns: {}, filterRules: {} })).toBe(false);
  });

  test('returns false when serialized data exceeds MAX_PRESET_TOTAL_BYTES', () => {
    const bigValue = 'x'.repeat(70 * 1024);
    const oversized = { columns: {}, filterRules: { url: { op: 'contains', value: bigValue } } };
    expect(np.saveViewPreset(oversized)).toBe(false);
    expect(localStorage.setItem).not.toHaveBeenCalled();
  });

  // --- clearViewPreset ---

  test('clearViewPreset removes the stored preset and reports success', () => {
    expect(np.clearViewPreset()).toBe(true);
    expect(localStorage.removeItem).toHaveBeenCalledWith(np.VIEW_PRESET_KEY);
  });

  test('clearViewPreset returns false when localStorage throws', () => {
    localStorage.removeItem.mockImplementation(() => { throw new Error('SecurityError'); });
    expect(np.clearViewPreset()).toBe(false);
  });
});

// ============================================================
// Two-request diff comparison — pure utility functions [U8]
// ============================================================

describe('diffHeaders', () => {
  test('returns empty array for two empty header lists', () => {
    expect(np.diffHeaders([], [])).toEqual([]);
  });

  test('returns empty array for null/undefined inputs', () => {
    expect(np.diffHeaders(null, null)).toEqual([]);
    expect(np.diffHeaders(undefined, undefined)).toEqual([]);
    expect(np.diffHeaders(null, [{ name: 'x', value: 'v' }])).toHaveLength(1);
  });

  test('marks headers present in only A as only-a', () => {
    const result = np.diffHeaders([{ name: 'X-Token', value: 'abc' }], []);
    expect(result).toHaveLength(1);
    expect(result[0].state).toBe('only-a');
    expect(result[0].name).toBe('X-Token');
    expect(result[0].valueA).toBe('abc');
    expect(result[0].valueB).toBeNull();
  });

  test('marks headers present in only B as only-b', () => {
    const result = np.diffHeaders([], [{ name: 'Content-Type', value: 'application/json' }]);
    expect(result).toHaveLength(1);
    expect(result[0].state).toBe('only-b');
    expect(result[0].valueA).toBeNull();
    expect(result[0].valueB).toBe('application/json');
  });

  test('marks headers with the same value as match', () => {
    const h = { name: 'Content-Type', value: 'text/plain' };
    const result = np.diffHeaders([h], [h]);
    expect(result).toHaveLength(1);
    expect(result[0].state).toBe('match');
  });

  test('marks headers with different values as changed', () => {
    const result = np.diffHeaders(
      [{ name: 'Accept', value: 'text/html' }],
      [{ name: 'Accept', value: 'application/json' }],
    );
    expect(result).toHaveLength(1);
    expect(result[0].state).toBe('changed');
    expect(result[0].valueA).toBe('text/html');
    expect(result[0].valueB).toBe('application/json');
  });

  test('header name comparison is case-insensitive', () => {
    const result = np.diffHeaders(
      [{ name: 'content-type', value: 'text/plain' }],
      [{ name: 'Content-Type', value: 'text/plain' }],
    );
    expect(result).toHaveLength(1);
    expect(result[0].state).toBe('match');
  });

  test('preserves duplicate headers such as Set-Cookie, aligned by occurrence', () => {
    const result = np.diffHeaders(
      [{ name: 'Set-Cookie', value: 'a=1' }, { name: 'Set-Cookie', value: 'b=2' }],
      [{ name: 'Set-Cookie', value: 'a=1' }],
    );
    // Two occurrences in A, one in B — expect 2 diff rows
    expect(result).toHaveLength(2);
    // First occurrence: a=1 vs a=1 → match
    const match = result.find((r) => r.state === 'match');
    expect(match).toBeDefined();
    expect(match.valueA).toBe('a=1');
    expect(match.valueB).toBe('a=1');
    // Second occurrence: b=2 only in A
    const onlyA = result.find((r) => r.state === 'only-a');
    expect(onlyA).toBeDefined();
    expect(onlyA.valueA).toBe('b=2');
    expect(onlyA.valueB).toBeNull();
  });

  test('all duplicates match when both sides share identical occurrences', () => {
    const result = np.diffHeaders(
      [{ name: 'Set-Cookie', value: 'a=1' }, { name: 'Set-Cookie', value: 'b=2' }],
      [{ name: 'Set-Cookie', value: 'a=1' }, { name: 'Set-Cookie', value: 'b=2' }],
    );
    expect(result).toHaveLength(2);
    expect(result.every((r) => r.state === 'match')).toBe(true);
  });

  test('result is sorted alphabetically by name', () => {
    const result = np.diffHeaders(
      [{ name: 'Zebra', value: 'z' }, { name: 'Alpha', value: 'a' }],
      [{ name: 'Zebra', value: 'z' }, { name: 'Alpha', value: 'a' }],
    );
    expect(result.map((r) => r.name)).toEqual(['Alpha', 'Zebra']);
  });

  test('XSS: names and values are returned as plain strings (not HTML-escaped)', () => {
    // The function is pure and does no escaping — the caller must use textContent.
    const result = np.diffHeaders(
      [{ name: '<script>', value: 'alert(1)' }],
      [{ name: '<script>', value: 'safe' }],
    );
    expect(result[0].name).toBe('<script>');
    expect(result[0].valueA).toBe('alert(1)');
    expect(result[0].state).toBe('changed');
  });
});

describe('diffQueryParams', () => {
  test('returns empty array for two empty param lists', () => {
    expect(np.diffQueryParams([], [])).toEqual([]);
  });

  test('returns empty array for null/undefined inputs', () => {
    expect(np.diffQueryParams(null, null)).toEqual([]);
  });

  test('marks params present in only A as only-a', () => {
    const result = np.diffQueryParams([{ name: 'q', value: 'foo' }], []);
    expect(result).toHaveLength(1);
    expect(result[0].state).toBe('only-a');
    expect(result[0].valueB).toBeNull();
  });

  test('marks params present in only B as only-b', () => {
    const result = np.diffQueryParams([], [{ name: 'page', value: '2' }]);
    expect(result).toHaveLength(1);
    expect(result[0].state).toBe('only-b');
    expect(result[0].valueA).toBeNull();
  });

  test('marks params with the same value as match', () => {
    const result = np.diffQueryParams(
      [{ name: 'lang', value: 'en' }],
      [{ name: 'lang', value: 'en' }],
    );
    expect(result).toHaveLength(1);
    expect(result[0].state).toBe('match');
  });

  test('marks params with different values as changed', () => {
    const result = np.diffQueryParams(
      [{ name: 'sort', value: 'asc' }],
      [{ name: 'sort', value: 'desc' }],
    );
    expect(result).toHaveLength(1);
    expect(result[0].state).toBe('changed');
  });

  test('handles duplicate param names as separate entries', () => {
    const result = np.diffQueryParams(
      [{ name: 'tag', value: 'a' }, { name: 'tag', value: 'b' }],
      [{ name: 'tag', value: 'a' }, { name: 'tag', value: 'c' }],
    );
    expect(result).toHaveLength(2);
    const byValue = result.map((r) => ({ va: r.valueA, vb: r.valueB, s: r.state }));
    expect(byValue).toContainEqual({ va: 'a', vb: 'a', s: 'match' });
    expect(byValue).toContainEqual({ va: 'b', vb: 'c', s: 'changed' });
  });

  test('keeps case-distinct query names separate while header names remain case-insensitive', () => {
    const result = np.diffQueryParams(
      [{ name: 'ID', value: '1' }],
      [{ name: 'id', value: '1' }],
    );
    expect(result).toHaveLength(2);
    expect(result).toEqual(expect.arrayContaining([
      { name: 'ID', valueA: '1', valueB: null, state: 'only-a' },
      { name: 'id', valueA: null, valueB: '1', state: 'only-b' },
    ]));
    expect(np.diffHeaders(
      [{ name: 'X-Trace', value: '1' }],
      [{ name: 'x-trace', value: '1' }],
    )).toEqual([{ name: 'X-Trace', valueA: '1', valueB: '1', state: 'match' }]);
  });

  test('matches case-distinct query keys by their exact names regardless of order', () => {
    const result = np.diffQueryParams(
      [{ name: 'ID', value: '1' }, { name: 'id', value: '2' }],
      [{ name: 'id', value: '2' }, { name: 'ID', value: '1' }],
    );
    expect(result).toHaveLength(2);
    expect(result).toEqual(expect.arrayContaining([
      { name: 'ID', valueA: '1', valueB: '1', state: 'match' },
      { name: 'id', valueA: '2', valueB: '2', state: 'match' },
    ]));
  });

  test('reports values swapped between case-distinct query keys as changes', () => {
    const result = np.diffQueryParams(
      [{ name: 'ID', value: '1' }, { name: 'id', value: '2' }],
      [{ name: 'id', value: '1' }, { name: 'ID', value: '2' }],
    );
    expect(result).toHaveLength(2);
    expect(result).toEqual(expect.arrayContaining([
      { name: 'ID', valueA: '1', valueB: '2', state: 'changed' },
      { name: 'id', valueA: '2', valueB: '1', state: 'changed' },
    ]));
  });

  test('pairs repeated exact query names independently of interleaved case-distinct names', () => {
    const result = np.diffQueryParams(
      [{ name: 'tag', value: 'a' }, { name: 'Tag', value: 'upper' }, { name: 'tag', value: 'b' }],
      [{ name: 'Tag', value: 'upper' }, { name: 'tag', value: 'a' }, { name: 'tag', value: 'c' }],
    );
    expect(result).toHaveLength(3);
    expect(result.filter((entry) => entry.name === 'tag')).toEqual([
      { name: 'tag', valueA: 'a', valueB: 'a', state: 'match' },
      { name: 'tag', valueA: 'b', valueB: 'c', state: 'changed' },
    ]);
    expect(result.find((entry) => entry.name === 'Tag')).toEqual(
      { name: 'Tag', valueA: 'upper', valueB: 'upper', state: 'match' },
    );
  });

  test('XSS: values with HTML metacharacters are returned as-is', () => {
    const result = np.diffQueryParams(
      [{ name: 'q', value: '<img src=x onerror=alert(1)>' }],
      [{ name: 'q', value: 'safe' }],
    );
    expect(result[0].valueA).toBe('<img src=x onerror=alert(1)>');
    expect(result[0].state).toBe('changed');
  });
});

describe('describeBodyForComparison', () => {
  test('returns missing for null row', () => {
    expect(np.describeBodyForComparison(null)).toEqual({ text: null, stateLabel: 'missing' });
  });

  test('returns available with text when responseContentState is cached', () => {
    const row = { responseContentState: 'cached', responseContentText: 'hello world' };
    const result = np.describeBodyForComparison(row);
    expect(result.stateLabel).toBe('available');
    expect(result.text).toBe('hello world');
  });

  test('returns available with text when responseContentState is embedded', () => {
    const row = { responseContentState: 'embedded', responseContentText: '{"ok":true}' };
    const result = np.describeBodyForComparison(row);
    expect(result.stateLabel).toBe('available');
    expect(result.text).toBe('{"ok":true}');
  });

  test('returns empty when body is cached but text is empty string', () => {
    const row = { responseContentState: 'cached', responseContentText: '' };
    const result = np.describeBodyForComparison(row);
    expect(result.stateLabel).toBe('empty');
    expect(result.text).toBe('');
  });

  test('returns omitted for omitted bodies', () => {
    const row = { responseContentState: 'omitted' };
    expect(np.describeBodyForComparison(row)).toEqual({ text: null, stateLabel: 'omitted' });
  });

  test('returns evicted for evicted bodies', () => {
    expect(np.describeBodyForComparison({ responseContentState: 'evicted' }))
      .toEqual({ text: null, stateLabel: 'evicted' });
    expect(np.describeBodyForComparison({ responseContentState: 'row-evicted' }))
      .toEqual({ text: null, stateLabel: 'evicted' });
  });

  test('returns unavailable for unknown state', () => {
    const row = { responseContentState: 'loading' };
    expect(np.describeBodyForComparison(row)).toEqual({ text: null, stateLabel: 'unavailable' });
  });

  test('returns truncated state when response body exceeds TRUNCATE_LIMIT', () => {
    const longText = 'x'.repeat(2001);
    const row = { responseContentState: 'cached', responseContentText: longText };
    const result = np.describeBodyForComparison(row);
    expect(result.stateLabel).toBe('truncated');
    expect(result.text.length).toBe(2000);
    expect(result.totalLength).toBe(2001);
  });

  test('returns available when response body is exactly at TRUNCATE_LIMIT', () => {
    const exactText = 'x'.repeat(2000);
    const row = { responseContentState: 'cached', responseContentText: exactText };
    const result = np.describeBodyForComparison(row);
    expect(result.stateLabel).toBe('available');
    expect(result.text).toBe(exactText);
    expect(result.totalLength).toBeUndefined();
  });
});

describe('describeRequestBodyForComparison', () => {
  test('returns missing for null row', () => {
    expect(np.describeRequestBodyForComparison(null)).toEqual({ text: null, stateLabel: 'missing' });
  });

  test('returns missing when row has no requestPostData', () => {
    expect(np.describeRequestBodyForComparison({})).toEqual({ text: null, stateLabel: 'missing' });
    expect(np.describeRequestBodyForComparison({ requestPostData: null }))
      .toEqual({ text: null, stateLabel: 'missing' });
  });

  test('returns missing when requestPostData.text is not a string', () => {
    expect(np.describeRequestBodyForComparison({ requestPostData: {} }))
      .toEqual({ text: null, stateLabel: 'missing' });
    expect(np.describeRequestBodyForComparison({ requestPostData: { text: null } }))
      .toEqual({ text: null, stateLabel: 'missing' });
  });

  test('returns empty when request body text is empty string', () => {
    const row = { requestPostData: { text: '' } };
    expect(np.describeRequestBodyForComparison(row)).toEqual({ text: '', stateLabel: 'empty' });
  });

  test('returns available with text for a normal request body', () => {
    const row = { requestPostData: { text: '{"key":"value"}' } };
    const result = np.describeRequestBodyForComparison(row);
    expect(result.stateLabel).toBe('available');
    expect(result.text).toBe('{"key":"value"}');
  });

  test('returns truncated state when request body exceeds TRUNCATE_LIMIT', () => {
    const longText = 'A'.repeat(2001);
    const row = { requestPostData: { text: longText } };
    const result = np.describeRequestBodyForComparison(row);
    expect(result.stateLabel).toBe('truncated');
    expect(result.text.length).toBe(2000);
    expect(result.totalLength).toBe(2001);
  });

  test('returns available when request body is exactly at TRUNCATE_LIMIT', () => {
    const exactText = 'B'.repeat(2000);
    const row = { requestPostData: { text: exactText } };
    const result = np.describeRequestBodyForComparison(row);
    expect(result.stateLabel).toBe('available');
    expect(result.totalLength).toBeUndefined();
  });

  test('XSS: request body text is returned as-is (caller must use textContent)', () => {
    const row = { requestPostData: { text: '<img src=x onerror=alert(1)>' } };
    const result = np.describeRequestBodyForComparison(row);
    expect(result.text).toBe('<img src=x onerror=alert(1)>');
    expect(result.stateLabel).toBe('available');
  });
});

describe('truncateUrlLabel', () => {
  test('returns path+search for a valid URL', () => {
    const label = np.truncateUrlLabel('https://example.com/api/data?q=1');
    expect(label).toBe('/api/data?q=1');
  });

  test('truncates long paths to 40 characters', () => {
    const long = 'https://example.com/' + 'a'.repeat(50);
    const label = np.truncateUrlLabel(long);
    expect(label.length).toBe(40);
  });

  test('returns slash when path is root only', () => {
    const label = np.truncateUrlLabel('https://example.com');
    expect(label).toBe('/');
  });

  test('returns host for very short labels', () => {
    const label = np.truncateUrlLabel('https://api.example.com/v2/data');
    expect(label).toBe('/v2/data');
  });

  test('returns fallback for null/undefined', () => {
    expect(np.truncateUrlLabel(null)).toBe('(no URL)');
    expect(np.truncateUrlLabel(undefined)).toBe('(no URL)');
    expect(np.truncateUrlLabel('')).toBe('(no URL)');
  });

  test('returns truncated string for invalid URL', () => {
    const label = np.truncateUrlLabel('not-a-valid-url');
    expect(label).toBe('not-a-valid-url');
  });
});

describe('extractHtmlMetaCharset / meta-charset sniffing', () => {
  test('parses both meta forms and normalizes the label', () => {
    expect(np.extractHtmlMetaCharset('<html><head><meta charset="Shift_JIS"></head>')).toBe('shift_jis');
    expect(np.extractHtmlMetaCharset("<meta charset='EUC-JP'>")).toBe('euc-jp');
    expect(
      np.extractHtmlMetaCharset('<meta http-equiv="Content-Type" content="text/html; charset=windows-31j">'),
    ).toBe('windows-31j');
    expect(np.extractHtmlMetaCharset('<html><head><title>x</title></head>')).toBe('');
    expect(np.extractHtmlMetaCharset(null)).toBe('');
  });

  test('isHtmlLikeMime gates on html-like mime types only', () => {
    expect(np.isHtmlLikeMime('text/html')).toBe(true);
    expect(np.isHtmlLikeMime('application/xhtml+xml')).toBe(true);
    expect(np.isHtmlLikeMime('text/html; charset=utf-8')).toBe(true);
    expect(np.isHtmlLikeMime('application/json')).toBe(false);
    expect(np.isHtmlLikeMime(undefined)).toBe(false);
  });

  test('decodes html bodies via the meta charset when headers declare none', () => {
    // <meta charset=shift_jis> page whose body text is Shift_JIS "こんにちは".
    const head = Buffer.from('<html><head><meta charset=shift_jis></head><body>', 'latin1');
    const sjis = Buffer.from([0x82, 0xb1, 0x82, 0xf1, 0x82, 0xc9, 0x82, 0xbf, 0x82, 0xcd]);
    const tail = Buffer.from('</body></html>', 'latin1');
    const base64 = Buffer.concat([head, sjis, tail]).toString('base64');
    const sniffed = np.decodeResponseContent(base64, 'base64', '', true);
    expect(sniffed).toContain('こんにちは');
    // Without the html gate the same bytes stay UTF-8-decoded (mojibake).
    expect(np.decodeResponseContent(base64, 'base64', '', false)).not.toContain('こんにちは');
    // An explicit header charset always wins over the sniff path.
    expect(np.decodeResponseContent(base64, 'base64', 'shift_jis', false)).toContain('こんにちは');
  });

  test('SAZ html messages without a header charset use the meta declaration', () => {
    const headerText = 'HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n\r\n';
    const htmlHead = '<html><head><meta charset=shift_jis></head><body>';
    const bytes = new Uint8Array([
      ...Buffer.from(headerText, 'latin1'),
      ...Buffer.from(htmlHead, 'latin1'),
      0x82, 0xb1, 0x82, 0xf1, 0x82, 0xc9, 0x82, 0xbf, 0x82, 0xcd,
      ...Buffer.from('</body></html>', 'latin1'),
    ]);
    expect(np.parseSazHttpMessage(bytes).body).toContain('こんにちは');
  });
});

describe('planVisibleSearchRows', () => {
  const rowA = { id: 1 };
  const rowB = { id: 2 };
  const rowC = { id: 3 };
  const sorted = [rowA, rowB, rowC];
  const matched = new Map([[rowB, new Set([0])]]);

  test('returns all rows while the toggle is off or no search is active', () => {
    expect(np.planVisibleSearchRows(sorted, matched, false, true)).toEqual(sorted);
    expect(np.planVisibleSearchRows(sorted, matched, true, false)).toEqual(sorted);
  });

  test('returns only matching rows when the toggle is on with an active search', () => {
    expect(np.planVisibleSearchRows(sorted, matched, true, true)).toEqual([rowB]);
    expect(np.planVisibleSearchRows(sorted, new Map(), true, true)).toEqual([]);
  });

  test('keeps captured rows visible when only a malformed regex draft exists', () => {
    const active = np.hasActiveSearchKeywords([{ query: '[' }], { regex: true });
    expect(np.planVisibleSearchRows(sorted, new Map(), true, active)).toEqual(sorted);
    expect(np.planRequestCountSummary({
      totalCount: 3, shownCount: 3, matchedCount: 0, matchesOnly: true, hasActiveSearch: active,
    }).text).toBe('3 requests');
  });

  test('is defensive about malformed inputs', () => {
    expect(np.planVisibleSearchRows(null, matched, true, true)).toEqual([]);
    expect(np.planVisibleSearchRows(sorted, null, true, true)).toEqual(sorted);
  });
});

describe('getWrappedMatchIndex', () => {
  test('returns -1 when there are no matches', () => {
    expect(np.getWrappedMatchIndex(0, -1, 'next')).toBe(-1);
    expect(np.getWrappedMatchIndex(-5, 2, 'prev')).toBe(-1);
  });

  test('starts from the first or last match when nothing is current', () => {
    expect(np.getWrappedMatchIndex(3, -1, 'next')).toBe(0);
    expect(np.getWrappedMatchIndex(3, -1, 'prev')).toBe(2);
  });

  test('steps and wraps in both directions', () => {
    expect(np.getWrappedMatchIndex(3, 0, 'next')).toBe(1);
    expect(np.getWrappedMatchIndex(3, 2, 'next')).toBe(0);
    expect(np.getWrappedMatchIndex(3, 0, 'prev')).toBe(2);
    expect(np.getWrappedMatchIndex(3, 1, 'prev')).toBe(0);
  });
});

describe('planDetailsKeywordSearch', () => {
  test('keeps only keywords that can highlight, with their colours', () => {
    const plan = np.planDetailsKeywordSearch(
      [
        { query: 'token', colorIdx: 0 },
        { query: '   ', colorIdx: 1 },
        { query: 'Bearer', colorIdx: 2 },
      ],
      { caseSensitive: true },
    );
    expect(plan.keywords).toEqual([
      { query: 'token', colorIdx: 0 },
      { query: 'Bearer', colorIdx: 2 },
    ]);
    expect(plan.options).toEqual({ caseSensitive: true, regex: false, wholeWord: false });
  });

  test('returns null when nothing would highlight', () => {
    expect(np.planDetailsKeywordSearch([], {})).toBeNull();
    expect(np.planDetailsKeywordSearch(null, {})).toBeNull();
    expect(np.planDetailsKeywordSearch([{ query: '  ', colorIdx: 0 }], {})).toBeNull();
    // An invalid pattern is not applicable in regex mode, as in the request list.
    expect(np.planDetailsKeywordSearch([{ query: '(', colorIdx: 0 }], { regex: true })).toBeNull();
    expect(np.planDetailsKeywordSearch([{ query: '(', colorIdx: 0 }], {})).not.toBeNull();
  });

  test('changes its key exactly when a keyword, colour or option changes', () => {
    const keywords = [{ query: 'id', colorIdx: 0, extra: 'ignored' }];
    const base = np.planDetailsKeywordSearch(keywords, {}).key;
    expect(np.planDetailsKeywordSearch([{ query: 'id', colorIdx: 0 }], { caseSensitive: false }).key).toBe(base);
    expect(np.planDetailsKeywordSearch([{ query: 'ID', colorIdx: 0 }], {}).key).not.toBe(base);
    expect(np.planDetailsKeywordSearch([{ query: 'id', colorIdx: 1 }], {}).key).not.toBe(base);
    expect(np.planDetailsKeywordSearch(keywords, { wholeWord: true }).key).not.toBe(base);
  });
});

describe('planDetailsKeywordStep', () => {
  test('starts at the first or last match across panes', () => {
    expect(np.planDetailsKeywordStep([0, 2, 0, 1], null, 'next')).toEqual({ pane: 1, hit: 0 });
    expect(np.planDetailsKeywordStep([0, 2, 0, 1], null, 'prev')).toEqual({ pane: 3, hit: 0 });
  });

  test('steps across panes in tab order, passing empty panes', () => {
    expect(np.planDetailsKeywordStep([0, 2, 0, 1], { pane: 1, hit: 0 }, 'next')).toEqual({ pane: 1, hit: 1 });
    expect(np.planDetailsKeywordStep([0, 2, 0, 1], { pane: 1, hit: 1 }, 'next')).toEqual({ pane: 3, hit: 0 });
    expect(np.planDetailsKeywordStep([0, 2, 0, 1], { pane: 3, hit: 0 }, 'prev')).toEqual({ pane: 1, hit: 1 });
  });

  test('wraps at both ends', () => {
    expect(np.planDetailsKeywordStep([0, 2, 0, 1], { pane: 3, hit: 0 }, 'next')).toEqual({ pane: 1, hit: 0 });
    expect(np.planDetailsKeywordStep([0, 2, 0, 1], { pane: 1, hit: 0 }, 'prev')).toEqual({ pane: 3, hit: 0 });
  });

  test('treats a stale current match as no current match', () => {
    expect(np.planDetailsKeywordStep([0, 2, 0, 1], { pane: 2, hit: 0 }, 'next')).toEqual({ pane: 1, hit: 0 });
    expect(np.planDetailsKeywordStep([0, 2, 0, 1], { pane: 1, hit: 5 }, 'prev')).toEqual({ pane: 3, hit: 0 });
    expect(np.planDetailsKeywordStep([0, 2], { pane: 9, hit: 0 }, 'next')).toEqual({ pane: 1, hit: 0 });
  });

  test('returns null without matches or with an unknown direction', () => {
    expect(np.planDetailsKeywordStep([0, 0, 0], null, 'next')).toBeNull();
    expect(np.planDetailsKeywordStep([], null, 'prev')).toBeNull();
    expect(np.planDetailsKeywordStep(null, null, 'next')).toBeNull();
    expect(np.planDetailsKeywordStep([1], null, 'sideways')).toBeNull();
    expect(np.planDetailsKeywordStep([-1, 1.5, 2], null, 'next')).toEqual({ pane: 2, hit: 0 });
  });
});

describe('SAZ body charset decoding', () => {
  const buildMessageBytes = (headerText, bodyBytes) =>
    new Uint8Array([...Buffer.from(headerText, 'latin1'), ...bodyBytes]);

  test('findHttpHeaderBodySplit locates the CRLFCRLF boundary at byte level', () => {
    const bytes = buildMessageBytes('HTTP/1.1 200 OK\r\nA: b\r\n\r\n', [0x82, 0xb1]);
    expect(np.findHttpHeaderBodySplit(bytes)).toBe(21);
    expect(np.findHttpHeaderBodySplit(new Uint8Array([1, 2, 3]))).toBe(-1);
  });

  test('decodes a Shift_JIS SAZ body with the charset its headers declare', () => {
    const shiftJisBody = [0x82, 0xb1, 0x82, 0xf1, 0x82, 0xc9, 0x82, 0xbf, 0x82, 0xcd];
    const bytes = buildMessageBytes(
      'HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=Shift_JIS\r\n\r\n',
      shiftJisBody,
    );
    const message = np.parseSazHttpMessage(bytes);
    expect(message.startLine).toBe('HTTP/1.1 200 OK');
    expect(message.body).toBe('こんにちは');
  });

  test('still decodes UTF-8 SAZ bodies without a charset declaration', () => {
    const utf8Body = Array.from(Buffer.from('日本語ボディ', 'utf8'));
    const bytes = buildMessageBytes('HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n\r\n', utf8Body);
    expect(np.parseSazHttpMessage(bytes).body).toBe('日本語ボディ');
  });
});

describe('search options (case / regex / whole word)', () => {
  const OPTS = (overrides) => ({ caseSensitive: false, regex: false, wholeWord: false, ...overrides });

  test('compileSearchQuery escapes literals and honors flags', () => {
    const literal = np.compileSearchQuery('a.b(', OPTS());
    expect(literal.error).toBeNull();
    expect(literal.regex.test('xa.b(y')).toBe(true);
    literal.regex.lastIndex = 0;
    expect(literal.regex.test('aXb(')).toBe(false);

    const cased = np.compileSearchQuery('Token', OPTS({ caseSensitive: true }));
    cased.regex.lastIndex = 0;
    expect(cased.regex.test('token')).toBe(false);
    cased.regex.lastIndex = 0;
    expect(cased.regex.test('Token')).toBe(true);

    const invalid = np.compileSearchQuery('a(', OPTS({ regex: true }));
    expect(invalid.regex).toBeNull();
    expect(typeof invalid.error).toBe('string');
  });

  test('planKeywordHighlights applies options and guards zero-length regex matches', () => {
    const kws = [{ query: 'ab+', colorIdx: 2 }];
    const literalPlan = np.planKeywordHighlights('ab+ abb', kws, OPTS());
    expect(literalPlan).toHaveLength(1); // literal "ab+"
    const regexPlan = np.planKeywordHighlights('ab+ abb', kws, OPTS({ regex: true }));
    expect(regexPlan.map((h) => [h.start, h.end])).toEqual([[0, 2], [4, 7]]);

    // Zero-length-capable pattern must not hang and must skip empty matches.
    const zeroPlan = np.planKeywordHighlights('axb', [{ query: 'x*', colorIdx: 0 }], OPTS({ regex: true }));
    expect(zeroPlan).toEqual([{ start: 1, end: 2, colorIdx: 0, keywordIndex: 0 }]);

    const wordPlan = np.planKeywordHighlights('id ids hid id', [{ query: 'id', colorIdx: 1 }], OPTS({ wholeWord: true }));
    expect(wordPlan.map((h) => h.start)).toEqual([0, 11]);

    const casedPlan = np.planKeywordHighlights('Ab ab', [{ query: 'Ab', colorIdx: 0 }], OPTS({ caseSensitive: true }));
    expect(casedPlan).toHaveLength(1);

    // Invalid regex keyword contributes nothing instead of throwing.
    expect(np.planKeywordHighlights('abc', [{ query: '(', colorIdx: 0 }], OPTS({ regex: true }))).toEqual([]);
    // A pattern that exhausts the regex engine drops its own highlights only.
    const long = 'b' + 'a'.repeat(4000000);
    expect(() => /(?:(a)|(b))*~/g.exec(long)).toThrow(RangeError);
    expect(np.planKeywordHighlights(long, [{ query: '(?:(a)|(b))*~', colorIdx: 0 }, { query: '^b', colorIdx: 1 }], OPTS({ regex: true }))
      .map((h) => [h.start, h.end, h.colorIdx])).toEqual([[0, 1, 1]]);
  });

  test('deepSearchMatch honors the options across scopes', () => {
    const row = {
      url: 'https://api.example/v1/Items?id=42',
      domain: 'api.example',
      path: '/v1/Items',
      method: 'GET',
      status: 200,
      type: 'application/json',
      requestHeaders: [{ name: 'X-Trace', value: 'abc-123' }],
      responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
      requestPostData: null,
      responseContentText: '{"total": 7}',
    };
    const scope = { url: true, reqBody: true, resBody: true, reqHeaders: true, resHeaders: true };
    expect(np.deepSearchMatch(row, 'items', scope, OPTS({ caseSensitive: true }))).toBe(false);
    expect(np.deepSearchMatch(row, 'Items', scope, OPTS({ caseSensitive: true }))).toBe(true);
    expect(np.deepSearchMatch(row, 'abc-\\d+', scope, OPTS({ regex: true }))).toBe(true);
    expect(np.deepSearchMatch(row, 'total', scope, OPTS({ wholeWord: true }))).toBe(true);
    expect(np.deepSearchMatch(row, 'tota', scope, OPTS({ wholeWord: true }))).toBe(false);
    // Invalid regex matches nothing rather than throwing.
    expect(np.deepSearchMatch(row, '(', scope, OPTS({ regex: true }))).toBe(false);
    // Legacy call without options keeps the literal behavior.
    expect(np.deepSearchMatch(row, 'ITEMS', scope)).toBe(true);
  });
});

describe('normalizeSearchPrefs', () => {
  test('returns defaults for missing or malformed input', () => {
    const defaults = np.normalizeSearchPrefs(null);
    expect(defaults.scope).toEqual({ url: true, reqBody: true, resBody: true, reqHeaders: true, resHeaders: true });
    expect(defaults.options).toEqual(np.DEFAULT_SEARCH_OPTIONS());
    expect(defaults.matchesOnly).toBe(false);
    expect(np.normalizeSearchPrefs('junk')).toEqual(defaults);
    expect(np.normalizeSearchPrefs({ scope: 5, options: [], matchesOnly: 'yes' })).toEqual(defaults);
  });

  test('keeps only known boolean fields', () => {
    const prefs = np.normalizeSearchPrefs({
      scope: { url: false, bogus: true, resBody: false },
      options: { regex: true, bogus: true },
      matchesOnly: true,
      keywords: ['secret'],
    });
    expect(prefs.scope.url).toBe(false);
    expect(prefs.scope.resBody).toBe(false);
    expect(prefs.scope.reqBody).toBe(true);
    expect(prefs.scope.bogus).toBeUndefined();
    expect(prefs.options).toEqual({ caseSensitive: false, regex: true, wholeWord: false });
    expect(prefs.matchesOnly).toBe(true);
    expect(prefs.keywords).toBeUndefined();
  });
});

describe('devtools-session mirror', () => {
  const SAMPLE_ENTRY = {
    startedDateTime: '2026-08-21T04:05:06.789Z',
    time: 123.4,
    request: {
      method: 'POST',
      url: 'https://api.example.test/v1/items?q=1',
      headers: [{ name: 'Content-Type', value: 'application/json' }],
      postData: { mimeType: 'application/json', text: '{"q":1}' },
    },
    response: {
      status: 503,
      statusText: 'Service Unavailable',
      httpVersion: 'http/2.0',
      headers: [{ name: 'Retry-After', value: '30' }],
      bodySize: 42,
      content: { mimeType: 'application/json', size: 42 },
    },
    timings: { wait: 100.2, receive: 3.1 },
    initiator: { type: 'parser' },
  };

  const buildHostRow = (id) => np.buildRowFromRequest({ ...SAMPLE_ENTRY, getContent: () => {} }, id);

  test('getMirrorViewParams detects the pop-out view and its source tab', () => {
    expect(np.getMirrorViewParams('')).toEqual({ viewerMode: false, sourceTabId: '' });
    expect(np.getMirrorViewParams(undefined)).toEqual({ viewerMode: false, sourceTabId: '' });
    expect(np.getMirrorViewParams('?view=window')).toEqual({ viewerMode: true, sourceTabId: '' });
    expect(np.getMirrorViewParams('?view=window&src=42')).toEqual({ viewerMode: true, sourceTabId: '42' });
    expect(np.getMirrorViewParams('?view=other&src=42').viewerMode).toBe(false);
  });

  test('serialized rows survive JSON transport and rebuild into equivalent rows', () => {
    const hostRow = buildHostRow(7);
    const wire = JSON.parse(JSON.stringify(np.serializeRowForMirror(hostRow)));
    const viewerRow = np.buildRowFromRequest(np.buildMirrorEntryFromWire(wire), wire.id);
    viewerRow.initiator = wire.initiator;

    expect(viewerRow.id).toBe(7);
    expect(viewerRow.method).toBe(hostRow.method);
    expect(viewerRow.url).toBe(hostRow.url);
    expect(viewerRow.status).toBe(hostRow.status);
    expect(viewerRow.statusText).toBe(hostRow.statusText);
    expect(viewerRow.protocol).toBe(hostRow.protocol);
    expect(viewerRow.type).toBe(hostRow.type);
    expect(viewerRow.size).toBe(hostRow.size);
    expect(viewerRow.duration).toBe(hostRow.duration);
    expect(viewerRow.startedDateTime).toBe(hostRow.startedDateTime);
    expect(viewerRow.requestHeaders).toEqual(hostRow.requestHeaders);
    expect(viewerRow.responseHeaders).toEqual(hostRow.responseHeaders);
    expect(viewerRow.requestPostData).toEqual(hostRow.requestPostData);
    expect(viewerRow.timings).toEqual(hostRow.timings);
    expect(viewerRow.initiator).toEqual(hostRow.initiator);
    expect(viewerRow.domain).toBe(hostRow.domain);
    expect(viewerRow.responseContentState).toBe('not-loaded');
  });

  test.each([
    ['empty', 0, 0, 0],
    ['unknown', -1, -1, 0],
    ['positive', 5, 12, 12],
    ['declared zero with content', 0, 0, 7],
  ])('mirrors %s body sizes without inferring them from display size', (_label, requestSize, responseSize, contentSize) => {
    const hostRow = np.buildRowFromRequest({
      request: { method: 'POST', url: 'https://example.test/mirror', bodySize: requestSize },
      response: { status: 200, bodySize: responseSize, content: { mimeType: 'text/plain', size: contentSize } },
    }, 8);
    const wire = JSON.parse(JSON.stringify(np.serializeRowForMirror(hostRow)));
    const viewerRow = np.buildRowFromRequest(np.buildMirrorEntryFromWire(wire), wire.id);
    viewerRow._reqObj = null;
    const entry = np.buildHarLogFromRows([viewerRow]).log.entries[0];

    expect([entry.request.bodySize, entry.response.bodySize, entry.response.content.size]).toEqual([
      requestSize, responseSize, contentSize,
    ]);
  });

  const createLinkedSessions = ({
    rows,
    fetchBodyForRow,
    paused = () => false,
    getControlState,
    executeCommand,
    receiveImportFile,
  }) => {
    // The fake viewer state mirrors the production ingestion contract: rows
    // are unique by id, whether they arrive appended or via snapshot.
    const viewerRowsById = new Map();
    const viewerReceived = { snapshots: [], appended: [], pausedChanges: [], syncs: [] };
    let host;
    const viewer = np.createMirrorViewerSession({
      postMessage: (message) => host.handleMessage(message),
      appendWireRow: (wireRow) => {
        viewerReceived.appended.push(wireRow);
        viewerRowsById.set(wireRow.id, wireRow);
      },
      applyWireSnapshot: (wireRows) => {
        viewerReceived.snapshots.push(wireRows);
        viewerRowsById.clear();
        for (const wireRow of wireRows) viewerRowsById.set(wireRow.id, wireRow);
      },
      getLocalCount: () => viewerRowsById.size,
      getLocalMaxId: () => {
        let maxId = 0;
        for (const id of viewerRowsById.keys()) if (id > maxId) maxId = id;
        return maxId;
      },
      onHostSync: (message) => {
        viewerReceived.pausedChanges.push(message.paused === true);
        viewerReceived.syncs.push(message);
      },
    });
    host = np.createMirrorHostSession({
      postMessage: (message) => viewer.handleMessage(message),
      getRows: () => rows,
      isPaused: paused,
      fetchBodyForRow: fetchBodyForRow || (() => Promise.reject(new Error('no body fetcher'))),
      getControlState,
      executeCommand,
      receiveImportFile,
    });
    return { host, viewer, viewerReceived };
  };

  const flushAsync = () => new Promise((resolve) => setImmediate(resolve));

  test('hello delivers a chunked snapshot that reassembles in order', () => {
    const rows = Array.from({ length: 1201 }, (_unused, index) => buildHostRow(index + 1));
    const pair = createLinkedSessions({ rows });
    pair.viewer.handleMessage({ type: 'noise' });
    pair.host.handleMessage({ type: 'hello', protocolVersion: np.MIRROR_PROTOCOL_VERSION });
    expect(pair.viewerReceived.snapshots).toHaveLength(1);
    const snapshotRows = pair.viewerReceived.snapshots[0];
    expect(snapshotRows).toHaveLength(1201);
    expect(snapshotRows[0].id).toBe(1);
    expect(snapshotRows.at(-1).id).toBe(1201);
    expect(pair.viewerReceived.appended).toHaveLength(0);
  });

  test('a stale snapshot generation is discarded instead of applied', () => {
    const applied = [];
    const viewer = np.createMirrorViewerSession({
      postMessage: () => {},
      appendWireRow: () => {},
      applyWireSnapshot: (wireRows) => applied.push(wireRows),
      getLocalCount: () => 0,
      getLocalMaxId: () => 0,
    });
    viewer.handleMessage({ type: 'snapshot-start', generation: 1, total: 1 });
    viewer.handleMessage({ type: 'snapshot-start', generation: 2, total: 1 });
    viewer.handleMessage({ type: 'snapshot-rows', generation: 1, rows: [{ id: 1 }] });
    viewer.handleMessage({ type: 'snapshot-rows', generation: 2, rows: [{ id: 2 }] });
    viewer.handleMessage({ type: 'snapshot-end', generation: 1 });
    viewer.handleMessage({ type: 'snapshot-end', generation: 2 });
    expect(applied).toHaveLength(1);
    expect(applied[0]).toEqual([{ id: 2 }]);
  });

  test('pushed rows stream to the viewer and sync mismatch triggers a resync', () => {
    const rows = [buildHostRow(1)];
    const { host, viewerReceived } = createLinkedSessions({ rows });
    host.pushRow(rows[0]);
    expect(viewerReceived.appended).toHaveLength(1);
    expect(viewerReceived.appended[0].id).toBe(1);

    // Viewer count (1 appended) matches the host: sync stays quiet.
    host.sendSync();
    expect(viewerReceived.snapshots).toHaveLength(0);

    // A second host row the viewer never saw: sync detects and resyncs.
    rows.push(buildHostRow(2));
    host.sendSync();
    expect(viewerReceived.snapshots).toHaveLength(1);
    expect(viewerReceived.snapshots[0].map((wireRow) => wireRow.id)).toEqual([1, 2]);
  });

  test('an older viewer receives an ordered snapshot when an unseen pending row completes', () => {
    const first = { ...buildHostRow(1), _pendingRequest: true };
    const second = buildHostRow(2);
    const { host, viewerReceived } = createLinkedSessions({ rows: [first, second] });
    host.handleMessage({ type: 'hello', protocolVersion: np.MIRROR_PROTOCOL_VERSION });
    expect(viewerReceived.snapshots[0].map((row) => row.id)).toEqual([2]);
    host.pushRow(first);
    expect(viewerReceived.appended).toEqual([]);

    first._pendingRequest = false;
    host.pushRow(first, true);
    expect(viewerReceived.appended).toEqual([]);
    expect(viewerReceived.snapshots[1].map((row) => row.id)).toEqual([1, 2]);
  });

  test('paused state changes reach the viewer through sync', () => {
    const rows = [];
    let paused = false;
    const { host, viewerReceived } = createLinkedSessions({ rows, paused: () => paused });
    host.sendSync();
    paused = true;
    host.sendSync();
    expect(viewerReceived.pausedChanges).toEqual([false, true]);
  });

  test('body requests round-trip: cached success and host-side failure', async () => {
    const rows = [buildHostRow(1), buildHostRow(2)];
    const fetchBodyForRow = (rowId) =>
      rowId === 1
        ? Promise.resolve({ content: 'aGVsbG8=', encoding: 'base64' })
        : Promise.reject(new Error('evicted by retention'));
    const { viewer } = createLinkedSessions({ rows, fetchBodyForRow });

    const success = await new Promise((resolve) => {
      viewer.requestBody(1, (error, payload) => resolve({ error, payload }));
    });
    expect(success.error).toBeNull();
    expect(success.payload).toEqual({ content: 'aGVsbG8=', encoding: 'base64' });

    const failure = await new Promise((resolve) => {
      viewer.requestBody(2, (error, payload) => resolve({ error, payload }));
    });
    expect(failure.payload).toBeNull();
    expect(failure.error.message).toBe('evicted by retention');
    await flushAsync();
  });

  test('disconnect fails pending body requests immediately', () => {
    const viewer = np.createMirrorViewerSession({
      postMessage: () => {},
      appendWireRow: () => {},
      applyWireSnapshot: () => {},
      getLocalCount: () => 0,
      getLocalMaxId: () => 0,
    });
    const outcomes = [];
    viewer.requestBody(5, (error) => outcomes.push(error.message));
    viewer.failPendingBodyRequests('The DevTools session disconnected before the response content arrived.');
    expect(outcomes).toEqual(['The DevTools session disconnected before the response content arrived.']);
  });

  test('a throwing transport surfaces to the requestBody caller and leaves no pending entry', () => {
    const viewer = np.createMirrorViewerSession({
      postMessage: () => {
        throw new Error('The DevTools session is disconnected, so response content cannot be retrieved.');
      },
      appendWireRow: () => {},
      applyWireSnapshot: () => {},
      getLocalCount: () => 0,
      getLocalMaxId: () => 0,
    });
    expect(() => viewer.requestBody(1, () => {})).toThrow('session is disconnected');
    const outcomes = [];
    viewer.failPendingBodyRequests('should reach nobody');
    expect(outcomes).toEqual([]);
  });

  test('fetchResponsePayload serves mirror rows through _mirrorFetchBody', async () => {
    const row = np.buildRowFromRequest(np.buildMirrorEntryFromWire(np.serializeRowForMirror(buildHostRow(9))), 9);
    row._reqObj = null;
    row._mirrorFetchBody = () => Promise.resolve({ content: 'hello body', encoding: '' });
    const payload = await np.fetchResponsePayload(row);
    expect(payload.content).toBe('hello body');
    expect(payload.text).toBe('hello body');

    const failingRow = np.buildRowFromRequest(np.buildMirrorEntryFromWire(np.serializeRowForMirror(buildHostRow(10))), 10);
    failingRow._reqObj = null;
    failingRow._mirrorFetchBody = () => Promise.reject(new Error('host gone'));
    await expect(np.fetchResponsePayload(failingRow)).rejects.toThrow(
      'Failed to retrieve response content for request 10: host gone',
    );

    const stalledRow = np.buildRowFromRequest(np.buildMirrorEntryFromWire(np.serializeRowForMirror(buildHostRow(11))), 11);
    stalledRow._reqObj = null;
    stalledRow._mirrorFetchBody = () => new Promise(() => {});
    await expect(np.fetchResponsePayload(stalledRow, 20)).rejects.toThrow(
      'Timed out retrieving response content for request 11',
    );
  });
});

describe('navigation body persistence', () => {
  const liveWaitingRow = () => ({
    responseContentState: 'not-loaded',
    responseContentReason: '',
    responseContentError: null,
    _reqObj: { getContent: () => {} },
  });

  test('marks only live rows still waiting on getContent, and nothing else', () => {
    const waiting = liveWaitingRow();
    const loading = { ...liveWaitingRow(), responseContentState: 'loading' };
    const cached = { ...liveWaitingRow(), responseContentState: 'cached', responseContent: 'body' };
    const embedded = { ...liveWaitingRow(), responseContentState: 'pending-admission' };
    const imported = { responseContentState: 'not-loaded', responseContentReason: '', _reqObj: {} };
    const mirror = {
      responseContentState: 'not-loaded',
      responseContentReason: '',
      _reqObj: null,
      _mirrorFetchBody: () => {},
    };
    const marked = np.markUnfetchedRowsForNavigation([waiting, loading, cached, embedded, imported, mirror, null]);
    expect(marked).toEqual([waiting]);
    expect(waiting.responseContentState).toBe('unavailable');
    expect(waiting.responseContentReason).toBe(np.NAVIGATION_BODY_UNAVAILABLE_REASON);
    expect(waiting._reqObj).toBeNull();
    expect(loading.responseContentState).toBe('loading');
    expect(cached.responseContentState).toBe('cached');
    expect(embedded.responseContentState).toBe('pending-admission');
    expect(imported.responseContentState).toBe('not-loaded');
    expect(mirror.responseContentState).toBe('not-loaded');
    expect(np.markUnfetchedRowsForNavigation(undefined)).toEqual([]);
  });

  test('a marked row rejects retrieval with the navigation reason instead of timing out', async () => {
    const row = np.buildRowFromRequest(
      {
        startedDateTime: '2026-08-21T04:05:06.789Z',
        time: 10,
        request: { method: 'GET', url: 'https://example.test/late', headers: [] },
        response: { status: 200, statusText: 'OK', headers: [], bodySize: 5, content: { mimeType: 'text/plain', size: 5 } },
        timings: {},
        getContent: () => {},
      },
      31,
    );
    expect(row.responseContentState).toBe('not-loaded');
    const marked = np.markUnfetchedRowsForNavigation([row]);
    expect(marked).toEqual([row]);
    await expect(np.cacheResponseContent(row)).rejects.toThrow(
      'The inspected page navigated away before this response body was retrieved.',
    );
  });

  const navigatedEntry = (url, overrides = {}) => ({
    startedDateTime: '2026-12-06T01:02:03.004Z',
    time: 10,
    request: { method: 'GET', url, headers: [] },
    response: { status: 200, statusText: 'OK', headers: [], bodySize: 5, content: { mimeType: 'text/plain', size: 5 } },
    timings: {},
    ...overrides,
  });
  const navigatedRow = (url, id, overrides) => {
    const row = np.buildRowFromRequest({ ...navigatedEntry(url, overrides), getContent: () => {} }, id);
    np.markUnfetchedRowsForNavigation([row]);
    return row;
  };
  const body = (content, encoding = '') => ({ content, encoding });

  test('reads back a navigated body only when the capture names its request unambiguously', async () => {
    const base = 'https://example.test/spa/';
    const named = navigatedRow(base + 'named', 1);
    const repeated = navigatedRow(base + 'repeated', 2);
    const otherStart = navigatedRow(base + 'other-start', 3);
    const otherMethod = navigatedRow(base + 'other-method', 4);
    const unlisted = navigatedRow(base + 'unlisted', 5);
    const empty = navigatedRow(base + 'empty', 6, {
      response: { status: 204, statusText: 'No Content', headers: [], bodySize: 0, content: { mimeType: 'text/plain', size: 0 } },
    });
    const largeSize = np.MAX_RESPONSE_BODY_BYTES + 1;
    const large = navigatedRow(base + 'large', 7, {
      response: { status: 200, statusText: 'OK', headers: [], bodySize: largeSize, content: { mimeType: 'text/plain', size: largeSize } },
    });
    const loading = np.buildRowFromRequest({ ...navigatedEntry(base + 'loading'), getContent: () => {} }, 8);
    loading.responseContentState = 'loading';
    const rows = [named, repeated, otherStart, otherMethod, unlisted, empty, large, loading];
    const entries = [
      navigatedEntry(base + 'named'),
      navigatedEntry(base + 'repeated'),
      navigatedEntry(base + 'repeated', { startedDateTime: '2026-12-06T01:02:04.000Z' }),
      navigatedEntry(base + 'other-start', { startedDateTime: '2026-12-06T01:02:05.000Z' }),
      navigatedEntry(base + 'other-method', { request: { method: 'POST', url: base + 'other-method', headers: [] } }),
      navigatedEntry(base + 'empty'),
      navigatedEntry(base + 'large'),
      navigatedEntry(base + 'loading'),
    ];

    expect(np.planNavigatedBodyReads(rows, entries)).toEqual([named]);
    expect(np.restoreNavigatedBodies(rows, rows.map(() => body('hello')), entries)).toEqual([named]);
    expect(named.responseContentState).toBe('not-loaded');
    expect(named.responseContentReason).toBe('');
    for (const row of [repeated, otherStart, otherMethod, unlisted, empty, large]) {
      expect(row.responseContentState).toBe('unavailable');
      expect(row.responseContentReason).toBe(np.NAVIGATION_BODY_UNAVAILABLE_REASON);
      expect(row._reqObj).toBeNull();
    }
    expect(loading.responseContentState).toBe('loading');
    await expect(np.cacheResponseContent(named)).resolves.toBe(named);
    expect(named.responseContent).toBe('hello');
    // A row is read back once; later calls leave it alone.
    expect(np.planNavigatedBodyReads(rows, entries)).toEqual([]);
    expect(np.restoreNavigatedBodies(rows, rows.map(() => body('hello')), entries)).toEqual([]);
    expect(np.planNavigatedBodyReads(undefined, undefined)).toEqual([]);
    expect(np.restoreNavigatedBodies(undefined, undefined, undefined)).toEqual([]);
  });

  test('a body read back is dropped when the HAR read after it names another request or none', () => {
    const url = 'https://example.test/spa/again';
    const before = [navigatedEntry(url)];
    const replaced = navigatedRow(url, 21);
    expect(np.planNavigatedBodyReads([replaced], before)).toEqual([replaced]);
    // A same-URL request that started while the body was read may own it.
    const after = before.concat(navigatedEntry(url, { startedDateTime: '2026-12-06T01:02:09.000Z' }));
    expect(np.restoreNavigatedBodies([replaced], [body('hello')], after)).toEqual([]);
    // A new document drops the request from the log.
    expect(np.restoreNavigatedBodies([replaced], [body('hello')], [])).toEqual([]);
    // DevTools did not answer the body read.
    expect(np.restoreNavigatedBodies([replaced], [null], before)).toEqual([]);
    expect(replaced.responseContentState).toBe('unavailable');
    expect(replaced.responseContentReason).toBe(np.NAVIGATION_BODY_UNAVAILABLE_REASON);
    expect(replaced._reqObj).toBeNull();
  });

  test('a body read back with another size stays a navigation loss', async () => {
    const url = 'https://example.test/spa/changed';
    const changed = navigatedRow(url, 11);
    expect(np.restoreNavigatedBodies([changed], [body('hello, world')], [navigatedEntry(url)])).toEqual([]);
    expect(changed.responseContentState).toBe('unavailable');
    expect(changed.responseContentReason).toBe(np.NAVIGATION_BODY_UNAVAILABLE_REASON);
    await expect(np.cacheResponseContent(changed)).rejects.toThrow(np.NAVIGATION_BODY_UNAVAILABLE_REASON);

    const imageUrl = 'https://example.test/spa/pixel.png';
    const imageResponse = {
      response: { status: 200, statusText: 'OK', headers: [], bodySize: 4, content: { mimeType: 'image/png', size: 4 } },
    };
    const image = navigatedRow(imageUrl, 12, imageResponse);
    expect(np.restoreNavigatedBodies(
      [image],
      [body('AAECAw==', 'base64')],
      [navigatedEntry(imageUrl, imageResponse)],
    )).toEqual([image]);
    await expect(np.cacheResponseContent(image)).resolves.toBe(image);
    expect(image.responseContentEncoding).toBe('base64');

    const textUrl = 'https://example.test/spa/kana';
    const kana = { response: { status: 200, statusText: 'OK', headers: [], bodySize: 6, content: { mimeType: 'text/plain', size: 6 } } };
    const text = navigatedRow(textUrl, 13, kana);
    expect(np.restoreNavigatedBodies([text], [body('かな')], [navigatedEntry(textUrl, kana)])).toEqual([text]);
    await expect(np.cacheResponseContent(text)).resolves.toBe(text);
    expect(text.responseContent).toBe('かな');
  });

  test('a body read back survives a later URL change and is let go once cached', async () => {
    const url = 'https://example.test/spa/held';
    const held = navigatedRow(url, 14);
    expect(np.restoreNavigatedBodies([held], [body('hello')], [navigatedEntry(url)])).toEqual([held]);
    const reader = held._reqObj;
    expect(np.markUnfetchedRowsForNavigation([held])).toEqual([]);
    expect(held._reqObj).toBe(reader);
    expect(held.responseContentState).toBe('not-loaded');
    await expect(np.cacheResponseContent(held)).resolves.toBe(held);
    expect(held.responseContent).toBe('hello');
    const after = await new Promise((resolve) => reader.getContent((content) => resolve(content)));
    expect(after).toBeNull();
  });
});

describe('selected-rows export scope', () => {
  test('planSelectedExportRows keeps capture order and exact membership', () => {
    const rows = [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }];
    const selection = new Set([rows[3], rows[1]]);
    expect(np.planSelectedExportRows(rows, selection, null)).toEqual([rows[1], rows[3]]);
  });

  test('a single focused row exports when no multi-selection exists', () => {
    const rows = [{ id: 1 }, { id: 2 }];
    expect(np.planSelectedExportRows(rows, new Set(), rows[1])).toEqual([rows[1]]);
    // A stale single selection no longer present in the capture is not exported.
    expect(np.planSelectedExportRows(rows, new Set(), { id: 99 })).toEqual([]);
  });

  test('empty selection plans an empty export', () => {
    expect(np.planSelectedExportRows([{ id: 1 }], new Set(), null)).toEqual([]);
    expect(np.planSelectedExportRows(undefined, new Set(), null)).toEqual([]);
  });

  test('selection that was evicted from the capture is not resurrected', () => {
    const rows = [{ id: 1 }];
    const evicted = { id: 2 };
    expect(np.planSelectedExportRows(rows, new Set([evicted]), null)).toEqual([]);
  });
});

describe('operation label extraction', () => {
  const json = (obj) => ({ mimeType: 'application/json', text: JSON.stringify(obj) });

  test('GraphQL operationName wins over query parsing', () => {
    expect(np.extractOperationLabel(json({ operationName: 'GetOrders', query: 'query Other { x }' }))).toBe('GetOrders');
  });

  test('named and anonymous GraphQL queries parse from the document', () => {
    expect(np.extractOperationLabel(json({ query: 'mutation CreateOrder($in: In!) { createOrder }' }))).toBe('CreateOrder');
    expect(np.extractOperationLabel(json({ query: 'query { viewer { id } }' }))).toBe('query');
    expect(np.extractOperationLabel(json({ query: '{ viewer { id } }' }))).toBe('query');
    expect(np.extractOperationLabel(json({ query: 'subscription OnPing { ping }' }))).toBe('OnPing');
  });

  test('application/graphql bodies parse directly', () => {
    expect(np.extractOperationLabel({ mimeType: 'application/graphql', text: 'query Dashboard { widgets }' })).toBe('Dashboard');
  });

  test('batched GraphQL and JSON-RPC report the first label with a count', () => {
    expect(
      np.extractOperationLabel(json([{ operationName: 'A', query: 'query A{x}' }, { operationName: 'B', query: 'query B{y}' }])),
    ).toBe('A (+1)');
    expect(
      np.extractOperationLabel(json([
        { jsonrpc: '2.0', method: 'eth_blockNumber', id: 1 },
        { jsonrpc: '2.0', method: 'eth_getBalance', id: 2 },
        { jsonrpc: '2.0', method: 'eth_call', id: 3 },
      ])),
    ).toBe('eth_blockNumber (+2)');
  });

  test('JSON-RPC requires the protocol shape, not just a method field', () => {
    expect(np.extractOperationLabel(json({ jsonrpc: '2.0', method: 'user.get', id: 7 }))).toBe('user.get');
    expect(np.extractOperationLabel(json({ method: 'POST', body: 'x' }))).toBe('');
  });

  test('non-candidates and malformed bodies stay blank', () => {
    expect(np.extractOperationLabel(null)).toBe('');
    expect(np.extractOperationLabel({ mimeType: 'application/json', text: '' })).toBe('');
    expect(np.extractOperationLabel({ mimeType: 'text/plain', text: 'query X { a }' })).toBe('');
    expect(np.extractOperationLabel({ mimeType: 'application/json', text: '{"query":broken' })).toBe('');
    expect(np.extractOperationLabel({ mimeType: 'application/json', text: '{"unrelated":1}' })).toBe('');
    expect(np.extractOperationLabel({ mimeType: 'application/json', text: '{"query":"' + 'a'.repeat(262200) + '"}' })).toBe('');
  });

  test('rows built from requests carry the operation label end to end', () => {
    const row = np.buildRowFromRequest(
      {
        startedDateTime: '2026-08-22T01:00:00.000Z',
        time: 12,
        request: {
          method: 'POST',
          url: 'https://api.example.test/graphql',
          headers: [],
          postData: { mimeType: 'application/json', text: '{"operationName":"GetCart","query":"query GetCart{cart}"}' },
        },
        response: { status: 200, statusText: 'OK', headers: [], bodySize: 10, content: { mimeType: 'application/json', size: 10 } },
        timings: {},
        getContent: () => {},
      },
      41,
    );
    expect(row.operation).toBe('GetCart');
    const wire = JSON.parse(JSON.stringify(np.serializeRowForMirror(row)));
    const viewerRow = np.buildRowFromRequest(np.buildMirrorEntryFromWire(wire), wire.id);
    expect(viewerRow.operation).toBe('GetCart');
  });
});

describe('websocket capture pieces', () => {
  test('the wrapper source is self-contained and carries its bounds', () => {
    const source = np.buildWsWrapperSource();
    expect(source.startsWith('(function pageWebSocketWrapper(')).toBe(true);
    expect(source).toContain(')(' + np.WS_QUEUE_CAP + ',' + np.WS_FRAME_PREVIEW_CHARS + ',');
    expect(source).toContain('window.__networkPlusWS__');
    expect(source).toContain("kind: 'ws-open-attempt'");
    // Self-contained: nothing from panel scope may leak into the page code.
    expect(source).not.toContain('state.');
    expect(source).not.toContain('chrome.');
  });

  test('projects only bounded stream fields before returning data through DevTools', () => {
    const vm = require('node:vm');
    const source = np.buildStreamDrainSource('__networkPlusWS__');
    const oversized = 'x'.repeat(3 * 1024 * 1024);
    const window = { __networkPlusWS__: { drain: () => [
      { kind: 'ws-received', at: 1000, socketId: 2, preview: 'safe', unexpected: oversized },
      { kind: 'ws-received', at: 2000, socketId: 2, preview: oversized },
    ] } };
    const result = vm.runInNewContext(source, { window });
    expect(result.length).toBeLessThan(200);
    expect(JSON.parse(result)).toEqual([
      { kind: 'ws-received', at: 1000, socketId: 2, preview: 'safe' },
      { kind: 'ws-received', at: 2000, socketId: 2 },
    ]);
  });

  test('records a WebSocket send only after the native call returns', () => {
    const rejected = new DOMException('Socket is connecting', 'InvalidStateError');
    const nativeResult = Symbol('native result');
    let sentBeforeNativeReturn;
    const send = jest.fn(function (data) {
      if (data === 'too early') throw rejected;
      sentBeforeNativeReturn = window.__networkPlusWS__.drain();
      return nativeResult;
    });
    class SyntheticWebSocket {
      constructor(url) {
        this.url = url;
        this.send = send;
      }
      addEventListener() {}
    }
    const window = { WebSocket: SyntheticWebSocket };
    expect(vm.runInNewContext(np.buildWsWrapperSource(), { window })).toBe('installed');
    const socket = new window.WebSocket('wss://example.test/stream');
    expect(window.__networkPlusWS__.drain()).toEqual([
      expect.objectContaining({ kind: 'ws-open-attempt', socketId: 1 }),
    ]);

    let thrown;
    try {
      socket.send('too early');
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBe(rejected);
    expect(window.__networkPlusWS__.drain()).toEqual([]);

    expect(socket.send('accepted')).toBe(nativeResult);
    expect(sentBeforeNativeReturn).toEqual([]);
    expect(send.mock.calls).toEqual([['too early'], ['accepted']]);
    expect(send.mock.contexts).toEqual([socket, socket]);
    expect(window.__networkPlusWS__.drain()).toEqual([
      expect.objectContaining({ kind: 'ws-sent', socketId: 1, preview: 'accepted' }),
    ]);
  });

  test('keeps a small preview and makes complete WebSocket text available in bounded chunks', () => {
    class SyntheticWebSocket {
      constructor(url) {
        this.url = url;
      }
      addEventListener() {}
      send() {}
    }
    const window = { WebSocket: SyntheticWebSocket };
    const context = vm.createContext({ window, structuredClone });
    const key = 'test-frame-capture-key';
    vm.runInContext(np.buildWsWrapperSource(true, key), context);
    const socket = new window.WebSocket('wss://example.test/stream');
    const capture = window.__networkPlusWS__;
    capture.drain();

    const message = 'a'.repeat(65535) + '🙂tail';
    socket.send(message);
    const [frame] = JSON.parse(vm.runInContext(np.buildStreamDrainSource('__networkPlusWS__'), context));
    expect(frame).toMatchObject({ truncated: true, fullLength: message.length, preview: message.slice(0, 2048) });
    expect(frame.fullId).toMatch(/^[a-z0-9-]+$/);
    expect(capture.readFullFrame('another-reader', frame.fullId, 0)).toBeNull();
    const first = vm.runInContext(np.buildWsFullFrameReadSource(key, frame, 0), context);
    expect(first).toHaveLength(65536);
    expect(first + vm.runInContext(np.buildWsFullFrameReadSource(key, frame, first.length), context)).toBe(message);
    expect(capture.readFullFrame(key, frame.fullId, message.length)).toBeNull();

    capture.setFullCapture(key, false);
    socket.send(message);
    expect(capture.drain()[0].fullId).toBeUndefined();
    capture.configureFullCapture('next-session', true);
    expect(capture.readFullFrame(key, frame.fullId, 0)).toBeNull();
    expect(capture.readFullFrame('next-session', frame.fullId, 0)).toBeNull();
    capture.setEnabled(false);
    socket.send(message);
    expect(capture.drain()).toEqual([]);
  });

  test('never transfers a malformed or oversized full WebSocket chunk from the inspected world', () => {
    const request = np.buildWsFullFrameReadSource('reader', { fullId: 'frame', fullLength: 65537 }, 65536);
    for (const response of ['xy', { payload: 'x' }, undefined]) {
      const window = { __networkPlusWS__: { readFullFrame: () => response } };
      expect(vm.runInNewContext(request, { window })).toBeNull();
    }
    const window = { __networkPlusWS__: { readFullFrame: () => 'x' } };
    expect(vm.runInNewContext(request, { window })).toBe('x');
  });

  test('frame lines carry direction arrows and bounded text trims from the front', () => {
    // Lines show local time, as the Start column does.
    const at = new Date(2026, 7, 22, 1, 2, 3, 456).getTime();
    expect(np.formatWsFrameLine({ kind: 'ws-sent', at, preview: 'hello' })).toBe('↑ 01:02:03.456 hello');
    expect(np.formatWsFrameLine({ kind: 'ws-received', at, preview: 'world' })).toBe('↓ 01:02:03.456 world');
    expect(np.formatWsFrameLine({ kind: 'ws-closed', at, code: 1006, reason: 'gone' })).toBe(
      '— 01:02:03.456 closed (code 1006, gone)',
    );
    let text = '';
    for (let i = 0; i < 10; i++) text = np.appendBoundedWsText(text, 'line-' + i, 40);
    expect(text.startsWith('… earlier frames trimmed …')).toBe(true);
    expect(text.endsWith('line-9')).toBe(true);
    expect(text).not.toContain('line-0');
  });

  test('formats WebSocket JSON without changing captured numbers, keys, or escapes', () => {
    expect(np.planWsMessageJson('{"id":9007199254740993,"id":-0,"nested":[{},1.2e+8,"a\\n"]}').formatted).toBe(
      '{\n  "id": 9007199254740993,\n  "id": -0,\n  "nested": [\n    {},\n    1.2e+8,\n    "a\\n"\n  ]\n}',
    );
    expect(np.planWsMessageJson('{"unfinished":')).toBeNull();
    expect(np.planWsMessageJson('['.repeat(80) + '0' + ']'.repeat(80))).toBeNull();
  });

  test('formats only captured JSON tokens and keeps an incomplete literal verbatim', () => {
    expect(np.planWsMessageJson('{"list":[{"ok":true}],"note":"a\\uD8', true)).toEqual({
      envelope: '',
      formatted: '{\n  "list": [\n    {\n      "ok": true\n    }\n  ],\n  "note": ',
      tail: '"a\\uD8',
    });
    expect(np.planWsMessageJson('{"latency":1.2e-', true)).toMatchObject({ tail: '1.2e-' });
    expect(np.planWsMessageJson('{"ok":tr', true)).toMatchObject({ tail: 'tr' });
    expect(np.planWsMessageJson('{"id":1 2,"message":', true)).toBeNull();
    expect(np.planWsMessageJson('{"nested":[1}', true)).toBeNull();
    expect(np.planWsMessageJson('["invalid\\x', true)).toBeNull();
  });

  test('retains Socket.IO envelopes and respects the inline JSON budget', () => {
    expect(np.planWsMessageJson('42/chat,17["joined",{"success":true}]')).toMatchObject({
      envelope: '42/chat,17',
      formatted: '[\n  "joined",\n  {\n    "success": true\n  }\n]',
    });
    expect(np.planWsMessageJson('\ufeff{"id":1}')).toMatchObject({ formatted: '{\n  "id": 1\n}' });
    expect(np.planWsMessageJson('label={"ok":true}')).toBeNull();
    expect(np.planWsMessageJson('["' + 'x'.repeat(17 * 1024) + '"]')).toBeNull();
    expect(np.planWsMessageJson('[' + '0,'.repeat(2050) + '0]')).toBeNull();
  });

  test.each([
    ['4:::', '{"count":1}', '{\n  "count": 1\n}'],
    ['4:7:/chat:', '[1,true]', '[\n  1,\n  true\n]'],
    ['5:::', '{"name":"demo"}', '{\n  "name": "demo"\n}'],
    ['5:1::', '{"name":"demo"}', '{\n  "name": "demo"\n}'],
    ['5:1+::', '{"name":"demo"}', '{\n  "name": "demo"\n}'],
    ['5:2+:/group/chat:', ' {"name":"demo"}', '{\n  "name": "demo"\n}'],
    ['6:::1+', '["pong"]', '[\n  "pong"\n]'],
    ['6::/chat:17+', '[null]', '[\n  null\n]'],
  ])('formats legacy Socket.IO packet %s and retains the original envelope', (envelope, body, formatted) => {
    expect(np.planWsMessageJson(envelope + body)).toEqual({ envelope, formatted, tail: '' });
  });

  test('formats a truncated legacy Socket.IO preview without guessing malformed or control packets', () => {
    expect(np.planWsMessageJson('5:1+::{"name":"demo","body":"part', true)).toEqual({
      envelope: '5:1+::',
      formatted: '{\n  "name": "demo",\n  "body": ',
      tail: '"part',
    });
    for (const packet of ['1::', '3:::{"x":1}', '5:abc::{"name":"demo"}',
      '5:::[1]', '5:::{"name":}', '6:::1', '6:::["pong"]', '6:::1+{"x":1}', 'prefix 5:::{"name":"demo"}']) {
      expect(np.planWsMessageJson(packet)).toBeNull();
    }
    expect(np.planWsMessageJson('5:::{"text":"' + 'x'.repeat(17 * 1024) + '"}')).toBeNull();
  });

  test('formats bounded SignalR records without changing malformed or escaped text', () => {
    const record = '\u001e';
    expect(np.planWsMessageJson('{"protocol":"json","version":1}' + record)?.formatted)
      .toBe('{\n  "protocol": "json",\n  "version": 1\n}');
    const grouped = '{"id":9007199254740993,"escaped":"\\u001e"}' + record + '{"ok":true}' + record;
    expect(np.planWsMessageJson(grouped)?.formatted)
      .toBe('{\n  "id": 9007199254740993,\n  "escaped": "\\u001e"\n}\n\n{\n  "ok": true\n}');
    expect(np.planWsMessageJson('{"first":1}' + record + '{"body":"part', true))
      .toMatchObject({ formatted: '{\n  "first": 1\n}\n\n{\n  "body": ', tail: '"part' });
    expect(np.planWsMessageJson('{"first":1}' + record + '{"body":true}')).toBeNull();
    expect(np.planWsMessageJson('{"first":1}' + record + 'bad' + record)).toBeNull();
    expect(np.planWsMessageJson(('{}' + record).repeat(17))).toBeNull();
  });

  test('shows printable Unicode in WebSocket JSON and preserves escapes used as literal text or syntax', () => {
    const original = String.raw`{"\u65E5":"\uD83D\uDC4B\uD83D\uDE0A \u2705 \uD83D\uDC69\uD83C\uDFFD\u200D\uD83D\uDD2C","raw":"\\uD83D\\uDC4B \u0022 \u005c \u001e \u202e \ud83d \n"}` + '\u001e';
    const visible = String.raw`{"日":"👋😊 ✅ 👩🏽‍🔬","raw":"\\uD83D\\uDC4B \u0022 \u005c \u001e \u202e \ud83d \n"}` + '\u001e';
    expect(np.getWsMessageDisplayText(original, false)).toBe(visible);
    expect(np.planWsMessageJson(original).formatted).toContain(String.raw`\uD83D\uDC4B`);
    expect(np.getWsMessageDisplayText(String.raw`5:2+::{"name":"\uD83D\uDC4B"}`, false)).toBe('5:2+::{"name":"👋"}');
    expect(np.getWsMessageDisplayText(String.raw`42["\uD83D\uDC4B"]`, false)).toBe('42["👋"]');
  });

  test('uses complete escapes only in truncated WebSocket previews and leaves malformed and raw text intact', () => {
    const prefix = String.raw`{"text":"\uD83D\uDC4B \uD83D\uDC`;
    expect(np.getWsMessageDisplayText(prefix, true)).toBe(String.raw`{"text":"👋 \uD83D\uDC`);
    for (const data of [prefix, String.raw`{"text":"\uD83D\uDC4B",}`, String.raw`plain \uD83D\uDC4B`]) {
      expect(np.getWsMessageDisplayText(data, false)).toBe(data);
    }
    const long = String.raw`{"text":"\uD83D\uDC4B` + 'a'.repeat(17 * 1024) + '"}';
    expect(np.getWsMessageDisplayText(long, false)).toBe(long);
  });

  test('the latest WebSocket history keeps recording after the full HAR frame cap', () => {
    const at = Date.parse('2026-08-22T02:00:00.000Z');
    const row = { method: 'WS' };
    const count = np.HAR_WS_MESSAGE_IMPORT_LIMIT + 5;
    np.ingestWsEvents(Array.from({ length: count }, (_, index) => ({
      kind: index % 2 === 0 ? 'ws-sent' : 'ws-received',
      socketId: 1,
      at,
      preview: String(index),
    })), { variant: 'ws', getRow: () => row });
    expect(row._wsFrames).toHaveLength(np.HAR_WS_MESSAGE_IMPORT_LIMIT);
    expect(row._wsFrames.at(-1).data).toBe(String(np.HAR_WS_MESSAGE_IMPORT_LIMIT - 1));
    expect(row._wsMessages).toHaveLength(100);
    expect(row._wsMessages[0].id).toBe(count - 99);
    expect(row._wsMessages.at(-1)).toMatchObject({ id: count, type: 'send', time: at, data: String(count - 1) });
    expect(row._wsMessagesOmitted).toBe(count - 100);
  });

  // Chat clients such as Copilot send the prompt once, then stream the answer
  // as one received frame per update on the same or a fresh socket.
  const copilotStyleEvents = (at, updates) => [
    { kind: 'ws-sent', socketId: 1, at, preview: '{"protocol":"json","version":1}\u001e' },
    { kind: 'ws-sent', socketId: 1, at: at + 1, preview: '{"target":"chat","message":{"text":"my prompt"}}\u001e' },
    ...Array.from({ length: updates }, (_, index) => ({
      kind: 'ws-received',
      socketId: 1,
      at: at + 2 + index,
      preview: '{"type":1,"target":"update","n":' + (index + 1) + '}\u001e',
    })),
  ];

  test('a long streamed reply cannot push the sent prompt out of the message history', () => {
    const at = Date.parse('2026-12-06T03:00:00.000Z');
    const row = { method: 'WS' };
    np.ingestWsEvents(copilotStyleEvents(at, 150), { variant: 'ws', getRow: () => row });
    expect(row._wsMessages).toHaveLength(100);
    expect(row._wsMessages.filter((frame) => frame.type === 'send').map((frame) => frame.data)).toEqual([
      '{"protocol":"json","version":1}\u001e',
      '{"target":"chat","message":{"text":"my prompt"}}\u001e',
    ]);
    const received = row._wsMessages.filter((frame) => frame.type === 'receive');
    expect(received).toHaveLength(98);
    expect(received[0].data).toContain('"n":53}');
    expect(received.at(-1).data).toContain('"n":150}');
    expect(row._wsMessagesOmitted).toBe(52);
  });

  test('when one direction floods the history, each direction keeps at least its latest 50 frames', () => {
    const at = Date.parse('2026-12-06T03:00:00.000Z');
    const row = { method: 'WS' };
    const events = [
      ...Array.from({ length: 120 }, (_, index) => ({ kind: 'ws-sent', socketId: 1, at: at + index, preview: 's' + index })),
      ...Array.from({ length: 200 }, (_, index) => ({ kind: 'ws-received', socketId: 1, at: at + 200 + index, preview: 'r' + index })),
    ];
    np.ingestWsEvents(events, { variant: 'ws', getRow: () => row });
    const data = (type) => row._wsMessages.filter((frame) => frame.type === type).map((frame) => frame.data);
    expect(data('send')).toEqual(Array.from({ length: 50 }, (_, index) => 's' + (70 + index)));
    expect(data('receive')).toEqual(Array.from({ length: 50 }, (_, index) => 'r' + (150 + index)));
    expect(row._wsMessagesOmitted).toBe(220);
  });

  test('a later prompt on a persistent chat socket keeps the earlier prompt in the message history', () => {
    const at = Date.parse('2026-12-06T03:00:00.000Z');
    const row = { method: 'WS' };
    const turn = (prompt, start) => [
      { kind: 'ws-sent', socketId: 1, at: start, preview: prompt },
      ...Array.from({ length: 150 }, (_, index) => ({
        kind: 'ws-received', socketId: 1, at: start + 1 + index, preview: prompt + '-r' + (index + 1),
      })),
    ];
    np.ingestWsEvents([...turn('p1', at), ...turn('p2', at + 1000)], { variant: 'ws', getRow: () => row });
    expect(row._wsMessages.filter((frame) => frame.type === 'send').map((frame) => frame.data)).toEqual(['p1', 'p2']);
    const received = row._wsMessages.filter((frame) => frame.type === 'receive').map((frame) => frame.data);
    expect(received).toEqual(Array.from({ length: 98 }, (_, index) => 'p2-r' + (53 + index)));
    expect(row._wsMessagesOmitted).toBe(202);
  });

  test('stream memory accounting releases the frame the history actually evicts', () => {
    const at = Date.parse('2026-12-06T03:00:00.000Z');
    const row = { method: 'WS' };
    const charged = [];
    const prompt = 'p'.repeat(600);
    const events = [
      { kind: 'ws-sent', socketId: 1, at, preview: prompt },
      ...Array.from({ length: 100 }, (_, index) => ({ kind: 'ws-received', socketId: 1, at: at + 1 + index, preview: 'r' })),
    ];
    np.ingestWsEvents(events, {
      variant: 'ws',
      getRow: () => row,
      allowMessage: (_row, bytes) => {
        charged.push(bytes);
        return true;
      },
    });
    // The 101st frame replaces the oldest received frame of the same size,
    // not the 600-character prompt, so it costs nothing extra.
    expect(charged.at(-1)).toBe(0);
    expect(row._wsMessages[0].data).toBe(prompt);
    expect(row._wsMessagesOmitted).toBe(1);
  });

  test('HAR import keeps the prompt of a long Copilot-style conversation in the message history', () => {
    const start = Date.parse('2026-12-06T03:00:00.000Z');
    const row = { method: 'GET' };
    const messages = copilotStyleEvents(start, 150).map((event) => ({
      type: event.kind === 'ws-sent' ? 'send' : 'receive',
      time: event.at / 1000,
      opcode: 1,
      data: event.preview,
    }));
    np.applyHarWebSocketMessages(row, messages);
    expect(row._wsMessages).toHaveLength(100);
    expect(row._wsMessages.filter((frame) => frame.type === 'send').map((frame) => frame.data)).toEqual([
      '{"protocol":"json","version":1}\u001e',
      '{"target":"chat","message":{"text":"my prompt"}}\u001e',
    ]);
    expect(row._wsMessages.at(-1).data).toContain('"n":150}');
    expect(row._wsMessagesOmitted).toBe(52);
  });

  test('HAR message history orders mixed epoch units and preserves the latest bounded payload', () => {
    const start = Date.parse('2026-08-22T02:00:00.000Z');
    const row = { method: 'GET' };
    np.applyHarWebSocketMessages(row, [
      { type: 'receive', time: (start + 1000) / 1000, data: 'x'.repeat(2100) },
      { type: 'send', time: start, data: 'first' },
      { type: 'receive', time: (start + 1000) / 1000, opcode: 2, data: 'aQ==' },
    ]);
    expect(row._wsMessages.map(({ type, data }) => [type, data.length])).toEqual([
      ['send', 5], ['receive', 2048], ['receive', 0],
    ]);
    expect(row._wsMessages[1]).toMatchObject({ id: 2, time: start + 1000, truncated: true });
    expect(row._wsMessages[2]).toMatchObject({ id: 3, time: start + 1000, binary: true, bytes: null });
  });

  test('malformed HAR data outside the exported frame cap cannot abort import', () => {
    const messages = Array.from({ length: 1100 }, (_, i) => ({
      type: 'receive', time: 1700000000 + i, data: 'record-' + i,
    }));
    messages.push({ type: 'receive', time: 1700002000, data: { toString: 1 } });
    messages.push({ type: 'send', time: { toString: 1 }, data: 'no-timestamp' });
    const row = { method: 'GET' };
    expect(np.applyHarWebSocketMessages(row, messages)).toBe(np.HAR_WS_MESSAGE_IMPORT_LIMIT);
    expect(row._wsMessages).toHaveLength(100);
    expect(row._wsMessages.at(-1)).toMatchObject({ data: '', time: 1700002000000 });
  });

  test('ingest creates rows on open attempts and threads frames into both directions', () => {
    const at = Date.parse('2026-08-22T02:00:00.000Z');
    const rows = new Map();
    const makeRow = (event) => {
      const row = {
        startedDateTime: new Date(event.at).toISOString(),
        requestPostData: { mimeType: 'text/plain', text: '' },
        responseContent: '',
        responseContentState: 'pending-admission',
        // Real stream rows carry the socket id; it is what keeps a live,
        // growing transcript out of the 32 MiB response cache.
        _wsSocketId: event.socketId,
        size: 0,
        duration: 0,
        statusText: 'Connecting',
      };
      rows.set(event.socketId, row);
      return row;
    };
    const context = { createRow: makeRow, getRow: (id) => rows.get(id) || null };
    const changed = np.ingestWsEvents(
      [
        { kind: 'ws-open-attempt', socketId: 1, url: 'wss://x.test/live', at },
        { kind: 'ws-open', socketId: 1, at: at + 20 },
        { kind: 'ws-sent', socketId: 1, preview: '{"subscribe":true}', at: at + 40 },
        { kind: 'ws-received', socketId: 1, preview: '{"data":1}', at: at + 60 },
        { kind: 'ws-received', socketId: 99, preview: 'orphan', at: at + 70 },
        { kind: 'ws-closed', socketId: 1, code: 1000, reason: '', at: at + 5000 },
        null,
        { kind: 'ws-open', socketId: 'bad' },
      ],
      context,
    );
    const row = rows.get(1);
    expect(changed).toEqual([row]);
    expect(row.requestPostData.text).toContain('↑');
    expect(row.requestPostData.text).toContain('{"subscribe":true}');
    expect(row.responseContent).toContain('connection open');
    expect(row.responseContent).toContain('↓');
    expect(row.responseContent).toContain('closed (code 1000)');
    // A live transcript publishes directly as displayable text: state
    // 'cached' with the decoded text in place, but never entering the
    // response-cache accounting, whose eviction would destroy the frames of
    // a connection that is still open.
    expect(row.responseContentState).toBe('cached');
    expect(row.responseContentText).toBe(row.responseContent);
    expect(row.responseContentBytes).toBeGreaterThan(0);
    expect(row._wsSentCount).toBe(1);
    expect(row._wsReceivedCount).toBe(1);
    expect(row.size).toBe('{"data":1}'.length);
    expect(row.statusText).toBe('Closed');
    expect(row.duration).toBe(5000);
  });
});

describe('markdown copy and HAR websocket import', () => {
  const buildRow = (url, extra) =>
    np.buildRowFromRequest(
      {
        startedDateTime: '2026-08-22T03:00:00.000Z',
        time: 120,
        request: { method: 'GET', url, headers: [], postData: (extra && extra.postData) || null },
        response: {
          status: 503,
          statusText: 'Service Unavailable',
          headers: [],
          bodySize: 42,
          content: { mimeType: 'application/json', size: 42 },
        },
        timings: {},
        getContent: () => {},
      },
      (extra && extra.id) || 61,
    );

  test('single-row markdown renders a titled field table with escaped cells', () => {
    const row = buildRow('https://api.example.test/v1/items');
    row.statusText = 'Service|Unavailable';
    const text = np.formatRowMarkdown(row);
    expect(text.startsWith('### GET https://api.example.test/v1/items')).toBe(true);
    expect(text).toContain('| Field | Value |');
    expect(text).toContain('| Status | 503 Service\\|Unavailable |');
    expect(text).toContain('| Duration |');
    expect(np.escapeMarkdownTableCell('a|b\nc')).toBe('a\\|b c');
  });

  test('markdown copies ride the sanitizer, so query values never reach the clipboard', () => {
    const row = buildRow('https://api.example.test/v1/items?token=SECRET123&x=1');
    const payload = np.buildClipboardPayload('markdown', row, { mode: 'sanitized' });
    expect(payload.mode).toBe('sanitized');
    expect(payload.text).not.toContain('SECRET123');
    expect(payload.text).toContain('token=');
    expect(payload.text).toContain('### GET https://api.example.test/v1/items?');
  });

  test('the operation label appears in markdown when present', () => {
    const row = buildRow('https://api.example.test/graphql', {
      postData: { mimeType: 'application/json', text: '{"operationName":"GetCart","query":"query GetCart{cart}"}' },
    });
    expect(np.formatRowMarkdown(row)).toContain('| Operation | GetCart |');
  });

  test('the multi-row table keeps one line per request', () => {
    const rows = [buildRow('https://a.test/x', { id: 1 }), buildRow('https://b.test/y', { id: 2 })];
    const table = np.formatRowsMarkdownTable(rows);
    const lines = table.split('\n');
    expect(lines[0]).toBe('| # | Method | Status | URL | Duration | Size |');
    expect(lines).toHaveLength(4);
    expect(lines[2]).toContain('| 1 | GET | 503 Service Unavailable | https://a.test/x |');
    expect(lines[3]).toContain('| 2 |');
  });

  test('_webSocketMessages thread into both panes sorted by time, with the limit noted', () => {
    const row = buildRow('wss://api.example.test/live');
    row.responseContent = '';
    row.responseContentState = 'pending-admission';
    const applied = np.applyHarWebSocketMessages(row, [
      { type: 'receive', time: 1755750000.2, opcode: 1, data: '{"pong":1}' },
      { type: 'send', time: 1755750000.1, opcode: 1, data: '{"ping":1}' },
      { type: 'receive', time: 1755750000300, opcode: 2, data: 'AAAA' },
      { type: 'ignored', time: 1, data: 'x' },
      null,
    ]);
    expect(applied).toBe(3);
    expect(row.requestPostData.text).toContain('↑');
    expect(row.requestPostData.text).toContain('{"ping":1}');
    expect(row.responseContent).toContain('{"pong":1}');
    expect(row.responseContent).toContain('[binary frame, 4 base64 chars]');
    expect(row.responseContent.indexOf('{"pong":1}')).toBeLessThan(row.responseContent.indexOf('[binary frame'));
    expect(row.responseContentState).toBe('pending-admission');

    const overflowRow = buildRow('wss://api.example.test/busy');
    overflowRow.responseContent = '';
    const many = Array.from({ length: np.HAR_WS_MESSAGE_IMPORT_LIMIT + 5 }, (_unused, index) => ({
      type: 'receive',
      time: 1755750000 + index,
      opcode: 1,
      data: 'm' + index,
    }));
    expect(np.applyHarWebSocketMessages(overflowRow, many)).toBe(np.HAR_WS_MESSAGE_IMPORT_LIMIT);
    expect(overflowRow.responseContent).toContain(
      'only the first ' + np.HAR_WS_MESSAGE_IMPORT_LIMIT + ' of ' + (np.HAR_WS_MESSAGE_IMPORT_LIMIT + 5) + ' WebSocket messages were imported',
    );
    expect(np.applyHarWebSocketMessages(buildRow('wss://x.test'), [])).toBe(0);
    expect(np.applyHarWebSocketMessages(null, [{ type: 'send', time: 1, data: 'x' }])).toBe(0);
  });
});

describe('edit-and-resend helpers', () => {
  const httpRow = {
    method: 'POST',
    url: 'https://api.example.test/v1/orders?id=1',
    requestHeaders: [
      { name: ':authority', value: 'api.example.test' },
      { name: 'Content-Type', value: 'application/json' },
      { name: 'Authorization', value: 'Bearer abc' },
    ],
    requestPostData: { mimeType: 'application/json', text: '{"q":1}' },
  };

  test('canResendRow gates on protocol and WS rows', () => {
    expect(np.canResendRow(httpRow)).toBe(true);
    expect(np.canResendRow({ method: 'WS', url: 'https://x.test/socket' })).toBe(false);
    expect(np.canResendRow({ method: 'GET', url: 'file:///etc/hosts' })).toBe(false);
    expect(np.canResendRow({ method: 'GET', url: '' })).toBe(false);
    expect(np.canResendRow(null)).toBe(false);
  });

  test('buildResendSpecFromRow copies the request and drops HTTP/2 pseudo-headers', () => {
    const spec = np.buildResendSpecFromRow(httpRow);
    expect(spec.method).toBe('POST');
    expect(spec.url).toBe('https://api.example.test/v1/orders?id=1');
    expect(spec.headers.map((h) => h.name)).toEqual(['Content-Type', 'Authorization']);
    expect(spec.body).toBe('{"q":1}');
    expect(np.buildResendSpecFromRow({ method: 'GET', url: 'https://x.test/' }).body).toBe('');
  });

  test('header lines round-trip and invalid lines are reported', () => {
    const text = np.formatHeaderLines([{ name: 'A', value: 'b' }, { name: 'C', value: 'd: e' }]);
    expect(text).toBe('A: b\nC: d: e');
    const parsed = np.parseHeaderLines('A: b\n\n  C:d: e  \nbroken-line\n');
    expect(parsed.headers).toEqual([{ name: 'A', value: 'b' }, { name: 'C', value: 'd: e' }]);
    expect(parsed.invalidLines).toEqual(['broken-line']);
    expect(np.parseHeaderLines('').headers).toEqual([]);
  });

  test('isBrowserManagedHeaderName covers the fetch-forbidden families', () => {
    for (const name of ['Host', 'cookie', 'Origin', 'Content-Length', 'Sec-Fetch-Mode', 'Proxy-Authorization']) {
      expect(np.isBrowserManagedHeaderName(name)).toBe(true);
    }
    for (const name of ['Content-Type', 'Authorization', 'X-Request-Id']) {
      expect(np.isBrowserManagedHeaderName(name)).toBe(false);
    }
  });

  test('requests only the exact scheme, host, and effective port under review', async () => {
    const permissions = { request: jest.fn().mockResolvedValue(true) };
    await expect(np.requestResendPermission(permissions, np.parseResendUrl('https://x.test/items'))).resolves.toBe(true);
    await np.requestResendPermission(permissions, np.parseResendUrl('http://127.0.0.1:1234/path?secret=fixture'));
    expect(permissions.request.mock.calls).toEqual([
      [{ permissions: ['scripting'], origins: ['https://x.test:443/*'] }],
      [{ permissions: ['scripting'], origins: ['http://127.0.0.1:1234/*'] }],
    ]);
    expect(np.parseResendUrl('https://user:pass@x.test/')).toBeNull();
    expect(np.parseResendUrl('https://')).toBeNull();
  });

  test('passes replay data only to the approved isolated document and filters browser-managed headers', async () => {
    const spec = np.buildResendSpecFromRow(httpRow);
    spec.headers.push({ name: 'Host', value: 'other.test' }, { name: 'Cookie', value: 'browser-owned' });
    const scripting = {
      executeScript: jest.fn()
        .mockResolvedValueOnce([{ documentId: 'verified', result: true }])
        .mockResolvedValueOnce([{ documentId: 'verified', result: { status: 403 } }]),
    };

    await expect(np.runInspectedResend(scripting, 42, spec, () => true)).resolves.toBe(403);
    const [probe, send] = scripting.executeScript.mock.calls.map(([argument]) => argument);
    expect(probe.target).toEqual({ tabId: 42, frameIds: [0] });
    expect(probe.world).toBe('ISOLATED');
    expect(probe.args).toEqual(['https://api.example.test', expect.any(String)]);
    expect(send.target).toEqual({ tabId: 42, documentIds: ['verified'] });
    expect(send.world).toBe('ISOLATED');
    expect(send.args).toEqual([
      { ...spec, headers: [['Content-Type', 'application/json'], ['Authorization', 'Bearer abc']], credentials: true },
      probe.args[0],
      probe.args[1],
    ]);
  });

  test.each([
    [{ documentId: 'verified', result: false }, true, 'resendErrSiteMismatch'],
    [{ documentId: 'verified', result: true }, false, 'resendErrDocumentChanged'],
    [{ result: true }, true, 'resendErrUnavailable'],
  ])('rejects an unsafe or cancelled probe without injecting the request', async (probe, current, reason) => {
    const scripting = { executeScript: jest.fn().mockResolvedValue([probe]) };
    await expect(np.runInspectedResend(scripting, 42, np.buildResendSpecFromRow(httpRow), () => current))
      .rejects.toThrow(reason);
    expect(scripting.executeScript).toHaveBeenCalledTimes(1);
  });
});

// The suites above reset the shared document mock, so applyLanguage's walk over
// [data-i18n] has nothing to iterate. Hand it an empty node list before every
// language switch these tests make.
function switchTestLanguage(language) {
  document.querySelectorAll.mockImplementation(() => []);
  np.applyLanguage(language);
}

describe('jwt decoding and display', () => {
  const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const makeToken = (payload, header = { alg: 'HS256', typ: 'JWT' }, signature = 'sig-Az_09') =>
    b64url(header) + '.' + b64url(payload) + '.' + signature;

  test('decodeJwt decodes header and payload without verifying', () => {
    const token = makeToken({ sub: 'user-1', exp: 1755750000, name: '試験ユーザー' });
    const decoded = np.decodeJwt(token);
    expect(decoded.header).toEqual({ alg: 'HS256', typ: 'JWT' });
    expect(decoded.payload.sub).toBe('user-1');
    expect(decoded.payload.name).toBe('試験ユーザー');
    expect(decoded.signaturePresent).toBe(true);
  });

  test('decodeJwt rejects non-JWT shapes', () => {
    expect(np.decodeJwt('')).toBeNull();
    expect(np.decodeJwt('a.b')).toBeNull();
    expect(np.decodeJwt('eyJ.x.y')).toBeNull();
    expect(np.decodeJwt(b64url({ notalg: 1 }) + '.' + b64url({ a: 1 }) + '.s')).toBeNull();
    expect(np.decodeJwt(makeToken({ a: 1 }).slice(0, 20))).toBeNull();
    expect(np.decodeJwt('x'.repeat(np.JWT_MAX_TOKEN_CHARS + 1))).toBeNull();
    const unsigned = b64url({ alg: 'none' }) + '.' + b64url({ a: 1 }) + '.';
    expect(np.decodeJwt(unsigned).signaturePresent).toBe(false);
  });

  test('findJwtsInHeaders extracts tokens from header values and dedupes', () => {
    const token = makeToken({ exp: 1755750000 });
    const findings = np.findJwtsInHeaders([
      { name: 'Authorization', value: 'Bearer ' + token },
      { name: 'X-Duplicate', value: token },
      { name: 'Accept', value: 'application/json' },
      { name: 'X-Not-Jwt', value: 'eyJ%%%%broken' },
    ]);
    expect(findings).toHaveLength(1);
    expect(findings[0].headerName).toBe('Authorization');
    expect(findings[0].decoded.payload.exp).toBe(1755750000);
    expect(np.findJwtsInHeaders([])).toEqual([]);
    expect(np.findJwtsInHeaders(null)).toEqual([]);
  });

  test('expiry state and claim times humanize around now', () => {
    const now = 1755750000000;
    expect(np.getJwtExpiryState({ exp: now / 1000 - 300 }, now)).toEqual({ expired: true, label: 'expired 5 min ago' });
    expect(np.getJwtExpiryState({ exp: now / 1000 + 7200 }, now)).toEqual({ expired: false, label: 'expires in 2 h' });
    expect(np.getJwtExpiryState({}, now)).toEqual({ expired: false, label: '' });
    expect(np.describeJwtEpochClaim('exp', now / 1000 + 90, now)).toContain('(expires in 2 min)');
    expect(np.describeJwtEpochClaim('iat', now / 1000 - 45, now)).toContain('(45 s ago)');
    expect(np.describeJwtEpochClaim('exp', undefined, now)).toBeNull();
  });

  test('createJwtDetailsSection renders decoded sections with the non-verification note', () => {
    // The loadViewPreset suite earlier in this file runs jest.resetAllMocks(),
    // which strips the setup.js createElement implementation for everything
    // after it; reinstall a local element factory before touching the DOM.
    const makeEl = () => ({
      className: '',
      textContent: '',
      style: {},
      appendChild: jest.fn(),
      setAttribute: jest.fn(),
      addEventListener: jest.fn(),
      classList: { add: jest.fn(), remove: jest.fn(), contains: jest.fn(() => false) },
    });
    document.createElement.mockImplementation(makeEl);
    document.createElement.mockClear();
    const expired = makeToken({ exp: Math.floor(Date.now() / 1000) - 600, sub: 'user-1' });
    const section = np.createJwtDetailsSection([{ name: 'Authorization', value: 'Bearer ' + expired }]);
    expect(section).not.toBeNull();
    const created = document.createElement.mock.results.map((result) => result.value);
    const summary = created.find((el) => String(el.textContent).startsWith('JWT in Authorization'));
    expect(summary).toBeDefined();
    expect(summary.textContent).toContain('expired');
    expect(summary.classList.add).toHaveBeenCalledWith('jwt-expired');
    const note = created.find((el) => el.className === 'jwt-note');
    expect(note.textContent).toContain('Decoded locally for display; the signature is not verified.');
    const codeBlocks = created.filter((el) => el.className === 'code-block');
    expect(codeBlocks.some((el) => String(el.textContent).includes('"sub": "user-1"'))).toBe(true);
    expect(np.createJwtDetailsSection([{ name: 'Accept', value: 'text/html' }])).toBeNull();
  });

  test('splitJwtRuns names the three segments and rejoins to the value verbatim', () => {
    const token = makeToken({ exp: 1755750000 });
    const value = 'Bearer ' + token;
    const runs = np.splitJwtRuns(value);
    // The tinting must not change what the row holds: the runs are the value.
    expect(runs.map((run) => run.text).join('')).toBe(value);
    expect(runs.map((run) => run.jwt)).toEqual([false, true]);
    expect(runs[1].segments).toHaveLength(3);
    expect(runs[1].segments.join('.')).toBe(token);
    // Two tokens in one value, and the text between them, all survive.
    const pair = 'a=' + token + '; b=' + token.replace('sig-Az_09', 'sig-Bz_19');
    const pairRuns = np.splitJwtRuns(pair);
    expect(pairRuns.map((run) => run.text).join('')).toBe(pair);
    expect(pairRuns.filter((run) => run.jwt)).toHaveLength(2);
    // A value with no decodable token is one plain run, so the delimiter
    // rendering every other value uses is what paints it.
    expect(np.splitJwtRuns('Bearer abc.def.ghi')).toEqual([{ jwt: false, text: 'Bearer abc.def.ghi' }]);
    expect(np.splitJwtRuns('eyJ%%%%broken')).toEqual([{ jwt: false, text: 'eyJ%%%%broken' }]);
    expect(np.splitJwtRuns('')).toEqual([{ jwt: false, text: '' }]);
    expect(np.splitJwtRuns(null)).toEqual([{ jwt: false, text: '' }]);
  });

  test('the chip time reads in two units and writes them per language', () => {
    expect(np.formatJwtChipDelta(2 * 3600000 + 14 * 60000)).toBe('2h 14m');
    expect(np.formatJwtChipDelta(-(3 * 86400000 + 4 * 3600000))).toBe('3d 4h');
    // A trailing zero unit ends the reading rather than padding it out.
    expect(np.formatJwtChipDelta(3 * 86400000)).toBe('3d');
    expect(np.formatJwtChipDelta(90 * 1000)).toBe('1m 30s');
    expect(np.formatJwtChipDelta(0)).toBe('0s');
    switchTestLanguage('ja');
    // Japanese writes the units without a separator between them.
    expect(np.formatJwtChipDelta(2 * 3600000 + 14 * 60000)).toBe('2時間14分');
    expect(np.formatJwtChipDelta(-(3 * 86400000))).toBe('3日');
    switchTestLanguage('en');
  });

  test('the expiry chip appears only for a decodable token that states an exp', () => {
    const now = 1755750000000;
    const future = makeToken({ exp: now / 1000 + 2 * 3600 + 14 * 60 });
    const past = makeToken({ exp: now / 1000 - 3 * 86400 });
    expect(np.planJwtExpiryChip('Bearer ' + future, now)).toEqual({
      expired: false,
      text: 'JWT · expires in 2h 14m',
    });
    expect(np.planJwtExpiryChip('Bearer ' + past, now)).toEqual({ expired: true, text: 'JWT · expired 3d ago' });
    // No exp, no token, and a token-shaped string that does not decode each
    // yield no chip: an empty chip would read as "never expires".
    expect(np.planJwtExpiryChip('Bearer ' + makeToken({ sub: 'user-1' }), now)).toBeNull();
    expect(np.planJwtExpiryChip('Bearer abc.def.ghi', now)).toBeNull();
    expect(np.planJwtExpiryChip('application/json', now)).toBeNull();
    expect(np.planJwtExpiryChip('', now)).toBeNull();
    switchTestLanguage('ja');
    expect(np.planJwtExpiryChip('Bearer ' + future, now).text).toBe('JWT · あと2時間14分で失効');
    expect(np.planJwtExpiryChip('Bearer ' + past, now).text).toBe('JWT · 3日前に失効');
    switchTestLanguage('en');
  });
});

describe('per-row value copy and the cookie header summary', () => {
  // The names the GRIDS really build, never idealised ones. The previous gate
  // was a denylist over the DISPLAY key, and this suite passed while the pane
  // leaked because it only ever asked about 'Authorization' and 'Set-Cookie':
  // the Response > Cookies rows are keyed 'Set-Cookie #1', a Request > Cookies
  // key is whatever parseCookieHeader read out of the header, and a header key
  // is row.requestHeaders' own casing. Every name below reached the clipboard
  // verbatim under that gate.
  const ROW_COOKIE_HEADER =
    'JSESSIONID=ABCDEF0123456789SECRET; remember_me=rm-secret-token-value; _ga=GA1.2.3.4; __proto__=poison';
  const ROW_REQUEST_HEADERS = [
    { name: 'Accept', value: 'application/json' },
    { name: 'Authorization', value: 'Bearer HEADER-SECRET-TOKEN' },
    { name: 'X-Api-Key', value: 'XAPI-SECRET-KEY' },
    { name: 'x-internal-trace', value: 'TRACE-SECRET-42' },
    { name: 'Referer', value: 'https://ref.example.test/page?token=REFERER-SECRET' },
    { name: 'Content-Type', value: 'application/json; charset=utf-8' },
  ];

  test('a header row copies exactly what sanitizeHeaders leaves, name by captured name', () => {
    // The contract, stated as an identity rather than as a list of verdicts:
    // the row copy is never less redacted than the pane's Copy sanitized.
    for (const header of ROW_REQUEST_HEADERS) {
      const sanitized = np.sanitizeHeaders([header]).value[0].value;
      expect([header.name, np.planKvCopyValue('header', header.name, header.value)]).toEqual([
        header.name,
        { masked: sanitized !== header.value, text: sanitized },
      ]);
    }
    // Two of those the old denylist gate handed over in full: a private header
    // it had never heard of, and a Referer whose query carries the secret.
    expect(np.planKvCopyValue('header', 'x-internal-trace', 'TRACE-SECRET-42')).toEqual({
      masked: true,
      text: np.REDACTION_MARKER,
    });
    expect(
      np.planKvCopyValue('header', 'Referer', 'https://ref.example.test/page?token=REFERER-SECRET').text,
    ).not.toContain('REFERER-SECRET');
    // The allowlist still lets a safe header through, so the control is still
    // worth pressing on the rows a reader actually wants.
    expect(np.planKvCopyValue('header', 'Content-Type', 'application/json; charset=utf-8')).toEqual({
      masked: false,
      text: 'application/json; charset=utf-8',
    });
    expect(np.planKvCopyValue('header', 'Accept', 'text/html')).toEqual({ masked: false, text: 'text/html' });
  });

  test('a cookie row redacts its value whatever the cookie is called', () => {
    const parsed = np.parseCookieHeader(ROW_COOKIE_HEADER);
    // These are the four keys the Request > Cookies grid builds, and none of
    // them is a name any sensitivity heuristic recognises.
    expect(parsed.map((cookie) => cookie.name)).toEqual(['JSESSIONID', 'remember_me', '_ga', '__proto__']);
    for (const cookie of parsed) {
      expect([cookie.name, np.planKvCopyValue('cookie', cookie.name, cookie.value)]).toEqual([
        cookie.name,
        { masked: true, text: np.REDACTION_MARKER },
      ]);
      // The masked text is never the value that was on screen.
      expect(np.planKvCopyValue('cookie', cookie.name, cookie.value).text).not.toContain(cookie.value);
    }
  });

  test('a counter in the display key cannot loosen the gate', () => {
    // Response > Cookies renders 'Set-Cookie #1'; normalizeSensitiveKey read
    // that as 'setcookie1' and matched nothing, so the whole Set-Cookie header
    // was copied. The gate is handed the captured header name now, and the
    // decorated label redacts either way because the allowlist fails closed.
    const value = 'JSESSIONID=ABCDEF0123456789SECRET; Path=/; HttpOnly';
    for (const name of ['Set-Cookie', 'set-cookie', 'Set-Cookie #1', 'Set-Cookie #12']) {
      expect([name, np.planKvCopyValue('header', name, value)]).toEqual([
        name,
        { masked: true, text: np.REDACTION_MARKER },
      ]);
    }
  });

  test('a query row redacts, a plain row copies its own reading, an unstated kind fails closed', () => {
    expect(np.planKvCopyValue('query', 'access_token', 'QUERY-SECRET-TOKEN')).toEqual({
      masked: true,
      text: np.REDACTION_MARKER,
    });
    // 'plain' is the one kind that copies verbatim, and only panel-computed
    // rows declare it: a formatted duration, a method, a decoded JWT claim.
    expect(np.planKvCopyValue('plain', 'wait', '20 ms')).toEqual({ masked: false, text: '20 ms' });
    expect(np.planKvCopyValue('plain', 'Method', null)).toEqual({ masked: false, text: '' });
    // A kind nobody declared — a typo, or a grid added later that forgot to
    // say what its rows are — is treated as a cookie and redacts.
    for (const kind of [undefined, null, '', 'timing', 'info']) {
      expect([kind, np.planKvCopyValue(kind, 'wait', '20 ms')]).toEqual([
        kind,
        { masked: true, text: np.REDACTION_MARKER },
      ]);
    }
  });

  test('the cookie header summary counts exactly the rows the Cookies tab lists', () => {
    const header = Array.from({ length: 14 }, (_unused, index) => 'c' + index + '=x').join('; ');
    const parsed = np.parseCookieHeader(header);
    expect(parsed).toHaveLength(14);
    expect(np.formatCookieHeaderSummary(parsed.length)).toBe('14 cookies — open Cookies');
    expect(np.formatCookieHeaderSummary(np.parseCookieHeader('only=1').length)).toBe('1 cookie — open Cookies');
    expect(np.formatCookieHeaderSummary(1234)).toBe('1,234 cookies — open Cookies');
    switchTestLanguage('ja');
    expect(np.formatCookieHeaderSummary(14)).toBe('14 件の Cookie — Cookies を開く');
    expect(np.formatCookieHeaderSummary(1)).toBe('1 件の Cookie — Cookies を開く');
    switchTestLanguage('en');
  });
});

describe('set-cookie parsing for the Cookies tables', () => {
  test('a Set-Cookie header splits into its pair and its attributes', () => {
    const parsed = np.parseSetCookieHeader(
      'session=a1b2c3; Domain=.example.test; Path=/checkout; Expires=Wed, 09 Sep 2026 09:00:01 GMT;' +
        ' Secure; HttpOnly; SameSite=Lax; Partitioned',
    );
    expect(parsed.name).toBe('session');
    expect(parsed.value).toBe('a1b2c3');
    expect(parsed.domain).toBe('.example.test');
    expect(parsed.path).toBe('/checkout');
    expect(parsed.expires).toBe('Wed, 09 Sep 2026 09:00:01 GMT');
    expect(parsed.secure).toBe(true);
    expect(parsed.httpOnly).toBe(true);
    expect(parsed.sameSite).toBe('Lax');
    expect(parsed.partitioned).toBe(true);
    expect(np.planSetCookieFlags(parsed)).toEqual(['Secure', 'HttpOnly', 'SameSite=Lax', 'Partitioned']);
  });

  test('attribute names are case-insensitive and the last one wins', () => {
    // Every one of these is a name a server really sends, and a case-sensitive
    // reading would have shown the cookie as having no attributes at all.
    const shouted = np.parseSetCookieHeader('id=1; DOMAIN=a.test; path=/x; SECURE; httponly; samesite=None; PARTITIONED');
    expect(shouted.domain).toBe('a.test');
    expect(shouted.path).toBe('/x');
    expect(shouted.secure).toBe(true);
    expect(shouted.httpOnly).toBe(true);
    expect(shouted.sameSite).toBe('None');
    expect(shouted.partitioned).toBe(true);
    // A repeated attribute takes its last value, the rule a browser applies.
    expect(np.parseSetCookieHeader('id=1; Path=/a; Path=/b').path).toBe('/b');
    // Whitespace and an empty run between semicolons are not attributes.
    expect(np.parseSetCookieHeader('id=1;;  ; Secure ').secure).toBe(true);
  });

  test('only the first = splits the pair, and a name-only cookie keeps its name', () => {
    // A base64 pad and a JWT both carry '=' inside the value; splitting on the
    // last one, or on every one, loses the tail of the value.
    const padded = np.parseSetCookieHeader('sig=YWJjZA==; Path=/');
    expect(padded.name).toBe('sig');
    expect(padded.value).toBe('YWJjZA==');
    expect(padded.path).toBe('/');
    // The same reading parseCookieHeader gives the request side, so the two
    // tables agree about what a malformed cookie is and neither drops a row
    // its tab already counted.
    const bare = np.parseSetCookieHeader('justaname; Secure');
    expect([bare.name, bare.value]).toEqual(['justaname', '']);
    expect(np.parseCookieHeader('justaname')[0]).toEqual({ name: 'justaname', value: '' });
    expect(np.parseSetCookieHeader('')).toMatchObject({ name: '', value: '' });
    expect(np.parseSetCookieHeader(null)).toMatchObject({ name: '', value: '' });
    // An attribute with no value is a flag; one the parser does not know is
    // ignored rather than becoming a row of its own.
    expect(np.parseSetCookieHeader('id=1; Priority=High; Secure')).toMatchObject({ secure: true, value: '1' });
  });

  test('a quoted value keeps its quotes, and the reading sits beside them', () => {
    // RFC 6265 does not allow a ';' inside a quoted value, so the ';' split is
    // safe. The captured bytes stay the value — the cell renders them and the
    // clipboard carries them — and the unquoted reading is never either.
    const quoted = np.parseSetCookieHeader('pref="a=b c"; Path=/');
    expect(quoted.value).toBe('"a=b c"');
    expect(quoted.quoted).toBe(true);
    expect(quoted.unquoted).toBe('a=b c');
    expect(quoted.path).toBe('/');
    const plain = np.parseSetCookieHeader('pref=ab');
    expect([plain.quoted, plain.unquoted]).toEqual([false, 'ab']);
    // One quote is not a quoted value, and neither is a lone '"'.
    expect(np.parseSetCookieHeader('pref="ab')).toMatchObject({ quoted: false, unquoted: '"ab' });
    expect(np.parseSetCookieHeader('pref="')).toMatchObject({ quoted: false, unquoted: '"' });
  });

  test('a Max-Age reads as an instant only when the response dates it', () => {
    const cookie = np.parseSetCookieHeader('id=1; Max-Age=3600');
    expect(np.planCookieExpiry(cookie, 'Wed, 02 Sep 2026 09:00:01 GMT')).toEqual({
      source: 'max-age',
      maxAge: '3600',
      expires: '',
      computed: 'Wed, 02 Sep 2026 10:00:01 GMT',
    });
    // No date header, an unparseable one, or a Max-Age that is not an integer:
    // the literal stands alone rather than the panel guessing an instant.
    for (const anchor of ['', null, undefined, 'not a date']) {
      expect([anchor, np.planCookieExpiry(cookie, anchor).computed]).toEqual([anchor, '']);
      expect([anchor, np.planCookieExpiry(cookie, anchor).maxAge]).toEqual([anchor, '3600']);
    }
    for (const bad of ['soon', '3600.5', '1e3', '']) {
      const plan = np.planCookieExpiry(np.parseSetCookieHeader('id=1; Max-Age=' + bad), 'Wed, 02 Sep 2026 09:00:01 GMT');
      expect([bad, plan.computed]).toEqual([bad, '']);
    }
    // A negative Max-Age is an immediate expiry, and it dates backwards.
    expect(
      np.planCookieExpiry(np.parseSetCookieHeader('id=1; Max-Age=-1'), 'Wed, 02 Sep 2026 09:00:01 GMT').computed,
    ).toBe('Wed, 02 Sep 2026 09:00:00 GMT');
    // A duration past the largest time value JavaScript can hold would render
    // as the string 'Invalid Date'; it states the literal instead.
    expect(
      np.planCookieExpiry(np.parseSetCookieHeader('id=1; Max-Age=99999999999999'), 'Wed, 02 Sep 2026 09:00:01 GMT'),
    ).toMatchObject({ source: 'max-age', computed: '' });
  });

  test('Max-Age wins over Expires for the computed instant, and the sent Expires is kept', () => {
    // Both attributes present: the browser's rule decides what the computed
    // line reads from, but the Expires the response sent is still what the
    // header carried, so the plan keeps it rather than rendering less than
    // the captured header holds.
    const both = np.parseSetCookieHeader('id=1; Expires=Wed, 09 Sep 2026 09:00:01 GMT; Max-Age=60');
    expect(np.planCookieExpiry(both, 'Wed, 02 Sep 2026 09:00:01 GMT')).toEqual({
      source: 'max-age',
      maxAge: '60',
      expires: 'Wed, 09 Sep 2026 09:00:01 GMT',
      computed: 'Wed, 02 Sep 2026 09:01:01 GMT',
    });
    // And without an anchor the sent Expires still rides along with the
    // Max-Age literal.
    expect(np.planCookieExpiry(both, '')).toEqual({
      source: 'max-age',
      maxAge: '60',
      expires: 'Wed, 09 Sep 2026 09:00:01 GMT',
      computed: '',
    });
    // Expires is shown verbatim — it is an absolute instant already, so there
    // is nothing to compute and nothing to mark.
    expect(np.planCookieExpiry(np.parseSetCookieHeader('id=1; Expires=Wed, 09 Sep 2026 09:00:01 GMT'), '')).toEqual({
      source: 'expires',
      maxAge: '',
      expires: 'Wed, 09 Sep 2026 09:00:01 GMT',
      computed: '',
    });
    // A date Date.parse rejects is still what the response sent: the raw
    // string, never the string 'Invalid Date'.
    expect(np.planCookieExpiry(np.parseSetCookieHeader('id=1; Expires=yesterday'), '')).toMatchObject({
      source: 'expires',
      expires: 'yesterday',
      computed: '',
    });
    // A session cookie states neither, and the cell says so rather than
    // rendering as empty.
    expect(np.planCookieExpiry(np.parseSetCookieHeader('id=1; Path=/'), 'Wed, 02 Sep 2026 09:00:01 GMT')).toEqual({
      source: 'none',
      maxAge: '',
      expires: '',
      computed: '',
    });
  });

  test('every row a cookie table lists still redacts through its own gate', () => {
    // The tables replaced two kv grids; the gate did not move with them. The
    // response table hands the sanitizer the CAPTURED header name and the
    // CAPTURED header bytes, never the cookie name or value it parsed out.
    const captured = 'session=a1b2c3SECRET; Path=/; Secure; HttpOnly; SameSite=Lax';
    const cookie = np.parseSetCookieHeader(captured);
    expect(cookie.name).toBe('session');
    expect(np.planKvCopyValue('header', 'Set-Cookie', captured)).toEqual({
      masked: true,
      text: np.REDACTION_MARKER,
    });
    // And the piece the row renders would have been let through by that gate:
    // 'session' is a name no allowlist entry covers, but neither is it the
    // name the row states, so the difference is what this test pins.
    expect(np.planKvCopyValue('header', cookie.name, cookie.value).text).toBe(np.REDACTION_MARKER);
    // The request table's rows go through the cookie gate, which redacts every
    // value unconditionally whatever the cookie is called.
    for (const parsed of np.parseCookieHeader('a=1; __proto__=poison; constructor=x')) {
      expect([parsed.name, np.planKvCopyValue('cookie', parsed.name, parsed.value)]).toEqual([
        parsed.name,
        { masked: true, text: np.REDACTION_MARKER },
      ]);
    }
  });
});

describe('sse capture pieces', () => {
  test('buildSseWrapperSource is a self-contained page IIFE with the shared caps', () => {
    const source = np.buildSseWrapperSource();
    expect(source.startsWith('(function pageEventSourceWrapper(')).toBe(true);
    expect(source).toContain(')(' + np.WS_QUEUE_CAP + ',' + np.WS_FRAME_PREVIEW_CHARS + ',');
    expect(source).toContain('window.__networkPlusSSE__');
    expect(source).toContain("kind: 'ws-open-attempt'");
    expect(source).toContain("kind: 'ws-received'");
    expect(source).toContain('Wrapped.prototype = Native.prototype;');
    // Observation only: the wrapped addEventListener always forwards to the native one.
    expect(source).toContain('return nativeAdd(type, listener, options);');
    expect(source).toContain('source.close = function () {');
  });

  describe('fetch event streams', () => {
    const STREAM_URL = 'https://api.example.test/v1/subscribe';
    const encoder = new TextEncoder();
    // A network response keeps url, redirected and type in internal slots;
    // a constructed stand-in pins them on the object instead.
    const streamResponse = (chunks, options = {}) => {
      const hooks = { cancelled: undefined };
      const queue = chunks.map((chunk) => (typeof chunk === 'string' ? encoder.encode(chunk) : chunk));
      const bytes = Buffer.concat(queue.map((chunk) => Buffer.from(chunk)));
      const body = new ReadableStream({
        pull(controller) {
          if (queue.length > 0) controller.enqueue(queue.shift());
          else if (options.error) controller.error(options.error);
          else if (!options.open) controller.close();
        },
        cancel(reason) {
          hooks.cancelled = reason;
        },
      });
      const response = new Response(body, {
        status: options.status || 200,
        statusText: options.statusText ?? 'OK',
        headers: { 'content-type': options.contentType || 'text/event-stream; charset=utf-8', 'x-trace': 'abc' },
      });
      Object.defineProperty(response, 'url', { value: options.url || STREAM_URL });
      Object.defineProperty(response, 'redirected', { value: true });
      Object.defineProperty(response, 'type', { value: 'cors' });
      return { response, hooks, bytes };
    };
    const pageWindow = (results, extra = {}) => {
      const calls = [];
      const win = { Response, ReadableStream, TextDecoder, ...extra };
      if (!('top' in extra)) win.top = win;
      win.fetch = function () {
        calls.push({ self: this, args: Array.from(arguments) });
        const next = results.shift();
        return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
      };
      const install = () => new Function('window', 'return ' + np.buildSseWrapperSource())(win);
      return { win, calls, install };
    };
    const drain = (win) => win.__networkPlusSSE__.drain().map(({ at, ...event }) => {
      expect(Number.isFinite(at)).toBe(true);
      return event;
    });
    const opened = (socketId = 1) => [
      { kind: 'ws-open-attempt', socketId, url: STREAM_URL, protocols: '', transport: 'fetch' },
      { kind: 'ws-open', socketId },
    ];
    const received = (preview, socketId = 1) => ({ kind: 'ws-received', socketId, preview });

    test('records each event the page reads while the page gets the same bytes and response', async () => {
      const stream = streamResponse([
        ': keep-alive\n\n',
        'data: hel',
        'lo\n\nevent: update\r\ndata: {"n":1}\r\n\r',
        '\ndata: line1\ndata:line2\n\nid: 7\nretry: 10\n\n',
        new Uint8Array([...encoder.encode('data: caf'), 0xc3]),
        new Uint8Array([0xa9, 0x0a, 0x0a]),
        'data: cr-only\r\rdata\n\n',
        'data: unterminated',
      ]);
      const page = pageWindow([stream.response]);
      expect(page.install()).toBe('installed');
      const init = { headers: { accept: 'text/event-stream' } };
      const response = await page.win.fetch(STREAM_URL, init);
      expect(page.calls).toEqual([{ self: page.win, args: [STREAM_URL, init] }]);
      expect(response).not.toBe(stream.response);
      expect(response).toBeInstanceOf(Response);
      expect([response.status, response.statusText, response.ok, response.url, response.redirected, response.type])
        .toEqual([200, 'OK', true, STREAM_URL, true, 'cors']);
      expect(response.headers.get('x-trace')).toBe('abc');
      expect(response.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
      const copy = response.clone();
      expect([copy.url, copy.redirected, copy.type]).toEqual([STREAM_URL, true, 'cors']);
      const [bytes, copied] = await Promise.all([response.arrayBuffer(), copy.arrayBuffer()]);
      expect(Buffer.from(bytes).equals(stream.bytes)).toBe(true);
      expect(Buffer.from(copied).equals(stream.bytes)).toBe(true);
      // Comments, id/retry-only blocks and the unterminated tail are not events.
      expect(drain(page.win)).toEqual([
        ...opened(),
        received('hello'),
        received('update: {"n":1}'),
        received('line1\nline2'),
        received('café'),
        received('cr-only'),
        received(''),
        { kind: 'ws-closed', socketId: 1 },
      ]);
    });

    test('shows a stream while it is open, and a page cancel closes the network stream', async () => {
      const stream = streamResponse(['data: first\n\n'], { open: true });
      const page = pageWindow([stream.response]);
      page.install();
      const response = await page.win.fetch(STREAM_URL);
      const reader = response.body.getReader();
      const first = await reader.read();
      expect(new TextDecoder().decode(first.value)).toBe('data: first\n\n');
      expect(drain(page.win)).toEqual([...opened(), received('first')]);
      // The page cancels while its next read still waits for the network.
      const waiting = reader.read();
      await reader.cancel('page closed the stream');
      expect(await waiting).toEqual({ done: true, value: undefined });
      expect(stream.hooks.cancelled).toBe('page closed the stream');
      expect(drain(page.win)).toEqual([{ kind: 'ws-closed', socketId: 1 }]);
    });

    test('an aborted stream fails for the page with the same error and closes its row', async () => {
      const failure = new DOMException('The operation was aborted.', 'AbortError');
      const stream = streamResponse(['data: partial\n\n'], { error: failure });
      const page = pageWindow([stream.response]);
      page.install();
      const reader = (await page.win.fetch(STREAM_URL)).body.getReader();
      expect((await reader.read()).done).toBe(false);
      await expect(reader.read()).rejects.toBe(failure);
      expect(drain(page.win)).toEqual([...opened(), received('partial'), { kind: 'ws-closed', socketId: 1 }]);
    });

    test('a BYOB reader receives every byte', async () => {
      const stream = streamResponse(['data: byob\n\n']);
      const page = pageWindow([stream.response]);
      page.install();
      const reader = (await page.win.fetch(STREAM_URL)).body.getReader({ mode: 'byob' });
      let text = '';
      for (;;) {
        const { done, value } = await reader.read(new Uint8Array(4));
        if (done) break;
        text += new TextDecoder().decode(value);
      }
      expect(text).toBe('data: byob\n\n');
      expect(drain(page.win)).toEqual([...opened(), received('byob'), { kind: 'ws-closed', socketId: 1 }]);
    });

    test('other responses and failures reach the page untouched', async () => {
      const json = new Response('{"ok":true}', { headers: { 'content-type': 'application/json' } });
      const failed = streamResponse(['data: x\n\n'], { status: 503, statusText: 'Service Unavailable' }).response;
      const blob = streamResponse(['data: x\n\n'], { url: 'blob:https://api.example.test/1' }).response;
      const longUrl = streamResponse(['data: x\n\n'], { url: STREAM_URL + '?' + 'a'.repeat(16 * 1024) }).response;
      const lookalike = streamResponse(['data: x\n\n'], { contentType: 'text/event-stream-ish' }).response;
      const failure = new TypeError('Failed to fetch');
      const page = pageWindow([json, failed, blob, longUrl, lookalike, failure]);
      page.install();
      for (const expected of [json, failed, blob, longUrl, lookalike]) {
        expect(await page.win.fetch(STREAM_URL)).toBe(expected);
      }
      const init = { method: 'POST', body: 'prompt' };
      await expect(page.win.fetch.call(page.win, 'https://api.example.test/v1/messages', init)).rejects.toBe(failure);
      expect(page.calls[5]).toEqual({ self: page.win, args: ['https://api.example.test/v1/messages', init] });
      expect(drain(page.win)).toEqual([]);
    });

    test('recording off hands back the native response, and reinstalling keeps one wrapper', async () => {
      const first = streamResponse(['data: a\n\n']);
      const second = streamResponse(['data: b\n\n']);
      const page = pageWindow([first.response, second.response]);
      page.install();
      const wrapped = page.win.fetch;
      page.win.__networkPlusSSE__.setEnabled(false);
      expect(await page.win.fetch(STREAM_URL)).toBe(first.response);
      expect(drain(page.win)).toEqual([]);
      expect(page.install()).toBe('already-installed');
      expect(page.win.fetch).toBe(wrapped);
      await (await page.win.fetch(STREAM_URL)).text();
      expect(drain(page.win).filter((event) => event.kind === 'ws-received')).toEqual([received('b')]);
    });

    test('bounds long lines to the preview and keeps parsing after them', async () => {
      const long = 'x'.repeat(100000);
      const stream = streamResponse([
        'data: ' + long.slice(0, 50000),
        long.slice(50000) + '\n\n',
        'event: ' + 'e'.repeat(5000) + '\ndata: after\n\n',
        'data: next\n\n',
      ]);
      const page = pageWindow([stream.response]);
      page.install();
      const text = await (await page.win.fetch(STREAM_URL)).text();
      expect(text.length).toBe(stream.bytes.length);
      const previews = drain(page.win).filter((event) => event.kind === 'ws-received').map((event) => event.preview);
      expect(previews.length).toBe(3);
      expect(previews[0]).toBe('x'.repeat(np.WS_FRAME_PREVIEW_CHARS));
      expect(previews[1]).toBe('e'.repeat(64) + ': after');
      expect(previews[2]).toBe('next');
    });

    test('a leading BOM is skipped, and a recording fault never reaches the page', async () => {
      const stream = streamResponse(['\uFEFFdata: first\n\n', 'data: boom\n\n', 'data: after\n\n']);
      // A decoder that fails on one chunk stands in for any fault while recording.
      class FaultyDecoder extends TextDecoder {
        decode(input, options) {
          const text = super.decode(input, options);
          if (text.includes('boom')) throw new Error('decoder fault');
          return text;
        }
      }
      const page = pageWindow([stream.response], { TextDecoder: FaultyDecoder });
      page.install();
      const bytes = await (await page.win.fetch(STREAM_URL)).arrayBuffer();
      expect(Buffer.from(bytes).equals(stream.bytes)).toBe(true);
      expect(drain(page.win)).toEqual([...opened(), received('first'), { kind: 'ws-closed', socketId: 1 }]);
    });

    test('installs for fetch without EventSource, and only in the top frame', () => {
      const page = pageWindow([]);
      expect(page.install()).toBe('installed');
      expect(page.win.EventSource).toBeUndefined();
      const framed = pageWindow([], { top: {} });
      const nativeFetch = framed.win.fetch;
      expect(framed.install()).toBe('not-top-frame');
      expect(framed.win.fetch).toBe(nativeFetch);
      expect(framed.win.__networkPlusSSE__).toBeUndefined();
    });

    test('the drain forwards the fetch transport and only SSE rows accept it', () => {
      const event = { kind: 'ws-open-attempt', socketId: 1, at: 1000, url: STREAM_URL, protocols: '', transport: 'fetch' };
      const win = { __networkPlusSSE__: { drain: () => [{ ...event, extra: 'dropped' }, { ...event, transport: 'xhr' }] } };
      const wire = new Function('window', 'return ' + np.buildStreamDrainSource('__networkPlusSSE__'))(win);
      expect(JSON.parse(wire)).toEqual([event, { ...event, transport: undefined }].map((item) => JSON.parse(JSON.stringify(item))));
      const createRow = jest.fn();
      np.ingestWsEvents([event], { variant: 'sse', createRow, getRow: () => null });
      expect(createRow).toHaveBeenCalledTimes(1);
      np.ingestWsEvents([{ ...event, url: 'wss://api.example.test/socket' }], { variant: 'ws', createRow, getRow: () => null });
      np.ingestWsEvents([{ ...event, transport: 'xhr' }], { variant: 'sse', createRow, getRow: () => null });
      expect(createRow).toHaveBeenCalledTimes(1);
    });
  });

  test('keeps placeholder-like WebSocket text and rejects oversized or invalid incoming events', () => {
    const row = { method: 'WS' };
    const createRow = jest.fn();
    np.ingestWsEvents([
      { kind: 'ws-open-attempt', socketId: 2, at: 1e20, url: 'wss://example.test/events' },
      { kind: 'ws-received', socketId: 1, at: 1000, preview: 'x'.repeat(100000), binary: false },
      { kind: 'ws-received', socketId: 1, at: 2000, preview: '[binary 42 bytes]', binary: false },
    ], { variant: 'ws', createRow, getRow: () => row });
    expect(createRow).not.toHaveBeenCalled();
    expect(row._wsFrames).toEqual([
      { type: 'receive', time: 2000, binary: false, data: '[binary 42 bytes]' },
    ]);
  });

  test('bounds JWT matching and treats dates outside the JavaScript range as unavailable', () => {
    const adversarialHeader = 'eyJ123456-'.repeat(4000) + '.aa';
    expect(np.findJwtsInHeaders([{ name: 'X-Debug', value: adversarialHeader }])).toEqual([]);
    expect(np.splitJwtRuns(adversarialHeader)).toEqual([{ jwt: false, text: adversarialHeader }]);
    expect(np.describeJwtEpochClaim('exp', 1e20, 0)).toBeNull();
    expect(np.getJwtExpiryState({ exp: 1e20 }, 0)).toEqual({ expired: false, label: '' });
  });

  test('formatWsFrameLine renders an SSE close without a close code', () => {
    const at = new Date(2026, 7, 22, 10, 0, 0, 123).getTime();
    expect(np.formatWsFrameLine({ kind: 'ws-closed', at })).toBe('— 10:00:00.123 closed');
    expect(np.formatWsFrameLine({ kind: 'ws-closed', at, code: 1000 })).toBe('— 10:00:00.123 closed (code 1000)');
  });

  test('ingestWsEvents threads SSE-dialect events into a receive-only row', () => {
    const local = (milliseconds) => new Date(2026, 7, 22, 10, 0, 0, milliseconds).getTime();
    const row = {
      startedDateTime: new Date(local(0)).toISOString(),
      statusText: 'Connecting',
      responseContent: '',
      size: 0,
    };
    const created = [];
    const changed = np.ingestWsEvents(
      [
        { kind: 'ws-open-attempt', socketId: 1, url: 'https://api.example.test/stream', protocols: '', at: 1 },
        { kind: 'ws-open', socketId: 1, at: local(200) },
        { kind: 'ws-received', socketId: 1, preview: 'hello', at: local(300) },
        { kind: 'ws-received', socketId: 1, preview: 'update: {"n":1}', at: local(400) },
        { kind: 'ws-closed', socketId: 1, at: local(1000) },
      ],
      {
        createRow: (event) => {
          created.push(event.url);
          return row;
        },
        getRow: () => row,
      },
    );
    expect(created).toEqual(['https://api.example.test/stream']);
    expect(changed).toEqual([row]);
    expect(row.statusText).toBe('Closed');
    expect(row.responseContent).toContain('connection open');
    expect(row.responseContent).toContain('↓ 10:00:00.300 hello');
    expect(row.responseContent).toContain('↓ 10:00:00.400 update: {"n":1}');
    expect(row.responseContent).toContain('10:00:01.000 closed');
    expect(row.responseContent).not.toContain('code undefined');
    expect(row.duration).toBe(1000);
    expect(row.size).toBe('hello'.length + 'update: {"n":1}'.length);
  });
});

describe('mirror WebSocket export protocol', () => {
  const textFrame = (index = 0) => ({ type: index % 2 ? 'receive' : 'send', time: 1755750000 + index / 1000, opcode: 1, data: 'frame-' + index });
  const connect = (capability = true) => {
    const sent = [];
    const snapshots = [];
    const viewer = np.createMirrorViewerSession({
      postMessage: (message) => sent.push(message),
      appendWireRow: () => {},
      applyWireSnapshot: (rows, options) => snapshots.push({ rows, options }),
      getLocalCount: () => 1,
      getLocalMaxId: () => 7,
    });
    viewer.handleMessage({ type: 'snapshot-start', generation: 1, session: 'host-a', total: 1, webSocketExport: capability });
    viewer.handleMessage({ type: 'snapshot-rows', generation: 1, rows: [{ id: 7, webSocket: true }] });
    viewer.handleMessage({ type: 'snapshot-end', generation: 1 });
    return { viewer, sent, snapshots };
  };
  const request = (pair, includeFrames = true, session = 'host-a') => {
    const done = jest.fn();
    pair.viewer.requestWebSocketExport(7, session, includeFrames, done);
    return { done, message: pair.sent.find((message) => message.type === 'ws-export-request') };
  };
  const result = (requestMessage, overrides = {}) => ({
    type: 'ws-export-result',
    requestId: requestMessage.requestId,
    viewer: requestMessage.viewer,
    rowId: requestMessage.rowId,
    session: requestMessage.session,
    ok: true,
    count: 1,
    droppedFrames: 0,
    binaryFramesWithoutPayload: 0,
    offset: 0,
    frames: [textFrame()],
    complete: true,
    ...overrides,
  });

  test('transfers ordered full frames only after an explicit request, independently of response bodies', () => {
    const pair = connect();
    expect(pair.snapshots[0].options.session).toBe('host-a');
    expect(pair.sent).toEqual([]);
    const { done, message } = request(pair);
    expect(message).toMatchObject({ type: 'ws-export-request', rowId: 7, session: 'host-a', includeFrames: true });
    expect(typeof message.viewer).toBe('string');
    const frames = Array.from({ length: 65 }, (_unused, index) => textFrame(index));
    frames[64] = { type: 'receive', time: 1755750000.064, opcode: 2 };
    pair.viewer.handleMessage(result(message, { count: 65, droppedFrames: 4, binaryFramesWithoutPayload: 1, frames: frames.slice(0, 64), complete: false }));
    expect(done).not.toHaveBeenCalled();
    pair.viewer.handleMessage(result(message, { count: 65, droppedFrames: 4, binaryFramesWithoutPayload: 1, offset: 64, frames: frames.slice(64) }));
    expect(done).toHaveBeenCalledTimes(1);
    expect(done).toHaveBeenCalledWith(null, { count: 65, droppedFrames: 4, binaryFramesWithoutPayload: 1, frames });
    expect(pair.sent.filter((message) => message.type === 'body-request')).toEqual([]);
  });

  test('metadata-only export receives counts without requesting or retaining frame payloads', () => {
    const pair = connect();
    const { done, message } = request(pair, false);
    expect(message.includeFrames).toBe(false);
    const reply = result(message, { count: 80, droppedFrames: 9, binaryFramesWithoutPayload: 3 });
    delete reply.frames;
    pair.viewer.handleMessage(reply);
    expect(done).toHaveBeenCalledWith(null, { count: 80, droppedFrames: 9, binaryFramesWithoutPayload: 3 });
    expect(done.mock.calls[0][1].frames).toBeUndefined();
  });

  test.each([false, undefined])('older host capability %s fails immediately without a request', (capability) => {
    const pair = connect(false);
    if (capability === undefined) {
      pair.viewer.handleMessage({ type: 'snapshot-start', generation: 2, session: 'host-old', total: 0 });
      pair.viewer.handleMessage({ type: 'snapshot-end', generation: 2 });
    }
    const { done } = request(pair, true, capability === undefined ? 'host-old' : 'host-a');
    expect(done).toHaveBeenCalledTimes(1);
    expect(done.mock.calls[0][0]).toBeInstanceOf(Error);
    expect(pair.sent).toEqual([]);
  });

  test('a stale row session fails before any new peer is asked for its reused row ID', () => {
    const pair = connect();
    const { done } = request(pair, true, 'old-host');
    expect(done).toHaveBeenCalledTimes(1);
    expect(done.mock.calls[0][0]).toBeInstanceOf(Error);
    expect(pair.sent).toEqual([]);
  });

  test('other viewer and unknown request replies cannot settle the pending export', () => {
    const pair = connect();
    const { done, message } = request(pair);
    pair.viewer.handleMessage(result(message, { viewer: 'another-viewer' }));
    pair.viewer.handleMessage(result(message, { viewer: undefined }));
    pair.viewer.handleMessage(result(message, { requestId: message.requestId + 1 }));
    expect(done).not.toHaveBeenCalled();
    pair.viewer.handleMessage(result(message));
    expect(done).toHaveBeenCalledTimes(1);
    expect(done.mock.calls[0][0]).toBeNull();
  });

  test.each([
    ['session', { session: 'other-host' }],
    ['row', { rowId: 8 }],
  ])('a reply for another %s cannot settle the pending export', (_label, identity) => {
    const pair = connect();
    const { done, message } = request(pair);
    pair.viewer.handleMessage(result(message, identity));
    expect(done).not.toHaveBeenCalled();
    pair.viewer.handleMessage(result(message));
    expect(done).toHaveBeenCalledTimes(1);
    expect(done.mock.calls[0][0]).toBeNull();
  });

  test.each([
    ['missing success flag', { ok: undefined }],
    ['host failure', { ok: false, error: 'The captured request is gone.' }],
    ['count beyond retained cap', { count: 1001 }],
    ['fractional count', { count: 1.5 }],
    ['negative dropped count', { droppedFrames: -1 }],
    ['unsafe dropped count', { droppedFrames: Number.MAX_SAFE_INTEGER + 1 }],
    ['binary count greater than total', { binaryFramesWithoutPayload: 2 }],
    ['nonzero first offset', { offset: 1 }],
    ['oversized chunk', { count: 65, frames: Array.from({ length: 65 }, (_unused, index) => textFrame(index)) }],
    ['missing full frames', { frames: undefined }],
    ['premature completion', { count: 2 }],
    ['total reached without completion', { complete: false }],
    ['empty unfinished chunk', { frames: [], complete: false }],
    ['completion flag missing', { complete: undefined }],
    ['frame has unsupported direction', { frames: [{ ...textFrame(), type: 'other' }] }],
    ['frame has nonfinite time', { frames: [{ ...textFrame(), time: NaN }] }],
    ['frame has unsupported opcode', { frames: [{ ...textFrame(), opcode: 3 }] }],
    ['text frame has nonstring data', { frames: [{ ...textFrame(), data: { secret: 'value' } }] }],
    ['text frame exceeds preview limit', { frames: [{ ...textFrame(), data: 'x'.repeat(2049) }] }],
    ['binary frame contains raw payload', { binaryFramesWithoutPayload: 1, frames: [{ ...textFrame(), opcode: 2, data: 'secret' }] }],
  ])('rejects malformed full result: %s', (_label, overrides) => {
    const pair = connect();
    const { done, message } = request(pair);
    pair.viewer.handleMessage(result(message, overrides));
    expect(done).toHaveBeenCalledTimes(1);
    expect(done.mock.calls[0][0]).toBeInstanceOf(Error);
    expect(done.mock.calls[0][1]).toBeFalsy();
    pair.viewer.handleMessage(result(message));
    expect(done).toHaveBeenCalledTimes(1);
  });

  test.each([
    ['unexpected frames', { frames: [textFrame()] }],
    ['nonzero offset', { offset: 1, frames: undefined }],
    ['incomplete metadata', { complete: false, frames: undefined }],
  ])('rejects malformed metadata-only result: %s', (_label, overrides) => {
    const pair = connect();
    const { done, message } = request(pair, false);
    pair.viewer.handleMessage(result(message, overrides));
    expect(done).toHaveBeenCalledTimes(1);
    expect(done.mock.calls[0][0]).toBeInstanceOf(Error);
    expect(done.mock.calls[0][1]).toBeFalsy();
  });

  test.each([
    ['repeated offset', { offset: 0 }],
    ['changed total', { count: 66 }],
    ['changed dropped count', { droppedFrames: 1 }],
    ['changed binary count', { binaryFramesWithoutPayload: 1 }],
  ])('rejects inconsistent later chunk: %s', (_label, overrides) => {
    const pair = connect();
    const { done, message } = request(pair);
    pair.viewer.handleMessage(result(message, { count: 65, frames: Array.from({ length: 64 }, (_unused, index) => textFrame(index)), complete: false }));
    pair.viewer.handleMessage(result(message, { count: 65, offset: 64, frames: [textFrame(64)], ...overrides }));
    expect(done).toHaveBeenCalledTimes(1);
    expect(done.mock.calls[0][0]).toBeInstanceOf(Error);
  });

  test('accepts the exact retained cap in bounded chunks and the exact text-preview boundary', () => {
    const pair = connect();
    const { done, message } = request(pair);
    const frames = Array.from({ length: 1000 }, (_unused, index) => textFrame(index));
    frames[0].data = '\u0000'.repeat(2048);
    for (let offset = 0; offset < frames.length; offset += 64) {
      pair.viewer.handleMessage(result(message, { count: 1000, offset, frames: frames.slice(offset, offset + 64), complete: offset + 64 >= frames.length }));
    }
    expect(done).toHaveBeenCalledTimes(1);
    expect(done).toHaveBeenCalledWith(null, { count: 1000, droppedFrames: 0, binaryFramesWithoutPayload: 0, frames });
  });

  test('accepts a known empty conversation without confusing it with unsupported transport', () => {
    const pair = connect();
    const { done, message } = request(pair);
    pair.viewer.handleMessage(result(message, { count: 0, frames: [] }));
    expect(done).toHaveBeenCalledWith(null, { count: 0, droppedFrames: 0, binaryFramesWithoutPayload: 0, frames: [] });
  });

  test('disconnect fails pending exports once and ignores a late success', () => {
    const pair = connect();
    const { done, message } = request(pair);
    pair.viewer.failPendingBodyRequests('The DevTools session disconnected.');
    expect(done).toHaveBeenCalledTimes(1);
    expect(done.mock.calls[0][0]).toBeInstanceOf(Error);
    pair.viewer.handleMessage(result(message));
    expect(done).toHaveBeenCalledTimes(1);
  });

  test('a replaced host session cannot complete an export for the previous table', () => {
    const pair = connect();
    const { done, message } = request(pair);
    pair.viewer.handleMessage({ type: 'snapshot-start', generation: 2, session: 'host-b', total: 1, webSocketExport: true });
    pair.viewer.handleMessage({ type: 'snapshot-rows', generation: 2, rows: [{ id: 7, webSocket: true }] });
    pair.viewer.handleMessage({ type: 'snapshot-end', generation: 2 });
    pair.viewer.handleMessage(result(message));
    expect(done).toHaveBeenCalledTimes(1);
    expect(done.mock.calls[0][0]).toBeInstanceOf(Error);
  });

  test('timeout releases the callback and ignores delayed chunks', () => {
    jest.useFakeTimers();
    try {
      const pair = connect();
      const { done, message } = request(pair);
      jest.runOnlyPendingTimers();
      expect(done).toHaveBeenCalledTimes(1);
      expect(done.mock.calls[0][0]).toBeInstanceOf(Error);
      pair.viewer.handleMessage(result(message));
      expect(done).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  test.each(['WS', 'GET'])('host serves %s frame records on demand without requiring a response body', (method) => {
    const sent = [];
    const fetchBodyForRow = jest.fn(() => Promise.reject(new Error('response body evicted')));
    const row = {
      id: 7, method, url: 'wss://synthetic.invalid/socket',
      responseContentState: 'evicted', responseContentReason: 'Response body evicted.',
      _wsFramesDropped: 2,
      _wsFrames: Array.from({ length: 65 }, (_unused, index) => ({
        type: index % 2 ? 'receive' : 'send', time: 1234 + index,
        binary: index === 64,
        data: index === 0 ? '\u0000'.repeat(4096) : 'private-frame-' + index,
      })),
    };
    const host = np.createMirrorHostSession({
      postMessage: (message) => sent.push(message),
      getRows: () => [row],
      isPaused: () => false,
      fetchBodyForRow,
    });
    host.handleMessage({ type: 'hello', protocolVersion: np.MIRROR_PROTOCOL_VERSION });
    const start = sent.find((message) => message.type === 'snapshot-start');
    expect(start.webSocketExport).toBe(true);
    const wireRow = sent.find((message) => message.type === 'snapshot-rows').rows[0];
    expect(wireRow.webSocket).toBe(true);
    expect(JSON.stringify(sent)).not.toContain('private-frame');
    expect(wireRow._wsFrames).toBeUndefined();
    expect(wireRow._webSocketMessages).toBeUndefined();

    const base = { type: 'ws-export-request', rowId: 7, session: start.session, viewer: 'test-viewer' };
    host.handleMessage({ ...base, requestId: 1, includeFrames: false });
    const metadata = sent.filter((message) => message.type === 'ws-export-result');
    expect(metadata).toHaveLength(1);
    expect(metadata[0]).toMatchObject({ count: 65, droppedFrames: 2, binaryFramesWithoutPayload: 1, offset: 0, complete: true });
    expect(metadata[0].frames).toBeUndefined();

    host.handleMessage({ ...base, requestId: 2, includeFrames: true });
    const chunks = sent.filter((message) => message.type === 'ws-export-result' && message.requestId === 2);
    expect(chunks.map((chunk) => [chunk.offset, chunk.frames.length, chunk.complete])).toEqual([[0, 64, false], [64, 1, true]]);
    for (const chunk of chunks) {
      expect(chunk).toMatchObject({ rowId: 7, session: start.session, viewer: 'test-viewer', count: 65, droppedFrames: 2, binaryFramesWithoutPayload: 1 });
      expect(Buffer.byteLength(JSON.stringify(chunk), 'utf8')).toBeLessThan(2 * 1024 * 1024);
    }
    expect(chunks[0].frames[0]).toEqual({ type: 'send', time: 1.234, opcode: 1, data: '\u0000'.repeat(2048) });
    expect(chunks[1].frames[0]).toEqual({ type: 'send', time: 1.298, opcode: 2 });
    expect(fetchBodyForRow).not.toHaveBeenCalled();
  });
});

describe('mirror WebSocket Messages protocol', () => {
  const frame = (id = 1, overrides = {}) => ({
    id, type: 'send', time: 1755750000000, binary: false, bytes: null, data: 'message', truncated: false,
    ...overrides,
  });
  const row = (overrides = {}) => ({
    id: 7, method: 'WS', url: 'wss://example.test/stream', status: '',
    requestHeaders: [], responseHeaders: [], _streamRevision: 3,
    _wsMessages: [frame()], _wsMessagesOmitted: 2,
    ...overrides,
  });
  const connect = (rows = [row()], capable = true) => {
    const toHost = [];
    const toViewer = [];
    const host = np.createMirrorHostSession({
      postMessage: (message) => toViewer.push(message),
      getRows: () => rows, isPaused: () => false, fetchBodyForRow: jest.fn(),
    });
    const viewer = np.createMirrorViewerSession({
      postMessage: (message) => toHost.push(message),
      appendWireRow: jest.fn(), applyWireSnapshot: jest.fn(),
      getLocalCount: () => rows.length, getLocalMaxId: () => rows.at(-1)?.id ?? 0,
    });
    host.handleMessage({ type: 'hello' });
    const snapshot = toViewer.find(({ type }) => type === 'snapshot-start');
    for (const message of toViewer) {
      viewer.handleMessage(message === snapshot ? { ...snapshot, webSocketMessages: capable && snapshot.webSocketMessages } : message);
    }
    return { host, viewer, toHost, toViewer, snapshot };
  };
  const request = (pair, rowId = 7, minimumRevision = 3) => {
    const done = jest.fn();
    pair.viewer.requestWsMessages(rowId, pair.snapshot.session, minimumRevision, done);
    return { done, wire: pair.toHost.at(-1) };
  };
  const reply = (pair, wire) => {
    pair.host.handleMessage(wire);
    return pair.toViewer.at(-1);
  };

  test('returns an immutable bounded message snapshot on demand without putting frames into row pushes', () => {
    const initial = frame(1, { data: '\u0000'.repeat(2048), extra: 'never transferred' });
    const frames = Array.from({ length: 100 }, (_unused, index) => ({
      ...initial,
      id: index + 1,
    }));
    const wsRow = row({ _wsSocketId: 3, _wsMessages: frames });
    const pair = connect([wsRow]);
    expect(pair.snapshot.webSocketMessages).toBe(true);
    pair.host.pushRow(wsRow);
    const rowPush = pair.toViewer.at(-1);
    expect(rowPush).toMatchObject({ type: 'row', row: { streamRevision: 3, webSocket: true } });
    expect(JSON.stringify(pair.toViewer)).not.toContain('never transferred');
    expect(pair.toViewer.some(({ type }) => type === 'ws-messages-result')).toBe(false);
    const { done, wire } = request(pair);
    const result = reply(pair, wire);
    expect(Buffer.byteLength(JSON.stringify(result), 'utf8')).toBeLessThan(2 * 1024 * 1024);
    expect(result).toMatchObject({ type: 'ws-messages-result', revision: 3, omitted: 2, ok: true });
    expect(result.frames).toHaveLength(100);
    expect(result.frames[0].extra).toBeUndefined();
    wsRow._wsMessages[0].data = 'new revision';
    expect(result.frames[0].data).toHaveLength(2048);
    pair.viewer.handleMessage(result);
    expect(done).toHaveBeenCalledWith(null, { revision: 3, frames: result.frames, omitted: 2 });
  });

  test('serves an imported HTTP upgrade and a known empty socket at revision zero', () => {
    const message = frame(4, { type: 'receive', time: null, binary: true, bytes: 16, data: '' });
    const imported = row({ method: 'GET', url: 'https://example.test/stream', status: 101,
      responseHeaders: [{ name: 'Upgrade', value: 'websocket' }], _streamRevision: undefined,
      _wsMessages: [message], _wsMessagesOmitted: 0 });
    const empty = row({ id: 8, _streamRevision: undefined, _wsMessages: undefined, _wsMessagesOmitted: undefined });
    const pair = connect([imported, empty]);
    const importRequest = request(pair, 7, 0);
    pair.viewer.handleMessage(reply(pair, importRequest.wire));
    expect(importRequest.done).toHaveBeenCalledWith(null, { revision: 0, frames: [message], omitted: 0 });
    const emptyRequest = request(pair, 8, 0);
    pair.viewer.handleMessage(reply(pair, emptyRequest.wire));
    expect(emptyRequest.done).toHaveBeenCalledWith(null, { revision: 0, frames: [], omitted: 0 });
  });

  test('rejects another viewer, row, session or request without settling the callback', () => {
    const pair = connect();
    const { done, wire } = request(pair);
    const result = reply(pair, wire);
    pair.viewer.handleMessage({ ...result, viewer: 'different-viewer' });
    pair.viewer.handleMessage({ ...result, rowId: 8 });
    pair.viewer.handleMessage({ ...result, session: 'different-session' });
    pair.viewer.handleMessage({ ...result, requestId: wire.requestId + 1 });
    expect(done).not.toHaveBeenCalled();
    pair.viewer.handleMessage(result);
    expect(done).toHaveBeenCalledTimes(1);
    expect(done).toHaveBeenCalledWith(null, { revision: 3, frames: [frame()], omitted: 2 });
  });

  test.each([
    ['stale revision', { revision: 2 }],
    ['too many messages', { frames: Array.from({ length: 101 }, (_unused, index) => frame(index + 1)) }],
    ['duplicate IDs', { frames: [frame(), frame()] }],
    ['invalid type', { frames: [frame(1, { type: 'unknown' })] }],
    ['invalid time', { frames: [frame(1, { time: 9000000000000000 })] }],
    ['invalid binary size', { frames: [frame(1, { binary: true, bytes: -1 })] }],
    ['oversized preview', { frames: [frame(1, { data: 'y'.repeat(2049) })] }],
    ['invalid omission count', { omitted: -1 }],
  ])('fails closed for a %s reply', (_description, override) => {
    const pair = connect();
    const { done, wire } = request(pair);
    pair.viewer.handleMessage({ ...reply(pair, wire), ...override });
    expect(done).toHaveBeenCalledWith(expect.any(Error), null);
    expect(done).toHaveBeenCalledTimes(1);
  });

  test('older hosts fail immediately and a replacement session clears an in-flight request', () => {
    const legacy = connect([row()], false);
    const unsupported = request(legacy);
    expect(unsupported.done).toHaveBeenCalledWith(expect.any(Error), null);
    expect(legacy.toHost).toEqual([]);

    const pair = connect();
    const { done, wire } = request(pair);
    const oldReply = reply(pair, wire);
    pair.viewer.handleMessage({ type: 'snapshot-start', generation: 2, session: 'next-host', webSocketMessages: true });
    pair.viewer.handleMessage({ type: 'snapshot-end', generation: 2 });
    expect(done).toHaveBeenCalledWith(expect.any(Error), null);
    pair.viewer.handleMessage(oldReply);
    expect(done).toHaveBeenCalledTimes(1);
  });

  test('a timeout settles once and discards a late result', () => {
    jest.useFakeTimers();
    try {
      const pair = connect();
      const { done, wire } = request(pair);
      jest.runOnlyPendingTimers();
      expect(done).toHaveBeenCalledWith(expect.any(Error), null);
      pair.viewer.handleMessage(reply(pair, wire));
      expect(done).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  test('the host rejects an ordinary HTTP row and a requested revision it has not reached', () => {
    const pair = connect([row(), row({ id: 8, method: 'GET', url: 'https://example.test/plain',
      _wsMessages: undefined, _wsMessagesOmitted: undefined })]);
    for (const { done, wire } of [request(pair, 8, 0), request(pair, 7, 4)]) {
      const result = reply(pair, wire);
      expect(result).toMatchObject({ requestId: wire.requestId, ok: false });
      expect(result.frames).toBeUndefined();
      pair.viewer.handleMessage(result);
      expect(done).toHaveBeenCalledWith(expect.any(Error), null);
    }
  });
});

describe('atomic stream HAR protocol', () => {
  const makeRow = (method = 'WS') => ({
    id: 7, method, url: method === 'WS' ? 'wss://synthetic.invalid/atomic' : 'https://synthetic.invalid/events',
    startedDateTime: '2026-11-14T00:00:00.000Z', duration: 50, status: method === 'WS' ? 101 : 200,
    statusText: 'Open', protocol: 'HTTP/1.1', type: 'text/plain', requestHeaders: [], responseHeaders: [],
    requestPostData: { mimeType: 'text/plain', text: 'private-request😀' }, requestBodySize: 19,
    responseContent: 'private-response', responseContentState: 'cached', responseContentEncoding: '',
    responseBodySize: 120, responseContentSize: 900, responseCompression: 780, size: 120,
    _wsSocketId: 9, _streamRevision: 4,
    ...(method === 'WS' ? { _wsFrames: [{ type: 'receive', time: 1000, binary: false, data: 'private-frame' }] } : {}),
  });
  const makeEntry = () => np.buildHarLogFromRows([makeRow()]).log.entries[0];
  const makeLargeEntry = () => {
    const row = makeRow();
    row._wsFrames = Array.from({ length: 350 }, (_unused, index) => ({ type: 'receive', time: index, data: 'x'.repeat(1024), binary: false }));
    return np.buildHarLogFromRows([row]).log.entries[0];
  };
  const connect = (capability = true) => {
    const sent = [];
    const viewer = np.createMirrorViewerSession({
      postMessage: (message) => sent.push(message), appendWireRow: () => {}, applyWireSnapshot: () => {},
      getLocalCount: () => 1, getLocalMaxId: () => 7,
    });
    viewer.handleMessage({ type: 'snapshot-start', generation: 1, session: 'host-atomic', total: 1,
      webSocketExport: true, streamHarExport: capability });
    viewer.handleMessage({ type: 'snapshot-rows', generation: 1, rows: [{ id: 7, streamRevision: 2 }] });
    viewer.handleMessage({ type: 'snapshot-end', generation: 1 });
    return { viewer, sent };
  };
  const request = (pair, includeBodies = true, minimumRevision = 2, session = 'host-atomic') => {
    const done = jest.fn();
    pair.viewer.requestStreamHar(7, session, minimumRevision, includeBodies, done);
    return { done, message: pair.sent.find((message) => message.type === 'stream-har-request') };
  };
  const result = (message, data, overrides = {}) => ({
    type: 'stream-har-result', requestId: message.requestId, viewer: message.viewer,
    rowId: message.rowId, session: message.session, ok: true, revision: 4,
    offset: 0, total: data.length, data, ...overrides,
  });
  const fail = (done) => {
    expect(done).toHaveBeenCalledTimes(1);
    expect(done.mock.calls[0][0]).toBeInstanceOf(Error);
    expect(done.mock.calls[0][1]).toBeFalsy();
  };

  test('assembles one atomic entry only when all UTF-16 chunks arrive, without a separate body request', () => {
    const pair = connect();
    expect(pair.sent).toEqual([]);
    const { done, message } = request(pair);
    expect(message).toMatchObject({ type: 'stream-har-request', rowId: 7, session: 'host-atomic', minimumRevision: 2, includeBodies: true });
    const entry = makeLargeEntry();
    const serialized = JSON.stringify(entry);
    // The first chunk contains an astral character: offsets count UTF-16,
    // not the different UTF-8 byte length of that same chunk.
    const split = 256 * 1024;
    expect(serialized.slice(0, split)).toContain('😀');
    pair.viewer.handleMessage(result(message, serialized.slice(0, split), { total: serialized.length }));
    expect(done).not.toHaveBeenCalled();
    pair.viewer.handleMessage(result(message, serialized.slice(split), { offset: split, total: serialized.length }));
    expect(done).toHaveBeenCalledWith(null, entry);
    expect(done).toHaveBeenCalledTimes(1);
    expect(pair.sent.filter((item) => item.type === 'body-request' || item.type === 'ws-export-request')).toEqual([]);
  });

  test('accepts an exact 256 Ki-unit chunk and retains independent HAR size metadata', () => {
    const pair = connect();
    const { done, message } = request(pair);
    const entry = makeLargeEntry();
    const serialized = JSON.stringify(entry);
    expect(serialized.length).toBeGreaterThan(256 * 1024);
    for (let offset = 0; offset < serialized.length; offset += 256 * 1024) {
      pair.viewer.handleMessage(result(message, serialized.slice(offset, offset + 256 * 1024), { offset, total: serialized.length }));
    }
    expect(done).toHaveBeenCalledWith(null, entry);
    const response = done.mock.calls[0][1].response;
    expect([response.bodySize, response.content.size, response.content.compression]).toEqual([120, 900, 780]);
  });

  test.each([false, undefined])('a host with only legacy frame export fails immediately: atomic capability %s', (capability) => {
    const pair = connect(capability === undefined ? false : capability);
    if (capability === undefined) {
      pair.viewer.handleMessage({ type: 'snapshot-start', generation: 2, session: 'host-atomic', total: 0, webSocketExport: true });
      pair.viewer.handleMessage({ type: 'snapshot-end', generation: 2 });
    }
    const { done } = request(pair);
    fail(done);
    expect(pair.sent).toEqual([]);
  });

  test('a row from a stale session fails before sending a request', () => {
    const pair = connect();
    const { done } = request(pair, true, 2, 'old-host');
    fail(done);
    expect(pair.sent).toEqual([]);
  });

  test('foreign identity and unknown request replies cannot settle the current snapshot', () => {
    const pair = connect();
    const { done, message } = request(pair);
    const data = JSON.stringify(makeEntry());
    for (const identity of [{ viewer: 'other' }, { viewer: undefined }, { requestId: message.requestId + 1 }, { rowId: 8 }, { session: 'other' }]) {
      pair.viewer.handleMessage(result(message, data, identity));
    }
    expect(done).not.toHaveBeenCalled();
    pair.viewer.handleMessage(result(message, data));
    expect(done).toHaveBeenCalledTimes(1);
    expect(done.mock.calls[0][0]).toBeNull();
  });

  test.each([
    ['host failure', { ok: false }],
    ['missing success flag', { ok: undefined }],
    ['stale revision', { revision: 1 }],
    ['missing revision', { revision: undefined }],
    ['fractional revision', { revision: 4.5 }],
    ['unsafe revision', { revision: Number.MAX_SAFE_INTEGER + 1 }],
    ['negative offset', { offset: -1 }],
    ['nonzero first offset', { offset: 1 }],
    ['fractional total', { total: 1.5 }],
    ['zero total', { total: 0 }],
    ['excess total', { total: 16 * 1024 * 1024 + 1 }],
    ['non-string chunk', { data: { private: 'payload' } }],
    ['empty chunk', { data: '' }],
    ['short nonfinal chunk', { total: 256 * 1024 + 1 }],
    ['excess chunk', { data: 'x'.repeat(256 * 1024 + 1), total: 256 * 1024 + 1 }],
    ['chunk overruns total', { total: 1 }],
  ])('rejects malformed snapshot transport: %s', (_label, overrides) => {
    const pair = connect();
    const { done, message } = request(pair);
    pair.viewer.handleMessage(result(message, JSON.stringify(makeEntry()), overrides));
    fail(done);
    pair.viewer.handleMessage(result(message, JSON.stringify(makeEntry())));
    expect(done).toHaveBeenCalledTimes(1);
  });

  test.each(['offset', 'total', 'revision'])('rejects a later chunk that changes %s', (field) => {
    const pair = connect();
    const { done, message } = request(pair);
    const data = JSON.stringify(makeLargeEntry());
    const split = 256 * 1024;
    pair.viewer.handleMessage(result(message, data.slice(0, split), { total: data.length }));
    expect(done).not.toHaveBeenCalled();
    const drift = { offset: 0, total: data.length + 1, revision: 5 };
    pair.viewer.handleMessage(result(message, data.slice(split), { offset: split, total: data.length, [field]: drift[field] }));
    fail(done);
  });

  test.each(['not JSON', 'null', '[]', '{}', '{"request":{},"response":null}'])('rejects a complete invalid HAR entry: %s', (data) => {
    const pair = connect();
    const { done, message } = request(pair);
    pair.viewer.handleMessage(result(message, data));
    fail(done);
  });

  test.each(['response body text', 'response headers', 'response encoding', 'request params'])('rejects malformed full entry %s', (field) => {
    const pair = connect();
    const { done, message } = request(pair);
    const entry = makeEntry();
    if (field === 'response body text') entry.response.content.text = { payload: 'not a string' };
    if (field === 'response headers') entry.response.headers = 'not an array';
    if (field === 'response encoding') entry.response.content.encoding = 'gzip';
    if (field === 'request params') entry.request.postData.params = { name: 'payload', value: 'not an array' };
    pair.viewer.handleMessage(result(message, JSON.stringify(entry)));
    fail(done);
    pair.viewer.handleMessage(result(message, JSON.stringify(makeEntry())));
    expect(done).toHaveBeenCalledTimes(1);
  });

  test('metadata-only snapshot accepts omitted and genuinely empty body states', () => {
    for (const empty of [false, true]) {
      const pair = connect();
      const { done, message } = request(pair, false);
      expect(message.includeBodies).toBe(false);
      const entry = np.sanitizeHar(np.buildHarLogFromRows([makeRow()])).log.entries[0];
      if (empty) {
        entry.request.postData.text = '';
        entry.response.content.text = '';
      }
      pair.viewer.handleMessage(result(message, JSON.stringify(entry)));
      expect(done).toHaveBeenCalledWith(null, entry);
    }
  });

  test.each(['request text', 'request params', 'response text', 'frames'])('metadata-only snapshot rejects raw %s', (field) => {
    const pair = connect();
    const { done, message } = request(pair, false);
    const entry = np.sanitizeHar(np.buildHarLogFromRows([makeRow()])).log.entries[0];
    if (field === 'request text') entry.request.postData.text = 'private-transcript';
    if (field === 'request params') entry.request.postData.params = [{ name: 'private', value: 'payload' }];
    if (field === 'response text') entry.response.content.text = 'private-transcript';
    if (field === 'frames') entry._webSocketMessages = [{ type: 'receive', time: 1, opcode: 1, data: 'private-frame' }];
    pair.viewer.handleMessage(result(message, JSON.stringify(entry)));
    fail(done);
  });

  test.each(['disconnect', 'replacement', 'timeout'])('%s fails once and rejects late snapshot completion', (kind) => {
    jest.useFakeTimers();
    try {
      const pair = connect();
      const { done, message } = request(pair);
      const data = JSON.stringify(makeLargeEntry());
      const split = 256 * 1024;
      pair.viewer.handleMessage(result(message, data.slice(0, split), { total: data.length }));
      if (kind === 'disconnect') pair.viewer.failPendingBodyRequests('Disconnected.');
      if (kind === 'replacement') {
        pair.viewer.handleMessage({ type: 'snapshot-start', generation: 2, session: 'host-new', total: 0, streamHarExport: true });
        pair.viewer.handleMessage({ type: 'snapshot-end', generation: 2 });
      }
      if (kind === 'timeout') jest.runOnlyPendingTimers();
      fail(done);
      pair.viewer.handleMessage(result(message, data.slice(split), { offset: split, total: data.length }));
      expect(done).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  test.each(['WS', 'SSE'])('host emits a body-free %s snapshot with canonical size metadata', (method) => {
    const row = makeRow(method);
    row.url += '?token=private-query-secret';
    row.requestHeaders = [{ name: 'Authorization', value: 'Bearer private-authorization-secret' }];
    row.requestPostData.params = [{ name: 'private-param', value: 'private-value' }];
    row.initiator = { text: 'JS: app.js:3', url: 'https://cdn.example.test/app.js?sig=private-signature', lineNumber: 3, typeLabel: 'JS' };
    row.redirectURL = '/next?code=private-code';
    const sent = [];
    const fetchBodyForRow = jest.fn();
    const host = np.createMirrorHostSession({ postMessage: (message) => sent.push(message), getRows: () => [row], isPaused: () => false, fetchBodyForRow });
    host.sendSnapshot();
    const start = sent.find((message) => message.type === 'snapshot-start');
    expect(start.streamHarExport).toBe(true);
    host.handleMessage({ type: 'stream-har-request', rowId: 7, session: start.session, viewer: 'proof-viewer', requestId: 9, minimumRevision: 4, includeBodies: false });
    const chunks = sent.filter((message) => message.type === 'stream-har-result');
    expect(chunks.length).toBeGreaterThan(0);
    const entry = JSON.parse(chunks.map((chunk) => chunk.data).join(''));
    expect(JSON.stringify(entry)).not.toContain('private-');
    expect(new URL(entry.request.url).searchParams.get('token')).toBe(np.REDACTION_MARKER);
    expect(entry.request.queryString).toContainEqual({ name: 'token', value: np.REDACTION_MARKER });
    expect(entry.request.headers).toEqual([{ name: 'Authorization', value: np.REDACTION_MARKER }]);
    expect(entry.request.postData.params).toBeUndefined();
    expect(entry.request.postData.text).toBe(np.OMISSION_MARKER);
    expect([undefined, '']).toContain(entry.response.content.text);
    expect(entry._webSocketMessages).toBeUndefined();
    expect([entry.response.bodySize, entry.response.content.size, entry.response.content.compression]).toEqual([120, 900, 780]);
    expect(chunks.every((chunk) => chunk.revision === 4 && chunk.ok === true)).toBe(true);
    expect(fetchBodyForRow).not.toHaveBeenCalled();
  });

  test.each(['WS', 'SSE'])('linked host and viewer export one complete %s entry on demand', (method) => {
    const row = makeRow(method);
    const expected = np.buildHarLogFromRows([row]).log.entries[0];
    const sent = [];
    const fetchBodyForRow = jest.fn();
    let host;
    const viewer = np.createMirrorViewerSession({
      postMessage: (message) => { sent.push(message); host.handleMessage(message); },
      appendWireRow: () => {}, applyWireSnapshot: () => {},
      getLocalCount: () => 1, getLocalMaxId: () => 7,
    });
    host = np.createMirrorHostSession({
      postMessage: (message) => { sent.push(message); viewer.handleMessage(message); },
      getRows: () => [row], isPaused: () => false, fetchBodyForRow,
    });
    host.sendSnapshot();
    expect(sent.some((message) => message.type === 'stream-har-result')).toBe(false);
    const session = sent.find((message) => message.type === 'snapshot-start').session;
    const done = jest.fn();
    viewer.requestStreamHar(7, session, 4, true, done);
    expect(done).toHaveBeenCalledTimes(1);
    expect(done).toHaveBeenCalledWith(null, expected);
    expect(sent.filter((message) => message.type === 'stream-har-request')).toHaveLength(1);
    expect(sent.some((message) => message.type === 'body-request' || message.type === 'ws-export-request')).toBe(false);
    expect(fetchBodyForRow).not.toHaveBeenCalled();
  });

  test('host chunks retain one frozen entry even if the source mutates during delivery', () => {
    const row = makeRow();
    row._wsFrames = Array.from({ length: 350 }, (_unused, index) => ({ type: 'receive', time: index, binary: false, data: 'x'.repeat(1024) }));
    const expected = np.buildHarLogFromRows([row]).log.entries[0];
    const sent = [];
    const host = np.createMirrorHostSession({
      postMessage: (message) => {
        sent.push(message);
        if (message.type === 'stream-har-result' && message.offset === 0) {
          row._streamRevision = 5; row.statusText = 'Closed'; row.requestPostData.text = 'newer-request';
          row.responseContent = 'newer-response'; row.responseContentSize = 999;
          row._wsFrames[349].data = 'newer-frame';
        }
      },
      getRows: () => [row], isPaused: () => false,
    });
    host.sendSnapshot();
    const session = sent.find((message) => message.type === 'snapshot-start').session;
    host.handleMessage({ type: 'stream-har-request', rowId: 7, session, viewer: 'proof-viewer', requestId: 9, minimumRevision: 4, includeBodies: true });
    const chunks = sent.filter((message) => message.type === 'stream-har-result');
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.data.length <= 256 * 1024 && chunk.revision === 4)).toBe(true);
    expect(JSON.parse(chunks.map((chunk) => chunk.data).join(''))).toEqual(expected);
  });

  test.each(['stale revision', 'not live'])('host refuses %s without returning a partial entry', (kind) => {
    const row = makeRow();
    if (kind === 'not live') delete row._wsSocketId;
    const sent = [];
    const host = np.createMirrorHostSession({ postMessage: (message) => sent.push(message), getRows: () => [row], isPaused: () => false });
    host.sendSnapshot();
    const session = sent.find((message) => message.type === 'snapshot-start').session;
    host.handleMessage({ type: 'stream-har-request', rowId: 7, session, viewer: 'proof-viewer', requestId: 9, minimumRevision: kind === 'stale revision' ? 5 : 4, includeBodies: true });
    const replies = sent.filter((message) => message.type === 'stream-har-result');
    expect(replies).toHaveLength(1);
    expect(replies[0].ok).toBe(false);
    expect(replies[0].data).toBeUndefined();
  });
});

describe('mirror remote control (command channel + import transfer)', () => {
  const link = (options) => {
    const executed = [];
    const imports = [];
    let host;
    const viewer = np.createMirrorViewerSession({
      postMessage: (message) => host.handleMessage(message),
      appendWireRow: () => {},
      applyWireSnapshot: () => {},
      getLocalCount: () => 0,
      getLocalMaxId: () => 0,
      onHostSync: () => {},
    });
    host = np.createMirrorHostSession({
      postMessage: (message) => viewer.handleMessage(message),
      getRows: () => [],
      isPaused: () => false,
      fetchBodyForRow: () => Promise.reject(new Error('unused')),
      getControlState:
        (options && options.getControlState) ||
        (() => ({
          paused: false,
          retention: { requestLimit: 20000, unlimited: false },
          undoAvailable: true,
          streamCapture: { supported: true, enabled: false },
        })),
      executeCommand:
        (options && options.executeCommand) ||
        ((name, args, done) => {
          executed.push({ name, args });
          done(name === 'clear' ? 'nothing to clear' : '');
        }),
      receiveImportFile:
        (options && options.receiveImportFile) ||
        ((fileName, parts, done) => {
          imports.push({ fileName, bytes: parts.flatMap((part) => Array.from(part)) });
          done('');
        }),
    });
    return { host, viewer, executed, imports };
  };

  test('sync carries the host control state to the viewer', () => {
    const syncs = [];
    let host;
    const viewer = np.createMirrorViewerSession({
      postMessage: (message) => host.handleMessage(message),
      appendWireRow: () => {},
      applyWireSnapshot: () => {},
      getLocalCount: () => 0,
      getLocalMaxId: () => 0,
      onHostSync: (message) => syncs.push(message),
    });
    host = np.createMirrorHostSession({
      postMessage: (message) => viewer.handleMessage(message),
      getRows: () => [],
      isPaused: () => true,
      fetchBodyForRow: () => Promise.reject(new Error('unused')),
      getControlState: () => ({
        paused: true,
        retention: { requestLimit: 500, unlimited: false },
        undoAvailable: false,
        streamCapture: { supported: true, enabled: true },
      }),
    });
    host.sendSync();
    expect(syncs).toHaveLength(1);
    expect(syncs[0].paused).toBe(true);
    expect(syncs[0].control).toEqual({
      paused: true,
      retention: { requestLimit: 500, unlimited: false },
      undoAvailable: false,
      streamCapture: { supported: true, enabled: true },
    });
  });

  test('commands round-trip with per-command success and failure results', () => {
    const { viewer, executed } = link();
    const results = [];
    viewer.sendCommand('pause-toggle', {}, (error) => results.push(error));
    viewer.sendCommand('clear', {}, (error) => results.push(error && error.message));
    expect(executed.map((entry) => entry.name)).toEqual(['pause-toggle', 'clear']);
    expect(results[0]).toBeNull();
    expect(results[1]).toBe('nothing to clear');
  });

  test('a host without an executor refuses commands instead of dropping them', () => {
    let host;
    const viewer = np.createMirrorViewerSession({
      postMessage: (message) => host.handleMessage(message),
      appendWireRow: () => {},
      applyWireSnapshot: () => {},
      getLocalCount: () => 0,
      getLocalMaxId: () => 0,
    });
    host = np.createMirrorHostSession({
      postMessage: (message) => viewer.handleMessage(message),
      getRows: () => [],
      isPaused: () => false,
      fetchBodyForRow: () => Promise.reject(new Error('unused')),
    });
    let refusal = null;
    viewer.sendCommand('pause-toggle', {}, (error) => {
      refusal = error;
    });
    expect(refusal.message).toBe('This DevTools session does not accept mirror commands.');
  });

  test('import files chunk over the port and reassemble byte-for-byte', () => {
    const { viewer, imports } = link();
    const bytes = new Uint8Array(np.MIRROR_IMPORT_CHUNK_CHARS + 1024);
    for (let index = 0; index < bytes.length; index++) bytes[index] = index % 251;
    let result = 'pending';
    viewer.sendImportFile('capture.saz', bytes, (error) => {
      result = error;
    });
    expect(result).toBeNull();
    expect(imports).toHaveLength(1);
    expect(imports[0].fileName).toBe('capture.saz');
    expect(imports[0].bytes).toEqual(Array.from(bytes));
  });

  test('base64 helpers round-trip arbitrary bytes', () => {
    const bytes = new Uint8Array([0, 1, 127, 128, 255, 66, 10, 13]);
    expect(Array.from(np.base64ToBytes(np.bytesToBase64(bytes)))).toEqual(Array.from(bytes));
  });

  test('SAZ source limits and incomplete or invalid mirror transfers fail with reasons', () => {
    const wire = [];
    const receiveImportFile = jest.fn();
    const host = np.createMirrorHostSession({
      postMessage: (message) => wire.push(message),
      getRows: () => [],
      isPaused: () => false,
      fetchBodyForRow: () => Promise.reject(new Error('unused')),
      receiveImportFile,
    });
    host.handleMessage({ type: 'import-begin', commandId: 1, fileName: 'big.saz', size: np.MAX_SAZ_SOURCE_BYTES + 1 });
    host.handleMessage({ type: 'import-end', commandId: 2 });
    host.handleMessage({ type: 'import-begin', commandId: 3, fileName: 'large.har', size: 65 * 1024 * 1024 });
    host.handleMessage({ type: 'import-chunk', commandId: 3, data: 'YQ==' });
    host.handleMessage({ type: 'import-end', commandId: 3 });
    host.handleMessage({ type: 'import-begin', commandId: 4, fileName: 'invalid.har', size: 1 });
    host.handleMessage({ type: 'import-chunk', commandId: 4, data: '  ' });
    host.handleMessage({ type: 'import-begin', commandId: 5, fileName: 'invalid.har', size: -1 });
    expect(wire.filter((message) => message.type === 'command-result').map(({ commandId, ok, error }) =>
      [commandId, ok, error],
    )).toEqual([
      [1, false, expect.stringContaining('32 MiB')],
      [2, false, 'The import transfer was interrupted.'],
      [3, false, 'The transfer ended before its declared size was received.'],
      [4, false, 'The transferred file could not be decoded.'],
      [5, false, 'Import file size is unavailable.'],
    ]);
    expect(receiveImportFile).not.toHaveBeenCalled();
  });

  test('a disconnect fails pending commands as well as pending bodies', () => {
    const viewer = np.createMirrorViewerSession({
      postMessage: () => {},
      appendWireRow: () => {},
      applyWireSnapshot: () => {},
      getLocalCount: () => 0,
      getLocalMaxId: () => 0,
    });
    let commandError = null;
    viewer.sendCommand('pause-toggle', {}, (error) => {
      commandError = error;
    });
    viewer.failPendingBodyRequests('The DevTools session disconnected.');
    expect(commandError.message).toBe('The DevTools session disconnected.');
  });

  test('a command with no answer times out instead of hanging its affordance', () => {
    jest.useFakeTimers();
    try {
      const viewer = np.createMirrorViewerSession({
        postMessage: () => {},
        appendWireRow: () => {},
        applyWireSnapshot: () => {},
        getLocalCount: () => 0,
        getLocalMaxId: () => 0,
      });
      const results = [];
      viewer.sendCommand('pause-toggle', {}, (error) => results.push(error));
      expect(results).toHaveLength(0);
      jest.advanceTimersByTime(np.MIRROR_COMMAND_TIMEOUT_MS + 1);
      expect(results).toHaveLength(1);
      expect(results[0].message).toContain('did not answer in time');
      // A late result must not double-fire the callback.
      viewer.handleMessage({ type: 'command-result', commandId: 1, ok: true, error: '' });
      expect(results).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });

  test('an import result gets the generous budget, not the command timeout', () => {
    jest.useFakeTimers();
    try {
      const wire = [];
      const viewer = np.createMirrorViewerSession({
        postMessage: (message) => wire.push(message),
        appendWireRow: () => {},
        applyWireSnapshot: () => {},
        getLocalCount: () => 0,
        getLocalMaxId: () => 0,
      });
      const results = [];
      viewer.sendImportFile('capture.har', new Uint8Array([1, 2, 3]), (error) => results.push(error));
      jest.advanceTimersByTime(np.MIRROR_COMMAND_TIMEOUT_MS + 1);
      expect(results).toHaveLength(0);
      jest.advanceTimersByTime(np.MIRROR_IMPORT_RESULT_TIMEOUT_MS);
      expect(results).toHaveLength(1);
      expect(results[0].message).toContain('did not answer in time');
    } finally {
      jest.useRealTimers();
    }
  });

  test('a transfer that exceeds its declared size is refused mid-flight', () => {
    const wire = [];
    const host = np.createMirrorHostSession({
      postMessage: (message) => wire.push(message),
      getRows: () => [],
      isPaused: () => false,
      fetchBodyForRow: () => Promise.reject(new Error('unused')),
      receiveImportFile: (fileName, bytes, done) => done(''),
    });
    host.handleMessage({ type: 'import-begin', commandId: 7, fileName: 'lie.har', size: 30 });
    host.handleMessage({ type: 'import-chunk', commandId: 7, data: 'A'.repeat(100) });
    host.handleMessage({ type: 'import-end', commandId: 7 });
    const results = wire.filter((message) => message.type === 'command-result');
    expect(results[0].ok).toBe(false);
    expect(results[0].error).toBe('The transfer exceeded its declared size and was refused.');
    // The follow-up end for the refused transfer reports the interruption
    // and the viewer ignores it as an already-settled command.
    expect(results[1].error).toBe('The import transfer was interrupted.');
  });

  test('dropImportTransfers abandons an in-flight transfer on disconnect', () => {
    const wire = [];
    const imports = [];
    const host = np.createMirrorHostSession({
      postMessage: (message) => wire.push(message),
      getRows: () => [],
      isPaused: () => false,
      fetchBodyForRow: () => Promise.reject(new Error('unused')),
      receiveImportFile: (fileName, bytes, done) => {
        imports.push(fileName);
        done('');
      },
    });
    host.handleMessage({ type: 'import-begin', commandId: 9, fileName: 'orphan.har', size: 10 });
    host.handleMessage({ type: 'import-chunk', commandId: 9, data: np.bytesToBase64(new Uint8Array([1, 2])) });
    host.dropImportTransfers();
    host.handleMessage({ type: 'import-end', commandId: 9 });
    expect(imports).toHaveLength(0);
    const results = wire.filter((message) => message.type === 'command-result');
    expect(results[0].error).toBe('The import transfer was interrupted.');
  });
});

// The mirror protocol's session identity and message bounds. Row ids restart
// at 1 in every DevTools session and a mirror tab keeps its rows across a
// disconnect, so identity is what stops a reattached tab from aliasing an old
// session's rows onto a new session's ids — and what stops a duplicated tab,
// sharing the same port, from settling the other tab's callbacks.
describe('mirror session identity and bounds', () => {
  const captureViewer = () => {
    const seen = { snapshots: [], appended: [], posted: [] };
    const viewer = np.createMirrorViewerSession({
      postMessage: (message) => seen.posted.push(message),
      appendWireRow: (wireRow) => seen.appended.push(wireRow),
      applyWireSnapshot: (rows, options) => seen.snapshots.push({ rows, options }),
      getLocalCount: () => 0,
      getLocalMaxId: () => 0,
      onHostSync: () => {},
    });
    return { viewer, seen };
  };

  test('preserves optional response search coverage without changing legacy match results', async () => {
    const { viewer, seen } = captureViewer();
    viewer.handleMessage({ type: 'snapshot-start', generation: 1, session: 'session-a', fullPayloadSearch: true, total: 0 });
    viewer.handleMessage({ type: 'snapshot-end', generation: 1 });
    const withCoverage = viewer.requestFullSearch(7, 'session-a', ['example'], {}, null, null, undefined, true);
    const plain = viewer.requestFullSearch(7, 'session-a', ['example'], {}, null, null);
    const [detailedRequest, plainRequest] = seen.posted.filter((message) => message.type === 'full-search-request');
    expect(detailedRequest.coverage).toBe(true);
    expect(plainRequest.coverage).toBeUndefined();
    for (const request of [detailedRequest, plainRequest]) {
      viewer.handleMessage({
        type: 'full-search-result', viewer: request.viewer, requestId: request.requestId,
        session: request.session, rowId: request.rowId, ok: false, reason: 'overBudget',
      });
    }
    await expect(withCoverage).resolves.toEqual({ results: null, reason: 'overBudget' });
    await expect(plain).resolves.toBeNull();
  });

  test('a snapshot from a new host session is applied as a rebuild, not a reconcile', () => {
    const { viewer, seen } = captureViewer();
    viewer.handleMessage({ type: 'snapshot-start', generation: 1, session: 'session-a', total: 0 });
    viewer.handleMessage({ type: 'snapshot-end', generation: 1 });
    viewer.handleMessage({ type: 'snapshot-start', generation: 2, session: 'session-b', total: 0 });
    viewer.handleMessage({ type: 'snapshot-end', generation: 2 });
    expect(seen.snapshots).toHaveLength(2);
    expect(seen.snapshots[0].options.sessionChanged).toBe(false);
    expect(seen.snapshots[1].options.sessionChanged).toBe(true);
  });

  test('a pushed row from a different session is ignored and the sync heartbeat forces a resync', () => {
    const { viewer, seen } = captureViewer();
    viewer.handleMessage({ type: 'row', session: 'session-a', row: { id: 1 } });
    expect(seen.appended).toHaveLength(1);
    viewer.handleMessage({ type: 'row', session: 'session-b', row: { id: 1 } });
    expect(seen.appended).toHaveLength(1);
    viewer.handleMessage({ type: 'sync', session: 'session-b', count: 0, maxId: 0, paused: false });
    expect(seen.posted.filter((message) => message.type === 'snapshot-request')).toHaveLength(1);
  });

  test('results echoing another viewer nonce never settle this tab, and the echo settles it once', () => {
    const { viewer, seen } = captureViewer();
    const outcomes = [];
    viewer.requestBody(7, (error, payload) => outcomes.push({ error, payload }));
    const request = seen.posted.find((message) => message.type === 'body-request');
    expect(typeof request.viewer).toBe('string');
    viewer.handleMessage({
      type: 'body-result',
      requestId: request.requestId,
      viewer: 'some-other-tab',
      ok: true,
      content: 'wrong',
      encoding: '',
    });
    expect(outcomes).toHaveLength(0);
    viewer.handleMessage({
      type: 'body-result',
      requestId: request.requestId,
      viewer: request.viewer,
      ok: true,
      content: 'right',
      encoding: '',
    });
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0].payload.content).toBe('right');
  });

  test('snapshot chunks split on the byte bound, not only the 500-row count', () => {
    const rows = Array.from({ length: 3 }, (_unused, index) => ({
      id: index + 1,
      startedDateTime: '2026-08-29T00:00:00.000Z',
      duration: 1,
      method: 'WS',
      url: 'wss://stream.example.test/live',
      requestHeaders: [],
      // Half the per-chunk character budget of frame text per row: three rows
      // would once have shipped as a single 500-row chunk and thrown past the
      // port limit; the byte bound now flushes after each.
      requestPostData: { mimeType: 'text/plain', text: 'x'.repeat(1.5 * 1024 * 1024) },
      status: '',
      statusText: 'Open',
      protocol: 'WS',
      responseHeaders: [],
      size: 0,
      type: 'websocket',
      timings: {},
      initiator: null,
    }));
    const posted = [];
    const host = np.createMirrorHostSession({
      postMessage: (message) => posted.push(message),
      getRows: () => rows,
      isPaused: () => false,
      fetchBodyForRow: () => Promise.reject(new Error('unused')),
    });
    host.sendSnapshot();
    const chunkMessages = posted.filter((message) => message.type === 'snapshot-rows');
    expect(chunkMessages).toHaveLength(3);
    expect(chunkMessages.every((message) => message.rows.length === 1)).toBe(true);
    const startMessage = posted.find((message) => message.type === 'snapshot-start');
    expect(typeof startMessage.session).toBe('string');
    expect(startMessage.session.length).toBeGreaterThan(0);
  });
});


describe('details header identity helpers', () => {
  test('splitUrlForTitle separates host, pathname, the query count and the fragment', () => {
    expect(np.splitUrlForTitle('https://example.com/api/data?q=1&r=2')).toEqual({
      host: 'example.com',
      userinfo: '',
      pathname: '/api/data',
      search: '?q=1&r=2',
      hash: '',
      queryCount: 2,
      scheme: 'https://',
    });
    // The fragment is part of the URL and part of the URL row's selectable
    // value; the breakdown cannot show it if this does not hand it over.
    expect(np.splitUrlForTitle('https://example.com/docs?page=2#section-4')).toEqual({
      host: 'example.com',
      userinfo: '',
      pathname: '/docs',
      search: '?page=2',
      hash: '#section-4',
      queryCount: 1,
      scheme: 'https://',
    });
    expect(np.splitUrlForTitle('http://localhost:3000/test')).toEqual({
      host: 'localhost:3000',
      userinfo: '',
      pathname: '/test',
      search: '',
      hash: '',
      queryCount: 0,
      scheme: 'http://',
    });
    // Credentials live between the scheme and the host, and URL.host drops
    // them: taking the host alone rendered and copied
    // 'https://creds.example.test/vault/item?k=1' for a request the panel
    // actually saw as 'https://alice:s3cret@creds.example.test/vault/item?k=1'.
    expect(np.splitUrlForTitle('https://alice:s3cret@creds.example.test/vault/item?k=1')).toEqual({
      host: 'creds.example.test',
      userinfo: 'alice:s3cret@',
      pathname: '/vault/item',
      search: '?k=1',
      hash: '',
      queryCount: 1,
      scheme: 'https://',
    });
    // A username with no password keeps its single '@' and nothing else.
    expect(np.splitUrlForTitle('https://svc@api.example.test:8443/health#live')).toEqual({
      host: 'api.example.test:8443',
      userinfo: 'svc@',
      pathname: '/health',
      search: '',
      hash: '#live',
      queryCount: 0,
      scheme: 'https://',
    });
    // Opaque schemes follow extractUrlParts: the scheme stands in for the host.
    expect(np.splitUrlForTitle('blob:https://cdn.example.test/5d76341a')).toEqual({
      host: 'blob:',
      userinfo: '',
      pathname: 'https://cdn.example.test/5d76341a',
      search: '',
      hash: '',
      queryCount: 0,
      scheme: '',
    });
    expect(np.splitUrlForTitle('not-a-url')).toEqual({
      host: '',
      userinfo: '',
      pathname: 'not-a-url',
      search: '',
      hash: '',
      queryCount: 0,
      scheme: '',
    });
    expect(np.splitUrlForTitle(null).pathname).toBe('');
    // Every piece of a parsable URL is accounted for, so nothing the row
    // renders from these parts can silently drop part of the address. This is
    // an EQUALITY, not an endsWith: the suffix form could not see the missing
    // 'alice:s3cret@', because what it dropped was a prefix.
    for (const url of [
      'https://example.com/api/data?q=1&r=2',
      'https://example.com/docs?page=2#section-4',
      'https://user@example.com:8443/a/b?c=d#e',
      'https://alice:s3cret@creds.example.test/vault/item?k=1',
      'https://svc@api.example.test:8443/health#live',
      'http://api.example.test:8080/ported/endpoint?a=1&b=2#frag',
      'blob:https://cdn.example.test/5d76341a',
    ]) {
      const parts = np.splitUrlForTitle(url);
      const rebuilt = parts.scheme + parts.userinfo + parts.host + parts.pathname + parts.search + parts.hash;
      expect([url, rebuilt]).toEqual([url, url]);
    }
  });

  test('planTitlePathText keeps the endpoint whole and never drops text unmarked', () => {
    // One character is one unit of budget, so the pixel rule can be reasoned
    // about exactly; the panel passes a canvas measurer of the same shape.
    const measure = (text) => text.length;
    const pathname = '/gampad/ads/deep/nested/segments/final-segment.js';
    expect(np.planTitlePathText(pathname, 200, measure)).toBe(pathname);
    expect(np.planTitlePathText(pathname, pathname.length, measure)).toBe(pathname);
    const shortened = np.planTitlePathText(pathname, 24, measure);
    expect(shortened).toBe('/gampa…/final-segment.js');
    expect(shortened).toHaveLength(24);
    // Down to the ellipsis plus the last segment, the segment is intact.
    expect(np.planTitlePathText(pathname, 18, measure)).toBe('…/final-segment.js');
    for (let budget = 19; budget < pathname.length; budget += 1) {
      const candidate = np.planTitlePathText(pathname, budget, measure);
      expect(candidate).toHaveLength(budget);
      expect(candidate.endsWith('/final-segment.js')).toBe(true);
      expect(candidate.startsWith('/')).toBe(true);
    }
    // Only when the last segment alone is longer than the budget does its
    // own head give way, and the tail (extension) still survives.
    expect(np.planTitlePathText(pathname, 10, measure)).toBe('…egment.js');
    expect(np.planTitlePathText(pathname, 1, measure)).toBe('…');
    expect(np.planTitlePathText('no-slashes-at-all', 8, measure)).toBe('…-at-all');
    expect(np.planTitlePathText('', 5, measure)).toBe('');
    expect(np.planTitlePathText('/a/b/', 4, measure)).toBe('/a…/');
    // The property the header's invariant rests on: every result is either
    // the pathname itself or carries a '…'. A budget of zero or less is not
    // an excuse to emit a bare segment that reads as a complete path.
    for (const candidatePath of [pathname, '/a', '/', 'no-slashes-at-all', '/a/b/']) {
      for (let budget = -3; budget <= candidatePath.length + 2; budget += 1) {
        const rendered = np.planTitlePathText(candidatePath, budget, measure);
        expect([budget, rendered === candidatePath || rendered.indexOf('…') !== -1]).toEqual([budget, true]);
      }
    }
  });

  test('longestFittingLength bisects a monotone candidate without a retry loop', () => {
    const calls = [];
    const measure = (text) => {
      calls.push(text);
      return text.length;
    };
    expect(np.longestFittingLength(10, (n) => 'x'.repeat(n), measure, 4)).toBe(4);
    expect(np.longestFittingLength(10, (n) => 'x'.repeat(n), measure, 0)).toBe(0);
    expect(np.longestFittingLength(10, (n) => 'x'.repeat(n), measure, 100)).toBe(10);
    // A negative maximum cannot make the search run backwards.
    expect(np.longestFittingLength(-4, (n) => 'x'.repeat(n), measure, 100)).toBe(0);
    // Bisection, not a walk: 11 candidates are decided in at most 4 probes.
    calls.length = 0;
    np.longestFittingLength(10, (n) => 'x'.repeat(n), measure, 7);
    expect(calls.length).toBeLessThanOrEqual(4);
  });

  test('isMonoValue marks opaque keys and long whitespace-free values', () => {
    for (const key of [
      'URL',
      'Authorization',
      'Cookie',
      'Set-Cookie',
      'set-cookie',
      'ETag',
      'If-None-Match',
      'x-request-id',
      'X-Request-ID',
      'traceparent',
    ]) {
      expect(np.isMonoValue(key, 'short')).toBe(true);
    }
    expect(np.isMonoValue('Set-Cookie #2', 'sid=1')).toBe(true);
    expect(np.isMonoValue('Accept', 'text/html')).toBe(false);
    expect(np.isMonoValue('User-Agent', 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36')).toBe(false);
    expect(np.isMonoValue('X-Trace', 'a'.repeat(41))).toBe(true);
    expect(np.isMonoValue('X-Trace', 'a'.repeat(40))).toBe(false);
    expect(np.isMonoValue('X-Trace', 'a'.repeat(20) + ' ' + 'b'.repeat(30))).toBe(false);
    expect(np.isMonoValue('gdpr_consent', 'CQAbcDEFghIJklMNopQRstUVwxYZ0123456789ABCDEFG')).toBe(true);
    expect(np.isMonoValue(null, null)).toBe(false);
  });
});

describe('kv value planning', () => {
  test('splitAtDelimiters breaks after & ; / only for whitespace-free text', () => {
    expect(np.splitAtDelimiters('a=1&b=2&c=3')).toEqual(['a=1&', 'b=2&', 'c=3']);
    expect(np.splitAtDelimiters('sid=abc;path=/;secure')).toEqual(['sid=abc;', 'path=/', ';', 'secure']);
    expect(np.splitAtDelimiters('/v1/orders/')).toEqual(['/', 'v1/', 'orders/']);
    expect(np.splitAtDelimiters('a=1&b=2 c=3')).toEqual(['a=1&b=2 c=3']);
    expect(np.splitAtDelimiters('plain-token')).toEqual(['plain-token']);
    expect(np.splitAtDelimiters('')).toEqual(['']);
    expect(np.splitAtDelimiters(null)).toEqual(['']);
    // The segments always join back to the original text: <wbr> adds nothing
    // to what copy actions and find-in-page read.
    const cookie = Array.from({ length: 40 }, (_unused, index) => 'k' + index + '=v' + index).join(';');
    expect(np.splitAtDelimiters(cookie).join('')).toBe(cookie);
  });
  test('splitCommaList breaks after each comma of a list of three or more', () => {
    expect(np.splitCommaList('alpha,beta,gamma,delta')).toEqual(['alpha,', 'beta,', 'gamma,', 'delta']);
    // Two items read as one datum — a locale pair, a coordinate — and stay whole.
    expect(np.splitCommaList('alpha,beta')).toEqual(['alpha,beta']);
    expect(np.splitCommaList('alpha')).toEqual(['alpha']);
    // Text with whitespace already has break points of its own.
    expect(np.splitCommaList('alpha, beta, gamma')).toEqual(['alpha, beta, gamma']);
    expect(np.splitCommaList('')).toEqual(['']);
    expect(np.splitCommaList(null)).toEqual(['']);
    // A trailing comma leaves no empty tail behind, and every case joins back
    // to the source: the breaks add nothing to what copy and find-in-page read.
    expect(np.splitCommaList('a,b,c,')).toEqual(['a,', 'b,', 'c,']);
    for (const value of ['alpha,beta,gamma,delta', 'a,b,c,', 'alpha,beta', 'alpha', '']) {
      expect([value, np.splitCommaList(value).join('')]).toEqual([value, value]);
    }
  });

  test('decodeQueryValue decodes a percent-encoded token and keeps an undecodable one', () => {
    expect(np.decodeQueryValue('%2Fdashboard')).toBe('/dashboard');
    expect(np.decodeQueryValue('hello+world')).toBe('hello world');
    expect(np.decodeQueryValue('plain')).toBe('plain');
    // A lone '%' is not an escape: decodeURIComponent throws, and the token as
    // captured is the only honest thing left to show.
    expect(np.decodeQueryValue('100%')).toBe('100%');
    expect(np.decodeQueryValue('%E0%A4%A')).toBe('%E0%A4%A');
    expect(np.decodeQueryValue('')).toBe('');
    expect(np.decodeQueryValue(null)).toBe('');
  });

  test('planSegmentedUrl splits the address into origin, path and query tokens', () => {
    const plan = np.planSegmentedUrl('https://api.example.test:8443/v1/orders?q=beacon&page=2#totals');
    expect(plan.segmented).toBe(true);
    expect(plan.scheme).toBe('https://');
    expect(plan.host).toBe('api.example.test:8443');
    expect(plan.pathname).toBe('/v1/orders');
    expect(plan.hash).toBe('#totals');
    expect(plan.tokens.map((token) => [token.name, token.value])).toEqual([
      ['q', 'beacon'],
      ['page', '2'],
    ]);
    // Nothing decodes here, so the row shows no decoded reading at all.
    expect(plan.decodes).toBe(false);
    // The parts are exhaustive: what the segmented row paints IS the URL, so a
    // selection of that row is still an address a tool will accept.
    for (const url of [
      'https://app.example.test/dashboard',
      'https://alice:s3cret@creds.example.test/vault/item?k=1',
      'http://api.example.test:8080/ported/endpoint?a=1&b=2',
      'https://auth.example.test/login?next=%2Fdashboard&lang=ja',
      'https://api.example.test/search?flag&q=beacon',
    ]) {
      const parts = np.planSegmentedUrl(url);
      expect([url, parts.scheme + parts.userinfo + parts.host + parts.pathname + parts.search + parts.hash]).toEqual([
        url,
        url,
      ]);
      // And the query tokens reassemble the search string they were split from.
      const rebuilt = parts.tokens.length ? '?' + parts.tokens.map((token) => token.raw).join('&') : parts.search;
      expect([url, rebuilt]).toEqual([url, parts.search]);
    }
  });

  test('planSegmentedUrl refuses to segment an address its parts cannot spell back', () => {
    // new URL() NORMALIZES, and the segmented rendering paints the parts. A
    // Query parameter arrives already decoded by searchParams, so a value like
    // 'https://CB.Example.TEST:443/return?a=1' reached the renderer and was
    // painted 'https://cb.example.test/return?a=1' — a host string and a port
    // the request never sent, with nothing on screen saying so. Every shape
    // below is refused, and the caller renders `raw`, which is the token.
    for (const [url, normalized] of [
      ['https://CB.Example.TEST/return', 'https://cb.example.test/return'],
      ['https://cb.example.test:443/return', 'https://cb.example.test/return'],
      ['http://cb.example.test:80/return', 'http://cb.example.test/return'],
      ['https://cb.example.test', 'https://cb.example.test/'],
      ['https://cb.example.test/a/../b', 'https://cb.example.test/b'],
      ['https://cb.example.test/a b', 'https://cb.example.test/a%20b'],
      ['HTTPS://cb.example.test/return', 'https://cb.example.test/return'],
    ]) {
      const plan = np.planSegmentedUrl(url);
      const rebuilt = plan.scheme + plan.userinfo + plan.host + plan.pathname + plan.search + plan.hash;
      expect([url, plan.reconstructs, plan.segmented, rebuilt]).toEqual([url, false, false, normalized]);
      // The plan still carries the source verbatim, so the fallback rendering
      // shows the bytes the parameter held.
      expect([url, plan.raw]).toEqual([url, url]);
    }
    // An address that survives the round trip keeps the segmented rendering.
    for (const url of [
      'https://cb.example.test/return?a=1',
      'https://cb.example.test:8443/return?a=1#top',
      'https://alice:s3cret@cb.example.test/vault',
    ]) {
      expect([url, np.planSegmentedUrl(url).reconstructs, np.planSegmentedUrl(url).segmented]).toEqual([
        url,
        true,
        true,
      ]);
    }
  });

  test('planSegmentedUrl offers a decoded query only where decoding changes it', () => {
    const encoded = np.planSegmentedUrl('https://auth.example.test/login?next=%2Fdashboard%3Ftab%3Dbilling&lang=ja');
    expect(encoded.decodes).toBe(true);
    expect(encoded.decodedSearch).toBe('?next=/dashboard?tab=billing&lang=ja');
    // The raw string is untouched by the decode: it is what every copy path
    // reads, and '?next=/dashboard' is a different URL from '?next=%2Fdashboard'.
    expect(encoded.search).toBe('?next=%2Fdashboard%3Ftab%3Dbilling&lang=ja');
    expect(encoded.raw).toBe('https://auth.example.test/login?next=%2Fdashboard%3Ftab%3Dbilling&lang=ja');
    // A value the decoder refuses keeps its token; the row still decodes the
    // rest rather than falling back to nothing.
    const partial = np.planSegmentedUrl('https://cdn.example.test/asset?discount=100%&size=4%20x');
    expect(partial.decodes).toBe(true);
    expect(partial.decodedSearch).toBe('?discount=100%&size=4 x');
    expect(partial.tokens.map((token) => token.decodes)).toEqual([false, true]);
    // A parameter with no '=' keeps its name and gains no '='.
    const flag = np.planSegmentedUrl('https://api.example.test/search?flag&q=beacon');
    expect(flag.tokens.map((token) => token.hasValue)).toEqual([false, true]);
    expect(flag.decodedSearch).toBe('?flag&q=beacon');
    // A string the URL parser refuses is not segmented and carries no tokens.
    const opaque = np.planSegmentedUrl('not a url at all');
    expect([opaque.segmented, opaque.tokens, opaque.decodes, opaque.decodedSearch]).toEqual([false, [], false, '']);
  });

  test('isNestedQueryValue accepts a value that is itself a query string', () => {
    expect(np.isNestedQueryValue('utm_source=news&utm_id=77&cid=abc')).toBe(true);
    expect(np.isNestedQueryValue('a=1&b=2')).toBe(true);
    expect(np.isNestedQueryValue('a=&b=')).toBe(true);
    // One pair is a value that happens to hold an '=', not a query string.
    expect(np.isNestedQueryValue('a=1')).toBe(false);
    expect(np.isNestedQueryValue('eyJhbGciOiJIUzI1NiJ9')).toBe(false);
    expect(np.isNestedQueryValue('https://auth.example.test/callback?code=9&state=7')).toBe(false);
    expect(np.isNestedQueryValue('a=1&=2')).toBe(false);
    expect(np.isNestedQueryValue('')).toBe(false);
    expect(np.isNestedQueryValue(null)).toBe(false);
  });

  test('parseNestedQueryValue decodes the pairs inside a nested query value', () => {
    // The Query tab's values arrive already decoded by searchParams, so what
    // is nested inside them carries a second layer of encoding.
    expect(np.parseNestedQueryValue('utm_source=news&path=%2Fhome&label=hello+world')).toEqual([
      { name: 'utm_source', value: 'news' },
      { name: 'path', value: '/home' },
      { name: 'label', value: 'hello world' },
    ]);
    expect(np.parseNestedQueryValue('a=1')).toEqual([]);
    expect(np.parseNestedQueryValue('')).toEqual([]);
  });

  test('isAbsoluteHttpUrl accepts only an http(s) address with a host', () => {
    expect(np.isAbsoluteHttpUrl('https://auth.example.test/callback?code=9')).toBe(true);
    expect(np.isAbsoluteHttpUrl('http://api.example.test:8080/x')).toBe(true);
    expect(np.isAbsoluteHttpUrl('/callback?code=9')).toBe(false);
    expect(np.isAbsoluteHttpUrl('mailto:someone@example.test')).toBe(false);
    expect(np.isAbsoluteHttpUrl('javascript:alert(1)')).toBe(false);
    expect(np.isAbsoluteHttpUrl('data:text/plain,hello')).toBe(false);
    expect(np.isAbsoluteHttpUrl('news')).toBe(false);
    expect(np.isAbsoluteHttpUrl('')).toBe(false);
    expect(np.isAbsoluteHttpUrl(null)).toBe(false);
  });

  test('planKvValue clamps only values past 240 characters', () => {
    expect(np.KV_CLAMP_CHARS).toBe(240);
    const short = np.planKvValue('x'.repeat(240));
    expect(short.clamped).toBe(false);
    expect(short.chars).toBe(240);
    const long = np.planKvValue('y'.repeat(241));
    expect(long.clamped).toBe(true);
    expect(long.chars).toBe(241);
    expect(long.text).toBe('y'.repeat(241));
    expect(np.planKvValue(null)).toEqual({ text: '', chars: 0, clamped: false, segments: [''] });
    const url = 'https://ads.example.test/gampad/ads?' + Array.from({ length: 31 }, (_u, i) => 'p' + i + '=' + 'v'.repeat(40)).join('&');
    const plan = np.planKvValue(url);
    expect(plan.clamped).toBe(true);
    expect(plan.chars).toBe(url.length);
    expect(plan.segments.length).toBeGreaterThan(31);
    expect(plan.segments.join('')).toBe(url);
  });
});

describe('planDetailsSummary', () => {
  const baseRow = {
    status: 200,
    statusText: 'OK',
    type: 'application/json',
    protocol: 'HTTP/2',
    size: 1536,
    duration: 184,
    operation: '',
    responseHeaders: [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }],
  };

  test('503 rows surface Retry-After beside the status', () => {
    const plan = np.planDetailsSummary({
      ...baseRow,
      status: 503,
      statusText: 'Service Unavailable',
      duration: 2450,
      responseHeaders: [...baseRow.responseHeaders, { name: 'Retry-After', value: '30' }],
    });
    expect(plan).toEqual({
      status: { code: 503, text: '503 Service Unavailable', statusClass: '5xx' },
      contentType: 'application/json',
      size: '1.5 KB',
      servedFrom: '',
      duration: '2.45 s',
      protocol: 'HTTP/2',
      operation: '',
      chip: { name: 'Retry-After', value: '30' },
    });
    // 429 shares the chip; a 500 without the header gets none.
    expect(
      np.planDetailsSummary({ ...baseRow, status: 429, responseHeaders: [{ name: 'retry-after', value: '120' }] }).chip,
    ).toEqual({ name: 'Retry-After', value: '120' });
    expect(np.planDetailsSummary({ ...baseRow, status: 500 }).chip).toBeNull();
  });

  test('3xx rows surface Location and 401 rows the WWW-Authenticate scheme', () => {
    const redirect = np.planDetailsSummary({
      ...baseRow,
      status: 302,
      statusText: 'Found',
      responseHeaders: [{ name: 'Location', value: 'https://auth.example.test/login?next=%2Fdashboard' }],
    });
    expect(redirect.status).toEqual({ code: 302, text: '302 Found', statusClass: '3xx' });
    expect(redirect.chip).toEqual({ name: 'Location', value: 'https://auth.example.test/login?next=%2Fdashboard' });
    // No content-type header: the row's HAR mime type stands in.
    expect(redirect.contentType).toBe('application/json');

    const unauthorized = np.planDetailsSummary({
      ...baseRow,
      status: 401,
      statusText: 'Unauthorized',
      responseHeaders: [
        { name: 'content-type', value: 'application/problem+json' },
        { name: 'www-authenticate', value: 'Bearer realm="api", error="invalid_token"' },
      ],
    });
    expect(unauthorized.status).toEqual({ code: 401, text: '401 Unauthorized', statusClass: '4xx' });
    expect(unauthorized.chip).toEqual({ name: 'WWW-Authenticate', value: 'Bearer' });
    expect(unauthorized.contentType).toBe('application/problem+json');
    // A 403 is not a challenge, so it carries no chip.
    expect(np.planDetailsSummary({ ...baseRow, status: 403 }).chip).toBeNull();
  });

  test('missing facts stay out of the strip so their rows can remain', () => {
    const pending = np.planDetailsSummary({
      status: 0,
      statusText: '',
      type: 'x-unknown',
      protocol: '',
      size: null,
      duration: null,
      operation: 'GetViewer',
      responseHeaders: [],
    });
    expect(pending).toEqual({
      status: null,
      contentType: '',
      size: '',
      servedFrom: '',
      duration: '',
      protocol: '',
      operation: 'GetViewer',
      chip: null,
    });
    expect(np.planDetailsSummary(null).status).toBeNull();
    // A status without reason phrase renders the bare code.
    expect(np.planDetailsSummary({ ...baseRow, statusText: '' }).status.text).toBe('200');
  });
});

// Tier 2 tabs-and-panes: the JSON tree's fold defaults and long-string
// folding, the Raw view's request-line split and JSON body, the tab
// fallback plan, and the Japanese frames of the new empty-pane strings.
// These renderers build real DOM structure, so a small tree-keeping element
// factory replaces the flat setup.js mock for this block.
describe('json tree, raw view and tab signal contracts', () => {
  let previousCreateElement;
  let previousCreateTextNode;

  const makeTextNode = (text) => ({ nodeType: 3, textContent: String(text), parentNode: null });

  const makeEl = (tagName) => {
    const el = {
      nodeType: 1,
      tagName: String(tagName).toUpperCase(),
      className: '',
      style: {},
      dataset: {},
      attributes: {},
      listeners: {},
      children: [],
      childNodes: [],
      parentNode: null,
      open: false,
      get textContent() {
        return el.childNodes.map((child) => child.textContent).join('');
      },
      set textContent(value) {
        el.childNodes = [];
        el.children = [];
        if (value !== '') el.childNodes.push(makeTextNode(value));
      },
      get nextElementSibling() {
        if (!el.parentNode) return null;
        const siblings = el.parentNode.children;
        return siblings[siblings.indexOf(el) + 1] || null;
      },
      appendChild(child) {
        child.parentNode = el;
        el.childNodes.push(child);
        if (child.nodeType === 1) el.children.push(child);
        return child;
      },
      insertBefore(child, ref) {
        child.parentNode = el;
        const at = el.childNodes.indexOf(ref);
        el.childNodes.splice(at < 0 ? el.childNodes.length : at, 0, child);
        if (child.nodeType === 1) {
          const elementAt = el.children.indexOf(ref);
          el.children.splice(elementAt < 0 ? el.children.length : elementAt, 0, child);
        }
        return child;
      },
      remove() {
        if (!el.parentNode) return;
        const parent = el.parentNode;
        parent.childNodes = parent.childNodes.filter((node) => node !== el);
        parent.children = parent.children.filter((node) => node !== el);
        el.parentNode = null;
      },
      setAttribute(name, value) {
        el.attributes[name] = String(value);
      },
      getAttribute(name) {
        return Object.prototype.hasOwnProperty.call(el.attributes, name) ? el.attributes[name] : null;
      },
      addEventListener(type, handler) {
        (el.listeners[type] = el.listeners[type] || []).push(handler);
      },
      click() {
        (el.listeners.click || []).forEach((handler) => handler({ preventDefault() {} }));
      },
      classList: {
        add(...names) {
          const set = new Set(el.className.split(/\s+/).filter(Boolean));
          names.forEach((name) => set.add(name));
          el.className = Array.from(set).join(' ');
        },
        remove(...names) {
          const set = new Set(el.className.split(/\s+/).filter(Boolean));
          names.forEach((name) => set.delete(name));
          el.className = Array.from(set).join(' ');
        },
        toggle(name, force) {
          const has = el.classList.contains(name);
          const next = force === undefined ? !has : !!force;
          if (next) el.classList.add(name);
          else el.classList.remove(name);
          return next;
        },
        contains(name) {
          return el.className.split(/\s+/).includes(name);
        },
      },
      querySelectorAll(selector) {
        return collect(el, selector);
      },
      querySelector(selector) {
        return collect(el, selector)[0] || null;
      },
    };
    return el;
  };

  // Supports the selectors the code under test uses: "tag.class", ".class", "tag".
  function matches(el, selector) {
    const [tag, ...classes] = selector.split('.');
    if (tag && el.tagName !== tag.toUpperCase()) return false;
    return classes.every((name) => el.classList.contains(name));
  }
  function collect(root, selector) {
    const found = [];
    const walk = (node) => {
      node.children.forEach((child) => {
        if (matches(child, selector.trim())) found.push(child);
        walk(child);
      });
    };
    walk(root);
    return found;
  }
  const byClass = (root, name) => collect(root, '.' + name);
  const detailsIn = (root) => collect(root, 'details');

  // The loadViewPreset suite's jest.resetAllMocks() also emptied the
  // document query mocks applyLanguage walks; give them inert answers here.
  let previousQuerySelector;
  let previousQuerySelectorAll;

  beforeAll(() => {
    previousCreateElement = document.createElement.getMockImplementation();
    previousCreateTextNode = document.createTextNode.getMockImplementation();
    previousQuerySelector = document.querySelector.getMockImplementation();
    previousQuerySelectorAll = document.querySelectorAll.getMockImplementation();
    document.createElement.mockImplementation(makeEl);
    document.createTextNode.mockImplementation(makeTextNode);
    document.querySelector.mockImplementation(() => null);
    document.querySelectorAll.mockImplementation(() => []);
  });

  // Tests in here switch the panel to Japanese to read the Japanese frames.
  // Restoring only in afterAll left every later test in this block running in
  // Japanese; the language goes back after each test, as the uiText suite
  // above already does.
  afterEach(() => {
    np.applyLanguage('en');
  });

  afterAll(() => {
    np.applyLanguage('en');
    document.createElement.mockImplementation(previousCreateElement);
    document.createTextNode.mockImplementation(previousCreateTextNode);
    document.querySelector.mockImplementation(previousQuerySelector);
    document.querySelectorAll.mockImplementation(previousQuerySelectorAll);
  });

  test('nodes deeper than the open depth start folded; the controls expand and collapse them', () => {
    expect(np.JSON_TREE_OPEN_DEPTH).toBe(2);
    const tree = np.renderJsonTree(
      JSON.stringify({ data: { user: { profile: { name: 'ok' }, tags: [1, 2] }, count: 2 } }),
    );
    const nodes = detailsIn(tree);
    expect(nodes.map((node) => [node.dataset.depth, node.open])).toEqual([
      ['0', true], // root
      ['1', true], // data
      ['2', true], // user
      ['3', false], // profile
      ['3', false], // tags
    ]);

    const controls = byClass(tree, 'json-tree-controls');
    expect(controls).toHaveLength(1);
    // The controls come before the tree so they read as its toolbar, and
    // they are not .link-btn, which the pane search would click through.
    expect(tree.children[0]).toBe(controls[0]);
    const [expandAll, collapseAll] = controls[0].children;
    expect(expandAll.textContent).toBe('Expand all');
    expect(collapseAll.textContent).toBe('Collapse all');
    expect(expandAll.classList.contains('link-btn')).toBe(false);
    expandAll.click();
    expect(nodes.map((node) => node.open)).toEqual([true, true, true, true, true]);
    collapseAll.click();
    // Collapse keeps the root open so the outline stays visible.
    expect(nodes.map((node) => node.open)).toEqual([true, false, false, false, false]);
  });

  test('a one-node tree and a primitive root get no controls', () => {
    expect(byClass(np.renderJsonTree('{"ok":true}'), 'json-tree-controls')).toHaveLength(0);
    expect(byClass(np.renderJsonTree('42'), 'json-tree-controls')).toHaveLength(0);
    expect(np.renderJsonTree('not json')).toBeNull();
  });

  test('summary clicks that end with a live selection do not toggle the node', () => {
    const tree = np.renderJsonTree('{"a":{"b":1}}');
    const summary = byClass(tree, 'json-tree-summary')[0];
    const handler = summary.listeners.click[0];
    const event = { preventDefault: jest.fn() };
    global.window.getSelection = () => ({ isCollapsed: true });
    handler(event);
    expect(event.preventDefault).not.toHaveBeenCalled();
    global.window.getSelection = () => ({ isCollapsed: false });
    handler(event);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    delete global.window.getSelection;
    handler(event);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
  });

  test('long or multi-line strings fold to one line and keep the whole string in one text node', () => {
    expect(np.JSON_TREE_LONG_STRING_CHARS).toBe(120);
    const long = 'x'.repeat(121);
    const multi = 'first line\nsecond line';
    const short = 'y'.repeat(120);
    const quoted = 'he said "hi" \\ then\nleft';
    const tree = np.renderJsonTree(JSON.stringify({ long, multi, short }));
    const lines = byClass(tree, 'json-tree-line');
    expect(lines.map((line) => line.classList.contains('json-tree-line--long'))).toEqual([true, true, false]);

    const [longLine, multiLine, shortLine] = lines;
    const value = byClass(longLine, 'json-tree-str')[0];
    expect(value.className).toBe('syn-str json-tree-str');
    // Quotes and body in ONE node, carrying the same JSON escaping a short
    // value gets: split across three nodes, a pane search spanning the
    // opening quote had no single text node to match in.
    expect(value.childNodes.map((node) => node.textContent)).toEqual([JSON.stringify(long)]);
    // The comma closes the value and sits next to it; the fold control comes
    // after, so the row does not read `"key": "value…" ▸,`.
    expect(longLine.childNodes.map((node) => node.textContent)).toEqual([
      '"long"',
      ': ',
      JSON.stringify(long),
      ',',
      '▸',
    ]);
    const toggle = value.nextElementSibling;
    expect(toggle.className).toBe('json-tree-str-toggle');
    expect(toggle.textContent).toBe('▸');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('aria-label')).toBe('Show the full string');
    toggle.click();
    expect(value.classList.contains('json-tree-str--expanded')).toBe(true);
    expect(toggle.textContent).toBe('▾');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.getAttribute('aria-label')).toBe('Show the first line only');
    toggle.click();
    expect(value.classList.contains('json-tree-str--expanded')).toBe(false);

    expect(byClass(multiLine, 'json-tree-str')[0].childNodes[0].textContent).toBe(JSON.stringify(multi));
    // A short string keeps the escaped one-line form and no toggle.
    expect(byClass(shortLine, 'json-tree-str')).toHaveLength(0);
    expect(byClass(shortLine, 'syn-str')[0].textContent).toBe(JSON.stringify(short));
    expect(byClass(shortLine, 'json-tree-str-toggle')).toHaveLength(0);

    // A folded value carrying a quote, a backslash and a newline is escaped
    // the same way the short one is, so the two forms read alike and the
    // folded one still round-trips through JSON.parse.
    const escaped = quoted + 'z'.repeat(120);
    const escapedTree = np.renderJsonTree(JSON.stringify({ v: escaped }));
    const escapedValue = byClass(escapedTree, 'json-tree-str')[0];
    const rendered = escapedValue.childNodes.map((node) => node.textContent).join('');
    expect(rendered).toBe(JSON.stringify(escaped));
    expect(JSON.parse(rendered)).toBe(escaped);
    expect(rendered.indexOf('\\"hi\\"')).toBeGreaterThan(-1);
    expect(rendered.indexOf('\\\\')).toBeGreaterThan(-1);
    expect(rendered.indexOf('\n')).toBe(-1);
  });

  test('the raw request line splits into method, path and protocol; status lines stay whole', () => {
    expect(np.splitRawRequestLine('POST /graphql?op=Viewer HTTP/1.1')).toEqual({
      method: 'POST',
      path: '/graphql?op=Viewer',
      protocol: 'HTTP/1.1',
    });
    // A path with spaces still splits on the first and last space.
    expect(np.splitRawRequestLine('GET /a b/c HTTP/2')).toEqual({ method: 'GET', path: '/a b/c', protocol: 'HTTP/2' });
    expect(np.splitRawRequestLine('HTTP/1.1 200 OK')).toBeNull();
    expect(np.splitRawRequestLine('GET /')).toBeNull();
    expect(np.splitRawRequestLine('')).toBeNull();
    expect(np.splitRawRequestLine(' leading')).toBeNull();
  });

  test('renderRawHighlighted paints the split request line, a divider, and a highlighted JSON body', () => {
    const raw = np.buildRawRequestText({
      method: 'POST',
      url: 'https://api.example.test/graphql?op=Viewer',
      protocol: 'HTTP/1.1',
      requestHeaders: [{ name: 'Content-Type', value: 'application/json' }],
      requestPostData: { text: '{"a":1,"ok":true,"s":"v"}' },
    });
    const pre = np.renderRawHighlighted(raw);
    expect(pre.className).toBe('code-block code-raw');
    const first = pre.childNodes.slice(0, 6).map((node) => [node.className || null, node.textContent]);
    expect(first).toEqual([
      ['syn-status-line', 'POST'],
      [null, ' '],
      ['syn-hdr-val', '/graphql?op=Viewer'],
      [null, ' '],
      ['syn-status-line', 'HTTP/1.1'],
      [null, '\r'],
    ]);
    const dividers = byClass(pre, 'raw-body-divider');
    expect(dividers).toHaveLength(1);
    // Headers before the divider, body tokens after it, and no nested <pre>.
    const nodes = pre.childNodes;
    const dividerAt = nodes.indexOf(dividers[0]);
    expect(nodes.slice(0, dividerAt).some((node) => node.className === 'syn-hdr-name')).toBe(true);
    const bodyNodes = nodes.slice(dividerAt + 1);
    expect(bodyNodes.map((node) => [node.className || null, node.textContent])).toEqual([
      [null, '{'],
      ['syn-key', '"a"'],
      [null, ':'],
      ['syn-num', '1'],
      [null, ','],
      ['syn-key', '"ok"'],
      [null, ':'],
      ['syn-bool', 'true'],
      [null, ','],
      ['syn-key', '"s"'],
      [null, ':'],
      ['syn-str', '"v"'],
      [null, '}'],
    ]);
    expect(collect(pre, 'pre')).toHaveLength(0);
    // The body text is the original, not a pretty-printed copy.
    expect(bodyNodes.map((node) => node.textContent).join('')).toBe('{"a":1,"ok":true,"s":"v"}');
  });

  test('renderRawHighlighted keeps a status line whole and a non-JSON body as plain text', () => {
    const raw = np.buildRawResponseText(
      { protocol: 'HTTP/1.1', status: 200, statusText: 'OK', responseHeaders: [{ name: 'X-A', value: '1' }] },
      'plain text body',
    );
    const pre = np.renderRawHighlighted(raw);
    expect(pre.childNodes[0].className).toBe('syn-status-line');
    expect(pre.childNodes[0].textContent).toBe('HTTP/1.1 200 OK');
    expect(pre.childNodes[1].textContent).toBe('\r');
    const dividers = byClass(pre, 'raw-body-divider');
    expect(dividers).toHaveLength(1);
    const after = pre.childNodes.slice(pre.childNodes.indexOf(dividers[0]) + 1);
    expect(after.map((node) => [node.className || null, node.textContent])).toEqual([[null, 'plain text body']]);
    // No body at all: no hairline and no empty body node, so the view ends
    // on the last header instead of a stray rule.
    const empty = np.renderRawHighlighted('GET / HTTP/1.1\r\nHost: a\r\n\r\n');
    expect(byClass(empty, 'raw-body-divider')).toHaveLength(0);
    // The separator line still carries its own text and newline: the divider
    // decorates the source, it does not consume a line of it.
    expect(empty.childNodes.map((node) => [node.className || null, node.textContent])).toEqual([
      ['syn-status-line', 'GET'],
      [null, ' '],
      ['syn-hdr-val', '/'],
      [null, ' '],
      ['syn-status-line', 'HTTP/1.1'],
      [null, '\r'],
      [null, '\n'],
      ['syn-hdr-name', 'Host'],
      ['syn-hdr-val', ': a\r'],
      [null, '\n'],
      [null, '\r'],
      [null, '\n'],
    ]);
  });

  test('renderRawHighlighted round-trips the source text character for character', () => {
    const bodyless = np.buildRawRequestText({
      method: 'GET',
      url: 'https://api.example.test/users?page=2',
      protocol: 'HTTP/1.1',
      requestHeaders: [{ name: 'Accept', value: 'application/json' }],
    });
    const json = np.buildRawResponseText(
      {
        protocol: 'HTTP/1.1',
        status: 200,
        statusText: 'OK',
        responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
      },
      '{"id": 7, "name" : "a\\nb", "ok": true, "next": null}',
    );
    const crlf = np.buildRawResponseText(
      { protocol: 'HTTP/1.1', status: 200, statusText: 'OK', responseHeaders: [{ name: 'X-A', value: '1' }] },
      'line one\r\nline two\r\n\r\ntrailing\r\n',
    );
    for (const [label, raw] of [['body-less GET', bodyless], ['JSON body', json], ['CRLF body', crlf]]) {
      expect([label, np.renderRawHighlighted(raw).textContent]).toEqual([label, raw]);
    }
    // The JSON body is still highlighted in place, and the CRLF body is not.
    expect(byClass(np.renderRawHighlighted(json), 'syn-key').map((node) => node.textContent)).toEqual([
      '"id"',
      '"name"',
      '"ok"',
      '"next"',
    ]);
    expect(byClass(np.renderRawHighlighted(crlf), 'raw-body-divider')).toHaveLength(1);
  });

  test('renderRawHighlighted ends a body-less GET on its last header, with no hairline', () => {
    // buildRawRequestText always emits the CRLF separator, so the builder's
    // own output for a GET must not paint a divider either.
    const raw = np.buildRawRequestText({
      method: 'GET',
      url: 'https://api.example.test/users?page=2',
      protocol: 'HTTP/1.1',
      requestHeaders: [
        { name: 'Accept', value: 'application/json' },
        { name: 'Host', value: 'api.example.test' },
      ],
    });
    expect(raw).toBe('GET /users?page=2 HTTP/1.1\r\nAccept: application/json\r\nHost: api.example.test\r\n\r\n');
    const pre = np.renderRawHighlighted(raw);
    expect(byClass(pre, 'raw-body-divider')).toHaveLength(0);
    const last = pre.childNodes[pre.childNodes.length - 1];
    expect(last.className || null).toBeNull();
    expect(last.textContent).toBe('\n');
    expect(pre.textContent).toBe(raw);
    // A response with no body is the same: headers only, no trailing rule.
    const resRaw = np.buildRawResponseText(
      { protocol: 'HTTP/1.1', status: 204, statusText: 'No Content', responseHeaders: [{ name: 'X-A', value: '1' }] },
      '',
    );
    const res = np.renderRawHighlighted(resRaw);
    expect(byClass(res, 'raw-body-divider')).toHaveLength(0);
    expect(res.textContent).toBe(resRaw);
  });

  test("renderJsonHighlighted still returns its own <pre> for the Body pane's Text view", () => {
    const pre = np.renderJsonHighlighted(np.formatJsonSafe('{"k":null}'));
    expect(pre.tagName).toBe('PRE');
    expect(pre.className).toBe('code-block code-json');
    expect(byClass(pre, 'syn-null')[0].textContent).toBe('null');
  });

  test('planInspectorTabActivation falls back to Headers only for an empty picked pane', () => {
    expect(np.planInspectorTabActivation('req-cookies', { 'req-cookies': 0 }, 'req-headers')).toBe('req-headers');
    expect(np.planInspectorTabActivation('req-cookies', { 'req-cookies': 3 }, 'req-headers')).toBe('req-cookies');
    // An unknown count (async body) keeps the pick; no pick means Headers.
    expect(np.planInspectorTabActivation('res-body', { 'res-cookies': 0 }, 'res-headers')).toBe('res-body');
    expect(np.planInspectorTabActivation(undefined, { 'res-cookies': 0 }, 'res-headers')).toBe('res-headers');
    expect(np.planInspectorTabActivation('req-query', { 'req-query': 0 }, undefined)).toBe('req-query');
  });

  test('a pick naming the retired Preview tab opens Body instead', () => {
    // Preview was folded into Body. A choice made before that merge — the
    // in-memory sticky pick, or a value restored from one — names a tab that
    // no longer has a button, and the bar would silently stay where it was.
    expect(np.planInspectorTabActivation('res-preview', {}, 'res-headers')).toBe('res-body');
    // The choice is stored as a pane id, but a saved value may name the button.
    expect(np.planInspectorTabActivation('res-tab-preview', {}, 'res-headers')).toBe('res-body');
    // The mapped tab is then judged like any other: an empty Body still falls
    // back to Headers, and a Body with content keeps the pick.
    expect(np.planInspectorTabActivation('res-preview', { 'res-body': 0 }, 'res-headers')).toBe('res-headers');
    expect(np.planInspectorTabActivation('res-preview', { 'res-body': 1 }, 'res-headers')).toBe('res-body');
    // Only the retired tab is rewritten; every live tab is passed through.
    expect(np.planInspectorTabActivation('res-timing', {}, 'res-headers')).toBe('res-timing');
    expect(np.planInspectorTabActivation('req-body', {}, 'req-headers')).toBe('req-body');
    // A saved value that happens to name an Object.prototype member is a tab
    // id like any other: it passes through as the string it is, never as the
    // function a bare lookup into the frozen literal would have returned.
    expect(np.planInspectorTabActivation('toString', {}, 'res-headers')).toBe('toString');
    expect(np.planInspectorTabActivation('hasOwnProperty', {}, 'res-headers')).toBe('hasOwnProperty');
  });

  test('the empty-pane and tree strings have Japanese frames', () => {
    np.applyLanguage('en');
    expect(np.uiText('emptyRequestBody')).toBe('No request body');
    expect(np.uiText('emptyQueryParams')).toBe('No query parameters');
    expect(np.uiTextFormat('emptyQueryParamsBodyHint', { method: 'POST' })).toBe(
      'No query parameters — this POST carries its data in Body',
    );
    expect(np.uiText('emptyQueryParamsBodyHintNoMethod')).toBe(
      'No query parameters — this request carries its data in Body',
    );
    expect(np.uiText('emptyRequestCookies')).toBe('No cookies were sent');
    expect(np.uiText('emptySetCookieHeaders')).toBe('No set-cookie headers');
    np.applyLanguage('ja');
    expect(np.uiText('emptyRequestBody')).toBe('リクエストボディはありません');
    expect(np.uiText('emptyQueryParams')).toBe('クエリパラメーターはありません');
    expect(np.uiTextFormat('emptyQueryParamsBodyHint', { method: 'POST' })).toBe(
      'クエリパラメーターはありません — この POST はデータを Body で送っています',
    );
    // A methodless row takes the method-free frame, never the English noun
    // "request" dropped into the Japanese sentence.
    expect(np.uiText('emptyQueryParamsBodyHintNoMethod')).toBe(
      'クエリパラメーターはありません — このリクエストはデータを Body で送っています',
    );
    expect(np.uiText('emptyQueryParamsBodyHintNoMethod')).not.toContain('request');
    expect(np.uiText('emptyRequestCookies')).toBe('Cookie は送信されていません');
    expect(np.uiText('emptySetCookieHeaders')).toBe('set-cookie ヘッダーはありません');
    expect(np.uiText('jsonTreeExpandAll')).toBe('すべて展開');
    expect(np.uiText('jsonTreeCollapseAll')).toBe('すべて折りたたむ');
    const tree = np.renderJsonTree('{"a":{"b":1}}');
    const [expandAll, collapseAll] = byClass(tree, 'json-tree-controls')[0].children;
    expect([expandAll.textContent, collapseAll.textContent]).toEqual(['すべて展開', 'すべて折りたたむ']);
    const folded = np.renderJsonTree(JSON.stringify({ s: 'a\nb' }));
    expect(byClass(folded, 'json-tree-str-toggle')[0].getAttribute('aria-label')).toBe('文字列全体を表示');
  });
});

describe('panel density', () => {
  // Auto, the default, compacts only a short panel (SHORT_PANEL_MEDIA_QUERY);
  // Standard and Compact fix the layout whatever the panel height.
  test('resolves Auto from the panel height and keeps a fixed choice', () => {
    expect(np.resolveCompactDensity('auto', true)).toBe(true);
    expect(np.resolveCompactDensity('auto', false)).toBe(false);
    expect(np.resolveCompactDensity('compact', true)).toBe(true);
    expect(np.resolveCompactDensity('compact', false)).toBe(true);
    expect(np.resolveCompactDensity('standard', true)).toBe(false);
    expect(np.resolveCompactDensity('standard', false)).toBe(false);
    // Only a real match counts as short.
    expect(np.resolveCompactDensity('auto', 'true')).toBe(false);
    expect(np.resolveCompactDensity('auto', undefined)).toBe(false);
  });

  // Nothing stored reaches the callback as loadStoredPref's 'system'
  // fallback, which, like any value the setting never wrote, reads as Auto.
  test('reads a missing or unknown stored value as Auto', () => {
    for (const value of ['auto', 'standard', 'compact']) expect(np.normalizeDensityPref(value)).toBe(value);
    for (const value of ['system', 'Compact', 'dense', '', null, undefined, 1]) {
      expect(np.normalizeDensityPref(value)).toBe('auto');
    }
    expect(np.resolveCompactDensity('system', true)).toBe(true);
    expect(np.resolveCompactDensity('system', false)).toBe(false);
  });

  test('names the setting and each choice in both languages', () => {
    np.applyLanguage('en');
    expect(['settingsDensitySection', 'settingsDensityAuto', 'settingsDensityStandard', 'settingsDensityCompact'].map(np.uiText))
      .toEqual(['📏 Density', 'Auto', 'Standard', 'Compact']);
    expect(np.uiTextFormat('statusDensityApplied', { density: np.uiText('settingsDensityCompact') }))
      .toBe('Density set to Compact.');
    np.applyLanguage('ja');
    expect(['settingsDensitySection', 'settingsDensityAuto', 'settingsDensityStandard', 'settingsDensityCompact'].map(np.uiText))
      .toEqual(['📏 表示密度', '自動', '標準', 'コンパクト']);
    expect(np.uiTextFormat('statusDensityApplied', { density: np.uiText('settingsDensityCompact') }))
      .toBe('表示密度を「コンパクト」に設定しました。');
    expect(np.uiText('densityHelp')).toContain('360px');
    np.applyLanguage('en');
    expect(np.uiText('densityHelp')).toContain('360 px');
  });
});

describe('search notice wording', () => {
  const SINGULAR = {
    payloadSearchCoverageTotal: ['1 body not searched', '3 bodies not searched'],
    payloadSearchCoveragePending: ['1 response pending', '3 responses pending'],
    payloadSearchCoverageReceiving: ['1 response still arriving', '3 responses still arriving'],
    payloadSearchCoverageMissing: ['1 body unavailable', '3 bodies unavailable'],
    payloadSearchCoverageBinary: ['1 binary body', '3 binary bodies'],
    payloadSearchCoverageTimeout: ['1 search timed out', '3 searches timed out'],
  };

  test('reads a count of one in the singular and other counts in the plural', () => {
    np.applyLanguage('en');
    for (const [key, [one, three]] of Object.entries(SINGULAR)) {
      expect([np.uiTextCount(key, 1), np.uiTextCount(key, 3), np.uiTextCount(key, 0)])
        .toEqual([one, three, three.replace('3', '0')]);
    }
    // Entries that read right for one keep a single form.
    expect(np.uiTextCount('payloadSearchCoverageQueued', 1)).toBe('1 awaiting search');
    expect(np.uiTextCount('payloadSearchCoverageOverBudget', 1)).toBe('1 over the search limit');
    expect(np.uiText('searchShowingMatchesOnly')).toBe('Showing matches only');
  });

  test('keeps the Japanese note whole for one and many', () => {
    try {
      np.applyLanguage('ja');
      expect(np.uiTextCount('payloadSearchCoverageTotal', 1)).toBe('本文未検索 1 件');
      expect(np.uiTextCount('payloadSearchCoverageTotal', 3)).toBe('本文未検索 3 件');
      expect(np.uiTextCount('payloadSearchCoverageMissing', 1)).toBe('1 件は本文なし');
      expect(np.uiTextCount('payloadSearchCoverageBinary', 1)).toBe('1 件はバイナリ本文');
      expect(np.uiTextCount('payloadSearchCoveragePending', 1)).toBe('1 件はレスポンス待ち');
      expect(np.uiTextCount('payloadSearchCoverageReceiving', 1)).toBe('1 件は受信中');
      expect(np.uiTextCount('payloadSearchCoverageTimeout', 1)).toBe('1 件は検索がタイムアウト');
      expect(np.uiText('searchShowingMatchesOnly')).toBe('一致のみ表示中');
    } finally {
      np.applyLanguage('en');
    }
  });
});

describe('windowed request list', () => {
  const metrics = (total, extra = {}) =>
    ({ total, rowHeight: 24, viewportHeight: 600, maxHeight: 32000000, ...extra });
  // Lays the runs out as the list does and checks they fit without overlapping.
  const checkRuns = (plan, rowHeight) => {
    let end = 0;
    let bottom = 0;
    for (const run of plan.runs) {
      expect(run.start).toBeGreaterThanOrEqual(end);
      expect(run.top).toBeGreaterThanOrEqual(bottom - 0.001);
      end = run.end;
      bottom = run.top + (run.end - run.start) * rowHeight;
    }
    expect(bottom).toBeLessThanOrEqual(plan.height + 0.001);
  };

  test('paints the rows near the viewport at their own offset', () => {
    const plan = np.planGridWindow(metrics(5000), 24000);
    expect(plan).toMatchObject({ start: 980, end: 1045, firstVisible: 1000, lastVisible: 1025, height: 120000, scaled: false });
    expect(plan.runs).toEqual([{ start: 980, end: 1045, top: 23520 }]);
    expect(np.planGridWindow(metrics(5000), 0)).toMatchObject({ start: 0, end: 45 });
    expect(np.planGridWindow(metrics(5000), 1e9)).toMatchObject({ end: 5000, lastVisible: 5000 });
    expect(np.planGridWindow(metrics(0), 0)).toMatchObject({ start: 0, end: 0, height: 0 });
  });

  test('keeps pinned rows in order at their own offset and ignores ones that are painted or gone', () => {
    const plan = np.planGridWindow(metrics(5000), 24000, [4000, 3, 1001, -1, 5000, 3]);
    expect(plan.runs).toEqual([
      { start: 3, end: 4, top: 72 },
      { start: 980, end: 1045, top: 23520 },
      { start: 4000, end: 4001, top: 96000 },
    ]);
  });

  test('a list taller than the limit reaches its first and last row and never overlaps', () => {
    const tall = metrics(3000000, { maxHeight: 32000000 });
    const scroll = np.getGridScroll(tall);
    expect(scroll).toMatchObject({ height: 32000000, scaled: true });
    const range = 32000000 - 600;
    let last = -1;
    for (let step = 0; step <= 200; step += 1) {
      const top = (range * step) / 200;
      const plan = np.planGridWindow(tall, top, [0, 1500000, 2999999]);
      checkRuns(plan, 24);
      expect(plan.firstVisible).toBeGreaterThan(last);
      last = plan.firstVisible;
      // The visible rows cover the viewport: no blank band above or below.
      const run = plan.runs.find((item) => item.start === plan.start);
      expect(run.top).toBeLessThanOrEqual(top + 0.001);
      expect(run.top + (run.end - run.start) * 24).toBeGreaterThanOrEqual(top + 600 - 0.001);
      expect(scroll.toScrollTop(scroll.toPosition(top))).toBeCloseTo(top, 3);
    }
    expect(np.planGridWindow(tall, 0).start).toBe(0);
    expect(np.planGridWindow(tall, range).end).toBe(3000000);
  });
});

describe('large import memory', () => {
  const entry = () => ({
    startedDateTime: '2026-01-15T12:00:00.000Z',
    time: 12,
    request: {
      method: 'GET',
      url: 'https://example.test/a?token=abc',
      httpVersion: 'h2',
      headers: [{ name: 'Accept', value: '*/*' }, { name: 'Accept', value: '*/*' }, null, { name: 7 }],
    },
    response: { status: 200, headers: [{ name: 'Content-Type', value: 'text/plain' }], content: { mimeType: 'text/plain', text: 'x' } },
  });

  test('pooled entries hold the same values as separate ones and share frozen headers', () => {
    const pool = np.createImportPool();
    const first = np.normalizeHarEntry(entry(), pool);
    const second = np.normalizeHarEntry(entry(), pool);
    expect(first).toEqual(np.normalizeHarEntry(entry()));
    expect(second.request.headers[0]).toBe(first.request.headers[0]);
    expect(second.request.headers).not.toBe(first.request.headers);
    expect(Object.isFrozen(first.request.headers[0])).toBe(true);
    // The separator keeps "a" + "bc" apart from "ab" + "c".
    expect(pool.header('a', 'bc')).not.toBe(pool.header('ab', 'c'));
    expect(pool.takeOwnBytes()).toBe(0);
    expect(pool.sharedBytes()).toBeGreaterThan(0);
  });

  test('values the pool does not take are charged to their rows', () => {
    const pool = np.createImportPool();
    const value = 'v'.repeat(1024 * 1024);
    const shared = pool.sharedBytes();
    expect(pool.header('x-large', value)).toEqual({ name: 'x-large', value });
    expect(pool.sharedBytes()).toBe(shared);
    expect(pool.takeOwnBytes()).toBeGreaterThan(2 * value.length);
    expect(pool.takeOwnBytes()).toBe(0);
    expect(pool.string(value)).toBe(value);
    expect(pool.takeOwnBytes()).toBe(2 * value.length);
    expect(pool.string('HTTP/2')).toBe('HTTP/2');
    expect(pool.takeOwnBytes()).toBe(0);
  });

  test('sanitized HAR and copies are the same for pooled and separate rows', () => {
    const secret = 'Bearer abcdefghijklmnopqrstuvwxyz0123456789';
    const source = () => {
      const value = entry();
      value.request.headers.push({ name: 'Authorization', value: secret });
      return value;
    };
    const pool = np.createImportPool();
    np.normalizeHarEntry(source(), pool);
    const pooled = np.normalizeHarEntry(source(), pool);
    const separate = np.normalizeHarEntry(source());
    const sanitize = (item) => JSON.stringify(np.sanitizeHar({ log: { version: '1.2', entries: [item] } }));
    expect(sanitize(pooled)).toBe(sanitize(separate));
    expect(sanitize(pooled)).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789');
    // Sanitizing works on copies, so the shared header keeps its value.
    expect(pooled.request.headers.at(-1).value).toBe(secret);
  });

  test('the budget follows the heap that is left, within fixed bounds', () => {
    const MIB = 1024 * 1024;
    const budget = (limit, used) => np.getImportMemoryBudget({ jsHeapSizeLimit: limit * MIB, usedJSHeapSize: used * MIB }) / MIB;
    expect(budget(4096, 1096)).toBeCloseTo(1950, 5);
    expect(budget(16384, 0)).toBe(2560);
    expect(budget(512, 500)).toBe(256);
    expect(np.getImportMemoryBudget(undefined) / MIB).toBe(1280);
    expect(np.getImportMemoryBudget({}) / MIB).toBe(1280);
    // Browsers report a stale heap size, so the rows already open count too,
    // including live ones with fewer fields.
    const open = Array.from({ length: 4 }, () => ({ url: 'u'.repeat(200 * MIB / 2) }));
    const left = np.getImportMemoryBudget({ jsHeapSizeLimit: 4000 * MIB, usedJSHeapSize: 9 * MIB }, open) / MIB;
    expect(left).toBeGreaterThan(0.65 * 3199);
    expect(left).toBeLessThan(0.65 * 3201);
  });

  test('the row estimate grows with what the row keeps', () => {
    const row = (extra) => ({
      url: 'https://example.test/', path: '/', operation: '', startedDateTime: '', requestHeaders: [], responseHeaders: [], ...extra,
    });
    const base = np.estimateImportedRowBytes(row(), 0);
    const post = { mimeType: 'text/plain', text: 'p'.repeat(1000), params: [{ name: 'n', value: 'v'.repeat(500) }] };
    expect(np.estimateImportedRowBytes(row(), 300)).toBe(base + 300);
    expect(np.estimateImportedRowBytes(row({ requestPostData: post }), 0)).toBeGreaterThanOrEqual(base + 3000);
  });
});

describe('fast paths of the list search', () => {
  const matches = (value, query) => np.deepSearchMatch({ url: value }, query, { url: true });

  test('the ASCII prefilter never changes the answer for any BMP character', () => {
    const queries = ['i', 'k', 's', 'i\u0307', '.', 'a.c', '\u00e9'];
    const wrong = [];
    for (let code = 1; code < 0x10000; code += 1) {
      const value = String.fromCharCode(code);
      for (const query of queries) {
        if (matches(value, query) !== value.toLowerCase().includes(query.toLowerCase())) wrong.push([code, query]);
      }
    }
    expect(wrong).toEqual([]);
    expect(matches('https://example.test/A.C', 'a.c')).toBe(true);
    expect(matches('https://example.test/abc', 'a.c')).toBe(false);
  });

  // The scan a row search has to agree with, written without any shortcut.
  const plainSearch = (row, query, scope, options) => {
    let test;
    if (options.regex || options.wholeWord || options.caseSensitive) {
      const { regex } = np.compileSearchQuery(query, options);
      if (!regex) return false;
      test = (value) => { regex.lastIndex = 0; return regex.test(value); };
    } else test = (value) => value.toLowerCase().includes(query.toLowerCase());
    const found = (values) => values.some((value) => !!value && test(value));
    const headers = (list) => (list || []).flatMap((header) => [header.name, header.value]);
    return found([
      ...(scope.url ? [row.url, row.domain, row.path, row.method, String(row.status || ''), row.type, row.failureReason] : []),
      ...(scope.reqBody && row.requestPostData ? [row.requestPostData.text] : []),
      ...(scope.resBody ? [row.responseContentText ?? row.responseContent] : []),
      ...(scope.reqHeaders ? headers(row.requestHeaders) : []),
      ...(scope.resHeaders ? headers(row.responseHeaders) : []),
    ]);
  };

  test('one matcher over many rows answers like a scan of every field of every row', () => {
    const shared = [
      Object.freeze({ name: 'Accept', value: '*/*' }), Object.freeze({ name: 'x-kind', value: 'K\u212a \u0130' }),
      Object.freeze({ name: 'needle', value: '' }),
    ];
    const urls = [
      ['https://needle.test/a/b?c=1', 'needle.test', '/a/b?c=1'],
      ['http://host.test:8080/GET/404', 'host.test:8080', '/GET/404'],
      ['https://host.test/plain', 'host.test', '/plain'],
      // Parts that are not written in the URL are searched for themselves.
      ['https://xn--caf-dma.test/%6Eeedle', 'caf\u00e9.test', '/needle'],
      ['', 'needle.test', '/only/parts'],
      [undefined, undefined, undefined],
      ['https://\u0130.test/\u212a', '\u0130.test', '/\u212a'],
    ];
    const rows = Array.from({ length: 420 }, (_, index) => {
      const [url, domain, path] = urls[index % urls.length];
      return {
        id: index + 1, url, domain, path, method: ['GET', 'POST', 'needle'][index % 3],
        status: [200, 404, 0, undefined][index % 4], type: ['json', 'css', ''][index % 3],
        failureReason: index % 50 === 0 ? 'net::ERR_FAILED' : undefined,
        requestPostData: index % 11 === 0 ? { text: 'post ' + index } : null,
        responseContentState: 'cached', responseContentText: index % 13 === 0 ? 'body needle' : null, responseContent: 'raw ' + index,
        requestHeaders: [shared[index % 2], { name: 'x-id', value: 'id-' + index }],
        responseHeaders: index % 17 === 0 ? undefined : index % 5 === 0 ? [shared[2], shared[0]] : [shared[0], shared[1]],
      };
    });
    const queries = [
      'needle', 'NEEDLE', 'n', 'get', '404', '20', 'json', 'host.test', ':8080', '/a', 'test/a', 'i', 'k', '\u0130', 'i\u0307',
      'caf\u00e9', 'id-41', 'accept', '*/*', 'err_failed', 'post 1', 'raw 4', '^/', 'test$', '^needle', '\\d{3}', '.', ' ', 'absent anywhere at all',
    ];
    const optionSets = [{}, { caseSensitive: true }, { wholeWord: true }, { regex: true }, { regex: true, wholeWord: true, caseSensitive: true }];
    const all = { url: true, reqBody: true, resBody: true, reqHeaders: true, resHeaders: true };
    const none = { url: false, reqBody: false, resBody: false, reqHeaders: false, resHeaders: false };
    let hits = 0;
    for (const scope of [all, ...Object.keys(all).map((key) => ({ ...none, [key]: true }))]) {
      for (const options of optionSets) {
        const matcher = np.createSearchMatcher(null, scope, options, queries);
        for (const query of queries) {
          const expected = rows.filter((row) => plainSearch(row, query, scope, options)).map((row) => row.id);
          expect([query, options, rows.filter((row) => matcher.matches(row, query)).map((row) => row.id)]).toEqual([query, options, expected]);
          expect(rows.filter((row) => np.deepSearchMatch(row, query, scope, options)).map((row) => row.id)).toEqual(expected);
          hits += expected.length;
        }
      }
    }
    expect(hits).toBeGreaterThan(10000);
  });

  test('archive reads are grouped by position, size and gap', () => {
    const MIB = 1024 * 1024;
    const row = (from, to) => ({ _responseSearchSource: { byteRange: () => [from, to] } });
    const rows = [row(5 * MIB, 6 * MIB), row(0, 100), row(101, 200), row(200 + 65537, 300 + 65537), row(6 * MIB, 20 * MIB)];
    const batches = np.planArchiveSearchBatches(rows);
    expect(batches.map((batch) => batch.rows.map((item) => rows.indexOf(item)))).toEqual([[1, 2], [3], [0], [4]]);
    expect(np.planArchiveSearchBatches([])).toEqual([]);
    // Each batch has the places of its own rows and no others: they are sent to a worker.
    expect(batches.map((batch) => Array.from(batch.ranges))).toEqual([
      [0, 100, 101, 200], [200 + 65537, 300 + 65537], [5 * MIB, 6 * MIB], [6 * MIB, 20 * MIB],
    ]);
    for (const { ranges } of batches) expect(ranges.buffer.byteLength).toBe(ranges.length * 8);
    // The caller's list keeps its order.
    expect(rows.map((item) => item._responseSearchSource.byteRange()[0])).toEqual([5 * MIB, 0, 101, 200 + 65537, 6 * MIB]);
    // A batch is full at 8 MiB, and a gap of 64 KiB is still read over.
    expect(np.planArchiveSearchBatches([row(0, 4 * MIB), row(4 * MIB, 8 * MIB)])).toHaveLength(1);
    expect(np.planArchiveSearchBatches([row(0, 4 * MIB), row(4 * MIB, 8 * MIB + 1)])).toHaveLength(2);
    expect(np.planArchiveSearchBatches([row(0, 100), row(100 + 65536, 200 + 65536)])).toHaveLength(1);
    // Without a usable place for every row, the file is read from its start.
    expect(np.planArchiveSearchBatches([row(0, 100), row(100, 201)], 201)).toHaveLength(1);
    expect(np.planArchiveSearchBatches([row(0, 100), row(100, 201)], 200)).toBeNull();
    for (const range of [null, [5, 5], [-1, 5], [0, 1.5], [0], [NaN, 5]]) {
      expect(np.planArchiveSearchBatches([row(0, 100), { _responseSearchSource: { byteRange: () => range } }])).toBeNull();
    }
    expect(np.planArchiveSearchBatches([{ _responseSearchSource: {} }])).toBeNull();
  });

  test('archive batches hold what grouping one item per row gave', () => {
    // The grouping as it was written before the places were kept as numbers.
    const groupItems = (rows) => {
      const items = rows.map((row) => ({ row, range: row._responseSearchSource.byteRange() }))
        .sort((a, b) => a.range[0] - b.range[0]);
      const batches = [];
      let batch = null;
      for (const item of items) {
        const last = batch && batch[batch.length - 1];
        if (!last || item.range[0] - last.range[1] > 64 * 1024 || item.range[1] - batch[0].range[0] > 8 * 1024 * 1024) {
          batch = [];
          batches.push(batch);
        }
        batch.push(item);
      }
      return batches;
    };
    let seed = 7;
    const next = (limit) => (seed = (seed * 1103515245 + 12345) % 2147483648) % limit;
    for (const shuffled of [false, true]) {
      const rows = [];
      for (let at = 0; rows.length < 2000;) {
        const from = at + (next(20) ? next(3) : next(140000));
        at = from + 1 + (next(50) ? next(30000) : next(12 * 1024 * 1024));
        const range = [from, at];
        rows.push({ _responseSearchSource: { byteRange: () => range } });
      }
      if (shuffled) for (let i = rows.length - 1; i > 0; i -= 1) {
        const other = next(i + 1);
        [rows[i], rows[other]] = [rows[other], rows[i]];
      }
      const expected = groupItems(rows);
      const batches = np.planArchiveSearchBatches(rows);
      expect(expected.length).toBeGreaterThan(20);
      expect(batches).toHaveLength(expected.length);
      batches.forEach((batch, index) => {
        expect(batch.rows.length).toBe(expected[index].length);
        expect(batch.rows.every((row, at) => row === expected[index][at].row)).toBe(true);
        expect(Array.from(batch.ranges)).toEqual(expected[index].flatMap((item) => item.range));
      });
    }
  });

  describe('questions to a search worker', () => {
    const originalWorker = global.Worker;
    let workers;
    beforeEach(() => {
      jest.useFakeTimers();
      workers = [];
      global.Worker = class {
        constructor() {
          this.asked = [];
          this.terminated = false;
          workers.push(this);
        }
        postMessage(message) { this.asked.push(message.text); }
        terminate() { this.terminated = true; }
      };
    });
    afterEach(() => {
      jest.useRealTimers();
      global.Worker = originalWorker;
    });
    const ask = (searcher, answers, text) =>
      searcher.scanWithStatus(text, [/x/g]).then((answer) => { answers.push([text, answer.results, answer.reason]); });
    const settle = async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); };

    test('two at a time are both sent at once and answered in their order', async () => {
      const searcher = np.createPayloadSearcher();
      const answers = [];
      ask(searcher, answers, 'a');
      ask(searcher, answers, 'b');
      expect(workers.map((worker) => worker.asked)).toEqual([['a', 'b']]);
      workers[0].onmessage({ data: [true] });
      workers[0].onmessage({ data: [false] });
      await settle();
      expect(answers).toEqual([['a', [true], undefined], ['b', [false], undefined]]);
      searcher.close();
      expect(workers[0].terminated).toBe(true);
    });

    test('a question that takes too long is given up and the next one gets a new worker and its full time', async () => {
      const searcher = np.createPayloadSearcher();
      const answers = [];
      ask(searcher, answers, 'slow');
      ask(searcher, answers, 'next');
      jest.advanceTimersByTime(3999);
      await settle();
      expect(answers).toEqual([]);
      jest.advanceTimersByTime(1);
      await settle();
      expect(answers).toEqual([['slow', null, 'timeout']]);
      expect(workers.map((worker) => [worker.asked, worker.terminated])).toEqual([[['slow', 'next'], true], [['next'], false]]);
      jest.advanceTimersByTime(3999);
      workers[1].onmessage({ data: [true] });
      await settle();
      expect(answers[1]).toEqual(['next', [true], undefined]);
      // Nothing is left to time out.
      jest.advanceTimersByTime(10000);
      expect(workers).toHaveLength(2);
      expect(workers[1].terminated).toBe(false);
    });

    test('a failed scan, an unreadable file and an abort leave no question open', async () => {
      const controller = new AbortController();
      const searcher = np.createPayloadSearcher(controller.signal);
      const answers = [];
      for (const text of ['throws', 'unread', 'open', 'behind']) ask(searcher, answers, text);
      workers[0].onerror({ preventDefault() {} });
      workers[1].onmessage({ data: null });
      await settle();
      expect(answers).toEqual([['throws', null, 'failed'], ['unread', null, undefined]]);
      expect(workers.map((worker) => worker.asked)).toEqual([['throws', 'unread', 'open', 'behind'], ['unread', 'open', 'behind'], ['open', 'behind']]);
      controller.abort();
      await settle();
      expect(answers.slice(2)).toEqual([['open', null, 'queued'], ['behind', null, 'queued']]);
      expect(workers.every((worker) => worker.terminated)).toBe(true);
      ask(searcher, answers, 'late');
      await settle();
      expect(answers[4]).toEqual(['late', null, 'queued']);
      expect(workers).toHaveLength(3);
    });

    test('a worker that cannot be started answers every question', async () => {
      global.Worker = class { constructor() { throw new Error('blocked'); } };
      const searcher = np.createPayloadSearcher();
      const answers = [];
      ask(searcher, answers, 'a');
      ask(searcher, answers, 'b');
      await settle();
      expect(answers).toEqual([['a', null, 'failed'], ['b', null, 'failed']]);
    });
  });

  test('the worker answers in the order it was asked and reports a scan that throws', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'payload-search.js'), 'utf8');
    const thrown = [];
    const answers = [];
    const self = { postMessage: (answer) => answers.push(JSON.parse(JSON.stringify(answer))) };
    vm.runInNewContext(source, {
      self, TextDecoder, Uint8Array, setTimeout: (run) => { try { run(); } catch (error) { thrown.push(error.message); } },
    });
    const text = '{"response":{"content":{"text":"needle"}}}';
    const reads = [];
    const file = { slice: () => ({ arrayBuffer: () => new Promise((resolve, reject) => { reads.push({ resolve, reject }); }) }) };
    const rules = [{ source: 'needle', flags: 'gi' }];
    const archive = { file, ranges: new Float64Array([0, text.length]), rules, bodies: null };
    const settle = () => new Promise((resolve) => { setTimeout(resolve, 5); });
    for (const data of [archive, archive, { text: 'none', rules, after: null }, { text: 'x', rules: [{ source: '(', flags: 'g' }], after: null }, archive]) {
      self.onmessage({ data });
    }
    // Every file is read at once, whatever is still being answered.
    expect(reads).toHaveLength(3);
    reads[1].resolve(new TextEncoder().encode(text).buffer);
    reads[2].reject(new Error('gone'));
    await settle();
    expect(answers).toEqual([]);
    reads[0].resolve(new TextEncoder().encode(text).buffer);
    await settle();
    expect(answers).toEqual([[[true]], [[true]], [false], null]);
    expect(thrown).toHaveLength(1);
    self.onmessage({ data: { text: 'needle', rules, after: null } });
    expect(answers[4]).toEqual([true]);
  });

  test('archive batches are read by up to four workers, one per batch, leaving a core to the panel', () => {
    expect(np.planArchiveSearchReaders(240, 8)).toBe(4);
    expect(np.planArchiveSearchReaders(240, 4)).toBe(3);
    expect(np.planArchiveSearchReaders(240, 2)).toBe(1);
    expect(np.planArchiveSearchReaders(2, 16)).toBe(2);
    expect(np.planArchiveSearchReaders(1, 16)).toBe(1);
    // Without a core count, or without batches, one reader is planned.
    for (const cores of [undefined, 0, 1, NaN]) expect(np.planArchiveSearchReaders(240, cores)).toBe(1);
    expect(np.planArchiveSearchReaders(0, 8)).toBe(1);
    expect(np.planArchiveSearchReaders(240, 4.5)).toBe(3);
  });

  test('the worker answers per entry and hands encoded, absent and broken bodies back', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'payload-search.js'), 'utf8');
    const { Blob: NodeBlob } = require('node:buffer'); // tests/setup.js mocks the global one
    const scan = async (entries, breakIt = false) => {
      const texts = entries.map((content) => JSON.stringify({ request: {}, response: { content } }));
      const ranges = [];
      let archive = '[';
      for (const text of texts) {
        const from = Buffer.byteLength(archive);
        archive += text + ',';
        ranges.push(from, from + Buffer.byteLength(text) - (breakIt ? 1 : 0));
      }
      const self = {};
      const answer = new Promise((resolve) => { self.postMessage = resolve; });
      vm.runInNewContext(source, { self, TextDecoder, Uint8Array });
      const rules = [{ source: 'needle', flags: 'gi' }, { source: 'caf\u00e9', flags: 'g' }];
      self.onmessage({ data: { file: new NodeBlob([archive]), ranges, rules } });
      return JSON.parse(JSON.stringify(await answer));
    };
    const encoded = { text: 'bmVlZGxl', encoding: 'base64', mimeType: 'text/plain' };
    expect(await scan([{ text: 'a NEEDLE' }, { text: 'caf\u00e9 "needle"' }, { text: '' }, encoded, { size: 3 }, null])).toEqual([
      [true, false], [true, true], 0, encoded, { size: 3 }, {},
    ]);
    expect(await scan([{ text: 'needle' }], true)).toBeNull();
  });

  describe('bodies the import located are searched in the bytes of the file', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'payload-search.js'), 'utf8');
    const { Blob: NodeBlob } = require('node:buffer'); // tests/setup.js mocks the global one
    // Letters beyond ASCII before a body: its place is counted in bytes.
    const entryOf = (content) => JSON.stringify({ request: { url: 'https://a.test/needle/name/\u00e9\u65e5\u672c\ud83d\ude80' }, response: { status: 200, content } });
    const textEntry = (text) => entryOf({ mimeType: 'text/plain', text });
    // Bodies as other writers spell them: these are entries, not texts.
    const raw = (literal, rest = '') =>
      '{"request":{"url":"https://a.test/needle"},"response":{"content":{"text":' + literal + rest + '}}}';
    const entries = [
      textEntry('a NEEDLE in plain text'),
      textEntry('caf\u00e9 "needle" in quotes'),
      textEntry(''),
      textEntry('line one\nneedle on line two'),
      textEntry('x\name is a line break and then ame'),
      textEntry('tab\tname'),
      textEntry('back\\slash and back\\needle and \\\\'),
      textEntry('path a/b/c and https://a.test/x?y=1'),
      textEntry('\ufeffneedle after a byte order mark'),
      textEntry('\u00e9needle\u00e9 between letters beyond ASCII'),
      textEntry('needles and pins'),
      textEntry('NeEdLe \ud83d\ude80 \u65e5\u672c\u8a9e K\u212a \u017f'),
      textEntry('{"text":"needle","nested":{"text":"x"}}'),
      textEntry('","text":"needle'),
      textEntry('control \u0001 and \u001f and del \u007f needle'),
      textEntry('n'),
      textEntry('NAME'.repeat(500) + ' name'),
      raw('"\\u006eeedle spelled with an escape"'),
      raw('"a\\/b with an escaped slash, needle"'),
      raw('"first needle"', ',"text":"second name"'),
      raw('"needle then not a string"', ',"text":42'),
      raw('"needle  with  spaces"').replace('"text":', '"text" :\n  '),
      entryOf({ text: 'bmVlZGxl', encoding: 'base64', mimeType: 'text/plain' }),
      entryOf({ size: 3 }),
      textEntry('the last needle'),
    ];
    const archive = '{"log":{"version":"1.2","entries":[' + entries.join(',\n') + ']}}';
    const archiveBytes = new TextEncoder().encode(archive);

    // What the import keeps for each entry, from the reader itself.
    const index = async (chunkBytes) => {
      const items = [];
      const byteIndex = { usable: true };
      await np.readHarEntries((function* () {
        for (let at = 0; at < archiveBytes.length; at += chunkBytes) yield archiveBytes.subarray(at, at + chunkBytes);
      })(), (entry, _chars, _nodes, range, bodyRange) => {
        const row = { _originalHarHasBody: true };
        np.attachImportedHarSource(row, new NodeBlob([archiveBytes]), items.length, range, byteIndex, bodyRange);
        items.push({ row, range, entry });
      }, undefined, byteIndex);
      expect(byteIndex.usable).toBe(true);
      return items;
    };
    const scan = async (items, rules, bodies) => {
      const self = {};
      const answer = new Promise((resolve) => { self.postMessage = resolve; });
      vm.runInNewContext(source, { self, TextDecoder, Uint8Array });
      self.onmessage({ data: { file: new NodeBlob([archiveBytes]), ranges: Float64Array.from(items.flatMap((item) => item.range)), rules, bodies } });
      return JSON.parse(JSON.stringify(await answer));
    };

    test('the reader says where a text lies and how it is written, and only for an entry read whole', async () => {
      const whole = await index(archiveBytes.length);
      const kinds = whole.map((item) => item.row._responseSearchSource.bodyKind);
      expect(kinds).toEqual([1, 2, 1, 2, 2, 2, 2, 1, 1, 1, 1, 1, 2, 2, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 1]);
      const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
      whole.forEach(({ row, range, entry }) => {
        const { bodyOffset, bodyLength, bodyKind } = row._responseSearchSource;
        if (!bodyKind) {
          expect([bodyOffset, bodyLength]).toEqual([0, 0]);
          return;
        }
        const literal = decoder.decode(archiveBytes.subarray(range[0] + bodyOffset, range[0] + bodyOffset + bodyLength));
        expect(JSON.parse(literal)).toBe(entry.response.content.text);
        if (bodyKind === 1) expect(literal).toBe('"' + entry.response.content.text + '"');
      });
      const pieces = await index(7);
      expect(pieces.map((item) => item.range)).toEqual(whole.map((item) => item.range));
      expect(pieces.every((item) => item.row._responseSearchSource.bodyKind === 0)).toBe(true);
      // Without positions that can be trusted, nothing is kept.
      const row = { _originalHarHasBody: true };
      np.attachImportedHarSource(row, new NodeBlob([]), 0, null, { usable: false }, [1, 9, 1]);
      expect(row._responseSearchSource).toMatchObject({ bodyOffset: 0, bodyLength: 0, bodyKind: 0 });
    });

    test('a text is classified by what lies between its quotes', () => {
      expect(np.classifyHarBodyLiteral('plain / text', 'plain / text')).toBe(1);
      expect(np.classifyHarBodyLiteral('', '')).toBe(1);
      expect(np.classifyHarBodyLiteral('a\\nb\\"c\\\\', 'a\nb"c\\')).toBe(2);
      expect(np.classifyHarBodyLiteral('\\u0041', 'A')).toBe(0);
      expect(np.classifyHarBodyLiteral('a\\\\u0041', 'a\\u0041')).toBe(0);
      expect(np.classifyHarBodyLiteral('a\\/b', 'a/b')).toBe(0);
      // A string that is not the one JSON.parse kept.
      expect(np.classifyHarBodyLiteral('first', 'second one')).toBe(0);
    });

    test('a query is looked for in the bytes only when it is written there as typed', () => {
      const rule = (query, options = {}) => np.planArchiveSearchRules([query], options)[0];
      expect(rule('a.b/c d')).toEqual({ source: 'a\\.b\\/c d', flags: 'gi', needle: 'a.b/c d', exact: true });
      expect(rule('Word', { wholeWord: true, caseSensitive: true }))
        .toEqual({ source: '\\b(?:Word)\\b', flags: 'g', needle: 'Word', exact: false });
      for (const query of ['say "x"', 'back\\slash', 'caf\u00e9', 'tab\there', 'line\nbreak', '\u007f']) {
        expect(rule(query)).toEqual({ source: expect.any(String), flags: 'gi' });
      }
      expect(rule('a+', { regex: true })).toEqual({ source: 'a+', flags: 'gi' });
      expect(np.planArchiveSearchRules([], {})).toEqual([]);
    });

    test('the rows of a batch are described to the worker, or not at all when none was located', () => {
      const row = (bodyOffset, bodyLength, bodyKind) => ({ _responseSearchSource: { bodyOffset, bodyLength, bodyKind } });
      expect(np.describeArchiveSearchBodies([row(0, 0, 0), row(0, 0, 0)])).toBeNull();
      // A row evicted after the batches were planned is read by its entry.
      const evicted = { _responseSearchSource: null };
      expect(np.describeArchiveSearchBodies([evicted])).toBeNull();
      expect(Array.from(np.describeArchiveSearchBodies([evicted, row(40, 9, 1)]))).toEqual([0, 0, 0, 40, 9, 1]);
      expect(Array.from(np.describeArchiveSearchBodies([row(0, 0, 0), row(40, 9, 1), row(7, 3, 2)])))
        .toEqual([0, 0, 0, 40, 9, 1, 7, 3, 2]);
    });

    test('every keyword and option finds the same entries with the positions as without them', async () => {
      const queries = [
        'needle', 'NEEDLE', 'Needle', 'name', 'ame', 'n', 'N', ' ', 'a/b', '/', '://', 'x?y=1', 'k', 's', 'K', '\u212a',
        '"', '\\', '\\n', '"needle"', 'caf\u00e9', '\u00e9', '\u00c9', '\ud83d\ude80', '\ufeff', 'text', '{', '}', ',', ':',
        'needle\n', '\tname', '\u0001', '\u007f', 'second', 'first', 'bmVlZGxl', 'slash and', 'back\\needle', '$', '^', '.',
        'ne+dle', 'n.*e', '^needle', 'needle$', '\\bname\\b', '[a-c]/', '(?:needle|name)', '\\\\', '\\u006e', '\\S+\\s', '(',
      ];
      const optionSets = [
        {}, { caseSensitive: true }, { wholeWord: true }, { wholeWord: true, caseSensitive: true },
        { regex: true }, { regex: true, caseSensitive: true }, { regex: true, wholeWord: true },
      ];
      // The second read cuts some entries, which then have no position.
      for (const chunkBytes of [archiveBytes.length, 600]) {
        const items = await index(chunkBytes);
        const bodies = np.describeArchiveSearchBodies(items.map((item) => item.row));
        expect(bodies.filter((_value, at) => at % 3 === 2 && _value > 0).length).toBeGreaterThan(5);
        let compared = 0;
        for (const options of optionSets) {
          const usable = queries.filter((query) => np.compileSearchQuery(query, options).regex);
          const rules = np.planArchiveSearchRules(usable, options);
          const expected = await scan(items, rules.map(({ source, flags }) => ({ source, flags })), null);
          // What the panel itself would answer for a text it holds.
          items.forEach(({ entry }, at) => {
            const content = entry.response.content;
            if (typeof content.text !== 'string' || content.encoding === 'base64') return;
            const flags = rules.map(({ source, flags }) => new RegExp(source, flags).test(content.text));
            expect(expected[at]).toEqual(flags.some(Boolean) ? flags : 0);
          });
          expect(await scan(items, rules, bodies)).toEqual(expected);
          // One keyword at a time takes the other branches of the scan.
          for (const rule of rules) {
            const alone = await scan(items, [rule], bodies);
            expect(alone).toEqual(await scan(items, [{ source: rule.source, flags: rule.flags }], null));
            compared += 1;
          }
        }
        expect(compared).toBeGreaterThan(300);
      }
    }, 30000);

    test('a position that does not hold a JSON string sends the batch back to be read row by row', async () => {
      const items = (await index(archiveBytes.length)).slice(0, 4);
      const bodies = np.describeArchiveSearchBodies(items.map((item) => item.row));
      bodies[3 * 1 + 1] -= 1;
      expect(await scan(items, np.planArchiveSearchRules(['needle'], {}), bodies)).toBeNull();
    });
  });
});
