/**
 * Diagnosis engine: what ingestion keeps for it, how the kept fields leave the
 * panel, and which cause each rule names.
 */

const fs = require('fs');
const path = require('path');
const fflate = require('../vendor/fflate');
const np = require('../panel.js');
const diagnostics = require('../diagnostics.js');
const { ORIGIN, SIGN_IN, POSITIVE_CAPTURES, NEGATIVE_CAPTURES, entry, failed } = require('./helpers/diagnostic-captures.js');

const clone = (value) => JSON.parse(JSON.stringify(value));
const encode = (text) => new TextEncoder().encode(text);
const importRow = (source, id = 1) => np.buildRowFromRequest(np.normalizeHarEntry(clone(source)), id);
const exportEntry = (row) => np.buildHarLogFromRows([row]).log.entries[0];
const sanitize = (har) => np.sanitizeHar(clone(har));
const mirrorRow = (row) => {
  const wire = clone(np.serializeRowForMirror(row));
  const viewer = np.buildRowFromRequest(np.buildMirrorEntryFromWire(wire), wire.id);
  // The viewer takes the initiator from the wire row, as buildViewerRowFromWire does.
  if (wire.initiator) viewer.initiator = wire.initiator;
  return viewer;
};
const findingsOf = (rows) => {
  const context = diagnostics.createDiagnosticContext(rows);
  return rows.map((row) => diagnostics.diagnoseRequest(row, context));
};
const idsOf = (rows) => findingsOf(rows).map((findings) => findings.map((finding) => finding.id));

// Built at run time so the repository holds no literal a secret scanner reports.
const SECRET = ['aB3dE5gH7jK9', 'mN2pQ4rS6tU8', 'vW1xY0zCfLiO'].join('');
const SCRIPT_URL = 'https://cdn.example.test/app.js';
const scriptInitiator = (url = SCRIPT_URL, lineNumber = 41) => ({
  type: 'script',
  stack: { callFrames: [{ functionName: 'loadPrivateThing', scriptId: '7', url, lineNumber, columnNumber: 9 }] },
});

describe('ingestion keeps the evidence a diagnosis needs', () => {
  test('a live DevTools entry supplies its initiator, resource type and redirect target', () => {
    const row = np.buildRowFromRequest(
      entry({ status: 302, type: 'fetch', redirectURL: SIGN_IN, initiator: scriptInitiator() }), 1);
    expect(row.initiator).toEqual({ text: 'JS: app.js:41', url: SCRIPT_URL, lineNumber: 41, typeLabel: 'JS' });
    expect(row.resourceType).toBe('fetch');
    expect(row.redirectURL).toBe(SIGN_IN);
  });

  test('an imported HAR entry supplies the same fields', () => {
    const row = importRow(entry({ status: 302, type: 'fetch', redirectURL: SIGN_IN, initiator: scriptInitiator() }));
    expect(row.initiator).toEqual({ text: 'JS: app.js:41', url: SCRIPT_URL, lineNumber: 41, typeLabel: 'JS' });
    expect(row.resourceType).toBe('fetch');
    expect(row.redirectURL).toBe(SIGN_IN);
  });

  test('an import keeps one script location and drops the rest of the stack', () => {
    const initiator = scriptInitiator();
    initiator.stack.callFrames.push({ functionName: 'secondFrame', url: 'https://cdn.example.test/second.js', lineNumber: 2 });
    const kept = JSON.stringify(np.normalizeHarEntry(entry({ initiator })).initiator);
    expect(kept).toContain('app.js');
    expect(kept).not.toMatch(/loadPrivateThing|secondFrame|second\.js|scriptId/);
  });

  test('a script frame without a URL falls back to the asynchronous parent', () => {
    const initiator = {
      type: 'script',
      stack: { callFrames: [{ lineNumber: 1 }], parent: { callFrames: [{ url: SCRIPT_URL, lineNumber: 5 }] } },
    };
    expect(importRow(entry({ initiator })).initiator).toMatchObject({ text: 'JS: app.js:5', url: SCRIPT_URL });
    expect(np.buildRowFromRequest(entry({ initiator }), 1).initiator).toMatchObject({ text: 'JS: app.js:5' });
  });

  test('a parser initiator keeps the page it came from', () => {
    const initiator = { type: 'parser', url: ORIGIN + '/index.html', lineNumber: 12 };
    expect(importRow(entry({ initiator })).initiator).toEqual({
      text: 'HTML Parser', typeLabel: 'HTML', url: ORIGIN + '/index.html', lineNumber: 12,
    });
  });

  test.each([
    ['an unknown initiator type', { _initiator: { type: 'private text' } }],
    ['an initiator that is no object', { _initiator: 'script' }],
    ['a data: URL frame', { _initiator: scriptInitiator('data:text/javascript,privateBody()') }],
    ['a frame list that is no array', { _initiator: { type: 'script', stack: { callFrames: 'private' } } }],
    ['an unknown resource type', { _resourceType: 'private text' }],
  ])('an import refuses %s', (_label, extra) => {
    const row = importRow({ ...entry(), ...extra });
    expect(JSON.stringify([row.initiator, row.resourceType || ''])).not.toMatch(/private/);
  });

  test('a cyclic or endless parent chain ends', () => {
    const stack = { callFrames: [] };
    stack.parent = stack;
    expect(np.formatInitiator({ type: 'script', stack })).toEqual({ text: 'JavaScript', typeLabel: 'JS' });
  });

  test('a Playwright HAR supplies its failure text', () => {
    const source = entry({ status: -1 });
    source.response._failureText = 'net::ERR_CONNECTION_REFUSED';
    expect(importRow(source).failureReason).toBe('net::ERR_CONNECTION_REFUSED');
  });

  test('the mirror tab and a full HAR round trip keep every field', () => {
    const row = importRow(entry({ status: 302, type: 'xhr', redirectURL: SIGN_IN, initiator: scriptInitiator() }));
    for (const copy of [mirrorRow(row), importRow(exportEntry(row)), importRow(exportEntry(mirrorRow(row)))]) {
      expect(copy.initiator).toEqual(row.initiator);
      expect(copy.resourceType).toBe('xhr');
      expect(copy.redirectURL).toBe(SIGN_IN);
    }
  });
});

describe('kept fields leave the panel redacted', () => {
  const secretUrl = (host) => 'https://user:' + SECRET + '@' + host + '/app.js?access_token=' + SECRET + '#id_token=' + SECRET;
  const source = () => entry({
    status: 302,
    type: 'fetch',
    redirectURL: secretUrl('login.example.test'),
    initiator: scriptInitiator(secretUrl('cdn.example.test')),
  });

  test('a sanitized HAR keeps the hosts and removes every secret', () => {
    for (const row of [importRow(source()), np.buildRowFromRequest(source(), 1), mirrorRow(importRow(source()))]) {
      const full = np.buildHarLogFromRows([row]);
      expect(JSON.stringify(full)).toContain(SECRET);
      const text = JSON.stringify(sanitize(full));
      expect(text).not.toContain(SECRET);
      expect(text).toContain('login.example.test');
      expect(text).toContain('cdn.example.test');
    }
  });

  test('a foreign HAR is reduced to the same allowlist before it is sanitized', () => {
    const foreign = source();
    foreign._initiator.stack.callFrames[0].functionName = 'fn_' + SECRET;
    foreign._initiator.note = SECRET;
    foreign._resourceType = SECRET;
    foreign.response._failureText = SECRET;
    const output = sanitize({ log: { entries: [foreign] } });
    expect(JSON.stringify(output)).not.toContain(SECRET);
    expect(output.log.entries[0]).not.toHaveProperty('_resourceType');
  });

  test.each([
    ['/login?session_token=' + SECRET, '/login'],
    ['/login?' + SECRET, '/login'],
    ['/login;tok=short-secret', '/login'],
    ['/login#' + SECRET, '/login'],
    ['//sso.example.test/login?' + SECRET, 'https://sso.example.test/login'],
  ])('a relative redirect target keeps its host and path only: case %#', (redirectURL, expected) => {
    const output = sanitize(np.buildHarLogFromRows([importRow(entry({ status: 302, redirectURL }))]));
    expect(output.log.entries[0].response.redirectURL).toBe(expected);
  });

  test.each(['?' + SECRET, '?' + SECRET + '=1', ';tok=short-secret', '#' + SECRET])(
    'a sanitized initiator URL ends at its path: case %#', (suffix) => {
      for (const initiator of [scriptInitiator(SCRIPT_URL + suffix), { type: 'parser', url: SCRIPT_URL + suffix }]) {
        const output = JSON.stringify(sanitize(np.buildHarLogFromRows([importRow(entry({ initiator }))])).log.entries[0]._initiator);
        expect(output).toContain('"url":"' + SCRIPT_URL + '"');
        expect(output).not.toMatch(/short-secret/);
        expect(output).not.toContain(SECRET);
      }
    });

  test('an endless live script URL is not kept', () => {
    const row = np.buildRowFromRequest(entry({ initiator: scriptInitiator('data:text/javascript,' + 'x'.repeat(100000)) }), 1);
    expect(row.initiator).toEqual({ text: 'JavaScript', typeLabel: 'JS' });
  });

  test('sanitized copies leave the initiator and the redirect target out', () => {
    const row = importRow(source());
    for (const action of ['summary', 'markdown', 'url', 'curl', 'rawRequest', 'rawResponse']) {
      const { text } = np.buildClipboardPayload(action, row, { mode: 'sanitized' });
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain('cdn.example.test');
    }
  });

  test('evidence never repeats captured free text, queries or header values', () => {
    const rows = [
      importRow(entry({ status: 302, type: 'fetch', redirectURL: SIGN_IN + '&login_hint=' + SECRET })),
      importRow(entry({ status: 503, statusText: SECRET, responseHeaders: { 'X-Squid-Error': SECRET, 'Retry-After': SECRET } })),
      // Its own address: another answer for the same one would make this a sign-in that succeeded.
      importRow(entry({ status: 407, url: ORIGIN + '/through-proxy', responseHeaders: { 'Proxy-Authenticate': 'Basic realm=' + SECRET } })),
      importRow(entry({ status: 401, url: ORIGIN + '/' + SECRET, responseHeaders: { 'WWW-Authenticate': SECRET } })),
      importRow(failed('net::ERR_FAILED', { status: 200, url: 'https://api.example.test/v1', requestHeaders: { Origin: ORIGIN }, responseHeaders: { 'Access-Control-Allow-Origin': 'https://' + SECRET } })),
    ];
    const findings = findingsOf(rows);
    expect(findings.every((list) => list.length === 1)).toBe(true);
    const shown = findings.flat().map((finding) => np.describeDiagnosisFinding(finding, 'en'));
    expect(JSON.stringify([findings, shown])).not.toContain(SECRET);
  });
});

describe('SAZ session timers', () => {
  const CLIENT = 'GET https://api.example.test/items HTTP/1.1\r\n\r\n';
  const SERVER = 'HTTP/1.1 200 OK\r\n\r\nok';
  const timers = (overrides = {}) => {
    const values = {
      ClientConnected: '2026-03-02T18:00:00.0000000+09:00',
      ClientBeginRequest: '2026-03-02T18:00:00.1000000+09:00',
      GotRequestHeaders: '2026-03-02T18:00:00.1010000+09:00',
      ClientDoneRequest: '2026-03-02T18:00:00.1010000+09:00',
      GatewayTime: '0',
      DNSTime: '1200',
      TCPConnectTime: '40',
      HTTPSHandshakeTime: '60',
      ServerConnected: '2026-03-02T18:00:01.4010000+09:00',
      FiddlerBeginRequest: '2026-03-02T18:00:01.4010000+09:00',
      ServerGotRequest: '2026-03-02T18:00:01.4030000+09:00',
      ServerBeginResponse: '2026-03-02T18:00:01.9030000+09:00',
      ServerDoneResponse: '2026-03-02T18:00:01.9530000+09:00',
      ClientBeginResponse: '2026-03-02T18:00:01.9530000+09:00',
      ClientDoneResponse: '2026-03-02T18:00:01.9600000+09:00',
      ...overrides,
    };
    return '<?xml version="1.0" encoding="utf-8"?>\r\n<Session SID="1" BitFlags="0">\r\n  <SessionTimers ' +
      Object.entries(values).map(([name, value]) => name + '="' + value + '"').join(' ') +
      ' />\r\n  <SessionFlags>\r\n    <SessionFlag N="x-processinfo" V="private.exe:4242" />\r\n' +
      '    <SessionFlag N="x-clientip" V="192.0.2.77" />\r\n  </SessionFlags>\r\n</Session>';
  };
  const parse = (text) => np.parseSazSessionTimers(encode(text));

  test('gives the start, the duration and the phases', () => {
    const metadata = parse(timers());
    expect(metadata.startedDateTime).toBe('2026-03-02T09:00:00.100Z');
    expect(metadata.duration).toBeCloseTo(1860, 3);
    expect(metadata.timings).toEqual({ blocked: -1, dns: 1200, connect: 100, ssl: 60, send: 2, wait: 500, receive: 50 });
  });

  test('takes nothing but the timers', () => {
    expect(JSON.stringify(parse(timers()))).not.toMatch(/private|192\.0\.2/);
  });

  test('a reused connection has no lookup or connect phase', () => {
    expect(parse(timers({ DNSTime: '0', TCPConnectTime: '0', HTTPSHandshakeTime: '0' })).timings)
      .toMatchObject({ dns: -1, connect: -1, ssl: -1 });
  });

  test('unset and reversed timers stay unknown', () => {
    const unset = '0001-01-01T00:00:00';
    const metadata = parse(timers({ ClientDoneResponse: unset, ServerDoneResponse: unset, ServerBeginResponse: '2026-03-02T17:00:00+09:00' }));
    expect(metadata.duration).toBe(-1);
    expect(metadata.timings).toMatchObject({ wait: -1, receive: -1 });
    expect(parse(timers({ ClientBeginRequest: unset }))).toMatchObject({ startedDateTime: '', duration: -1 });
  });

  test('a client that left early gets the duration the server recorded', () => {
    expect(parse(timers({ ClientDoneResponse: '0001-01-01T00:00:00' })).duration).toBeCloseTo(1853, 3);
  });

  test.each([
    ['no timers', '<Session/>'],
    ['no XML', 'not xml at all'],
    ['an empty file', ''],
    ['an impossible date', timers({ ClientBeginRequest: '2026-99-99T00:00:00' })],
  ])('%s gives no start and no duration', (_label, text) => {
    expect(parse(text)).toMatchObject({ startedDateTime: '', duration: -1 });
  });

  test('an entry takes its times from the metadata and stays as before without it', () => {
    const importTime = '2026-12-01T00:00:00.000Z';
    const timed = np.createSazHarEntry(encode(CLIENT), encode(SERVER), importTime, encode(timers()));
    expect(timed).toMatchObject({ startedDateTime: '2026-03-02T09:00:00.100Z', timings: { dns: 1200, wait: 500 } });
    expect(timed.time).toBeCloseTo(1860, 3);
    expect(timed.overviewUnknownStart).toBeUndefined();
    expect(timed.overviewUnknownDuration).toBeUndefined();
    expect(idsOf([np.buildRowFromRequest(timed, 1)])).toEqual([['slow-dns']]);
    const untimed = np.createSazHarEntry(encode(CLIENT), encode(SERVER), importTime);
    expect(untimed).toMatchObject({
      startedDateTime: importTime, time: 0, overviewUnknownStart: true, overviewUnknownDuration: true,
      timings: { blocked: -1, dns: -1, connect: -1, ssl: -1, send: -1, wait: -1, receive: -1 },
    });
  });

  test('a one-sided session gets a cause only from the half that was recorded', () => {
    const bad = encode('HTTP/1.1 502 Bad Gateway\r\n\r\n');
    const entries = new Map([
      ['raw/1_c.txt', encode(CLIENT)], ['raw/1_s.txt', new Uint8Array(0)],
      ['raw/2_s.txt', bad],
      ['raw/3_c.txt', encode(CLIENT)], ['raw/3_m.xml', encode(timers())],
    ]);
    const rows = np.listSazSessionIds(entries).map((id) => np.createSazRow(entries, id, '2026-12-01T00:00:00.000Z'));
    expect(idsOf(rows)).toEqual([[], ['server-bad-gateway'], ['slow-dns']]);
  });

  test('a long wait names the server only when the duration is known', () => {
    const unset = '0001-01-01T00:00:00';
    const slow = {
      DNSTime: '0',
      ServerBeginResponse: '2026-03-02T18:00:07.4030000+09:00',
      ServerDoneResponse: '2026-03-02T18:00:07.4530000+09:00',
      ClientDoneResponse: '2026-03-02T18:00:07.4600000+09:00',
    };
    const diagnose = (overrides) => idsOf([np.buildRowFromRequest(
      np.createSazHarEntry(encode(CLIENT), encode(SERVER), '2026-12-01T00:00:00.000Z', encode(timers({ ...slow, ...overrides }))), 1)])[0];
    expect(diagnose({})).toEqual(['slow-server']);
    expect(diagnose({ ClientBeginRequest: unset })).toEqual([]);
    expect(diagnose({ ClientDoneResponse: unset, ServerDoneResponse: unset })).toEqual([]);
  });

  // Without timers every session has the import time, so nothing about their
  // distance is known.
  test('sessions without timers are not compared by time', () => {
    const importTime = '2026-12-01T00:00:00.000Z';
    const rowsOf = (...answers) => answers.map((answer, index) =>
      np.buildRowFromRequest(np.createSazHarEntry(encode(CLIENT), encode('HTTP/1.1 ' + answer + '\r\n\r\n'), importTime), index + 1));
    const signIn = '302 Found\r\nLocation: ' + SIGN_IN;
    expect(idsOf(rowsOf(signIn, signIn, signIn))).toEqual([['auth-redirect'], ['auth-redirect'], ['auth-redirect']]);
    const challenge = '401 Unauthorized\r\nWWW-Authenticate: ';
    expect(idsOf(rowsOf('200 OK', '401 Unauthorized'))).toEqual([[], ['auth-required']]);
    expect(idsOf(rowsOf('200 OK', challenge + 'NTLM'))).toEqual([[], ['auth-required']]);
    expect(idsOf(rowsOf(challenge + 'Basic\r\nWWW-Authenticate: NTLM', challenge + 'NTLM', '200 OK'))).toEqual([[], [], []]);
  });

  const pair = { 'raw/1_c.txt': encode(CLIENT), 'raw/1_s.txt': encode(SERVER) };

  test('metadata is left out when only the bodies are reread', async () => {
    const archive = fflate.zipSync({ ...pair, 'raw/1_m.xml': encode(timers()) });
    const bodies = await np.extractBoundedSazEntries(fflate, archive, { includeMetadata: false });
    expect([...bodies.keys()].sort()).toEqual(['raw/1_c.txt', 'raw/1_s.txt']);
    const extracted = await np.extractBoundedSazEntries(fflate, archive);
    expect([...extracted.keys()].sort()).toEqual(['raw/1_c.txt', 'raw/1_m.xml', 'raw/1_s.txt']);
    expect(np.parseSazSessionTimers(extracted.get('raw/1_m.xml')).timings.dns).toBe(1200);
  });

  test('oversized metadata is dropped and the sessions still import', async () => {
    const archive = fflate.zipSync({ 'raw/1_m.xml': encode(timers() + ' '.repeat(80 * 1024)), ...pair });
    const extracted = await np.extractBoundedSazEntries(fflate, archive);
    expect([...extracted.keys()].sort()).toEqual(['raw/1_c.txt', 'raw/1_s.txt']);
  });

  test('damaged metadata is dropped and the sessions still import', async () => {
    const archive = fflate.zipSync({ 'raw/1_m.xml': encode(timers()), ...pair }, { level: 9 });
    const nameLength = 'raw/1_m.xml'.length;
    // 0xff opens a reserved deflate block type, which no decoder accepts.
    archive.fill(0xff, 30 + nameLength, 30 + nameLength + 24);
    const extracted = await np.extractBoundedSazEntries(fflate, archive);
    expect([...extracted.keys()].sort()).toEqual(['raw/1_c.txt', 'raw/1_s.txt']);
  });
});

describe('rules', () => {
  const pipelines = {
    'a live capture': (source, id) => np.buildRowFromRequest(clone(source), id),
    'an imported HAR': importRow,
    'the mirror tab': (source, id) => mirrorRow(importRow(source, id)),
    'a re-imported sanitized HAR': (source, id) =>
      importRow(sanitize(np.buildHarLogFromRows([importRow(source, id)])).log.entries[0], id),
  };

  for (const [pipeline, toRow] of Object.entries(pipelines)) {
    describe('on ' + pipeline, () => {
      test.each(POSITIVE_CAPTURES.map((capture) => [capture.name, capture]))('name the cause: %s', (_name, capture) => {
        const expected = (pipeline === 'a re-imported sanitized HAR' && capture.expectedSanitized) || capture.expected;
        expect(idsOf(capture.entries.map((source, index) => toRow(source, index + 1)))).toEqual(expected);
      });
      test.each(NEGATIVE_CAPTURES.map((capture) => [capture.name, capture]))('make no false claim: %s', (_name, capture) => {
        expect(idsOf(capture.entries.map((source, index) => toRow(source, index + 1)))).toEqual(capture.expected);
      });
    });
  }

  test('every rule has a capture that proves it', () => {
    const proven = new Set(POSITIVE_CAPTURES.flatMap((capture) => capture.expected.flat()));
    expect([...diagnostics.DIAGNOSIS_IDS].sort()).toEqual([...proven].sort());
  });

  test('a pending request and a live stream get no finding', () => {
    const pending = importRow(failed('net::ERR_NAME_NOT_RESOLVED'));
    pending._pendingRequest = true;
    const socket = importRow(entry({ time: 90000, timings: { wait: 80000 } }));
    socket.method = 'WS';
    expect(idsOf([pending, socket])).toEqual([[], []]);
  });

  test('a redirect to a page address is only a possible sign-in problem', () => {
    const [[page], [api]] = findingsOf([
      importRow(entry({ status: 302, type: 'document', redirectURL: SIGN_IN })),
      importRow(entry({ status: 302, type: 'xhr', url: ORIGIN + '/api/other', redirectURL: SIGN_IN })),
    ]);
    expect(page.confidence).toBe('possible');
    expect(api).toMatchObject({ confidence: 'likely', evidence: { status: 302, host: 'login.microsoftonline.com' } });
  });

  test('damaged rows and a missing context do not throw', () => {
    for (const row of [null, undefined, {}, { status: 302, redirectURL: 5, url: null }, { status: 401, url: 'x', requestHeaders: [null], responseHeaders: 'x', timings: null }]) {
      expect(() => diagnostics.diagnoseRequest(row)).not.toThrow();
    }
  });
});

describe('wording', () => {
  test.each(['en', 'ja'])('every finding is hedged and complete in %s', (language) => {
    const hedge = { likely: { en: 'Likely cause', ja: '可能性が高い原因' }, possible: { en: 'Possible cause', ja: '考えられる原因' } };
    const certain = /\b(?:definitely|certainly|always|never|must be|is caused by|proves?)\b|確実|必ず|間違いなく|断定|が原因です/i;
    for (const id of diagnostics.DIAGNOSIS_IDS) {
      for (const confidence of ['likely', 'possible']) {
        const text = np.describeDiagnosisFinding({ id, category: 'x', confidence, evidence: {} }, language);
        expect(text.label).toBe(hedge[confidence][language]);
        expect(text.cause.length).toBeGreaterThan(3);
        expect(text.hint.length).toBeGreaterThan(8);
        expect(text.cause + ' ' + text.hint).not.toMatch(certain);
      }
    }
  });

  test('evidence is shown as short facts', () => {
    const describeEvidence = (evidence) =>
      np.describeDiagnosisFinding({ id: 'slow-dns', category: 'performance', confidence: 'likely', evidence }, 'en').evidence;
    expect(describeEvidence({ code: 'ERR_TIMED_OUT', status: 504 })).toBe('ERR_TIMED_OUT · HTTP 504');
    expect(describeEvidence({ header: 'Retry-After', host: 'login.example.test', count: 3 })).toBe('Retry-After · login.example.test · ×3');
    expect(describeEvidence({})).toBe('');
  });
});

test('the diagnosis needs no new extension permission', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest.json'), 'utf8'));
  const requested = [...(manifest.permissions || []), ...(manifest.optional_permissions || [])];
  expect(requested).not.toContain('debugger');
  expect(requested).not.toContain('webRequest');
});
