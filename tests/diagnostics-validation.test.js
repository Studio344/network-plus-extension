/**
 * Diagnosis validation: how often the first finding names the labelled cause,
 * and how often it asserts a wrong one, on files that go through the same
 * functions as an import in the panel.
 */

const fflate = require('../vendor/fflate');
const np = require('../panel.js');
const diagnostics = require('../diagnostics.js');
const { CASES, listCases, toHarEntry, toHarText, toSazSession, fitsSaz, judge, score } = require('./helpers/diagnostic-validation.js');
const { STAGE_4_CASES } = require('./helpers/diagnostic-stage4.js');
const { STAGE_3_CASES, PROFILES, buildVariant, categoryOf } = require('./helpers/diagnostic-hardening.js');

const encode = (text) => new TextEncoder().encode(text);
const IMPORT_TIME = '2026-12-01T00:00:00.000Z';

// The panel numbers the rows of an import in file order when it commits them.
const numberRows = (rows) => rows.map((row, index) => Object.assign(row, { id: index + 1 }));

// As stageHarImport does: the file arrives in slices, and every entry is
// normalized before it becomes a row.
async function importHar(text) {
  const bytes = encode(text);
  const slices = async function* () {
    for (let offset = 0; offset < bytes.length; offset += 4096) yield bytes.subarray(offset, offset + 4096);
  };
  const rows = [];
  await np.readHarEntries(slices(), (rawEntry) => {
    rows.push(np.buildRowFromRequest(np.normalizeHarEntry(rawEntry), 0));
  });
  return numberRows(rows);
}

// As stageSazImport does: unzip within the limits, then one row per session.
async function importSaz(requests, timers = true) {
  const files = {};
  requests.forEach((request, index) => {
    const id = String(index + 1).padStart(3, '0');
    const session = toSazSession(request);
    files['raw/' + id + '_c.txt'] = encode(session.client);
    files['raw/' + id + '_s.txt'] = encode(session.server);
    if (timers) files['raw/' + id + '_m.xml'] = encode(session.metadata);
  });
  const entries = await np.extractBoundedSazEntries(fflate, fflate.zipSync(files));
  return numberRows(np.listSazSessionIds(entries).map((id) => np.createSazRow(entries, id, IMPORT_TIME)));
}

const PATHS = {
  har: { title: 'HAR import', accepts: () => true, toRows: (requests) => importHar(toHarText(requests)) },
  saz: { title: 'SAZ import', accepts: fitsSaz, toRows: importSaz },
  sanitized: {
    title: 'sanitized HAR, exported and imported again',
    accepts: () => true,
    toRows: async (requests) => {
      const exported = np.sanitizeHar(np.buildHarLogFromRows(await importHar(toHarText(requests))));
      return importHar(JSON.stringify(exported));
    },
  },
};

// `build` rewrites a case before it is written to a file; its label stays.
async function measure(path, cases = listCases(), build = (testCase) => testCase) {
  const judged = [];
  for (const testCase of cases.filter(path.accepts).map(build)) {
    const rows = await path.toRows(testCase.requests);
    expect(rows).toHaveLength(testCase.requests.length);
    const context = diagnostics.createDiagnosticContext(rows);
    judged.push(...judge(testCase, rows.map((row) => diagnostics.diagnoseRequest(row, context))));
  }
  return { judged, result: score(judged) };
}

const percent = (value) => (value * 100).toFixed(1) + '%';
const mistakesOf = (judged) => judged
  .filter((item) => item.verdict !== 'correct' && item.verdict !== 'silent')
  .map((item) => item.verdict + ': ' + item.name + (item.top ? ' -> ' + item.top : ''));

// Accuracy and false assertions for each family of rules a case tests.
function byCategory(judged) {
  const groups = new Map();
  for (const item of judged) {
    const key = categoryOf(item.rule);
    groups.set(key, [...(groups.get(key) || []), item]);
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([key, items]) => {
    const result = score(items);
    return key + ' ' + result.correct + '/' + result.withCause + ' (' + result.wrongLikely + ' false of ' + result.requests + ')';
  });
}

function report(title, { judged, result }, listed = mistakesOf(judged)) {
  return [
    title + ': ' + result.requests + ' labelled requests (' + result.withCause + ' with a cause, ' +
      result.unnameable + ' of them outside the rules; ' + result.withoutCause + ' without)',
    '  accuracy of the first finding: ' + percent(result.accuracy) + ' (' + result.correct + '/' + result.withCause + ')',
    '  false assertions (wrong and "likely"): ' + percent(result.falseAssertionRate) + ' (' + result.wrongLikely + '/' + result.requests + ')',
    '  wrong but hedged ("possible"): ' + percent(result.hedgedWrongRate) + ' (' + result.wrongPossible + '/' + result.requests + ')',
    '  missed: ' + result.missed + ', true but coarser: ' + result.coarser + ', rightly silent: ' + result.silent,
    '  by category, correct/with a cause: ' + byCategory(judged).join('; '),
    ...listed.map((line) => '    ' + line),
  ].join('\n');
}

// Every request the rules do not get right, by path. A rule change that moves
// a request in or out of these lists has to change them here, in the open.
//
// The rules of 1.23.0 scored on this set, before they were corrected against
// it (accuracy, false assertions): HAR 87.1%, 6.1%; SAZ 100.0%, 9.1%;
// sanitized HAR 81.1%, 4.5%.
const OUTSIDE_THE_RULES = [
  'missed: blocked by the content security policy of the page',
  'missed: response that could not be decoded',
  'missed: response that is not HTTP',
  'missed: unsafe port',
  'missed: failure with no code and no status',
  'missed: free text in place of an error code',
];
// A failure the browser reports as net::ERR_FAILED, with nothing in the
// headers that shows why.
const UNEXPLAINED_FAILURES = [
  'missed: failed same-origin POST',
  'missed: failure on an origin the server allows',
  'missed: failure on a server that allows every origin',
];
// The price of leaving the steps of a sign-in unnamed: a rejected password
// that the next try corrects looks like one more step.
const WRONG_PASSWORD = 'missed: wrong Basic password, then the right one';
// The page redirect of a first visit and of an expired session look the same.
const FIRST_VISIT = 'wrong-possible: first visit of a signed-out user -> auth-redirect';
const NO_ANSWER = [
  'missed: failed request in a HAR without error codes',
  FIRST_VISIT,
  'missed: request that never got an answer and has no error',
];
const KNOWN_MISTAKES = {
  har: [
    ...OUTSIDE_THE_RULES,
    ...UNEXPLAINED_FAILURES,
    WRONG_PASSWORD,
    ...NO_ANSWER,
  ],
  saz: [WRONG_PASSWORD, FIRST_VISIT],
  // Sanitizing removes origins, challenge schemes, request headers that are
  // no settings, server names and the reason after an error code, and with
  // them the evidence of some rules.
  sanitized: [
    'missed: cross-origin resource policy with its reason',
    ...OUTSIDE_THE_RULES.slice(0, 4),
    // A sanitized HAR keeps an error only when it is a net::ERR_* code.
    'missed: error text of another browser',
    ...OUTSIDE_THE_RULES.slice(4),
    'missed: response without Access-Control-Allow-Origin',
    'missed: response that allows another origin',
    'missed: allowed origin written with a trailing slash',
    'missed: request from a sandboxed frame',
    'missed: wildcard answer to a request with cookies',
    ...UNEXPLAINED_FAILURES,
    'wrong-possible: block page of a filtering proxy -> access-denied',
    'missed: API call with an expired token, retried after a refresh',
    WRONG_PASSWORD,
    'wrong-possible: expired session of a script call in a HAR without resource types -> auth-redirect',
    ...NO_ANSWER,
  ],
};
// The targets of the diagnosis engine. Each path has to meet both.
const MIN_ACCURACY = 0.5;
const MAX_FALSE_ASSERTION_RATE = 0.02;

const labelledOf = (cases) => cases.flatMap((testCase) => testCase.requests.filter((request) => 'cause' in request)
  .map((request) => ({ ...testCase, cause: request.cause })));

describe('the validation set', () => {
  const cases = listCases();
  const labelled = labelledOf(cases);

  test('names every rule as the cause of at least one request', () => {
    const named = new Set(labelledOf(listCases([...CASES, ...STAGE_3_CASES])).map((item) => item.cause));
    expect(diagnostics.DIAGNOSIS_IDS.filter((id) => !named.has(id))).toEqual([]);
  });

  // The first set is the yardstick of earlier stages. A stage may add to the
  // harder set below; it does not relabel or drop what is here.
  test('keeps the first set as it was', () => {
    expect(cases).toHaveLength(182);
    expect(labelled).toHaveLength(198);
    const causes = labelled.map((item) => String(item.cause)).sort();
    const count = (test) => causes.filter(test).length;
    expect([count((cause) => cause === 'null'), count((cause) => cause.startsWith('other:'))]).toEqual([66, 11]);
  });

  test('holds requests with a cause, without one, and ones that only look wrong', () => {
    const kinds = (kind) => cases.filter((testCase) => testCase.kind === kind).length;
    expect(kinds('problem')).toBeGreaterThanOrEqual(80);
    expect(kinds('normal')).toBeGreaterThanOrEqual(8);
    expect(kinds('confusing')).toBeGreaterThanOrEqual(40);
    expect(labelled.filter((item) => item.cause === null).length).toBeGreaterThanOrEqual(50);
    expect(new Set(cases.map((testCase) => testCase.name)).size).toBe(cases.length);
  });

  test('labels a cause only with a finding ID or as outside the rules', () => {
    const unknown = labelled.map((item) => item.cause)
      .filter((cause) => cause !== null && !cause.startsWith('other:') && !diagnostics.DIAGNOSIS_IDS.includes(cause));
    expect(unknown).toEqual([]);
  });
});

describe('measured on the validation set', () => {
  for (const [key, path] of Object.entries(PATHS)) {
    test(path.title, async () => {
      const measured = await measure(path);
      console.log(report(path.title, measured));
      expect(mistakesOf(measured.judged)).toEqual(KNOWN_MISTAKES[key]);
      expect(measured.result.accuracy).toBeGreaterThanOrEqual(MIN_ACCURACY);
      expect(measured.result.falseAssertionRate).toBeLessThan(MAX_FALSE_ASSERTION_RATE);
    }, 30000);
  }
});

// The cases of stage 3 were labelled before the rules ran on them. What the
// rules get wrong stays here, with the reason, and the label stays as it is.
//
// Stage 4 narrowed the rules behind the false assertions of this set: a session
// probe, a held answer, and a callback whose redirect was not captured. Two are
// left, and neither can be told from its look-alike by what a capture holds:
//   - a server answers 413 to an upload and closes, and the browser reports
//     the reset alone;
//   - a posted SAML response is redacted, so nothing says whether it reported a
//     failure or the app failed on a good one.
const CUT_UPLOAD = 'upload that the server cuts off -> connection-dropped';
const REDACTED_SAML = 'SAML failure that the app answers with a server error -> server-error';
const likely = (line) => 'wrong-likely: ' + line;
// A posted error whose sender is not known is not read.
const STAGE_3_ALONE = 'missed: refused sign-in posted to the app as a form';
const STAGE_3_SHARED = [
  'missed: error page that the identity provider shows itself',
  'wrong-possible: SAML response that the app does not accept -> access-denied',
  'missed: refused token request sent as JSON',
  'coarser: missing scope that only the body of the answer names -> access-denied',
  'wrong-possible: probe for a feature the account does not have -> access-denied',
  'missed: API call sent to a company sign-in page with a SAML request',
  'wrong-possible: authorization request that the user started from the app -> auth-redirect',
  'missed: oversized headers that the server only calls a bad request',
];
const STAGE_3_UNEXPLAINED = [
  'missed: failure of a request with cookies that the answer allows',
  'missed: failure after a preflight that was accepted',
];
const STAGE_3_MISTAKES = {
  har: [STAGE_3_ALONE, ...STAGE_3_SHARED, likely(CUT_UPLOAD), ...STAGE_3_UNEXPLAINED],
  saz: [STAGE_3_ALONE, ...STAGE_3_SHARED],
  // Query values, posted forms, challenges, cookies and origins are redacted,
  // and with them the evidence of every sign-in flow rule of stage 3.
  sanitized: [
    'missed: consent refused at the identity provider',
    'missed: consent refused at the identity provider',
    'missed: refused sign-in posted to the app as a form',
    'missed: scope that the authorization server does not know',
    'missed: authorization server that is not available',
    'missed: error returned in the fragment of the redirect',
    'missed: callback with an error that the app answers with a server error',
    STAGE_3_SHARED[0],
    'missed: sign-in page that returns an error to a callback that then fails',
    'missed: sign-in page that returns an error to a callback that then fails',
    'missed: refused sign-in that the sign-in page posts to the app',
    'missed: SAML sign-in that the identity provider refused',
    'missed: SAML request that the identity provider could not accept',
    likely(REDACTED_SAML),
    STAGE_3_SHARED[1],
    'missed: refresh token that expired',
    'missed: authorization code that was used twice',
    'coarser: client with a wrong secret -> auth-required',
    STAGE_3_SHARED[2],
    'coarser: conditional access that asks for a new sign-in -> auth-required',
    'coarser: API that asks for a stronger sign-in -> auth-required',
    'coarser: token without the scope the API needs -> access-denied',
    ...STAGE_3_SHARED.slice(3),
    likely(CUT_UPLOAD),
    'missed: answer that names the origin and allows no credentials',
    ...STAGE_3_UNEXPLAINED,
    'missed: expired token whose renewal is refused',
    'coarser: claims challenge whose new token is refused -> auth-required',
    'missed: claims challenge whose new token is refused',
  ],
};

describe('measured on the cases of stage 3', () => {
  const cases = listCases(STAGE_3_CASES);

  test('holds causes, requests without one and ones that only look wrong', () => {
    const labelled = labelledOf(cases);
    expect(new Set([...CASES, ...STAGE_3_CASES].map((testCase) => testCase.name)).size).toBe(CASES.length + STAGE_3_CASES.length);
    expect(labelled.filter((item) => item.cause === null).length).toBeGreaterThanOrEqual(20);
    expect(cases.filter((testCase) => testCase.kind === 'confusing').length).toBeGreaterThanOrEqual(12);
    const unknown = labelled.map((item) => item.cause)
      .filter((cause) => cause !== null && !cause.startsWith('other:') && !diagnostics.DIAGNOSIS_IDS.includes(cause));
    expect(unknown).toEqual([]);
  });

  for (const [key, path] of Object.entries(PATHS)) {
    test(path.title, async () => {
      const measured = await measure(path, cases);
      console.log(report('stage 3 cases, ' + path.title, measured));
      expect(mistakesOf(measured.judged)).toEqual(STAGE_3_MISTAKES[key]);
    }, 30000);
  }
});

// The cases of stage 4 were labelled by an author who had not seen the rules.
// The rules of stage 3 scored on them (accuracy, false assertions): HAR 92.3%,
// 24.0%; SAZ 91.3%, 26.1%; sanitized HAR 73.1%, 26.0%. The first version of the
// rules of stage 4, written before these cases were read: HAR 88.5%, 16.0%; SAZ
// 87.0%, 17.4%; sanitized HAR 61.5%, 16.0%. The rules were then corrected
// against the cases, so what the test measures now is no blind score.
//
// Left as they are: a refused renewal looks the same for a guest and for a
// session that ended, and only one word of an address hints at the wait for a
// phone.
const STAGE_4_FALSE = [
  likely('session renewal tried at start by a guest -> auth-required'),
  likely('sign-in by phone that waits for the scan -> slow-server'),
];
const STAGE_4_MISTAKES = {
  har: STAGE_4_FALSE,
  saz: STAGE_4_FALSE,
  // The error of the callback is redacted, and no cause is named without it.
  sanitized: [
    ...STAGE_4_FALSE,
    'missed: refused consent that the callback answers with a server error',
    'missed: refused consent that the callback answers with a server error',
    'missed: refused sign-in at a sign-in proxy, captured alone',
    'missed: unknown scope that the callback answers with a bad request',
    'missed: unknown scope that the callback answers with a bad request',
    'missed: client that may not use this flow, callback captured alone',
    'missed: sign-in error that arrives while the app is down',
  ],
};

describe('measured on the cases of stage 4', () => {
  const cases = listCases(STAGE_4_CASES);

  test('holds problems and look-alikes under names and labels of their own', () => {
    const all = [...CASES, ...STAGE_3_CASES, ...STAGE_4_CASES];
    expect(new Set(all.map((testCase) => testCase.name)).size).toBe(all.length);
    const labelled = labelledOf(cases);
    expect(labelled.filter((item) => item.cause === null).length).toBeGreaterThanOrEqual(20);
    expect(labelled.filter((item) => item.cause !== null && !diagnostics.DIAGNOSIS_IDS.includes(item.cause))).toEqual([]);
  });

  for (const [key, path] of Object.entries(PATHS)) {
    test(path.title, async () => {
      const measured = await measure(path, cases);
      console.log(report('stage 4 cases, ' + path.title, measured));
      expect(mistakesOf(measured.judged)).toEqual(STAGE_4_MISTAKES[key]);
    }, 30000);
  }
});

const harOf = (requests, tweak) => JSON.stringify({
  log: { version: '1.2', creator: { name: 'synthetic', version: '1' }, pages: [], entries: requests.map((request) => tweak(toHarEntry(request), request)) },
});
const VARIANT_PATHS = {
  har: { title: 'HAR import', accepts: () => true, toRows: (requests, profile) => importHar(harOf(requests, profile.entry)) },
  sanitized: {
    title: 'sanitized HAR, exported and imported again',
    accepts: () => true,
    toRows: async (requests, profile) =>
      importHar(JSON.stringify(np.sanitizeHar(np.buildHarLogFromRows(await importHar(harOf(requests, profile.entry)))))),
  },
  saz: { title: 'SAZ import', accepts: fitsSaz, toRows: (requests) => importSaz(requests) },
  // Without timers nothing is known about the time between two sessions.
  untimed: { title: 'SAZ import without session timers', accepts: fitsSaz, toRows: (requests) => importSaz(requests, false) },
};
// Every case of both sets, written again by each profile. The numbers are
// [labelled requests, correct, missed, true but coarser, wrong and hedged], then every false
// assertion by name. A rule change that moves one has to change it here.
//
// The download is a case of the first set: a request that Chromium marks as
// canceled, after a wait of nearly twelve seconds. A writer without error
// codes leaves a slow answer, and the label says that nothing is wrong.
const UNMARKED_DOWNLOAD = 'long download stopped after the server had answered -> slow-server';
// The background of a variant holds a good answer of the same address five
// minutes before the case. For the session probe that tells another story: a
// user was known, and then no more. The rules name the ended session, which is
// the common failure, and the label of the case stays, so each variant counts
// one false assertion.
const PROBE = 'session probe of a visitor who is not signed in -> auth-required';
const VARIANTS = [
  ['chromium', 'har', [281, 164, 19, 1, 4], [PROBE, CUT_UPLOAD]],
  ['chromium', 'sanitized', [281, 132, 43, 6, 6], [REDACTED_SAML, PROBE, CUT_UPLOAD]],
  ['chromium', 'saz', [194, 102, 6, 1, 4], [PROBE]],
  // No duration is known, so no wait is called slow.
  ['chromium', 'untimed', [194, 80, 22, 1, 10], [PROBE]],
  ['firefox', 'har', [280, 106, 78, 1, 4], [UNMARKED_DOWNLOAD, PROBE]],
  ['playwright', 'har', [280, 116, 67, 1, 4], [UNMARKED_DOWNLOAD, PROBE, CUT_UPLOAD]],
  ['plain', 'har', [280, 97, 78, 1, 13], [UNMARKED_DOWNLOAD, PROBE]],
  ['plain', 'sanitized', [280, 73, 94, 6, 15], [UNMARKED_DOWNLOAD, REDACTED_SAML, PROBE]],
];
// The first set alone met 0% on every path. On the harder set the share of
// false assertions has to stay under this for all variants together.
const MAX_VARIANT_FALSE_ASSERTION_RATE = 0.01;

describe('measured on variants of every case', () => {
  const cases = listCases([...CASES, ...STAGE_3_CASES]);
  const totals = [];

  for (const [profileKey, pathKey, numbers, falseAssertions] of VARIANTS) {
    const profile = PROFILES[profileKey];
    const path = VARIANT_PATHS[pathKey];
    test(profile.title + ': ' + path.title, async () => {
      const measured = await measure(
        { accepts: (testCase) => profile.accepts(testCase) && path.accepts(testCase), toRows: (requests) => path.toRows(requests, profile) },
        cases,
        (testCase) => buildVariant(testCase, profileKey),
      );
      totals.push(...measured.judged);
      const wrong = (verdict) => measured.judged.filter((item) => item.verdict === verdict).map((item) => item.name + ' -> ' + item.top);
      console.log(report(profile.title + ', ' + path.title, measured,
        [...wrong('wrong-likely').map((line) => 'wrong-likely: ' + line), ...wrong('wrong-possible').map((line) => 'wrong-possible: ' + line)]));
      const { requests, correct, missed, coarser, wrongPossible } = measured.result;
      expect(wrong('wrong-likely')).toEqual(falseAssertions.map((name) => name.replace(' ->', ' [' + profileKey + '] ->')));
      expect([requests, correct, missed, coarser, wrongPossible]).toEqual(numbers);
    }, 60000);
  }

  test('all variants together', () => {
    expect(totals.length).toBeGreaterThan(0);
    console.log(report('all variants', { judged: totals, result: score(totals) }, []));
    expect(totals).toHaveLength(VARIANTS.reduce((sum, [, , [requests]]) => sum + requests, 0));
    expect(score(totals).falseAssertionRate).toBeLessThan(MAX_VARIANT_FALSE_ASSERTION_RATE);
  });
});
