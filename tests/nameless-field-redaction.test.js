/**
 * Fields that URLSearchParams files under a name although they carry no name:
 * a bare token in a URL query (?<token>) and a JSON document sent as a form
 * body. Neither may survive in any sanitized output.
 */

const np = require('../panel.js');

const MARK = np.REDACTION_MARKER;
// Fictional values, assembled at run time so no literal looks like a secret.
const PASSWORD = ['Fict', 'ional', 'Pw-7731'].join('');
const TOKEN = ['fict', 'ionalTok3n', 'Q9wE7rT5yU1iO'].join('');
const SHORT_CODE = ['Xk9', 'fQ2'].join('');

const CLIPBOARD_ACTIONS = ['summary', 'markdown', 'url', 'requestBody', 'rawRequest', 'curl', 'fetch', 'powershell'];

function buildRequest(url, body, params) {
  const requestHeaders = [{ name: 'Content-Type', value: 'application/x-www-form-urlencoded' }];
  const postData = { mimeType: 'application/x-www-form-urlencoded', text: body };
  if (params) postData.params = params;
  const row = {
    id: 1,
    method: 'POST',
    url,
    status: 200,
    statusText: 'OK',
    type: '',
    protocol: 'HTTP/1.1',
    size: 0,
    duration: 1,
    requestHeaders,
    responseHeaders: [],
    requestPostData: postData,
    responseContent: '',
  };
  const entry = {
    startedDateTime: '2026-12-24T03:00:00.000Z',
    time: 1,
    request: {
      method: 'POST',
      url,
      httpVersion: 'HTTP/1.1',
      cookies: [],
      headers: requestHeaders,
      // As Chrome records it: a bare field becomes a name with an empty value.
      queryString: Array.from(new URL(url).searchParams.entries(), ([name, value]) => ({ name, value })),
      headersSize: -1,
      bodySize: body.length,
      postData,
    },
    response: {
      status: 200,
      statusText: 'OK',
      httpVersion: 'HTTP/1.1',
      cookies: [],
      headers: [],
      content: { size: 0, mimeType: '', text: '' },
      redirectURL: '',
      headersSize: -1,
      bodySize: 0,
    },
    cache: {},
    timings: { send: 1, wait: 1, receive: 1 },
  };
  return { row, entry };
}

function renderOutputs({ row, entry }) {
  const outputs = { har: JSON.stringify(np.sanitizeHar({ log: { version: '1.2', entries: [entry] } })) };
  for (const action of CLIPBOARD_ACTIONS) {
    outputs[action] = np.buildClipboardPayload(action, row, { mode: 'sanitized', responseBody: '' }).text;
  }
  const csv = np.buildCsvPayload([row]);
  expect(csv.ok).toBe(true);
  outputs.csv = csv.text;
  return outputs;
}

function expectNoOutputContains(outputs, secret) {
  const leaking = Object.keys(outputs).filter((name) =>
    [secret, encodeURIComponent(secret)].some((variant) => outputs[name].includes(variant)),
  );
  expect(leaking).toEqual([]);
}

describe('a JSON document sent as a form body', () => {
  const json = JSON.stringify({ user: 'demo', password: PASSWORD });

  test('redacts the password in the body, cURL, fetch, PowerShell, raw request and HAR', () => {
    const outputs = renderOutputs(buildRequest('https://api.example.test/login', json, [{ name: json, value: '' }]));
    expectNoOutputContains(outputs, PASSWORD);
  });

  test('is sanitized as JSON, keeping the keys and plain values', () => {
    const body = np.sanitizeBody(json, 'application/x-www-form-urlencoded', '', {});
    expect(body.omitted).toBe(false);
    expect(JSON.parse(body.text)).toEqual({ user: 'demo', password: MARK });
  });

  test('redacts a JSON array body and a JSON body with "=" inside a value', () => {
    for (const text of [JSON.stringify([{ password: PASSWORD }]), JSON.stringify({ q: 'a=b', password: PASSWORD })]) {
      expect(np.sanitizeBody(text, 'application/x-www-form-urlencoded', '', {}).text).not.toContain(PASSWORD);
    }
  });

  test('redacts a HAR params entry whose name is the JSON document', () => {
    const sanitized = np.sanitizeRequestPostData(
      { mimeType: 'application/x-www-form-urlencoded', params: [{ name: json, value: '' }] },
      [],
      {},
    );
    expect(JSON.stringify(sanitized.value)).not.toContain(PASSWORD);
  });

  test('redacts a quoted name that carries data even when it has a value', () => {
    const body = np.sanitizeBody('{"password":"' + PASSWORD + '=x', 'application/x-www-form-urlencoded', '', {});
    expect(body.text).not.toContain(PASSWORD);
  });
});

describe('a URL value with no name', () => {
  test.each([
    ['a bare token', '?' + TOKEN + '&page=2'],
    ['a short bare code', '?' + SHORT_CODE],
    ['a bare token after named fields', '?page=2&' + TOKEN],
    ['an empty name', '?=' + TOKEN],
  ])('redacts %s in the URL, cURL, fetch, PowerShell, CSV and HAR', (_label, query) => {
    const outputs = renderOutputs(buildRequest('https://api.example.test/cb' + query, 'a=1'));
    expectNoOutputContains(outputs, query.includes(TOKEN) ? TOKEN : SHORT_CODE);
  });

  test('keeps named fields, diagnostic values and the position of the redacted field', () => {
    const url = np.sanitizeUrl('https://api.example.test/cb?' + TOKEN + '&api-version=2024-01-01&page=2').value;
    expect(url).toBe('https://api.example.test/cb?' + encodeURIComponent(MARK) + '&api-version=2024-01-01&page=2');
  });

  test('keeps the name of a field written with "=" and an empty value', () => {
    expect(np.sanitizeUrl('https://api.example.test/cb?debug=&user=demo').value).toBe(
      'https://api.example.test/cb?debug=' + encodeURIComponent(MARK) + '&user=' + encodeURIComponent(MARK),
    );
  });

  test('reads the HAR queryString against the URL: a bare field loses its name, a named empty one keeps it', () => {
    const url = 'https://api.example.test/cb?debug=&' + SHORT_CODE;
    const har = np.sanitizeHar({
      log: {
        version: '1.2',
        entries: [{
          request: { method: 'GET', url, queryString: [{ name: 'debug', value: '' }, { name: SHORT_CODE, value: '' }] },
          response: {},
        }],
      },
    });
    expect(har.log.entries[0].request.queryString).toEqual([
      { name: 'debug', value: MARK },
      { name: MARK, value: '' },
    ]);
  });

  test('takes every empty-valued HAR query field as bare when the URL cannot be read', () => {
    const har = np.sanitizeHar({
      log: { version: '1.2', entries: [{ request: { url: 'not a url', queryString: [{ name: SHORT_CODE, value: '' }] }, response: {} }] },
    });
    expect(JSON.stringify(har)).not.toContain(SHORT_CODE);
  });

  test('redacts a form field written without "="', () => {
    const body = np.sanitizeBody('user=demo&' + TOKEN, 'application/x-www-form-urlencoded', '', {});
    expect(body.text).toBe('user=' + encodeURIComponent(MARK) + '&' + encodeURIComponent(MARK));
  });
});
