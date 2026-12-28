/**
 * Generated tokens that showed one texture signal only and so passed for
 * written identifiers: lower-case letters with no long run of consonants,
 * a base32 secret that happens to hold fewer than two digits, and a short
 * token in mixed case that switches case a little less often than most.
 * Two more signals tell them apart: letter pairs that written words hardly use,
 * and capitals that do not start a word.
 */

const np = require('../panel.js');

const MARK = np.REDACTION_MARKER;
// Fictional values, assembled at run time so no literal looks like a secret.
const LOWERCASE_TOKENS = [
  ['unuhjtbe', 'bncijnpe', 'bfnnmhhv', 'ao'].join(''),
  ['vybhidtq', 'hrloyfis', 'igjbaugc'].join(''),
  ['tpylouol', 'zlecvsgm', 'lebnheij', 'tal'].join(''),
];
const CAPITAL_TOKENS = [
  ['RDXTEWCB', 'IYEEQQZX'].join(''),
  ['ATKYPCRX', 'EJIIQVQI'].join(''),
  ['CFZIAJX3', 'POXGEWGL'].join(''),
];
const MIXED_CASE_TOKENS = [
  ['PUXYNiHf', 'DihReYPIkaM'].join(''),
  ['PKSuJZrh', 'aBIVBakcoH'].join(''),
  ['EgdpODUm', 'xEFiUDiINh'].join(''),
];
const TOKENS = [...LOWERCASE_TOKENS, ...CAPITAL_TOKENS, ...MIXED_CASE_TOKENS];

// Written identifiers of the same shapes, kept before these signals and kept
// with them. Words run together make a rare pair or two where they meet
// (bj in BACKUPJOBCOMPLETED); three are asked for.
const WRITTEN = [
  // words run together, lower case
  'applicationinsights',
  'kubernetesdashboard',
  'postgresqldatabase',
  'vmwarevcenterserver',
  'basicworkflowchange',
  'indexworkflowdownloadsettings',
  'mozboxsizingborderbox',
  'msflexboxpackjustify',
  'nginxingresscontroller',
  'mysqlconnectionpool',
  'konnichiwasekai',
  'yoroshikuonegaishimasu',
  'benutzereinstellungen',
  'gebruikersvoorkeuren',
  'wszystkiegonajlepszego',
  'zhongguorenminyinhang',
  // capitals with no separator
  'INTERNALSERVERERROR',
  'UNSUPPORTEDMEDIATYPE',
  'HTTPVERSIONNOTSUPPORTED',
  'RESOURCEGROUPNOTFOUND',
  'SIGNATUREDOESNOTMATCH',
  'TASKPREVIEWREDIRECT',
  'WORKFLOWEXECUTIONFAILED',
  'WORKFLOWCOMPLETED',
  'BACKUPJOBCOMPLETED',
  'MAXJOBCOUNTEXCEEDED',
  'PDFPREVIEWUNSUPPORTED',
  'NSGFLOWLOGSENABLED',
  'MITSUBISHIUFJBANK',
  'TURKIYECUMHURIYETI',
  'GESCHWINDIGKEITSBEGRENZUNG',
  'TXNALREADYCOMMITTED',
  'FQDNALREADYREGISTERED',
  'BACKUPJOBALREADYSUBMITTED',
  'XLSXEXPORTALREADYQUEUED',
  'ANALYZERALREADYSUBMITTED',
  'UNITEDKINGDOMBUYERWITHHOLDING',
  'adhocjobalreadysubmitted',
  // capitals that start words, acronyms and version marks
  'NetworkSecurityGroupNotFound',
  'XMLHttpRequestUpload',
  'parseJSONToCSVReport',
  'isHTTPSOnlyCookie',
  'getXAndYCoordinates',
  'OAuthTokenEndpoint',
  'iOSDeviceIdentifier',
  'IPv4AddressRangeCIDR',
  'IPv6OnlyDualStackMode',
  'ELBv2TargetGroupArn',
  'TLSv13CipherSuites',
  'AmazonEC2ContainerRegistryReadOnly',
  'eBayAPIOrderIDv3Sync',
  'getOAuth2PKCEv2TokenURL',
  'ConfigB2BMethodS3AccessType',
  'convertRGBToHSLAndHSV',
  'parseSVGToPNGOrJPG',
  'getXYZFromRGBOrLAB',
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
    startedDateTime: '2026-12-28T03:00:00.000Z',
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

function missedShare(make, lengthOf) {
  const total = 4000;
  let missed = 0;
  for (let index = 0; index < total; index += 1) {
    if (!np.looksRandomToken(make(lengthOf(index)))) missed += 1;
  }
  return missed / total;
}

const LOWER = 'abcdefghijklmnopqrstuvwxyz';
const UPPER = LOWER.toUpperCase();
const DIGITS = '0123456789';

describe('a generated token that shows one of the older texture signals', () => {
  test.each(TOKENS)('%s is taken for a random token', (token) => {
    expect(np.looksRandomToken(token)).toBe(true);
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

  // Missed before these signals, of the same 4,000 each: 104, 159 and 26.
  // Now 79, 141 and 18. No share can reach zero: some random text reads
  // like words.
  test('random lower-case letters of 24 to 32 are missed less than once in 45', () => {
    const share = missedShare(seededCharacters(20261228, LOWER), (index) => 24 + (index % 9));
    expect(share).toBeLessThan(1 / 45);
  });

  test('a random base32 secret of 16 characters is missed less than once in 27', () => {
    const share = missedShare(seededCharacters(20261229, UPPER + '234567'), () => 16);
    expect(share).toBeLessThan(1 / 27);
  });

  test('a random token of 16 to 19 letters and digits is missed less than once in 200', () => {
    const share = missedShare(seededCharacters(20261230, LOWER + UPPER + DIGITS), (index) => 16 + (index % 4));
    expect(share).toBeLessThan(1 / 200);
  });
});

describe('written identifiers of the same shapes', () => {
  test.each(WRITTEN)('%s stays readable', (text) => {
    expect(np.looksRandomToken(text)).toBe(false);
    const sentence = 'target ' + text + ' not found';
    expect(np.redactSecretText(sentence, 'standard').text).toBe(sentence);
  });

  test('stay readable in a JSON body and in a URL path', () => {
    const kept = ['INTERNALSERVERERROR', 'WORKFLOWCOMPLETED', 'vmwarevcenterserver', 'XMLHttpRequestUpload', 'IPv4AddressRangeCIDR'];
    const body = JSON.stringify({ status: kept[1], error: { code: kept[0], target: kept[2], tags: [kept[3], kept[4]] } });
    const url = 'https://api.example.test/docs/applicationinsights/' + kept[1];
    const outputs = renderOutputs(buildRequest(url, body, body));
    for (const text of kept) {
      expect(outputs.requestBody).toContain(text);
      expect(outputs.responseBody).toContain(text);
    }
    expect(outputs.url).toBe(url);
  });

  test('a lone capital or two do not make a camel-case name a token', () => {
    // X and Y: two pieces that are no word. A token in mixed case has three or more.
    expect(np.looksRandomToken('getXAndYCoordinates')).toBe(false);
  });

  test('capitals written with separators are judged piece by piece, as before', () => {
    for (const text of ['RESOURCE_GROUP_NOT_FOUND', 'ERR-WORKFLOW-EXECUTION-FAILED', 'X_MS_JWKS_VPC_SQL_CONFIG']) {
      expect(np.redactSecretText(text, 'standard').text).toBe(text);
    }
  });
});
