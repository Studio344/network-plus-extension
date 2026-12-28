/**
 * A generated token written in lower-case letters only. The texture signals
 * (few vowels, a long run of consonants, rare letters) each fire on most of
 * them, but a token rich in vowels shows one signal only and used to pass for
 * written words wherever its key or route did not name a credential: under a
 * neutral JSON key, in an array, as an object key, in a URL path.
 */

const np = require('../panel.js');

const MARK = np.REDACTION_MARKER;
// Fictional values, assembled at run time so no literal looks like a secret.
// Each shows exactly one texture signal and draws on the alphabet evenly.
const TOKENS = [
  ['gtvjojcg', 'iinjmwyt', 'ucenexpq', 'zumj'].join(''),
  ['arllpijq', 'acpmwejg', 'xokepebn'].join(''),
  ['founymsa', 'opqdegez', 'ioklklef', 'qbyvay'].join(''),
];
// Written words run together: one texture signal at most, and the letters of
// a language, not of the whole alphabet.
const WORD_RUNS = [
  'rechtsschutzversicherungsgesellschaften',
  'donaudampfschifffahrtsgesellschaft',
  'strengthsweaknessesopportunities',
  'webkitrequestanimationframecallback',
  'applicationinsightsconnectionstring',
  'contentsecuritypolicyreportonly',
  'kawasakikukawasakiekimaeeki',
  'uzytkowniknieprawidlowyzamowienie',
  'przeslijplatnoscnazwiskodzisiaj',
  'gebruikerwachtwoordwinkelwagenhoeveelheid',
  'healththumbnailmicrosoft',
  'desktopofflinebillingstream',
  'contosoproductioncontainerregistry',
  'INTERNALSERVERERRORRESPONSE',
  'ACCESSCONTROLALLOWCREDENTIALS',
];
// Route paths in body text: the words between the slashes are not one run.
const ROUTES = [
  '/background/stream/widget/domain/snapshot',
  '/health/group/subscription/dashboard',
  '/upload/archive/video/comment/workflow',
];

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
    startedDateTime: '2026-12-25T03:00:00.000Z',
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

// Deterministic random letters (mulberry32), so the share below is the same
// on every run.
function seededLetters(seed) {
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
    for (let index = 0; index < length; index += 1) text += String.fromCharCode(97 + Math.floor(next() * 26));
    return text;
  };
}

describe('a generated lower-case token that shows one texture signal', () => {
  test.each(TOKENS)('%s is taken for a random token', (token) => {
    expect(np.looksRandomToken(token)).toBe(true);
    expect(np.looksRandomToken(token.toUpperCase())).toBe(true);
    expect(np.redactSecretText('see ' + token + ' for details', 'standard').text).toBe('see ' + MARK + ' for details');
  });

  test.each([
    ['under a neutral JSON key', (token) => ({ ok: true, settings: { meta: token } })],
    ['in a JSON array', (token) => ({ ok: true, tags: ['alpha', token, 'beta'] })],
    ['as a JSON object key', (token) => ({ index: { [token]: { active: true, hits: 3 } } })],
    ['inside a JSON document kept as a string', (token) => ({ payload: JSON.stringify({ kind: 'event', comment: token }) })],
    ['inside a sentence', (token) => ({ log: 'see ' + token + ' for details' })],
  ])('is redacted %s, in the request and in the response', (_label, build) => {
    for (const token of TOKENS) {
      const body = JSON.stringify(build(token));
      const outputs = renderOutputs(buildRequest('https://api.example.test/v1/items', body, body));
      expect(leakingOutputs(outputs, token)).toEqual([]);
      // The rest of the document is still there.
      expect(outputs.requestBody).toContain(MARK);
      expect(outputs.responseBody).toContain(MARK);
    }
  });

  test('is redacted in a URL path, in every output that carries the URL', () => {
    for (const token of TOKENS) {
      for (const url of ['https://api.example.test/r/' + token, 'https://api.example.test/d/' + token + '/raw?version=8']) {
        const outputs = renderOutputs(buildRequest(url, '{}', '{}'));
        expect(leakingOutputs(outputs, token)).toEqual([]);
        expect(outputs.url).toContain(MARK);
      }
    }
  });

  test('random lower-case letters of token length are caught 24 times out of 25', () => {
    const letters = seededLetters(20261225);
    const total = 2000;
    let missed = 0;
    for (let index = 0; index < total; index += 1) {
      if (!np.looksRandomToken(letters(24 + (index % 9)))) missed += 1;
    }
    expect(missed).toBeLessThanOrEqual(total / 25);
  });
});

describe('written words run together', () => {
  test.each(WORD_RUNS)('%s stays readable, in either case', (text) => {
    for (const written of [text, text.toLowerCase(), text.toUpperCase()]) {
      expect(np.looksRandomToken(written)).toBe(false);
      const sentence = 'target ' + written + ' not found';
      expect(np.redactSecretText(sentence, 'standard').text).toBe(sentence);
    }
  });

  test('stay readable as one piece of a name written with separators', () => {
    for (const text of ['my-' + WORD_RUNS[10] + '-prod', WORD_RUNS[11] + '_v2']) {
      expect(np.redactSecretText(text, 'standard').text).toBe(text);
    }
  });

  test.each(ROUTES)('the route %s stays readable in body text', (route) => {
    const sentence = 'route ' + route + ' is not found';
    expect(np.redactSecretText(sentence, 'standard').text).toBe(sentence);
    const body = JSON.stringify({ next: route, message: sentence });
    const outputs = renderOutputs(buildRequest('https://api.example.test/v1/items', '{}', body));
    expect(JSON.parse(outputs.responseBody)).toEqual({ next: route, message: sentence });
  });

  test('stay readable in a JSON body and in a URL path', () => {
    const body = JSON.stringify({ error: { category: WORD_RUNS[10], target: WORD_RUNS[0], tags: [WORD_RUNS[6]] } });
    const url = 'https://api.example.test/docs/' + WORD_RUNS[2];
    const outputs = renderOutputs(buildRequest(url, body, body));
    for (const text of [WORD_RUNS[10], WORD_RUNS[0], WORD_RUNS[6]]) {
      expect(outputs.requestBody).toContain(text);
      expect(outputs.responseBody).toContain(text);
    }
    expect(outputs.url).toContain(WORD_RUNS[2]);
  });

  test('how evenly a run uses the alphabet is weighed from 24 letters on', () => {
    for (const token of TOKENS) expect(np.looksRandomToken(token.slice(0, 24))).toBe(true);
    // One letter short, two of them show one signal and fewer than three
    // pairs of letters that words do not use, so nothing else tells them
    // from a word. The first is caught at 23 by its letter pairs.
    expect(np.looksRandomToken(TOKENS[1].slice(0, 23))).toBe(false);
    expect(np.looksRandomToken(TOKENS[2].slice(0, 23))).toBe(false);
    expect(np.looksRandomToken(TOKENS[0].slice(0, 23))).toBe(true);
  });
});
