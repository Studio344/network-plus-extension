'use strict';

/**
 * Type-checks the browser scripts through their JSDoc comments and types/*.d.ts.
 * Nothing is emitted, and nothing that runs depends on the types.
 *
 * TYPED_SCRIPTS are checked as a whole. The other scripts are typed function by
 * function: one is checked as soon as its JSDoc comment has types, and errors in the
 * rest are ignored. In panel.js, everything is checked between
 * `// #region typed: <name>` and `// #endregion typed: <name>`. The code there prepares
 * what leaves the panel, so no value in it may have type `any`, either.
 *
 * outbound-type-rules.js adds the rules that keep captured text out of what leaves.
 *
 * Run via: npm run typecheck
 */

const path = require('node:path');
const { createOutboundRules } = require('./outbound-type-rules');

const REPO_ROOT = path.resolve(__dirname, '..');
const PANEL_SCRIPT = 'panel.js';

// Each starts with // @ts-check, so that an editor shows the same errors.
const TYPED_SCRIPTS = [
  'background.js',
  'devtools.js',
  'launcher.js',
  'web/sample-capture.js',
  'web/trace-import.js',
  'web/web-app.js',
  'web/web-boot.js',
];

// The typed regions of panel.js, in file order. Removing one from the file has to be a
// change here, too.
const PANEL_REGIONS = [
  'clipboard writer',
  'support summary and downloads',
  'redaction rules',
  'redacted output',
  'copies',
  'cell copies',
  'copy actions',
  'raw text',
  'export',
];

const REGION_MARKER = /^\s*\/\/ #(region|endregion) typed: (.+?)\s*$/;
const MARKER_ATTEMPT = /^\s*\/\/+\s*#\s*(?:end)?region\b/i;
const SUPPRESSION_COMMENT = /@ts-(?:ignore|expect-error|nocheck)\b/;

const loadTypeScript = () => {
  try {
    return require('typescript');
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
    throw new Error('TypeScript is not installed. Run `npm ci` first.', { cause: error });
  }
};

/** A file's path relative to the root, with forward slashes on Windows, too. */
const getRelativeName = (root, fileName) => path.relative(root, fileName).split(path.sep).join('/');

const isWithin = (ranges, start, end) => ranges.some((range) => start >= range.start && end <= range.end);

const hasTypes = (ts, node) =>
  ts.getJSDocTags(node).some((tag) => Boolean(tag.typeExpression) && !ts.isJSDocThrowsTag(tag));

/** Whether a comment that describes a function stands before a variable that holds none. */
const hasStrayComment = (ts, node) => {
  if (!ts.isVariableStatement(node)) return false;
  const value = node.declarationList.declarations[0]?.initializer;
  const tags = (node.jsDoc || []).flatMap((comment) => [...(comment.tags || [])]);
  return (
    !(value && ts.isFunctionLike(value)) && tags.some((tag) => ts.isJSDocParameterTag(tag) || ts.isJSDocReturnTag(tag))
  );
};

/** Finds the typed regions of a script by their marker comments. */
const findRegions = (source) => {
  const regions = [];
  const errors = [];
  let open = null;
  let offset = 0;
  source.split('\n').forEach((text, index) => {
    const line = index + 1;
    const [, kind, name] = REGION_MARKER.exec(text) || [];
    if (kind === 'region') {
      if (open) errors.push({ line, message: `typed region "${name}" starts inside "${open.name}"` });
      else open = { name, start: offset, line };
    } else if (kind === 'endregion') {
      if (open?.name === name) regions.push({ ...open, end: offset + text.length });
      else errors.push({ line, message: `typed region "${name}" ends without having started` });
      open = null;
    } else if (MARKER_ATTEMPT.test(text)) {
      errors.push({ line, message: 'a region marker is `// #region typed: <name>` or `// #endregion typed: <name>`' });
    }
    offset += text.length + 1;
  });
  if (open) errors.push({ line: open.line, message: `typed region "${open.name}" does not end` });
  return { regions, errors };
};

/** Lists the statements of a script or, where a function wraps all of it, of that function. */
const listStatements = (ts, sourceFile) => {
  const unwrap = (node) => (ts.isParenthesizedExpression(node) ? unwrap(node.expression) : node);
  const getWrapped = (statement) => {
    const value = ts.isVariableStatement(statement)
      ? statement.declarationList.declarations[0]?.initializer
      : statement.expression;
    const callee = value && ts.isCallExpression(value) ? unwrap(value.expression) : undefined;
    return callee && ts.isFunctionExpression(callee) ? callee.body.statements : undefined;
  };
  const getLine = (position) => sourceFile.getLineAndCharacterOfPosition(position).line;
  return sourceFile.statements
    .flatMap((statement) => getWrapped(statement) || [statement])
    .map((node) => ({
      node,
      name: (ts.isVariableStatement(node) ? node.declarationList.declarations[0]?.name : node.name)?.text || '',
      start: node.getStart(sourceFile, true),
      end: node.end,
      lineCount: getLine(node.end) - getLine(node.getStart()) + 1,
      isFunction: ts.isFunctionDeclaration(node),
    }));
};

const createProgram = (ts, root, overrides) => {
  const failOnConfig = (diagnostic) => {
    throw new Error(`tsconfig.json: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')}`);
  };
  const config = ts.getParsedCommandLineOfConfigFile(
    path.join(root, 'tsconfig.json'),
    { checkJs: true },
    { ...ts.sys, onUnRecoverableConfigFileDiagnostic: failOnConfig },
  );
  config.errors.forEach(failOnConfig);
  const host = ts.createCompilerHost(config.options, true);
  const { readFile } = host;
  host.readFile = (fileName) => overrides[getRelativeName(root, fileName)] ?? readFile(fileName);
  return ts.createProgram({ rootNames: config.fileNames, options: config.options, host });
};

/** Finds where `any`, which switches checking off, is written or is what TypeScript inferred. */
const createAnyRules = (ts, checker, report) => {
  const ANY_TYPES = [ts.SyntaxKind.AnyKeyword, ts.SyntaxKind.JSDocAllType, ts.SyntaxKind.JSDocUnknownType];
  const isAny = (type) => Boolean(type.flags & ts.TypeFlags.Any);

  const checkTypeNode = (sourceFile, node) => {
    if (!ANY_TYPES.includes(node.kind)) return;
    report(sourceFile, node.getStart(), '`any` switches checking off: write the type, or `unknown`');
  };

  // Whether an identifier names a declaration, a property or a label, rather than reading a variable.
  const isName = (node) => {
    const { parent } = node;
    if (ts.isShorthandPropertyAssignment(parent)) return false;
    return parent.name === node || parent.propertyName === node || parent.label === node;
  };

  const isAssignedTo = (node) => {
    const { parent } = node;
    if (!ts.isBinaryExpression(parent) || parent.left !== node) return false;
    return parent.operatorToken.kind === ts.SyntaxKind.EqualsToken;
  };

  const isCast = (node) => ts.isParenthesizedExpression(node) && ts.getJSDocTypeTag(node)?.parent.parent === node;

  // Reports the first `any` of a chain only: what is read from it is `any` as well.
  const checkValue = (sourceFile, node) => {
    let base;
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) || ts.isCallExpression(node)) {
      base = node.expression;
    } else if (ts.isNewExpression(node)) {
      const type = checker.getContextualType(node) || checker.getTypeAtLocation(node);
      if (type.flags & ts.TypeFlags.Object && checker.getTypeArguments(type).some(isAny)) {
        report(sourceFile, node.getStart(), 'the type arguments are `any`: declare the variable with a @type');
      }
      return;
    } else if (!ts.isAwaitExpression(node) && (!ts.isIdentifier(node) || isName(node))) {
      return;
    }
    if (base && isAny(checker.getTypeAtLocation(base))) return;
    if (!isAny(checker.getTypeAtLocation(node)) || isCast(node.parent) || isAssignedTo(node)) return;
    const [text] = node.getText().split('\n');
    report(sourceFile, node.getStart(), `\`${text}\` has type \`any\`: give it a type, or test it as unknown`);
  };

  return { checkTypeNode, checkValue };
};

/**
 * Type-checks the scripts under `root`. `overrides` replaces the text of files by
 * their path relative to it, which is how the tests check broken versions. The other
 * options replace what is pinned: the regions here, the rest in outbound-type-rules.js.
 */
const checkTypes = ({ root = REPO_ROOT, overrides = {}, panelRegions = PANEL_REGIONS, outboundCasts, exits } = {}) => {
  const ts = loadTypeScript();
  const program = createProgram(ts, root, overrides);
  const errors = [];
  const coverage = { functions: 0, typedFunctions: 0, lines: 0, typedLines: 0 };

  const reportLine = (file, line, message) => errors.push({ file, line, message });
  const getName = (sourceFile) => getRelativeName(root, sourceFile.fileName);
  const report = (sourceFile, position, message) => {
    const { line } = sourceFile.getLineAndCharacterOfPosition(position);
    reportLine(getName(sourceFile), line + 1, message);
  };
  const reportDiagnostic = ({ file, start, messageText }) => {
    const message = ts.flattenDiagnosticMessageText(messageText, '\n');
    if (file) report(file, start, message);
    else reportLine('tsconfig.json', 1, message);
  };

  // TypeScript guesses what a broken file means, so whatever else is reported then only hides the cause.
  program.getSyntacticDiagnostics().forEach(reportDiagnostic);
  if (errors.length > 0) return { errors, coverage };

  const anyRules = createAnyRules(ts, program.getTypeChecker(), report);
  const outboundRules = createOutboundRules({ ts, program, report, reportLine, outboundCasts, exits });

  // Checks the types written in a comment or a declaration file.
  const checkWrittenTypes = (sourceFile, node) => {
    anyRules.checkTypeNode(sourceFile, node);
    outboundRules.checkTypeNode(sourceFile, node);
    ts.forEachChild(node, (child) => checkWrittenTypes(sourceFile, child));
  };

  const findPanelRegions = (sourceFile, statements) => {
    const { regions, errors: markerErrors } = findRegions(sourceFile.text);
    markerErrors.forEach(({ line, message }) => reportLine(PANEL_SCRIPT, line, message));
    const names = regions.map(({ name }) => name);
    if (names.join('\n') !== panelRegions.join('\n')) {
      reportLine(PANEL_SCRIPT, 1, `the typed regions are [${names.join(', ')}], not [${panelRegions.join(', ')}]`);
    }
    for (const region of regions) {
      const touched = statements.filter(({ start, end }) => start < region.end && end > region.start);
      if (touched.every(({ start, end }) => isWithin([region], start, end))) continue;
      reportLine(PANEL_SCRIPT, region.line, `typed region "${region.name}" starts or ends inside a statement`);
    }
    return regions;
  };

  const checkScript = (sourceFile) => {
    const name = getName(sourceFile);
    const isWhole = TYPED_SCRIPTS.includes(name);
    const statements = listStatements(ts, sourceFile);
    const regions = name === PANEL_SCRIPT ? findPanelRegions(sourceFile, statements) : [];
    const contexts = new Map();
    for (const { node, name: owner, start, end, lineCount, isFunction } of statements) {
      const isInRegion = isWithin(regions, start, end);
      const isChecked = isWhole || isInRegion || hasTypes(ts, node);
      contexts.set(node, { owner, isInRegion, isChecked });
      if (hasStrayComment(ts, node)) {
        report(
          sourceFile,
          node.getStart(),
          'the comment before this describes a function: put it right before the function',
        );
      }
      if (isWhole || !isFunction) continue;
      coverage.functions += 1;
      coverage.lines += lineCount;
      coverage.typedFunctions += isChecked ? 1 : 0;
      coverage.typedLines += isChecked ? lineCount : 0;
    }

    if (isWhole && !sourceFile.text.startsWith('// @ts-check\n')) {
      reportLine(name, 1, 'a typed script starts with // @ts-check');
    }
    // Read before the rules run, because what they ask TypeScript can add errors that are none.
    const diagnostics = program.getSemanticDiagnostics(sourceFile);

    const checkedRanges = [...regions];
    const visit = (node, outerContext) => {
      let context = contexts.get(node) || outerContext;
      // Inside untyped code, what has a comment with types is checked. A cast is no such comment.
      const hasComment = Boolean(node.jsDoc) && !ts.isParenthesizedExpression(node);
      if (!context.isChecked && hasComment && hasTypes(ts, node)) context = { ...context, isChecked: true };
      if ((context.isChecked && !outerContext.isChecked) || outboundRules.isClipboardCall(node)) {
        checkedRanges.push({ start: node.getStart(sourceFile, true), end: node.end });
      }
      if (context.isChecked) (node.jsDoc || []).forEach((comment) => checkWrittenTypes(sourceFile, comment));
      if (isWhole || context.isInRegion) anyRules.checkValue(sourceFile, node);
      outboundRules.checkNode(sourceFile, node, context);
      ts.forEachChild(node, (child) => visit(child, context));
    };
    visit(sourceFile, { owner: '', isInRegion: false, isChecked: isWhole });

    diagnostics
      .filter(({ file, start, length }) => isWhole || !file || isWithin(checkedRanges, start, start + length))
      .forEach(reportDiagnostic);
  };

  [...program.getOptionsDiagnostics(), ...program.getGlobalDiagnostics()].forEach(reportDiagnostic);
  const files = program.getSourceFiles().filter((sourceFile) => !program.isSourceFileDefaultLibrary(sourceFile));
  const missing = [PANEL_SCRIPT, ...TYPED_SCRIPTS].filter((name) => !files.some((file) => getName(file) === name));
  missing.forEach((name) => reportLine(name, 1, 'the typed script is missing'));
  for (const sourceFile of files) {
    sourceFile.text.split('\n').forEach((text, index) => {
      if (SUPPRESSION_COMMENT.test(text))
        reportLine(getName(sourceFile), index + 1, 'type errors may not be suppressed');
    });
    if (sourceFile.isDeclarationFile) {
      program.getSemanticDiagnostics(sourceFile).forEach(reportDiagnostic);
      checkWrittenTypes(sourceFile, sourceFile);
    } else {
      checkScript(sourceFile);
    }
  }
  outboundRules.checkUses();

  errors.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  return { errors, coverage };
};

const main = () => {
  const { errors, coverage } = checkTypes();
  if (errors.length > 0) {
    for (const { file, line, message } of errors) console.error(`ERROR: ${file}:${line}: ${message}`);
    console.error(`${errors.length} type-check errors.`);
    process.exitCode = 1;
    return;
  }
  const share = Math.round((coverage.typedLines / coverage.lines) * 100);
  console.log(
    `OK: no type errors in the ${TYPED_SCRIPTS.length} fully typed scripts, nor in the typed functions of the others ` +
      `(${coverage.typedFunctions} of ${coverage.functions} functions, ${share}% of their lines).`,
  );
};

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(`ERROR: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { TYPED_SCRIPTS, checkTypes };
