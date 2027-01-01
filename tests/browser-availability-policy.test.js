const fs = require('fs');
const path = require('path');
const vm = require('vm');

const browserSuitePath = path.join(__dirname, 'status-summary-browser.test.js');
const browserSuiteSource = fs.readFileSync(browserSuitePath, 'utf8');
const qualityGatesPath = path.join(__dirname, '..', '.github', 'workflows', 'quality-gates.yml');
const qualityGatesSource = fs.readFileSync(qualityGatesPath, 'utf8');
const TOOLBAR_FOCUS_JOURNEY_TITLE = 'constrained toolbar prioritizes actions while preserving local overflow access';
const STATUS_WORKSPACE_JOURNEY_TITLE =
  'narrow sample status disclosure preserves the evidence workspace and interaction state';
const GRID_FOCUS_JOURNEY_TITLE =
  'request-grid focus allowance matches the painted outline without disrupting pointer sorting or resizing';
const SEPARATOR_FOCUS_JOURNEY_TITLE =
  'workbench separators preserve inset focus rings across responsive themes and resizing inputs';
const BROWSER_POLICY_GUARD_CONTRACT = 'browser availability source-contract policy pin';
const BROWSER_POLICY_GUARD_COMMAND = 'npm test -- --no-coverage tests/browser-availability-policy.test.js';
const BROWSER_POLICY_GUARD_STEP_NAME = 'Run browser source-contract policy';
const BROWSER_POLICY_GUARD_STEP_SOURCE = [
  `      - name: ${BROWSER_POLICY_GUARD_STEP_NAME}`,
  `        run: ${BROWSER_POLICY_GUARD_COMMAND}`,
].join('\n');
const REVERSE_TOOLBAR_FOCUS_CONTRACT = 'reverse-direction toolbar focus containment';
const SYNCHRONOUS_TOOLBAR_FOCUS_SCROLL_CONTRACT = 'synchronous toolbar keyboard focus-scroll timing';
const JAVASCRIPT_IDENTIFIER_PATTERN = '[A-Za-z_$][\\w$]*';

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const createBrowserPolicyGuardDiagnostic = (message) => `${BROWSER_POLICY_GUARD_CONTRACT}: ${message}`;

const evaluateBrowserSuite = (source, environment) => {
  const registrations = [];
  const testApi = (title, callback) => registrations.push({ callback, skipped: false, title });
  testApi.skip = (title, callback) => registrations.push({ callback, skipped: true, title });

  const mockedFs = Object.create(fs);
  mockedFs.accessSync = () => {
    throw new Error('No executable browser is available.');
  };

  vm.runInNewContext(
    source,
    {
      __dirname: path.dirname(browserSuitePath),
      process: { env: environment },
      require: (request) => (request === 'fs' ? mockedFs : require(request)),
      test: testApi,
    },
    { filename: browserSuitePath },
  );

  return registrations;
};

const evaluateBrowserSuiteRegistration = (environment) =>
  evaluateBrowserSuite(browserSuiteSource, environment).map(({ skipped, title }) => ({ skipped, title }));

const getViewportDeclaration = (source, constantName) => {
  const declarationPattern = new RegExp(`\\bconst\\s+${escapeRegex(constantName)}\\s*=\\s*\\[([^\\]]*)\\]\\s*;`, 'g');
  const declarations = Array.from(source.matchAll(declarationPattern));
  if (declarations.length !== 1) {
    throw new Error(`${constantName} must have exactly one literal array declaration.`);
  }

  return {
    body: declarations[0][1],
    index: declarations[0].index,
    source: declarations[0][0],
  };
};

const getDeclaredViewportWidths = (source, constantName) => {
  const declaration = getViewportDeclaration(source, constantName);
  if (!/^\s*\d+(?:\s*,\s*\d+)*\s*,?\s*$/.test(declaration.body)) {
    throw new Error(`${constantName} must contain only decimal integer viewport widths in its literal array.`);
  }

  return declaration.body.match(/\d+/g).map(Number);
};

const assertExactViewportWidths = (source, constantName, expectedWidths) => {
  const actualWidths = getDeclaredViewportWidths(source, constantName);
  if (
    actualWidths.length !== expectedWidths.length ||
    actualWidths.some((width, index) => width !== expectedWidths[index])
  ) {
    throw new Error(
      `${constantName} must declare exactly [${expectedWidths.join(', ')}]; received [${actualWidths.join(', ')}].`,
    );
  }
};

const assertJourneyConsumesViewportWidths = (source, journeyTitle, constantName) => {
  const journey = evaluateBrowserSuite(source, {}).find(
    ({ title, callback }) => title === journeyTitle && typeof callback === 'function',
  );
  if (!journey) {
    throw new Error(`${constantName} cannot be verified because "${journeyTitle}" is not registered.`);
  }

  const directLoop = new RegExp(
    `for\\s*\\(\\s*const\\s+${JAVASCRIPT_IDENTIFIER_PATTERN}\\s+of\\s+${escapeRegex(constantName)}\\s*\\)`,
  );
  if (!directLoop.test(Function.prototype.toString.call(journey.callback))) {
    throw new Error(`${constantName} must be consumed directly by "${journeyTitle}".`);
  }
};

const requireSourceMatch = (source, pattern, contractName, requirementName) => {
  const match = source.match(pattern);
  if (!match) {
    throw new Error(`${contractName}: missing ${requirementName}.`);
  }
  return match;
};

const getActiveNamedWorkflowSteps = (source, stepName) => {
  const lines = source.split(/\r?\n/);
  const stepHeaderPattern = new RegExp(`^(?<indent> *)- +name: *${escapeRegex(stepName)} *$`);

  return lines.flatMap((line, startIndex) => {
    const header = line.match(stepHeaderPattern);
    if (!header) return [];

    const nextStepPattern = new RegExp(`^${escapeRegex(header.groups.indent)}- +`);
    const relativeEndIndex = lines.slice(startIndex + 1).findIndex((candidate) => nextStepPattern.test(candidate));
    const endIndex = relativeEndIndex < 0 ? lines.length : startIndex + relativeEndIndex + 1;
    return [{ lines: lines.slice(startIndex, endIndex) }];
  });
};

const assertBrowserPolicyGuardPinned = (source) => {
  const matchingSteps = getActiveNamedWorkflowSteps(source, BROWSER_POLICY_GUARD_STEP_NAME);
  if (matchingSteps.length !== 1) {
    throw new Error(
      createBrowserPolicyGuardDiagnostic(
        `quality-gates.yml must contain exactly one active "${BROWSER_POLICY_GUARD_STEP_NAME}" step; ` +
          `received ${matchingSteps.length}.`,
      ),
    );
  }

  const activeProperties = matchingSteps[0].lines
    .slice(1)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
  if (activeProperties.some((line) => /^continue-on-error\s*:/.test(line))) {
    throw new Error(
      createBrowserPolicyGuardDiagnostic(`"${BROWSER_POLICY_GUARD_STEP_NAME}" must not declare continue-on-error.`),
    );
  }
  if (activeProperties.some((line) => /^if\s*:/.test(line))) {
    throw new Error(createBrowserPolicyGuardDiagnostic(`"${BROWSER_POLICY_GUARD_STEP_NAME}" must not declare if.`));
  }

  const runProperties = activeProperties.filter((line) => /^run\s*:/.test(line));
  const runCommand = runProperties[0]?.match(/^run\s*:\s*(.*)$/)?.[1];
  if (runProperties.length !== 1 || runCommand !== BROWSER_POLICY_GUARD_COMMAND) {
    throw new Error(
      createBrowserPolicyGuardDiagnostic(
        `"${BROWSER_POLICY_GUARD_STEP_NAME}" must run exactly "${BROWSER_POLICY_GUARD_COMMAND}".`,
      ),
    );
  }
  if (activeProperties.length !== 1) {
    throw new Error(
      createBrowserPolicyGuardDiagnostic(`"${BROWSER_POLICY_GUARD_STEP_NAME}" must contain only name and run.`),
    );
  }
};

const assertToolbarReverseFocusContract = (source) => {
  const journey = evaluateBrowserSuite(source, {}).find(
    ({ title, callback }) => title === TOOLBAR_FOCUS_JOURNEY_TITLE && typeof callback === 'function',
  );
  if (!journey) {
    throw new Error(`${REVERSE_TOOLBAR_FOCUS_CONTRACT}: "${TOOLBAR_FOCUS_JOURNEY_TITLE}" is not registered.`);
  }

  const callbackSource = Function.prototype.toString.call(journey.callback);
  const reverseOrderMatch = requireSourceMatch(
    callbackSource,
    new RegExp(
      `\\bconst\\s+(?<reverseOrder>${JAVASCRIPT_IDENTIFIER_PATTERN})\\s*=\\s*` +
        `(?<forwardOrder>${JAVASCRIPT_IDENTIFIER_PATTERN})\\s*\\.\\s*slice\\s*\\(\\s*\\)` +
        `\\s*\\.\\s*reverse\\s*\\(\\s*\\)\\s*;`,
    ),
    REVERSE_TOOLBAR_FOCUS_CONTRACT,
    'exact reverse action order',
  );
  const reverseOrderName = reverseOrderMatch.groups.reverseOrder;
  const forwardOrderName = reverseOrderMatch.groups.forwardOrder;

  requireSourceMatch(
    callbackSource,
    new RegExp(
      `for\\s*\\(\\s*const\\s+${JAVASCRIPT_IDENTIFIER_PATTERN}\\s+of\\s+` +
        `${escapeRegex(forwardOrderName)}\\s*\\)\\s*\\{\\s*` +
        `await\\s+pressKey\\s*\\(\\s*${JAVASCRIPT_IDENTIFIER_PATTERN}\\s*,\\s*['"]Tab['"]\\s*,` +
        `\\s*['"]Tab['"]\\s*,\\s*9\\s*,?\\s*\\)\\s*;`,
    ),
    REVERSE_TOOLBAR_FOCUS_CONTRACT,
    'exact reverse action order',
  );

  const reverseTraceMatch = requireSourceMatch(
    callbackSource,
    new RegExp(
      `\\bconst\\s+(?<reverseTrace>${JAVASCRIPT_IDENTIFIER_PATTERN})\\s*=\\s*\\[\\s*\\]\\s*;\\s*` +
        `for\\s*\\(\\s*const\\s+(?<expectedAction>${JAVASCRIPT_IDENTIFIER_PATTERN})\\s+of\\s+` +
        `${escapeRegex(reverseOrderName)}\\s*\\)\\s*\\{[\\s\\S]*?` +
        `\\bconst\\s+(?<traceEntry>${JAVASCRIPT_IDENTIFIER_PATTERN})\\s*=\\s*await\\s+` +
        `${JAVASCRIPT_IDENTIFIER_PATTERN}\\s*\\(\\s*\\)\\s*;[\\s\\S]*?` +
        `expect\\s*\\(\\s*\\k<traceEntry>\\.id\\s*\\)\\s*\\.\\s*toBe\\s*` +
        `\\(\\s*\\k<expectedAction>\\s*\\)\\s*;[\\s\\S]*?` +
        `\\k<reverseTrace>\\s*\\.\\s*push\\s*\\(\\s*\\{\\s*\\.\\.\\.\\s*` +
        `\\k<traceEntry>\\s*,\\s*(?:width|width\\s*:\\s*${JAVASCRIPT_IDENTIFIER_PATTERN})\\s*,` +
        `\\s*direction\\s*:\\s*['"]reverse['"]\\s*,?\\s*\\}\\s*\\)\\s*;`,
    ),
    REVERSE_TOOLBAR_FOCUS_CONTRACT,
    'reverse trace capture',
  );
  const reverseTraceName = reverseTraceMatch.groups.reverseTrace;

  requireSourceMatch(
    reverseTraceMatch[0],
    new RegExp(
      `await\\s+pressKey\\s*\\(\\s*${JAVASCRIPT_IDENTIFIER_PATTERN}\\s*,\\s*['"]Tab['"]\\s*,` +
        `\\s*['"]Tab['"]\\s*,\\s*9\\s*,\\s*8\\s*,?\\s*\\)\\s*;`,
    ),
    REVERSE_TOOLBAR_FOCUS_CONTRACT,
    'real Shift+Tab traversal',
  );

  requireSourceMatch(
    callbackSource,
    new RegExp(
      `assertToolbarFocusContainment\\s*\\(\\s*${JAVASCRIPT_IDENTIFIER_PATTERN}\\s*\\.\\s*` +
        `${escapeRegex(reverseTraceName)}\\s*,\\s*REVERSE_TOOLBAR_FOCUS_CONTRACT\\s*,?\\s*\\)\\s*;`,
    ),
    REVERSE_TOOLBAR_FOCUS_CONTRACT,
    'production reverse containment assertion',
  );

  const mutationMatch = requireSourceMatch(
    callbackSource,
    new RegExp(
      `\\bconst\\s+(?<mutationTrace>${JAVASCRIPT_IDENTIFIER_PATTERN})\\s*=\\s*\\[\\s*\\]\\s*;` +
        `\\s*try\\s*\\{[\\s\\S]*?\\bconst\\s+(?<lockedOffset>${JAVASCRIPT_IDENTIFIER_PATTERN})` +
        `\\s*=\\s*(?<toolbar>${JAVASCRIPT_IDENTIFIER_PATTERN})\\.scrollWidth\\s*-\\s*` +
        `\\k<toolbar>\\.clientWidth\\s*;[\\s\\S]*?` +
        `window\\.__reverseToolbarOriginalScrollIntoView\\s*=\\s*` +
        `Element\\.prototype\\.scrollIntoView\\s*;\\s*` +
        `\\bconst\\s+(?<originalScroll>${JAVASCRIPT_IDENTIFIER_PATTERN})\\s*=\\s*` +
        `Element\\.prototype\\.scrollIntoView\\s*;\\s*` +
        `Element\\.prototype\\.scrollIntoView\\s*=\\s*function\\s*\\(\\s*` +
        `(?<options>${JAVASCRIPT_IDENTIFIER_PATTERN})\\s*,?\\s*\\)\\s*\\{\\s*` +
        `if\\s*\\(\\s*\\k<toolbar>\\.contains\\s*\\(\\s*this\\s*\\)\\s*\\)\\s*\\{\\s*` +
        `\\k<toolbar>\\.scrollLeft\\s*=\\s*\\k<lockedOffset>\\s*;`,
    ),
    REVERSE_TOOLBAR_FOCUS_CONTRACT,
    'one-sided focus-scroll mutation',
  );
  const mutationTraceName = mutationMatch.groups.mutationTrace;

  requireSourceMatch(
    callbackSource,
    new RegExp(
      `expect\\s*\\(\\s*\\(\\s*\\)\\s*=>\\s*assertToolbarFocusContainment\\s*\\(\\s*` +
        `${escapeRegex(mutationTraceName)}\\s*,\\s*REVERSE_TOOLBAR_FOCUS_CONTRACT\\s*,?\\s*\\)` +
        `\\s*,?\\s*\\)\\s*\\.\\s*toThrow\\s*\\(\\s*REVERSE_TOOLBAR_FOCUS_CONTRACT\\s*\\)\\s*;`,
    ),
    REVERSE_TOOLBAR_FOCUS_CONTRACT,
    'named mutation rejection',
  );
};

const assertSynchronousToolbarFocusScrollContract = (source) => {
  const journey = evaluateBrowserSuite(source, {}).find(
    ({ title, callback }) => title === TOOLBAR_FOCUS_JOURNEY_TITLE && typeof callback === 'function',
  );
  if (!journey) {
    throw new Error(
      `${SYNCHRONOUS_TOOLBAR_FOCUS_SCROLL_CONTRACT}: "${TOOLBAR_FOCUS_JOURNEY_TITLE}" is not registered.`,
    );
  }

  const callbackSource = Function.prototype.toString.call(journey.callback);
  const requirements = [
    {
      name: 'capture-phase event identity',
      pattern:
        /probe\.currentEventId = \+\+probe\.nextEventId;\s*},\s*\{ capture: true, signal: controller\.signal \},\s*\);\s*Element\.prototype\.scrollIntoView/,
    },
    {
      name: 'in-event scrollIntoView observation',
      pattern: /Element\.prototype\.scrollIntoView = function \(options\) \{[\s\S]*?eventId: probe\.currentEventId,/,
    },
    {
      name: 'exact focus timing trace',
      pattern:
        /TOOLBAR_FOCUS_VIEWPORT_WIDTHS\.flatMap\(\(width\) =>[\s\S]*?\[\.\.\.expectedTabOrder, \.\.\.reverseTabOrder\]/,
    },
    {
      name: 'production timing assertion',
      pattern: /assertSynchronousToolbarFocusScroll\(focusScrollTimingTrace\);/,
    },
  ];
  const missingRequirement = requirements.find(({ pattern }) => !pattern.test(callbackSource));
  if (missingRequirement) {
    throw new Error(`${SYNCHRONOUS_TOOLBAR_FOCUS_SCROLL_CONTRACT}: missing ${missingRequirement.name}.`);
  }
};

const replaceSourceOrThrow = (source, searchValue, replacement, mutationName) => {
  const mutatedSource = source.replace(searchValue, replacement);
  if (mutatedSource === source) {
    throw new Error(`Mutation fixture "${mutationName}" did not alter its source.`);
  }
  return mutatedSource;
};

const replaceViewportDeclaration = (source, constantName, replacement, mutationName) => {
  const declaration = getViewportDeclaration(source, constantName);
  return replaceSourceOrThrow(
    source,
    declaration.source,
    replacement,
    mutationName ?? `${constantName} declaration replacement`,
  );
};

const createViewportDeclaration = (constantName, widths) => `const ${constantName} = [${widths.join(', ')}];`;

const replaceViewportLoopIterable = (
  source,
  constantName,
  iterable,
  mutationName,
  formatLoop = (bindingName, replacementIterable) => `for (const ${bindingName} of ${replacementIterable})`,
) => {
  const directLoop = new RegExp(
    `for\\s*\\(\\s*const\\s+(${JAVASCRIPT_IDENTIFIER_PATTERN})\\s+of\\s+` + `${escapeRegex(constantName)}\\s*\\)`,
  );
  const loop = source.match(directLoop);
  if (!loop) {
    throw new Error(`Mutation fixture "${mutationName}" did not find ${constantName}'s direct loop.`);
  }
  return replaceSourceOrThrow(source, directLoop, formatLoop(loop[1], iterable), mutationName);
};

const mutateToolbarJourney = (source, mutationName, mutateCallback) => {
  const titleIndex = source.indexOf(`'${TOOLBAR_FOCUS_JOURNEY_TITLE}'`);
  const callbackStart = source.indexOf('async () => {', titleIndex);
  const callbackEnd = source.indexOf('\nbrowserTest(', callbackStart);
  if (titleIndex < 0 || callbackStart < 0 || callbackEnd < 0) {
    throw new Error(`Mutation fixture "${mutationName}" could not isolate the toolbar journey.`);
  }

  const callbackSource = source.slice(callbackStart, callbackEnd);
  const mutatedCallback = mutateCallback(callbackSource);
  if (mutatedCallback === callbackSource) {
    throw new Error(`Mutation fixture "${mutationName}" did not alter the toolbar journey.`);
  }
  return source.slice(0, callbackStart) + mutatedCallback + source.slice(callbackEnd);
};

const renameIdentifiers = (source, renames, mutationName) => {
  let renamedSource = source;
  for (const [currentName, replacementName] of Object.entries(renames)) {
    renamedSource = replaceSourceOrThrow(
      renamedSource,
      new RegExp(`\\b${escapeRegex(currentName)}\\b`, 'g'),
      replacementName,
      `${mutationName}: ${currentName}`,
    );
  }
  return renamedSource;
};

const createReverseOrderDerivationPattern = (reverseOrderName, forwardOrderName) =>
  new RegExp(
    `\\bconst\\s+${escapeRegex(reverseOrderName)}\\s*=\\s*` +
      `${escapeRegex(forwardOrderName)}\\s*\\.\\s*slice\\s*\\(\\s*\\)` +
      `\\s*\\.\\s*reverse\\s*\\(\\s*\\)\\s*;`,
  );

const replaceWithAlternateLayout = (source, pattern, layouts, mutationName) => {
  const currentLayout = source.match(pattern)?.[0];
  const replacement = layouts.find((layout) => layout !== currentLayout);
  if (!currentLayout || !replacement) {
    throw new Error(`Mutation fixture "${mutationName}" could not select an alternate layout.`);
  }
  return replaceSourceOrThrow(source, pattern, replacement, mutationName);
};

const VIEWPORT_CONTRACTS = [
  {
    constantName: 'TOOLBAR_VIEWPORT_WIDTHS',
    expectedWidths: [375, 500, 800, 801, 1254, 1255, 1280, 1500],
    journeyTitle: TOOLBAR_FOCUS_JOURNEY_TITLE,
  },
  {
    constantName: 'TOOLBAR_FOCUS_VIEWPORT_WIDTHS',
    expectedWidths: [375, 500, 800, 801, 1280],
    journeyTitle: TOOLBAR_FOCUS_JOURNEY_TITLE,
  },
  {
    constantName: 'GRID_FOCUS_VIEWPORT_WIDTHS',
    expectedWidths: [300, 375, 500, 800, 1280],
    journeyTitle: GRID_FOCUS_JOURNEY_TITLE,
  },
  {
    constantName: 'SEPARATOR_FOCUS_VIEWPORT_WIDTHS',
    expectedWidths: [320, 375, 414, 768, 800, 801, 1280],
    journeyTitle: SEPARATOR_FOCUS_JOURNEY_TITLE,
  },
  {
    constantName: 'STATUS_WORKSPACE_VIEWPORT_WIDTHS',
    expectedWidths: [320, 375, 414, 768, 1280],
    journeyTitle: STATUS_WORKSPACE_JOURNEY_TITLE,
  },
];

test('fails explicitly in CI when no browser executable is discoverable', () => {
  expect(() => evaluateBrowserSuiteRegistration({ CI: 'true' })).toThrow(
    'Real-browser regression tests require an executable Chrome or Edge in CI.',
  );
});

test('pins the browser source-contract policy to the required quality workflow', () => {
  expect(() => assertBrowserPolicyGuardPinned(qualityGatesSource)).not.toThrow();
});

test('policy invocation removal fails with a named pin diagnostic', () => {
  const mutatedWorkflow = replaceSourceOrThrow(
    qualityGatesSource,
    BROWSER_POLICY_GUARD_COMMAND,
    'npm test',
    'browser policy workflow invocation removal',
  );

  expect(() => assertBrowserPolicyGuardPinned(mutatedWorkflow)).toThrow(
    new Error(
      createBrowserPolicyGuardDiagnostic(
        `"${BROWSER_POLICY_GUARD_STEP_NAME}" must run exactly "${BROWSER_POLICY_GUARD_COMMAND}".`,
      ),
    ),
  );
});

test.each([
  {
    mutationName: 'commented-out step',
    replacement: BROWSER_POLICY_GUARD_STEP_SOURCE.split('\n')
      .map((line) => `      # ${line.slice(6)}`)
      .join('\n'),
    expectedDiagnostic: createBrowserPolicyGuardDiagnostic(
      `quality-gates.yml must contain exactly one active "${BROWSER_POLICY_GUARD_STEP_NAME}" step; received 0.`,
    ),
  },
  {
    mutationName: 'commented-out run command',
    replacement: [
      `      - name: ${BROWSER_POLICY_GUARD_STEP_NAME}`,
      `        # run: ${BROWSER_POLICY_GUARD_COMMAND}`,
    ].join('\n'),
    expectedDiagnostic: createBrowserPolicyGuardDiagnostic(
      `"${BROWSER_POLICY_GUARD_STEP_NAME}" must run exactly "${BROWSER_POLICY_GUARD_COMMAND}".`,
    ),
  },
  {
    mutationName: 'continue-on-error step',
    replacement: [
      `      - name: ${BROWSER_POLICY_GUARD_STEP_NAME}`,
      '        continue-on-error: true',
      `        run: ${BROWSER_POLICY_GUARD_COMMAND}`,
    ].join('\n'),
    expectedDiagnostic: createBrowserPolicyGuardDiagnostic(
      `"${BROWSER_POLICY_GUARD_STEP_NAME}" must not declare continue-on-error.`,
    ),
  },
  {
    mutationName: 'if false step',
    replacement: [
      `      - name: ${BROWSER_POLICY_GUARD_STEP_NAME}`,
      '        if: false',
      `        run: ${BROWSER_POLICY_GUARD_COMMAND}`,
    ].join('\n'),
    expectedDiagnostic: createBrowserPolicyGuardDiagnostic(`"${BROWSER_POLICY_GUARD_STEP_NAME}" must not declare if.`),
  },
  {
    mutationName: 'logical-OR success suffix',
    replacement: [
      `      - name: ${BROWSER_POLICY_GUARD_STEP_NAME}`,
      `        run: ${BROWSER_POLICY_GUARD_COMMAND} || true`,
    ].join('\n'),
    expectedDiagnostic: createBrowserPolicyGuardDiagnostic(
      `"${BROWSER_POLICY_GUARD_STEP_NAME}" must run exactly "${BROWSER_POLICY_GUARD_COMMAND}".`,
    ),
  },
  {
    mutationName: 'exit-zero success suffix',
    replacement: [
      `      - name: ${BROWSER_POLICY_GUARD_STEP_NAME}`,
      `        run: ${BROWSER_POLICY_GUARD_COMMAND}; exit 0`,
    ].join('\n'),
    expectedDiagnostic: createBrowserPolicyGuardDiagnostic(
      `"${BROWSER_POLICY_GUARD_STEP_NAME}" must run exactly "${BROWSER_POLICY_GUARD_COMMAND}".`,
    ),
  },
  {
    mutationName: 'echo-only command',
    replacement: [
      `      - name: ${BROWSER_POLICY_GUARD_STEP_NAME}`,
      `        run: echo "${BROWSER_POLICY_GUARD_COMMAND}"`,
    ].join('\n'),
    expectedDiagnostic: createBrowserPolicyGuardDiagnostic(
      `"${BROWSER_POLICY_GUARD_STEP_NAME}" must run exactly "${BROWSER_POLICY_GUARD_COMMAND}".`,
    ),
  },
])(
  '$mutationName fails with the exact workflow pin diagnostic',
  ({ expectedDiagnostic, mutationName, replacement }) => {
    const mutatedWorkflow = replaceSourceOrThrow(
      qualityGatesSource,
      BROWSER_POLICY_GUARD_STEP_SOURCE,
      replacement,
      mutationName,
    );

    expect(() => assertBrowserPolicyGuardPinned(mutatedWorkflow)).toThrow(new Error(expectedDiagnostic));
  },
);

test('locks toolbar branding coverage to both exact sides of the content breakpoint', () => {
  assertExactViewportWidths(browserSuiteSource, 'TOOLBAR_VIEWPORT_WIDTHS', [375, 500, 800, 801, 1254, 1255, 1280, 1500]);
});

test('locks toolbar focus coverage to narrow, stacked, and split layouts', () => {
  assertExactViewportWidths(browserSuiteSource, 'TOOLBAR_FOCUS_VIEWPORT_WIDTHS', [375, 500, 800, 801, 1280]);
});

test('locks request-grid focus coverage to narrow, stacked, and split layouts', () => {
  assertExactViewportWidths(browserSuiteSource, 'GRID_FOCUS_VIEWPORT_WIDTHS', [300, 375, 500, 800, 1280]);
});

test('locks separator focus coverage to acceptance widths and both sides of the responsive boundary', () => {
  assertExactViewportWidths(
    browserSuiteSource,
    'SEPARATOR_FOCUS_VIEWPORT_WIDTHS',
    [320, 375, 414, 768, 800, 801, 1280],
  );
});

test('locks sample status workspace coverage to every required narrow width and the wide control', () => {
  assertExactViewportWidths(browserSuiteSource, 'STATUS_WORKSPACE_VIEWPORT_WIDTHS', [320, 375, 414, 768, 1280]);
});

test.each(VIEWPORT_CONTRACTS)(
  '$constantName accepts equivalent multiline declaration and loop formatting',
  ({ constantName, expectedWidths, journeyTitle }) => {
    const multilineDeclaration = [
      'const',
      `  ${constantName}`,
      '  =',
      '  [',
      ...expectedWidths.map((width) => `    ${width},`),
      '  ];',
    ].join('\n');
    let reformattedSource = replaceViewportDeclaration(
      browserSuiteSource,
      constantName,
      multilineDeclaration,
      `${constantName} multiline declaration`,
    );
    reformattedSource = replaceViewportLoopIterable(
      reformattedSource,
      constantName,
      constantName,
      `${constantName} multiline loop`,
      (bindingName, iterable) => `for (\n        const ${bindingName}\n        of ${iterable}\n      )`,
    );

    expect(() => assertExactViewportWidths(reformattedSource, constantName, expectedWidths)).not.toThrow();
    expect(() => assertJourneyConsumesViewportWidths(reformattedSource, journeyTitle, constantName)).not.toThrow();
  },
);

const viewportDeclarationMutations = VIEWPORT_CONTRACTS.flatMap((contract) => {
  const { constantName, expectedWidths } = contract;
  return [
    {
      ...contract,
      mutationName: 'missing declaration',
      expectedDiagnostic: `${constantName} must have exactly one literal array declaration.`,
      mutateSource: (source) =>
        replaceViewportDeclaration(source, constantName, '', `${constantName} missing declaration`),
    },
    {
      ...contract,
      mutationName: 'renamed declaration',
      expectedDiagnostic: `${constantName} must have exactly one literal array declaration.`,
      mutateSource: (source) =>
        replaceViewportDeclaration(
          source,
          constantName,
          createViewportDeclaration(`${constantName}_RENAMED`, expectedWidths),
          `${constantName} renamed declaration`,
        ),
    },
    {
      ...contract,
      mutationName: 'narrowed declaration',
      expectedDiagnostic: `${constantName} must declare exactly [${expectedWidths.join(', ')}]; ` + 'received [1280].',
      mutateSource: (source) =>
        replaceViewportDeclaration(
          source,
          constantName,
          createViewportDeclaration(constantName, [1280]),
          `${constantName} narrowed declaration`,
        ),
    },
    {
      ...contract,
      mutationName: 'malformed declaration',
      expectedDiagnostic: `${constantName} must contain only decimal integer viewport widths in its literal array.`,
      mutateSource: (source) =>
        replaceViewportDeclaration(
          source,
          constantName,
          `const ${constantName} = [${expectedWidths.join(', ')}, viewportWidth];`,
          `${constantName} malformed declaration`,
        ),
    },
    {
      ...contract,
      mutationName: 'divergent declaration',
      expectedDiagnostic:
        `${constantName} must declare exactly [${expectedWidths.join(', ')}]; ` +
        `received [${expectedWidths.toReversed().join(', ')}].`,
      mutateSource: (source) =>
        replaceViewportDeclaration(
          source,
          constantName,
          createViewportDeclaration(constantName, expectedWidths.toReversed()),
          `${constantName} divergent declaration`,
        ),
    },
  ];
});

test.each(viewportDeclarationMutations)(
  '$constantName $mutationName fails with a named diagnostic',
  ({ constantName, expectedDiagnostic, expectedWidths, mutateSource }) => {
    const mutatedSource = mutateSource(browserSuiteSource);

    expect(() => assertExactViewportWidths(mutatedSource, constantName, expectedWidths)).toThrow(
      new Error(expectedDiagnostic),
    );
  },
);

const viewportLoopMutations = VIEWPORT_CONTRACTS.flatMap((contract) => {
  const { constantName, expectedWidths } = contract;
  return [
    {
      ...contract,
      mutationName: 'divergent literal loop',
      expectedDiagnostic: `${constantName} must be consumed directly by "${contract.journeyTitle}".`,
      mutateSource: (source) =>
        replaceViewportLoopIterable(
          source,
          constantName,
          `[${expectedWidths.toReversed().join(', ')}]`,
          `${constantName} divergent literal loop`,
        ),
    },
    {
      ...contract,
      mutationName: 'indirect alias loop',
      expectedDiagnostic: `${constantName} must be consumed directly by "${contract.journeyTitle}".`,
      mutateSource: (source) => {
        const aliasName = `${constantName}_COPY`;
        const sourceWithAlias = replaceViewportDeclaration(
          source,
          constantName,
          `${createViewportDeclaration(constantName, expectedWidths)}\n` + `const ${aliasName} = ${constantName};`,
          `${constantName} alias declaration`,
        );
        return replaceViewportLoopIterable(
          sourceWithAlias,
          constantName,
          aliasName,
          `${constantName} indirect alias loop`,
        );
      },
    },
  ];
});

test.each(viewportLoopMutations)(
  '$constantName $mutationName fails with a named diagnostic',
  ({ constantName, expectedDiagnostic, journeyTitle, mutateSource }) => {
    const mutatedSource = mutateSource(browserSuiteSource);

    expect(() => assertJourneyConsumesViewportWidths(mutatedSource, journeyTitle, constantName)).toThrow(
      new Error(expectedDiagnostic),
    );
  },
);

test.each(VIEWPORT_CONTRACTS)(
  '$constantName journey registration removal fails with the exact named diagnostic',
  ({ constantName, journeyTitle }) => {
    const mutatedSource = replaceSourceOrThrow(
      browserSuiteSource,
      `'${journeyTitle}'`,
      `'${journeyTitle} renamed'`,
      `${constantName} journey registration removal`,
    );

    expect(() => assertJourneyConsumesViewportWidths(mutatedSource, journeyTitle, constantName)).toThrow(
      new Error(`${constantName} cannot be verified because "${journeyTitle}" is not registered.`),
    );
  },
);

test('viewport loop mutation fixture fails closed when its direct loop is already absent', () => {
  const constantName = 'TOOLBAR_VIEWPORT_WIDTHS';
  const mutationName = 'missing viewport loop sentinel';
  const sourceWithoutDirectLoop = replaceViewportLoopIterable(
    browserSuiteSource,
    constantName,
    '[375]',
    'remove viewport loop before safety check',
  );

  expect(() => replaceViewportLoopIterable(sourceWithoutDirectLoop, constantName, constantName, mutationName)).toThrow(
    new Error(`Mutation fixture "${mutationName}" did not find ${constantName}'s direct loop.`),
  );
});

test('toolbar journey mutation fixture fails closed when its registration is already absent', () => {
  const mutationName = 'missing toolbar journey sentinel';
  const sourceWithoutToolbarJourney = replaceSourceOrThrow(
    browserSuiteSource,
    `'${TOOLBAR_FOCUS_JOURNEY_TITLE}'`,
    `'${TOOLBAR_FOCUS_JOURNEY_TITLE} renamed'`,
    'remove toolbar journey before safety check',
  );

  expect(() =>
    mutateToolbarJourney(sourceWithoutToolbarJourney, mutationName, (callbackSource) => `${callbackSource}\n`),
  ).toThrow(new Error(`Mutation fixture "${mutationName}" could not isolate the toolbar journey.`));
});

test('locks the toolbar measurement journey to its declared viewport widths', () => {
  assertJourneyConsumesViewportWidths(
    browserSuiteSource,
    'constrained toolbar prioritizes actions while preserving local overflow access',
    'TOOLBAR_VIEWPORT_WIDTHS',
  );
});

test('locks the toolbar focus journey to its declared viewport widths', () => {
  assertJourneyConsumesViewportWidths(
    browserSuiteSource,
    'constrained toolbar prioritizes actions while preserving local overflow access',
    'TOOLBAR_FOCUS_VIEWPORT_WIDTHS',
  );
});

test('locks the request-grid journey to its declared viewport widths', () => {
  assertJourneyConsumesViewportWidths(
    browserSuiteSource,
    GRID_FOCUS_JOURNEY_TITLE,
    'GRID_FOCUS_VIEWPORT_WIDTHS',
  );
});

test('locks the workbench separator journey to its declared viewport widths', () => {
  assertJourneyConsumesViewportWidths(
    browserSuiteSource,
    SEPARATOR_FOCUS_JOURNEY_TITLE,
    'SEPARATOR_FOCUS_VIEWPORT_WIDTHS',
  );
});

test('locks the sample status workspace journey to its declared viewport widths', () => {
  assertJourneyConsumesViewportWidths(
    browserSuiteSource,
    STATUS_WORKSPACE_JOURNEY_TITLE,
    'STATUS_WORKSPACE_VIEWPORT_WIDTHS',
  );
});

test('locks the request-grid journey to real forward and reverse Tab traversal', () => {
  const journeyStart = browserSuiteSource.indexOf(
    `'${GRID_FOCUS_JOURNEY_TITLE}'`,
  );

  expect(journeyStart).toBeGreaterThan(-1);
  const gridJourney = browserSuiteSource.slice(journeyStart);
  expect(gridJourney).toContain('const reverseGridTargets = expectedGridTargets.slice().reverse();');
  expect(gridJourney).toContain("await pressKey(cdp, 'Tab', 'Tab', 9, 8);");
  expect(gridJourney).toContain('reverseTabTrace.push(traceEntry);');
});

test('locks the toolbar journey to real reverse Shift+Tab and a named one-sided mutation proof', () => {
  expect(() => assertToolbarReverseFocusContract(browserSuiteSource)).not.toThrow();
});

const multilineReverseOrderSource = mutateToolbarJourney(
  browserSuiteSource,
  'preformatted reverse-order derivation',
  (callbackSource) =>
    replaceWithAlternateLayout(
      callbackSource,
      createReverseOrderDerivationPattern('reverseTabOrder', 'expectedTabOrder'),
      [
        'const reverseTabOrder =\n        expectedTabOrder.slice().reverse();',
        'const reverseTabOrder =\n        expectedTabOrder\n          .slice()\n          .reverse();',
      ],
      'preformatted reverse-order derivation',
    ),
);

test.each([
  ['current source', browserSuiteSource],
  ['preformatted multiline source', multilineReverseOrderSource],
])('accepts equivalent reverse-focus layout, local bindings, and argument formatting from %s', (_, source) => {
  const mutationName = 'equivalent reverse-focus formatting';
  const equivalentSource = mutateToolbarJourney(source, mutationName, (callbackSource) => {
    let reformattedSource = renameIdentifiers(
      callbackSource,
      {
        mutatedReverseTabTrace: 'rejectedReverseTrace',
        reverseTabTrace: 'backwardFocusTrace',
        expectedTabOrder: 'forwardActionIds',
        reverseTabOrder: 'backwardActionIds',
        expectedId: 'expectedActionId',
        traceEntry: 'focusEntry',
        lockedToolbarScrollLeft: 'frozenToolbarOffset',
        originalScrollIntoView: 'savedScrollIntoView',
        options: 'scrollOptions',
        measurement: 'focusSample',
        toolbar: 'toolbarElement',
      },
      mutationName,
    );
    reformattedSource = replaceWithAlternateLayout(
      reformattedSource,
      createReverseOrderDerivationPattern('backwardActionIds', 'forwardActionIds'),
      [
        'const backwardActionIds =\n        forwardActionIds.slice().reverse();',
        'const backwardActionIds =\n        forwardActionIds\n          .slice()\n          .reverse();',
      ],
      `${mutationName}: reverse order layout`,
    );
    reformattedSource = replaceWithAlternateLayout(
      reformattedSource,
      /for\s*\(\s*const\s+expectedActionId\s+of\s+forwardActionIds\s*\)\s*\{/,
      [
        'for (\n        const expectedActionId\n        of forwardActionIds\n      ) {',
        'for (\n        const expectedActionId of\n          forwardActionIds\n      ) {',
      ],
      `${mutationName}: forward traversal layout`,
    );
    reformattedSource = replaceSourceOrThrow(
      reformattedSource,
      /await pressKey\(cdp, 'Tab', 'Tab', 9, 8\);/g,
      "await pressKey(\n            cdp,\n            'Tab',\n            'Tab',\n            9,\n            8,\n          );",
      `${mutationName}: Shift+Tab argument layout`,
    );
    reformattedSource = replaceSourceOrThrow(
      reformattedSource,
      /assertToolbarFocusContainment\(\s*focusSample\.backwardFocusTrace,\s*REVERSE_TOOLBAR_FOCUS_CONTRACT,\s*\);/,
      'assertToolbarFocusContainment(focusSample.backwardFocusTrace, REVERSE_TOOLBAR_FOCUS_CONTRACT);',
      `${mutationName}: production assertion layout`,
    );
    return replaceSourceOrThrow(
      reformattedSource,
      /Element\.prototype\.scrollIntoView = function \(scrollOptions\) \{/g,
      'Element.prototype.scrollIntoView = function (\n              scrollOptions,\n            ) {',
      `${mutationName}: mutation argument layout`,
    );
  });

  expect(() => assertToolbarReverseFocusContract(equivalentSource)).not.toThrow();
});

test('locks the toolbar journey to an in-event synchronous focus-scroll timing probe', () => {
  expect(() => assertSynchronousToolbarFocusScrollContract(browserSuiteSource)).not.toThrow();
});

test.each([
  {
    mutationName: 'journey registration rename',
    expectedDiagnostic: `"${TOOLBAR_FOCUS_JOURNEY_TITLE}" is not registered`,
    mutateSource: (source) =>
      replaceSourceOrThrow(
        source,
        `'${TOOLBAR_FOCUS_JOURNEY_TITLE}'`,
        `'${TOOLBAR_FOCUS_JOURNEY_TITLE} renamed'`,
        'journey registration rename',
      ),
  },
  {
    mutationName: 'reverse order derivation removal',
    expectedDiagnostic: 'missing exact reverse action order',
    mutateSource: (source) =>
      mutateToolbarJourney(source, 'reverse order derivation removal', (callbackSource) =>
        replaceSourceOrThrow(
          callbackSource,
          /\s*\.\s*slice\s*\(\s*\)\s*\.\s*reverse\s*\(\s*\)\s*;/,
          '.slice();',
          'reverse order derivation removal',
        ),
      ),
  },
  {
    mutationName: 'unrelated reverse order derivation',
    expectedDiagnostic: 'missing exact reverse action order',
    mutateSource: (source) =>
      mutateToolbarJourney(source, 'unrelated reverse order derivation', (callbackSource) =>
        replaceSourceOrThrow(
          callbackSource,
          createReverseOrderDerivationPattern('reverseTabOrder', 'expectedTabOrder'),
          'const decoyTabOrder = expectedTabOrder.slice(0, 3);\n' +
            '      const reverseTabOrder = decoyTabOrder.slice().reverse();',
          'unrelated reverse order derivation',
        ),
      ),
  },
  {
    mutationName: 'Shift+Tab removal',
    expectedDiagnostic: 'missing real Shift+Tab traversal',
    mutateSource: (source) =>
      mutateToolbarJourney(source, 'Shift+Tab removal', (callbackSource) =>
        replaceSourceOrThrow(
          callbackSource,
          "await pressKey(cdp, 'Tab', 'Tab', 9, 8);",
          "await pressKey(cdp, 'Tab', 'Tab', 9);",
          'Shift+Tab removal',
        ),
      ),
  },
  {
    mutationName: 'reverse trace capture removal',
    expectedDiagnostic: 'missing reverse trace capture',
    mutateSource: (source) =>
      mutateToolbarJourney(source, 'reverse trace capture removal', (callbackSource) =>
        replaceSourceOrThrow(
          callbackSource,
          "reverseTabTrace.push({ ...traceEntry, width, direction: 'reverse' });",
          'void traceEntry;',
          'reverse trace capture removal',
        ),
      ),
  },
  {
    mutationName: 'production reverse assertion removal',
    expectedDiagnostic: 'missing production reverse containment assertion',
    mutateSource: (source) =>
      mutateToolbarJourney(source, 'production reverse assertion removal', (callbackSource) =>
        replaceSourceOrThrow(
          callbackSource,
          /assertToolbarFocusContainment\(\s*measurement\.reverseTabTrace,\s*REVERSE_TOOLBAR_FOCUS_CONTRACT,\s*\);/,
          'void measurement.reverseTabTrace;',
          'production reverse assertion removal',
        ),
      ),
  },
  {
    mutationName: 'one-sided focus-scroll proof removal',
    expectedDiagnostic: 'missing one-sided focus-scroll mutation',
    mutateSource: (source) =>
      mutateToolbarJourney(source, 'one-sided focus-scroll proof removal', (callbackSource) =>
        replaceSourceOrThrow(
          callbackSource,
          /if \(toolbar\.contains\(this\)\) \{\s*toolbar\.scrollLeft = lockedToolbarScrollLeft;/,
          'if (toolbar.contains(this)) {\n                void lockedToolbarScrollLeft;',
          'one-sided focus-scroll proof removal',
        ),
      ),
  },
  {
    mutationName: 'named mutation rejection removal',
    expectedDiagnostic: 'missing named mutation rejection',
    mutateSource: (source) =>
      mutateToolbarJourney(source, 'named mutation rejection removal', (callbackSource) =>
        replaceSourceOrThrow(
          callbackSource,
          /expect\(\(\) =>\s*assertToolbarFocusContainment\(\s*mutatedReverseTabTrace,\s*REVERSE_TOOLBAR_FOCUS_CONTRACT,\s*\),\s*\)\.toThrow\(REVERSE_TOOLBAR_FOCUS_CONTRACT\);/,
          'void mutatedReverseTabTrace;',
          'named mutation rejection removal',
        ),
      ),
  },
])('$mutationName fails with the reverse-direction contract diagnostic', ({ expectedDiagnostic, mutateSource }) => {
  const mutatedSource = mutateSource(browserSuiteSource);

  expect(() => assertToolbarReverseFocusContract(mutatedSource)).toThrow(
    `${REVERSE_TOOLBAR_FOCUS_CONTRACT}: ${expectedDiagnostic}`,
  );
});

test('mutation fixtures fail closed when their source target drifts', () => {
  expect(() =>
    replaceSourceOrThrow(
      browserSuiteSource,
      'source text that is deliberately absent',
      'replacement',
      'missing mutation sentinel',
    ),
  ).toThrow('Mutation fixture "missing mutation sentinel" did not alter its source.');
});

test.each([
  {
    mutationName: 'capture-phase event identity removal',
    missingRequirement: 'capture-phase event identity',
    mutateSource: (source) =>
      mutateToolbarJourney(source, 'capture-phase event identity removal', (callbackSource) =>
        replaceSourceOrThrow(
          callbackSource,
          /(probe\.currentEventId = \+\+probe\.nextEventId;\s*},\s*)\{ capture: true, signal: controller\.signal \}/,
          '$1{ signal: controller.signal }',
          'capture-phase event identity removal',
        ),
      ),
  },
  {
    mutationName: 'in-event scrollIntoView observation removal',
    missingRequirement: 'in-event scrollIntoView observation',
    mutateSource: (source) =>
      mutateToolbarJourney(source, 'in-event scrollIntoView observation removal', (callbackSource) =>
        replaceSourceOrThrow(
          callbackSource,
          'eventId: probe.currentEventId,',
          'eventId: null,',
          'in-event scrollIntoView observation removal',
        ),
      ),
  },
  {
    mutationName: 'exact focus timing trace removal',
    missingRequirement: 'exact focus timing trace',
    mutateSource: (source) =>
      mutateToolbarJourney(source, 'exact focus timing trace removal', (callbackSource) =>
        replaceSourceOrThrow(
          callbackSource,
          'TOOLBAR_FOCUS_VIEWPORT_WIDTHS.flatMap((width) =>',
          '[375].flatMap((width) =>',
          'exact focus timing trace removal',
        ),
      ),
  },
  {
    mutationName: 'production timing assertion removal',
    missingRequirement: 'production timing assertion',
    mutateSource: (source) =>
      mutateToolbarJourney(source, 'production timing assertion removal', (callbackSource) =>
        replaceSourceOrThrow(
          callbackSource,
          'assertSynchronousToolbarFocusScroll(focusScrollTimingTrace);',
          'void focusScrollTimingTrace;',
          'production timing assertion removal',
        ),
      ),
  },
])('$mutationName fails with the exact synchronous focus-scroll diagnostic', ({ missingRequirement, mutateSource }) => {
  const mutatedSource = mutateSource(browserSuiteSource);

  expect(() => assertSynchronousToolbarFocusScrollContract(mutatedSource)).toThrow(
    new Error(`${SYNCHRONOUS_TOOLBAR_FOCUS_SCROLL_CONTRACT}: missing ${missingRequirement}.`),
  );
});

test('retains the local-only skip when no browser executable is discoverable', () => {
  expect(evaluateBrowserSuiteRegistration({})).toEqual([
    {
      skipped: false,
      title: 'profile cleanup warns after bounded retries exhaust a transient ENOTEMPTY error',
    },
    {
      skipped: false,
      title: 'profile cleanup rethrows non-transient removal errors',
    },
    {
      skipped: false,
      title: 'collapsed accessibility check rejects an empty second AX tree',
    },
    {
      skipped: false,
      title: 'grid focus allowance reports an under-allocation separately from clipping',
    },
    {
      skipped: false,
      title: 'grid focus allowance reports unexplained reserve and scroll beyond the painted footprint',
    },
    {
      skipped: true,
      title: 'Server done time picker excludes a zero-duration row across midnight',
    },
    {
      skipped: true,
      title: 'malformed column regex stays editable and unapplied with announced feedback across filter controls',
    },
    {
      skipped: true,
      title: 'malformed deep-search regex stays a draft while valid keywords filter and navigate',
    },
    {
      skipped: true,
      title: 'a search active while traffic streams appends rows and repaints only rows whose matches changed',
    },
    {
      skipped: true,
      title: 'auto-scroll follows live requests after Clear and Undo until the reader scrolls upward',
    },
    {
      skipped: true,
      title: 'auto-scroll keeps following after the list grows below the reader without a scroll',
    },
    {
      skipped: true,
      title: 'same-frame live bursts batch retention cleanup and prefetch only retained rows',
    },
    {
      skipped: true,
      title: 'a binary response reaches the panes as a hex dump and a visible image, not mojibake',
    },
    {
      skipped: true,
      title: 'the row menu stays bounded and hands out full copies without a dialog',
    },
    {
      skipped: true,
      title: 'live summary update preserves focused status chip identity and the pending click gesture',
    },
    {
      skipped: true,
      title: 'details close control reclaims the workbench and row selection reopens it',
    },
    {
      skipped: true,
      title: 'narrow sample status disclosure preserves the evidence workspace and interaction state',
    },
    {
      skipped: true,
      title: 'constrained toolbar prioritizes actions while preserving local overflow access',
    },
    {
      skipped: true,
      title: GRID_FOCUS_JOURNEY_TITLE,
    },
    {
      skipped: true,
      title: SEPARATOR_FOCUS_JOURNEY_TITLE,
    },
    {
      skipped: true,
      title: 'reopening the details pane re-clamps its remembered width to the narrower window',
    },
    {
      skipped: true,
      title: 'header labels wider than their column clip instead of forcing a horizontal scrollbar',
    },
    {
      skipped: true,
      title: 'the elastic Path column fills a wide wrap while the stored widths stay authoritative',
    },
    {
      skipped: true,
      title:
        'the wrap drops columns by priority, says how many in the Columns menu, and pins one back on request',
    },
    {
      skipped: true,
      title: 'the header row hands focus to a neighbour when the wrap drops the focused column',
    },
    {
      skipped: true,
      title: 'a keyboard column resize keeps its column until the focus leaves the separator',
    },
    {
      skipped: true,
      title: 'column pins drop ids that no longer exist, and hiding every column clears them',
    },
    {
      skipped: true,
      title: 'the Match gutter takes the default width for v3 layouts but keeps a v4 custom width',
    },
    {
      skipped: true,
      title: 'failed response prefetch stays on its row and recovers only on explicit retry',
    },
    {
      skipped: true,
      title: 'an old-page body becomes unavailable only after DevTools confirms it is missing',
    },
    {
      skipped: true,
      title: 'a URL change that keeps the page reads unread bodies back from DevTools page resources',
    },
    {
      skipped: true,
      title: 'a body read already under way when the URL changes is read back too',
    },
    {
      skipped: true,
      title: 'the sorted column header stays pinned with the others while the rows scroll',
    },
    {
      skipped: true,
      title: 'request search finds archived response text outside the list filters and opens it without clearing them',
    },
    {
      skipped: true,
      title: 'the search count and note read one item in the singular and the note reads Japanese in Japanese',
    },
    {
      skipped: true,
      title: 'matches-only grid navigation and range selection exclude hidden rows and comparison Escape restores focus',
    },
    {
      skipped: true,
      title: 'timeline selection shares elapsed time with the ruler and zooms without changing the request filter',
    },
    {
      skipped: true,
      title: 'the explicit offline workspace imports and inspects saved requests with localized scope and no capture controls',
    },
    {
      skipped: true,
      title: 'native WebSocket snapshots capture the first exchange and refresh the selected row across recording boundaries',
    },
    {
      skipped: true,
      title: 'event streams are recorded from DevTools own record by default and a pending fetch becomes its stream row',
    },
    {
      skipped: true,
      title: 'requests take their IDs in the order they started, wherever a sample finds them',
    },
    {
      skipped: true,
      title: 'request search keywords are highlighted across the detail panes and stepped through in tab order',
    },
    {
      skipped: true,
      title: 'WebSocket message search highlights the matched text and steps into the opened payload',
    },
    {
      skipped: true,
      title: 'a same-document URL change keeps open WebSocket and SSE rows, and a new document still ends them',
    },
    {
      skipped: true,
      title: 'pending requests update the same row and remain consistent across Clear and Undo',
    },
    {
      skipped: true,
      title: 'requests DevTools finished before the panel opened are seeded once and finish in place',
    },
    {
      skipped: true,
      title: 'failed requests show Failed or Canceled, count as Other, and explain the missing body',
    },
    {
      skipped: true,
      title: 'responses from a cache or a service worker say so and stay out of the transferred total',
    },
    {
      skipped: true,
      title: 'a short panel shortens the open search panel and puts it on one line when it is wide enough',
    },
    {
      skipped: true,
      title: 'a short panel keeps Close in view in Settings and fits it in columns when it is wide enough',
    },
    {
      skipped: true,
      title: 'the stacked layout gives the request list the whole height until a request is selected',
    },
    {
      skipped: true,
      title: 'side by side the request list takes the whole width until a request is selected',
    },
    {
      skipped: true,
      title: 'the stacked layout opens the details at 45 percent and remembers a dragged split',
    },
    {
      skipped: true,
      title: 'a narrow panel wraps the toolbar only when it is tall enough to keep the stacked panes in view',
    },
    {
      skipped: true,
      title: 'a short panel compacts itself and Settings fixes Standard or Compact whatever the height',
    },
    {
      skipped: true,
      title: 'Pause or Clear before the first sample answers keeps earlier requests out',
    },
    {
      skipped: true,
      title: 'responses DevTools has not finished show as receiving rows and finish in place',
    },
    {
      skipped: true,
      title: 'a receiving row is marked in the Status and Duration columns and the search note tells it from a pending one',
    },
    {
      skipped: true,
      title: 'a receiving row whose status changes in place is repainted for an active search',
    },
    {
      skipped: true,
      title: 'receiving rows never duplicate reported requests and respect Pause, Clear and navigation',
    },
    {
      skipped: true,
      title: 'receiving rows survive Clear and Undo, settle when DevTools drops them, and skip ambiguous keys',
    },
    {
      skipped: true,
      title: 'the stored language applies quietly on load and a change in Settings is announced',
    },
    {
      skipped: true,
      title: 'the stored theme applies quietly on load and a change in Settings is announced',
    },
    {
      skipped: true,
      title: 'the details header names the request in parts and the summary strip survives tab changes',
    },
    {
      skipped: true,
      title: 'long URLs ellipsise in the header, break down in the URL row, and clamp long header values',
    },
    {
      skipped: true,
      title:
        'selecting the URL row yields the whole address for every URL shape, credentials and fragment included',
    },
    {
      skipped: true,
      title:
        'the Query pane segments URL values, nests query values and retains copy actions without search',
    },
    {
      skipped: true,
      title:
        'header values carry a token in three tinted segments, a Cookie count, and a per-row copy that masks',
    },
    {
      skipped: true,
      title:
        'every kv row copy leaves the sanitized form, and a Query URL value reads as the token it carries',
    },
    {
      skipped: true,
      title:
        'both Cookies panes are tables whose cells wrap, mark a computed expiry, and copy the captured header',
    },
    {
      skipped: true,
      title:
        'the Timing pane is one waterfall table whose bars, shares and muted phases hold at every width',
    },
    {
      skipped: true,
      title:
        'inspector-led details follow real selected rows, timing evidence, body states and sanitized copy',
    },
    {
      skipped: true,
      title:
        'the details header is either the whole URL or visibly truncated, at every pane width in both languages',
    },
    {
      skipped: true,
      title:
        'tabs carry counts, mark an empty pane instead of dimming it, and fall back to Headers without losing the picked tab',
    },
    {
      skipped: true,
      title: 'Body and Raw pane regex errors are visible, associated with their inputs and recover in both languages',
    },
    {
      skipped: true,
      title: 'only Body and Raw carry a sticky search toolbar with copy actions',
    },
    {
      skipped: true,
      title:
        'the Body pane renders JSON, HTML and images itself, and says when a match is only in the source',
    },
    {
      skipped: true,
      title: 'the rendered HTML frame keeps a light ground of its own in the dark theme',
    },
    {
      skipped: true,
      title: 'a pane-search hit behind a reveal presses the control that owns the hidden node',
    },
    {
      skipped: true,
      title:
        'the JSON tree aligns sibling keys, folds deep nodes and long strings, and Raw splits the request line',
    },
    {
      skipped: true,
      title: 'the pane toolbar height only falls as the pane widens and the query field stays readable',
    },
    {
      skipped: true,
      title: 'the inspector halves collapse from their labels, persist, and restore with a double-click',
    },
    {
      skipped: true,
      title: 'a short details pane becomes one scrolling column and the tall pane keeps its split',
    },
    {
      skipped: true,
      title: 'the details pane shows one guidance line until a request is selected',
    },
    {
      skipped: true,
      title: 'reopening the details pane by selection replaces the close notice with the new request',
    },
    {
      skipped: true,
      title: 'the status bar compacts to one row between 801 and 900px while the workbench stacks only at 800',
    },
    {
      skipped: true,
      title: 'the Columns menu groups its checkboxes under the button and Reset restores the defaults',
    },
    {
      skipped: true,
      title: 'Server done defaults on, migrates v4 layouts, and remains hideable and responsive',
    },
    {
      skipped: true,
      title: 'primary, multi, highlighted, hit, and current-hit rows each carry their own look',
    },
    {
      skipped: true,
      title: 'the row context menu speaks one language end to end',
    },
    {
      skipped: true,
      title: 'the pane toolbar, Columns menu, inspector divider and tab bars speak one language',
    },
    {
      skipped: true,
      title: 'comparison body notices follow language changes while captured text stays literal',
    },
    {
      skipped: true,
      title: 'the status bar, comparison pane, search colours and main divider speak one language',
    },
    {
      skipped: true,
      title: 'status summary chips align zero and growing counts without losing semantics or narrow wrapping',
    },
    {
      skipped: true,
      title: 'popup forms allow keyboard traversal and preserve text editing keys',
    },
    {
      skipped: true,
      title: 'request Find shortcuts respect an open modal and work after dismissal',
    },
    {
      skipped: true,
      title: 'Find goes to the Body/Raw pane the pointer last pressed, and to request search otherwise',
    },
    {
      skipped: true,
      title: 'a press on a request row survives a repaint of the list before the release',
    },
    {
      skipped: true,
      title: 'Japanese operational messages describe sample exit Clear Undo and sanitized export',
    },
  ]);
});
