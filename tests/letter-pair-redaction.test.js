/**
 * Letters drawn at random pair as no language pairs them. The pairs of a
 * token of one case are added up, each weighed by how much likelier it is in
 * written words than at random; a sum far below zero is a generated token
 * wherever it stands, also in a sentence, under a label and as an object's
 * key, where a single odd pair says too little. Written identifiers, words run
 * together and error codes stay readable.
 */

const http = require('node:http');
const os = require('node:os');
const zlib = require('node:zlib');
const np = require('../panel.js');

const MARK = np.REDACTION_MARKER;
// Fictional values, assembled at run time so no literal looks like a secret.
// The first six showed one texture signal or none and fewer than two rare
// pairs; the others were redacted only as the whole of an unnamed value.
const TOKENS = [
  ['hrowebvh', 'eatyfsve', 'dhoqevaw', 'ej'].join(''),
  ['eiygzoer', 'hitgtxof', 'hdiuziou'].join(''),
  ['oyignmfc', 'elpirziw', 'r'].join(''),
  ['3GFPGEIE', 'UKRHRKEE'].join(''),
  ['NCCDCAAX', 'AYRUGZ5F'].join(''),
  ['NIIAHRDW', 'IOTJUEOZ', 'SIT'].join(''),
  ['laomiqlw', 'untlocml', 'utolwooy', 'micogjhw'].join(''),
  ['muyuywch', 'eptlnayo', 'gpzzyxiy'].join(''),
  ['xpawfzry', 'pxofakfr', 'aciyonpc', 'aevv'].join(''),
  ['TXSIVNJ3', 'YEZUHGJA'].join(''),
  ['XKGDEMUK', 'SOZCIDYW'].join(''),
  ['DKYECG5K', 'SFJEQUYU'].join(''),
  ['VSTEBWOJ', 'XJOAQACHTF'].join(''),
  ['QKIXBCXY', 'EYCZEUAAZ'].join(''),
];
const BACKUP_CODES = [['wbjij', 'mmwoh'], ['mypcn', 'zugyu'], ['wfwlo', 'tbdyt'], ['awuxx', 'qttiu']].map((halves) =>
  halves.join('-'));

const WRITTEN = [
  'adhocjobalreadysubmitted',
  'comgoogleandroidappsmaps',
  'msflexboxpackjustify',
  'mysqlconnectionpool',
  'wszystkiegonajlepszego',
  'przeprowadzicwspolpracownik',
  'toukyoutokkyokyokakyoku',
  'xinxiyonghushezhi',
  'kayttajatunnusvirhe',
  'TXNALREADYCOMMITTED',
  'TURKIYECUMHURIYETI',
  'IPV6ADDRESSNOTAVAILABLE',
  'BACKUPJOBALREADYSUBMITTED',
  // Fillers: a letter that follows itself says nothing.
  'aaaaaaaaaaaaaaaaaaaaaaaa',
  'loremipsumdolorsitamet',
];

function sanitizedBody(value) {
  const text = JSON.stringify(value);
  const row = {
    id: 1,
    method: 'GET',
    url: 'https://api.example.test/v1/items',
    status: 200,
    statusText: 'OK',
    type: 'application/json',
    requestHeaders: [],
    responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
    responseContent: text,
  };
  return np.buildClipboardPayload('responseBody', row, { mode: 'sanitized', responseBody: text }).text;
}

// Deterministic random letters (mulberry32), so each share is the same on every run.
function seededCharacters(seed, alphabet) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  return (length) => {
    let text = '';
    for (let index = 0; index < length; index += 1) text += alphabet[Math.floor(next() * alphabet.length)];
    return text;
  };
}

function missed(seed, alphabet, lengthOf) {
  const make = seededCharacters(seed, alphabet);
  let count = 0;
  for (let index = 0; index < 4000; index += 1) if (!np.looksRandomToken(make(lengthOf(index)))) count += 1;
  return count;
}

const LOWER = 'abcdefghijklmnopqrstuvwxyz';
const UPPER = LOWER.toUpperCase();

describe('a token whose letters pair at random', () => {
  test.each(TOKENS)('%s is redacted in a sentence, under a label and as a key', (token) => {
    expect(np.looksRandomToken(token)).toBe(true);
    expect(np.redactSecretText('see ' + token + ' for details', 'standard').text).toBe('see ' + MARK + ' for details');
    for (const body of [{ message: 'retrying with ' + token }, { result: token }, { tags: ['alpha', token] },
      { index: { [token]: { active: true } } }, { settings: { data: token } }]) {
      const output = sanitizedBody(body);
      expect(output).toContain(MARK);
      expect(output).not.toContain(token);
    }
  });

  // The signals before this one missed 79, 141, 390 and 406 of the same 4,000.
  test('is seldom missed, of any length and alphabet', () => {
    expect(missed(20261228, LOWER, (index) => 24 + (index % 9))).toBeLessThan(20);
    expect(missed(20261229, UPPER + '234567', () => 16)).toBeLessThan(70);
    expect(missed(20261231, UPPER, (index) => 16 + (index % 9))).toBeLessThan(140);
    expect(missed(20261230, LOWER, (index) => 16 + (index % 8))).toBeLessThan(125);
  });

  test.each(BACKUP_CODES)('a backup code %s passes for no error code and for no state', (code) => {
    for (const body of [{ code, message: 'Enter this value to continue.' }, { viewState: code, redirect: '/home' }]) {
      const output = sanitizedBody({ challenge: body });
      expect(output).toContain(MARK);
      expect(output).not.toContain(code);
    }
  });
});

describe('written text whose letters pair as words do', () => {
  test.each(WRITTEN)('%s stays readable in a sentence, under a label and as a key', (text) => {
    expect(np.looksRandomToken(text)).toBe(false);
    for (const body of [{ message: 'target ' + text + ' not found' }, { result: text }, { index: { [text]: { active: true } } }]) {
      expect(sanitizedBody(body)).toContain(text);
    }
  });

  test('the letters of a runtime\'s error codes, signals and constants are not taken for a token', () => {
    const codes = [
      ...Object.keys(os.constants.errno),
      ...Object.keys(os.constants.signals),
      ...Object.values(http.STATUS_CODES).map((text) => text.replace(/[^A-Za-z]+/g, '_').toUpperCase()),
      ...Object.values(http.STATUS_CODES).map((text) => text.replace(/[^A-Za-z]+/g, '')),
      ...Object.keys(zlib.constants).filter((name) => /^Z_[A-Z_]+$/.test(name)),
      'DNS_PROBE_FINISHED_NXDOMAIN','webhookNotFound', 'smtp_timeout', 'KMSAccessDeniedException',
    ];
    expect(codes.length).toBeGreaterThan(200);
    expect(codes.filter((code) => np.looksRandomToken(code.replace(/[^A-Za-z]/g, '')))).toEqual([]);
  });

  test.each(['EADDRNOTAVAIL', 'RESOURCE_EXHAUSTED','MISDIRECTED_REQUEST', 'webhookNotFound', 'smtp_timeout', 'jwt_expired'])(
    'the error code %s stays readable under code', (code) => {
      expect(sanitizedBody({ error: { code, message: 'failed' } })).toContain('"code":"' + code + '"');
    });

  test('states a view reports stay readable, odd as their letters pair', () => {
    for (const state of ['weekview', 'boardview', 'gridview', 'collapsed', 'readonly', 'workbook']) {
      expect(sanitizedBody({ viewState: state })).toBe(JSON.stringify({ viewState: state }));
    }
  });

  // A record's own identifier reads the same as a token of two cases, so the
  // pairs are not weighed there.
  test('an identifier of two cases is judged as before', () => {
    const id = ['job_', 'ZjbAlkUG', 'NtziIBkk', 'oouxHSCZ'].join('');
    expect(sanitizedBody({ resources: [{ id }] })).toContain(id);
  });
});
