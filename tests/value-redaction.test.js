/**
 * Value-based redaction: secrets recognised by shape, wherever they sit, and
 * the diagnostics a sanitized output has to keep.
 */

const np = require('../panel.js');

const MARK = np.REDACTION_MARKER;

// Secret-shaped fixtures are assembled at run time so the repository holds no
// literal that a secret scanner would report.
const fill = (alphabet, length) => {
  let out = '';
  for (let index = 0; index < length; index += 1) out += alphabet[(index * 7 + 3) % alphabet.length];
  return out;
};
const ALNUM = 'aB3dE5gH7jK9mN2pQ4rS6tU8vW1xY0zCfLiOqT';
const HEX = '0f1e2d3c4b5a6978';
const base64url = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const JWT = [base64url({ alg: 'HS256', typ: 'JWT' }), base64url({ sub: '1234567890', iat: 1790000000 }), fill(ALNUM, 43)].join('.');
const OPAQUE = fill(ALNUM, 32);
const VENDOR_TOKENS = {
  'AWS access key ID': 'AK' + 'IA' + fill('ABCDEFGHIJKLMNOPQRSTUVWXYZ234567', 16),
  'GitHub token': 'gh' + 'p_' + fill(ALNUM, 36),
  'GitHub fine-grained token': 'github' + '_pat_' + fill(ALNUM, 22) + '_' + fill(ALNUM, 59),
  'GitLab token': 'gl' + 'pat-' + fill(ALNUM, 20),
  'Slack token': 'xo' + 'xb-' + fill('0123456789', 11) + '-' + fill('0123456789', 12) + '-' + fill(ALNUM, 24),
  'Stripe key': 'sk' + '_live_' + fill(ALNUM, 24),
  'Stripe webhook secret': 'wh' + 'sec_' + fill(ALNUM, 32),
  'Google API key': 'AI' + 'za' + fill(ALNUM, 35),
  'Google OAuth token': 'ya' + '29.' + fill(ALNUM, 64),
  'OpenAI key': 's' + 'k-proj-' + fill(ALNUM, 48),
  'Anthropic key': 's' + 'k-ant-api03-' + fill(ALNUM, 93) + 'AA',
  'SendGrid key': 'S' + 'G.' + fill(ALNUM, 22) + '.' + fill(ALNUM, 43),
  'Twilio key': 'S' + 'K' + fill(HEX, 32),
  'npm token': 'np' + 'm_' + fill(ALNUM, 36),
  'PyPI token': 'py' + 'pi-AgEIcHlwaS5vcmc' + fill(ALNUM, 60),
  'Hugging Face token': 'h' + 'f_' + fill('abcdefghijklmnopqrstuvwxyzABCDEFGH', 34),
  'DigitalOcean token': 'do' + 'p_v1_' + fill(HEX, 64),
  'Shopify token': 'sh' + 'pat_' + fill(HEX, 32),
  'Mailgun key': 'ke' + 'y-' + fill(HEX, 32),
  'Discord bot token': 'M' + fill(ALNUM, 23) + '.' + fill(ALNUM, 6) + '.' + fill(ALNUM, 27),
  'Telegram bot token': fill('0123456789', 10) + ':AA' + fill(ALNUM, 33),
  'Microsoft Entra client secret': fill(ALNUM, 3) + '8Q' + '~' + fill(ALNUM, 34),
};
const CARD = '4111 1111 1111 1111';
const PASSWORD = ['Winter', '22', 'x'].join('');

const redact = (text, level = 'standard') => np.redactSecretText(text, level);
const sanitizeJson = (value, options) =>
  JSON.parse(np.sanitizeBody(JSON.stringify(value), 'application/json', '', options).text);

describe('secret shapes', () => {
  test.each(Object.entries(VENDOR_TOKENS))('redacts a %s wherever it appears', (_label, token) => {
    expect(redact(token).text).toBe(MARK);
    expect(redact(token, 'strict').text).toBe(MARK);
    const sentence = redact('upstream rejected ' + token + ' at the edge');
    expect(sentence.text).toBe('upstream rejected ' + MARK + ' at the edge');
    expect(sentence.count).toBe(1);
  });

  test('redacts a JSON Web Token whole, signed or not', () => {
    expect(redact('token ' + JWT + ' expired').text).toBe('token ' + MARK + ' expired');
    expect(redact(JWT.split('.').slice(0, 2).join('.'), 'strict').text).toBe(MARK);
  });

  test('redacts a private key block', () => {
    const label = 'RSA PRIVATE ' + 'KEY';
    const pem = '-----BEGIN ' + label + '-----\n' + fill(ALNUM, 64) + '\n' + fill(ALNUM, 40) + '\n-----END ' + label + '-----';
    expect(redact('key: ' + pem + '\nnext line').text).not.toContain(fill(ALNUM, 40));
    expect(redact(pem.slice(0, 80)).text).not.toContain(fill(ALNUM, 20));
  });

  test('redacts the credential after an authorization scheme but not the word after it', () => {
    expect(redact('Authorization: Bearer ' + OPAQUE).text).not.toContain(OPAQUE);
    expect(redact('sent Basic ' + Buffer.from('svc:Winter22!x').toString('base64')).text).toBe('sent Basic ' + MARK);
    expect(redact('Bearer authentication is required').text).toBe('Bearer authentication is required');
    expect(redact('Basic information about the plan').text).toBe('Basic information about the plan');
  });

  test('redacts the user and password of a URL written inside text', () => {
    const text = redact('connect postgres://svc:' + PASSWORD + '@db.internal:5432/app failed').text;
    expect(text).toBe('connect postgres://' + MARK + '@db.internal:5432/app failed');
    expect(redact('cache redis://:' + PASSWORD + '@cache:6379 refused').text).toBe('cache redis://' + MARK + '@cache:6379 refused');
  });

  test('redacts an e-mail address', () => {
    expect(redact('User kenji.tanaka42@mail.example.org was not found').text).toBe('User ' + MARK + ' was not found');
    expect(redact('registry.example.com/app@sha256:' + fill(HEX, 64)).count).toBe(0);
  });
});

describe('payment card numbers', () => {
  test.each([
    ['4111111111111111', true],
    ['4111 1111 1111 1111', true],
    ['5500-0000-0000-0004', true],
    ['378282246310005', true],
    ['3782 822463 10005', true],
    ['6011111111111117', true],
    ['4111111111111112', false],
    ['1798000000123456', false],
    ['39744706-6755-4', false],
    ['411111111111', false],
  ])('%s is a card number: %s', (value, expected) => {
    expect(np.isCardNumber(value)).toBe(expected);
  });

  test('redacts a card number in text and as a JSON number, and leaves other digits alone', () => {
    expect(redact('charged card ' + CARD + ' twice').text).toBe('charged card ' + MARK + ' twice');
    expect(redact('order 1798000000123456 at 2026-12-24 03:00:00').count).toBe(0);
    expect(redact('3f2504e0-4f89-41d3-9a0c-0305e82c3301').count).toBe(0);
    expect(redact('39744706-6755-4f04-a241-b123e97ba476', 'strict').count).toBe(0);
    expect(sanitizeJson({ amount: 4111111111111111, quantity: 1798000000123 })).toEqual({
      amount: MARK,
      quantity: 1798000000123,
    });
  });
});

describe('random-looking tokens', () => {
  test.each([
    fill(ALNUM, 16),
    fill(ALNUM, 24),
    fill(ALNUM, 40),
    fill(HEX, 32),
    fill(HEX, 64),
    fill('ABCDEFGHIJKLMNOPQRSTUVWXYZ234567', 26),
    'x7Kq2mVz9LpW4nRj8TbY',
  ])('redacts %s', (token) => {
    expect(redact(token).text).toBe(MARK);
    // Shape alone is not enough at the strict level, which is for values meant to be kept.
    expect(redact(token, 'strict').count).toBe(0);
  });

  test.each([
    'ResourceNotFound',
    'InvalidAuthenticationTokenTenant',
    'provisioningStateTransitionFailed',
    'getElementsByClassName',
    'RESOURCE_GROUP_NOT_FOUND',
    'temporarily_unavailable',
    'aks-nodepool1-12345678-vmss000002',
    'payments-api-blue-7d9f8b6c5d-x2k4q',
    'vm-prod-eastus2-0042-disk-01',
    'x-ms-correlation-request-id',
    'applicationgatewaybackendpool',
    'internationalization',
    '20261224T031542Z',
    '2024-02-15-preview',
    'v3.12.7-rc.1+build.4521',
    '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'arn:aws:iam::123456789012:role/payments-api-blue-runner',
    "The Resource 'Microsoft.Compute/virtualMachines/vm-01' under resource group 'rg-prod' was not found.",
    'upstream connect error or disconnect/reset before headers. reset reason: connection termination',
  ])('keeps %s', (text) => {
    expect(redact(text)).toEqual({ text, count: 0 });
  });

  test('keeps a checksum or an identifier that its label announces', () => {
    const digest = fill(HEX, 64);
    expect(redact('image app@sha256:' + digest).count).toBe(0);
    expect(redact('<RequestId>' + fill('ABCDEFGH0123456789', 16) + '</RequestId>').count).toBe(0);
    expect(redact('Trace ID: ' + fill(HEX, 32)).count).toBe(0);
    expect(redact('token ' + digest).text).toBe('token ' + MARK);
  });
});

describe('credentials named inside text', () => {
  test.each([
    ['login failed for password=Winter22&ab (attempt 3)', 'login failed for password=' + MARK + ' (attempt 3)'],
    ['Server=db;User ID=svc;Password=Winter22!x;Encrypt=true;', 'Server=db;User ID=svc;Password=' + MARK + ';Encrypt=true;'],
    ['{"client_secret":"s3cr3t value","grant_type":"x"}', '{"client_secret":"' + MARK + '","grant_type":"x"}'],
    ['curl -H "X-API-Key: abc123" https://api.example.com', 'curl -H "X-API-Key: ' + MARK + '" https://api.example.com'],
    ['mutation { signIn(user: "svc", password: "Tokyo42#q") }', 'mutation { signIn(user: "svc", password: "' + MARK + '") }'],
    ['GET https://files.example.net/d?sig=abc123&se=2026', 'GET https://files.example.net/d?sig=' + MARK],
    ['Cookie: theme=dark; sid=abc123\nAccept: */*', 'Cookie: ' + MARK + '\nAccept: */*'],
    ['export API_TOKEN=abc123', 'export API_TOKEN=' + MARK],
    ['[password] => hunter2', '[password] => ' + MARK],
    ['"password"=>"hunter2"', '"password"=>"' + MARK + '"'],
    ['password    =    hunter2', 'password    =    ' + MARK],
    ['callback?code=4x0AXfWh9&state=af0ifjsldkj', 'callback?code=' + MARK],
    ['state=af0ifjsldkj', 'state=' + MARK],
    ['Enter the code: 482913', 'Enter the code: ' + MARK],
    ['Enter the code: 0421', 'Enter the code: ' + MARK],
    ['password  :=  hunter4', 'password  :=  ' + MARK],
    ['["db_password"]=>\n  string(7) "hunter2"', '["db_password"]=>\n  string(7) "' + MARK + '"'],
    ["'password' => string 'hunter2' (length=7)", "'password' => string '" + MARK + "' (length=7)"],
    ['Failed: {\\"password\\":\\"hunter2\\"}', 'Failed: {\\"password\\":\\"' + MARK + '\\"}'],
    ['state=xkqzvbwplmar', 'state=' + MARK],
  ])('%s', (input, expected) => {
    expect(redact(input).text).toBe(expected);
  });

  test('leaves ordinary name=value text and the strict level alone', () => {
    for (const text of [
      'status=ok; retries=3',
      'Error code: AccessDenied',
      'status code: 404',
      'provisioningState: Failed',
      'state=Enabled, powerState=PowerState/running',
      'name="viewport" content="width=device-width"',
    ]) {
      expect(redact(text).text).toBe(text);
    }
    expect(redact('password=Winter22!x', 'strict').count).toBe(0);
  });
});

describe('URLs', () => {
  const token = VENDOR_TOKENS['GitHub token'];
  const resourceId = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';

  test('redacts a token in the path, after a credential word, and in a route fragment', () => {
    expect(np.sanitizeUrl('https://app.example.com/files/' + token + '/view').value).toBe(
      'https://app.example.com/files/' + MARK + '/view',
    );
    expect(np.sanitizeUrl('https://app.example.com/sessions/' + resourceId).value).toBe(
      'https://app.example.com/sessions/' + MARK,
    );
    expect(np.sanitizeUrl('https://app.example.com/invite/Xy12ab/accept').value).toBe(
      'https://app.example.com/invite/' + MARK + '/accept',
    );
    expect(np.sanitizeUrl('https://app.example.com/app#/welcome/' + OPAQUE).value).toBe(
      'https://app.example.com/app#/welcome/' + MARK,
    );
    expect(np.sanitizeUrl('https://app.example.com/u/kenji.tanaka42%40example.com/settings').value).toBe(
      'https://app.example.com/u/' + MARK + '/settings',
    );
    const telegram = np.sanitizeUrl('https://api.example.org/bot' + VENDOR_TOKENS['Telegram bot token'] + '/sendMessage');
    expect(telegram.value).toBe('https://api.example.org/bot' + MARK + '/sendMessage');
    expect(telegram.summary).toEqual(expect.objectContaining({ redactedValues: 1, sanitizedUrls: 1 }));
  });

  test('keeps the route: resource IDs, names, versions and words', () => {
    for (const url of [
      'https://management.example.com/subscriptions/' + resourceId + '/resourceGroups/rg-prod-01/providers/Microsoft.Compute/virtualMachines/vm-01',
      'https://login.example.com/oauth/v2.0/token',
      'https://app.example.com/auth/v2/login',
      'https://api.example.com/api/v1/tokens/refresh',
      'https://cdn.example.com/assets/app.3f9a1c2e.js',
      'https://api.example.com/v1/orders/1234567/items/42',
      'https://login.example.com/auth/oauth2/authorize',
      'https://login.example.com/sso/saml2/login',
      'https://app.example.com/callback/step2',
      'https://app.example.com/auth/resetPassword',
      'https://app.example.com/static/css/app.3f9a1c2e.min.css',
      'https://app.example.com/static/js/2.4f8a9b3c1d2e5f6a7b8c.chunk.js',
      'https://app.example.com/_next/static/chunks/main-8f3a9c2e1b7d4a6f.js',
    ]) {
      const result = np.sanitizeUrl(url);
      expect(result.value).toBe(url);
      expect(result.summary.sanitizedUrls).toBe(0);
    }
  });

  test('redacts what follows a credential word unless it is a word of the route', () => {
    for (const [path, expected] of [
      ['/join/3f2504e0-4f89-41d3-9a0c-0305e82c3301', '/join/' + MARK],
      ['/accept/Xy12ab9Qz', '/accept/' + MARK],
      ['/reset/hunter2', '/reset/' + MARK],
      ['/share/R%C3%A9sum%C3%A9', '/share/' + MARK],
      ['/files/' + VENDOR_TOKENS['Stripe key'] + '.js', '/files/' + MARK + '.js'],
      ['/invite/hTKzmak', '/invite/' + MARK],
      ['/share/XyZabcQ', '/share/' + MARK],
      ['/join/xkq-wmtz-prb', '/join/' + MARK],
      ['/reset/QwErTyUiOpAsDfG', '/reset/' + MARK],
      ['/verify/kJhGfDsA_zXcVbNmQ-pOiUyTrEw', '/verify/' + MARK],
      ['/reset;v=1/K7QM2XZ9ab', '/reset;v=1/' + MARK],
      ['/share/8f3a9c2e1b7d4f60a5c3e9b1d2f4a6c8.png', '/share/' + MARK],
      ['/reset/K7QM2XZ9ab.js', '/reset/' + MARK],
    ]) {
      expect(np.sanitizeUrl('https://app.example.com' + path).value).toBe('https://app.example.com' + expected);
    }
    expect(np.sanitizeUrlPath('/a/\ud800kenji@example.com/x').value).toBe('/a/' + MARK + '/x');
  });

  // Review of PR #135: these were redacted only because of the word before them.
  test('keeps a readable or plainly numbered segment after a credential word', () => {
    for (const path of [
      '/api/sessions/12345/events',
      '/discovery/keys/kid-2024-01',
      '/share/q4-report-2026',
      '/auth/callback/google-oauth2',
      '/confirm/step-2',
      '/api/key/F12',
      '/shared/app.v2.css',
      '/shared/logo-2x.png',
      '/shared/main.8f3a9c2e.chunk.js',
      '/hooks/7/deliveries',
      '/confirm-order/100234',
      '/reset-password/confirm',
      '/tokens/42/revoke',
      '/api-keys/7',
    ]) {
      const result = np.sanitizeUrlPath(path);
      expect(result).toEqual({ value: path, redacted: 0 });
    }
  });

  test('still redacts a token after a credential word, short ones too after a one-time step', () => {
    const short = fill(ALNUM, 11);
    for (const [path, expected] of [
      ['/reset-password/' + short, '/reset-password/' + MARK],
      ['/password-reset/' + short + '/done', '/password-reset/' + MARK + '/done'],
      ['/resetPassword/' + short, '/resetPassword/' + MARK],
      ['/verify_email/' + short, '/verify_email/' + MARK],
      ['/email-verification/' + short, '/email-verification/' + MARK],
      ['/api-keys/' + short, '/api-keys/' + MARK],
      ['/api_keys/' + short, '/api_keys/' + MARK],
      ['/apikey/' + short, '/apikey/' + MARK],
      ['/magic-link/x7Kp2', '/magic-link/' + MARK],
      ['/verify/482913', '/verify/' + MARK],
      ['/otp/4821', '/otp/' + MARK],
      ['/reset/hunter2', '/reset/' + MARK],
      ['/reset/Winter-2026', '/reset/' + MARK],
      ['/confirm/kid-2024-01', '/confirm/' + MARK],
      ['/share/hunter2', '/share/' + MARK],
      ['/api/sessions/' + fill(ALNUM, 10) + '/events', '/api/sessions/' + MARK + '/events'],
      ['/discovery/keys/' + OPAQUE, '/discovery/keys/' + MARK],
      ['/share/aB3xK9m', '/share/' + MARK],
      ['/auth/callback/' + JWT, '/auth/callback/' + MARK],
      ['/api/key/' + VENDOR_TOKENS['Stripe key'], '/api/key/' + MARK],
      ['/sessions/1234567890123', '/sessions/' + MARK],
      // Second review: a number or a short code is a record only after a collection.
      ['/2fa/token/482913', '/2fa/token/' + MARK],
      ['/auth/482913', '/auth/' + MARK],
      ['/callback/123456', '/callback/' + MARK],
      ['/secret/000000', '/secret/' + MARK],
      ['/key/12345678', '/key/' + MARK],
      ['/sso/123456789012', '/sso/' + MARK],
      ['/sessions/948271650392', '/sessions/' + MARK],
      ['/token/aB3x9', '/token/' + MARK],
      ['/share/Xy7Qp', '/share/' + MARK],
      ['/key/9f3k2', '/key/' + MARK],
      ['/hooks/a1B2c', '/hooks/' + MARK],
      ['/secret/p4ss', '/secret/' + MARK],
      ['/verify/123', '/verify/' + MARK],
      ['/otp/999', '/otp/' + MARK],
      ['/verify/2', '/verify/' + MARK],
      // ... and a slug is a name only where it is lower-case, short on digits and not after a secret word.
      ['/token/live-4821-9930-1177-2048-5512', '/token/' + MARK],
      ['/key/user-1234-5678-9012-3456', '/key/' + MARK],
      ['/token/tok-9f-3a-7c-1e-5b', '/token/' + MARK],
      ['/token/key-Xq-47-Zk-92-Lm', '/token/' + MARK],
      ['/sessions/sess-a1-b2-c3-d4-e5', '/sessions/' + MARK],
      ['/share/Winter-2026', '/share/' + MARK],
      ['/share/Password-1', '/share/' + MARK],
      ['/secret/hunter-2', '/secret/' + MARK],
      ['/token/correct-horse-42', '/token/' + MARK],
      ['/tokens/kid-2024-01', '/tokens/' + MARK],
      // Third review.
      ['/UnSubscribe/' + short, '/UnSubscribe/' + MARK],
      ['/PassWord/' + short, '/PassWord/' + MARK],
      ['/oTp/482913', '/oTp/' + MARK],
      ['/share/a.' + fill(HEX, 40) + '.js', '/share/' + MARK],
      ['/hooks/x-' + fill(HEX, 32) + '.png', '/hooks/' + MARK],
      ['/auth/123', '/auth/' + MARK],
      ['/token/999', '/token/' + MARK],
      ['/signed/x7Q', '/signed/' + MARK],
      ['/tokens/482913', '/tokens/' + MARK],
      ['/secrets/123456789', '/secrets/' + MARK],
      ['/share/abc-1234-5678', '/share/' + MARK],
      ['/app;jsessionid=' + fill('ABCDEF0123456789', 32) + '/home', '/app%3Bjsessionid%3D' + MARK + '/home'],
    ]) {
      expect(np.sanitizeUrlPath(path).value).toBe(expected);
    }
  });

  // Review of PR #135: identifiers a report is matched against.
  test('keeps a Git revision, a Next.js build ID and a pod name where the route names them', () => {
    const sha = fill(HEX, 40);
    const buildId = fill(ALNUM, 21);
    for (const path of [
      '/repos/acme/web/commits/' + sha,
      '/acme/web/commit/' + sha.slice(0, 7),
      '/acme/web/tree/' + sha + '/src',
      '/acme/web/blob/' + sha + '/README.md',
      '/_next/static/' + buildId + '/_buildManifest.js',
      '/_next/data/' + buildId + '/index.json',
      '/api/v1/namespaces/default/pods/web-7d9f8c6b5d-x2k9p/log',
      '/api/v1/namespaces/default/pods/checkout-api-v2-6c4f7d9b8-zq5xk',
      '/graphql/' + fill(HEX, 64),
    ]) {
      expect(np.sanitizeUrlPath(path)).toEqual({ value: path, redacted: 0 });
    }
    // The same shapes with nothing to name them are still random text.
    expect(np.sanitizeUrlPath('/files/' + sha).value).toBe('/files/' + MARK);
    expect(np.sanitizeUrlPath('/static/' + buildId + '/x.js').value).toBe('/static/' + MARK + '/x.js');
    expect(np.sanitizeUrlPath('/acme/web/commit/' + VENDOR_TOKENS['GitHub token']).value).toBe('/acme/web/commit/' + MARK);
    expect(np.sanitizeUrlPath('/_next/static/' + JWT + '/x.js').value).toBe('/_next/static/' + MARK + '/x.js');
    expect(np.sanitizeUrlPath('/pods/' + fill(ALNUM, 6) + '-7d9f8c6b5d-x2k9p').value).toBe('/pods/' + MARK);
    // Second review: only where the route is a repository's, a build's or a pod's.
    for (const [path, expected] of [
      ['/api/raw/' + sha, '/api/raw/' + MARK],
      ['/sha/' + sha, '/sha/' + MARK],
      ['/rev/' + fill(HEX, 32).toUpperCase(), '/rev/' + MARK],
      ['/keys/sha/' + fill(HEX, 32), '/keys/sha/' + MARK],
      ['/tokens/commit/' + sha, '/tokens/commit/' + MARK],
      ['/acme/web/commit/' + fill(HEX, 48), '/acme/web/commit/' + MARK],
      ['/files/token-x2k9p4m7z-q8w5v', '/files/' + MARK],
      ['/graphql/' + fill(HEX, 40), '/graphql/' + MARK],
      ['/reset;v=1/commit/' + sha, '/reset;v=1/commit/' + MARK],
      ['/keys;a/tree/' + sha, '/keys;a/tree/' + MARK],
      ['/secrets/_next/static/' + buildId, '/secrets/' + MARK + '/static/' + MARK],
    ]) {
      expect(np.sanitizeUrlPath(path).value).toBe(expected);
    }
  });

  test('a query setting is kept only in the form that setting takes', () => {
    const kept = 'api-version=2024-02-15-preview&version=v2.1&page=3&per_page=100&sort=-created_at&order=desc&format=json&lang=ja-JP';
    expect(np.sanitizeUrl('https://api.example.com/items?' + kept).value).toBe('https://api.example.com/items?' + kept);
    const redacted = new URL(np.sanitizeUrl(
      'https://api.example.com/items?version=hunter2&format=MySecretPass1&order=ORD-2024-001234&sort=alice.smith' +
        '&top=123-45-6789&skip=09012345678&limit=19900101&Page=dXNlcjphbGljZQ&P_A_G_E=3&count=alice' +
        '&Format=secret&lang=abc_1234',
    ).value).searchParams;
    for (const [name, value] of redacted) expect([name, value]).toEqual([name, MARK]);
    expect(Array.from(redacted).length).toBe(12);
  });

  test('keeps a request-describing query value and redacts every other one', () => {
    const result = np.sanitizeUrl(
      'https://api.example.com/items?api-version=2024-02-15-preview&page=3&limit=50&%24top=5&q=alice&id=42&version=' + OPAQUE,
    );
    const params = new URL(result.value).searchParams;
    expect(params.get('api-version')).toBe('2024-02-15-preview');
    expect(params.get('page')).toBe('3');
    expect(params.get('limit')).toBe('50');
    expect(params.get('$top')).toBe('5');
    expect(params.get('q')).toBe(MARK);
    expect(params.get('id')).toBe(MARK);
    expect(params.get('version')).toBe(MARK);
    expect(result.summary.redactedQueryValues).toBe(3);
  });

  test('form fields, fragment parameters and row-level query copies stay fully redacted', () => {
    expect(np.sanitizeNamedValues([{ name: 'api-version', value: '2024-02-01' }]).value[0].value).toBe(MARK);
    expect(np.sanitizeBody('page=3&limit=50', 'application/x-www-form-urlencoded', '').text).toBe(
      'page=%5BREDACTED%5D&limit=%5BREDACTED%5D',
    );
    expect(np.sanitizeUrl('https://example.com/cb#page=3&state=abc').value).toBe(
      'https://example.com/cb#page=%5BREDACTED%5D&state=%5BREDACTED%5D',
    );
    expect(np.planKvCopyValue('query', 'api-version', '2024-02-01')).toEqual({ masked: true, text: MARK });
  });
});

describe('headers', () => {
  test('keeps request-tracing, pacing and CORS headers', () => {
    const headers = [
      { name: 'x-ms-request-id', value: '39744706-6755-4f04-a241-b123e97ba476' },
      { name: 'X-Correlation-Id', value: fill(ALNUM, 16) },
      { name: 'traceparent', value: '00-' + fill(HEX, 32) + '-' + fill(HEX, 16) + '-01' },
      { name: 'x-amz-id-2', value: fill(ALNUM, 75) + '=' },
      { name: 'CF-RAY', value: fill(HEX, 16) + '-NRT' },
      { name: 'Retry-After', value: '120' },
      { name: 'X-RateLimit-Remaining', value: '0' },
      { name: 'x-ms-ratelimit-remaining-subscription-reads', value: '11998' },
      { name: 'Access-Control-Allow-Origin', value: 'https://app.example.com' },
    ];
    const result = np.sanitizeHeaders(headers);
    expect(result.value).toEqual(headers);
    expect(result.summary.redactedHeaders).toBe(0);
  });

  test('still redacts a secret-shaped or oversized value inside a kept header', () => {
    const result = np.sanitizeHeaders([
      { name: 'x-request-id', value: JWT },
      { name: 'x-correlation-id', value: 'id ' + VENDOR_TOKENS['Stripe key'] },
      { name: 'request-id', value: 'a'.repeat(257) },
    ]);
    expect(result.value.map((header) => header.value)).toEqual([MARK, 'id ' + MARK, MARK]);
    expect(result.summary.redactedHeaders).toBe(3);
  });

  test('a pacing header keeps numbers and dates only, and an ID header no named credential', () => {
    const result = np.sanitizeHeaders([
      { name: 'Retry-After', value: 'Wed, 21 Oct 2026 07:28:00 GMT' },
      { name: 'RateLimit', value: 'limit=100, remaining=4, reset=30' },
      { name: 'RateLimit-Policy', value: '100;w=60' },
      { name: 'x-ratelimit-reset-requests', value: '6m0s' },
      { name: 'x-ratelimit-remaining', value: 'Zk3Qw9LmXp2RtV8yBn4HcJ7dFsQ1' },
      { name: 'Retry-After', value: 'see https://example.com/?t=abc' },
      { name: 'Retry-After', value: 'K7QM2XZ9ab' },
      { name: 'RateLimit-Policy', value: '100;w=60;pk=K7QM2XZ9abQ1' },
      { name: 'X-RateLimit-Resource', value: 'taro.yamada' },
      { name: 'X-Correlation-Id', value: 'user=alice password=hunter2xyz' },
    ]);
    expect(result.value.map((header) => header.value)).toEqual([
      'Wed, 21 Oct 2026 07:28:00 GMT',
      'limit=100, remaining=4, reset=30',
      '100;w=60',
      '6m0s',
      MARK,
      MARK,
      MARK,
      MARK,
      MARK,
      'user=alice password=' + MARK,
    ]);
  });

  test('every other header stays redacted by name', () => {
    const result = np.sanitizeHeaders([
      { name: 'Authorization', value: 'Bearer x' },
      { name: 'X-Api-Key', value: 'plain' },
      { name: 'Server', value: 'nginx' },
      { name: 'ETag', value: '"abc"' },
      { name: 'x-internal-trace', value: 'abc' },
      { name: 'Access-Control-Allow-Private-Token', value: 'abc' },
      { name: 'x-ratelimit-token', value: 'abc' },
      { name: 'x-ms-ratelimit-secret', value: 'abc' },
      { name: 'X-RateLimit-Key', value: 'abc' },
      { name: 'ratelimit-user', value: 'alice.smith' },
    ]);
    expect(np.planKvCopyValue('header', 'x-ratelimit-user-key', 'acct_k9x2m4q8')).toEqual({ masked: true, text: MARK });
    expect(result.value.every((header) => header.value === MARK)).toBe(true);
  });
});

describe('JSON bodies', () => {
  test('redacts a secret by shape under a neutral key, in an array, in a sentence and as a key', () => {
    const sanitized = sanitizeJson({
      value: OPAQUE,
      data: { id: VENDOR_TOKENS['Slack token'], ref: JWT },
      tags: ['alpha', OPAQUE, 'beta'],
      message: 'Invalid token ' + OPAQUE + ' supplied',
      connectionString: 'Server=db;Password=Winter22!x;',
      lookup: { [OPAQUE]: { active: true }, plain: 1 },
    });
    expect(sanitized).toEqual({
      value: MARK,
      data: { id: MARK, ref: MARK },
      tags: ['alpha', MARK, 'beta'],
      message: 'Invalid token ' + MARK + ' supplied',
      connectionString: MARK,
      lookup: { [MARK]: { active: true }, plain: 1 },
    });
  });

  test('looks inside a JSON document or a URL carried in a string', () => {
    const sanitized = sanitizeJson({
      payload: JSON.stringify({ kind: 'event', note: OPAQUE, password: 'Winter22!x' }),
      nextLink: 'https://api.example.com/items/' + OPAQUE + '?cursor=abc&page=2',
      type: 'https://errors.example.com/ResourceNotFound',
    });
    expect(JSON.parse(sanitized.payload)).toEqual({ kind: 'event', note: MARK, password: MARK });
    expect(sanitized.nextLink).toBe('https://api.example.com/items/' + MARK + '?cursor=%5BREDACTED%5D&page=2');
    expect(sanitized.type).toBe('https://errors.example.com/ResourceNotFound');
  });

  test('keeps error codes and state labels', () => {
    const body = {
      error: { code: 'ResourceNotFound', message: 'vm-01 was not found', details: [{ code: 'NotFound', target: 'vm-01' }] },
      errors: [{ message: 'failed', extensions: { code: 'RATE_LIMITED' } }],
      problem: { status: 429, code: 429, title: 'Too many requests' },
      properties: { provisioningState: 'Succeeded', powerState: 'Running', state: 'Enabled', readyState: 2, lockState: null },
      error_description: 'AADSTS50076: interaction required',
      fault: { code: 'AADSTS50076' },
      failure: { code: 'ORA-00942', message: 'table or view does not exist' },
      upstream: { code: 'ERR_HTTP2_PROTOCOL_ERROR', message: 'reset' },
      grpc: { code: 14, message: 'unavailable' },
    };
    expect(sanitizeJson(body)).toEqual(body);
  });

  test('still redacts a code or state that is a credential', () => {
    const sanitized = sanitizeJson({
      code: '4/0AX4XfWh-authorization',
      verify: { code: 123456 },
      error: { code: 12345678, message: 'x' },
      challenge: { code: '123456', message: 'Enter the code we sent' },
      flow: { state: 'Enabled', nonce: 'n-1', redirect_uri: 'https://app.example.com/cb' },
      properties: { provisioningState: OPAQUE, state: 'Zx9Qv7Lm2Kp4Rt8Wn3' },
      smsCode: 'Enabled',
    });
    expect(sanitized.code).toBe(MARK);
    expect(sanitized.verify.code).toBe(MARK);
    expect(sanitized.error.code).toBe(MARK);
    expect(sanitized.challenge.code).toBe(MARK);
    expect(sanitized.flow.state).toBe(MARK);
    expect(sanitized.properties).toEqual({ provisioningState: MARK, state: MARK });
    expect(sanitized.smsCode).toBe(MARK);
  });

  // Each of these was readable in an earlier draft of the rule.
  test.each([
    [{ code: 'K7QM2X', status: 'sent', description: 'SMS verification' }, ['code']],
    [{ code: 'WDJB-MJHT', message: 'Enter this code on your device' }, ['code']],
    [{ code: 'BAKE-TONE', message: 'Enter this code on your device' }, ['code']],
    [{ code: 'abc123', type: 'authorization_code' }, ['code']],
    [{ type: 'invite', code: 'Xy12ab', status: 'pending' }, ['code']],
    [{ code: 48213, message: 'Enter the code we sent' }, ['code']],
    [{ code: ['a1b2c3', 'K7QM2X'], message: 'backup codes' }, ['code']],
    [{ error: { code: 'hunter2' } }, ['error.code']],
    [{ error: { code: ['NotFound'] } }, ['error.code']],
    [{ state: 'af0ifjsldkj' }, ['state']],
    [{ error: 'x', state: 'k9x2m4q8' }, ['state']],
    [{ state: ['Enabled'] }, ['state']],
    [{ state: { user: 'alice', plan: 'gold' } }, ['state']],
    [{ oauthState: 'Enabled', csrfState: 'Enabled', sessionState: 'Enabled', authState: 'Enabled' }, ['oauthState', 'csrfState', 'sessionState', 'authState']],
    [{ session_state: 'c0ffee12-3456-4abc-9def-0123456789ab', ok: true }, ['session_state']],
    [{ relayState: 'Enabled', passwordState: 'Enabled', tokenState: 'Enabled' }, ['relayState', 'passwordState', 'tokenState']],
    [{ provisioningState: 'Succeeded2024x' }, ['provisioningState']],
    [{ code: '0421', message: 'Your verification code was sent' }, ['code']],
    [{ code: '000421', message: 'Your verification code was sent' }, ['code']],
    [{ code: 'SMS-482913', message: 'Enter this code' }, ['code']],
    [{ sms_details: { code: '48291' } }, ['sms_details.code']],
    [{ state: 'xKqZvBwPlMaR' }, ['state']],
    [{ state: 'qhzkufbwmxoa' }, ['state']],
    [{ state: 'abc.def.ghi' }, ['state']],
    [{ flowState: 'QhZkUfBwMxOa' }, ['flowState']],
    [{ my_state: 'tok_4bc' }, ['my_state']],
    [{ code: 'QhZkUfBwMxOa', message: 'Authorization code issued' }, ['code']],
    [{ code: 'XkqZvbWpl', message: 'Authorization code issued' }, ['code']],
  ])('%j keeps no short credential', (body, paths) => {
    const sanitized = sanitizeJson(body);
    for (const path of paths) {
      expect(path.split('.').reduce((node, key) => node[key], sanitized)).toBe(MARK);
    }
  });

  test('a key named __proto__ is sanitized like any other', () => {
    const text = np.sanitizeBody('{"__proto__":{"password":"p","note":"visible"},"a":1}', 'application/json', '').text;
    expect(text).toBe('{"__proto__":{"password":"' + MARK + '","note":"visible"},"a":1}');
    expect({}.note).toBeUndefined();
  });

  test('keeps the identifiers a report is matched against', () => {
    const body = {
      traceId: fill(HEX, 32),
      requestId: fill(ALNUM, 24),
      correlation_id: '39744706-6755-4f04-a241-b123e97ba476',
      commit: fill(HEX, 40),
      _id: '65f1c2a4' + fill(HEX, 16),
      image: 'registry.example.com/app@sha256:' + fill(HEX, 64),
      createdAt: '2026-12-24T03:15:42.118Z',
    };
    expect(sanitizeJson(body)).toEqual(body);
    // Outside an id key, or with no plausible creation time, 24 hex digits are just random text.
    expect(sanitizeJson({ value: '65f1c2a4' + fill(HEX, 16), _id: 'ffffffff' + fill(HEX, 16) })).toEqual({
      value: MARK,
      _id: MARK,
    });
    expect(sanitizeJson({ requestId: JWT }).requestId).toBe(MARK);
  });

  // Review of PR #135.
  test('keeps a Git SHA, a build ID, a persisted-query hash and a pod name', () => {
    const sha = fill(HEX, 40);
    const body = {
      sha,
      head_sha: sha,
      merge_commit_sha: sha,
      commitId: sha,
      buildId: fill(ALNUM, 21),
      extensions: { persistedQuery: { version: 1, sha256Hash: fill(HEX, 64) } },
      pod: 'web-7d9f8c6b5d-x2k9p',
      message: 'Deployed commit ' + sha + ' to pod web-7d9f8c6b5d-x2k9p (build: ' + sha.slice(0, 12) + ')',
    };
    expect(sanitizeJson(body)).toEqual(body);
    expect(redact('pods "web-7d9f8c6b5d-x2k9p" is forbidden').count).toBe(0);
    // Second review: the shape or the key alone is not enough.
    for (const text of ['api-k7x9m2p4q6-z8w5v', 'restart auth-x7k9m2p4q6-z8w5v now']) expect(redact(text).count).toBe(1);
    for (const label of ['invalid key for prev=', 'hmac_sha: ', 'signed with sha ', 'rebuild ', 'Marsha ', 'x-build "']) {
      expect(sanitizeJson({ message: label + sha }).message).toBe(label + MARK);
    }
    const random = fill(ALNUM, 24);
    for (const key of ['tokenSha', 'api_key_sha', 'keySha', 'sessionSha', 'refreshTokenSha', 'webhookSha', 'x-hub-sha', 'marsha']) {
      expect(sanitizeJson({ [key]: random })[key]).toBe(MARK);
    }
    expect(sanitizeJson({ sha: random, head_sha: sha.toUpperCase(), sha256Hash: fill(HEX, 48), pod: random })).toEqual({
      sha: MARK,
      head_sha: MARK,
      sha256Hash: MARK,
      pod: MARK,
    });
    expect(sanitizeJson({ buildId: fill(ALNUM, 48) }).buildId).toBe(MARK);
    expect(sanitizeJson({ sha: 'password=hunter2hunter2 token=' + random }).sha).toBe('password=' + MARK + ' token=' + MARK);
    // Unnamed, the same hex is random text; a named one still loses an unmistakable secret.
    expect(sanitizeJson({ value: sha, note: 'key ' + sha })).toEqual({ value: MARK, note: 'key ' + MARK });
    expect(sanitizeJson({ sha: VENDOR_TOKENS['GitHub token'], buildId: JWT })).toEqual({ sha: MARK, buildId: MARK });
    expect(sanitizeJson({ passwordHash: sha, tokenSha: sha })).toEqual({ passwordHash: MARK, tokenSha: MARK });
  });

  test('redacts the value whose name is in a sibling field', () => {
    expect(sanitizeJson({
      env: [
        { name: 'DB_PASSWORD', value: 'hunter2' },
        { name: 'LOG_LEVEL', value: 'debug' },
        { key: 'password', value: 'hunter2' },
        { key: 'api-key', Value: 'plainword' },
        { field: 'client_secret', content: 'plainword', required: true },
        { name: 'Authorization', value: ['a', 'b'] },
        { name: 'otp', value: 482913 },
        { name: 'state', value: 'running' },
        { name: 'state', value: 'k9x2m4q8' },
        { header: 'X-Request-Id', value: 'req-4821' },
        { name: 'x'.repeat(65) + 'password', value: 'kept' },
        { parameter: 'pin', value: '' },
        { id: 'password', type: 'password', value: 'hunter2' },
        { id: 'comment', type: 'text', value: 'hello' },
      ],
      cookies: { remember: 'abc123', JSESSIONID: 'node01abcxyz' },
    })).toEqual({
      env: [
        { name: MARK, value: MARK },
        { name: MARK, value: 'debug' },
        { key: MARK, value: MARK },
        { key: MARK, Value: MARK },
        { field: 'client_secret', content: MARK, required: true },
        { name: MARK, value: MARK },
        { name: MARK, value: MARK },
        { name: MARK, value: 'running' },
        { name: MARK, value: MARK },
        { header: 'X-Request-Id', value: 'req-4821' },
        { name: MARK, value: 'kept' },
        { parameter: 'pin', value: '' },
        { id: 'password', type: 'password', value: MARK },
        { id: 'comment', type: 'text', value: 'hello' },
      ],
      cookies: MARK,
    });
  });

  test.each([
    'pw', 'db_pw', 'pswd', 'userPswd', 'Passwort', 'kennwort', 'contraseña', 'パスワード', '新しいパスワード', '暗証番号', '密码', '비밀번호',
    'user_code', 'device_code', 'tokens', 'tokenValue', 'refreshTokens', 'apiKeys', 'JSESSIONID', 'x-session-id',
    'PHPSESSID', 'mnemonic', 'recoveryPhrase', 'seed_phrase', 'securityAnswer',
  ])('treats %s as a credential name', (key) => {
    expect(np.isCredentialKey(key)).toBe(true);
    expect(np.isSensitiveKey(key)).toBe(true);
    expect(sanitizeJson({ [key]: 'plain' })[key]).toBe(MARK);
  });

  test('redacts those names written inside text too', () => {
    for (const text of ['pw=hunter2', 'db_pw: hunter2', 'JSESSIONID=hunter2', 'user_code=WDJB', 'パスワード: hunter2', '暗証番号＝4821', '密码："hunter2"']) {
      expect(redact(text).text).not.toMatch(/hunter2|WDJB|4821/);
      expect(redact(text).count).toBe(1);
    }
    expect(redact('パスワードを入力してください').count).toBe(0);
    // Second review: a quoted value goes whole, a scheme is counted once, and a longer name is another word.
    expect(redact('パスワード: "correct horse battery" です').text).toBe('パスワード: "' + MARK + '" です');
    expect(redact('パスワード：「ひみつ の ことば」').text).toBe('パスワード：「' + MARK + '」');
    expect(redact('パスワード=Bearer ' + OPAQUE)).toEqual({ text: 'パスワード=Bearer ' + MARK, count: 1 });
    for (const text of ['トークン数: 512', 'パスワード変更: 完了', 'パスワードの有効期限: 90日']) expect(redact(text).count).toBe(0);
    expect(sanitizeJson({ 'トークン数': 512, kpw: 1, usedPasswordResetTokens: ['abc-reset-1'], inputSecretTokens: ['s3cr3t'] })).toEqual({
      'トークン数': 512,
      kpw: 1,
      usedPasswordResetTokens: MARK,
      inputSecretTokens: MARK,
    });
    // An id is a record's own name, not the name of its value.
    const event = { error: { id: 'auth_failed', data: { reason: 'expired', retryAfter: 30 } } };
    expect(sanitizeJson(event)).toEqual(event);
  });

  test.each(['pin', 'otp', 'cvv', 'smtp_pass', 'secretAnswer', 'verificationCode', 'accountKey', 'connectionString', 'cardNumber'])(
    'treats %s as a credential name',
    (key) => {
      expect(np.isCredentialKey(key)).toBe(true);
      expect(np.isSensitiveKey(key)).toBe(true);
      expect(sanitizeJson({ [key]: 'plain' })[key]).toBe(MARK);
    },
  );

  test.each([
    'statusCode', 'errorCode', 'countryCode', 'partitionKey', 'publicKey', 'email', 'fullName', 'operationName',
    'maxTokens', 'prompt_tokens', 'total_tokens', 'keys', 'tokenType',
  ])(
    '%s is not a credential name',
    (key) => {
      expect(np.isCredentialKey(key)).toBe(false);
    },
  );

  test('counts what it redacted and keeps the node and depth limits', () => {
    const result = np.sanitizeBody(JSON.stringify({ a: OPAQUE, password: 'x', b: 'kept' }), 'application/json', '');
    expect(result.summary).toEqual(expect.objectContaining({ redactedValues: 2, redactedBodyValues: 2, omittedBodies: 0 }));
    const nested = JSON.stringify({ payload: JSON.stringify({ a: { b: { c: 1 } } }) });
    expect(np.sanitizeBody(nested, 'application/json', '', { maxDepth: 2 }).omitted).toBe(true);
    expect(np.sanitizeBody(nested, 'application/json', '', { maxNodes: 3 }).omitted).toBe(true);
    expect(np.sanitizeBody(nested, 'application/json', '').omitted).toBe(false);
  });
});

describe('text, HTML and XML bodies', () => {
  // A failed response's text is omitted like any other: a name, an address
  // or a short code in running text has no shape to recognise it by.
  const personal = 'Taro Yamada, 1-2-3 Marunouchi, born 1980-04-01';
  const bodies = [
    ['text/plain', 'upstream reset on cluster-4821 for ' + personal],
    ['text/html', '<!doctype html><html><body><h1>502 Bad Gateway</h1><p>' + personal + '</p></body></html>'],
    ['application/xml', '<?xml version="1.0"?><Error><Code>AccessDenied</Code><firstName>Taro</firstName><ssn>123-45-6789</ssn></Error>'],
    ['text/xml', '<Fault><username>taro</username><phone>090-1234-5678</phone><dob>1980-04-01</dob><address>1-2-3 Marunouchi</address></Fault>'],
    ['application/soap+xml', '<Envelope><Body><Fault><faultstring>' + personal + '</faultstring></Fault></Body></Envelope>'],
    ['text/plain', '{"error":{"code":"Throttled","owner":"Taro Yamada"}}'],
  ];

  test.each(bodies)('a %s body is omitted from a sanitized body, whatever the status', (mime, body) => {
    const result = np.sanitizeBody(body, mime, '');
    expect(result).toEqual(expect.objectContaining({ text: np.OMISSION_MARKER, omitted: true }));
    expect(result.summary.omittedBodies).toBe(1);
    // A fifth argument no longer switches anything on.
    expect(np.sanitizeBody(body, mime, '', undefined, { errorResponse: true }).text).toBe(np.OMISSION_MARKER);
  });

  test('the sanitized HAR and the response copies omit a failed text body', () => {
    for (const [mime, body] of bodies) {
      const entry = (status) => ({
        request: { method: 'GET', url: 'https://example.com/', headers: [] },
        response: { status, statusText: 'x', headers: [], content: { mimeType: mime, text: body } },
      });
      const sanitized = np.sanitizeHar({ log: { entries: [200, 400, 404, 500, 502, 599].map(entry) } });
      for (const item of sanitized.log.entries) {
        expect(item.response.content.text).toBeUndefined();
        expect(item.response.content._networkPlus.status).toBe('omitted');
      }
      for (const fragment of ['Taro', 'Marunouchi', '1980-04-01', '123-45-6789', '090-1234-5678', 'cluster-4821']) {
        expect(JSON.stringify(sanitized)).not.toContain(fragment);
      }
      for (const status of [200, 404, 502]) {
        const row = { id: 1, method: 'GET', url: 'https://example.com/', status, type: mime, responseContent: body };
        expect(np.buildClipboardPayload('responseBody', row).text).toBe(np.OMISSION_MARKER);
        expect(np.buildClipboardPayload('rawResponse', row).text).not.toContain('Taro');
        expect(np.buildClipboardPayload('rawResponse', row).text).not.toContain('090-1234-5678');
      }
    }
  });

  test('a request body in text and other formats stay omitted, and a failed JSON body is still sanitized', () => {
    expect(np.sanitizeBody('a,b\n1,2', 'text/csv', '').omitted).toBe(true);
    expect(np.sanitizeBody('AAEC', 'text/plain', 'base64').omitted).toBe(true);
    expect(np.sanitizeRequestPostData({ mimeType: 'text/plain', text: 'password=x' }, []).value.text).toBe(np.OMISSION_MARKER);
    const row = {
      id: 1,
      method: 'GET',
      url: 'https://example.com/',
      status: 429,
      type: 'application/json',
      responseContent: JSON.stringify({ error: { code: 'Throttled', token: 'abc' } }),
    };
    expect(JSON.parse(np.buildClipboardPayload('responseBody', row).text)).toEqual({ error: { code: 'Throttled', token: MARK } });
  });
});

describe('every sanitized output', () => {
  const token = VENDOR_TOKENS['GitHub token'];
  const row = {
    id: 7,
    method: 'POST',
    url: 'https://api.example.com/hooks/' + token + '/deliver?api-version=2024-02-01&sig=' + OPAQUE,
    status: 401,
    statusText: 'Unauthorized ' + token,
    type: 'application/json',
    duration: 12,
    size: 34,
    requestHeaders: [
      { name: 'Content-Type', value: 'application/json' },
      { name: 'X-Request-Id', value: 'req-4821' },
      { name: 'Authorization', value: 'Bearer ' + OPAQUE },
    ],
    requestPostData: { mimeType: 'application/json', text: JSON.stringify({ note: JWT, card: CARD, kept: 'visible' }) },
    responseHeaders: [
      { name: 'Content-Type', value: 'application/json' },
      { name: 'Retry-After', value: '30' },
    ],
    responseContent: JSON.stringify({ error: { code: 'InvalidToken', message: 'Token ' + token + ' is invalid' } }),
  };
  const secrets = [token, OPAQUE, JWT, CARD, CARD.replace(/ /g, '')];

  test.each(['summary', 'markdown', 'url', 'requestBody', 'responseBody', 'rawRequest', 'rawResponse', 'curl', 'fetch', 'powershell'])(
    'the %s copy carries no planted secret',
    (action) => {
      const text = np.buildClipboardPayload(action, row, { responseBody: row.responseContent }).text;
      for (const secret of secrets) expect(text).not.toContain(secret);
    },
  );

  test('CSV, the Markdown table and the sanitized HAR carry no planted secret', () => {
    const har = np.buildHarLogFromRows([row], new Map([[row, np.buildHarResponseContent(row)]]));
    const outputs = [
      np.buildCsvPayload([row]).text,
      np.buildMarkdownTablePayload([row]).text,
      JSON.stringify(np.sanitizeHar(har)),
    ];
    for (const text of outputs) {
      expect(text.length).toBeGreaterThan(40);
      for (const secret of secrets) expect(text).not.toContain(secret);
    }
  });

  test('the diagnostics survive in the outputs that carry them', () => {
    const curl = np.buildClipboardPayload('curl', row).text;
    expect(curl).toContain('https://api.example.com/hooks/' + MARK + '/deliver?api-version=2024-02-01&sig=');
    expect(curl).toContain("--header 'X-Request-Id: req-4821'");
    expect(curl).toContain('"kept":"visible"');
    expect(np.buildClipboardPayload('powershell', row).text).toContain("'X-Request-Id' = 'req-4821'");
    expect(np.buildClipboardPayload('fetch', row).text).toContain('api-version=2024-02-01');
    expect(np.buildCsvPayload([row]).text).toContain('api-version=2024-02-01');
    const raw = np.buildClipboardPayload('rawResponse', row, { responseBody: row.responseContent }).text;
    expect(raw).toContain('Retry-After: 30');
    expect(raw).toContain('"code":"InvalidToken"');
    expect(raw).toContain('HTTP/1.1 401 Unauthorized ' + MARK);
    expect(np.buildClipboardPayload('summary', row).text).toContain('Status: 401 Unauthorized ' + MARK);
  });

  test('a confirmed full copy is unchanged', () => {
    const full = np.buildClipboardPayload('curl', row, { mode: 'full', confirmed: true }).text;
    expect(full).toContain(token);
    expect(full).toContain(OPAQUE);
  });

  test('the sanitized HAR counts a redacted status text and keeps a query setting in queryString', () => {
    const sanitized = np.sanitizeHar({
      log: {
        entries: [{
          request: {
            method: 'GET',
            url: 'https://example.com/?api-version=2024-02-01&q=alice',
            headers: [],
            queryString: [{ name: 'api-version', value: '2024-02-01' }, { name: 'q', value: 'alice' }],
          },
          response: { status: 401, statusText: 'Denied ' + token, headers: [], content: {} },
        }],
      },
    });
    const entry = sanitized.log.entries[0];
    expect(entry.response.statusText).toBe('Denied ' + MARK);
    expect(entry.request.queryString).toEqual([{ name: 'api-version', value: '2024-02-01' }, { name: 'q', value: MARK }]);
    expect(sanitized.log._networkPlus.counts.redactedValues).toBe(3);
  });

  test('the sanitized HAR records the policy version', () => {
    expect(np.sanitizeHar({ log: { entries: [] } }).log._networkPlus.policyVersion).toBe(2);
  });
});

describe('detection cost', () => {
  // Each input is built to make a pattern retry as often as it can.
  test.each([
    ['letters', 'a'.repeat(262144)],
    ['at signs', 'a@'.repeat(131072)],
    ['digits', '4 '.repeat(131072)],
    ['assignments', 'password='.repeat(29000)],
    ['url prefixes', 'https://a:'.repeat(26000)],
    ['tags', '<input '.repeat(37000)],
    ['unclosed scripts', '<script>'.repeat(32000)],
    ['open quotes', '<a b="'.repeat(43000)],
    ['table cells', 'password</th><td>'.repeat(15000)],
    ['credential elements', '<password>x</password>'.repeat(11000)],
    ['key elements', '<key>password</key><string>'.repeat(9000)],
    ['arrows', 'pw=>\n'.repeat(50000)],
    ['localized names', 'パスワード'.repeat(52000)],
    ['pod-like names', 'web-7d9f8c6b5d-'.repeat(17000)],
  ])('does not blow up on a body of %s at the size limit', (_label, text) => {
    const started = process.hrtime.bigint();
    np.redactSecretText(text, 'standard');
    np.sanitizeBody(JSON.stringify({ message: text, items: [text] }), 'application/json', '');
    np.sanitizeUrlPath('/reset/' + encodeURIComponent(text.slice(0, 8192)) + '/keys/' + encodeURIComponent(text.slice(0, 8192)));
    expect(Number(process.hrtime.bigint() - started) / 1e6).toBeLessThan(3000);
  });
});
