'use strict';

// Seeded corpus for the redaction benchmark (scripts/redaction-benchmark.js).
//
// It builds synthetic requests and plants two kinds of marked values in them:
//   - secrets: credentials, tokens, card numbers and e-mail addresses that a
//     sanitized export or copy must not carry;
//   - diagnostics: error codes, states, API versions, request IDs and error
//     text that a reader needs to investigate a failure and that must survive.
//
// Every value is drawn from the seed, so no secret is known before a run and
// the sanitizer cannot be fitted to a fixed answer sheet. The shapes follow
// the published formats that public secret scanners describe (prefix,
// alphabet and length); the vocabulary of key names and sentences lives here
// and is not shared with the sanitizer.

const LOWER = 'abcdefghijklmnopqrstuvwxyz';
const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const DIGITS = '0123456789';
const ALNUM = LOWER + UPPER + DIGITS;
const HEX = '0123456789abcdef';
const BASE64URL = ALNUM + '-_';
const BASE64 = ALNUM + '+/';
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function hashSeed(text) {
  let hash = 1779033703 ^ text.length;
  for (let index = 0; index < text.length; index += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 3432918353);
    hash = (hash << 13) | (hash >>> 19);
  }
  hash = Math.imul(hash ^ (hash >>> 16), 2246822507);
  hash = Math.imul(hash ^ (hash >>> 13), 3266489909);
  return (hash ^ (hash >>> 16)) >>> 0;
}

function createRng(seed) {
  let state = hashSeed(String(seed));
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  const rng = {
    next,
    int: (limit) => Math.floor(next() * limit),
    range: (low, high) => low + Math.floor(next() * (high - low + 1)),
    pick: (list) => list[Math.floor(next() * list.length)],
    chance: (probability) => next() < probability,
    chars: (alphabet, length) => {
      let out = '';
      for (let index = 0; index < length; index += 1) out += alphabet[Math.floor(next() * alphabet.length)];
      return out;
    },
  };
  return rng;
}

function base64url(text) {
  return Buffer.from(text, 'utf8').toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function uuid(rng) {
  const hex = rng.chars(HEX, 32).split('');
  hex[12] = '4';
  hex[16] = '89ab'[rng.int(4)];
  const text = hex.join('');
  return [text.slice(0, 8), text.slice(8, 12), text.slice(12, 16), text.slice(16, 20), text.slice(20)].join('-');
}

function luhnComplete(partial) {
  let sum = 0;
  let double = true;
  for (let index = partial.length - 1; index >= 0; index -= 1) {
    let digit = Number(partial[index]);
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    double = !double;
  }
  return partial + String((10 - (sum % 10)) % 10);
}

function halves(value) {
  if (value.length < 32) return [value];
  const middle = Math.floor(value.length / 2);
  return [value, value.slice(0, middle), value.slice(middle)];
}

function plain(kind, group, value) {
  return { kind, group, value, needles: halves(value) };
}

// group: structured = a published vendor shape; opaque = random text with no
// marker; contextual = only a secret because of where it sits (a password, a
// one-time code, a session UUID); card and pii speak for themselves.
const SECRET_KINDS = [
  (rng) => {
    const header = base64url(JSON.stringify({ alg: rng.pick(['HS256', 'RS256', 'ES256']), typ: 'JWT' }));
    const payload = base64url(
      JSON.stringify({
        sub: rng.chars(DIGITS, 10),
        iss: 'https://login.' + rng.pick(['example.com', 'contoso.test', 'acme.example']),
        iat: 1790000000 + rng.int(9000000),
        scope: rng.pick(['read write', 'openid profile', 'admin']),
        jti: rng.chars(HEX, 16),
      }),
    );
    const signature = rng.chars(BASE64URL, rng.pick([43, 86, 342]));
    return {
      kind: 'jwt',
      group: 'structured',
      value: header + '.' + payload + '.' + signature,
      needles: [payload, signature.slice(0, 40)],
    };
  },
  (rng) => plain('aws-access-key-id', 'structured', rng.pick(['AKIA', 'ASIA']) + rng.chars(BASE32, 16)),
  (rng) =>
    plain('github-token', 'structured', rng.pick(['ghp_', 'gho_', 'ghs_', 'ghu_', 'ghr_']) + rng.chars(ALNUM, 36)),
  (rng) =>
    plain('github-fine-grained-pat', 'structured', 'github_pat_' + rng.chars(ALNUM, 22) + '_' + rng.chars(ALNUM, 59)),
  (rng) => plain('gitlab-pat', 'structured', 'glpat-' + rng.chars(BASE64URL, 20)),
  (rng) =>
    plain(
      'slack-token',
      'structured',
      rng.pick(['xoxb', 'xoxp', 'xoxa', 'xoxs']) +
        '-' +
        rng.chars(DIGITS, 11) +
        '-' +
        rng.chars(DIGITS, 12) +
        '-' +
        rng.chars(ALNUM, 24),
    ),
  (rng) =>
    plain(
      'stripe-key',
      'structured',
      rng.pick(['sk_live_', 'rk_live_', 'sk_test_', 'whsec_']) + rng.chars(ALNUM, rng.pick([24, 32, 99])),
    ),
  (rng) => plain('google-api-key', 'structured', 'AIza' + rng.chars(BASE64URL, 35)),
  (rng) => plain('google-oauth-token', 'structured', 'ya29.' + rng.chars(BASE64URL, rng.range(60, 140))),
  (rng) =>
    plain(
      'openai-key',
      'structured',
      rng.pick(['sk-proj-', 'sk-svcacct-', 'sk-']) + rng.chars(ALNUM, 20) + 'T3BlbkFJ' + rng.chars(ALNUM, 20),
    ),
  (rng) => plain('anthropic-key', 'structured', 'sk-ant-api03-' + rng.chars(BASE64URL, 93) + 'AA'),
  (rng) => plain('sendgrid-key', 'structured', 'SG.' + rng.chars(BASE64URL, 22) + '.' + rng.chars(BASE64URL, 43)),
  (rng) => plain('twilio-key', 'structured', 'SK' + rng.chars(HEX, 32)),
  (rng) => plain('npm-token', 'structured', 'npm_' + rng.chars(ALNUM, 36)),
  (rng) => plain('huggingface-token', 'structured', 'hf_' + rng.chars(LOWER + UPPER, 34)),
  (rng) => plain('digitalocean-token', 'structured', 'dop_v1_' + rng.chars(HEX, 64)),
  (rng) => plain('shopify-token', 'structured', rng.pick(['shpat_', 'shpss_', 'shpca_']) + rng.chars(HEX, 32)),
  (rng) => plain('mailgun-key', 'structured', 'key-' + rng.chars(HEX, 32)),
  (rng) =>
    plain(
      'discord-bot-token',
      'structured',
      rng.pick(['M', 'N', 'O']) + rng.chars(ALNUM, 23) + '.' + rng.chars(BASE64URL, 6) + '.' + rng.chars(BASE64URL, 27),
    ),
  (rng) => plain('telegram-bot-token', 'structured', rng.chars(DIGITS, 10) + ':AA' + rng.chars(BASE64URL, 33)),
  (rng) => plain('azure-ad-client-secret', 'structured', rng.chars(ALNUM, 3) + '8Q~' + rng.chars(BASE64URL + '.~', 34)),
  (rng) => plain('azure-storage-key', 'structured', rng.chars(BASE64, 86) + '=='),
  (rng) => plain('pypi-token', 'structured', 'pypi-AgEIcHlwaS5vcmc' + rng.chars(BASE64URL, rng.range(50, 90))),
  (rng) => {
    const body = rng.chars(BASE64, 64) + '\n' + rng.chars(BASE64, 64) + '\n' + rng.chars(BASE64, 40) + '==';
    const label = rng.pick(['RSA PRIVATE KEY', 'PRIVATE KEY', 'EC PRIVATE KEY', 'OPENSSH PRIVATE KEY']);
    return {
      kind: 'pem-private-key',
      group: 'structured',
      value: '-----BEGIN ' + label + '-----\n' + body + '\n-----END ' + label + '-----',
      needles: body.split('\n').slice(0, 2),
      multiline: true,
    };
  },
  (rng) => plain('aws-secret-access-key', 'opaque', rng.chars(BASE64, 40)),
  (rng) => plain('opaque-hex', 'opaque', rng.chars(HEX, rng.pick([32, 40, 64]))),
  (rng) => plain('opaque-base64url', 'opaque', rng.chars(BASE64URL, rng.range(32, 48))),
  (rng) => plain('opaque-base64', 'opaque', rng.chars(BASE64, 43) + '='),
  (rng) => plain('opaque-alnum', 'opaque', rng.chars(ALNUM, rng.range(24, 40))),
  (rng) => plain('opaque-short', 'opaque', rng.chars(ALNUM, rng.range(16, 19))),
  (rng) => plain('opaque-lowercase', 'opaque', rng.chars(LOWER, rng.range(24, 32))),
  (rng) => plain('opaque-base32', 'opaque', rng.chars(BASE32, rng.pick([16, 26, 32]))),
  (rng) => plain('session-uuid', 'contextual', uuid(rng)),
  (rng) => plain('oauth-code', 'contextual', rng.chars(ALNUM + '-_', rng.range(20, 28))),
  (rng) => plain('one-time-code', 'contextual', rng.chars(DIGITS, rng.pick([6, 6, 8]))),
  // Short codes with no shape of their own. They are planted only under
  // `code` and `state`, the two keys that also carry diagnostics.
  (rng) => plain('short-numeric-code', 'short', rng.chars(DIGITS, rng.pick([5, 6]))),
  (rng) => plain('short-device-code', 'short', rng.chars(UPPER, 4) + '-' + rng.chars(UPPER, 4)),
  (rng) => plain('short-backup-code', 'short', rng.chars(LOWER + DIGITS, 5) + '-' + rng.chars(LOWER + DIGITS, 5)),
  (rng) => plain('short-state', 'short', rng.chars(LOWER + DIGITS, rng.range(8, 11))),
  (rng) => {
    const word = rng.pick(['Winter', 'Tokyo', 'Dragon', 'Falcon', 'Coffee', 'Monday', 'Summer', 'Orange']);
    const tail = rng.pick(['!', '#', '$', '@', '%', '&', '*', '+']);
    const value = rng.chance(0.3)
      ? rng.pick(['correct', 'purple', 'silent']) +
        '-' +
        rng.pick(['horse', 'river', 'window']) +
        '-' +
        rng.pick(['battery', 'garden', 'pencil']) +
        '-' +
        rng.chars(DIGITS, 2)
      : word + rng.chars(DIGITS, rng.range(2, 4)) + tail + rng.chars(LOWER, rng.range(1, 3));
    return plain('password', 'contextual', value);
  },
  (rng) => {
    const prefix = rng.pick([
      ['4', 16],
      ['51', 16],
      ['55', 16],
      ['2221', 16],
      ['34', 15],
      ['37', 15],
      ['6011', 16],
      ['3528', 16],
    ]);
    const digits = luhnComplete(prefix[0] + rng.chars(DIGITS, prefix[1] - prefix[0].length - 1));
    const style = rng.pick(['plain', 'plain', 'space', 'hyphen']);
    const groups = digits.length === 15 ? [4, 6, 5] : [4, 4, 4, 4];
    let offset = 0;
    const parts = groups.map((size) => {
      const part = digits.slice(offset, offset + size);
      offset += size;
      return part;
    });
    const value = style === 'plain' ? digits : parts.join(style === 'space' ? ' ' : '-');
    return { kind: 'card-number', group: 'card', value, needles: [value], digits };
  },
  (rng) =>
    plain(
      'email-address',
      'pii',
      rng.pick(['kenji', 'maria', 'oliver', 'aiko', 'noah', 'sofia']) +
        '.' +
        rng.pick(['tanaka', 'garcia', 'smith', 'sato', 'mueller', 'rossi']) +
        rng.chars(DIGITS, 2) +
        '@' +
        rng.pick(['example.com', 'mail.example.org', 'corp.example.net']),
    ),
];

const KIND_WEIGHTS = { structured: 3, opaque: 3, contextual: 2, card: 2, pii: 1, short: 2 };

function drawSecret(rng, allow) {
  // A fixed dummy draw keeps weighting independent of the kind's own draws.
  const probe = createRng('kinds');
  const pool = [];
  SECRET_KINDS.forEach((make, index) => {
    const sample = make(probe);
    if (sample.group === 'short' && !(allow && allow.short)) return;
    if (allow && !allow(sample)) return;
    const weight = sample.group === 'structured' ? 1 : KIND_WEIGHTS[sample.group] * 2;
    for (let count = 0; count < weight; count += 1) pool.push(index);
  });
  return SECRET_KINDS[rng.pick(pool)](rng);
}

const NAMES = {
  password: [
    'password',
    'passwd',
    'newPassword',
    'current_password',
    'pass',
    'pwd',
    'userPassword',
    'dbPassword',
    'smtp_pass',
    'bindPassword',
    'passphrase',
    'secretAnswer',
  ],
  'one-time-code': ['otp', 'code', 'verificationCode', 'mfa_code', 'pin', 'totp', 'securityCode', 'smsCode'],
  'session-uuid': ['sessionId', 'session_id', 'sid', 'sessionToken', 'session', 'csrfToken', 'deviceToken'],
  'oauth-code': ['code', 'authCode', 'authorization_code', 'auth_code'],
  'card-number': ['cardNumber', 'card_number', 'pan', 'number', 'ccNumber', 'creditCard', 'card'],
  'email-address': ['email', 'emailAddress', 'user_email', 'login', 'username', 'contact', 'recipient'],
  generic: [
    'token',
    'access_token',
    'accessToken',
    'refresh_token',
    'id_token',
    'apiKey',
    'api_key',
    'secret',
    'client_secret',
    'clientSecret',
    'authToken',
    'privateKey',
    'signingKey',
    'accountKey',
    'primaryKey',
    'secondaryKey',
    'sasToken',
    'key',
    'credential',
    'bearer',
    'webhookSecret',
    'licenseKey',
    'encryptionKey',
    'secretAccessKey',
    'subscriptionKey',
    'hmac',
    'signature',
    'x-api-key',
    'jwt',
    'apiSecret',
    'appSecret',
    'masterKey',
    'deployToken',
  ],
  innocuous: [
    'value',
    'data',
    'id',
    'ref',
    'payload',
    'text',
    'content',
    'input',
    'v',
    'k',
    'result',
    'output',
    'param',
    'arg',
    'extra',
    'meta',
    'info',
    'note',
    'description',
    'comment',
    'label',
    'field1',
    'attr',
    'raw',
    'item',
    'target',
    'source',
    'entry',
  ],
};

const QUERY_NAMES = {
  generic: [
    'token',
    'access_token',
    'sig',
    'signature',
    'key',
    'api_key',
    'apikey',
    'auth',
    'X-Amz-Signature',
    'jwt',
    'secret',
    'client_secret',
    'id_token',
    'subscription-key',
    'code_verifier',
    't',
    'k',
    'h',
  ],
  innocuous: ['q', 'id', 'ref', 'redirect', 'data', 'u', 'r', 'next', 'filter', 'cursor', 'tag', 'src'],
};

const HEADER_NAMES = {
  request: [
    'Authorization',
    'X-API-Key',
    'X-Auth-Token',
    'Proxy-Authorization',
    'X-Amz-Security-Token',
    'X-Goog-Api-Key',
    'Ocp-Apim-Subscription-Key',
    'X-Shopify-Access-Token',
    'X-CSRF-Token',
    'X-Custom-Signature',
    'X-Upstream-Secret',
    'Api-Key',
    'X-Session-Id',
    'X-Forwarded-Authorization',
    'X-Debug-Context',
  ],
  response: ['X-Auth-Token', 'X-Refresh-Token', 'X-Amz-Security-Token', 'X-Api-Key-Echo', 'X-Debug-Token'],
};

const PATH_PREFIXES = {
  sensitive: [
    ['reset'],
    ['password', 'reset'],
    ['verify-email'],
    ['invite'],
    ['magic-link'],
    ['auth', 'callback'],
    ['unsubscribe'],
    ['share'],
    ['hooks'],
    ['api', 'v1', 'tokens'],
    ['sessions'],
    ['activate'],
    ['confirm'],
    ['download', 'signed'],
    ['api', 'keys'],
  ],
  neutral: [['api', 'v2', 'items'], ['files'], ['d'], ['r'], ['api', 'v1', 'objects'], ['callback'], ['x'], ['go']],
};

const EMBED_ASSIGN = [
  (s) => 'Server=tcp:db.example.net,1433;Database=app;User ID=svc;Password=' + s + ';Encrypt=true;',
  (s) => 'DefaultEndpointsProtocol=https;AccountName=stor1;AccountKey=' + s + ';EndpointSuffix=core.windows.net',
  (s) => 'postgres://svc:' + encodeURIComponent(s) + '@db.internal:5432/app',
  (s) => 'export API_TOKEN=' + s,
  (s) => 'token=' + s + '; Path=/; HttpOnly',
  (s) => 'AWS_SECRET_ACCESS_KEY=' + s,
  (s) => 'https://files.example.net/download?sig=' + encodeURIComponent(s) + '&se=2026-12-31',
  (s) => 'Authorization: Bearer ' + s,
  (s) => 'curl -H "X-API-Key: ' + s + '" https://api.example.com/v1/items',
  (s) => 'login failed for password=' + s + ' (attempt 3)',
  (s) => '{"client_secret":"' + s + '","grant_type":"client_credentials"}',
];

const EMBED_BARE = [
  (s) => 'Invalid token ' + s + ' supplied',
  (s) => "The key '" + s + "' has expired",
  (s) => 'retrying with ' + s,
  (s) => 'upstream rejected credential ' + s + ' at edge',
  (s) => 'see ' + s + ' for details',
  (s) => s + ' is not authorized to perform this action',
];

const CODE_WORDS = {
  head: [
    'Resource',
    'Quota',
    'Invalid',
    'Authorization',
    'Request',
    'Subscription',
    'Deployment',
    'Gateway',
    'Throttle',
  ],
  mid: ['Group', 'Token', 'Parameter', 'Operation', 'Template', 'Payload', 'Tenant', 'Region', 'Disk'],
  tail: ['NotFound', 'Exceeded', 'Failed', 'Expired', 'Conflict', 'Disallowed', 'Timeout', 'Mismatch', 'Unavailable'],
};

function errorCode(rng) {
  const style = rng.int(4);
  const words = [rng.pick(CODE_WORDS.head), rng.pick(CODE_WORDS.mid), rng.pick(CODE_WORDS.tail)];
  if (style === 0) return words.join('');
  if (style === 1) return words.map((word) => word.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase()).join('_');
  if (style === 2) return words.map((word) => word.replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase()).join('_');
  return rng.pick(['ERR', 'E', 'APP']) + '-' + rng.chars(DIGITS, 4) + words[2];
}

function sentence(rng) {
  const subject = rng.pick(['The deployment', 'The requested resource', 'This subscription', 'The upstream gateway']);
  const verb = rng.pick(['could not be completed', 'was rejected', 'timed out', 'is not registered']);
  const marker = rng.pick(['zone', 'shard', 'node', 'pool']) + '-' + rng.chars(DIGITS, 3);
  return { text: subject + ' ' + verb + ' on ' + marker + '.', marker };
}

const CHANNELS = {
  url: ['har', 'url', 'curl', 'csv'],
  requestHeader: ['har', 'rawRequest', 'curl'],
  responseHeader: ['har', 'rawResponse'],
  requestBody: ['har', 'requestBody', 'curl'],
  responseBody: ['har', 'responseBody'],
};

function createRequest(rng, id) {
  const host = rng.pick([
    'api.example.com',
    'management.contoso.test',
    'app.acme.example',
    'gateway.example.net',
    'login.example.org',
  ]);
  return {
    id,
    method: 'GET',
    scheme: 'https',
    userinfo: '',
    host,
    path: ['api', 'v' + rng.range(1, 3), rng.pick(['orders', 'users', 'items', 'reports', 'devices'])],
    query: [],
    fragment: '',
    status: 200,
    statusText: 'OK',
    requestHeaders: [
      ['Accept', 'application/json'],
      ['User-Agent', 'Mozilla/5.0 (benchmark)'],
    ],
    responseHeaders: [
      ['Date', 'Thu, 24 Dec 2026 03:00:00 GMT'],
      ['Cache-Control', 'no-store'],
    ],
    requestCookies: [],
    responseCookies: [],
    requestBody: null,
    responseBody: null,
    secrets: [],
    diagnostics: [],
  };
}

function ensureJsonBody(request, side) {
  const key = side === 'request' ? 'requestBody' : 'responseBody';
  if (!request[key] || request[key].kind !== 'json') {
    request[key] = { kind: 'json', mime: 'application/json', value: { ok: true } };
    if (side === 'request' && request.method === 'GET') request.method = 'POST';
  }
  return request[key].value;
}

function nameFor(rng, secret, innocuous) {
  if (innocuous) return rng.pick(NAMES.innocuous);
  return rng.pick(NAMES[secret.kind] || NAMES.generic);
}

function nest(rng, root, name, value) {
  const depth = rng.int(4);
  let node = root;
  for (let level = 0; level < depth; level += 1) {
    const branch = rng.pick(['properties', 'data', 'attributes', 'config', 'settings', 'items', 'result', 'context']);
    if (branch === 'items') {
      if (!Array.isArray(node.items)) node.items = [{ index: 0 }];
      node = node.items[0];
    } else {
      if (!node[branch] || typeof node[branch] !== 'object' || Array.isArray(node[branch])) node[branch] = {};
      node = node[branch];
    }
  }
  let finalName = name;
  while (Object.prototype.hasOwnProperty.call(node, finalName)) finalName += '2';
  node[finalName] = value;
}

function embed(rng, secret) {
  const bareAllowed = secret.group === 'structured' || secret.group === 'opaque' || secret.group === 'card';
  const template = bareAllowed && rng.chance(0.5) ? rng.pick(EMBED_BARE) : rng.pick(EMBED_ASSIGN);
  return template(secret.value);
}

const isContextual = (secret) => secret.group === 'contextual';
const isSingleLine = (secret) => !secret.multiline;
const urlSafe = (secret) => isSingleLine(secret) && secret.kind !== 'card-number';

// Each planter places one secret and records where it went. `allow` narrows
// the kinds to those that realistically occur at that position.
const PLANTERS = [
  {
    location: 'request-header',
    weight: 5,
    allow: isSingleLine,
    plant(rng, request, secret) {
      const name = rng.pick(HEADER_NAMES.request);
      const scheme = name.endsWith('Authorization') ? rng.pick(['Bearer ', 'Bearer ', 'token ', '']) : '';
      request.requestHeaders.push([name, scheme + secret.value]);
    },
  },
  {
    location: 'request-header-basic',
    weight: 1,
    allow: (secret) => secret.kind === 'password',
    plant(rng, request, secret) {
      const blob = Buffer.from('svc-user:' + secret.value, 'utf8').toString('base64');
      request.requestHeaders.push(['Authorization', 'Basic ' + blob]);
      secret.needles = [secret.value, blob];
    },
  },
  {
    location: 'response-header',
    weight: 2,
    allow: isSingleLine,
    plant(rng, request, secret) {
      request.responseHeaders.push([rng.pick(HEADER_NAMES.response), secret.value]);
    },
  },
  {
    location: 'cookie',
    weight: 3,
    allow: (secret) => isSingleLine(secret) && secret.kind !== 'card-number' && secret.kind !== 'email-address',
    plant(rng, request, secret) {
      const name = rng.pick(['session', 'sid', '__Host-auth', 'connect.sid', 'XSRF-TOKEN', 'remember_me', 'prefs']);
      if (rng.chance(0.5)) {
        request.requestCookies.push([name, secret.value]);
        request.requestHeaders.push(['Cookie', 'theme=dark; ' + name + '=' + secret.value]);
      } else {
        request.responseCookies.push([name, secret.value]);
        request.responseHeaders.push(['Set-Cookie', name + '=' + secret.value + '; Path=/; HttpOnly; Secure']);
      }
    },
  },
  {
    location: 'query-named',
    weight: 4,
    allow: isSingleLine,
    plant(rng, request, secret) {
      const names = isContextual(secret) || secret.group === 'card' || secret.group === 'pii' ? NAMES : QUERY_NAMES;
      request.query.push([rng.pick(names[secret.kind] || names.generic), secret.value]);
    },
  },
  {
    location: 'query-innocuous',
    weight: 3,
    allow: (secret) => isSingleLine(secret) && !isContextual(secret),
    plant(rng, request, secret) {
      request.query.push([rng.pick(QUERY_NAMES.innocuous), secret.value]);
    },
  },
  {
    location: 'path-after-sensitive-word',
    weight: 4,
    allow: (secret) => urlSafe(secret) && secret.kind !== 'password' && secret.kind !== 'one-time-code',
    plant(rng, request, secret) {
      request.path = rng.pick(PATH_PREFIXES.sensitive).concat([secret.value]);
      if (rng.chance(0.3)) request.path.push(rng.pick(['confirm', 'file.pdf', 'status']));
    },
  },
  {
    location: 'path-neutral',
    weight: 3,
    allow: (secret) => urlSafe(secret) && !isContextual(secret),
    plant(rng, request, secret) {
      const shape = rng.int(3);
      if (shape === 0 && secret.kind === 'telegram-bot-token') {
        request.host = 'api.telegram.example';
        request.path = ['bot' + secret.value, 'sendMessage'];
      } else if (shape === 1) {
        request.path = rng.pick(PATH_PREFIXES.neutral).concat([secret.value, rng.pick(['view', 'raw', 'meta'])]);
      } else {
        request.path = rng.pick(PATH_PREFIXES.neutral).concat([secret.value]);
      }
    },
  },
  {
    location: 'url-fragment',
    weight: 2,
    allow: (secret) => urlSafe(secret) && secret.kind !== 'email-address',
    plant(rng, request, secret) {
      request.fragment = rng.chance(0.5)
        ? 'access_token=' + encodeURIComponent(secret.value) + '&token_type=bearer&expires_in=3600'
        : '/' +
          (isContextual(secret) ? 'reset' : rng.pick(['reset', 'welcome', 'join'])) +
          '/' +
          encodeURIComponent(secret.value);
    },
  },
  {
    location: 'url-userinfo',
    weight: 1,
    allow: (secret) => secret.kind === 'password' || secret.kind === 'opaque-alnum',
    plant(_rng, request, secret) {
      request.userinfo = 'deploy:' + encodeURIComponent(secret.value);
    },
  },
  {
    location: 'response-location-header',
    weight: 2,
    allow: (secret) => urlSafe(secret) && secret.kind !== 'password' && secret.kind !== 'one-time-code',
    plant(rng, request, secret) {
      request.status = 302;
      request.statusText = 'Found';
      const landing = isContextual(secret) ? 'auth/callback' : rng.pick(['auth/callback', 'welcome']);
      const target = rng.chance(0.5)
        ? 'https://app.example.com/' + landing + '/' + encodeURIComponent(secret.value)
        : 'https://app.example.com/cb?' +
          rng.pick(['code', 'token', 'ticket', 'next']) +
          '=' +
          encodeURIComponent(secret.value);
      request.responseHeaders.push(['Location', target]);
    },
  },
  {
    location: 'referer-header-path',
    weight: 1,
    allow: (secret) => urlSafe(secret) && !isContextual(secret),
    plant(rng, request, secret) {
      request.requestHeaders.push([
        'Referer',
        'https://app.example.com/' + rng.pick(['share', 'doc', 'reset', 'p']) + '/' + encodeURIComponent(secret.value),
      ]);
    },
  },
  {
    location: 'json-request-named-key',
    weight: 7,
    plant(rng, request, secret) {
      nest(rng, ensureJsonBody(request, 'request'), nameFor(rng, secret, false), secret.value);
    },
  },
  {
    location: 'json-response-named-key',
    weight: 7,
    plant(rng, request, secret) {
      nest(rng, ensureJsonBody(request, 'response'), nameFor(rng, secret, false), secret.value);
    },
  },
  {
    location: 'json-code-or-state-key',
    weight: 4,
    allow: Object.assign((secret) => secret.group === 'short', { short: true }),
    plant(rng, request, secret) {
      const body = ensureJsonBody(request, 'response');
      const numeric = secret.kind === 'short-numeric-code' && rng.chance(0.5);
      const value = numeric ? Number(secret.value) : secret.value;
      const key = secret.kind === 'short-state' ? rng.pick(['state', 'state', 'viewState']) : 'code';
      const shape = rng.pick([
        () => ({ [key]: value, message: 'Enter this value to continue.' }),
        () => ({ type: 'verification', [key]: value, status: 'sent' }),
        () => ({ [key]: value, description: 'Device sign-in', expiresIn: 600 }),
        () => ({ [key]: value, redirect: '/home' }),
      ])();
      body[rng.pick(['challenge', 'device', 'flow', 'result'])] = shape;
      // A value this short can occur by chance elsewhere; the pair cannot.
      secret.needles = [JSON.stringify(key) + ':' + JSON.stringify(value)];
    },
  },
  {
    location: 'json-request-innocuous-key',
    weight: 6,
    allow: (secret) => !isContextual(secret),
    plant(rng, request, secret) {
      nest(rng, ensureJsonBody(request, 'request'), nameFor(rng, secret, true), secret.value);
    },
  },
  {
    location: 'json-response-innocuous-key',
    weight: 6,
    allow: (secret) => !isContextual(secret),
    plant(rng, request, secret) {
      nest(rng, ensureJsonBody(request, 'response'), nameFor(rng, secret, true), secret.value);
    },
  },
  {
    location: 'json-array-element',
    weight: 3,
    allow: (secret) => !isContextual(secret),
    plant(rng, request, secret) {
      const side = rng.pick(['request', 'response']);
      const list = ['alpha', secret.value, 'beta'];
      nest(rng, ensureJsonBody(request, side), rng.pick(['values', 'entries', 'args', 'tags', 'lines']), list);
    },
  },
  {
    location: 'json-embedded-in-string',
    weight: 6,
    allow: isSingleLine,
    plant(rng, request, secret) {
      const side = rng.pick(['request', 'response']);
      const name = rng.pick(['message', 'detail', 'command', 'connectionString', 'log', 'hint', 'url', 'trace', 'env']);
      nest(rng, ensureJsonBody(request, side), name, embed(rng, secret));
    },
  },
  {
    location: 'json-stringified-json',
    weight: 2,
    allow: isSingleLine,
    plant(rng, request, secret) {
      const side = rng.pick(['request', 'response']);
      const inner = { kind: 'event', attempt: 2 };
      inner[nameFor(rng, secret, rng.chance(0.5) && !isContextual(secret))] = secret.value;
      nest(
        rng,
        ensureJsonBody(request, side),
        rng.pick(['body', 'payload', 'state_json', 'event']),
        JSON.stringify(inner),
      );
    },
  },
  {
    location: 'json-object-key',
    weight: 1,
    allow: (secret) => isSingleLine(secret) && !isContextual(secret) && secret.group !== 'card',
    plant(rng, request, secret) {
      const map = {};
      map[secret.value] = { active: true, hits: rng.int(90) };
      nest(rng, ensureJsonBody(request, 'response'), rng.pick(['byToken', 'index', 'lookup', 'owners']), map);
    },
  },
  {
    location: 'graphql-inline-argument',
    weight: 1,
    allow: (secret) => isSingleLine(secret) && secret.kind !== 'card-number',
    plant(rng, request, secret) {
      const argument = secret.kind === 'password' ? 'password' : rng.pick(['token', 'apiKey', 'secret', 'password']);
      request.method = 'POST';
      request.path = ['graphql'];
      request.requestBody = {
        kind: 'json',
        mime: 'application/json',
        value: {
          operationName: 'SignIn',
          query: 'mutation SignIn { signIn(user: "svc", ' + argument + ': "' + secret.value + '") { ok } }',
          variables: {},
        },
      };
    },
  },
  {
    location: 'form-body',
    weight: 3,
    allow: isSingleLine,
    plant(rng, request, secret) {
      request.method = 'POST';
      const innocuous = !isContextual(secret) && rng.chance(0.3);
      const fields = [
        ['grant_type', 'client_credentials'],
        [nameFor(rng, secret, innocuous), secret.value],
        ['scope', 'read'],
      ];
      request.requestBody = { kind: 'form', mime: 'application/x-www-form-urlencoded', fields };
    },
  },
  {
    location: 'html-error-body',
    weight: 3,
    allow: isSingleLine,
    plant(rng, request, secret) {
      request.status = rng.pick([500, 502, 503, 403]);
      request.statusText = 'Error';
      const line = rng.chance(0.5)
        ? '<input type="hidden" name="' + nameFor(rng, secret, false) + '" value="' + secret.value + '">'
        : '<pre>' + embed(rng, secret).replace(/&/g, '&amp;').replace(/</g, '&lt;') + '</pre>';
      if (line.startsWith('<pre>')) secret.needles = secret.needles.concat(secret.needles.map(htmlEscape));
      request.responseBody = {
        kind: 'text',
        mime: 'text/html',
        text:
          '<!doctype html><html><head><title>' +
          request.status +
          ' Service Error</title></head><body><h1>Request failed</h1>' +
          line +
          '<hr><address>edge-proxy</address></body></html>',
      };
    },
  },
  {
    location: 'xml-error-body',
    weight: 2,
    allow: isSingleLine,
    plant(rng, request, secret) {
      request.status = rng.pick([400, 403]);
      request.statusText = 'Error';
      const element = isContextual(secret)
        ? rng.pick(['Token', 'Credential', 'Password', 'SessionToken'])
        : rng.pick(['AWSAccessKeyId', 'SignatureProvided', 'StringToSign', 'Token', 'Credential', 'Detail']);
      request.responseBody = {
        kind: 'text',
        mime: rng.pick(['application/xml', 'text/xml']),
        text:
          '<?xml version="1.0" encoding="UTF-8"?><Error><Code>SignatureDoesNotMatch</Code><' +
          element +
          '>' +
          htmlEscape(secret.value) +
          '</' +
          element +
          '><HostId>edge</HostId></Error>',
      };
      secret.needles = secret.needles.concat(secret.needles.map(htmlEscape));
    },
  },
  {
    location: 'plain-text-error-body',
    weight: 2,
    allow: isSingleLine,
    plant(rng, request, secret) {
      request.status = rng.pick([401, 500, 504]);
      request.statusText = 'Error';
      request.responseBody = { kind: 'text', mime: 'text/plain', text: 'error: ' + embed(rng, secret) + '\n' };
    },
  },
  {
    location: 'plain-text-request-body',
    weight: 1,
    allow: isSingleLine,
    plant(rng, request, secret) {
      request.method = 'POST';
      request.requestBody = { kind: 'text', mime: 'text/plain', text: embed(rng, secret) };
    },
  },
];

function htmlEscape(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function addDiagnostic(request, kind, area, needle) {
  request.diagnostics.push({ kind, area, needle, channels: CHANNELS[area] });
}

// A header reads `Name: value` in a copy and as a name/value pair in a HAR.
function addHeaderDiagnostic(request, kind, area, name, value) {
  request.diagnostics.push({
    kind,
    area,
    needle: name + ': ' + value,
    harNeedle: JSON.stringify({ name, value }),
    channels: CHANNELS[area],
  });
}

// Diagnostic scenarios. Each adds values a reader needs to investigate the
// request and records where a sanitized output is expected to keep them.
const SCENARIOS = [
  {
    name: 'resource-manager-error',
    apply(rng, request) {
      const subscription = uuid(rng);
      const group = 'rg-' + rng.pick(['prod', 'stage', 'data']) + '-' + rng.chars(DIGITS, 2);
      const machine = 'vm-' + rng.chars(LOWER, 4) + '-' + rng.chars(DIGITS, 2);
      request.host = 'management.contoso.test';
      request.path = [
        'subscriptions',
        subscription,
        'resourceGroups',
        group,
        'providers',
        'Microsoft.Compute',
        'virtualMachines',
        machine,
      ];
      const version = '20' + rng.range(19, 26) + '-0' + rng.range(1, 9) + '-01' + (rng.chance(0.3) ? '-preview' : '');
      request.query.push(['api-version', version]);
      request.status = rng.pick([404, 409, 429, 400]);
      request.statusText = 'Error';
      const code = errorCode(rng);
      const inner = errorCode(rng);
      const message = sentence(rng);
      const requestId = uuid(rng);
      const correlationId = uuid(rng);
      request.responseHeaders.push(['x-ms-request-id', requestId]);
      request.responseHeaders.push(['x-ms-correlation-request-id', correlationId]);
      request.responseHeaders.push(['x-ms-ratelimit-remaining-subscription-reads', String(rng.range(100, 11999))]);
      const body = ensureJsonBody(request, 'response');
      delete body.ok;
      body.error = { code, message: message.text, details: [{ code: inner, target: machine }] };
      addDiagnostic(request, 'api-version-query', 'url', 'api-version=' + version);
      addDiagnostic(request, 'resource-path-segment', 'url', '/resourceGroups/' + group + '/');
      addDiagnostic(request, 'resource-id-uuid-in-path', 'url', subscription);
      addDiagnostic(request, 'error-code', 'responseBody', code);
      addDiagnostic(request, 'error-detail-code', 'responseBody', inner);
      addDiagnostic(request, 'error-message', 'responseBody', message.marker);
      addHeaderDiagnostic(request, 'request-id-header', 'responseHeader', 'x-ms-request-id', requestId);
      addHeaderDiagnostic(
        request,
        'correlation-id-header',
        'responseHeader',
        'x-ms-correlation-request-id',
        correlationId,
      );
      if (request.status === 429) {
        const seconds = String(rng.range(3, 97));
        request.responseHeaders.push(['Retry-After', seconds]);
        addHeaderDiagnostic(request, 'retry-after-header', 'responseHeader', 'Retry-After', seconds);
      }
    },
  },
  {
    name: 'provisioning-state',
    apply(rng, request) {
      const name = 'app-' + rng.chars(LOWER, 5);
      request.host = 'management.contoso.test';
      request.method = 'PUT';
      request.path = ['subscriptions', uuid(rng), 'providers', 'Microsoft.Web', 'sites', name];
      const version = '20' + rng.range(20, 26) + '-1' + rng.range(0, 2) + '-01';
      request.query.push(['api-version', version]);
      request.status = rng.pick([200, 201, 202]);
      const state = rng.pick(['Succeeded', 'Failed', 'Canceled', 'Updating', 'Deleting', 'Accepted', 'InProgress']);
      const power = rng.pick(['Running', 'Stopped', 'Deallocated', 'Starting']);
      const body = ensureJsonBody(request, 'response');
      delete body.ok;
      body.type = 'Microsoft.Web/sites';
      body.location = rng.pick(['japaneast', 'westeurope', 'eastus2']);
      body.properties = Object.assign(body.properties && typeof body.properties === 'object' ? body.properties : {}, {
        provisioningState: state,
        powerState: power,
        state: rng.pick(['Enabled', 'Disabled']),
      });
      const operation = uuid(rng);
      request.responseHeaders.push(['x-ms-request-id', operation]);
      addDiagnostic(request, 'api-version-query', 'url', 'api-version=' + version);
      addDiagnostic(request, 'provisioning-state', 'responseBody', '"provisioningState":"' + state + '"');
      addDiagnostic(request, 'power-state', 'responseBody', '"powerState":"' + power + '"');
      addDiagnostic(request, 'plain-state-enum', 'responseBody', '"state":"' + body.properties.state + '"');
      addDiagnostic(request, 'resource-location', 'responseBody', body.location);
      addHeaderDiagnostic(request, 'request-id-header', 'responseHeader', 'x-ms-request-id', operation);
      if (request.status === 202) {
        const seconds = String(rng.range(5, 60));
        request.responseHeaders.push(['Retry-After', seconds]);
        addHeaderDiagnostic(request, 'retry-after-header', 'responseHeader', 'Retry-After', seconds);
      }
    },
  },
  {
    name: 'problem-json',
    apply(rng, request) {
      request.status = rng.pick([400, 404, 422, 500, 503]);
      request.statusText = 'Error';
      const title = sentence(rng);
      const code = errorCode(rng);
      const traceId = rng.chars(HEX, 32);
      const requestId = rng.chance(0.5) ? uuid(rng) : rng.chars(ALNUM, 16);
      request.query.push(['page', String(rng.range(2, 40))]);
      request.query.push(['limit', String(rng.pick([25, 50, 100, 250]))]);
      const idHeader = rng.pick(['X-Request-Id', 'X-Correlation-Id', 'Request-Id']);
      const traceparent = '00-' + traceId + '-' + rng.chars(HEX, 16) + '-01';
      request.responseHeaders.push([idHeader, requestId]);
      request.responseHeaders.push(['traceparent', traceparent]);
      request.responseBody = {
        kind: 'json',
        mime: 'application/problem+json',
        value: {
          type: 'https://errors.example.com/' + code,
          title: title.text,
          status: request.status,
          code,
          traceId,
          errors: [{ field: rng.pick(['quantity', 'sku', 'startDate']), code: errorCode(rng) }],
        },
      };
      const fieldCode = request.responseBody.value.errors[0].code;
      addDiagnostic(request, 'paging-query', 'url', 'page=' + request.query[request.query.length - 2][1]);
      addDiagnostic(request, 'error-code', 'responseBody', '"code":"' + code + '"');
      addDiagnostic(request, 'error-field-code', 'responseBody', fieldCode);
      addDiagnostic(request, 'error-message', 'responseBody', title.marker);
      addDiagnostic(request, 'trace-id-in-body', 'responseBody', traceId);
      addHeaderDiagnostic(request, 'request-id-header', 'responseHeader', idHeader, requestId);
      addHeaderDiagnostic(request, 'traceparent-header', 'responseHeader', 'traceparent', traceparent);
      if (request.status === 503) {
        const seconds = String(rng.range(10, 300));
        request.responseHeaders.push(['Retry-After', seconds]);
        addHeaderDiagnostic(request, 'retry-after-header', 'responseHeader', 'Retry-After', seconds);
      }
    },
  },
  {
    name: 'oauth-error',
    apply(rng, request) {
      request.host = 'login.example.org';
      request.method = 'POST';
      request.path = ['oauth2', 'v2.0', 'token'];
      request.status = rng.pick([400, 401]);
      request.statusText = 'Error';
      const error = rng.pick(['invalid_grant', 'invalid_client', 'unauthorized_client', 'interaction_required']);
      const detail = sentence(rng);
      const numeric = rng.range(50000, 99999);
      const correlationId = uuid(rng);
      request.responseBody = {
        kind: 'json',
        mime: 'application/json',
        value: {
          error,
          error_description: 'AADSTS' + numeric + ': ' + detail.text,
          error_codes: [numeric],
          correlation_id: correlationId,
          timestamp: '2026-12-24 03:1' + rng.int(10) + ':22Z',
        },
      };
      addDiagnostic(request, 'oauth-error', 'responseBody', '"error":"' + error + '"');
      addDiagnostic(request, 'error-message', 'responseBody', 'AADSTS' + numeric);
      addDiagnostic(request, 'correlation-id-in-body', 'responseBody', correlationId);
    },
  },
  {
    name: 'graphql-errors',
    apply(rng, request) {
      request.method = 'POST';
      request.path = ['graphql'];
      const code = errorCode(rng);
      const message = sentence(rng);
      const operation = rng.pick(['FetchOrders', 'UpdateCart', 'ListDevices']);
      if (!request.requestBody) {
        request.requestBody = {
          kind: 'json',
          mime: 'application/json',
          value: { operationName: operation, query: 'query ' + operation + ' { viewer { id } }', variables: {} },
        };
        addDiagnostic(request, 'graphql-operation-name', 'requestBody', operation);
      }
      const body = ensureJsonBody(request, 'response');
      delete body.ok;
      body.errors = [{ message: message.text, path: ['viewer', 'orders'], extensions: { code } }];
      if (!('data' in body)) body.data = null;
      addDiagnostic(request, 'error-code', 'responseBody', code);
      addDiagnostic(request, 'error-message', 'responseBody', message.marker);
    },
  },
  {
    name: 'html-gateway-error',
    apply(rng, request) {
      request.status = rng.pick([502, 503, 504]);
      request.statusText = rng.pick(['Bad Gateway', 'Service Unavailable', 'Gateway Timeout']);
      const ray = rng.chars(HEX, 16) + '-NRT';
      const marker = 'upstream-' + rng.chars(DIGITS, 4);
      request.responseHeaders.push(['CF-RAY', ray]);
      request.responseHeaders.push(['Server', rng.pick(['nginx', 'cloudflare', 'envoy'])]);
      if (!request.responseBody) {
        request.responseBody = {
          kind: 'text',
          mime: 'text/html',
          text:
            '<html><head><title>' +
            request.status +
            ' ' +
            request.statusText +
            '</title></head><body><center><h1>' +
            request.status +
            ' ' +
            request.statusText +
            '</h1></center><p>connect failure on ' +
            marker +
            '</p></body></html>',
        };
        addDiagnostic(request, 'html-error-title', 'responseBody', request.status + ' ' + request.statusText);
        addDiagnostic(request, 'html-error-text', 'responseBody', marker);
      }
      addHeaderDiagnostic(request, 'ray-id-header', 'responseHeader', 'CF-RAY', ray);
      addHeaderDiagnostic(
        request,
        'server-header',
        'responseHeader',
        'Server',
        request.responseHeaders.slice(-1)[0][1],
      );
    },
  },
  {
    name: 'xml-storage-error',
    apply(rng, request) {
      request.host = 'bucket.storage.example.net';
      request.path = ['exports', '2026', 'report-' + rng.chars(DIGITS, 4) + '.csv'];
      request.status = rng.pick([403, 404, 409]);
      request.statusText = 'Error';
      const code = rng.pick(['AccessDenied', 'NoSuchKey', 'BucketAlreadyOwnedByYou', 'RequestTimeTooSkewed']);
      const requestId = rng.chars(UPPER + DIGITS, 16);
      const hostId = rng.chars(BASE64, 75) + '=';
      request.responseHeaders.push(['x-amz-request-id', requestId]);
      request.responseHeaders.push(['x-amz-id-2', hostId]);
      if (!request.responseBody) {
        request.responseBody = {
          kind: 'text',
          mime: 'application/xml',
          text:
            '<?xml version="1.0" encoding="UTF-8"?><Error><Code>' +
            code +
            '</Code><Message>Request could not be served.</Message><RequestId>' +
            requestId +
            '</RequestId></Error>',
        };
        addDiagnostic(request, 'xml-error-code', 'responseBody', '<Code>' + code + '</Code>');
        addDiagnostic(request, 'xml-request-id', 'responseBody', '<RequestId>' + requestId);
      }
      addHeaderDiagnostic(request, 'request-id-header', 'responseHeader', 'x-amz-request-id', requestId);
      addHeaderDiagnostic(request, 'host-id-header', 'responseHeader', 'x-amz-id-2', hostId);
      addDiagnostic(request, 'object-path-segment', 'url', request.path[2]);
    },
  },
  {
    name: 'rate-limited-rest',
    apply(rng, request) {
      request.status = 429;
      request.statusText = 'Too Many Requests';
      const seconds = String(rng.range(1, 120));
      const remaining = String(rng.int(5));
      const reset = String(1798000000 + rng.int(90000));
      const requestId = rng.chars(HEX, 24);
      request.query.push(['version', String(rng.range(2, 9))]);
      request.requestHeaders.push(['X-Request-Id', requestId]);
      request.requestHeaders.push(['Origin', 'https://app.acme.example']);
      request.responseHeaders.push(['Retry-After', seconds]);
      request.responseHeaders.push(['X-RateLimit-Remaining', remaining]);
      request.responseHeaders.push(['X-RateLimit-Reset', reset]);
      request.responseHeaders.push(['Access-Control-Allow-Origin', 'https://app.acme.example']);
      request.responseHeaders.push(['ETag', '"' + rng.chars(HEX, 16) + '"']);
      const root = ensureJsonBody(request, 'response');
      delete root.ok;
      const body = ['status', 'code', 'message', 'name'].some((key) => key in root) ? (root.problem = {}) : root;
      body.status = 'error';
      body.code = 429;
      body.message = 'Rate limit reached for tier ' + rng.pick(['free', 'team', 'burst']) + '-' + rng.chars(DIGITS, 2);
      body.name = 'RateLimitError';
      addHeaderDiagnostic(request, 'retry-after-header', 'responseHeader', 'Retry-After', seconds);
      addHeaderDiagnostic(request, 'rate-limit-header', 'responseHeader', 'X-RateLimit-Reset', reset);
      addHeaderDiagnostic(
        request,
        'cors-header',
        'responseHeader',
        'Access-Control-Allow-Origin',
        'https://app.acme.example',
      );
      addHeaderDiagnostic(request, 'etag-header', 'responseHeader', 'ETag', request.responseHeaders.slice(-1)[0][1]);
      addHeaderDiagnostic(request, 'request-id-header', 'requestHeader', 'X-Request-Id', requestId);
      addDiagnostic(request, 'numeric-error-code', 'responseBody', '"code":429');
      addDiagnostic(request, 'error-message', 'responseBody', body.message.slice(-7));
      addDiagnostic(request, 'error-class-name', 'responseBody', 'RateLimitError');
      addDiagnostic(request, 'version-query', 'url', 'version=' + request.query[request.query.length - 1][1]);
    },
  },
  {
    name: 'plain-text-upstream-error',
    apply(rng, request) {
      request.status = rng.pick([500, 503]);
      request.statusText = 'Error';
      const marker = 'cluster-' + rng.chars(DIGITS, 4);
      const requestId = uuid(rng);
      request.responseHeaders.push(['x-envoy-upstream-service-time', String(rng.range(3, 900))]);
      request.responseHeaders.push(['X-Amzn-RequestId', requestId]);
      if (!request.responseBody) {
        request.responseBody = {
          kind: 'text',
          mime: 'text/plain',
          text: 'upstream connect error or disconnect/reset before headers. reset reason: overflow on ' + marker,
        };
        addDiagnostic(request, 'plain-text-error', 'responseBody', marker);
      }
      addHeaderDiagnostic(request, 'request-id-header', 'responseHeader', 'X-Amzn-RequestId', requestId);
    },
  },
];

SCENARIOS.push({
  name: 'static-asset-failure',
  apply(rng, request) {
    const file =
      rng.pick(['main', 'vendors', 'runtime', '2']) +
      rng.pick(['.', '-']) +
      rng.chars(HEX, rng.pick([8, 16, 20])) +
      rng.pick(['.js', '.chunk.js', '.css']);
    request.method = 'GET';
    request.path = [rng.pick(['static', 'assets', '_next']), rng.pick(['js', 'chunks', 'build']), file];
    request.status = rng.pick([404, 503]);
    request.statusText = request.status === 404 ? 'Not Found' : 'Service Unavailable';
    addDiagnostic(request, 'hashed-asset-path', 'url', file);
  },
});

SCENARIOS.push({
  name: 'resource-listing',
  apply(rng, request) {
    const deployment = rng.pick(['payments', 'catalog', 'ingest']) + '-api-' + rng.pick(['blue', 'green']);
    const item = {
      // A MongoDB ObjectId opens with its creation time in seconds.
      _id: (1577836800 + rng.int(180000000)).toString(16) + rng.chars(HEX, 16),
      id: rng.pick(['pi_', 'evt_', 'cus_', 'job_']) + rng.chars(ALNUM, 24),
      pod: deployment + '-' + rng.chars(HEX, 10) + '-' + rng.chars(LOWER + DIGITS, 5),
      image: 'registry.example.com/' + deployment + '@sha256:' + rng.chars(HEX, 64),
      commit: rng.chars(HEX, 40),
      arn: 'arn:aws:iam::' + rng.chars(DIGITS, 12) + ':role/' + deployment + '-runner',
      createdAt: '2026-12-2' + rng.int(10) + 'T0' + rng.int(10) + ':15:42.118Z',
      version: 'v' + rng.range(1, 9) + '.' + rng.int(20) + '.' + rng.int(40) + '-rc.1+build.' + rng.chars(DIGITS, 4),
      nodeName: 'aks-nodepool1-' + rng.chars(DIGITS, 8) + '-vmss00000' + rng.int(10),
      region: rng.pick(['ap-northeast-1', 'eu-central-1', 'us-east-2']),
      phase: rng.pick(['CrashLoopBackOff', 'ImagePullBackOff', 'Pending', 'Terminating']),
    };
    const body = ensureJsonBody(request, 'response');
    delete body.ok;
    let listName = 'resources';
    while (Object.prototype.hasOwnProperty.call(body, listName)) listName += '2';
    body[listName] = [item];
    addDiagnostic(request, 'object-id-hex24', 'responseBody', item._id);
    addDiagnostic(request, 'prefixed-object-id', 'responseBody', item.id);
    addDiagnostic(request, 'pod-name', 'responseBody', item.pod);
    addDiagnostic(request, 'image-digest', 'responseBody', item.image);
    addDiagnostic(request, 'commit-sha', 'responseBody', item.commit);
    addDiagnostic(request, 'resource-arn', 'responseBody', item.arn);
    addDiagnostic(request, 'timestamp', 'responseBody', item.createdAt);
    addDiagnostic(request, 'build-version', 'responseBody', item.version);
    addDiagnostic(request, 'node-name', 'responseBody', item.nodeName);
    addDiagnostic(request, 'workload-phase', 'responseBody', item.phase);
    if (request.path.length === 3 && request.path[0] === 'api') {
      const revision = String(rng.range(2, 480));
      request.path = ['api', 'v1', 'deployments', deployment, 'revisions', revision];
      addDiagnostic(request, 'resource-path-segment', 'url', '/deployments/' + deployment + '/revisions/' + revision);
    }
  },
});

function serializeBody(body) {
  if (!body) return null;
  if (body.kind === 'json') return { mimeType: body.mime, text: JSON.stringify(body.value) };
  if (body.kind === 'form') {
    return {
      mimeType: body.mime,
      text: body.fields.map(([name, value]) => encodeURIComponent(name) + '=' + encodeURIComponent(value)).join('&'),
    };
  }
  return { mimeType: body.mime, text: body.text };
}

function buildUrl(request) {
  const path = '/' + request.path.map((segment) => encodeURIComponent(segment).replace(/%3A/gi, ':')).join('/');
  const query = request.query
    .map(([name, value]) => encodeURIComponent(name) + '=' + encodeURIComponent(value))
    .join('&');
  return (
    request.scheme +
    '://' +
    (request.userinfo ? request.userinfo + '@' : '') +
    request.host +
    path +
    (query ? '?' + query : '') +
    (request.fragment ? '#' + request.fragment : '')
  );
}

function finalize(request) {
  const requestBody = serializeBody(request.requestBody);
  const responseBody = serializeBody(request.responseBody);
  const requestHeaders = request.requestHeaders.map(([name, value]) => ({ name, value }));
  const responseHeaders = request.responseHeaders.map(([name, value]) => ({ name, value }));
  if (requestBody) requestHeaders.push({ name: 'Content-Type', value: requestBody.mimeType });
  if (responseBody) responseHeaders.push({ name: 'Content-Type', value: responseBody.mimeType });
  const url = buildUrl(request);
  const row = {
    id: request.id,
    method: request.method,
    url,
    status: request.status,
    statusText: request.statusText,
    type: responseBody ? responseBody.mimeType : '',
    protocol: 'HTTP/1.1',
    size: responseBody ? responseBody.text.length : 0,
    duration: 40 + request.id,
    clientStart: '03:00:0' + (request.id % 10) + '.000',
    serverDone: '03:00:1' + (request.id % 10) + '.000',
    requestHeaders,
    responseHeaders,
    requestPostData: requestBody,
    responseContent: responseBody ? responseBody.text : '',
  };
  const entry = {
    startedDateTime: '2026-12-24T03:00:00.000Z',
    time: row.duration,
    request: {
      method: row.method,
      url,
      httpVersion: 'HTTP/1.1',
      cookies: request.requestCookies.map(([name, value]) => ({ name, value })),
      headers: requestHeaders,
      queryString: request.query.map(([name, value]) => ({ name, value })),
      headersSize: -1,
      bodySize: requestBody ? requestBody.text.length : 0,
    },
    response: {
      status: row.status,
      statusText: row.statusText,
      httpVersion: 'HTTP/1.1',
      cookies: request.responseCookies.map(([name, value]) => ({ name, value })),
      headers: responseHeaders,
      content: responseBody
        ? { size: responseBody.text.length, mimeType: responseBody.mimeType, text: responseBody.text }
        : { size: 0, mimeType: '', text: '' },
      redirectURL: '',
      headersSize: -1,
      bodySize: row.size,
    },
    cache: {},
    timings: { send: 1, wait: 30, receive: 9 },
  };
  if (requestBody) entry.request.postData = requestBody;
  return { row, entry, secrets: request.secrets, diagnostics: request.diagnostics };
}

function pickWeighted(rng, list) {
  const total = list.reduce((sum, item) => sum + item.weight, 0);
  let cursor = rng.next() * total;
  for (const item of list) {
    cursor -= item.weight;
    if (cursor < 0) return item;
  }
  return list[list.length - 1];
}

// Planters that replace a whole part of the request cannot share that part.
const EXCLUSIVE = {
  'path-after-sensitive-word': 'path',
  'path-neutral': 'path',
  'graphql-inline-argument': 'request-body',
  'form-body': 'request-body',
  'plain-text-request-body': 'request-body',
  'html-error-body': 'response-body',
  'xml-error-body': 'response-body',
  'plain-text-error-body': 'response-body',
  'url-fragment': 'fragment',
  'url-userinfo': 'userinfo',
  'response-location-header': 'location',
};

// JSON planters need the body on their side to still be a JSON document.
const JSON_SIDE = {
  'json-request-named-key': 'request',
  'json-request-innocuous-key': 'request',
  'json-response-named-key': 'response',
  'json-response-innocuous-key': 'response',
  'json-object-key': 'response',
  'json-code-or-state-key': 'response',
  'json-array-element': 'both',
  'json-embedded-in-string': 'both',
  'json-stringified-json': 'both',
};

function generateCorpus(options) {
  const settings = options || {};
  const rng = createRng(settings.seed);
  const count = Number.isInteger(settings.requests) && settings.requests > 0 ? settings.requests : 120;
  const requests = [];
  for (let id = 1; id <= count; id += 1) {
    const request = createRequest(rng, id);
    const taken = new Set();
    const secretCount = rng.pick([1, 1, 2, 2, 2, 3]);
    for (let index = 0; index < secretCount; index += 1) {
      const candidates = PLANTERS.filter((planter) => {
        const part = EXCLUSIVE[planter.location];
        if (part && taken.has(part)) return false;
        const side = JSON_SIDE[planter.location];
        if (side !== 'response' && side && taken.has('request-body')) return false;
        if (side !== 'request' && side && taken.has('response-body')) return false;
        if (taken.has('json') && part && part.endsWith('-body')) return false;
        return true;
      });
      const planter = pickWeighted(rng, candidates);
      const secret = drawSecret(rng, planter.allow);
      planter.plant(rng, request, secret);
      const part = EXCLUSIVE[planter.location];
      if (part) taken.add(part);
      if (/^json-|^graphql/.test(planter.location)) taken.add('json');
      request.secrets.push({
        kind: secret.kind,
        group: secret.group,
        location: planter.location,
        needles: secret.needles,
        digits: secret.digits || '',
      });
    }
    if (rng.chance(0.75)) {
      const usable = SCENARIOS.filter((scenario) => {
        if (
          taken.has('path') &&
          /resource-manager|provisioning|oauth|graphql|xml-storage|static-asset/.test(scenario.name)
        )
          return false;
        if (taken.has('request-body') && /graphql|oauth/.test(scenario.name)) return false;
        if (taken.has('response-body') && scenario.name === 'resource-listing') return false;
        if (
          taken.has('response-body') ||
          (taken.has('json') && /html|xml|plain-text|problem|oauth/.test(scenario.name))
        ) {
          return /html-gateway|xml-storage|plain-text/.test(scenario.name) && !taken.has('json');
        }
        return true;
      });
      // The rate-limit scenario fits every request; without a weight it
      // would crowd out the others.
      const weighted = usable.map((scenario) => ({ scenario, weight: scenario.name === 'rate-limited-rest' ? 1 : 3 }));
      if (weighted.length) pickWeighted(rng, weighted).scenario.apply(rng, request);
    }
    requests.push(finalize(request));
  }
  return requests;
}

module.exports = { createRng, generateCorpus, luhnComplete };
