/**
 * Where a token stands is weighed with what it looks like. A generated token
 * of one case that shows a single texture signal, or none, passed for a
 * written identifier. When it is the whole of a value that no key names as a
 * label (a field named data or ref, an item of such a list, a segment of a
 * URL path), two letter pairs that words hardly use, or one beside another
 * signal, now settle it. A status, a name and a word in a sentence are
 * written by someone and are judged as before.
 */

const np = require('../panel.js');

const MARK = np.REDACTION_MARKER;
// Fictional values, assembled at run time so no literal looks like a secret.
const LOWERCASE_TOKENS = [
  ['laomiqlw', 'untlocml', 'utolwooy', 'micogjhw'].join(''),
  ['muyuywch', 'eptlnayo', 'gpzzyxiy'].join(''),
  ['xpawfzry', 'pxofakfr', 'aciyonpc', 'aevv'].join(''),
];
const BASE32_TOKENS = [
  ['TXSIVNJ3', 'YEZUHGJA'].join(''),
  ['XKGDEMUK', 'SOZCIDYW'].join(''),
  ['DKYECG5K', 'SFJEQUYU'].join(''),
];
const CAPITAL_TOKENS = [['VSTEBWOJ', 'XJOAQACHTF'].join(''), ['QKIXBCXY', 'EYCZEUAAZ'].join('')];
const TOKENS = [...LOWERCASE_TOKENS, ...BASE32_TOKENS, ...CAPITAL_TOKENS];

// Written identifiers that hold a rare pair or two where their words meet
// (xb in mozbox, xj in MAXJOB). Kept wherever a key or a sentence says they
// are written; taken for a token as the whole of an unnamed value.
const WRITTEN_WITH_RARE_PAIRS = [
  'basicworkflowchange',
  'mozboxsizingborderbox',
  'MAXJOBCOUNTEXCEEDED',
  'MITSUBISHIUFJBANK',
  'XLSXEXPORTALREADYQUEUED',
];
// Written identifiers with no rare pair: readable wherever they stand.
const WRITTEN = [
  'applicationinsights',
  'kubernetesdashboard',
  'postgresqldatabase',
  'nginxingresscontroller',
  'accesscontrolalloworigin',
  'contentsecuritypolicyreportonly',
  'getuserprofileinformation',
  'internationalizationsettings',
  'yoroshikuonegaishimasu',
  'benutzereinstellungen',
  'INTERNALSERVERERROR',
  'RESOURCEGROUPNOTFOUND',
  'WORKFLOWCOMPLETED',
  'BACKUPJOBALREADYSUBMITTED',
  'TXNALREADYCOMMITTED',
  'HTTP2PROTOCOLERROR',
  'S3BUCKETALREADYEXISTS',
  'OAUTH2TOKENEXPIRED',
];
const LABEL_KEYS = ['status', 'provisioningStatus', 'type', 'kind', 'reason', 'event', 'result', 'label', 'tags'];
const NEUTRAL_KEYS = ['data', 'ref', 'value', 'v', 'payload', 'comment', 'target'];

const CLIPBOARD_ACTIONS = [
  'summary',
  'markdown',
  'url',
  'requestBody',
  'responseBody',
  'rawRequest',
  'rawResponse',
  'curl',
  'fetch',
  'powershell',
];

function buildRequest(url, requestBody, responseBody) {
  const requestHeaders = [{ name: 'Content-Type', value: 'application/json' }];
  const responseHeaders = [{ name: 'Content-Type', value: 'application/json' }];
  const postData = { mimeType: 'application/json', text: requestBody };
  const row = {
    id: 1,
    method: 'POST',
    url,
    status: 200,
    statusText: 'OK',
    type: 'application/json',
    protocol: 'HTTP/1.1',
    size: responseBody.length,
    duration: 1,
    requestHeaders,
    responseHeaders,
    requestPostData: postData,
    responseContent: responseBody,
  };
  const entry = {
    startedDateTime: '2026-12-29T03:00:00.000Z',
    time: 1,
    request: {
      method: 'POST',
      url,
      httpVersion: 'HTTP/1.1',
      cookies: [],
      headers: requestHeaders,
      queryString: [],
      headersSize: -1,
      bodySize: requestBody.length,
      postData,
    },
    response: {
      status: 200,
      statusText: 'OK',
      httpVersion: 'HTTP/1.1',
      cookies: [],
      headers: responseHeaders,
      content: { size: responseBody.length, mimeType: 'application/json', text: responseBody },
      redirectURL: '',
      headersSize: -1,
      bodySize: responseBody.length,
    },
    cache: {},
    timings: { send: 1, wait: 1, receive: 1 },
  };
  return { row, entry };
}

function renderOutputs({ row, entry }) {
  const outputs = { har: JSON.stringify(np.sanitizeHar({ log: { version: '1.2', entries: [entry] } })) };
  for (const action of CLIPBOARD_ACTIONS) {
    outputs[action] = np.buildClipboardPayload(action, row, {
      mode: 'sanitized',
      responseBody: row.responseContent,
    }).text;
  }
  const csv = np.buildCsvPayload([row]);
  expect(csv.ok).toBe(true);
  outputs.csv = csv.text;
  const table = np.buildMarkdownTablePayload([row]);
  expect(table.ok).toBe(true);
  outputs.markdownTable = table.text;
  return outputs;
}

function leakingOutputs(outputs, text) {
  return Object.keys(outputs).filter((name) => outputs[name].includes(text));
}

function bodyOutputs(value) {
  const body = JSON.stringify(value);
  return renderOutputs(buildRequest('https://api.example.test/v1/items', body, body));
}

// Deterministic random characters (mulberry32), so each share below is the
// same on every run.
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

function missedShare(make, lengthOf, standalone) {
  const total = 4000;
  let missed = 0;
  for (let index = 0; index < total; index += 1) {
    if (!np.looksRandomToken(make(lengthOf(index)), false, standalone)) missed += 1;
  }
  return missed / total;
}

const LOWER = 'abcdefghijklmnopqrstuvwxyz';
const UPPER = LOWER.toUpperCase();

describe('a generated token of one case that is the whole of an unnamed value', () => {
  test.each(TOKENS)('%s is a token there and passes for written text elsewhere', (token) => {
    expect(np.looksRandomToken(token)).toBe(false);
    expect(np.looksRandomToken(token, false, true)).toBe(true);
    expect(np.redactSecretText(token, 'standard', true).text).toBe(MARK);
    // In a sentence the words around it say nothing about it: judged as before.
    const sentence = 'see ' + token + ' for details';
    expect(np.redactSecretText(sentence, 'standard', true).text).toBe(sentence);
  });

  test.each([
    ['under a neutral JSON key', (token, key) => ({ ok: true, settings: { [key]: token } })],
    ['in a list under a neutral JSON key', (token, key) => ({ ok: true, [key]: ['alpha', token, 'beta'] })],
    [
      'under a neutral key of a JSON document kept as a string',
      (token, key) => ({ body: JSON.stringify({ kind: 'event', attempt: 2, [key]: token }) }),
    ],
  ])('is redacted %s, in the request and in the response', (_label, build) => {
    for (const token of TOKENS) {
      for (const key of NEUTRAL_KEYS) {
        const outputs = bodyOutputs(build(token, key));
        expect({ key, leaks: leakingOutputs(outputs, token) }).toEqual({ key, leaks: [] });
        expect(outputs.requestBody).toContain(MARK);
        expect(outputs.responseBody).toContain(MARK);
      }
    }
  });

  test('is redacted as a segment of a URL path, of a Referer and of a URL in a body', () => {
    for (const token of TOKENS) {
      for (const url of ['https://api.example.test/r/' + token, 'https://api.example.test/d/' + token + '/raw?version=8']) {
        const outputs = renderOutputs(buildRequest(url, '{}', '{}'));
        expect(leakingOutputs(outputs, token)).toEqual([]);
        expect(outputs.url).toContain(MARK);
      }
      const request = buildRequest('https://api.example.test/v1/items', '{}', '{}');
      request.row.requestHeaders.push({ name: 'Referer', value: 'https://app.example.test/doc/' + token });
      expect(leakingOutputs(renderOutputs(request), token)).toEqual([]);
      expect(leakingOutputs(bodyOutputs({ next: 'https://app.example.test/p/' + token + '/view' }), token)).toEqual([]);
    }
  });

  // Of the same 4,000 each, the two signals asked of written text miss 79,
  // 141 and 390; as the whole of an unnamed value 31, 67 and 146.
  test('random lower-case letters of 24 to 32 are missed less than once in 120', () => {
    const lengthOf = (index) => 24 + (index % 9);
    expect(missedShare(seededCharacters(20261228, LOWER), lengthOf, true)).toBeLessThan(1 / 120);
    expect(missedShare(seededCharacters(20261228, LOWER), lengthOf, false)).toBeGreaterThan(1 / 60);
  });

  test('a random base32 secret of 16 characters is missed less than once in 55', () => {
    expect(missedShare(seededCharacters(20261229, UPPER + '234567'), () => 16, true)).toBeLessThan(1 / 55);
    expect(missedShare(seededCharacters(20261229, UPPER + '234567'), () => 16, false)).toBeGreaterThan(1 / 35);
  });

  test('random capitals of 16 to 24 are missed less than once in 24', () => {
    const lengthOf = (index) => 16 + (index % 9);
    expect(missedShare(seededCharacters(20261231, UPPER), lengthOf, true)).toBeLessThan(1 / 24);
    expect(missedShare(seededCharacters(20261231, UPPER), lengthOf, false)).toBeGreaterThan(1 / 12);
  });
});

describe('written identifiers where a token would be judged by where it stands', () => {
  test.each(WRITTEN)('%s has no rare pair and stays readable as a whole value', (text) => {
    expect(np.looksRandomToken(text, false, true)).toBe(false);
    for (const key of NEUTRAL_KEYS) {
      const outputs = bodyOutputs({ ok: true, settings: { [key]: text }, list: { [key]: ['alpha', text] } });
      expect(outputs.requestBody.split(text)).toHaveLength(3);
      expect(outputs.responseBody.split(text)).toHaveLength(3);
    }
    const url = 'https://api.example.test/docs/' + text + '/view';
    expect(renderOutputs(buildRequest(url, '{}', '{}')).url).toBe(url);
  });

  test.each(WRITTEN_WITH_RARE_PAIRS)('%s holds rare pairs and stays readable where a key or a sentence names it', (text) => {
    expect(np.looksRandomToken(text)).toBe(false);
    for (const key of LABEL_KEYS) {
      const outputs = bodyOutputs({ ok: true, item: { [key]: text }, list: { [key]: [text] } });
      expect({ key, kept: outputs.requestBody.split(text).length - 1 }).toEqual({ key, kept: 2 });
      expect({ key, kept: outputs.responseBody.split(text).length - 1 }).toEqual({ key, kept: 2 });
    }
    const message = 'target ' + text + ' not found';
    expect(bodyOutputs({ error: { code: 'NotFound', message } }).responseBody).toContain(message);
    // An object's key is a name someone wrote.
    expect(bodyOutputs({ index: { [text]: { active: true } } }).responseBody).toContain(text);
  });

  // The cost of the rule, pinned so a change to it is seen: as the whole of
  // a value under a key that says nothing, these read like a token.
  test('the same identifiers are taken for a token under a key that says nothing', () => {
    for (const text of WRITTEN_WITH_RARE_PAIRS) {
      expect(np.looksRandomToken(text, false, true)).toBe(true);
      expect(leakingOutputs(bodyOutputs({ settings: { data: text } }), text)).toEqual([]);
    }
  });

  test('one rare pair with no other signal, or a capital that makes two cases, is not enough', () => {
    // fr after j, tq where DEPLOYMENT meets QUOTA: a single rare pair each.
    for (const text of ['jfrogartifactory', 'DEPLOYMENTQUOTAEXCEEDED', 'Mozboxsizingborderbox', 'Maxjobcountexceeded']) {
      expect(np.looksRandomToken(text, false, true)).toBe(false);
      expect(bodyOutputs({ settings: { data: text } }).responseBody).toContain(text);
    }
  });

  test('a token longer than 32 characters, in two cases or cut by a separator is judged as before', () => {
    // 36 letters with three rare pairs: a long run of words comes by those too easily.
    const long = ['mozbox', 'sizing', 'border', 'box', 'maxjob', 'count', 'exceed'].join('');
    expect(long.length).toBeGreaterThan(32);
    expect(np.looksRandomToken(long, false, true)).toBe(np.looksRandomToken(long));
    for (const text of ['BasicWorkflowChange', 'MaxJobCountExceeded', 'moz-box-sizing-border-box', 'MAX_JOB_COUNT_EXCEEDED']) {
      expect(np.redactSecretText(text, 'standard', true).text).toBe(text);
      expect(bodyOutputs({ settings: { data: text } }).responseBody).toContain(text);
    }
  });
});

describe('a base64 secret cut by its own + or /', () => {
  // 40 characters as a cloud secret key has them. One piece between the
  // separators is a random token by itself; the others are too short to say.
  const SECRETS = [
    ['EUCUcWy', '+tpliElsFFcfBhOhaloh630xtM', '/KXuHb9'].join(''),
    ['TstX', '+mFCCl', '/iHDPJoaJIrliEnL68larudiTRZelF'].join(''),
    ['LsvmLOEHYAOHDrvOC802bNkVIbGCOcOms', '+MWUbGD'].join(''),
  ];

  test.each(SECRETS)('%s is redacted whole, not piece by piece', (secret) => {
    expect(np.redactSecretText(secret, 'standard').text).toBe(MARK);
    expect(np.redactSecretText('key ' + secret + ' rejected', 'standard').text).toBe('key ' + MARK + ' rejected');
    for (const piece of secret.split(/[+/]/)) {
      expect(leakingOutputs(bodyOutputs({ settings: { data: secret }, log: 'key ' + secret + ' rejected' }), piece)).toEqual([]);
    }
  });

  test('a route written with slashes keeps its words when one segment is a token', () => {
    const route = 'background/stream/widget/controller/settings';
    expect(np.redactSecretText('see ' + route + ' for details', 'standard').text).toBe('see ' + route + ' for details');
    const token = BASE32_TOKENS[0] + LOWERCASE_TOKENS[1].toUpperCase().slice(0, 8) + '7';
    const text = 'open tenants/' + token + '/workflow/settings/overview now';
    expect(np.redactSecretText(text, 'standard').text).toBe('open tenants/' + MARK + '/workflow/settings/overview now');
  });
});
