'use strict';

// HAR files as other tools write them, and as people attach them to a ticket.
// Every capture here is synthetic.

const { Blob } = require('node:buffer');
const np = require('../panel.js');
const fflate = require('../vendor/fflate');

const harText = (entries) => JSON.stringify({ log: { version: '1.2', entries } });
const entryOf = (overrides = {}) => ({
  startedDateTime: '2026-03-02T09:00:00.000Z',
  time: 20,
  timings: { wait: 20 },
  ...overrides,
  request: { method: 'GET', url: 'https://app.example.test/a', headers: [], ...overrides.request },
  response: { status: 200, headers: [], content: { size: 2, mimeType: 'text/plain', text: 'ok' }, ...overrides.response },
});
const rowOf = (entry) => np.buildRowFromRequest(np.normalizeHarEntry(entry), 1);
const readAll = async (text, chunkSize = text.length) => {
  const bytes = new TextEncoder().encode(text);
  const entries = [];
  async function* chunks() {
    for (let offset = 0; offset < bytes.length; offset += chunkSize) yield bytes.subarray(offset, offset + chunkSize);
  }
  await np.readHarEntries(chunks(), (entry) => entries.push(entry));
  return entries;
};

describe('the size of a response', () => {
  // Chrome has no raw header text for HTTP/2 and HTTP/3, so its bodySize is -1.
  const http2 = { bodySize: -1, _transferSize: 310000, content: { size: 1200000, mimeType: 'text/javascript' } };

  test('is what the network carried when the capture says so, here, in the pop-out and in exports', () => {
    const row = rowOf(entryOf({ response: http2 }));
    expect(row.size).toBe(310000);
    expect(row.responseContentSize).toBe(1200000);
    expect(row.responseBodySize).toBe(-1);
    expect(np.getTransferredBytes(row)).toBe(310000);

    const wire = JSON.parse(JSON.stringify(np.serializeRowForMirror(row)));
    const mirrored = np.buildRowFromRequest(np.buildMirrorEntryFromWire(wire), wire.id);
    expect(mirrored.size).toBe(310000);

    const full = np.buildHarLogFromRows([row]);
    for (const har of [full, np.sanitizeHar(full)]) {
      const { response } = har.log.entries[0];
      expect(response._transferSize).toBe(310000);
      expect(response.bodySize).toBe(-1);
      expect(rowOf(har.log.entries[0]).size).toBe(310000);
    }
  });

  test('of a 304 is its headers, not the body the browser already had', () => {
    const row = rowOf(entryOf({ response: { ...http2, status: 304, bodySize: 0, _transferSize: 190 } }));
    expect(row.size).toBe(190);
  });

  test('stays the size of the body for a response that was not transferred', () => {
    const cached = { ...http2, bodySize: 0, _transferSize: 0 };
    const disk = rowOf(entryOf({ _fromCache: 'disk', response: cached }));
    expect(disk.size).toBe(1200000);
    expect(np.getTransferredBytes(disk)).toBe(0);
    const worker = rowOf(entryOf({ response: { ...http2, _fetchedViaServiceWorker: true } }));
    expect(worker.size).toBe(1200000);
    expect(np.getTransferredBytes(worker)).toBe(0);
  });

  test.each([undefined, null, -1, 0, NaN, '310000', {}])('ignores an unusable _transferSize: %p', (_transferSize) => {
    const row = rowOf(entryOf({ response: { ...http2, _transferSize } }));
    expect(row.size).toBe(1200000);
    expect('_transferSize' in np.buildHarLogFromRows([row]).log.entries[0].response).toBe(false);
  });
});

describe('the TLS time of a connection', () => {
  const read = (timings, time) => {
    const row = rowOf(entryOf({ timings, time }));
    const plan = np.planTimingTable(row.timings, row.duration);
    const durations = Object.fromEntries(
      np.calculateTimingSegments(row.timings, row.duration).segments.map(({ label, duration }) => [label, duration]),
    );
    return { row, durations, unaccounted: plan.unaccountedSharePct };
  };

  test('stands beside connect when the total counts both, as in Firefox and mitmproxy', () => {
    const firefox = { blocked: 2, dns: 10, connect: 30, ssl: 45, send: 0, wait: 80, receive: 5 };
    const { row, durations, unaccounted } = read(firefox, 172);
    expect(durations).toEqual(firefox);
    expect(unaccounted).toBeCloseTo(0);
    expect(read({ connect: 60.4, ssl: 40.3, send: 0, wait: 99.9, receive: 1 }, 202).durations.connect).toBeCloseTo(60.4);
    // An export follows HAR, and reads the same when it comes back.
    const [entry] = np.buildHarLogFromRows([row]).log.entries;
    expect(entry.timings).toEqual({ ...firefox, connect: 75 });
    expect(read(entry.timings, entry.time).durations).toEqual(firefox);
  });

  test('is taken out of connect when the total counts it once, as HAR defines it', () => {
    const chrome = { blocked: 2, dns: 10, connect: 75, ssl: 45, send: 0, wait: 80, receive: 5 };
    expect(read(chrome, 172)).toMatchObject({ durations: { connect: 30 }, row: { timings: chrome } });
    expect(read(chrome, 172).unaccounted).toBeCloseTo(0);
    expect(read(chrome, undefined).durations.connect).toBe(30);
    expect(read(chrome, 400).durations.connect).toBe(30);
    expect(read(chrome, 400).unaccounted).toBeCloseTo(57);
  });
});

describe('a form saved as its parameters alone', () => {
  const formOf = (postData) => rowOf(entryOf({ request: { method: 'POST', postData } })).requestPostData;
  const mimeType = 'application/x-www-form-urlencoded; charset=UTF-8';

  test('reads as the body that was sent', () => {
    const params = [
      { name: 'grant_type', value: 'password' },
      { name: 'note', value: 'a b&c=日本' },
      { name: 'rate', value: '1+1=100%' },
      { name: 'empty', value: '' },
    ];
    const postData = formOf({ mimeType, params });
    expect(postData.text).toBe('grant_type=password&note=a+b%26c%3D%E6%97%A5%E6%9C%AC&rate=1%2B1%3D100%25&empty');
    expect(postData.params.map(({ name }) => name)).toEqual(params.map(({ name }) => name));
    // Chrome keeps the parameters as they were sent.
    expect(formOf({ mimeType, params: [{ name: 'sent', value: 'a%20b+c' }] }).text).toBe('sent=a%20b+c');
  });

  test('gives copies the body and sanitized output none of its values', () => {
    const row = rowOf(entryOf({
      request: { method: 'POST', postData: { mimeType, params: [{ name: 'password', value: 'private-value' }] } },
    }));
    expect(np.generateCurl(row)).toContain("--data-raw 'password=private-value'");
    expect(JSON.stringify(np.sanitizeHar(np.buildHarLogFromRows([row])))).not.toContain('private-value');

    // A value sent without a name is saved as a name.
    for (const bare of [{ name: 'hunter2secret', value: '' }, { name: 'hunter2secret' },
      { name: '%7B%22token%22%3A%22hunter2secret%22%7D', value: '' }]) {
      const sent = rowOf(entryOf({ request: { method: 'POST', postData: { mimeType, params: [bare] } } }));
      expect(JSON.stringify(np.sanitizeHar(np.buildHarLogFromRows([sent])))).not.toContain('hunter2secret');
    }
  });

  test('keeps a recorded text, and invents none for other forms', () => {
    const params = [{ name: 'a', value: '1' }];
    expect(formOf({ mimeType, params, text: '' }).text).toBe('');
    expect(formOf({ mimeType, params, text: 'a=1&b=2' }).text).toBe('a=1&b=2');
    expect('text' in formOf({ mimeType: 'multipart/form-data', params })).toBe(false);
    expect('text' in formOf({ mimeType, params: [] })).toBe(false);
  });
});

describe('a long WebSocket session', () => {
  test('opens with all its messages, and leaves the limit of other entries as it was', async () => {
    const messages = Array.from({ length: 20000 }, (_, time) => ({ type: 'receive', time, opcode: 1, data: 'x' }));
    const session = { ...entryOf(), _webSocketMessages: messages };
    const entries = await readAll(harText([session, entryOf()]), 65536);
    expect(entries).toHaveLength(2);
    expect(entries[0]._webSocketMessages).toHaveLength(20000);
    // The next entry is back under the limit of an ordinary one.
    const many = { ...entryOf(), _extra: Array.from({ length: 66000 }, () => 0) };
    await expect(readAll(harText([session, many]), 65536)).rejects.toThrow('too many JSON values');
  });
});

describe('opening the file that was attached', () => {
  // tests/setup.js replaces Blob with a stand-in. Node.js builds the result of a stream from the global one.
  const standIn = global.Blob;
  beforeAll(() => {
    global.Blob = Blob;
  });
  afterAll(() => {
    global.Blob = standIn;
  });

  const text = harText([entryOf()]);
  const utf8 = new TextEncoder().encode(text);
  const open = (bytes, name, limit) => np.openImportFile(new File([bytes], name), fflate, limit);
  const utf16 = (bigEndian) => {
    const bytes = new Uint8Array(2 + 2 * text.length);
    const view = new DataView(bytes.buffer);
    view.setUint16(0, 0xfeff, !bigEndian);
    for (let index = 0; index < text.length; index += 1) view.setUint16(2 + 2 * index, text.charCodeAt(index), !bigEndian);
    return bytes;
  };

  test.each([
    ['a HAR renamed to .json', 'capture.har.json', utf8, 'capture.har'],
    ['a gzip-compressed HAR', 'capture.har.gz', fflate.gzipSync(utf8), 'capture.har'],
    ['a gzip-compressed HAR that kept its name', 'capture.har', fflate.gzipSync(utf8), 'capture.har'],
    ['a HAR saved as UTF-16', 'capture.har', utf16(false), 'capture.har'],
    ['a HAR saved as big-endian UTF-16', 'capture.har', utf16(true), 'capture.har'],
    ['a zipped HAR', 'ticket.zip', fflate.zipSync({ 'logs/customer.har': utf8, 'logs/readme.txt': utf8 }), 'customer.har'],
    ['a HAR zipped on a Mac', 'ticket.zip', fflate.zipSync({ 'a.har': utf8, '__MACOSX/._a.har': utf8 }), 'a.har'],
    ['a zipped HAR named .json', 'ticket.zip', fflate.zipSync({ 'a.json': utf8 }), 'a.har'],
    ['a zipped HAR in UTF-16', 'ticket.zip', fflate.zipSync({ 'a.har': utf16(false) }), 'a.har'],
  ])('reads %s', async (_label, name, bytes, expectedName) => {
    const file = await open(bytes, name);
    expect(file.name).toBe(expectedName);
    expect(await file.text()).toBe(text);
    expect(np.validateImportSource(file.name, file.size)).toEqual({ format: 'har', error: '' });
  });

  test('hands back a file that needs nothing, and one it does not know', async () => {
    for (const name of ['capture.har', 'capture.saz', 'capture.txt']) {
      const file = new File([utf8], name);
      expect(await np.openImportFile(file, fflate)).toBe(file);
    }
    const empty = new File([], 'empty.har');
    expect(await np.openImportFile(empty, fflate)).toBe(empty);
  });

  test('finds the SAZ in a ZIP, and the SAZ that was renamed to one', async () => {
    const saz = fflate.zipSync({ 'raw/1_c.txt': utf8, 'raw/1_s.txt': utf8 });
    for (const [bytes, name] of [[saz, 'fiddler.zip'], [fflate.zipSync({ 'fiddler.saz': saz }), 'ticket.zip']]) {
      const file = await open(bytes, name);
      expect(file.name).toBe('fiddler.saz');
      expect(Array.from(new Uint8Array(await file.arrayBuffer()))).toEqual(Array.from(saz));
    }
  });

  test('opens a few layers and then leaves the rest', async () => {
    let bytes = utf8;
    for (let layer = 0; layer < 3; layer += 1) bytes = fflate.zipSync({ 'a.har': bytes });
    expect(await (await open(bytes, 'a.zip')).text()).toBe(text);
    const deeper = fflate.zipSync({ 'a.har': bytes });
    expect((await (await open(deeper, 'a.zip')).arrayBuffer()).byteLength).not.toBe(utf8.length);
  });

  test.each([
    ['holds no capture', 'a.zip', fflate.zipSync({ 'a.txt': utf8 }), 'contains no HAR or SAZ file'],
    ['holds two captures', 'a.zip', fflate.zipSync({ 'a.har': utf8, 'b.har': utf8 }), 'more than one HAR or SAZ file'],
    ['is a damaged ZIP', 'a.zip', fflate.zipSync({ 'a.har': utf8 }).subarray(0, 40), 'damaged or password protected'],
    ['is a damaged gzip file', 'a.har.gz', fflate.gzipSync(utf8).subarray(0, 40), 'damaged or password protected'],
  ])('says why when the file %s', async (_label, name, bytes, reason) => {
    await expect(open(bytes, name)).rejects.toThrow(reason);
    await expect(open(bytes, name)).rejects.toMatchObject({ name: 'ImportError' });
  });

  test('stops at the size limit before and while it expands', async () => {
    const long = new TextEncoder().encode(harText([entryOf({ request: { url: 'https://app.example.test/' + 'a'.repeat(50000) } })]));
    await expect(open(fflate.zipSync({ 'a.har': long }), 'a.zip', 4096)).rejects.toThrow('512 MiB limit');
    await expect(open(fflate.gzipSync(long), 'a.har.gz', 4096)).rejects.toThrow('512 MiB limit');
    await expect(open(fflate.zipSync({ 'a.har': long }, { level: 0 }), 'a.zip', 4096)).rejects.toThrow('512 MiB limit');
  });
});
