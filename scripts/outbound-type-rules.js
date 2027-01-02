'use strict';

/**
 * The part of check-types.js that keeps captured text out of what leaves the panel.
 *
 * types/redaction.d.ts makes outbound text a type of its own, so TypeScript rejects a
 * plain string where it is wanted. These rules close the ways around that:
 *   - only the functions in OUTBOUND_CASTS cast text to outbound text;
 *   - only the functions in EXITS use what can carry text out of the panel;
 *   - only the typed regions of panel.js, where no value has type `any`, name outbound
 *     text, change it or pass it on, and only to functions that take it or cannot change it.
 *     Other code may hand it to the clipboard writer, whose calls are checked everywhere;
 *   - in these regions, nothing that untyped code returned passes as outbound text, what
 *     a spread or Object.assign adds to outbound data has to be in its type, and a file
 *     is made of outbound text and the JSON of sanitized HAR entries.
 *
 * Saving one whole WebSocket message or body writes it as it was captured, after a
 * dialog. EXITS pins the functions that do so, and nothing here checks what they write.
 * Nothing looks at what a link or window.open is given, either.
 *
 * The rules notice a mistake, not somebody who wants around them, and they cannot tell
 * whether a redaction function redacts enough. The tests do that.
 */

const THIS_FILE = 'scripts/outbound-type-rules.js';
const CLIPBOARD_WRITER = 'writeClipboardPayload';
const NEXT_STEP = 'pass on what a redaction function returned (see types/redaction.d.ts)';

// How many casts to outbound text each function has. A new cast is a new way for text to
// leave the panel, so it needs a review and an entry here.
const OUTBOUND_CASTS = {
  buildSafeSupportSummary: 1,
  redactSecretText: 2,
  sanitizeUrlPathSegment: 3,
  sanitizeUrlPath: 1,
  sanitizeUrlHeaderValue: 1,
  sanitizeHeaders: 2,
  sanitizeNamedValues: 1,
  sanitizeUrlFragment: 2,
  sanitizeUrl: 1,
  sanitizeJsonValue: 3,
  sanitizeBody: 2,
  sanitizeNetworkPlusMetadata: 1,
  sanitizeClipboardRow: 2,
  generateCurl: 1,
  generateFetch: 1,
  generatePowerShell: 1,
  buildClipboardPayload: 2,
  buildMultiRowClipboardPayload: 1,
  formatRowSummary: 1,
  formatRowMarkdown: 1,
  formatRowsMarkdownTable: 1,
  formatRowsCsv: 1,
  planKvCopyValue: 1,
  buildRawRequestText: 1,
  buildRawResponseText: 1,
  exportHAR: 2,
};

// How often each function uses what carries text out of the panel or lets it leave as it
// was captured. A new use needs a review and an entry here, too. `.name` stands for a
// field, `'name'` for a string, and `name` for a variable or a field.
const EXITS = {
  '.clipboard': { [CLIPBOARD_WRITER]: 1 },
  '.clipboardData': {},
  ClipboardItem: {},
  '.execCommand': {},
  '.setData': { renderHeader: 1 },
  // Both run in the inspected page: one records its event streams, one resends a request.
  fetch: { pageEventSourceWrapper: 4, isolatedResend: 1 },
  XMLHttpRequest: {},
  '.sendBeacon': {},
  Blob: {
    requestWsFullMessageSave: 1,
    buildPayloadDownloadBlob: 1,
    exportCsv: 1,
    exportHAR: 3,
  },
  File: { init: 1, openImportFile: 3, openSample: 1, readZippedCapture: 2, traceToHarFile: 1 },
  '.createWritable': {},
  '.download': { triggerObjectUrlDownload: 1 },
  // Once outside a function, where it is exported for the tests.
  triggerObjectUrlDownload: {
    requestWsFullMessageSave: 1,
    appendLargePayloadNotice: 1,
    exportCsv: 1,
    exportHAR: 1,
    '': 1,
  },
  buildPayloadDownloadBlob: { appendLargePayloadNotice: 1 },
  copyFullAction: { init: 1 },
  '.confirmed': {
    initializeDataSafetyDialog: 1,
    isFullOutputAuthorized: 1,
    requestFullClipboardAction: 1,
    copyFullAction: 1,
  },
  // The kind of a row whose value is copied as it is.
  "'plain'": {
    KV_COPY_KINDS: 1,
    planKvCopyValue: 1,
    createJwtDetailsSectionFromFindings: 1,
    appendTimingRow: 1,
    renderRowDetails: 2,
  },
};

const describeCast = (owner) => `${owner || 'code outside a function'} casts to outbound text`;
const describeExit = (owner, exit) => `${owner || 'code outside a function'} uses \`${exit}\``;

/**
 * Creates the rules for one program. `report` takes a source file, a position and a
 * message, and `reportLine` the name of a file, a line and a message.
 */
const createOutboundRules = ({ ts, program, report, reportLine, outboundCasts = OUTBOUND_CASTS, exits = EXITS }) => {
  const checker = program.getTypeChecker();

  // Numbers, flags and what a missing value leaves.
  const TEXTLESS = ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike | ts.TypeFlags.Undefined | ts.TypeFlags.Null;
  const isAny = (type) => Boolean(type.flags & ts.TypeFlags.Any);
  const getMembers = (type) => (type.isUnion() ? type.types : [type]);
  const getTextMembers = (type) => getMembers(type).filter((member) => !(member.flags & TEXTLESS));
  const isLibraryNode = (node) => program.isSourceFileDefaultLibrary(node.getSourceFile());
  const isLibrary = (symbol) => (symbol.declarations || []).some(isLibraryNode);

  const typeFile = program.getSourceFiles().find(({ fileName }) => fileName.endsWith('/types/redaction.d.ts'));
  const types =
    typeFile &&
    checker.getSymbolsInScope(typeFile, ts.SymbolFlags.Namespace).find(({ name }) => name === 'NetworkPlus');
  const getDeclaredType = (wanted) => {
    const symbol = types && checker.getExportsOfModule(types).find(({ name }) => name === wanted);
    if (!symbol) throw new Error(`types/redaction.d.ts has to declare NetworkPlus.${wanted}, which ${THIS_FILE} reads`);
    return checker.getDeclaredTypeOfSymbol(symbol);
  };
  const outboundText = getDeclaredType('OutboundText');
  const sanitizedEntry = getDeclaredType('SanitizedHarEntry');
  const sanitizedCookie = getDeclaredType('SanitizedCookie');

  /** Whether outbound text is all a value of this type can be. That includes `never` and the empty string. */
  const isOutboundText = (type) => !isAny(type) && checker.isTypeAssignableTo(type, outboundText);

  // Whether the caller of a generic function can choose outbound text for this parameter of it.
  const canBecomeOutboundText = (parameter) => {
    const constraint = checker.getBaseConstraintOfType(parameter);
    return !constraint || checker.isTypeAssignableTo(outboundText, constraint);
  };

  const getOwnFields = (type) => checker.getPropertiesOfType(type).filter((field) => !isLibrary(field));

  /** The type of a field, which a dictionary has for every name. */
  const getFieldType = (type, name) => {
    const field = checker.getPropertyOfType(type, name);
    return field ? checker.getTypeOfSymbol(field) : checker.getIndexTypeOfType(type, ts.IndexKind.String);
  };

  const findOutboundText = (type, isCast, seen = new Set()) => {
    if (seen.has(type)) return false;
    seen.add(type);
    const anyHolds = (list) => list.some((member) => findOutboundText(member, isCast, seen));
    if (type.flags & ts.TypeFlags.TypeParameter) return isCast && canBecomeOutboundText(type);
    // Text with a brand is an intersection. A cookie has none, because its value is always the marker.
    if ((type.isIntersection() && isOutboundText(type)) || type === sanitizedCookie) return true;
    if (type.isUnionOrIntersection()) return anyHolds(type.types);
    if (!(type.flags & ts.TypeFlags.Object)) return false;
    return anyHolds([
      ...checker.getTypeArguments(type),
      ...checker.getIndexInfosOfType(type).map((info) => info.type),
      ...(isCast ? type.getCallSignatures().map((signature) => signature.getReturnType()) : []),
      ...getOwnFields(type).map((field) => checker.getTypeOfSymbol(field)),
    ]);
  };

  /** Whether a type holds outbound text somewhere. */
  const holders = new Map();
  const holdsOutboundText = (type) => {
    if (!holders.has(type)) holders.set(type, findOutboundText(type, false));
    return holders.get(type);
  };

  /** The same for a cast, where what functions return and what a caller chooses for a type parameter count, too. */
  const promisesOutboundText = (type) => isOutboundText(type) || findOutboundText(type, true);

  // ---- What the lists above pin ----

  const uses = new Map();
  const countUse = (description, sourceFile, node) => {
    const use = uses.get(description) || { sourceFile, position: node.getStart(), count: 0 };
    uses.set(description, { ...use, count: use.count + 1 });
  };

  /** Compares what checkNode found in all scripts with the lists. */
  const checkUses = () => {
    const allowed = new Map(Object.entries(outboundCasts).map(([owner, count]) => [describeCast(owner), count]));
    for (const [exit, owners] of Object.entries(exits)) {
      for (const [owner, count] of Object.entries(owners)) allowed.set(describeExit(owner, exit), count);
    }
    for (const description of new Set([...uses.keys(), ...allowed.keys()])) {
      const use = uses.get(description);
      const [count, wanted] = [use?.count || 0, allowed.get(description) || 0];
      if (count === wanted) continue;
      const message =
        `${description} ${count} times, and ${THIS_FILE} allows ${wanted}: ` +
        'review what leaves the panel here, then change the number there';
      if (use) report(use.sourceFile, use.position, message);
      else reportLine(THIS_FILE, 1, message);
    }
  };

  const checkCast = (sourceFile, node, { owner, isInRegion }) => {
    const tag = ts.isParenthesizedExpression(node) ? ts.getJSDocTypeTag(node) : undefined;
    if (tag?.parent.parent !== node) return;
    const target = checker.getTypeFromTypeNode(tag.typeExpression.type);
    if (!promisesOutboundText(target)) return;
    const source = checker.getTypeAtLocation(node.expression);
    if (!isAny(source) && checker.isTypeAssignableTo(source, target)) return;
    countUse(describeCast(owner), sourceFile, node);
    if (!isInRegion) report(sourceFile, node.getStart(), 'only a typed region may cast to outbound text');
  };

  const checkExit = (sourceFile, node, { owner }) => {
    const isString = ts.isStringLiteralLike(node);
    const { parent } = node;
    if ((!isString && !ts.isIdentifier(node)) || ts.isFunctionDeclaration(parent)) return;
    // `typeof Blob` and `value instanceof Blob` only look at a value.
    if (ts.isTypeOfExpression(parent) || parent.operatorToken?.kind === ts.SyntaxKind.InstanceOfKeyword) return;
    const isVariable =
      ts.isVariableDeclaration(parent) ||
      ts.isParameter(parent) ||
      (ts.isBindingElement(parent) && (parent.propertyName || ts.isArrayBindingPattern(parent.parent)));
    const isField =
      parent.propertyName === node || parent.argumentExpression === node || (parent.name === node && !isVariable);
    const names = isString ? [`'${node.text}'`] : [node.text];
    if (isField) names.push(`.${node.text}`);
    if (isField && isString) names.push(node.text);
    for (const name of names) {
      if (Object.hasOwn(exits, name)) countUse(describeExit(owner, name), sourceFile, node);
    }
  };

  // ---- The clipboard writer ----

  /** Whether a node is a call of the clipboard writer. TypeScript's errors in it count in all code. */
  const isClipboardCall = (node) =>
    ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === CLIPBOARD_WRITER;

  const checkClipboardWriter = (sourceFile, node, { owner }) => {
    if (isClipboardCall(node)) {
      const type = node.arguments[0] && checker.getTypeAtLocation(node.arguments[0]);
      // TypeScript does not see what a callback assigns to a variable, and takes that for never or empty.
      const isEmpty = (member) => Boolean(member.flags & ts.TypeFlags.Never) || member.value === '';
      if (!type || isAny(type) || getMembers(type).every(isEmpty)) {
        const shown = type ? checker.typeToString(type) : 'undefined';
        report(
          sourceFile,
          node.getStart(),
          `${CLIPBOARD_WRITER} is given \`${shown}\`, which says nothing of the text: ${NEXT_STEP}`,
        );
      }
    } else if (ts.isIdentifier(node) && node.text === CLIPBOARD_WRITER) {
      if (isClipboardCall(node.parent) || ts.isFunctionDeclaration(node.parent)) return;
      report(sourceFile, node.getStart(), `${CLIPBOARD_WRITER} may only be called, not passed on`);
    }
    if (owner !== CLIPBOARD_WRITER || !ts.isCallExpression(node)) return;
    if (!/\bclipboard\s*\??\.\s*\w+$/.test(node.expression.getText())) return;
    for (const argument of node.arguments) {
      if (isOutboundText(checker.getTypeAtLocation(argument))) continue;
      report(sourceFile, argument.getStart(), 'the clipboard is given text that is not outbound text');
    }
  };

  // ---- What functions are given ----

  const isOutboundObject = (type) =>
    !isAny(type) && getMembers(type).some((member) => !isOutboundText(member) && holdsOutboundText(member));

  /** Whether a function could put other text into outbound data, going by the type of its parameter. */
  const canChange = (parameter, data) => {
    if (isAny(parameter)) return true;
    if (!(parameter.flags & ts.TypeFlags.StructuredType)) return false;
    const isList = checker.getTypeArguments(parameter).length > 0 && !parameter.symbol?.name.startsWith('Readonly');
    if (isList || checker.getIndexInfosOfType(parameter).some((info) => !info.isReadonly)) return true;
    return getOwnFields(parameter).some(({ name }) => {
      const type = getFieldType(data, name);
      return Boolean(type) && holdsOutboundText(type);
    });
  };

  const checkArguments = (sourceFile, node, { isInRegion }) => {
    if (!ts.isCallExpression(node) || isClipboardCall(node)) return;
    const { declaration, parameters = [] } = checker.getResolvedSignature(node) || {};
    const name = node.expression.getText().split('\n')[0];
    const wanted = node.arguments.map((_argument, index) => {
      const parameter = parameters[Math.min(index, parameters.length - 1)];
      return parameter && checker.getTypeOfSymbolAtLocation(parameter, node);
    });
    if (!isInRegion && wanted.some((type) => type && holdsOutboundText(type))) {
      report(sourceFile, node.getStart(), `${name} takes outbound text, so only a typed region may call it`);
    }
    if (declaration && isLibraryNode(declaration)) return;
    node.arguments.forEach((argument, index) => {
      const type = wanted[index];
      const data = checker.getTypeAtLocation(argument);
      if (!isOutboundObject(data) || (type && holdsOutboundText(type))) return;
      if (type && !getMembers(type).some((member) => getMembers(data).some((part) => canChange(member, part)))) return;
      report(
        sourceFile,
        argument.getStart(),
        `${name} is given outbound data, and its types neither take that nor are \`readonly\``,
      );
    });
  };

  // ---- Outside the typed regions ----

  const checkOutsideRegion = (sourceFile, node) => {
    const isAssignment = ts.isBinaryExpression(node) && ts.isAssignmentOperator(node.operatorToken.kind);
    if (isAssignment && holdsOutboundText(checker.getTypeAtLocation(node.left))) {
      report(sourceFile, node.getStart(), 'outbound text may be changed only in a typed region');
    }
    const checkComment = (part) => {
      if (ts.isTypeNode(part) && holdsOutboundText(checker.getTypeFromTypeNode(part))) {
        report(sourceFile, part.getStart(), 'outbound types may be used only in a typed region');
      } else {
        ts.forEachChild(part, checkComment);
      }
    };
    (node.jsDoc || []).forEach(checkComment);
  };

  // ---- Inside them ----

  /** Whether a type has `any` where another one holds outbound text. */
  const hasAnyForOutboundText = (type, wanted, seen = new Set()) => {
    if (isAny(type)) return holdsOutboundText(wanted);
    const pairs = getMembers(type).flatMap((member) => getMembers(wanted).map((other) => [member, other]));
    return pairs.some(([member, other]) => {
      if (seen.has(member) || !(member.flags & ts.TypeFlags.StructuredType) || !holdsOutboundText(other)) return false;
      const seenHere = new Set([...seen, member]);
      const getArguments = (part) => (member.symbol === other.symbol ? checker.getTypeArguments(part) : []);
      const parts = [
        ...[ts.IndexKind.Number, ts.IndexKind.String].map((kind) =>
          [member, other].map((part) => checker.getIndexTypeOfType(part, kind)),
        ),
        ...getArguments(other).map((argument, index) => [getArguments(member)[index], argument]),
        ...getOwnFields(member).map((field) => [checker.getTypeOfSymbol(field), getFieldType(other, field.name)]),
      ];
      return parts.some(([own, part]) => own && part && hasAnyForOutboundText(own, part, seenHere));
    });
  };

  // `any` fits every type, so TypeScript lets text pass that an untyped function returned in an object.
  const checkUntypedResult = (sourceFile, node) => {
    const isRead =
      (ts.isIdentifier(node) && !(ts.isPropertyAssignment(node.parent) && node.parent.name === node)) ||
      ts.isCallExpression(node) ||
      ts.isPropertyAccessExpression(node) ||
      ts.isElementAccessExpression(node) ||
      ts.isAwaitExpression(node) ||
      ts.isSpreadElement(node);
    if (!isRead) return;
    const wanted = checker.getContextualType(node);
    if (!wanted || !holdsOutboundText(wanted)) return;
    const type = checker.getTypeAtLocation(node);
    if (isAny(type) || !hasAnyForOutboundText(type, wanted)) return;
    const [text] = node.getText().split('\n');
    report(sourceFile, node.getStart(), `\`${text}\` has text of type \`any\` where outbound text is wanted`);
  };

  // TypeScript looks for fields that a type does not list only in an object written for a declared type.
  const checkMergedFields = (sourceFile, node) => {
    const isMerge = ts.isCallExpression(node) && node.expression.getText() === 'Object.assign';
    if (!isMerge && !ts.isObjectLiteralExpression(node)) return;
    const sources = isMerge
      ? [...node.arguments]
      : node.properties.filter(ts.isSpreadAssignment).map((spread) => spread.expression);
    const wanted = checker.getContextualType(node);
    // What is wanted here may be inferred from this very object.
    const isDeclared = Boolean(wanted) && wanted.symbol !== checker.getTypeAtLocation(node).symbol;
    const target = isDeclared
      ? wanted
      : sources.map((source) => checker.getTypeAtLocation(source)).find(isOutboundObject);
    if (!target || !holdsOutboundText(target)) return;

    const fits = (field) =>
      getTextMembers(checker.getTypeOfSymbol(field)).every((type) =>
        getMembers(target).some((member) => {
          const allowed = getFieldType(member, field.name);
          return Boolean(allowed) && checker.isTypeAssignableTo(type, allowed) && !hasAnyForOutboundText(type, allowed);
        }),
      );
    const checkFields = (part, fields) => {
      const misfit = fields.find((field) => !fits(field));
      if (!misfit) return true;
      report(sourceFile, part.getStart(), `the outbound type does not allow \`${misfit.name}\` as it is here`);
      return false;
    };
    for (const source of sources) {
      const type = checker.getTypeAtLocation(source);
      const objects = getTextMembers(type).filter((member) => !checker.isArrayType(member) && !isOutboundText(member));
      const hasFit = checkFields(
        source,
        objects.flatMap((member) => checker.getPropertiesOfType(member)),
      );
      const isNamed = ts.isIdentifier(source) || ts.isPropertyAccessExpression(source);
      const hasIndex = objects.some((member) => checker.getIndexInfosOfType(member).length > 0);
      if (!hasFit || !(isNamed || hasIndex) || holdsOutboundText(type)) continue;
      report(sourceFile, source.getStart(), 'this may add fields that its type does not list: write them one by one');
    }
    if (isMerge) return;
    // In an object for a declared type, TypeScript passes over a computed name only.
    for (const field of node.properties) {
      if (!field.name || (isDeclared && !ts.isComputedPropertyName(field.name))) continue;
      const symbol = checker.getSymbolAtLocation(field.name);
      if (symbol) checkFields(field, [symbol]);
    }
  };

  // Its type is string, whatever JSON.stringify is given.
  const isSanitizedJson = (node) =>
    ts.isCallExpression(node) &&
    node.expression.getText() === 'JSON.stringify' &&
    node.arguments.length === 1 &&
    checker.getTypeAtLocation(node.arguments[0]) === sanitizedEntry;

  const checkFileParts = (sourceFile, node) => {
    if (!ts.isNewExpression(node) || !/^(?:\w+\.)?(?:Blob|File)$/.test(node.expression.getText())) return;
    const isPart = (type) =>
      type.symbol?.name === 'Blob' || Boolean(type.flags & ts.TypeFlags.StringLiteral) || isOutboundText(type);
    const list = node.arguments?.[0];
    if (!list) return;
    for (const part of ts.isArrayLiteralExpression(list) ? list.elements : [list]) {
      if (isSanitizedJson(part)) continue;
      const isList = part === list || ts.isSpreadElement(part);
      const type = checker.getTypeAtLocation(ts.isSpreadElement(part) ? part.expression : part);
      const partType = isList ? checker.getIndexTypeOfType(type, ts.IndexKind.Number) : type;
      if (partType && getMembers(partType).every(isPart)) continue;
      report(sourceFile, part.getStart(), `a file is given text that is not outbound text: ${NEXT_STEP}`);
    }
  };

  /** Checks one node of a script. `context.owner` is the name of the function or variable of the script it is in. */
  const checkNode = (sourceFile, node, context) => {
    checkCast(sourceFile, node, context);
    checkExit(sourceFile, node, context);
    checkClipboardWriter(sourceFile, node, context);
    checkArguments(sourceFile, node, context);
    if (context.isInRegion) {
      checkUntypedResult(sourceFile, node);
      checkMergedFields(sourceFile, node);
      checkFileParts(sourceFile, node);
    } else {
      checkOutsideRegion(sourceFile, node);
    }
  };

  /** Checks a type written in a comment or a declaration file: nothing tests what these two promise. */
  const checkTypeNode = (sourceFile, node) => {
    const promised = ts.isTypePredicateNode(node) ? node.type : undefined;
    const overloaded = ts.isJSDocOverloadTag(node) ? node.typeExpression.type?.typeExpression?.type : undefined;
    const type = promised || overloaded;
    if (!type || !holdsOutboundText(checker.getTypeFromTypeNode(type))) return;
    report(sourceFile, node.getStart(), 'a type predicate or an @overload may not promise outbound text');
  };

  return { checkNode, checkTypeNode, checkUses, isClipboardCall };
};

module.exports = { createOutboundRules };
