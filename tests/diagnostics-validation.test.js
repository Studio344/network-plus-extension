/**
 * Diagnosis validation: how often the first finding names the labelled cause,
 * and how often it asserts a wrong one, on files that go through the same
 * functions as an import in the panel.
 */

const fflate = require('../vendor/fflate');
const np = require('../panel.js');
const diagnostics = require('../diagnostics.js');
const { listCases, toHarText, toSazSession, fitsSaz, judge, score } = require('./helpers/diagnostic-validation.js');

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
async function importSaz(requests) {
  const files = {};
  requests.forEach((request, index) => {
    const id = String(index + 1).padStart(3, '0');
    const session = toSazSession(request);
    files['raw/' + id + '_c.txt'] = encode(session.client);
    files['raw/' + id + '_s.txt'] = encode(session.server);
    files['raw/' + id + '_m.xml'] = encode(session.metadata);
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

async function measure(path) {
  const judged = [];
  for (const testCase of listCases().filter(path.accepts)) {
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

function report(title, { judged, result }) {
  return [
    title + ': ' + result.requests + ' labelled requests (' + result.withCause + ' with a cause, ' +
      result.unnameable + ' of them outside the rules; ' + result.withoutCause + ' without)',
    '  accuracy of the first finding: ' + percent(result.accuracy) + ' (' + result.correct + '/' + result.withCause + ')',
    '  false assertions (wrong and "likely"): ' + percent(result.falseAssertionRate) + ' (' + result.wrongLikely + '/' + result.requests + ')',
    '  wrong but hedged ("possible"): ' + percent(result.hedgedWrongRate) + ' (' + result.wrongPossible + '/' + result.requests + ')',
    '  missed: ' + result.missed + ', rightly silent: ' + result.silent,
    ...mistakesOf(judged).map((line) => '    ' + line),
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
  'missed: error text of another browser',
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
    'missed: wildcard answer to a request with cookies',
    'missed: request whose preflight failed',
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
    ...OUTSIDE_THE_RULES,
    'missed: response without Access-Control-Allow-Origin',
    'missed: response that allows another origin',
    'missed: allowed origin written with a trailing slash',
    'missed: request from a sandboxed frame',
    'missed: wildcard answer to a request with cookies',
    'missed: request whose preflight failed',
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

describe('the validation set', () => {
  const cases = listCases();
  const labelled = cases.flatMap((testCase) => testCase.requests.filter((request) => 'cause' in request)
    .map((request) => ({ ...testCase, cause: request.cause })));

  test('names every rule as the cause of at least one request', () => {
    const named = new Set(labelled.map((item) => item.cause));
    expect(diagnostics.DIAGNOSIS_IDS.filter((id) => !named.has(id))).toEqual([]);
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
