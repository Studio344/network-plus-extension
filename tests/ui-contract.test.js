const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const css = fs.readFileSync(path.join(root, 'panel.css'), 'utf8');
const html = fs.readFileSync(path.join(root, 'panel.html'), 'utf8');
const js = fs.readFileSync(path.join(root, 'panel.js'), 'utf8');
const testSources = fs
  .readdirSync(__dirname)
  .filter((name) => name.endsWith('.test.js'))
  .map((name) => fs.readFileSync(path.join(__dirname, name), 'utf8'))
  .join('\n');

const getBlock = (pattern) => {
  const match = css.match(pattern);
  expect(match).not.toBeNull();
  return match[1];
};

const getUniqueCssRuleBlock = (selector) => {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const matches = Array.from(css.matchAll(new RegExp(`^\\s*${escapedSelector}\\{([^}]*)}`, 'gm')));
  expect(matches).toHaveLength(1);
  return matches[0][1];
};

const parseTokens = (block) =>
  Object.fromEntries(Array.from(block.matchAll(/--([a-z0-9-]+):([^;}]*)/g), (match) => [match[1], match[2].trim()]));

const hexToRgb = (hex) => {
  const value = hex.replace('#', '');
  return [0, 2, 4].map((offset) => parseInt(value.slice(offset, offset + 2), 16));
};

const relativeLuminance = (hex) => {
  const channels = hexToRgb(hex).map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
};

const contrastRatio = (foreground, background) => {
  const lighter = Math.max(relativeLuminance(foreground), relativeLuminance(background));
  const darker = Math.min(relativeLuminance(foreground), relativeLuminance(background));
  return (lighter + 0.05) / (darker + 0.05);
};

const light = parseTokens(getBlock(/\/\* --- Light Theme --- \*\/\s*:root\{([^}]*)\}/s));
const systemDark = parseTokens(getBlock(/@media \(prefers-color-scheme: dark\)\{:root\{([^}]*)\}\}/s));
const forcedDark = parseTokens(getBlock(/html\[data-theme="dark"\]\{([^}]*)\}/s));
const forcedLight = parseTokens(getBlock(/html\[data-theme="light"\]\{([^}]*)\}/s));

const semanticTextTokens = [
  'text-muted',
  'text-accent',
  'status-2xx-text',
  'status-3xx-text',
  'status-4xx-text',
  'status-5xx-text',
  'dur-ok-text',
  'dur-med-text',
  'dur-slow-text',
];
const searchColorTokens = [
  'search-yellow',
  'search-red',
  'search-green',
  'search-blue',
  'search-purple',
  'search-orange',
];
const nonTextContrastTokens = ['control-border', 'separator'];
const SEPARATOR_FOCUS_CASCADE_CONTRACT = 'workbench separator focus cascade';
const LIVE_COMMIT_BOUNDARIES = [
  {
    label: 'Export HAR',
    startMarker: "$('#exportHarBtn').addEventListener('click'",
    endMarker: '// Column settings menu and filter dialog',
    requiredPattern: /commitPendingLiveRows\(\);[\s\S]*openExportSafetyDialog\(/,
    diagnostic: 'Export HAR must commit pending live rows before openExportSafetyDialog.',
  },
  {
    label: 'Keep Selected',
    startMarker: "createRowMenuButton(uiTextFormat('menuKeepSelected',",
    endMarker: "createRowMenuButton(uiTextFormat('menuDeleteSelected',",
    requiredPattern: /commitPendingLiveRows\(\);[\s\S]*removeRowsWithUndo\(/,
    diagnostic: 'Keep Selected must commit pending live rows before removing rows.',
  },
  {
    label: 'Delete Selected',
    startMarker: "createRowMenuButton(uiTextFormat('menuDeleteSelected',",
    endMarker: 'showAccessiblePopupAt(contextMenu',
    requiredPattern: /commitPendingLiveRows\(\);[\s\S]*removeRowsWithUndo\(/,
    diagnostic: 'Delete Selected must commit pending live rows before removing rows.',
  },
];

const getLiveCommitBoundarySlice = (source, boundary) => {
  const start = source.indexOf(boundary.startMarker);
  const end = source.indexOf(boundary.endMarker, start);
  if (start < 0 || end < 0 || end <= start) {
    throw new Error(`${boundary.label} live commit boundary markers are missing or out of order.`);
  }
  return { block: source.slice(start, end), end, start };
};

const assertLiveCommitBoundary = (source, boundary) => {
  const { block } = getLiveCommitBoundarySlice(source, boundary);
  if (!boundary.requiredPattern.test(block)) throw new Error(boundary.diagnostic);
};

const assertLiveCommitFallbackContract = (source) => {
  if (!source.includes('const LIVE_COMMIT_MAX_WAIT_MS = 250;')) {
    throw new Error('Live commit fallback must keep one named 250ms maximum wait.');
  }
  if (!source.includes('const LIVE_PENDING_HIGH_WATER_MARK = 5000;')) {
    throw new Error('Live commit scheduling must keep one named 5,000-row pending high-water.');
  }
  if (!source.includes('let pendingLiveCommitTimer = null;')) {
    throw new Error('Live commit fallback must keep one shared timer handle.');
  }

  const cancelStart = source.indexOf('function cancelPendingLiveCommitTimer');
  const armStart = source.indexOf('function armPendingLiveCommitTimer');
  const commitStart = source.indexOf('function commitPendingLiveRows');
  const commitEnd = source.indexOf('function recordSkippedImportRows', commitStart);
  const scheduleStart = source.indexOf('const scheduleLiveRows =');
  const scheduleEnd = source.indexOf('if (chrome && chrome.devtools', scheduleStart);
  if (
    cancelStart < 0 ||
    armStart <= cancelStart ||
    commitStart <= armStart ||
    commitEnd <= commitStart ||
    scheduleStart < 0 ||
    scheduleEnd <= scheduleStart
  ) {
    throw new Error('Live commit fallback functions are missing or out of order.');
  }

  const cancelBlock = source.slice(cancelStart, armStart);
  const armBlock = source.slice(armStart, commitStart);
  const commitBlock = source.slice(commitStart, commitEnd);
  const scheduleBlock = source.slice(scheduleStart, scheduleEnd);
  const cancelGuard = 'if (pendingLiveCommitTimer === null) return;';
  const clearTimer = 'clearTimeout(pendingLiveCommitTimer);';
  const clearHandle = 'pendingLiveCommitTimer = null;';
  if (!cancelBlock.includes(cancelGuard) || !cancelBlock.includes(clearTimer)) {
    throw new Error('Live commit fallback cancellation must guard and clear the shared timer.');
  }
  if (cancelBlock.indexOf(clearTimer) > cancelBlock.indexOf(clearHandle)) {
    throw new Error('Live commit fallback cancellation must clear the timer before its handle.');
  }

  const armGuard = 'if (pendingLiveCommitTimer !== null) return;';
  const setTimer = 'pendingLiveCommitTimer = setTimeout(() => {';
  const callbackCommit = 'commitPendingLiveRows();';
  if (!armBlock.includes(armGuard) || !armBlock.includes(setTimer)) {
    throw new Error('Live commit fallback must coalesce requests behind one armed timer.');
  }
  if (!armBlock.includes('}, LIVE_COMMIT_MAX_WAIT_MS);')) {
    throw new Error('Live commit fallback must use the named maximum wait.');
  }
  if (armBlock.indexOf(armGuard) > armBlock.indexOf(setTimer)) {
    throw new Error('Live commit fallback must guard before arming its timer.');
  }
  if (
    armBlock.indexOf(clearHandle) < armBlock.indexOf(setTimer) ||
    armBlock.indexOf(clearHandle) > armBlock.indexOf(callbackCommit)
  ) {
    throw new Error('Live commit fallback callback must clear its handle before committing.');
  }

  const cancelCommit = 'cancelPendingLiveCommitTimer();';
  const takePendingRows = 'state.pendingLiveRows.splice(0, state.pendingLiveRows.length)';
  if (
    !commitBlock.includes(cancelCommit) ||
    commitBlock.indexOf(cancelCommit) > commitBlock.indexOf(takePendingRows)
  ) {
    throw new Error('Every live commit must cancel the fallback before taking pending rows.');
  }

  const armCommit = 'armPendingLiveCommitTimer();';
  const pendingFrameGuard = 'if (pendingLiveFrame) return;';
  const drainAwaitingRows = 'const liveRows = state.liveRowsAwaitingRender';
  const highWaterCommit =
    'if (pendingLiveRows.length >= LIVE_PENDING_HIGH_WATER_MARK) {\n' +
    '        commitPendingLiveRows();\n' +
    '      }';
  const armPendingBatch =
    'if (pendingLiveRows.length > 0) {\n' +
    '        armPendingLiveCommitTimer();\n' +
    '      }';
  if (!scheduleBlock.includes(highWaterCommit) || !scheduleBlock.includes(armPendingBatch)) {
    throw new Error('Live scheduling must independently flush high-water and arm max-wait batches.');
  }
  if (scheduleBlock.includes('state.rows.length + pendingLiveRows.length')) {
    throw new Error('Live high-water must not restore per-request flushing from retained row count.');
  }
  if (
    !scheduleBlock.includes(armCommit) ||
    scheduleBlock.indexOf(highWaterCommit) > scheduleBlock.indexOf(armPendingBatch) ||
    scheduleBlock.indexOf(armCommit) > scheduleBlock.indexOf(pendingFrameGuard)
  ) {
    throw new Error('Live scheduling must flush high-water before arming max-wait and coalescing the frame.');
  }
  const frameStart = scheduleBlock.indexOf('scheduleCaptureRender(() => {');
  const frameBlock = scheduleBlock.slice(frameStart);
  if (
    frameStart < 0 ||
    frameBlock.indexOf(callbackCommit) < 0 ||
    frameBlock.indexOf(callbackCommit) > frameBlock.indexOf(drainAwaitingRows)
  ) {
    throw new Error('The delayed frame must commit and cancel fallback work before rendering.');
  }
};

const getOutlineSelectorRule = (source, selectorSuffix) => {
  const matches = Array.from(source.matchAll(/^([^@{}\n]+)\{([^{}]*)\}$/gm)).flatMap((match) =>
    match[1]
      .split(',')
      .map((selector) => selector.trim())
      .filter(
        (selector) =>
          selector.endsWith(selectorSuffix) &&
          match[2].includes('outline:') &&
          match[2].includes('outline-offset:'),
      )
      .map((selector) => ({
        declarations: match[2],
        index: match.index,
        selector,
      })),
  );
  if (matches.length !== 1) {
    throw new Error(
      `${SEPARATOR_FOCUS_CASCADE_CONTRACT}: expected exactly one outline rule ending in ${selectorSuffix}; received ${matches.length}.`,
    );
  }
  return matches[0];
};

const getSelectorSpecificity = (selector) => {
  const ids = (selector.match(/#[\w-]+/g) || []).length;
  const classLike = (
    selector.match(/\.[\w-]+|\[[^\]]+\]|:(?!:)[\w-]+(?:\([^)]*\))?/g) || []
  ).length;
  const types = (
    selector
      .replace(/#[\w-]+|\.[\w-]+|\[[^\]]+\]|::?[\w-]+(?:\([^)]*\))?|[>+~*]/g, ' ')
      .match(/\b[a-z][\w-]*\b/gi) || []
  ).length;
  return [ids, classLike, types];
};

const compareSpecificity = (left, right) => {
  for (let index = 0; index < left.length; index++) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
};

const assertSeparatorFocusCascade = (source) => {
  const genericRule = getOutlineSelectorRule(source, '[tabindex]:focus-visible');
  if (!genericRule.declarations.includes('outline-offset:2px')) {
    throw new Error(
      `${SEPARATOR_FOCUS_CASCADE_CONTRACT}: the generic tabindex focus rule must retain its +2px offset.`,
    );
  }

  for (const selectorSuffix of ['.resizer:focus-visible', '.inspector-divider:focus-visible']) {
    const componentRule = getOutlineSelectorRule(source, selectorSuffix);
    if (
      !componentRule.declarations.includes('outline:2px solid var(--accent)') ||
      !componentRule.declarations.includes('outline-offset:-2px')
    ) {
      throw new Error(
        `${SEPARATOR_FOCUS_CASCADE_CONTRACT}: ${componentRule.selector} must declare the 2px solid inset outline.`,
      );
    }
    const componentSpecificity = getSelectorSpecificity(componentRule.selector);
    const genericSpecificity = getSelectorSpecificity(genericRule.selector);
    const comparison = compareSpecificity(componentSpecificity, genericSpecificity);
    if (comparison > 0 || (comparison === 0 && componentRule.index > genericRule.index)) continue;
    const componentSpecificityText = componentSpecificity.join('-');
    if (comparison === 0) {
      throw new Error(
        `${SEPARATOR_FOCUS_CASCADE_CONTRACT}: ${componentRule.selector} ties ${genericRule.selector} at specificity ${componentSpecificityText} and appears before the later generic rule, so its -2px outline offset loses to +2px.`,
      );
    }
    throw new Error(
      `${SEPARATOR_FOCUS_CASCADE_CONTRACT}: ${componentRule.selector} has lower specificity ${componentSpecificityText} than ${genericRule.selector}, so its -2px outline offset loses to +2px.`,
    );
  }
};


describe('accessible theme contract', () => {
  test('defines every text semantic token in all four theme locations', () => {
    for (const token of semanticTextTokens.concat(['accent-fill', 'on-accent'], searchColorTokens)) {
      for (const theme of [light, systemDark, forcedDark, forcedLight]) {
        expect(theme[token]).toMatch(/^#[0-9a-f]{6}$/i);
      }
    }
    expect(forcedLight).toEqual(
      expect.objectContaining(Object.fromEntries(semanticTextTokens.map((token) => [token, light[token]]))),
    );
    expect(forcedDark).toEqual(
      expect.objectContaining(Object.fromEntries(semanticTextTokens.map((token) => [token, systemDark[token]]))),
    );
    for (const token of searchColorTokens) {
      expect(systemDark[token]).toBe(light[token]);
      expect(forcedDark[token]).toBe(light[token]);
      expect(forcedLight[token]).toBe(light[token]);
    }
  });

  test('defines non-text contrast tokens with four-theme parity', () => {
    for (const token of nonTextContrastTokens) {
      for (const theme of [light, systemDark, forcedDark, forcedLight]) {
        expect(theme[token]).toMatch(/^#[0-9a-f]{6}$/i);
      }
      expect(forcedLight[token]).toBe(light[token]);
      expect(forcedDark[token]).toBe(systemDark[token]);
    }
  });

  test('keeps control and separator boundaries at WCAG non-text contrast', () => {
    for (const [themeName, theme] of [
      ['light', light],
      ['system dark', systemDark],
      ['forced dark', forcedDark],
      ['forced light', forcedLight],
    ]) {
      for (const token of nonTextContrastTokens) {
        for (const background of ['bg', 'surface', 'content-bg']) {
          const ratio = contrastRatio(theme[token], theme[background]);
          expect({ themeName, token, background, ratio }).toEqual(
            expect.objectContaining({ ratio: expect.any(Number) }),
          );
          expect(ratio).toBeGreaterThanOrEqual(3);
        }
      }
    }
    expect(css).toContain('border:1px solid var(--control-border)');
    expect(css).toContain('input[type="checkbox"]:not(:disabled){outline:1px solid var(--control-border)');
    expect(css).toContain('.resizer{flex:0 0 4px;cursor:col-resize;background:var(--separator)');
    expect(css).toContain('.inspector-divider{flex:0 0 3px;background:var(--separator)');
  });

  test('keeps representative small semantic text at WCAG AA contrast', () => {
    for (const [themeName, theme] of [
      ['light', light],
      ['dark', systemDark],
    ]) {
      for (const token of semanticTextTokens) {
        for (const background of ['bg', 'surface', 'content-bg']) {
          const ratio = contrastRatio(theme[token], theme[background]);
          expect({ themeName, token, background, ratio }).toEqual(
            expect.objectContaining({
              ratio: expect.any(Number),
            }),
          );
          expect(ratio).toBeGreaterThanOrEqual(4.5);
        }
      }
      expect(contrastRatio(theme['on-accent'], theme['accent-fill'])).toBeGreaterThanOrEqual(4.5);
      // An empty pane's tab stays clickable, so its 12px/600 label is
      // interactive text on the tab bar's --surface. It must clear AA at the
      // opacity it is painted with, which is why it is painted at 1. The
      // active tab paints the same pair over its --accent-dim fill.
      expect(contrastRatio(theme['text-muted'], theme.surface)).toBeGreaterThanOrEqual(4.5);
      const activeTabBackground = compositeOver(theme['accent-dim'], theme.surface);
      expect(contrastRatio(theme['text-muted'], activeTabBackground)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(theme['text-accent'], activeTabBackground)).toBeGreaterThanOrEqual(4.5);
    }
    // The signal is the marker, not a dimmed label: opacity:.55 composited
    // #526170 on #f0f2f5 down to 3.0, and #a8b4c5 on #1e293b down to 2.9.
    // Anchored on the selector, not on the exact one the fix happened to
    // write: the likeliest regression re-adds opacity to the rule that now
    // carries the colour (`.tab-btn.is-empty:not(.active)`), or folds the
    // empty tab into a grouped selector beside another dimmed control. The
    // class-name run cannot cross a brace, so it stays inside one rule.
    expect(css).not.toMatch(/\.tab-btn\.is-empty[^{}]*\{[^}]*opacity/);
    expect(css).toContain('.tab-btn.is-empty:not(.active){color:var(--text-muted)}');
    // Counted tabs get a framed badge; an uncounted empty pane keeps its
    // distinct en dash instead of advertising a zero-item count.
    expect(css).toContain('.tab-btn[data-count]::after{content:attr(data-count)}');
    expect(css).toContain('.tab-btn[data-count]:not(.is-empty)::after{color:var(--text-accent)}');
    expect(css).toContain(
      ".tab-btn.is-empty:not([data-count])::after{content:'\\2013';border-style:dashed}",
    );
    expect(js).toContain('if (count !== null && INSPECTOR_COUNTED_TABS.has(tabId)) {');
  });

  // Quiet GET and 2xx text sit directly on the row: the selected tint and the
  // zebra stripe composited over --bg are the grounds they must clear, and the
  // light --selected composite is a stronger tint than the plain row.
  const parseAlphaColor = (value) => {
    const match = value.match(/^rgba\((\d+),(\d+),(\d+),([\d.]+)\)$/);
    expect(match).not.toBeNull();
    return { rgb: match.slice(1, 4).map(Number), alpha: Number(match[4]) };
  };
  const compositeOver = (overlay, backgroundHex) => {
    const { rgb, alpha } = parseAlphaColor(overlay);
    const base = hexToRgb(backgroundHex);
    return (
      '#' +
      rgb
        .map((channel, index) => Math.round(channel * alpha + base[index] * (1 - alpha)).toString(16).padStart(2, '0'))
        .join('')
    );
  };

  test('keeps GET and 2xx text at WCAG AA on the selected and zebra row composites', () => {
    expect(compositeOver(light.selected, light.bg)).toBe('#cee1ed');
    for (const [themeName, theme] of [
      ['light', light],
      ['system dark', systemDark],
      ['forced dark', forcedDark],
      ['forced light', forcedLight],
    ]) {
      for (const overlayToken of ['selected', 'stripe']) {
        const rowBackground = compositeOver(theme[overlayToken], theme.bg);
        for (const token of ['method-get-fg', 'status-2xx-text']) {
          const ratio = contrastRatio(theme[token], rowBackground);
          expect({ themeName, overlayToken, token, rowBackground, ratio }).toEqual(
            expect.objectContaining({ ratio: expect.any(Number) }),
          );
          expect(ratio).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
    expect(light['method-get-fg']).toBe('#065f46');
    expect(light['status-2xx-text']).toBe('#065f46');
  });

  test('keeps distinct Dark reading roles legible on dense and highlighted surfaces', () => {
    const dark = systemDark;
    expect(forcedDark['text-strong']).toBe(dark['text-strong']);
    expect(forcedDark['overview-volume']).toBe(dark['overview-volume']);
    const backgrounds = [dark.bg, dark.surface, compositeOver(dark.selected, dark.bg), compositeOver(dark.stripe, dark.bg)];
    const selectedOverview = compositeOver(dark.selected, dark.surface);
    for (const status of ['2xx', '3xx', '4xx', '5xx']) {
      const token = 'status-' + status + '-text';
      expect(forcedDark[token]).toBe(dark[token]);
      for (const background of [...backgrounds, selectedOverview]) {
        expect(contrastRatio(dark[token], background)).toBeGreaterThanOrEqual(4.5);
      }
    }
    for (const background of backgrounds) {
      const supporting = contrastRatio(dark['text-muted'], background);
      const regular = contrastRatio(dark.fg, background);
      const strong = contrastRatio(dark['text-strong'], background);
      expect(supporting).toBeGreaterThanOrEqual(4.5);
      expect(regular).toBeGreaterThan(supporting);
      expect(strong).toBeGreaterThan(regular);
    }
    const selected = compositeOver(dark.selected, dark.bg);
    expect(contrastRatio(dark['overview-volume'], dark.bg)).toBeGreaterThanOrEqual(3);
    const [red, green, blue] = hexToRgb(dark['search-yellow']);
    const highlight = compositeOver('rgba(' + [red, green, blue, parseInt(dark['hl-primary-pct'], 10) / 100].join(',') + ')', selected);
    expect(contrastRatio(dark['text-strong'], highlight)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('accessible workbench static contracts', () => {
  test('does not use gradient text or thick colored side borders for row states', () => {
    expect(css).not.toMatch(/background-clip\s*:\s*text|-webkit-text-fill-color/i);
    const stateRules = Array.from(
      css.matchAll(/\.(?:highlighted-row|search-match-row|search-row-\d|multi-selected)[^{]*\{([^}]*)\}/g),
    );
    expect(stateRules.length).toBeGreaterThan(0);
    for (const rule of stateRules) {
      expect(rule[1]).not.toMatch(/border-(?:left|right)\s*:\s*(?:[2-9]|\d{2,})px/i);
    }
    expect(css).toContain('.row-state-badge');
    expect(js).toContain('Matches search ');
    // Keyword badges are visible now: a row can match several keywords while
    // the tint can only carry the first, so the badges are the only thing that
    // answers which ones a row hit. One chip per keyword, in its own colour.
    expect(js).toContain("badge.classList.add('row-state-badge--kw' + stateBadge.keywordColorIdx);");
    expect(js).toContain('const MAX_VISIBLE_KEYWORD_BADGES = 3;');
    expect(js).toContain("text: '+' + (matchedKeywords.length - shownKeywords.length),");
    // Every chip still names the full match set for a screen reader.
    expect(js).toContain('label: searchMatchLabel,');
    // Nothing renders screen-reader-only badges any more, so that branch is gone.
    expect(js).not.toContain('srOnly');
    expect(js).toContain('aria-label');
    expect(js).not.toContain("tr.setAttribute('aria-label'");
  });

  test('honors reduced motion for scale, slide, and timing width changes', () => {
    const reducedMotion = css.slice(css.indexOf('@media (prefers-reduced-motion:reduce)'));
    expect(reducedMotion).toContain('.timing-bar-seg');
    expect(reducedMotion).toContain('transition:none');
    expect(reducedMotion).toContain('transform:none');
    expect(reducedMotion).toContain('.copy-toast,.copy-toast.show{transform:translateX(-50%)}');
  });

  test('constrains every fixed popup to the viewport and uses measured clamping', () => {
    expect(css).toMatch(
      /\.filter-popup\{[^}]*position:fixed[^}]*max-width:calc\(100vw - 16px\)[^}]*max-height:calc\(100vh - 16px\)[^}]*overflow:auto/,
    );
    expect(css).toMatch(
      /\.filter-dropdown-content,\.search-color-popup,\.search-scope-popup,\.context-menu\{[^}]*max-width:calc\(100vw - 16px\)[^}]*max-height:calc\(100vh - 16px\)[^}]*overflow:auto/,
    );
    expect((js.match(/showAccessiblePopupAt\(/g) || []).length).toBeGreaterThanOrEqual(6);
    expect(js).toContain('const rect = popup.getBoundingClientRect();');
    expect(js).toContain('reclampOpenPopups();');
    expect(js).not.toContain("'var(--status-5xx)'");
    expect(js).not.toMatch(/#[0-9a-f]{3,8}/i);
  });

  test('keeps every visible deep-search target at least 24px without forcing narrow overflow', () => {
    expect(css).toMatch(/\.search-keyword-row\{[^}]*min-width:0/);
    expect(css).toMatch(/\.search-color-btn\{[^}]*width:24px[^}]*height:24px/);
    expect(css).toMatch(/\.search-keyword-input\{[^}]*min-width:0[^}]*min-height:24px/);
    expect(css).toMatch(/\.search-kw-nav\{[^}]*min-width:24px[^}]*min-height:24px/);
    expect(css).toMatch(/\.search-remove-btn\{[^}]*min-width:24px[^}]*min-height:24px/);
    expect(css).toMatch(/\.search-add-btn\{[^}]*min-height:24px[^}]*white-space:nowrap/);
    expect(css).toMatch(/\.search-scope-btn\{[^}]*min-height:24px[^}]*white-space:nowrap/);
    expect(css).toMatch(/\.search-color-swatch\{[^}]*width:24px[^}]*height:24px/);
    expect(css).toMatch(/\.search-scope-popup input\{[^}]*width:24px[^}]*height:24px/);
    expect(css).toMatch(/\.topbar button\{[^}]*min-height:32px[^}]*white-space:nowrap/);
  });

  test('stacks the workbench and rotates the main separator at 800px', () => {
    const narrowStart = css.indexOf('@media (max-width:800px)');
    const narrow = css.slice(narrowStart, css.indexOf('@media (prefers-reduced-motion:reduce)', narrowStart));
    expect(narrow).toContain('.content{flex-direction:column}');
    expect(narrow).toContain('cursor:row-resize');
    expect(narrow).toContain('border-top:1px solid var(--separator)');
    expect(js).toContain("isNarrow ? 'horizontal' : 'vertical'");
  });

  test('wraps the toolbar in a narrow panel tall enough to spare the rows', () => {
    const wrapStart = css.indexOf(
      '@media (max-width:800px) and (min-height:610px),(max-width:800px) and (min-width:510px) and (min-height:540px){',
    );
    expect(wrapStart).toBeGreaterThan(css.indexOf('@media (max-width:800px){'));
    const wrap = css.slice(wrapStart, css.indexOf('}\n', css.indexOf('{display:contents}', wrapStart)) + 1);
    expect(wrap).toContain('.topbar{flex-wrap:wrap;justify-content:flex-start;column-gap:5px;row-gap:4px}');
    expect(wrap).toContain('.topbar .left,.topbar .right{display:contents}');
    // Everywhere else the toolbar keeps one row and scrolls sideways.
    expect(css).toMatch(/\n\.topbar\{[^}]*overflow-x:auto/);
    expect(css.split('flex-wrap:wrap;justify-content:flex-start;column-gap:5px')).toHaveLength(2);
  });

  test('provides polite atomic status regions without exposing the visual count twice', () => {
    expect(html).toMatch(/<header class="topbar" aria-label="Network controls">/);
    expect(html).not.toMatch(/<header[^>]*role="toolbar"/);
    expect(html).toMatch(/id="statusText"[^>]*role="status"[^>]*aria-live="polite"[^>]*aria-atomic="true"/);
    expect(html).toMatch(/id="searchCount"[^>]*aria-hidden="true"/);
    expect(html).toMatch(/id="searchCountStatus"[^>]*role="status"[^>]*aria-live="polite"[^>]*aria-atomic="true"/);
    expect(html).toMatch(/id="counter"[^>]*aria-hidden="true"/);
    expect(html).toMatch(/id="requestCountStatus"[^>]*role="status"[^>]*aria-live="polite"[^>]*aria-atomic="true"/);
    expect(html).toMatch(/id="copyToast"[^>]*aria-hidden="true"/);
    expect(html).not.toMatch(/id="copyToast"[^>]*(?:role="status"|aria-live=)/);
    expect(html).toMatch(/id="resizer"[^>]*role="separator"[^>]*aria-orientation="vertical"[^>]*aria-valuenow="50"/);
    expect(html).not.toMatch(/id="pauseBtn"[^>]*aria-pressed/);
    expect(js).not.toContain("pauseBtn.setAttribute('aria-pressed'");
  });
});

describe('details collapse static contracts', () => {
  test('does not preserve a behavior-free collapse class contract', () => {
    const className = ['details', 'collapsed'].join('-');
    const countOccurrences = (source) => source.split(className).length - 1;

    expect({
      implementation: countOccurrences(js),
      markup: countOccurrences(html),
      styles: countOccurrences(css),
      tests: countOccurrences(testSources),
    }).toEqual({
      implementation: 0,
      markup: 0,
      styles: 0,
      tests: 0,
    });
  });
});

describe('guided sample capture static contracts', () => {
  test('renders one local-only action only for a truly empty capture', () => {
    expect(js).toContain('const mode = getEmptyStateMode(state.rows.length, visibleRowCount);');
    expect(js).toContain("if (mode === 'filtered')");
    expect(js).toContain("action.textContent = uiText(hasQuickFilter ? 'emptyRequestFiltersAction' : 'emptyFilteredAction');");
    expect(js).toContain("action.addEventListener('click', clearRequestAnalysisFilters);");
    expect(js).toContain("action.textContent = uiText('emptyCaptureAction');");
    expect(js).toContain("action.setAttribute('aria-describedby', description.id);");
    expect(js).toContain("action.addEventListener('click', activateSampleCapture);");
    expect(js).toContain('No network request is sent.');
    expect(html).not.toContain('Explore sample capture');

    const emptyStateBlock = js.slice(
      js.indexOf('function updateEmptyState'),
      js.indexOf('function updateRetentionStatus'),
    );
    expect(emptyStateBlock).not.toContain("action.setAttribute('aria-label'");
    expect(emptyStateBlock).not.toContain('innerHTML');
    // The sample action is DevTools-only: the mirror tab captures nothing
    // itself and its local sample ids would collide with the host's rows.
    expect(emptyStateBlock).toContain(
      "if (mode === 'capture' && !getMirrorViewParams(window.location ? window.location.search : '').viewerMode)",
    );
  });

  test('reclaims the narrow inspector only for a genuine capture-empty state', () => {
    const emptyStateBlock = js.slice(
      js.indexOf('function updateEmptyState'),
      js.indexOf('function updateRetentionStatus'),
    );
    expect(emptyStateBlock).toContain(
      "content.classList.toggle('capture-empty', mode === 'capture');",
    );
    expect(emptyStateBlock).not.toMatch(
      /classList\.toggle\('capture-empty',\s*(?:visibleRowCount|mode !== 'hidden')/,
    );

    const narrowStart = css.indexOf('@media (max-width:800px)');
    const narrow = css.slice(narrowStart, css.indexOf('@media (max-width:420px)', narrowStart));
    expect(css.slice(0, narrowStart)).not.toContain('.content.capture-empty');
    expect(narrow).toContain(
      '.content.capture-empty .tableWrap{flex:1 1 100%;min-height:0}',
    );
    expect(narrow).toContain(
      '.content.capture-empty .resizer,.content.capture-empty .details{display:none}',
    );
  });

  test('hides the details pane in both layouts until a request is selected', () => {
    const emptyBlock = js.slice(
      js.indexOf('function setDetailsEmpty'),
      js.indexOf('function clearDetailsPanel'),
    );
    expect(emptyBlock).toContain("content.classList.toggle('details-empty', empty);");
    expect(emptyBlock).toContain('setDetailsEmpty(empty);');
    // Only the stacked pane shortens the list, so only it scrolls the selected row back into view.
    expect(emptyBlock).toContain(
      "if (!empty) {\n      // Side by side the list keeps its height, so the row stays where it was.\n      if (window.innerWidth > NARROW_PANEL_MAX_WIDTH) return;",
    );
    expect(emptyBlock).toContain("if (selectedRow) selectedRow.scrollIntoView({ block: 'nearest' });");
    const comparisonBlock = js.slice(
      js.indexOf('function showComparisonPanel'),
      js.indexOf('function hideComparisonPanel'),
    );
    expect(comparisonBlock).toContain('setDetailsEmpty(false);\n    showDetailsPanel();');
    expect(js).toContain('if (details.hidden || !details.getClientRects().length) return;');
    // The deferred focus move rechecks in either layout, and passive repaints leave an empty pane empty.
    expect(emptyBlock).toContain("if (!content.classList.contains('details-empty')) return;");
    expect(js).not.toContain('setStackedDetailsEmpty');
    // The definition and the four repaint guards (language, stream, finished body, mirror).
    expect(js.split('detailsPaneShowsSelectedRow()').length - 1).toBe(5);
    expect(js).toContain('if (!state.selectedRow || !detailsPaneShowsSelectedRow()) return;');

    // The rules sit once each in the base workbench rules, beside the closed
    // pane's own, and no longer in the stacked @media block.
    expect(css.split('.content.details-empty').length - 1).toBe(3);
    const base = css.indexOf('.resizer[hidden],.details[hidden]{display:none}\n');
    const baseRules = css.slice(base, css.indexOf('.resizer:hover', base));
    expect(baseRules).toContain('.content.details-empty .tableWrap{flex:1 1 100%;min-height:0}\n');
    expect(baseRules).toContain('.content.details-empty .resizer,.content.details-empty .details{display:none}\n');
    const narrowStart = css.indexOf('@media (max-width:800px)');
    const narrow = css.slice(narrowStart, css.indexOf('@media (max-width:420px)', narrowStart));
    expect(narrow).not.toContain('.content.details-empty');
  });

  test('opens the stacked details at 45/55 and restores a dragged stacked share', () => {
    const narrowStart = css.indexOf('@media (max-width:800px)');
    const narrow = css.slice(narrowStart, css.indexOf('@media (max-width:420px)', narrowStart));
    expect(narrow).toContain('.tableWrap{flex:1 1 45%;min-height:120px}');
    expect(narrow).toContain('.details{flex:1 1 55%;min-width:0;min-height:160px;');
    expect(js).toContain("const STACKED_SPLIT_KEY = 'networkPlus.stackedSplit.v1';");
    expect(js).toContain('else saveStackedSplitPref(split.primaryPercent);');
    expect(js).toContain('if (isNarrow) restoreStackedSplit();\n        else restoreDetailsWidth();');
    expect(js).toContain(
      'if (window.innerWidth > NARROW_PANEL_MAX_WIDTH) restoreDetailsWidth();\n    else restoreStackedSplit();',
    );
  });

  test('skips empty grid controls and restores them for filtered, sample, and live rows', () => {
    const syncBlock = js.slice(
      js.indexOf('function syncGridControlTabStops'),
      js.indexOf('function renderHeader'),
    );
    const renderHeaderBlock = js.slice(
      js.indexOf('function renderHeader'),
      js.indexOf('function refreshSearchMatches'),
    );
    const emptyStateBlock = js.slice(
      js.indexOf('function updateEmptyState'),
      js.indexOf('function updateRetentionStatus'),
    );
    const sampleActivationBlock = js.slice(
      js.indexOf('function activateSampleCapture'),
      js.indexOf('function updateEmptyState'),
    );
    const incrementalBlock = js.slice(
      js.indexOf('function appendIncrementalRows'),
      js.indexOf('function replaceRenderedRowStates'),
    );

    expect(syncBlock).toContain(
      'const tabIndex = getGridControlTabIndex(totalRowCount, visibleRowCount);',
    );
    expect(syncBlock).toContain("$all('th[data-col-id], .col-resizer', thead)");
    expect(syncBlock).toContain('control.tabIndex = tabIndex;');
    expect(syncBlock).not.toMatch(/setAttribute|removeAttribute|disabled|hidden/);
    expect(renderHeaderBlock).toContain('th.tabIndex = gridControlTabIndex;');
    expect(renderHeaderBlock).toContain('columnResizer.tabIndex = gridControlTabIndex;');
    expect(renderHeaderBlock).toContain("th.setAttribute('aria-sort', sortState);");
    expect(renderHeaderBlock).toContain(
      "columnResizer.setAttribute('aria-valuenow', String(c.width));",
    );
    expect(emptyStateBlock).toContain(
      'syncGridControlTabStops(state.rows.length, visibleRowCount);',
    );
    expect(sampleActivationBlock).toContain('renderBody();');
    // Counted after Matches only, as a full render counts them.
    expect(incrementalBlock).toContain('updateEmptyState(visibleCount);');
    expect(incrementalBlock).toContain('const visibleCount = countVisibleRows();');
  });

  test('recovers filtered requests through the shared reset path without clearing search keywords', () => {
    const clearFiltersBlock = js.slice(
      js.indexOf('function clearColumnFilters'),
      js.indexOf('function saveViewPreset'),
    );
    expect(clearFiltersBlock).toContain('state.columnFilterRules = DEFAULT_COLUMN_FILTER_RULES();');
    expect(clearFiltersBlock).toContain('renderBody();');
    expect(clearFiltersBlock).toContain('syncSearchUIAfterRender();');
    expect(clearFiltersBlock).toContain("setStatus(uiText('statusColumnFiltersCleared'));");
    // The line the reader sees is the dictionary's, so the wording is pinned
    // where it now lives rather than at the call site.
    expect(js).toContain("      en: 'Column filters cleared',");
    expect(clearFiltersBlock).not.toMatch(/state\.search|keywords/);

    const renderBodyBlock = js.slice(
      js.indexOf('function renderBody'),
      js.indexOf('function scrollToSelectedRow'),
    );
    expect(renderBodyBlock).toContain('const restoreEmptyStateFocus = isFocusInsideEmptyState();');
    expect(renderBodyBlock).toContain('restoreFocusAfterEmptyStateChange(restoreEmptyStateFocus);');
  });

  test('exposes one native heading per rendered empty state without changing its layout', () => {
    const emptyStateBlock = js.slice(
      js.indexOf('function updateEmptyState'),
      js.indexOf('function updateRetentionStatus'),
    );
    expect(emptyStateBlock.match(/document\.createElement\('h2'\)/g) || []).toHaveLength(1);
    expect(emptyStateBlock.match(/emptyState\.appendChild\(title\);/g) || []).toHaveLength(1);
    expect(emptyStateBlock).not.toContain("setAttribute('role', 'heading')");
    expect(css).toMatch(
      /\.empty-state-title\{[^}]*margin:0[^}]*color:var\(--fg\)[^}]*font:inherit[^}]*font-weight:700/,
    );
  });

  test('keeps the action responsive, keyboard visible, and on existing theme tokens', () => {
    expect(css).toMatch(
      /\.empty-state-action\{[^}]*min-height:32px[^}]*max-width:100%[^}]*background:var\(--accent-dim\)[^}]*color:var\(--text-accent\)[^}]*white-space:nowrap/,
    );
    expect(css).toContain('.empty-state-action:focus-visible{outline:2px solid var(--accent);outline-offset:2px}');
    expect(css).toContain(
      '.empty-state-action:active{background:var(--accent-fill);color:var(--on-accent);box-shadow:inset 0 0 0 1px var(--on-accent)}',
    );
    expect(css).toContain('.empty-state-action:disabled,.empty-state-action[aria-busy="true"]');
    expect(css).toMatch(/\.empty-state\{[^}]*min-width:0[^}]*padding:24px 16px[^}]*text-align:center/);
    expect(css).toMatch(/\.empty-state-description\{[^}]*max-width:380px[^}]*overflow-wrap:anywhere/);
  });

  test('rechecks emptiness, pauses live capture, selects the first row, and performs no external action', () => {
    const activationBlock = js.slice(
      js.indexOf('function activateSampleCapture'),
      js.indexOf('function updateEmptyState'),
    );
    expect(activationBlock).toContain('if (!enterSampleCaptureMode())');
    expect(activationBlock).toContain('createSampleCaptureRequests(SAMPLE_CAPTURE_BASE_TIMESTAMP)');
    expect(activationBlock).toContain("addRowsWithRetention(rows, 'sample')");
    expect(activationBlock).toContain('selectRow(retainedRows[0], null, true);');
    expect(activationBlock).toContain("? 'statusSampleCaptureLoadedPaused'");
    expect(activationBlock).toContain(": 'statusSampleCaptureLoaded',");
    expect(js).toContain(
      "      en: 'Local sample capture: 3 synthetic requests loaded. No network traffic was sent. Live recording is paused; Clear removes the sample and resumes capture.',",
    );
    expect(activationBlock).not.toMatch(
      /fetch\s*\(|XMLHttpRequest|sendBeacon|chrome\.storage|localStorage|triggerObjectUrlDownload|exportHAR|\.click\(\)/,
    );
    const enterModeBlock = js.slice(
      js.indexOf('function enterSampleCaptureMode'),
      js.indexOf('function exitSampleCaptureMode'),
    );
    expect(enterModeBlock).toContain("}, 'enter');");
    expect(enterModeBlock).toContain('state.sampleCaptureActive = transition.active;');
    expect(enterModeBlock).toContain('state.paused = transition.paused;');

    const generatorBlock = js.slice(
      js.indexOf('function createSampleCaptureRequests'),
      js.indexOf('function serializeFilterState'),
    );
    expect(generatorBlock).not.toContain('Date.now');
    expect((generatorBlock.match(/\.test/g) || [])).toHaveLength(5);
  });

  test('prevents sample/live mixing and restores the normal capture path on Clear', () => {
    expect(js).toContain('if (state.paused || state.sampleCaptureActive) return;');
    expect(js).toContain('pauseBtn.disabled = state.sampleCaptureActive;');
    expect(js).toContain(
      'if (state.sampleCaptureActive && state.rows.length === 0 && exitSampleCaptureMode())',
    );
    expect(js).toContain('else if (sampleCaptureWasActive && evictedRows.length > 0)');
    expect(js).toContain('setStatus(formatSampleCaptureRemainingStatus(state.rows.length));');
    expect(js).toContain('Local sample capture removed. Live capture resumed.');
    const clearBlock = js.slice(
      js.indexOf("clearButton.addEventListener('click'"),
      js.indexOf('// Pause/Resume'),
    );
    expect(clearBlock).toContain('const clearedSampleCapture = snapshot.sampleCaptureActive;');
    expect(clearBlock).toContain('updateRecordState(false);');
    expect(clearBlock).toContain('detachStoredRowsForClearUndo();');
    expect(clearBlock.indexOf('detachStoredRowsForClearUndo();')).toBeLessThan(
      clearBlock.indexOf('state.columnFilterRules = DEFAULT_COLUMN_FILTER_RULES();'),
    );
    expect(clearBlock).toContain('render();');
    expect(clearBlock).toContain('clearButton.focus({ preventScroll: true });');
    expect(clearBlock).toContain("uiText(state.paused ? 'statusSampleClearedPaused' : 'statusSampleClearedActive')");
    expect(clearBlock).toContain("uiTextFormat('statusUndoClearAvailable', { seconds: CLEAR_UNDO_TIMEOUT_MS / 1000 })");
    expect(js).toContain("const fallbackControl = document.querySelector('.empty-state-action') || $('#clearBtn');");

    const importCommitBlock = js.slice(
      js.indexOf('const commitStagedImport = (stagedImport) => {'),
      js.indexOf('importBtn.addEventListener', js.indexOf('const commitStagedImport = (stagedImport) => {')),
    );
    expect(importCommitBlock).toContain('exitSampleCaptureMode();');
    expect(importCommitBlock.indexOf('exitSampleCaptureMode();')).toBeLessThan(
      importCommitBlock.indexOf('state.paused = true;'),
    );
  });

  test('preserves user filters across temporary sample mode without persistence', () => {
    expect(js).toContain('sampleCapturePreviousColumnFilterRules: null');
    const enterModeBlock = js.slice(
      js.indexOf('function enterSampleCaptureMode'),
      js.indexOf('function exitSampleCaptureMode'),
    );
    expect(enterModeBlock).toContain('planSampleCaptureFilterTransition(');
    expect(enterModeBlock).toContain('state.columnFilterRules,');
    expect(enterModeBlock).toContain("'enter',");
    expect(enterModeBlock).toContain('state.columnFilterRules = filterTransition.columnFilterRules;');
    expect(enterModeBlock).toContain(
      'state.sampleCapturePreviousColumnFilterRules = filterTransition.previousColumnFilterRules;',
    );

    const exitModeBlock = js.slice(
      js.indexOf('function exitSampleCaptureMode'),
      js.indexOf('function isFocusInsideEmptyState'),
    );
    expect(exitModeBlock).toContain('planSampleCaptureFilterTransition(');
    expect(exitModeBlock).toContain('state.sampleCapturePreviousColumnFilterRules,');
    expect(exitModeBlock).toContain("'exit',");
    expect(exitModeBlock).toContain('state.columnFilterRules = filterTransition.columnFilterRules;');
    expect(exitModeBlock).toContain(
      'state.sampleCapturePreviousColumnFilterRules = filterTransition.previousColumnFilterRules;',
    );

    const activationBlock = js.slice(
      js.indexOf('function activateSampleCapture'),
      js.indexOf('function updateEmptyState'),
    );
    expect(activationBlock).not.toContain('state.columnFilterRules = DEFAULT_COLUMN_FILTER_RULES();');

    const filterTransitionBlock = js.slice(
      js.indexOf('function planSampleCaptureFilterTransition'),
      js.indexOf('function normalizeViewPreset'),
    );
    expect(filterTransitionBlock).toContain('deserializeFilterState(serializeFilterState(currentRules))');
    expect(filterTransitionBlock).toContain('deserializeFilterState(serializeFilterState(previousRules))');
    expect(filterTransitionBlock).not.toMatch(/localStorage|chrome\.storage|state\.rows|requestHeaders|responseContent/);
  });

  test('keeps sample trust visible and transfers focus when the empty action disappears', () => {
    expect(html).toMatch(/id="sampleCaptureStatus"[^>]*class="sample-capture-status"[^>]*hidden/);
    expect(js).toContain("status.textContent = active ? 'Local sample · live paused' : '';");
    expect(js).toContain('Local synthetic requests are loaded. No network traffic was sent.');
    expect(css).toMatch(
      /\.sample-capture-status\{[^}]*border:1px solid var\(--accent\)[^}]*background:var\(--accent-dim\)[^}]*color:var\(--text-accent\)[^}]*white-space:nowrap/,
    );
    expect(css).toContain('.sample-capture-status[hidden]{display:none}');
    expect(css).toMatch(
      /\.statusbar\{[^}]*flex-wrap:wrap[^}]*overflow-x:visible[^}]*white-space:normal/,
    );
    expect(css).not.toMatch(/\.statusbar\{[^}]*overflow-x:auto/);
    expect(css).toMatch(
      /\.statusbar > span:not\(\.sr-only\),\.status-details > span\{[^}]*min-width:0[^}]*max-width:100%[^}]*overflow-wrap:anywhere/,
    );
    expect(css).toMatch(
      /#retentionStatus\{[^}]*white-space:normal[^}]*\}\s*#statsSummary\{[^}]*white-space:normal/,
    );
    expect(css).toMatch(/\.analysis-status\{[^}]*flex-wrap:wrap[^}]*max-width:100%/);
    expect(css).toMatch(
      /\.status-summary-duration\{[^}]*min-width:0[^}]*overflow-wrap:anywhere/,
    );
    expect(css).toMatch(/#counter\{[^}]*white-space:normal/);
    expect(css).toMatch(/#counter\{[^}]*align-items:center[^}]*min-height:24px/);
    expect(css).toContain("#counter::before{content:'📋'");
    expect(js).toContain('const restoreEmptyStateFocus = isFocusInsideEmptyState();');
    expect(js).toContain('restoreFocusAfterEmptyStateChange(restoreEmptyStateFocus);');
    expect(js).toContain("const target = (tbody && tbody.querySelector('tr[tabindex=\"0\"]')) || $('#filterBtn');");
    expect(js).toContain('Resume recording to capture real requests');
    const pauseBlock = js.slice(
      js.indexOf("pauseBtn.addEventListener('click'"),
      js.indexOf('// Export', js.indexOf("pauseBtn.addEventListener('click'")),
    );
    expect(pauseBlock).toContain('updateRecordState();');
    expect(pauseBlock).toContain('updateEmptyState(state.filteredRows.length);');
  });

  test('uses a narrow-only accessible disclosure for secondary status telemetry', () => {
    expect(html).toMatch(
      /id="statusDetails" class="status-details" role="group" aria-label="Retention and aggregate status details"/,
    );
    expect(html).toMatch(
      /id="statusDetailsToggle"[^>]*aria-controls="statusDetails"[^>]*aria-expanded="false"[^>]*hidden>More status<\/button>/,
    );
    const toggleTag = html.match(/<button id="statusDetailsToggle"[^>]*>/)?.[0] || '';
    expect(toggleTag).not.toContain('aria-label=');
    expect(css).toContain('.status-details{display:contents}');
    expect(css).toContain('@media (max-width:800px)');
    expect(css).toMatch(
      /\.status-details\{display:flex;[^}]*flex:1 0 100%;[^}]*flex-wrap:wrap[^}]*border-top:1px solid var\(--border\)/,
    );
    expect(css).toContain('.status-details[hidden]{display:none}');
    // The status bar compacts at 900px while the workbench stacks at 800px:
    // between 801 and 900 the side-by-side layout still has to fit the bar on
    // one row. The compact rules live only in the 900 block, after the 800
    // layout block and before the 420 block.
    expect(js).toContain("const STATUS_DETAILS_MEDIA_QUERY = '(max-width: 900px)';");
    expect(js).toContain('const NARROW_PANEL_MAX_WIDTH = 800;');
    const layoutBlockStart = css.indexOf('@media (max-width:800px)');
    const statusBlockStart = css.indexOf('@media (max-width:900px)');
    expect(statusBlockStart).toBeGreaterThan(layoutBlockStart);
    const smallBlockStart = css.indexOf('@media (max-width:420px)', layoutBlockStart);
    expect(statusBlockStart).toBeLessThan(smallBlockStart);
    const layoutBlock = css.slice(layoutBlockStart, statusBlockStart);
    expect(layoutBlock).not.toContain('.status-details');
    expect(layoutBlock).not.toContain('.statusbar');
    const statusBlock = css.slice(statusBlockStart, smallBlockStart);
    expect(statusBlock).not.toContain('.content{');
    expect(statusBlock).not.toContain('.details{');
    expect(statusBlock).toContain('.statusbar .spacer{display:none}');
    expect(statusBlock).toMatch(
      /@media \(max-width:900px\)\{[\s\S]*?\.status-details > span\{[^}]*min-width:0[^}]*max-width:100%[^}]*overflow-wrap:anywhere/,
    );
    const narrowStatusRule = css.match(/\.statusbar #statusText\{([^}]*)\}/)?.[1] || '';
    expect(narrowStatusRule).toContain('flex:1 1 auto');
    expect(narrowStatusRule).toContain('min-width:0');
    expect(narrowStatusRule).toContain('overflow-wrap:anywhere');
    expect(narrowStatusRule).toContain('white-space:normal');
    expect(narrowStatusRule).not.toMatch(/overflow:hidden|text-overflow:ellipsis|white-space:nowrap/);
    expect(css).toMatch(
      /\.statusbar #counter\{[^}]*flex:0 1 auto[^}]*min-width:0[^}]*text-overflow:ellipsis[^}]*white-space:nowrap/,
    );

    const initializerStart = js.indexOf('function initializeStatusDetailsDisclosure()');
    const initializerEnd = js.indexOf('\n  function ', initializerStart + 1);
    const initializer = js.slice(initializerStart, initializerEnd);
    expect(initializer).toContain('const matchMediaApi = getMatchMediaApi();');
    expect(initializer).toContain('if (!matchMediaApi) return;');
    expect(initializer).toContain('mediaQuery = matchMediaApi(STATUS_DETAILS_MEDIA_QUERY)');
    expect(initializer).toContain('if (!mediaQuery || typeof mediaQuery.matches');
    expect(initializer).toContain('document.activeElement === toggle');
    expect(initializer).toContain("['sampleExitBtn', 'sampleGuideBtn', 'undoClearBtn', 'clearBtn']");
    expect(initializer).toContain('fallback.focus({ preventScroll: true })');
    expect(initializer).toContain('toggle.hidden = !available');
    expect(initializer).toContain("details.addEventListener('focusin'");
    expect(initializer).toContain("details.addEventListener('focusout'");
    expect(initializer).toContain('event.relatedTarget && !details.contains(event.relatedTarget)');
    expect(initializer).toContain('detailsHadFocus || details.contains(document.activeElement)');
    expect(initializer).toContain('details.contains(document.activeElement)');
    expect(initializer).toContain('toggle.focus({ preventScroll: true })');
    expect(initializer).toContain('details.hidden = available && !expanded');
    expect(initializer).toContain("toggle.setAttribute('aria-expanded', String(visible))");
    expect(initializer).not.toContain("toggle.setAttribute('aria-label'");
    expect(initializer).not.toContain("'Show retention and aggregate status details'");
    expect(initializer).not.toContain("'Hide retention and aggregate status details'");
    expect(initializer).not.toContain('innerHTML');
    expect(js).toContain('initializeStatusDetailsDisclosure();');
    expect(css).toMatch(
      /@media \(prefers-reduced-motion:reduce\)\{[^}]*\.status-details-toggle\{transition:none\}/,
    );
  });
});

describe('sample evidence guide static contracts', () => {
  const dialogStart = html.indexOf('<dialog id="sampleGuideDialog"');
  const dialogEnd = html.indexOf('</dialog>', dialogStart);
  const dialogBlock = html.slice(dialogStart, dialogEnd);
  const tabHelperStart = js.indexOf('function getInspectorTabButton');
  const tabHelperEnd = js.indexOf('let sampleGuideDialogTrigger', tabHelperStart);
  const tabHelperBlock = js.slice(tabHelperStart, tabHelperEnd);
  const guideUiStart = js.indexOf('function resetSampleGuideDialog');
  const guideUiEnd = js.indexOf('function toggleSort', guideUiStart);
  const guideUiBlock = js.slice(guideUiStart, guideUiEnd);

  test('keeps one sample-only entry and an answer-free prompt before explicit reveal', () => {
    expect(html).toMatch(
      /id="sampleGuideBtn"[^>]*aria-haspopup="dialog"[^>]*aria-controls="sampleGuideDialog"[^>]*aria-expanded="false"[^>]*hidden disabled>Sample guide<\/button>/,
    );
    expect(dialogBlock).toContain('Which request failed?');
    expect(dialogBlock).toContain('Which Timing phase accounts for most of its duration?');
    expect(dialogBlock).toContain('Which response header gives a retry hint?');
    expect(dialogBlock).toContain('What limitation applies to what browser timing can prove?');
    expect(dialogBlock).toMatch(
      /id="sampleGuideEvidence"[^>]*aria-live="polite"[^>]*aria-atomic="true"[^>]*hidden><\/div>/,
    );
    expect(dialogBlock).not.toMatch(
      /\bPOST\b|\/v1\/orders\/preview|\b503\b|2,?200|Retry-After|root cause/i,
    );
    expect(dialogBlock).not.toMatch(/Inspect Timing evidence|Inspect Retry-After header/);
    expect(dialogBlock).toContain('Exit · restore prior recording state');
    expect(dialogBlock).toContain(
      'restores the recording state and column filters from before the sample',
    );
    expect(dialogBlock.match(/<button/g)).toHaveLength(3);
    expect(html.match(/>Sample guide<\/button>/g)).toHaveLength(1);
  });

  test('creates revealed evidence from the deterministic source using safe DOM APIs', () => {
    expect(guideUiBlock).toContain(
      'deriveSampleGuideEvidence(\n      createSampleCaptureRequests(SAMPLE_CAPTURE_BASE_TIMESTAMP)',
    );
    expect(guideUiBlock).toContain("heading.textContent = uiText('sampleEvidenceHeading');");
    expect(guideUiBlock).toContain("document.createElement('dl')");
    expect(guideUiBlock).toContain("appendSampleGuideEvidenceItem(\n      list,\n      uiText('sampleEvidenceFailedRequest')");
    expect(guideUiBlock).toContain("uiText('sampleEvidenceDominantPhase')");
    expect(guideUiBlock).toContain("uiText('sampleEvidenceRetryHint')");
    expect(guideUiBlock).toContain("uiText('sampleEvidenceLimit')");
    expect(guideUiBlock).toContain("navigationActions.className = 'sample-guide-evidence-actions';");
    expect(guideUiBlock).toContain("document.createElement('button')");
    expect(guideUiBlock).toContain("button.textContent = label;");
    expect(guideUiBlock).toContain("uiText('sampleEvidenceInspectTiming')");
    expect(guideUiBlock).toContain("uiText('sampleEvidenceInspectRetry')");
    expect(guideUiBlock).toContain("navigationStatus.setAttribute('role', 'status');");
    expect(guideUiBlock).not.toContain('innerHTML');
    expect(guideUiBlock).not.toMatch(
      /fetch\s*\(|XMLHttpRequest|sendBeacon|chrome\.storage|localStorage|analytics|telemetry/,
    );
  });

  test('shows only in sample mode and resets on close, Clear exit, and sample Undo', () => {
    const availabilityStart = js.indexOf('function updateSampleGuideAvailability');
    const availabilityEnd = js.indexOf('function updateSampleCaptureStatus', availabilityStart);
    const availabilityBlock = js.slice(availabilityStart, availabilityEnd);
    expect(availabilityBlock).toContain(
      'state.sampleCaptureActive && Number.isFinite(visibleRowCount) && visibleRowCount > 0',
    );
    expect(availabilityBlock).toContain('guideButton.hidden = !available;');
    expect(availabilityBlock).toContain('guideButton.disabled = !available;');
    expect(availabilityBlock).toContain('closeSampleGuideDialog(false);');

    const emptyStateStart = js.indexOf('function updateEmptyState');
    const emptyStateEnd = js.indexOf('function updateRetentionStatus', emptyStateStart);
    expect(js.slice(emptyStateStart, emptyStateEnd)).toContain(
      'updateSampleGuideAvailability(visibleRowCount);',
    );

    const openStart = js.indexOf('function openSampleGuideDialog');
    const openEnd = js.indexOf('function closeSampleGuideDialog', openStart);
    expect(js.slice(openStart, openEnd)).toContain('if (!state.sampleCaptureActive');

    const exitStart = js.indexOf('function exitSampleCaptureMode');
    const exitEnd = js.indexOf('function isFocusInsideEmptyState', exitStart);
    expect(js.slice(exitStart, exitEnd)).toContain('closeSampleGuideDialog(false);');

    const resetStart = js.indexOf('function resetSampleGuideDialog');
    const resetEnd = js.indexOf('function appendSampleGuideEvidenceItem', resetStart);
    const resetBlock = js.slice(resetStart, resetEnd);
    expect(resetBlock).toContain("evidence.textContent = '';");
    expect(resetBlock).toContain('evidence.hidden = true;');
    expect(resetBlock).toContain('revealButton.hidden = false;');

    const restoreStart = js.indexOf('const restoreClearUndoSnapshot = (snapshot) => {');
    const restoreEnd = js.indexOf('// [U4] Clear', restoreStart);
    expect(js.slice(restoreStart, restoreEnd)).toContain('updateRecordState(false);');
    expect(js).not.toContain('sampleGuideRevealed');
    expect(js).not.toContain('sampleGuideNavigationAttempt');
  });

  test('offers one shared fail-closed sample exit from status and guide surfaces', () => {
    expect(html).toMatch(
      /id="sampleExitBtn"[^>]*class="sample-exit-btn"[^>]*hidden disabled>Exit · restore prior recording state<\/button>/,
    );
    expect(dialogBlock).toMatch(
      /id="sampleGuideExitBtn"[^>]*class="sample-guide-exit-btn"[^>]*aria-describedby="sampleGuideExitHelp"[^>]*hidden disabled>Exit · restore prior recording state<\/button>/,
    );
    const exitPlanStart = js.indexOf('function planSampleCaptureExit');
    const exitPlanEnd = js.indexOf('function createSampleCaptureRequests', exitPlanStart);
    const exitPlanBlock = js.slice(exitPlanStart, exitPlanEnd);
    expect(exitPlanBlock).toContain("context.sampleCaptureActive !== true");
    expect(exitPlanBlock).toContain('rows.length !== SAMPLE_CAPTURE_SIGNATURES.length');
    expect(exitPlanBlock).toContain("row._captureSource !== 'sample'");
    expect(exitPlanBlock).toContain("unavailable('sample-signature-mismatch')");
    expect(exitPlanBlock).not.toMatch(/fetch\s*\(|chrome\.storage|localStorage|innerHTML/);

    const exitUiStart = js.indexOf('function getSampleCaptureExitPlan');
    const exitUiEnd = js.indexOf('function toggleSort', exitUiStart);
    const exitUiBlock = js.slice(exitUiStart, exitUiEnd);
    const guardIndex = exitUiBlock.indexOf('if (!plan.available)');
    const removalIndex = exitUiBlock.indexOf('removeRowsFromState(plan.rows, false);');
    expect(exitUiBlock).toContain(
      'isActiveRetainedRow(row, state.retainedRows, state.activeRows)',
    );
    expect(guardIndex).toBeGreaterThan(-1);
    expect(removalIndex).toBeGreaterThan(guardIndex);
    expect(exitUiBlock).toContain('render();');
    expect(exitUiBlock).toContain('syncSearchUIAfterRender();');
    expect(exitUiBlock).toContain('clearDetailsPanel();');
    expect(exitUiBlock).toContain(
      "document.querySelector('.empty-state-action') || $('#clearBtn')",
    );
    expect(js).toContain('Previous recording state and column filters restored.');
    expect(exitUiBlock).toContain("uiText(state.paused ? 'statusSampleExitedPaused' : 'statusSampleExitedActive')");
    expect(exitUiBlock).toContain(
      "statusButton.addEventListener('click', exitLocalSampleCapture);",
    );
    expect(exitUiBlock).toContain(
      "guideButton.addEventListener('click', exitLocalSampleCapture);",
    );
    expect(exitUiBlock).not.toContain('createClearUndoSnapshot');
    expect(exitUiBlock).not.toContain('armClearUndoSnapshot');
  });

  test('restores focus for close and Escape without targeting a hidden trigger on exit', () => {
    expect(guideUiBlock).toContain("dialog.addEventListener('cancel', (event) => {");
    expect(guideUiBlock).toContain('event.preventDefault();');
    expect(guideUiBlock).toContain('closeSampleGuideDialog(true);');
    expect(guideUiBlock).toContain('if (event.target === dialog) closeSampleGuideDialog(true);');
    expect(guideUiBlock).toContain('if (restoreFocus === false) sampleGuideDialogTrigger = null;');
    expect(guideUiBlock).toContain('trigger.isConnected !== false && !trigger.hidden');
    expect(guideUiBlock).toContain('trigger.focus({ preventScroll: true });');
    expect(guideUiBlock).toContain('heading.focus({ preventScroll: true });');
    expect(guideUiBlock).toContain("const closeButton = $('#sampleGuideCloseBtn');");
    expect(guideUiBlock).toContain('if (!dialog || !button || !closeButton || !revealButton) return;');
    expect(guideUiBlock).toContain(
      "closeButton.addEventListener('click', () => closeSampleGuideDialog(true));",
    );
    expect(guideUiBlock).toContain('closeSampleGuideDialog(false);');
    expect(guideUiBlock).toContain('selectRow(plan.targetRow, null, true);');
    expect(guideUiBlock).toContain('scrollToSelectedRow();');
    expect(guideUiBlock).toContain("activateInspectorTab('res-tab-bar', plan.tabId, true);");
    expect(js.indexOf('function scrollToSelectedRow')).toBeLessThan(js.indexOf('function init()'));
  });

  test('keeps unavailable evidence inert and clears only blocking sample-local column filters', () => {
    const navigationStart = guideUiBlock.indexOf('function navigateToSampleEvidence');
    const unavailableGuard = guideUiBlock.indexOf('if (!plan.available', navigationStart);
    const filterReset = guideUiBlock.indexOf('previousFilterRules = serializeFilterState', navigationStart);
    expect(unavailableGuard).toBeGreaterThan(navigationStart);
    expect(filterReset).toBeGreaterThan(unavailableGuard);
    expect(guideUiBlock).toContain(
      'isActiveRetainedRow(row, state.retainedRows, state.activeRows)',
    );
    expect(js).toContain(
      "const captureSource = ['sample', 'import', 'live'].includes(source) ? source : 'live';",
    );
    expect(js).toContain('row._captureSource = captureSource;');
    expect(guideUiBlock).toContain('for (const colId of plan.blockingFilterIds)');
    expect(guideUiBlock).toContain('state.columnFilterRules[colId] = defaults[colId];');
    expect(guideUiBlock).toContain(
      'state.columnFilterRules = deserializeFilterState(previousFilterRules);',
    );
    expect(guideUiBlock).toContain('sample-only column ');
    expect(guideUiBlock).toContain('pre-sample filters return when sample mode exits');
    expect(guideUiBlock).toContain('announceSampleEvidenceNavigation(statusElement, unavailableMessage);');
  });

  test('synchronizes search counts and navigation controls after filter reset and rollback', () => {
    const navigationStart = guideUiBlock.indexOf('function navigateToSampleEvidence');
    const navigationEnd = guideUiBlock.indexOf(
      'function createSampleGuideEvidenceAction',
      navigationStart,
    );
    const navigationBlock = guideUiBlock.slice(navigationStart, navigationEnd);
    expect(js).toContain('syncSearchUI: null,');
    expect(guideUiBlock).toContain(
      "if (typeof state.syncSearchUI === 'function') state.syncSearchUI();",
    );
    expect(navigationBlock.match(/syncSearchUIAfterRender\(\);/g)).toHaveLength(2);
    expect(navigationBlock).toMatch(
      /state\.columnFilterRules = deserializeFilterState\(previousFilterRules\);\s+renderBody\(\);\s+syncSearchUIAfterRender\(\);/,
    );
    expect(js).toContain('state.syncSearchUI = updateSearchUI;');
    expect(js).toContain("text = '0';");
    expect(js).toContain('text = (kwCurIdx + 1) + \'/\' + kwMatchCount;');
    expect(js).toContain('if (countSpan.textContent !== text) countSpan.textContent = text;');
    expect(js).toContain('prevBtn.disabled = kwMatchCount === 0;');
    expect(js).toContain('nextBtn.disabled = kwMatchCount === 0;');
  });

  test('announces concise evidence destinations and preserves accessible tab keyboard behavior', () => {
    expect(guideUiBlock).toContain("'Opened Response '");
    expect(guideUiBlock).toContain("'Dominant phase: '");
    expect(guideUiBlock).toContain("evidence.retryHeaderName + ' is '");
    expect(guideUiBlock).toContain('setStatus(message, true);');
    expect(tabHelperBlock).toContain("candidate.setAttribute('aria-selected', String(isActive));");
    expect(tabHelperBlock).toContain('candidate.tabIndex = isActive ? 0 : -1;');
    expect(tabHelperBlock).toContain('pane.hidden = !isActive;');
    expect(tabHelperBlock).toContain('activeButton.focus();');
    expect(tabHelperBlock).toContain("['ArrowLeft', 'ArrowRight', 'Home', 'End']");
    expect(tabHelperBlock).toContain('getNextTabIndex(');
    expect(js).toContain("initializeInspectorTabBar('req-tab-bar');");
    expect(js).toContain("initializeInspectorTabBar('res-tab-bar');");
  });

  test('keeps prompt, reveal, and close controls narrow-safe and at least 24px', () => {
    expect(css).toMatch(
      /\.sample-guide-btn,\.sample-exit-btn,\.status-details-toggle,\.ws-capture-btn\{[^}]*min-height:24px[^}]*white-space:nowrap/,
    );
    expect(css).toMatch(
      /#sampleGuideDialog\{[^}]*width:min\(480px,calc\(100vw - 16px\)\)[^}]*max-height:min\(calc\(100vh - 16px\),calc\(100dvh - 16px\)\)[^}]*overflow:auto/,
    );
    expect(css).toMatch(/\.sample-guide-form button\{[^}]*min-height:32px/);
    expect(css).toContain('.sample-guide-form button:focus-visible');
    expect(css).toContain('.sample-guide-prompts{');
    expect(css).toContain('overflow-wrap:anywhere');
    expect(css).toContain('.sample-guide-actions{flex-wrap:wrap}');
    expect(css).toContain('.sample-guide-actions button{flex:1 1 auto}');
    expect(css).toContain('.sample-guide-form .sample-guide-exit-btn{white-space:nowrap}');
    expect(css).toMatch(
      /\.sample-guide-evidence-actions\{[^}]*display:flex[^}]*flex-wrap:wrap[^}]*min-width:0/,
    );
    expect(css).toMatch(
      /\.sample-guide-evidence-actions button\{[^}]*flex:1 1 180px[^}]*min-width:0[^}]*white-space:nowrap/,
    );
    expect(css).toContain('.sample-guide-navigation-status{min-height:16px');
    const reducedMotion = css.slice(css.indexOf('@media (prefers-reduced-motion:reduce)'));
    expect(reducedMotion).toContain('.sample-guide-btn');
    expect(reducedMotion).toContain('.sample-exit-btn');
    expect(reducedMotion).toContain('transition:none');
  });
});

describe('recoverable Clear Undo static contracts', () => {
  test('adds a transient named keyboard action beside the polite status text', () => {
    expect(html).toMatch(
      /<button id="undoClearBtn"[^>]*type="button"[^>]*aria-label="Undo clear"[^>]*hidden disabled>Undo clear<\/button><span id="statusText"[^>]*role="status"[^>]*aria-live="polite"[^>]*aria-atomic="true"[^>]*>Loaded<\/span>/,
    );
    expect(css).toMatch(
      /\.undo-clear-btn\{[^}]*min-height:24px[^}]*border:1px solid var\(--accent\)[^}]*background:var\(--accent-dim\)[^}]*color:var\(--text-accent\)[^}]*white-space:nowrap[^}]*transition:background-color 0\.15s/,
    );
    expect(css).toContain('.undo-clear-btn:hover{background:var(--accent-fill);border-color:var(--accent);color:var(--on-accent)}');
    expect(css).toContain('.undo-clear-btn:focus-visible{outline:2px solid var(--accent);outline-offset:2px}');
    expect(css).toContain('.undo-clear-btn:disabled{opacity:.5;cursor:not-allowed}');
    expect(css).toContain('.undo-clear-btn[hidden]{display:none}');
  });

  test('consumes each snapshot before restoring or disposing it and expires on a named timeout', () => {
    expect(js).toContain('const CLEAR_UNDO_TIMEOUT_MS = 10000;');
    const consumeStart = js.indexOf('function consumeClearUndoSnapshot');
    const consumeEnd = js.indexOf('function focusClearAfterUndoUnavailable', consumeStart);
    const consumeBlock = js.slice(consumeStart, consumeEnd);
    expect(consumeBlock).toContain('state.clearUndoSnapshot = null;');
    expect(consumeBlock.indexOf('state.clearUndoSnapshot = null;')).toBeLessThan(
      consumeBlock.indexOf('updateClearUndoAction();'),
    );
    expect(consumeBlock).toContain('clearTimeout(clearUndoTimer);');

    const armStart = js.indexOf('function armClearUndoSnapshot');
    const armEnd = js.indexOf('function reconcileClearUndoAfterRetentionPressure', armStart);
    const armBlock = js.slice(armStart, armEnd);
    expect(armBlock).toContain('setTimeout(() => {');
    expect(armBlock).toContain('}, CLEAR_UNDO_TIMEOUT_MS);');
    expect(armBlock).toContain("disposeClearUndoSnapshot(\n        'timeout'");

    const undoStart = js.indexOf("undoClearButton.addEventListener('click'");
    const undoEnd = js.indexOf('// Pause/Resume', undoStart);
    const undoBlock = js.slice(undoStart, undoEnd);
    expect(undoBlock).toContain("consumeClearUndoSnapshot('undo')");
    expect(undoBlock.indexOf("consumeClearUndoSnapshot('undo')")).toBeLessThan(
      undoBlock.indexOf('restoreClearUndoSnapshot(consumed.snapshot)'),
    );
  });

  test('holds row identities inside existing request and body-cache accounting', () => {
    const snapshotStart = js.indexOf('function createClearUndoSnapshot');
    const snapshotEnd = js.indexOf('function detachStoredRowsForClearUndo', snapshotStart);
    const snapshotBlock = js.slice(snapshotStart, snapshotEnd);
    expect(snapshotBlock).toContain('const rows = state.rows.slice();');
    expect(snapshotBlock).not.toMatch(/requestHeaders|responseHeaders|requestPostData|responseContent|localStorage|chrome\.storage/);

    const addStart = js.indexOf('function addRowsWithRetention');
    const addEnd = js.indexOf('function recordSkippedImportRows', addStart);
    const addBlock = js.slice(addStart, addEnd);
    expect(addBlock).toContain('undoSnapshot ? undoSnapshot.rows : []');
    expect(addBlock).toContain('state.rows = retentionPlan.retainedActiveRows;');
    expect(addBlock).toContain('undoSnapshot.rows = retentionPlan.retainedHeldRows;');
    expect(addBlock.indexOf('undoSnapshot ? undoSnapshot.rows : []')).toBeLessThan(
      addBlock.indexOf('state.rows,'),
    );
    expect(addBlock).toContain('cleanupEvictedRowReferences(retentionPlan.evictedRows, true);');
    expect(js).toContain("releaseResponseContent(row, 'row-evicted', false);");
    expect(js).toContain('row._responseContentPromise = null;');
    expect(js).toContain('row._reqObj = null;');
  });

  test('restores prior filters, search, selection, detail, sort, sample, pause, and focus context', () => {
    const restoreStart = js.indexOf('const restoreClearUndoSnapshot = (snapshot) => {');
    const restoreEnd = js.indexOf('// [U4] Clear', restoreStart);
    const restoreBlock = js.slice(restoreStart, restoreEnd);
    for (const expected of [
      'state.rows = restorePlan.rows.concat(activeRows).sort((a, b) => a.id - b.id);',
      'state.columnFilterRules = restorePlan.columnFilterRules;',
      'state.sort = restorePlan.sort;',
      'state.paused = restorePlan.paused;',
      'state.sampleCaptureActive = restorePlan.sampleCaptureActive;',
      'state.search.keywords = restorePlan.searchKeywords;',
      'state.search.scope = restorePlan.searchScope;',
      'state.selectedRows = new Set(restorePlan.selectedRows);',
      'state.highlightedRows.set(row, colorClass);',
      'selectRow(restorePlan.selectedRow, null, false);',
      'syncSearchScopeControls();',
      'toggleSearchPanel(restorePlan.searchPanelVisible, false);',
      'restoreSearchNavigation(restorePlan);',
      'state.pendingRowFocusId = focusRow ? String(focusRow.id) : null;',
      "uiTextFormat(missingCount > 0 ? 'statusRestoredRequestsWithEviction' : 'statusRestoredRequests'",
    ]) {
      expect(restoreBlock).toContain(expected);
    }
    expect(restoreBlock).toContain('state.rows = restorePlan.rows.concat(activeRows).sort((a, b) => a.id - b.id);');
    expect(restoreBlock).not.toContain('state.nextId =');
  });

  test('commits superseded snapshots and invalidates a sample before accepting live traffic', () => {
    const clearStart = js.indexOf("clearButton.addEventListener('click'");
    const clearEnd = js.indexOf("undoClearButton.addEventListener('click'", clearStart);
    const clearBlock = js.slice(clearStart, clearEnd);
    expect(clearBlock.indexOf("disposeClearUndoSnapshot('clear')")).toBeLessThan(
      clearBlock.indexOf('createClearUndoSnapshot(searchPanelVisible)'),
    );

    const sampleStart = js.indexOf('function activateSampleCapture');
    const sampleEnd = js.indexOf('function updateEmptyState', sampleStart);
    const sampleBlock = js.slice(sampleStart, sampleEnd);
    expect(sampleBlock.indexOf("disposeClearUndoSnapshot('sample')")).toBeLessThan(
      sampleBlock.indexOf('enterSampleCaptureMode()'),
    );

    const importStart = js.indexOf('const commitStagedImport = (stagedImport) => {');
    const importEnd = js.indexOf('importBtn.addEventListener', importStart);
    const importBlock = js.slice(importStart, importEnd);
    expect(importBlock.indexOf("disposeClearUndoSnapshot('import')")).toBeLessThan(
      importBlock.indexOf('clearStoredRows();'),
    );

    const liveStart = js.indexOf('const addFinishedRow = (request) => {');
    const liveEnd = js.indexOf('scheduleLiveRows();', liveStart);
    const liveBlock = js.slice(liveStart, liveEnd);
    const commitStart = js.indexOf('function commitPendingLiveRows');
    const commitEnd = js.indexOf('function recordSkippedImportRows', commitStart);
    const commitBlock = js.slice(commitStart, commitEnd);
    expect(liveBlock.indexOf("disposeClearUndoSnapshot(\n          'live'")).toBeLessThan(
      liveBlock.indexOf('const row = buildRowFromRequest(request);'),
    );
    expect(liveBlock).toContain('keep sample and live traffic separate');
    expect(liveBlock).toContain('pendingLiveRows.push(row);');
    expect(liveBlock).not.toContain('automaticResponsePrefetchScheduler.enqueue(row);');
    expect(commitBlock).toContain('state.automaticResponsePrefetchScheduler.enqueue(row);');
  });
});

describe('capture retention static contracts', () => {
  test('provides a labelled narrow-safe settings dialog without an unlimited-retention warning', () => {
    expect(html).toMatch(/id="settingsBtn"[^>]*aria-haspopup="dialog"[^>]*aria-controls="settingsDialog"/);
    expect(html).toMatch(/<dialog id="settingsDialog"[^>]*aria-labelledby="settingsDialogTitle"/);
    expect(html).toMatch(
      /<label for="retentionLimit" data-i18n="settingsRetentionLimitLabel">Maximum retained requests<\/label>/,
    );
    // Unlimited is the default, so a red warning sat in every dialog; the user asked to drop it.
    expect(html).toMatch(/<input id="retentionUnlimited" type="checkbox" \/>/);
    expect(html).not.toContain('retentionWarning');
    expect(css).not.toContain('retention-warning');
    expect(html).toMatch(/id="retentionStatus"[^>]*>cache /);
    expect(html).not.toMatch(/id="retentionStatus"[^>]*>[^<]*Retention /);
    expect(html).toMatch(/id="settingsBtn"[^>]*>🎛️ Settings</);
    expect(html).not.toMatch(/id="retentionStatus"[^>]*(?:role|aria-live)=/);
    expect(html).toMatch(/id="retentionAnnouncement"[^>]*class="sr-only"[^>]*role="status"[^>]*aria-live="polite"/);
    expect(css).toMatch(/#settingsDialog\{[^}]*width:min\(420px,calc\(100vw - 16px\)\)[^}]*overflow:auto/);
  });

  test('keeps Settings Close in view in a short panel and lays the sections in three columns when it is wide', () => {
    // Three groups in reading order; they take no box in a tall panel.
    expect(html).toMatch(
      /<h2 id="settingsDialogTitle"[^>]*>Settings<\/h2>\s*<div class="settings-body">\s*<div class="settings-column">\s*<section[^>]*aria-labelledby="langSectionTitle">[\s\S]*?<\/section>\s*<section[^>]*aria-labelledby="themeSectionTitle">[\s\S]*?<\/section>\s*<\/div>\s*<div class="settings-column">\s*<section[^>]*aria-labelledby="densitySectionTitle">[\s\S]*?<\/section>\s*<section id="sseCaptureSettings"[\s\S]*?<\/section>\s*<\/div>\s*<div class="settings-column">\s*<section class="settings-section retention-section" aria-labelledby="retentionSectionTitle">[\s\S]*?<\/section>\s*<\/div>\s*<\/div>\s*<div class="settings-actions">/,
    );
    expect(css).toContain('.settings-body,.settings-column{display:contents}');
    const block = (query) => {
      const start = css.indexOf('@media ' + query + '{');
      expect(start).toBeGreaterThan(-1);
      return css.slice(start, css.indexOf('\n}', start));
    };
    const short = block('(max-height:880px)');
    expect(short).toContain('.settings-form{grid-template:auto minmax(0,1fr)/minmax(0,1fr) auto;');
    expect(short).toContain('max-height:calc(100vh - 18px)');
    expect(short).toContain('.settings-actions{grid-area:1/2}');
    expect(short).toMatch(/\.settings-body\{grid-area:2\/1\/3\/3;[^}]*min-height:0;overflow:auto\}/);
    const wide = block('(max-height:880px) and (min-width:720px)');
    expect(wide).toContain('#settingsDialog{width:min(1120px,calc(100vw - 16px))}');
    expect(wide).toContain('.settings-body{grid-template-columns:repeat(3,minmax(0,1fr));');
    expect(wide).toContain('.settings-column{display:grid;gap:6px}');
    expect(wide).toContain('grid-auto-flow:row dense');
    // The label column gives way; Save's column fits the button, so it never
    // overflows onto the checkbox label.
    expect(wide).toContain('.retention-section{grid-template-columns:minmax(0,1fr) auto;');
    // From 1000px wide Density and SSE take a column each; the groups size by their text.
    const wider = block('(max-height:880px) and (min-width:1000px)');
    expect(wider).toContain('.settings-body{display:flex;align-items:flex-start;gap:8px}');
    expect(wider).toContain('.settings-column{flex:1.5 1 0;min-width:0}');
    expect(wider).toContain('.settings-column:nth-child(2){display:contents}');
    expect(wider).toContain('.settings-column:nth-child(2)>.settings-section{flex:.9 1 0;min-width:0}');
    expect(wider).toContain('.settings-column:last-child{flex-grow:1.9}');
    // Every control keeps a 24px target.
    const heights = [...(short + wide).matchAll(/min-height:(\d+)px/g)].map((match) => Number(match[1]));
    expect(heights.length).toBeGreaterThan(0);
    heights.forEach((value) => expect(value).toBeGreaterThanOrEqual(24));
  });

  test('persists named budgets and routes live and imported rows through one policy', () => {
    expect(js).toContain('const DEFAULT_REQUEST_RETENTION_LIMIT = 20000;');
    expect(js).toContain('const AUTOMATIC_RESPONSE_PREFETCH_CONCURRENCY = 4;');
    expect(js).toContain('const MAX_RESPONSE_BODY_BYTES = 1024 * 1024;');
    expect(js).toContain('const MAX_RESPONSE_CACHE_BYTES = 32 * 1024 * 1024;');
    expect(js).toContain("const RETENTION_KEY = 'networkPlus.retention.v1';");
    expect(js).toContain("addRowsWithRetention(stagedImport.rows, 'import')");
    expect(js).toContain("addRowsWithRetention(queuedRows, 'live')");
    const clearBlock = js.slice(js.indexOf("clearButton.addEventListener('click'"), js.indexOf('// Pause/Resume'));
    expect(clearBlock).toContain('detachStoredRowsForClearUndo();');
    expect(clearBlock).not.toContain('state.nextId = 1');
  });

  test('uses constant-time row liveness and bounded import construction', () => {
    expect(js).toContain('retainedRows: new Set()');
    expect(js).toContain('activeRows: new Set()');
    expect(js).not.toContain('state.rows.includes(row)');
    expect(js).not.toContain('const importedRows = []');
    expect(js).toContain('const importPlan = planImportRetention(');
    expect(js).toContain('const extractedEntries = new Map();');
    expect(js).toContain('unzip.register(fflate.UnzipInflate);');
    expect(js).toContain('sourceOffset + SAZ_SOURCE_CHUNK_BYTES');
    expect(js).toContain('activeFileCount < MAX_SAZ_CONCURRENT_EXTRACTIONS');
    expect(js).not.toContain('AsyncUnzipInflate');
    expect(js).not.toContain('window.fflate.unzipSync');
    expect(js).toContain("const renderedRows = $('#tbody') ? $all('tr[data-row-id]', $('#tbody')) : [];");
    expect(js).not.toContain("document.querySelector('tr[data-row-id=\"' + row.id");
  });

  test('keeps imports atomic and single-flight with bounded SAZ extraction', () => {
    expect(html).toMatch(/id="importBtn"[^>]*aria-busy="false"/);
    expect(js).toContain('const commitStagedImport = (stagedImport) => {');
    expect(js).toContain('const stagedImport =');
    expect(js.indexOf('const stagedImport =')).toBeLessThan(js.indexOf('commitStagedImport(stagedImport)'));
    expect(js).toContain('let importInProgress = false;');
    expect(js).toContain('importBtn.disabled = busy;');
    expect(js).toContain("importBtn.setAttribute('aria-busy', busy ? 'true' : 'false');");
    expect(js).toContain('importFile.value = \'\';');
    expect(js).toContain('MAX_SAZ_SOURCE_BYTES = 32 * 1024 * 1024');
    expect(js).toContain('MAX_SAZ_TOTAL_UNCOMPRESSED_BYTES = 64 * 1024 * 1024');
    expect(js).toContain('MAX_SAZ_CONCURRENT_EXTRACTIONS = 4');
    expect(js).not.toContain("console.error('Failed to parse SAZ pair'");
    // The shared import routine (file picker and mirror transfers alike)
    // must fail without touching capture state.
    const catchBlock = js.slice(
      js.indexOf('} catch (error) {', js.indexOf('importCapturedFile = async (file)')),
      js.indexOf('} finally {', js.indexOf('importCapturedFile = async (file)')),
    );
    expect(catchBlock).not.toContain('clearStoredRows');
    expect(catchBlock).not.toContain('state.paused');
  });

  test('debounces meaningful retention announcements without making cache bytes live', () => {
    expect(js).toContain('const RETENTION_ANNOUNCE_MS = 750;');
    expect(js).toContain("const el = $('#retentionAnnouncement');");
    const statusStart = js.indexOf('function updateRetentionStatus');
    const statusEnd = js.indexOf('function updateTableSummary', statusStart);
    expect(js.slice(statusStart, statusEnd)).not.toContain('queueRetentionAnnouncement');
    expect(js).toContain('const AUTOMATIC_RESPONSE_PREFETCH_FAILURE_DEBOUNCE_MS = 750;');
    expect(js).toContain('const AUTOMATIC_RESPONSE_PREFETCH_FAILURE_MAX_WAIT_MS = 5000;');
    expect(js).toContain('formatAutomaticResponsePrefetchFailureSummary(failureCount)');
  });

  test('bounds only automatic prefetch while foreground work shares or bypasses the queue', () => {
    const schedulerStart = js.indexOf('function createAutomaticResponsePrefetchScheduler');
    const schedulerEnd = js.indexOf('function cancelAutomaticResponsePrefetchRows', schedulerStart);
    const schedulerBlock = js.slice(schedulerStart, schedulerEnd);
    expect(schedulerBlock).toContain('const queuedRows = new Map();');
    expect(schedulerBlock).toContain('const backgroundRows = new Map();');
    expect(schedulerBlock).toContain('const observedForegroundRows = new Map();');
    expect(schedulerBlock).toContain('const pendingFailureRows = new Set();');
    expect(schedulerBlock).toContain('while (backgroundRows.size < concurrency)');
    expect(schedulerBlock).toContain('observeForegroundPromise(row, existingPromise);');
    expect(schedulerBlock).toContain('entry.row = null;');
    expect(schedulerBlock).toContain('.catch(reportInternalError)');
    expect(schedulerBlock).toContain('const resumeRows = (rows) => {');
    expect(schedulerBlock).toContain('const markRecovered = (row) => {');

    const cleanupStart = js.indexOf('function cleanupEvictedRowReferences');
    const cleanupEnd = js.indexOf('function removeRowsFromState', cleanupStart);
    expect(js.slice(cleanupStart, cleanupEnd)).toContain(
      'cancelAutomaticResponsePrefetchRows(evictedRows, false);',
    );
    const detachStart = js.indexOf('function detachStoredRowsForClearUndo');
    const detachEnd = js.indexOf('function updateClearUndoAction', detachStart);
    expect(js.slice(detachStart, detachEnd)).toContain(
      'cancelAutomaticResponsePrefetchRows(state.rows, true);',
    );
    const restoreStart = js.indexOf('const restoreClearUndoSnapshot = (snapshot) => {');
    const restoreEnd = js.indexOf('// [U4] Clear', restoreStart);
    expect(js.slice(restoreStart, restoreEnd)).toContain(
      'state.automaticResponsePrefetchScheduler.resumeRows(restorePlan.rows);',
    );

    const detailsStart = js.indexOf('function selectRow');
    const detailsEnd = js.indexOf('// Section 14: Export', detailsStart);
    const detailsBlock = js.slice(detailsStart, detailsEnd);
    expect(detailsBlock).toContain('else readSelectedResponseBody(row);');
    expect(js).toContain('readSelectedResponseBody(row, event.currentTarget);');
    expect(html).toContain('id="retryResponseBody"');
    expect(js).not.toContain('Network+ automatic response prefetch failed for');
    expect(js).toContain('const pending = fetchResponsePayload(row);');
    expect(js).toContain('let statusGeneration = 0;');
    const statusStart = js.indexOf('function setStatus');
    const statusEnd = js.indexOf('let requestCountAnnouncementTimer', statusStart);
    const statusBlock = js.slice(statusStart, statusEnd);
    expect(statusBlock.indexOf('statusGeneration += 1;')).toBeLessThan(
      statusBlock.indexOf('planStatusAnnouncement('),
    );
    expect(statusBlock).toContain('if (statusGeneration === generation) el.textContent = plan.text;');
  });

  test('keeps the retention presentation in the status tooltip now that Settings holds the limit', () => {
    const statusStart = js.indexOf('function updateRetentionStatus');
    const statusEnd = js.indexOf('function updateTableSummary', statusStart);
    const statusSource = js.slice(statusStart, statusEnd);
    expect(statusSource).toContain(
      'const presentation = getRetentionPresentation(retention.requestLimit, retention.unlimited);',
    );
    expect(statusSource).toContain("'Retention: ' + presentation.policyLabel");
    // The toolbar button became the Settings opener; nothing relabels it.
    expect(statusSource).not.toContain('buttonLabel');
    expect(statusSource).not.toContain("$('#settingsBtn')");
  });

  test('marks unavailable HAR content and incomplete body search explicitly', () => {
    expect(js).toContain('content._networkPlus = {');
    expect(js).toContain('Redacted and omitted bodies are explicitly marked and are not complete source content.');
    expect(js).toContain('state.visibleBytes = Math.max(0, state.visibleBytes - evictedVisibleBytes);');
    expect(js).toContain('if (!shouldRenderSelectedRow(state.selectedRow, row)) return;');
    expect(js).toContain('renderCachedResponseContent(row);');
    expect(js).toContain("uiTextCount('payloadSearchCoverageTotal', unsearchedBodies)");
    expect(js).toContain('getUnsearchedResponseBodyReasons(state.rows, srch.fullResponses)');
    expect(js).toContain("releaseResponseContent(row, 'row-evicted', false);");
  });
});

describe('scroll targets clear their sticky furniture', () => {
  // scrollIntoView stops once the target is inside the scrollport, and the
  // scrollport includes the strip a position:sticky element sits on top of, so
  // a hit landed underneath and looked like it had not moved. Measured, the
  // grid row came to rest 29px above the header's bottom edge.
  test('the grid and the panes inset their scrollport past the sticky element', () => {
    const wrap = css.match(/\.tableWrap\{([^}]*)\}/);
    expect(wrap).not.toBeNull();
    expect(wrap[1]).toContain('scroll-padding-top:30px');
    // scroll-padding acts only on the scrollport; pinning it on .tab-pane
    // froze the very bug it was meant to guard against.
    // The pane toolbar wraps to two rows in a narrow pane, so the inset is a
    // measured custom property with the one-row height as its fallback.
    const paneScrollport = css.match(/\.tab-content-area\{([^}]*)\}/);
    expect(paneScrollport).not.toBeNull();
    expect(paneScrollport[1]).toContain('scroll-padding-top:var(--pane-bar-height,36px)');
    // One scrollport carries all five panes of a half, so the inset is read
    // back from the pane that is showing and re-synced on every tab change —
    // never left behind by the pane that measured it.
    expect(js).toContain("const activePane = scrollport.querySelector('.tab-pane.active');");
    expect(js).toContain("scrollport.style.setProperty('--pane-bar-height', Math.max(0, barHeight) + 'px');");
    expect(js).toContain('syncScrollportBarInset(contentArea);');
    // One observer per pane, re-pointed at each new bar: a fresh observer per
    // render leaked two to four observers per row selection.
    expect(js).toContain('if (!pane._paneBarObserver) {');
    expect(js).toContain('pane._paneBarObserver.disconnect();');
    expect(js).toContain('pane._paneBarObserver.observe(bar);');
    const pane = css.match(/\.tab-pane\{([^}]*)\}/);
    expect(pane).not.toBeNull();
    expect(pane[1]).not.toContain('scroll-padding-bottom');
  });

  // The request line people copy out of the panel must not carry the response
  // status: it put "200 GET https://…" on the clipboard.
  test('the details header states the request line without the response status', () => {
    expect(js).toContain("if (row.method) titleParts.push(row.method);");
    expect(js).not.toContain('if (row.status) titleParts.push(String(row.status));');
  });

  // Turning auto-scroll on used to flip a flag and move nothing.
  test('enabling auto-scroll jumps to the newest row', () => {
    expect(js).toContain('if (state.autoScroll && scrollGridToNewest) scrollGridToNewest();');
    expect(js).toContain('scrollGridToNewest = () => {');
  });
});

describe('Japanese line breaking', () => {
  // overflow-wrap:anywhere offers a break at every character, so Japanese prose
  // split mid-word — ブラ|ウザ, プラッ|トフォーム, 知るこ|とも. Dialog prose uses
  // phrase-aware breaking, with break-word left as the emergency valve for a
  // token too long for its line.
  const ruleBody = (selector) => {
    const marker = selector + '{';
    const at = css.indexOf(marker);
    expect(at).toBeGreaterThan(-1);
    return css.slice(at + marker.length, css.indexOf('}', at));
  };

  // The support dialog also balances its lines: without it the intro left
  // 「なります。」 alone on a five-character second line.
  test('the support dialog balances its prose lines', () => {
    expect(ruleBody('.support-form p')).toContain('text-wrap:balance');
  });

  test('dialog prose breaks by phrase, never at an arbitrary character', () => {
    for (const selector of [
      '.support-form p',
      '.support-option-hint',
      '.shortcut-support-summary p',
      '.sample-guide-form p',
    ]) {
      const body = ruleBody(selector);
      expect(body).toContain('word-break:auto-phrase');
      expect(body).toContain('overflow-wrap:break-word');
      expect(body).not.toContain('overflow-wrap:anywhere');
    }
  });

  // Phrase-aware breaking analyses text in the document language, and a screen
  // reader needs it too; the panel shipped Japanese prose under lang="en".
  test('the active language is published on the document element', () => {
    expect(js).toContain('document.documentElement.lang = activeLanguage;');
  });
});

describe('translation coverage', () => {
  // A label tagged for translation but missing from the dictionary silently
  // renders English, which is exactly how "Maximum retained requests" stayed
  // English in a Japanese panel. Tagging and translating must stay in step.
  test('every data-i18n key in the markup has both an en and a ja string', () => {
    const used = new Set(
      Array.from(html.matchAll(/data-i18n(?:-title|-aria-label)?="([^"]+)"/g), (match) => match[1]),
    );
    expect(used.size).toBeGreaterThan(100);
    const dictionaryStart = js.indexOf('const UI_TEXT = {');
    expect(dictionaryStart).toBeGreaterThan(-1);
    const dictionary = js.slice(dictionaryStart, js.indexOf('\n  };', dictionaryStart));
    const translated = new Set(
      Array.from(
        dictionary.matchAll(/^ {4}([A-Za-z][A-Za-z0-9]*): \{\n {6}en: .+,\n {6}ja: .+,\n {4}\},/gm),
        (match) => match[1],
      ),
    );
    expect(Array.from(used).filter((key) => !translated.has(key))).toEqual([]);
  });

  // The Settings dialog owns controls, not just prose: its checkbox label wraps
  // the text in a span so applying a translation cannot replace the input.
  test('labels that contain inputs translate a span, never the label itself', () => {
    for (const label of html.match(/<label[^>]*>[\s\S]*?<\/label>/g) || []) {
      if (!/<input/.test(label)) continue;
      expect(label).not.toMatch(/<label[^>]*data-i18n=/);
    }
    expect(html).toContain(
      '<span data-i18n="settingsRetentionUnlimitedLabel">Keep unlimited requests</span>',
    );
  });
});

describe('settings and language contracts', () => {
  test('Language control names itself from its translated heading and retains separate help', () => {
    const select = html.match(/<select\b[^>]*id="langSelect"[^>]*>/)[0];
    expect(select).toMatch(/aria-labelledby="langSectionTitle"/);
    expect(select).toMatch(/aria-describedby="langHelp"/);
    expect(Array.from(html.matchAll(/\bid="langSectionTitle"/g))).toHaveLength(1);
    expect(html).toMatch(/<h3[^>]*id="langSectionTitle"[^>]*data-i18n="settingsLanguageSection"[^>]*>[^<]+<\/h3>/);
  });

  test('the Settings dialog gathers language, theme, and retention with instant-apply selects', () => {
    expect(html).toMatch(/id="langSelect"[^>]*aria-describedby="langHelp"/);
    expect(html).toContain('<option value="ja">日本語</option>');
    expect(html).toMatch(/id="themeSelect"/);
    expect(html).toContain('<option value="dark" data-i18n="settingsOptionDark">Dark</option>');
    expect(js).toContain("const LANG_KEY = 'networkPlus.lang';");
    expect(js).toContain("const LANGS = ['system', 'en', 'ja'];");
    // Selects apply immediately; retention keeps its explicit Save button.
    expect(js).toContain('saveThemePref(chosen);');
    expect(js).toContain('saveLangPref(chosen);');
    expect(js).toContain("$('#settingsCloseBtn').addEventListener('click', () => settingsDialog.close());");
    expect(html).toMatch(/id="retentionSaveBtn"[^>]*>Save retention</);
  });

  test('only explanations translate: data-i18n swaps text and control labels stay English', () => {
    // The resolver honors an explicit choice and derives system from the browser.
    expect(js).toContain("if (pref === 'en' || pref === 'ja') return pref;");
    expect(js).toContain("/^ja([-_]|$)/i.test(String(nav || '')) ? 'ja' : 'en'");
    // The applier rewrites only data-i18n text nodes, so labels never translate.
    expect(js).toContain("document.querySelectorAll('[data-i18n]')");
    expect(js).toContain('el.textContent = entry[activeLanguage];');
    // A Japanese translation actually ships, including the critical stream warning.
    expect(js).toContain('DevTools を閉じるとキャプチャが止まり、このタブの更新も停止します。');
    // The authored English fallback matches the dictionary for the same key.
    expect(html).toContain('⚠️ Closing DevTools stops capture and freezes this tab.');
    expect(js).toContain("en: '⚠️ Closing DevTools stops capture and freezes this tab.',");
    // Language persists like the theme through one shared preference
    // machine: extension storage first, localStorage fallback.
    expect(js).toContain("loadStoredPref(LANG_KEY, 'Language', cb);");
    expect(js).toContain("saveStoredPref(LANG_KEY, 'Language', v);");
    expect(js).toContain("done(localStorage.getItem(key) || 'system');");
    expect(js).toContain('localStorage.setItem(key, v);');
  });

  test('every data-i18n key resolves to a complete dictionary entry', () => {
    // A dialog added with a typoed or missing key would silently ship
    // untranslated; this closes that gap deterministically.
    const htmlKeys = Array.from(html.matchAll(/data-i18n="([^"]+)"/g)).map((match) => match[1]);
    expect(htmlKeys.length).toBeGreaterThanOrEqual(32);
    const titleKeys = Array.from(html.matchAll(/data-i18n-title="([^"]+)"/g)).map(
      (match) => match[1],
    );
    expect(titleKeys.length).toBeGreaterThanOrEqual(17);
    const ariaLabelKeys = Array.from(html.matchAll(/data-i18n-aria-label="([^"]+)"/g)).map(
      (match) => match[1],
    );
    expect(ariaLabelKeys.length).toBeGreaterThanOrEqual(13);
    // Strings the panel composes in JavaScript resolve through uiText(key);
    // a typoed key there would fall back to empty text just as silently.
    const uiTextKeys = Array.from(js.matchAll(/uiText\('(\w+)'\)/g)).map((match) => match[1]);
    expect(uiTextKeys.length).toBeGreaterThanOrEqual(10);
    // uiTextFormat's key never matches the uiText pattern (its argument list
    // continues past the quote), so every {slot} template — the pane-search
    // frames, the copy-full prompts, the composed status lines — sat outside
    // this check until it was collected on its own.
    const uiTextFormatKeys = Array.from(js.matchAll(/uiTextFormat\('(\w+)'/g)).map(
      (match) => match[1],
    );
    expect(uiTextFormatKeys.length).toBeGreaterThanOrEqual(28);
    const dictStart = js.indexOf('const UI_TEXT = {');
    expect(dictStart).toBeGreaterThan(-1);
    const dict = js.slice(dictStart, js.indexOf('\n  };', dictStart));
    const dictKeys = Array.from(dict.matchAll(/^ {4}(\w+): \{/gm)).map((match) => match[1]);
    for (const key of [...htmlKeys, ...titleKeys, ...ariaLabelKeys, ...uiTextKeys, ...uiTextFormatKeys]) {
      expect(dictKeys).toContain(key);
    }
    for (const key of dictKeys) {
      const entry = dict.slice(dict.indexOf('    ' + key + ': {'));
      const body = entry.slice(0, entry.indexOf('},'));
      // en is a string literal or a reference to the canonical English
      // constant (the reason/timing texts also ship inside rows and exports).
      expect(body).toMatch(/en: ['"A-Z]/);
      expect(body).toMatch(/ja: ['"]/);
    }
  });

  test('tooltips and JS-composed strings translate through the same dictionary', () => {
    // Static tooltips carry data-i18n-title; dynamic titles (pause, undo,
    // retention) are JS-composed and deliberately keep their English text.
    expect(js).toContain("document.querySelectorAll('[data-i18n-title]')");
    expect(js).toContain("UI_TEXT[el.getAttribute('data-i18n-title')]");
    expect(js).toContain('el.title = entry[activeLanguage];');
    // An icon-only control whose title translates but whose aria-label does
    // not leaves assistive tech on English; both header buttons carry the
    // aria hook, and applyLanguage rewrites it from the same dictionary.
    expect(js).toContain("document.querySelectorAll('[data-i18n-aria-label]')");
    expect(js).toContain("UI_TEXT[el.getAttribute('data-i18n-aria-label')]");
    expect(js).toContain("el.setAttribute('aria-label', entry[activeLanguage]);");
    expect(html).toMatch(
      /id="detailsCopyUrlBtn"[^>]*data-i18n-title="titleDetailsCopyUrl"[^>]*aria-label="Copy sanitized URL" data-i18n-aria-label="titleDetailsCopyUrl"/,
    );
    expect(html).toMatch(
      /id="detailsCloseBtn"[^>]*data-i18n-title="titleDetailsClose"[^>]*aria-label="Close request details" data-i18n-aria-label="titleDetailsClose"/,
    );
    // Every control that carries a translated tooltip and a separate
    // accessible name carries the aria hook too, so the two cannot drift
    // into different languages.
    for (const [id, key] of [
      ['supportBtn', 'ariaSupportBtn'],
      ['clearBtn', 'titleClearBtn'],
      ['importBtn', 'ariaImportBtn'],
      ['exportHarBtn', 'ariaExportBtn'],
      ['popoutBtn', 'ariaPopoutBtn'],
      ['shortcutBtn', 'ariaShortcutBtn'],
      ['inspector-divider', 'ariaInspectorDivider'],
      ['req-tab-bar', 'ariaRequestTabs'],
      ['res-tab-bar', 'ariaResponseTabs'],
      ['inspector-request-toggle', 'ariaInspectorRequestToggle'],
      ['inspector-response-toggle', 'ariaInspectorResponseToggle'],
    ]) {
      expect([id, new RegExp('id="' + id + '"[^>]*data-i18n-aria-label="' + key + '"').test(html)]).toEqual([
        id,
        true,
      ]);
    }
    // The collapse toggles name the half the way their own tooltip and status
    // line name it, and still end on the English caption they paint: dropping
    // the caption would break the label-in-name match voice control relies on,
    // and leading with the English noun left one control carrying two names.
    expect(js).toContain("ja: 'リクエストインスペクター (Request)',");
    expect(js).toContain("ja: 'レスポンスインスペクター (Response)',");
    expect(html).not.toMatch(/id="pauseBtn"[^>]*data-i18n-title/);
    expect(html).not.toMatch(/id="undoClearBtn"[^>]*data-i18n-title/);
    // The empty state re-renders in place on a language change: the render
    // key includes the active language and applyLanguage triggers a refresh.
    expect(js).toContain(
      "const renderKey = mode + ':' + (state.paused ? 'paused' : 'recording') + ':' + activeLanguage + ':' + hasQuickFilter + ':' + hasTimeFilter;",
    );
    expect(js).toContain('refreshEmptyStateLanguage();');
    expect(js).toContain('updateEmptyState(lastEmptyStateRowCount);');
    // Stored body-unavailability reasons stay canonical English on the row
    // and translate only where rendered.
    expect(js).toContain(
      'setResponsePaneMessage(formatBodyPaneMessage(display));',
    );
    expect(js).toContain('const key = LOCALIZED_REASON_KEYS.get(reason);');
    expect(js).toContain('en: NAVIGATION_BODY_UNAVAILABLE_REASON,');
    expect(js).toContain('en: TIMING_EVIDENCE_LIMITATION,');
  });

  test('the undock hint teaches visually: warning card, steps card, and a dock-side icon row', () => {
    expect(html).toContain('class="undock-hint-steps-card"');
    expect(html).toContain('class="undock-dockrow" aria-hidden="true"');
    expect(html).toContain('class="undock-dock-icon undock-dock-target"');
    expect(css).toMatch(/\.undock-hint-warning\{[^}]*border:1px solid var\(--status-5xx-text\)/);
    expect(css).toContain('.dock-glyph-undock::before');
  });
});


describe('release trust static contracts', () => {
  test('gives every dynamic search and filter field a contextual accessible name', () => {
    expect(js).toContain("input.setAttribute('aria-label', 'Search keyword ' + (i + 1));");
    expect(js).toContain("startInput.setAttribute('aria-label', columnLabel + ' filter start time');");
    expect(js).toContain("endInput.setAttribute('aria-label', columnLabel + ' filter end time');");
    // URL advanced fields route their accessible names through the shared field builder.
    expect(js).toContain("input.setAttribute('aria-label', ariaLabel);");
    expect(js).toContain("'URL filter Include any',");
    expect(js).toContain("'URL filter Include all',");
    expect(js).toContain("'URL filter Exclude any',");
    expect(js).toContain("opSelect.setAttribute('aria-label', columnLabel + ' filter condition ' + (idx + 1) + ' operator');");
    expect(js).toContain("input.setAttribute('aria-label', columnLabel + ' filter condition ' + (idx + 1) + ' value');");
    expect(js).toContain("removeBtn.setAttribute('aria-label', 'Remove ' + columnLabel + ' filter condition ' + (idx + 1));");
    expect(js).toContain("opSelect.setAttribute('aria-label', columnLabel + ' filter operator');");
    expect(js).toContain("input.setAttribute('aria-label', columnLabel + ' filter value');");
    expect(js).toContain("prevBtn.setAttribute('aria-label', 'Previous match for search keyword ' + (i + 1));");
    expect(js).toContain("nextBtn.setAttribute('aria-label', 'Next match for search keyword ' + (i + 1));");
    expect(js).toContain("removeBtn.setAttribute('aria-label', 'Remove search keyword ' + (i + 1));");
  });

  test('renders selected response details only from the guarded shared cache', () => {
    const selectStart = js.indexOf('function selectRow');
    const selectEnd = js.indexOf('// Section 14: Export', selectStart);
    const selectBlock = js.slice(selectStart, selectEnd);
    const readStart = js.indexOf('function readSelectedResponseBody');
    const readEnd = js.indexOf('function renderUnavailableResponseContent', readStart);
    const readBlock = js.slice(readStart, readEnd);
    expect(selectBlock).toContain('else readSelectedResponseBody(row);');
    expect(readBlock).toContain('cacheResponseContent(row)');
    expect(readBlock).toContain('shouldRenderSelectedRow(state.selectedRow, row)');
    expect(readBlock).toContain('streamRevision === row._mirrorStreamRevision');
    expect(readBlock).toContain('renderCachedResponseContent(cachedRow)');
    expect(selectBlock + readBlock).not.toContain('row._reqObj.getContent');
    expect(js).toContain("iframe.sandbox = '';");
    // The frame's accessible name goes through the dictionary like every
    // other Body-pane string, so it is not the one English name in a
    // Japanese pane.
    expect(js).toContain("iframe.title = uiText('bodyHtmlFrameTitle');");
    expect(js).toContain(
      "    bodyHtmlFrameTitle: {\n      en: 'Response HTML preview',\n      ja: 'レスポンス HTML プレビュー',\n    },",
    );
    // The frame paints its own light ground in both themes: the captured
    // document's default black text sat on the dark theme's --content-bg at
    // about 1.2:1 while the frame was transparent. The colour is a token
    // declared white in every theme block, never a literal in the script.
    expect(js).toContain("    iframe.className = 'body-html-frame';");
    expect(css).toContain('.body-html-frame{background:var(--html-frame-bg);color-scheme:light}');
    expect(css.match(/--html-frame-bg:#ffffff;/g)).toHaveLength(4);
    // The renderer decision reads the same resolved type the image stage
    // does — Content-Type header first, HAR mime second — not the HAR mime
    // alone three lines under the comment saying the header outranks it.
    expect(js).toContain('    const isHtmlBody = !binaryDump && isHtmlLikeMime(bodyMime);');
    expect(js).not.toContain("row.type.indexOf('html')");
    expect(js).toContain("if (row.responseContentState !== 'cached')");
    expect(js).toContain("img.alt = 'Response image preview';");
    // The image stage is still gated on holding real image bytes, but the MIME
    // now comes from the Content-Type header (guessMimeType) rather than the
    // HAR record: rows whose recorded type arrives as `x-unknown` still carry
    // the declared type in their headers, and those are exactly the rows that
    // previously fell through to "(no preview available)".
    expect(js).toContain("const bodyMime = guessMimeType(row);");
    expect(js).toContain("const hasImagePreview = encoding === 'base64' && !!rawContent && /^image\\//i.test(bodyMime);");
    expect(js).toContain("if (hasImagePreview) {");
    expect(js).toContain("'res-body': displayText || hasImagePreview ? 1 : 0,");
  });

  test('shows bytes that are not text as a hex dump instead of decoder mojibake', () => {
    // A GIF pushed through TextDecoder comes back as `GIF89a` plus replacement
    // characters. These pin the escape hatch: detect it, and only claim a dump
    // where the real bytes exist (a base64 body), never from the lossy text.
    expect(js).toContain('function isUndecodableBodyText(text)');
    expect(js).toContain("encoding === 'base64' && rawContent && isUndecodableBodyText(text)");
    expect(js).toContain('? describeBinaryResponseBody(rawContent)');
    expect(js).toContain('const displayText = binaryDump ? binaryDump.text : text;');
    // Body, Raw and the truncation affordance all read the same display text,
    // so no pane can be left rendering the mojibake the others escaped.
    expect(js).toContain('buildRawResponseText(row, displayText)');
    expect(js).toContain("bodyPre.className = binaryDump ? 'code-block hex-dump' : 'code-block';");
    // A dump silently cut at the cap reads as the whole body.
    expect(js).toContain('truncated: dump.shownBytes < dump.totalBytes,');

    const dumpStart = js.indexOf('function formatHexDump');
    const dumpEnd = js.indexOf('function base64ByteLength', dumpStart);
    const dumpBlock = js.slice(dumpStart, dumpEnd);
    expect(dumpBlock).toContain("offset.toString(16).padStart(8, '0')");
    // The printable gutter is the half that makes a binary body legible.
    expect(dumpBlock).toContain("ascii += byte >= 0x20 && byte < 0x7f ? String.fromCharCode(byte) : '.';");
  });

  test('keeps a tracking pixel visible instead of rendering an invisible dot', () => {
    // A 1x1 transparent GIF drawn at its intrinsic size leaves the pane
    // looking empty, which is the defect this replaces. The checkerboard gives
    // transparency a ground, and the zoom is stated so it cannot be read as
    // the image's real size.
    expect(css).toMatch(/\.image-preview-stage\{[^}]*background-image:linear-gradient/);
    expect(js).toContain("facts.push(uiText('imagePreviewZoom') + ' ' + zoom + '×');");
    expect(js).toContain("const facts = [mime, width + ' × ' + height + ' px', fmtBytes(byteLength)];");
    // Only the width is set, so clamping a wide image cannot squash its aspect
    // ratio, and the zoom is bounded by the box as well as by visibility.
    expect(js).toContain("img.style.width = width * zoom + 'px';");
    expect(js).not.toContain("img.style.height = height * zoom + 'px';");
    expect(js).toContain('Math.floor(IMAGE_PREVIEW_MAX_EDGE / largestEdge),');
    expect(css).toMatch(/\.image-preview-stage img\{[^}]*height:auto/);
    // A hex dump only reads as columns while the columns survive.
    expect(css).toMatch(/\.code-block\.hex-dump\{[^}]*white-space:pre[;}]/);
  });

  test('coalesces late live-body search refreshes without resetting navigation', () => {
    const scheduleStart = js.indexOf('const scheduleResponseSearchRefresh');
    const scheduleEnd = js.indexOf('const scheduleLiveRows', scheduleStart);
    const scheduleBlock = js.slice(scheduleStart, scheduleEnd);
    expect(scheduleBlock).toContain('pendingResponseSearchFrame');
    expect(scheduleBlock).toContain('scheduleCaptureRender(() => {');
    expect(scheduleBlock).toContain('hasActiveSearchKeywords(state.search.keywords, state.search.options)');
    // Late bodies in one frame repaint only the rows whose matches changed;
    // rebuilding the grid and the keyword rows per body froze streaming.
    expect(scheduleBlock).toContain('responseSearchRows.add(row);');
    expect(scheduleBlock).toContain('refreshSearchForChangedRows(changedRows);');
    expect(scheduleBlock).not.toContain('renderGridAfterSearchChange();');
    expect(scheduleBlock).not.toContain('updateSearchUI();');
    expect(scheduleBlock).toContain('onSettled: (row, error, source, result) => {');
    expect(scheduleBlock).toContain('scheduleResponseSearchRefresh(row);');

    const staleStart = js.indexOf('function refreshSearchAndRepaintStaleRows');
    const changedStart = js.indexOf('function refreshSearchForChangedRows', staleStart);
    const changedEnd = js.indexOf('// Section 13: Detail Panel', changedStart);
    const staleBlock = js.slice(staleStart, changedStart);
    const changedBlock = js.slice(changedStart, changedEnd);
    // Rows the caller names, rows whose searched fields changed since they
    // were painted, and the rows the current-match marker left and reached.
    // A windowed list keeps only its painted rows: a full body search names
    // every row of the capture.
    expect(staleBlock).toContain('const paintedRows = gridWindow && !listed ? gridWindow.elements : null;');
    expect(staleBlock).toContain('for (const rows of [changedRows, search.repaintCandidates]) {');
    expect(staleBlock).toContain('if (!paintedRows || paintedRows.has(row)) candidates.add(row);');
    expect(staleBlock).toContain('if (currentMatch !== previousCurrentMatch) {');
    expect(staleBlock).toContain('search.repaintCandidates.clear();');
    expect(staleBlock).toContain('if (listed && listed.has(row) && shown !== search.rowColors.has(row)) return -1;');
    expect(staleBlock).toContain('paintedSearchKeywords.get(row) !== describeRowSearchKeywords(search, row)');
    // A search edited since the last render still repaints header and body
    // together, so the Match column and the rows agree.
    expect(changedBlock).toContain('if (getSearchRenderKey(state.search) !== state.renderedSearchKey) {');
    expect(changedBlock).toContain('renderGridAfterSearchChange();');
    expect(changedBlock).toContain('if (repainted < 0) renderBody();');
    expect(changedBlock).toContain('else if (repainted === 0) updateListSearchStatus();');
    expect(js).toContain('if (current()) refreshSearchForChangedRows(rows);');
    // A sliced search starts the archive read before its first slice, and
    // every reader of that read is closed with it.
    const prepareBlock = js.slice(js.indexOf('async function prepareSearchAnswers'), js.indexOf('function markSearchFailed'));
    expect(prepareBlock.indexOf('syncFullResponseSearch(srch);')).toBeGreaterThan(-1);
    expect(prepareBlock.indexOf('syncFullResponseSearch(srch);')).toBeLessThan(prepareBlock.indexOf('await yieldToEventLoop();'));
    const archiveBlock = js.slice(js.indexOf('function syncFullResponseSearch'), js.indexOf('const SEARCH_SLICE_MIN_ROWS'));
    expect(archiveBlock).toContain('await Promise.all(searchers.slice(0, readerCount).map(async (searcher) => {');
    expect(archiveBlock).toContain('await Promise.all([readBatches(searcher, Infinity), readBatches(searcher, Infinity)]);');
    // The list is painted once when that read ends soon, and never waits long.
    expect(prepareBlock).toContain('setTimeout(resolve, SEARCH_BODIES_WAIT_MS)');
    expect(prepareBlock).toContain('return isCurrent();');
    expect(archiveBlock).toContain('await scan(row, answer ? describeArchivedResponsePayload(answer) : undefined, searcher);');
    expect(archiveBlock).toContain('for (const searcher of searchers) searcher.close();');
    // A reader that dropped a batch stops the others, and the rows it left
    // stay unattempted for the next read.
    expect(archiveBlock).toContain('if (!stale && !current()) stale = true;');
    expect(archiveBlock).toContain('if (stale || !current()) return;');
    // The incremental append repaints stale rows before painting new ones,
    // and a receiving row refreshed in place asks for the same check.
    const appendBlock = js.slice(js.indexOf('function appendIncrementalRows'), js.indexOf('function replaceRenderedRowStates'));
    expect(appendBlock).toContain('if (refreshSearchAndRepaintStaleRows([]) < 0) return false;');
    expect(js).toContain('for (const row of refreshed) scheduleResponseSearchRefresh(row);');
    // A released body leaves the memo at once; the full render clears the
    // candidates because it paints every shown row from fresh matches.
    const releaseBlock = js.slice(js.indexOf('function releaseResponseContent'), js.indexOf('function admitResponsePayload'));
    expect(releaseBlock).toContain('forgetSearchAnswers(row);');
    expect(releaseBlock).toContain('if (search.matchMemo && search.matchMemo.rows.delete(row)) search.repaintCandidates.add(row);');
    const renderBodyBlock = js.slice(js.indexOf('function renderBody()'), js.indexOf('function scrollToSelectedRow'));
    expect(renderBodyBlock).toContain('state.search.repaintCandidates.clear();');

    const refreshStart = js.indexOf('function refreshSearchMatches');
    const refreshEnd = js.indexOf('function updateEmptyState', refreshStart);
    const refreshBlock = js.slice(refreshStart, refreshEnd);
    expect(refreshBlock).toContain('preserveMatchingRowIndex');
    expect(refreshBlock).not.toContain('srch.currentIndex = srch.matches.length > 0 ? 0 : -1');
  });
});

describe('scale trust static contracts', () => {
  test('coalesces one bounded live fallback and cancels it before any commit drains pending rows', () => {
    expect(() => assertLiveCommitFallbackContract(js)).not.toThrow();
  });

  test.each([
    {
      label: 'maximum wait deletion',
      mutate: (source) => source.replace('  const LIVE_COMMIT_MAX_WAIT_MS = 250;\n', ''),
    },
    {
      label: 'pending high-water deletion',
      mutate: (source) =>
        source.replace('  const LIVE_PENDING_HIGH_WATER_MARK = 5000;\n', ''),
    },
    {
      label: 'shared timer deletion',
      mutate: (source) => source.replace('  let pendingLiveCommitTimer = null;\n', ''),
    },
    {
      label: 'timer guard deletion',
      mutate: (source) =>
        source.replace('    if (pendingLiveCommitTimer !== null) return;\n', ''),
    },
    {
      label: 'timer clear deletion',
      mutate: (source) => source.replace('    clearTimeout(pendingLiveCommitTimer);\n', ''),
    },
    {
      label: 'callback ordering reversal',
      mutate: (source) =>
        source.replace(
          '      pendingLiveCommitTimer = null;\n      commitPendingLiveRows();',
          '      commitPendingLiveRows();\n      pendingLiveCommitTimer = null;',
        ),
    },
    {
      label: 'commit cancellation deletion',
      mutate: (source) =>
        source.replace(
          '  function commitPendingLiveRows() {\n    cancelPendingLiveCommitTimer();',
          '  function commitPendingLiveRows() {',
        ),
    },
    {
      label: 'fallback arm deletion',
      mutate: (source) => source.replace('      armPendingLiveCommitTimer();\n', ''),
    },
    {
      label: 'high-water commit deletion',
      mutate: (source) =>
        source.replace(
          '      if (pendingLiveRows.length >= LIVE_PENDING_HIGH_WATER_MARK) {\n' +
            '        commitPendingLiveRows();\n' +
            '      }\n',
          '',
        ),
    },
    {
      label: 'pending timer ownership deletion',
      mutate: (source) =>
        source.replace(
          '      if (pendingLiveRows.length > 0) {\n' +
            '        armPendingLiveCommitTimer();\n' +
            '      }',
          '      armPendingLiveCommitTimer();',
        ),
    },
    {
      label: 'high-water and timer ordering reversal',
      mutate: (source) =>
        source.replace(
          '      if (pendingLiveRows.length >= LIVE_PENDING_HIGH_WATER_MARK) {\n' +
            '        commitPendingLiveRows();\n' +
            '      }\n' +
            '      if (pendingLiveRows.length > 0) {\n' +
            '        armPendingLiveCommitTimer();\n' +
            '      }',
          '      if (pendingLiveRows.length > 0) {\n' +
            '        armPendingLiveCommitTimer();\n' +
            '      }\n' +
            '      if (pendingLiveRows.length >= LIVE_PENDING_HIGH_WATER_MARK) {\n' +
            '        commitPendingLiveRows();\n' +
            '      }',
        ),
    },
    {
      label: 'frame commit deletion',
      mutate: (source) =>
        source.replace(
          '        pendingLiveFrame = false;\n        commitPendingLiveRows();',
          '        pendingLiveFrame = false;',
        ),
    },
  ])('rejects live fallback $label', ({ mutate }) => {
    const mutatedSource = mutate(js);
    expect(mutatedSource).not.toBe(js);
    expect(() => assertLiveCommitFallbackContract(mutatedSource)).toThrow();
  });

  test('batches live retention and retained-only prefetch before one incremental frame update', () => {
    const scheduleStart = js.indexOf('const scheduleLiveRows =');
    const listenerStart = js.indexOf('if (chrome && chrome.devtools', scheduleStart);
    const listenerEnd = js.indexOf('// Error handlers', listenerStart);
    const frameBlock = js.slice(scheduleStart, listenerStart);
    const listenerBlock = js.slice(listenerStart, listenerEnd);
    const newFinishedRowBlock = listenerBlock.slice(
      listenerBlock.indexOf('const addFinishedRow = (request) => {'),
      listenerBlock.indexOf('const addFinishedRows = (entries, sampleStartedAt) => {'),
    );
    const commitStart = js.indexOf('function commitPendingLiveRows');
    const commitEnd = js.indexOf('function recordSkippedImportRows', commitStart);
    const commitBlock = js.slice(commitStart, commitEnd);
    expect(listenerBlock).not.toContain('addRowsWithRetention(');
    expect(newFinishedRowBlock).toContain('pendingLiveRows.push(row);');
    expect(newFinishedRowBlock).not.toContain('automaticResponsePrefetchScheduler.enqueue(');
    expect(commitBlock).toContain("const liveRows = addRowsWithRetention(queuedRows, 'live');");
    expect(commitBlock.match(/addRowsWithRetention\(/g)).toHaveLength(1);
    expect(commitBlock).toContain('for (const row of liveRows)');
    expect(commitBlock).toContain('state.automaticResponsePrefetchScheduler.enqueue(row);');
    expect(commitBlock).toContain('state.liveRowsAwaitingRender.push(...liveRows);');
    expect(commitBlock.indexOf("addRowsWithRetention(queuedRows, 'live')")).toBeLessThan(
      commitBlock.indexOf('state.automaticResponsePrefetchScheduler.enqueue(row);'),
    );
    expect(frameBlock).toContain('commitPendingLiveRows();');
    expect(frameBlock).toContain('const liveRows = state.liveRowsAwaitingRender');
    expect(frameBlock.match(/commitPendingLiveRows\(\)/g)).toHaveLength(2);
    expect(frameBlock).toContain('isIncrementalAppendEligible(');
    const cleanupStart = js.indexOf('function cleanupEvictedRowReferences');
    const cleanupEnd = js.indexOf('function removeRowsFromState', cleanupStart);
    expect(js.slice(cleanupStart, cleanupEnd)).toContain(
      'state.liveRowsAwaitingRender = state.liveRowsAwaitingRender.filter',
    );
    const resetStart = js.indexOf('const resetPendingLiveRows =');
    const resetEnd = js.indexOf('// Theme init', resetStart);
    expect(js.slice(resetStart, resetEnd)).toContain('state.liveRowsAwaitingRender.length = 0;');

    const appendBlock = js.slice(js.indexOf('function appendIncrementalRows'), js.indexOf('function replaceRenderedRowStates'));
    expect(appendBlock).toContain('document.createDocumentFragment()');
    expect(appendBlock).not.toContain('tbody.textContent =');
    expect(appendBlock).toContain('getIncrementalAppendBatch(liveRows, renderedRowIds)');

    expect(js).toContain('renderedRow.replaceWith(replacement);');
    const selectionBlock = js.slice(js.indexOf('function selectRow'), js.indexOf('const titleParts', js.indexOf('function selectRow')));
    expect(selectionBlock).toContain('replaceRenderedRowStates');
  });

  test('commits pending live rows before stateful action boundaries inspect capture state', () => {
    // The dialog Save button routes through applyRetentionSetting, which is
    // also the mirror tab's remote retention entry point.
    const retentionSaveStart = js.indexOf('applyRetentionSetting = (requestedSetting) => {');
    const retentionSaveEnd = js.indexOf('// [U4] Clear', retentionSaveStart);
    const clearStart = js.indexOf("clearButton.addEventListener('click'");
    const clearEnd = js.indexOf("undoClearButton.addEventListener('click'", clearStart);
    const undoStart = clearEnd;
    const undoEnd = js.indexOf('// Pause/Resume', undoStart);
    const importStart = js.indexOf('const commitStagedImport =');
    const importEnd = js.indexOf("importBtn.addEventListener('click'", importStart);
    const sampleStart = js.indexOf('function activateSampleCapture');
    const sampleEnd = js.indexOf('function updateEmptyState', sampleStart);

    expect(js.slice(retentionSaveStart, retentionSaveEnd)).toMatch(
      /commitPendingLiveRows\(\);[\s\S]*state\.retention\.requestLimit =/,
    );
    expect(js.slice(clearStart, clearEnd)).toMatch(
      /commitPendingLiveRows\(\);[\s\S]*createClearUndoSnapshot\(/,
    );
    expect(js.slice(undoStart, undoEnd)).toMatch(
      /commitPendingLiveRows\(\);[\s\S]*consumeClearUndoSnapshot\('undo'\)/,
    );
    expect(js.slice(importStart, importEnd)).toMatch(
      /commitPendingLiveRows\(\);[\s\S]*clearStoredRows\(\)/,
    );
    expect(js.slice(sampleStart, sampleEnd)).toMatch(
      /commitPendingLiveRows\(\);[\s\S]*enterSampleCaptureMode\(\)/,
    );
    for (const boundary of LIVE_COMMIT_BOUNDARIES) {
      expect(() => assertLiveCommitBoundary(js, boundary)).not.toThrow();
    }
  });

  test.each(LIVE_COMMIT_BOUNDARIES)(
    '$label boundary guard rejects deletion of commitPendingLiveRows',
    (boundary) => {
      const { block, end, start } = getLiveCommitBoundarySlice(js, boundary);
      const mutatedBlock = block.replace('commitPendingLiveRows();', '');
      expect(mutatedBlock).not.toBe(block);
      const mutatedSource = js.slice(0, start) + mutatedBlock + js.slice(end);

      expect(() => assertLiveCommitBoundary(mutatedSource, boundary)).toThrow(
        new Error(boundary.diagnostic),
      );
    },
  );

  test('navigates search matches through targeted row replacement without full-table rendering', () => {
    const scrollStart = js.indexOf('function scrollToSearchMatch');
    const navigationStart = js.indexOf('function navigateKeywordSearch');
    const navigationEnd = js.indexOf("searchToggleBtn.addEventListener('click'", navigationStart);
    const scrollBlock = js.slice(scrollStart, navigationStart);
    const navigationBlock = js.slice(navigationStart, navigationEnd);
    const selectionStart = js.indexOf('function selectRow');
    const selectionEnd = js.indexOf('const titleParts', selectionStart);
    const selectionBlock = js.slice(selectionStart, selectionEnd);

    expect(navigationBlock).toContain('planKeywordSearchNavigation(');
    expect(navigationBlock).toContain('selectRow(navigation.targetRow, null, false, [previousCurrentRow]);');
    expect(navigationBlock).toContain('scrollToSearchMatch(navigation.targetRow);');
    expect(navigationBlock).not.toContain('renderBody();');
    expect(scrollBlock).not.toContain('renderBody();');
    expect(scrollBlock).not.toContain('selectRow(');
    const searchRowsStart = js.indexOf('function renderSearchRows');
    const searchRowsEnd = js.indexOf("searchAddBtn.addEventListener('click'", searchRowsStart);
    const searchRowsBlock = js.slice(searchRowsStart, searchRowsEnd);
    expect(searchRowsBlock).toContain("activeEl.classList.contains('search-kw-nav')");
    expect(searchRowsBlock).toContain('prevBtn.dataset.searchDirection = \'-1\';');
    expect(searchRowsBlock).toContain('nextBtn.dataset.searchDirection = \'1\';');
    expect(searchRowsBlock).toContain('if (navButton) navButton.focus();');
    expect(selectionBlock).toContain('...state.selectedRows');
    expect(selectionBlock).toContain('extraAffectedRows');
    expect(selectionBlock).toContain('if (!replaceRenderedRowStates(affectedRows)) renderBody();');
    const replacementStart = js.indexOf('function replaceRenderedRowStates');
    const replacementEnd = js.indexOf('function renderBody', replacementStart);
    const replacementBlock = js.slice(replacementStart, replacementEnd);
    expect(replacementBlock).toContain("const previousTabStop = tbody.querySelector('tr[tabindex=\"0\"]');");
    expect(replacementBlock).toContain('previousTabStop.tabIndex = -1;');
    expect(replacementBlock).toContain('nextTabStop.tabIndex = 0;');
    expect(js).not.toMatch(/renderBody\(\);[\s\S]{0,300}scrollToSearchMatch\([^)]*\);[\s\S]{0,300}renderBody\(\);/);
  });
});

describe('keyboard trust static contracts', () => {
  test('uses a selectable grid with native cells and stable focusable rows', () => {
    expect(html).toMatch(/<table class="grid" id="grid" role="grid"[^>]*aria-multiselectable="true"/);
    expect(js).toContain("tr.id = 'request-row-' + row.id;");
    expect(js).toContain("tr.setAttribute('role', 'row');");
    expect(js).toContain("td.setAttribute('role', 'gridcell');");
    expect(js).toContain("tr.setAttribute('aria-selected', String(isSelected));");
    expect(js).not.toContain("tr.setAttribute('aria-haspopup'");
    expect(js).not.toContain("tr.setAttribute('aria-expanded'");
    expect(js).not.toContain("tr.setAttribute('aria-label'");
    // td aria-label is only permitted in the waterfall cell for describing decorative bar geometry;
    // it must not appear on other gridcells where textContent already provides the accessible name.
    const waterfallCellStart = js.indexOf("'waterfall-cell'");
    const waterfallCellEnd = js.indexOf('} else {', waterfallCellStart + 1);
    const outsideWaterfall = js.slice(0, waterfallCellStart) + js.slice(waterfallCellEnd);
    expect(outsideWaterfall).not.toContain("td.setAttribute('aria-label'");
    expect(js).toContain('focus({ preventScroll: true })');
    const rowKeyboardBlock = js.slice(js.indexOf("tableWrap.addEventListener('keydown'"), js.indexOf('// Main workbench divider'));
    expect(rowKeyboardBlock).toContain("event.key === 'Enter' || event.key === ' '");
    expect(rowKeyboardBlock).toContain('selectRow(focusedRow, event, true);');
  });

  test('exposes sortable headers and keyboard column reordering', () => {
    expect(js).toContain("th.setAttribute('aria-sort', sortState);");
    expect(js).toContain("th.setAttribute('aria-label', c.label);");
    expect(js).toContain("event.key === 'Enter' || event.key === ' '");
    expect(js).toContain("event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')");
    expect(js).toContain("state.pendingHeaderFocusId = c.id;");
    expect(css).toContain('.title-row th.sortable-header:focus-visible');
  });

  test('makes all four divider classes focusable and keyboard adjustable', () => {
    expect(html).toMatch(/id="resizer"[^>]*role="separator"[^>]*tabindex="0"/);
    expect(html).toMatch(/id="inspector-divider"[^>]*role="separator"[^>]*tabindex="0"[^>]*aria-orientation="horizontal"/);
    expect(js).toContain("columnResizer.setAttribute('role', 'separator');");
    expect(js).toContain("columnResizer.setAttribute('aria-valuenow', String(c.width));");
    expect(js).toContain("adjustMainSplitByKeyboard(currentPrimarySize, totalSize, isNarrow, event.key, event.shiftKey)");
    expect(js).toContain("adjustInspectorSplitByKeyboard(");
    expect(css).toContain('.col-resizer:focus-visible');
  });

  test('keeps workbench separator inset focus rules above the generic tabindex cascade', () => {
    expect(() => assertSeparatorFocusCascade(css)).not.toThrow();
  });

  test.each([
    {
      label: 'main workbench separator',
      winningSelector: '.content .resizer:focus-visible',
      losingSelector: '.resizer:focus-visible',
    },
    {
      label: 'request and response inspector separator',
      winningSelector: '.inspector-panels .inspector-divider:focus-visible',
      losingSelector: '.inspector-divider:focus-visible',
    },
  ])('$label equal-specificity mutation fails with the named cascade reason', ({ winningSelector, losingSelector }) => {
    const fixture = [
      '.content .resizer:focus-visible,.inspector-panels .inspector-divider:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}',
      'button:focus-visible,a:focus-visible,input:focus-visible,select:focus-visible,[tabindex]:focus-visible{outline:2px solid var(--accent);outline-offset:2px}',
    ].join('\n');
    const mutatedFixture = fixture.replace(winningSelector, losingSelector);

    expect(() => assertSeparatorFocusCascade(mutatedFixture)).toThrow(
      new Error(
        `${SEPARATOR_FOCUS_CASCADE_CONTRACT}: ${losingSelector} ties [tabindex]:focus-visible at specificity 0-2-0 and appears before the later generic rule, so its -2px outline offset loses to +2px.`,
      ),
    );
  });

  test('omits ineffective scroll margins from request-grid focus targets', () => {
    const deadScrollMarginOwners = ['.title-row th', '.col-resizer'].filter((selector) =>
      /(?:^|;)\s*scroll-margin-inline\s*:/.test(getUniqueCssRuleBlock(selector)),
    );

    expect(deadScrollMarginOwners).toEqual([]);
  });

  test('gives popup triggers matching roles, ownership, focus entry, and restoration', () => {
    expect(html).toMatch(/id="filterBtn"[^>]*aria-haspopup="dialog"[^>]*aria-controls="columnFilterPopup"/);
    expect(html).toMatch(/id="columnsBtn"[^>]*aria-haspopup="menu"[^>]*aria-controls="columnsMenu"/);
    expect(html).toMatch(/id="searchScopeBtn"[^>]*aria-haspopup="dialog"[^>]*aria-controls="searchScopePopup"/);
    expect(js).toContain("columnsContextMenu.setAttribute('role', 'menu');");
    expect(js).toContain("filterPopup.setAttribute('role', 'dialog');");
    expect(js).toContain("scopePopup.setAttribute('role', 'dialog');");
    expect(js).toContain("colorPopup.setAttribute('role', 'menu');");
    expect(js).toContain('showAccessiblePopupAt');
    expect(js).toContain('closeAccessiblePopup');
    expect(js).toContain('_networkPlusRestoreFocus');
  });

  test('supports complete row context-menu keyboard behavior', () => {
    expect(js).toContain("event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')");
    expect(js).toContain('suppressNextNativeContextMenuRowId');
    expect(js).toContain("contextMenu.setAttribute('role', 'menu');");
    expect(js).toContain("button.setAttribute('role', 'menuitem');");
    expect(js).toContain("['ArrowUp', 'ArrowDown', 'Home', 'End']");
    expect(js).toContain("event.key === 'Escape'");
    expect(js).toContain('restoreContextMenuFocus');
    expect(js).not.toContain('closeRowContextMenu(false)');
  });
});

describe('outbound data-safety static contracts', () => {
  test('provides one narrow-safe native dialog with explicit per-action warning categories', () => {
    expect(html).toMatch(/<dialog id="dataSafetyDialog"[^>]*aria-labelledby="dataSafetyDialogTitle"[^>]*aria-describedby="dataSafetyDialogDetail"/);
    expect(html).toMatch(/id="dataSafetySanitizedBtn"[^>]*>Export sanitized HAR</);
    expect(html).toMatch(/id="dataSafetyFullBtn"[^>]*>Review full HAR warning</);
    expect(html).toMatch(/id="dataSafetyConfirmBtn"[^>]*hidden>Confirm full output</);
    expect(html).toContain('secret-shaped values wherever they appear');
    expect(html).toContain('URL query values other than request settings such as api-version, form-like fragment values');
    expect(html).toContain('every header value outside a small structural and diagnostic allowlist');
    expect(html).toContain('Authorization, proxy authorization, custom, security, and client-certificate headers');
    expect(html).toContain('Cookie and Set-Cookie values');
    expect(html).toContain('URL usernames, passwords, query values, and fragment values');
    expect(html).toContain('Request and response bodies, including base64 content');
    expect(html).toContain('does not save a full-output preference');
    expect(html).toMatch(/id="dataSafetyStatus"[^>]*role="status"[^>]*aria-live="polite"[^>]*aria-atomic="true"/);
    expect(css).toMatch(/#dataSafetyDialog\{[^}]*position:fixed[^}]*inset:0[^}]*width:min\(460px,calc\(100vw - 16px\)\)[^}]*max-height:calc\(100vh - 16px\)[^}]*overflow:auto/);
    expect(css).toContain('@media (max-width:420px){.data-safety-choices{grid-template-columns:1fr}');
    // Every non-export mode sets choices.hidden, and `display:grid` outranks
    // the UA hidden rule — the same trap that once left "hidden" toolbar
    // buttons painted. Without this guard a per-action copy confirmation also
    // offers Export sanitized HAR/CSV, which is not what it is confirming.
    expect(js).toContain("choices.hidden = mode !== 'export';");
    expect(css).toContain('.data-safety-choices[hidden]{display:none}');
  });

  test('uses native dialog focus, Escape, close restoration, and debounced polite feedback', () => {
    expect(js).toContain("if (!dialog.open) dialog.showModal();");
    expect(js).toContain("dialog.addEventListener('cancel'");
    const closeStart = js.indexOf('const finishClose =', js.indexOf('function initializeDataSafetyDialog()'));
    const closeEnd = js.indexOf("$('#dataSafetySanitizedBtn').addEventListener", closeStart);
    const closeBlock = js.slice(closeStart, closeEnd);
    expect(closeBlock).toContain("dialog.addEventListener('close', finishClose);");
    expect(closeBlock).toContain("if (event.target === dialog) closeDialog('backdrop');");
    expect(closeBlock).toContain('dialog.close(reason);\n      finishClose();');
    expect(js).toContain('if (trigger && trigger.focus && trigger.isConnected !== false) trigger.focus();');
    expect(js).toContain('const DATA_SAFETY_ANNOUNCE_MS = 500;');
    expect(js).toContain("const el = $('#dataSafetyStatus');");
    expect(css).toContain('.data-safety-form button:disabled,.data-safety-form button[aria-busy="true"]');
    expect(css).toContain('button:focus-visible');
  });

  test('routes every clipboard and download sink through the shared policy', () => {
    expect((js.match(/navigator\.clipboard\.writeText/g) || [])).toHaveLength(1);
    expect(js).toContain('function writeClipboardPayload(text, message)');
    expect(js).not.toContain('copyTextWithFeedback');
    expect((js.match(/\.download\s*=/g) || [])).toHaveLength(1);
    expect(js).toContain('anchor.download = filename;');
    expect(js).toContain("? 'network-plus-full' + scopeSuffix + '.har'");
    expect(js).toContain(": 'network-plus-sanitized' + scopeSuffix + '.har'");
    expect(js).toContain("exportScope === 'selected' ? '-selected' : ''");
    expect(js).toContain("const payload = buildClipboardPayload(action, row, { mode: 'sanitized', responseBody });");
    expect(js).toContain("buildMultiRowClipboardPayload(rows, 'summary', { mode: 'sanitized' })");
    // The row menu's six sanitized formats: the label is a dictionary key and
    // the status message stays the canonical English one.
    expect(js).toContain("['summary', 'menuCopySanitizedSummary', 'statusCopiedSanitizedSummary'],");
    // The sentence still has a home, now keyed rather than inline.
    expect(js).toContain("      en: 'Copied sanitized summary',");
    expect(js).toContain("['url', 'menuCopySanitizedUrl', 'statusCopiedSanitizedUrl'],");
    expect(js).toContain("['curl', 'menuCopySanitizedCurl', 'statusCopiedSanitizedCurl'],");
    expect(js).toContain("      en: 'Copied sanitized cURL',");
    expect(js).toContain("['fetch', 'menuCopySanitizedFetch', 'statusCopiedSanitizedFetch'],");
    expect(js).toContain("['powershell', 'menuCopySanitizedPowershell', 'statusCopiedSanitizedPowershell'],");
    expect(js).toContain("['markdown', 'menuCopySanitizedMarkdown', 'statusCopiedSanitizedMarkdown'],");
    // The five pane toolbars that carry copy actions — Request Body, Request
    // Raw, Query, Response Body, Response Raw — read the same dictionary key
    // as the row menu's disclosure. The bounded response preview shares one
    // alternate renderer for its two panes.
    expect((js.match(/label: uiText\('menuCopySanitized'\)/g) || []).length).toBe(6);
    expect((js.match(/label: uiText\('paneCopyFull'\)/g) || []).length).toBe(6);
    expect(js).not.toContain("label: 'Copy sanitized'");
    expect(js).not.toContain("label: 'Copy full...'");
  });

  test('cannot build full clipboard or HAR output until a confirmation callback runs', () => {
    expect(js).toContain("if (source.mode === 'full') {");
    expect(js).toContain("if (!isFullOutputAuthorized(source)) throw new Error('Full output requires per-action confirmation.');");
    expect(js).toMatch(/onConfirm: \(\) => \{\s*const payload = buildClipboardPayload\(action, row, \{\s*mode: 'full',\s*confirmed: true,/s);
    expect(js).toContain("onConfirm: () => exportHAR({ mode: 'full', confirmed: true, scope })");
    expect(js).toContain("exportHAR({ mode: 'sanitized', scope });");
    expect(js).not.toMatch(/addEventListener\('click',\s*exportHAR\)/);
    expect(js).not.toMatch(/localStorage\.(?:setItem|getItem)\([^)]*(?:full|safety)/i);
  });

  test('fails clipboard, download, and sanitizer errors closed without secret-bearing logs', () => {
    expect(js).toContain('Clipboard copy failed. No data was copied.');
    expect(js).toContain('Sanitized copy failed closed. No data was copied.');
    // Failure categories stay static text: the sanitizer fail-closed case
    // and the generic build failure each get their own message, and the
    // raw error never reaches the status line.
    expect(js).toContain(
      'HAR export failed: sanitization failed closed, so nothing left the sanitizer. No file was downloaded.',
    );
    expect(js).toContain(
      'HAR export failed while building the file; retry or narrow the scope. No file was downloaded.',
    );
    expect(js).not.toContain("console.error('HAR export failed'");
    expect(js).not.toContain("setStatus('HAR export failed: ' + message)");
    expect(js).not.toMatch(/HAR export failed[^']*' \+ error/);
    expect(js).toContain('return failClosed();');
  });

  test('keeps user-derived rendering out of innerHTML while adding safety controls', () => {
    const innerHtmlAssignments = js.match(/\.innerHTML\s*=/g) || [];
    expect(innerHtmlAssignments).toHaveLength(2);
    expect(js).toContain('inert.content.appendChild(content);');
    expect(js).toContain('content.innerHTML = markup;');
    expect(js).toContain('pauseBtn.innerHTML = state.paused ? PLAY_ICON_SVG : PAUSE_ICON_SVG;');
    expect(js).not.toMatch(/dataSafety[^\n]*innerHTML|innerHTML[^\n]*dataSafety/);
    // The copy action's label lives in its own span (a narrow pane hides it and
    // keeps the CSS icon), and it is still written as text, never as markup.
    expect(js).toContain("label.textContent = action.label;");
    expect(js).toContain("button.setAttribute('aria-label', action.label);");
    expect(js).toContain("$('#dataSafetyDialogDetail').textContent = detail;");
  });

  test('rejects unconfirmed full HAR before body preparation and fails sanitized export before Blob creation', () => {
    const exportStart = js.indexOf('async function exportHAR(policy)');
    const exportEnd = js.indexOf('// Section 15', exportStart);
    const exportSource = js.slice(exportStart, exportEnd);
    const authorizationGuard = exportSource.indexOf(
      "outboundPolicy.mode === 'full' && !isFullOutputAuthorized(outboundPolicy)",
    );
    expect(authorizationGuard).toBeGreaterThan(-1);
    expect(authorizationGuard).toBeLessThan(exportSource.indexOf('resolveHarResponseContent(row)'));
    expect(exportSource.indexOf('sanitized._networkPlus.failedClosed')).toBeLessThan(
      exportSource.indexOf('new Blob([JSON.stringify(sanitized.entries[0])])'),
    );
    expect(exportSource).toContain('const downloadUrl = objectUrl;');
    expect(exportSource.indexOf('objectUrl = null;')).toBeLessThan(
      exportSource.indexOf('triggerObjectUrlDownload('),
    );
    expect(js).toContain('schedule(revokeOnce, OBJECT_URL_REVOKE_DELAY_MS);');
    expect(js).toMatch(/finally \{\s*revoker\.revokeOnFailure\(\);/s);
  });

  test('announces each outbound event through only one live region', () => {
    expect(html).toMatch(/id="copyToast"[^>]*aria-hidden="true"/);
    expect((js.match(/queueDataSafetyAnnouncement\(/g) || [])).toHaveLength(2);
    const clipboardStart = js.indexOf('function writeClipboardPayload');
    const clipboardEnd = js.indexOf('let pendingFullOutboundAction', clipboardStart);
    const clipboardSource = js.slice(clipboardStart, clipboardEnd);
    expect(clipboardSource.slice(0, clipboardSource.indexOf('.catch'))).toContain('queueDataSafetyAnnouncement(message);');
    expect(clipboardSource.slice(clipboardSource.indexOf('.catch'))).not.toContain('queueDataSafetyAnnouncement');
    const exportStart = js.indexOf('async function exportHAR(policy)');
    const exportEnd = js.indexOf('// Section 15', exportStart);
    expect(js.slice(exportStart, exportEnd)).not.toContain('queueDataSafetyAnnouncement');
  });

  test('reads the HAR creator version from the runtime manifest without a production literal', () => {
    expect(js).toContain("runtime.getManifest()");
    expect(js).toContain("typeof module !== 'undefined' && module.exports ? TEST_EXTENSION_VERSION_FALLBACK : 'unknown'");
    expect(js).not.toContain("const EXTENSION_VERSION = '1.5.0'");
    expect(js).toContain("creator: { name: 'Network+ for DevTools', version: getExtensionVersion() }");
  });

  test('consumes full confirmation synchronously to prevent double activation', () => {
    expect(js).toContain("$('#dataSafetyConfirmBtn').disabled = true;");
    expect(js).toContain('createOneTimeConfirmationAction(source.onConfirm)');
  });
});

describe('waterfall and stats topology', () => {
  test('statsSummary span exists in the statusbar', () => {
    expect(html).toContain('id="statsSummary"');
    // Must be inside the footer.statusbar
    const statusbarStart = html.indexOf('<footer class="statusbar">');
    const statusbarEnd = html.indexOf('</footer>', statusbarStart);
    expect(statusbarStart).toBeGreaterThan(-1);
    const statusbar = html.slice(statusbarStart, statusbarEnd);
    expect(statusbar).toContain('id="statsSummary"');
  });

  test('Waterfall column is declared in DEFAULT_COLUMNS as hidden', () => {
    // Check the DEFAULT_COLUMNS definition contains waterfall with visible: false
    const colsMatch = js.match(/const DEFAULT_COLUMNS\s*=\s*\[([\s\S]*?)\];/);
    expect(colsMatch).not.toBeNull();
    const colsBlock = colsMatch[1];
    expect(colsBlock).toContain("id: 'waterfall'");
    expect(colsBlock).toContain("visible: false");
    // Specifically for waterfall entry
    const waterfallEntry = colsBlock.slice(colsBlock.indexOf("id: 'waterfall'"));
    expect(waterfallEntry).toContain("visible: false");
  });

  test('Waterfall remains reorderable and resizable without no-op sort or filter controls', () => {
    const renderHeaderStart = js.indexOf('function renderHeader()');
    const renderHeaderEnd = js.indexOf('\n  function ', renderHeaderStart + 1);
    const renderHeaderFn = js.slice(renderHeaderStart, renderHeaderEnd);
    expect(renderHeaderFn).toContain("const isVisualOnly = isVisualOnlyColumn(c.id);");
    expect(renderHeaderFn).toContain("th.className = 'waterfall-header';");
    expect(renderHeaderFn).toContain("th.setAttribute('aria-keyshortcuts', 'Alt+ArrowLeft Alt+ArrowRight');");
    expect(renderHeaderFn).toContain("if (!isVisualOnly && (event.key === 'Enter'");
    const visualHeaderStart = renderHeaderFn.indexOf('if (isVisualOnly)');
    const visualHeaderEnd = renderHeaderFn.indexOf('} else {', visualHeaderStart);
    const visualHeaderBranch = renderHeaderFn.slice(visualHeaderStart, visualHeaderEnd);
    expect(visualHeaderBranch).not.toContain('aria-sort');
    expect(visualHeaderBranch).not.toContain('aria-haspopup');

    const filterPopupStart = js.indexOf('function createFilterPopupContent(');
    const filterPopupEnd = js.indexOf('\n  function ', filterPopupStart + 1);
    const filterPopupFn = js.slice(filterPopupStart, filterPopupEnd);
    expect(filterPopupFn).toContain('if (isVisualOnlyColumn(col.id)) continue;');

    const filterRowsStart = js.indexOf('function filterRows()');
    const filterRowsEnd = js.indexOf('\n  function ', filterRowsStart + 1);
    const filterRowsFn = js.slice(filterRowsStart, filterRowsEnd);
    expect(filterRowsFn).toContain('if (isVisualOnlyColumn(colId)) continue;');

    const headerContextStart = js.indexOf("$('#thead').addEventListener('contextmenu'");
    const headerContextEnd = js.indexOf('\n\n    const columnsBtn', headerContextStart);
    const headerContextBlock = js.slice(headerContextStart, headerContextEnd);
    const visualOnlyGuard = headerContextBlock.indexOf('if (isVisualOnlyColumn(focusColId))');
    const guardReturn = headerContextBlock.indexOf('return;', visualOnlyGuard);
    const openFilter = headerContextBlock.indexOf(
      'openFilterPopup(event.clientX, event.clientY, focusColId, th);',
    );
    expect(visualOnlyGuard).toBeGreaterThan(-1);
    expect(guardReturn).toBeGreaterThan(visualOnlyGuard);
    expect(openFilter).toBeGreaterThan(guardReturn);

    expect(css).toContain('.title-row th.waterfall-header{cursor:default');
    expect(css).toContain('.title-row th.waterfall-header:focus-visible');
  });

  test('statistics and waterfall helpers are exported', () => {
    const np = require('../panel.js');
    expect(typeof np.classifyStatusClass).toBe('function');
    expect(typeof np.classifyRequestFacet).toBe('function');
    expect(typeof np.renderStatsSummary).toBe('function');
    expect(typeof np.computeStats).toBe('function');
    expect(typeof np.computeWaterfallBar).toBe('function');
    expect(typeof np.computeWaterfallRange).toBe('function');
  });

  test('waterfall cell uses safe DOM creation (no innerHTML)', () => {
    // Find waterfall-cell block in panel.js
    const waterfallStart = js.indexOf("'waterfall-cell'");
    expect(waterfallStart).toBeGreaterThan(-1);
    // Find the block that follows the waterfall-cell class assignment
    // up to the next '} else {' that ends the waterfall branch
    const waterfallBlock = js.slice(waterfallStart, js.indexOf('} else {', waterfallStart + 1));
    // The waterfall cell block must not use innerHTML
    expect(waterfallBlock).not.toContain('innerHTML');
    // Must use createElement and appendChild for the bar
    expect(waterfallBlock).toContain('createElement');
    expect(waterfallBlock).toContain('appendChild');
  });

  // Regression guard: createTableRow must NOT scan state.filteredRows per row to compute
  // the waterfall range — that caused O(n²) full-render behavior. The range must be read
  // from the pre-computed state.waterfallRange cache instead.
  test('waterfall cell reads state.waterfallRange, never scans state.filteredRows', () => {
    const waterfallStart = js.indexOf("'waterfall-cell'");
    expect(waterfallStart).toBeGreaterThan(-1);
    const waterfallBlock = js.slice(waterfallStart, js.indexOf('} else {', waterfallStart + 1));
    expect(waterfallBlock).not.toContain('state.filteredRows');
    expect(waterfallBlock).toContain('state.waterfallRange');
  });

  // Regression guard: renderBody() must compute and cache the waterfall range before
  // iterating rows, so createTableRow reads it in O(1).
  test('renderBody computes and caches state.waterfallRange once per render', () => {
    const renderBodyStart = js.indexOf('function renderBody()');
    expect(renderBodyStart).toBeGreaterThan(-1);
    const renderBodyEnd = js.indexOf('\n  function ', renderBodyStart + 1);
    const renderBodyFn = js.slice(renderBodyStart, renderBodyEnd);
    expect(renderBodyFn).toContain('state.waterfallRange');
    expect(renderBodyFn).toContain('computeWaterfallRange(');
  });

  // Accessibility: waterfall gridcell must have an aria-label describing start/duration,
  // and decorative bar internals must be aria-hidden.
  test('waterfall cell has aria-label and decorative track is aria-hidden', () => {
    const waterfallStart = js.indexOf("'waterfall-cell'");
    const waterfallBlock = js.slice(waterfallStart, js.indexOf('} else {', waterfallStart + 1));
    expect(waterfallBlock).toContain("td.setAttribute(");
    expect(waterfallBlock).toContain("'aria-label'");
    expect(waterfallBlock).toContain("'aria-hidden', 'true'");
  });

  // Incremental-append fast path must be disabled when Waterfall column is visible
  // because appending a row changes the shared time range, invalidating existing bars.
  test('appendIncrementalRows disables fast path when waterfall column is visible', () => {
    const fnStart = js.indexOf('function appendIncrementalRows(');
    expect(fnStart).toBeGreaterThan(-1);
    const fnEnd = js.indexOf('\n  function ', fnStart + 1);
    const fnBody = js.slice(fnStart, fnEnd);
    expect(fnBody).toContain("id === 'waterfall'");
    expect(fnBody).toContain('return false');
  });

  test('updateTableSummary delegates semantic statsSummary rendering', () => {
    const summaryFnStart = js.indexOf('function updateTableSummary(');
    const summaryFnEnd = js.indexOf('\n  function ', summaryFnStart + 1);
    const summaryFn = js.slice(summaryFnStart, summaryFnEnd);
    expect(summaryFn).toContain("'#statsSummary'");
    expect(summaryFn).toContain('computeStats(');
    expect(summaryFn).toContain('renderStatsSummary(statsEl, stats)');
    expect(summaryFn).toContain('clearStatsSummary(statsEl)');
    expect(summaryFn).not.toContain('innerHTML');
  });

  test('keeps durations in the footer and presents status controls only in the request toolbar', () => {
    const rendererStart = js.indexOf('function renderStatsSummary(');
    const rendererEnd = js.indexOf('\n  function ', rendererStart + 1);
    const renderer = js.slice(rendererStart, rendererEnd);
    expect(renderer).toContain('getOrCreateStatsSummaryStructure(statsElement)');
    expect(renderer).toContain('structure.accessibleSummary.textContent = durationText');
    expect(renderer).toContain("structure.duration.textContent = uiTextFormat('analysisAverageDuration'");
    expect(renderer).not.toContain('statusClassCounts');
    expect(renderer).not.toContain("statsElement.textContent = ''");
    expect(renderer).not.toContain('innerHTML');
    const toolbar = html.slice(html.indexOf('<div class="analysis-status"'), html.indexOf('id="analysisDomainsBtn"'));
    expect([...toolbar.matchAll(/data-status-facet="([^"]+)"/g)].map((result) => result[1]))
      .toEqual(['all', '2xx', '3xx', '4xx', '5xx', 'other', 'pending']);
    expect(html.slice(html.indexOf('<footer class="statusbar"'), html.indexOf('</footer>'))).not.toContain('data-status-facet');
  });

  test('waterfall CSS classes are defined: wf-track, wf-fill, wf-seg, waterfall-cell', () => {
    expect(css).toContain('.wf-track');
    expect(css).toContain('.wf-fill');
    expect(css).toContain('.wf-seg');
    expect(css).toContain('.waterfall-cell');
  });

  test('uses status colors on the unified toolbar controls', () => {
    expect(css).toContain('#statsSummary');
    for (const statusClass of ['2xx', '3xx', '4xx', '5xx']) {
      expect(css).toContain(
        `[data-status-facet="${statusClass}"]{--facet-ink:var(--status-${statusClass}-text)}`,
      );
    }
    expect(css).not.toContain('.status-summary-chip');
  });
});

describe('timing guidance static contracts', () => {
  test('keeps phase definitions and the evidence limit visible and keyboard-accessible', () => {
    expect(js).toContain('function createTimingPhaseGuide()');
    expect(js).toContain("const guide = document.createElement('details');");
    expect(js).toContain("summary.textContent = uiText('timingGuideSummary');");
    expect(js).toContain("description.textContent = uiText(TIMING_PHASE_TEXT_KEYS[phase]) || guidance.description;");
    expect(js).toContain('TIMING_EVIDENCE_LIMITATION');
    expect(js).toContain('resTimingPane.appendChild(createTimingPhaseGuide());');
    expect(js).toContain('document.createElement(\'dl\')');
    expect(css).toContain('.timing-evidence-note');
    expect(css).toContain('.timing-guidance-summary:focus-visible');
    // The caveat is the guide's first paragraph, ahead of the definition list
    // and behind the same summary — the table is what the pane shows first.
    expect(js).toContain("   evidenceNote.className = 'timing-evidence-note';");
    expect(js).toContain("   evidenceNote.textContent = uiText('timingEvidenceLimitation');");
    expect(js).toContain('   guide.appendChild(evidenceNote);');
    expect(js.indexOf('guide.appendChild(evidenceNote);')).toBeLessThan(
      js.indexOf("   const list = document.createElement('dl');"),
    );
  });

  test('the pane is one table of phases, with no separate bar or legend to match up', () => {
    expect(js).toContain('  function renderTimingTable(resTimingPane, row) {');
    expect(js).toContain('    renderTimingTable($(\'#res-timing\'), row);');
    // The kv grid, the standalone bar and the legend the reader had to decode
    // by colour are all gone, source and stylesheet alike.
    expect(js).not.toContain('timing-bar-wrap');
    expect(js).not.toContain('timing-legend');
    expect(css).not.toContain('.timing-bar-wrap');
    expect(css).not.toContain('.timing-legend');
    // Every cell of a row states its own column, so a row with nothing to copy
    // cannot slide the next row's swatch into the track it left empty.
    expect(css).toContain('.timing-table > .timing-swatch{grid-column:1}');
    expect(css).toContain('.timing-table > .timing-name{grid-column:2}');
    expect(css).toContain('.timing-table > .timing-track{grid-column:3}');
    expect(css).toContain('.timing-table > .timing-duration{grid-column:4}');
    expect(css).toContain('.timing-table > .timing-share{grid-column:5}');
    expect(css).toContain('.timing-table > .kv-copy-btn{grid-column:6}');
    // Right-aligned tabular figures in both numeric columns.
    expect(css).toMatch(/\.timing-duration\{[^}]*text-align:right[^}]*font-variant-numeric:tabular-nums/);
    expect(css).toMatch(/\.timing-share\{[^}]*text-align:right[^}]*font-variant-numeric:tabular-nums/);
    // No fixed px track and no cell that refuses to wrap: a wide fallback font
    // has to wrap the row, never clip it or overflow the pane.
    // The name column's floor is its longest word, and the name wraps between
    // words: at minmax(0,1fr) with overflow-wrap:anywhere the fr split handed
    // the track the room and 'Connect' broke mid-word under a large face.
    expect(css).toMatch(
      /\.timing-table\{[^}]*grid-template-columns:auto minmax\(min-content,1fr\) minmax\(28px,1\.4fr\) auto auto auto/,
    );
    expect(css).toMatch(/\.timing-name\{[^}]*overflow-wrap:normal[^}]*\}/);
    expect(css).not.toMatch(/\.timing-name\{[^}]*overflow-wrap:anywhere/);
    expect(css).not.toMatch(/\.timing-(name|duration|share)\{[^}]*white-space:nowrap/);
    // The bar is offset inside a rail, so the rows stack into one waterfall,
    // and the rail clips: the 2px minimum a tiny phase is held at overshot
    // the rail's end at a high offset.
    expect(css).toContain('.timing-bar-seg{position:absolute;top:0;bottom:0;min-width:2px;border-radius:3px}');
    expect(css).toMatch(/\.timing-rail\{[^}]*overflow:hidden[^}]*\}/);
    // The Unaccounted row keys its bar with a swatch like every other row that
    // draws one; the dot and the bar share the one "rest" paint.
    expect(css).toContain('.timing-bar-seg--rest,.timing-dot--rest{background:color-mix(in srgb,var(--text-muted) 45%,transparent)}');
    expect(js).toContain("      dot.className = 'timing-dot ' + (spec.phase ? 'timing-phase-' + spec.phase : 'timing-dot--rest');");
    expect(js).toContain('    if (!spec.total && !spec.muted) {');
    // Six named cells rather than `> *`, so the later .link-btn rule cannot
    // take the copy cell's padding and hairline at equal specificity; and a
    // font-relative line-height, so a 22px face does not overflow an 18px row.
    expect(css).toContain(
      '.timing-table > .timing-swatch,.timing-table > .timing-name,.timing-table > .timing-track,.timing-table > .timing-duration,.timing-table > .timing-share,.timing-table > .kv-copy-btn{padding:3px 0;line-height:1.4;border-bottom:1px solid color-mix(in srgb,var(--border) 60%,transparent)}',
    );
    expect(css).not.toContain('.timing-table > *{');
    expect(css).toMatch(/\.timing-table > \.kv-copy-btn\{[^}]*padding:3px 0 3px 10px[^}]*line-height:1\.4[^}]*\}/);
    expect(css).not.toMatch(/\.timing-table > [^{]*\{[^}]*line-height:18px/);
    expect(js).toContain("      if (spec.total) copyButton.classList.add('timing-row--total');");
    // Nothing reported collapses to one line rather than seven dead rows.
    expect(js).toContain('      phasesReported: rows.some((row) => row.available),');
    expect(js).toContain('    if (!plan.phasesReported) {');
    expect(js).toContain("      renderPaneEmptyMessage(resTimingPane, uiText('timingNoPhasesReported'));");
    expect(js).toContain("        bar.style.marginLeft = Math.min(100, Math.max(0, spec.offsetPct)).toFixed(2) + '%';");
    // The swatch and the rail are decoration: they carry no text into a drag
    // across the row, and no name into the accessibility tree.
    expect(js).toContain("    swatch.setAttribute('aria-hidden', 'true');");
    expect(js).toContain("    track.setAttribute('aria-hidden', 'true');");
    // The row keeps the pane's single tab stop rather than one per row.
    expect(js).toContain('    armKvCopyRoving(table, copyButtons);');
  });

  test('stacks the phase definitions at narrow widths without adding new color tokens', () => {
    expect(css).toContain('@media (max-width:420px)');
    expect(css).toContain('.timing-guidance-list{grid-template-columns:minmax(0,1fr)}');
    expect(css).toContain('background:var(--surface)');
  });
});

describe('visual-state dark-mode parity', () => {
  const visualStateTokens = [
    'hl-primary-pct',
    'hl-secondary-pct',
    'hl-row-primary-pct',
    'hl-row-secondary-pct',
    'multi-selected-pct',
    'danger-tint',
    'shadow-context-menu',
  ];

  test('defines visual-state custom properties in all four theme locations', () => {
    for (const token of visualStateTokens) {
      for (const [themeName, theme] of [
        ['light', light],
        ['system dark', systemDark],
        ['forced dark', forcedDark],
        ['forced light', forcedLight],
      ]) {
        expect({ themeName, token, value: theme[token] }).toMatchObject({
          value: expect.stringMatching(/\S/),
        });
      }
    }
  });

  test('forced dark matches system dark and forced light matches light for visual-state tokens', () => {
    for (const token of visualStateTokens) {
      expect({ token, value: forcedDark[token] }).toMatchObject({ value: systemDark[token] });
      expect({ token, value: forcedLight[token] }).toMatchObject({ value: light[token] });
    }
  });

  test('no unapproved color or shadow literals in component rules outside theme token blocks', () => {
    // Component CSS begins after the four theme blocks (the forced-light block is last)
    const componentCss = css.slice(css.indexOf('/* === Top Bar === */'));
    // All colors must flow through CSS custom properties; bare rgba() is not permitted in component rules
    expect(componentCss).not.toMatch(/rgba\(/);
  });

  test('hit rows stay tint-only and the selected row carries the outline', () => {
    // Dark rows sit on very dark surfaces; a mix percentage below ~15% is
    // visually indistinguishable from the plain row background.
    for (const [themeName, theme] of [
      ['system dark', systemDark],
      ['forced dark', forcedDark],
    ]) {
      expect({ themeName, value: parseInt(theme['hl-row-primary-pct'], 10) }).toMatchObject({
        value: expect.any(Number),
      });
      expect(parseInt(theme['hl-row-primary-pct'], 10)).toBeGreaterThanOrEqual(18);
      expect(parseInt(theme['hl-row-secondary-pct'], 10)).toBeGreaterThanOrEqual(15);
      expect(parseInt(theme['hl-primary-pct'], 10)).toBeGreaterThanOrEqual(30);
    }
    // A hit alone draws no outline — outlines mean selection, nothing else —
    // so the selected-row ring is never masked by search styling.
    for (const selector of [0, 1, 2, 3, 4, 5]) {
      const rule = css.match(new RegExp(`\\.search-row-${selector}\\{([^}]*)\\}`))[1];
      expect(rule).not.toContain('box-shadow');
    }
    for (const color of ['yellow', 'red', 'green', 'blue', 'purple', 'orange']) {
      const rule = css.match(new RegExp(`\\.hl-${color}\\{([^}]*)\\}`))[1];
      expect(rule).not.toContain('box-shadow');
    }
    // Primary selection: accent tint (over any hit or highlight tint), a 3px
    // accent bar on the left, and a 2px ring whose colour the current search
    // hit may override; multi-selection and highlights carry no ring.
    expect(css).toContain(
      '.grid tbody tr.selected{background:var(--selected) !important;box-shadow:inset 3px 0 0 var(--accent),inset 0 0 0 2px var(--row-ring-color,var(--accent))}',
    );
    expect(css).toMatch(/\.multi-selected\{(?![^}]*box-shadow)[^}]*\}/);
    expect(css).not.toMatch(/\.highlighted-row\{/);
    expect(css).not.toMatch(/\.search-match-row\{/);
    for (const [selector, token] of [
      [0, 'yellow'],
      [1, 'red'],
      [2, 'green'],
      [3, 'blue'],
      [4, 'purple'],
      [5, 'orange'],
    ]) {
      expect(css).toContain(
        `.search-match-current.search-row-${selector}{--row-ring-color:var(--search-${token});box-shadow:inset 0 0 0 2px var(--row-ring-color)}`,
      );
    }
  });

  test('visual-state highlight rules do not use dark-only selector overrides', () => {
    // Parity with system dark is achieved through CSS custom properties defined in the theme blocks,
    // not through html[data-theme="dark"] selector overrides on visual-state classes
    expect(css).not.toMatch(/html\[data-theme="dark"\]\s+\.search-hl-/);
    expect(css).not.toMatch(/html\[data-theme="dark"\]\s+\.search-highlight\b/);
    expect(css).not.toMatch(/html\[data-theme="dark"\]\s+\.hl-(?:yellow|red|green|blue|purple|orange)\b/);
    expect(css).not.toMatch(/html\[data-theme="dark"\]\s+\.search-row-/);
    expect(css).not.toMatch(/html\[data-theme="dark"\]\s+\.multi-selected\b/);
    expect(css).not.toMatch(/html\[data-theme="dark"\]\s+\.context-menu\b/);
  });
});

describe('column filter value-less operator contracts', () => {
  test('multiText evaluation and active detection route value-less operators through isValuelessFilterOperator', () => {
    const evaluateBlock = js.slice(
      js.indexOf('function evaluateFilterRule'),
      js.indexOf('// --- Standard operator-based rules ---'),
    );
    expect(evaluateBlock).toContain("rule.mode === 'multiText'");
    expect(evaluateBlock).toContain('const needsValue = !isValuelessFilterOperator(cond && cond.op);');

    const activeBlock = js.slice(js.indexOf('function isRuleActive'), js.indexOf('function countActiveColumnFilters'));
    expect(activeBlock).toContain('isValuelessFilterOperator(condition && condition.op)');
    expect(activeBlock).toContain('if (isValuelessFilterOperator(rule.op)) return true;');
  });

  test('multi-condition filter rows disable the value input for value-less operators', () => {
    const multiBlock = js.slice(
      js.indexOf("if (colId === 'domain' || colId === 'path')"),
      js.indexOf('// --- Default: generic operator + value ---'),
    );
    expect(multiBlock).toContain('const updateInputState = () => {');
    expect(multiBlock).toContain('isValuelessFilterOperator(opSelect.value)');
    expect(multiBlock).toContain('input.disabled = noValueRequired;');
    expect(multiBlock).toContain("if (noValueRequired) input.value = '';");
  });
});

describe('view preset static contracts', () => {
  const columnsMenuBlock = () =>
    js.slice(
      js.indexOf('const renderColumnsContextMenu'),
      js.indexOf("$('#thead').addEventListener('contextmenu'"),
    );

  test('view preset storage keys and size bound are defined in panel.js', () => {
    expect(js).toContain("const VIEW_PRESET_KEY = 'networkPlus.viewPreset.v1';");
    expect(js).toContain("const LEGACY_FILTER_PRESET_KEY = 'networkPlus.filterPresets.v1';");
    expect(js).toContain('const MAX_PRESET_TOTAL_BYTES =');
  });

  test('view preset helpers are exported for unit tests', () => {
    const np = require('../panel.js');
    expect(typeof np.serializeFilterState).toBe('function');
    expect(typeof np.deserializeFilterState).toBe('function');
    expect(typeof np.normalizeViewPreset).toBe('function');
    expect(typeof np.loadViewPreset).toBe('function');
    expect(typeof np.saveViewPreset).toBe('function');
    expect(typeof np.clearViewPreset).toBe('function');
  });

  test('the standalone Presets toolbar button is fully retired', () => {
    expect(html).not.toContain('presetsBtn');
    expect(js).not.toContain('presetsBtn');
    expect(js).not.toContain('presetsMenu');
    expect(js).not.toContain('createPresetDropdownContent');
  });

  test('Columns menu hosts the single preset section built with safe DOM APIs', () => {
    const menuBlock = columnsMenuBlock();
    expect(menuBlock).toContain("presetSection.className = 'columns-preset-section';");
    expect(menuBlock).toContain('columns-preset-apply');
    expect(menuBlock).toContain('columns-preset-update');
    expect(menuBlock).toContain('columns-preset-reset');
    expect(menuBlock).not.toContain('.innerHTML =');
    expect(css).toContain('.columns-preset-section{');
    expect(css).toContain('.columns-preset-actions{');
  });

  test('filter preset save never persists captured network traffic', () => {
    // serializeFilterState must operate on columnFilterRules only, not state.rows or row objects
    const serBlock = js.slice(js.indexOf('function serializeFilterState'), js.indexOf('function deserializeFilterState'));
    expect(serBlock).not.toContain('state.rows');
    expect(serBlock).not.toContain('.url');
    expect(serBlock).not.toContain('.body');
    expect(serBlock).not.toContain('request');
    expect(serBlock).not.toContain('response');
    // The preset snapshot itself carries only column visibility booleans + filter rules.
    const buildBlock = js.slice(js.indexOf('function buildViewPresetFromState'), js.indexOf('function applyViewPreset'));
    expect(buildBlock).toContain('!!column.visible');
    expect(buildBlock).toContain('serializeFilterState(state.columnFilterRules)');
    expect(buildBlock).not.toContain('state.rows');
  });

  test('applying the preset refreshes columns, filters, table, and search UI', () => {
    const menuBlock = columnsMenuBlock();
    expect(menuBlock).toContain('applyViewPreset(preset);');
    expect(menuBlock).toContain('saveColumnPrefs();');
    expect(menuBlock).toContain('filterRows();');
    expect(menuBlock).toContain('syncSearchUIAfterRender();');
    expect(menuBlock).toContain('updateTableSummary(countVisibleRows());');
  });

  test('a null preset applies the factory default view instead of failing', () => {
    const applyBlock = js.slice(js.indexOf('function applyViewPreset'), js.indexOf('// Section 8'));
    expect(applyBlock).toContain('DEFAULT_COLUMNS.find');
    expect(applyBlock).toContain("deserializeFilterState(preset ? preset.filterRules : {})");
  });

  test('load, save, and clear all target VIEW_PRESET_KEY', () => {
    const loadBlock = js.slice(js.indexOf('function loadViewPreset'), js.indexOf('function clearViewPreset'));
    expect(loadBlock).toContain('localStorage.getItem(VIEW_PRESET_KEY)');
    const saveBlock = js.slice(js.indexOf('function saveViewPreset'), js.indexOf('function migrateLegacyFilterPresets'));
    expect(saveBlock).toContain('localStorage.setItem(VIEW_PRESET_KEY, serialized);');
    const clearBlock = js.slice(js.indexOf('function clearViewPreset'), js.indexOf('function hasStoredViewPreset'));
    expect(clearBlock).toContain('localStorage.removeItem(VIEW_PRESET_KEY);');
  });

  test('legacy multi-preset store migrates once and is removed', () => {
    const migrateBlock = js.slice(js.indexOf('function migrateLegacyFilterPresets'), js.indexOf('function loadViewPreset'));
    expect(migrateBlock).toContain('localStorage.removeItem(LEGACY_FILTER_PRESET_KEY);');
    expect(migrateBlock).toContain('saveViewPreset(preset);');
  });

  test('saveViewPreset normalizes input and enforces the byte limit with real UTF-8 counts', () => {
    const saveBlock = js.slice(js.indexOf('function saveViewPreset'), js.indexOf('function migrateLegacyFilterPresets'));
    expect(saveBlock).toContain('normalizeViewPreset(preset)');
    expect(saveBlock).toContain('MAX_PRESET_TOTAL_BYTES');
    expect(saveBlock).toContain('TextEncoder');
    expect(saveBlock).toContain('return false;');
    const normBlock = js.slice(js.indexOf('function normalizeViewPreset'), js.indexOf('function getExtensionVersion'));
    expect(normBlock).toContain('serializeFilterState(deserializeFilterState(');
  });

  test('loadViewPreset returns { preset, error } and the apply handler surfaces errors', () => {
    const loadBlock = js.slice(js.indexOf('function loadViewPreset'), js.indexOf('function clearViewPreset'));
    expect(loadBlock).toContain('{ preset:');
    expect(loadBlock).toContain('error:');
    const menuBlock = columnsMenuBlock();
    expect(menuBlock).toContain('const { preset, error: presetError } = loadViewPreset();');
    expect(menuBlock).toContain('setStatus(presetError);');
  });

  test('update and reset handlers check return values and surface storage errors', () => {
    const menuBlock = columnsMenuBlock();
    expect(menuBlock).toContain('const ok = saveViewPreset(buildViewPresetFromState());');
    expect(menuBlock).toContain("setStatus(uiText('columnsPresetSaveFailedStatus'));");
    expect(menuBlock).toContain('if (!clearViewPreset())');
    expect(menuBlock).toContain("setStatus(uiText('columnsPresetResetFailedStatus'));");
  });

  test('clicks on controls a handler re-rendered away never dismiss the hosting popup', () => {
    // Select All, preset Update/Apply, and add/remove-condition all rebuild popup
    // content inside their own click handlers, detaching the clicked button before
    // the window-level dismisser runs. A detached target must be ignored.
    const dismissBlock = js.slice(
      js.indexOf('// Outside pointer actions dismiss transient surfaces'),
      js.indexOf('// Auto-scroll button'),
    );
    expect(dismissBlock).toContain('if (!event.target.isConnected) return;');
  });
});

describe('shortcut help static contracts', () => {
  test('shortcutDialog exists in HTML with correct aria labeling', () => {
    expect(html).toMatch(/<dialog id="shortcutDialog"[^>]*aria-labelledby="shortcutDialogTitle"/);
    expect(html).toContain('id="shortcutDialogTitle"');
    expect(html).toContain('id="shortcutCloseBtn"');
  });

  test('shortcut table documents all primary keyboard interactions', () => {
    // Verify core shortcuts are documented in the static HTML
    expect(html).toContain('Ctrl');
    expect(html).toContain('⌘');
    expect(html).toContain('Navigate rows');
    expect(html).toContain('Row context menu');
    expect(html).toContain('Reorder column');
    expect(html).toContain('Sort by column');
  });

  test('clear control and help expose the platform-specific request-log shortcuts', () => {
    expect(html).toMatch(
      /id="clearBtn"[^>]*aria-label="Clear all requests"[^>]*aria-keyshortcuts="Control\+L Meta\+K"/,
    );
    expect(html).toMatch(
      /<kbd>Ctrl<\/kbd>\+<kbd>L<\/kbd> \(Windows\/Linux\) \/ <kbd>⌘<\/kbd>\+<kbd>K<\/kbd> \(macOS\)<\/td><td data-i18n="shortcutActionClear">Clear all requests<\/td>/,
    );
  });

  test('clear shortcut delegates to the existing button flow only when the workbench is safe', () => {
    const blockingHelper = js.slice(
      js.indexOf('function isEditableShortcutTarget'),
      js.indexOf('// Section 3: Pure Utility Functions'),
    );
    const shortcutHandlerStart = js.indexOf('const keyboardPlatform = getKeyboardPlatform();');
    const shortcutHandlerEnd = js.indexOf("undoClearButton.addEventListener('click'", shortcutHandlerStart);
    const shortcutHandler = js.slice(shortcutHandlerStart, shortcutHandlerEnd);

    expect(blockingHelper).toContain("tagName === 'INPUT'");
    expect(blockingHelper).toContain("tagName === 'TEXTAREA'");
    expect(blockingHelper).toContain("tagName === 'SELECT'");
    expect(blockingHelper).toContain('element.isContentEditable');
    expect(blockingHelper).toContain("document.querySelector('dialog[open]')");
    expect(blockingHelper).toContain('TRANSIENT_POPUP_SELECTOR');
    expect(blockingHelper).toContain("classList.contains('show')");
    expect(shortcutHandlerStart).toBeGreaterThan(-1);
    expect(shortcutHandler).toContain(
      'if (!isClearNetworkLogShortcut(event, keyboardPlatform) || isClearShortcutBlocked()) return;',
    );
    expect(shortcutHandler).toContain('clearButton.click();');
    expect(shortcutHandler).not.toMatch(/\bstate\./);
    expect(js).toContain("if ((e.ctrlKey || e.metaKey) && e.key === 'f')");
  });

  test('shortcut table includes orientation-aware divider arrows for both layouts', () => {
    // Horizontal layout uses ← / →; vertical (≤800 px) uses ↑ / ↓ for the panel divider
    expect(html).toMatch(/panel divider.*horizontal/i);
    expect(html).toMatch(/panel divider.*vertical/i);
  });

  test('shortcutBtn is in HTML with correct aria attributes', () => {
    expect(html).toMatch(/id="shortcutBtn"[^>]*aria-haspopup="dialog"[^>]*aria-controls="shortcutDialog"/);
    expect(html).toMatch(/id="shortcutBtn"[^>]*aria-keyshortcuts="\?"/);
  });

  test('panel.js wires the ? key to open the shortcut dialog', () => {
    expect(js).toContain("if (e.key !== '?') return;");
    expect(js).toContain("tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'");
    expect(js).toContain('openShortcutDialog(');
  });

  test('openShortcutDialog guards against opening when another modal is already active', () => {
    const openBlock = js.slice(js.indexOf('const openShortcutDialog'), js.indexOf('if (shortcutDialog) {'));
    expect(openBlock).toContain("if (shortcutDialog.open) return;");
    expect(openBlock).toContain("querySelectorAll('dialog[open]')");
  });

  test('shortcut dialog uses native dialog with Escape, backdrop-close, and focus restoration', () => {
    expect(js).toContain("shortcutDialog.addEventListener('cancel'");
    expect(js).toContain("shortcutDialog.addEventListener('close'");
    expect(js).toContain("if (event.target === shortcutDialog) shortcutDialog.close();");
    // Guard: must not open when already open (preserves original trigger)
    expect(js).toContain("if (shortcutDialog.open) return;");
    expect(js).toContain("shortcutDialog.showModal();");
  });

  test('safe support summary is an explicitly activated, accessible dialog action', () => {
    expect(html).toMatch(
      /id="copySafeSupportSummaryBtn"[^>]*type="button"[^>]*class="shortcut-primary-action"[^>]*aria-describedby="shortcutSupportSummaryHelp"[^>]*>Copy safe support summary</,
    );
    expect(html).toContain('id="shortcutSupportSummaryTitle"');
    expect(html).toContain('Captured traffic is excluded. Review the summary before posting.');
    expect(html).toMatch(
      /id="shortcutSupportSummaryStatus"[^>]*role="status"[^>]*aria-live="polite"[^>]*aria-atomic="true"/,
    );

    const handlerStart = js.indexOf("safeSupportSummaryBtn.addEventListener('click'");
    const handlerEnd = js.indexOf("$('#shortcutCloseBtn')", handlerStart);
    const handler = js.slice(handlerStart, handlerEnd);
    expect(handlerStart).toBeGreaterThan(-1);
    expect(handler).toContain('buildSafeSupportSummary({');
    expect(handler).toContain("writeClipboardPayload(summary, uiText('statusCopiedSupportSummary')).then");
    expect(js).toContain("      en: 'Copied safe support summary',");
    expect(handler).toContain("supportStatus.textContent = copied");
    expect(handler).toContain("uiText('statusClipboardCopyFailed')");
    expect(handler).not.toContain('shortcutDialog.close');
    expect(handler).not.toContain('.focus()');
    expect(handler).not.toMatch(/state\.(?:rows|filteredRows|selectedRow|selectedRows|search|columnFilterRules)/);
    expect(handler).not.toMatch(/localStorage|chrome\.storage|fetch\(|XMLHttpRequest|sendBeacon/);
  });

  test('support summary has no state or row dependency and is not collected when the dialog opens', () => {
    const builderStart = js.indexOf('function buildSafeSupportSummary(input)');
    const builderEnd = js.indexOf('function createObjectUrlRevoker', builderStart);
    const builder = js.slice(builderStart, builderEnd);
    const initStart = js.indexOf('function init()');
    const handlerStart = js.indexOf("safeSupportSummaryBtn.addEventListener('click'");
    const handlerEnd = js.indexOf("$('#shortcutCloseBtn')", handlerStart);
    const handler = js.slice(handlerStart, handlerEnd);
    const initBeforeHandler = js.slice(initStart, handlerStart);

    expect(builderStart).toBeGreaterThan(-1);
    expect(builder).not.toMatch(/\bstate\.|\brows?\b|navigator|document|localStorage|chrome\.storage/);
    expect(initBeforeHandler).not.toContain('buildSafeSupportSummary({');
    expect((js.match(/buildSafeSupportSummary\(\{/g) || [])).toHaveLength(1);
    expect((handler.match(/navigator\.userAgentData/g) || [])).toHaveLength(1);
    expect((handler.match(/navigator\.userAgent\b/g) || [])).toHaveLength(1);
    expect(handler).toContain('getMatchMediaApi()');
    expect((js.match(/window\.matchMedia/g) || [])).toHaveLength(2);
  });

  test('support summary reuses shared success, live-region, and failure feedback', () => {
    const clipboardStart = js.indexOf('function writeClipboardPayload');
    const clipboardEnd = js.indexOf('let pendingFullOutboundAction', clipboardStart);
    const clipboardSource = js.slice(clipboardStart, clipboardEnd);
    expect(clipboardSource).toContain('showCopyFeedback(message);');
    expect(clipboardSource).toContain('queueDataSafetyAnnouncement(message);');
    expect(clipboardSource).toContain("setStatus(uiText('statusClipboardCopyFailed'));");
    expect(js).toContain("      en: 'Clipboard copy failed. No data was copied.',");
    expect(clipboardSource).toContain('return true;');
    expect(clipboardSource).toContain('return false;');
    expect(html).toMatch(
      /id="dataSafetyStatus"[^>]*role="status"[^>]*aria-live="polite"[^>]*aria-atomic="true"/,
    );
  });

  test('shortcut dialog CSS uses theme tokens for shortcut-form and kbd elements', () => {
    expect(css).toContain('#shortcutDialog{');
    expect(css).toContain('#shortcutDialog::backdrop{');
    expect(css).toContain('.shortcut-form{');
    expect(css).toContain('kbd{');
    // Must use CSS custom properties, not hard-coded colours
    expect(css).toMatch(/kbd\{[^}]*var\(--/);
    expect(css).toMatch(/\.shortcut-support-summary\{[^}]*var\(--control-border\)[^}]*var\(--content-bg\)/);
    expect(css).toMatch(
      /\.shortcut-form \.shortcut-primary-action\{[^}]*var\(--accent\)[^}]*var\(--accent-dim\)[^}]*var\(--text-accent\)/,
    );
  });

  test('shortcut dialog first-column cells do not have forced nowrap', () => {
    // Forcing white-space:nowrap on long shortcut descriptions makes the 320px dialog unusable
    const tdRule = css.match(/\.shortcut-table td:first-child\{([^}]*)\}/);
    expect(tdRule).not.toBeNull();
    expect(tdRule[1]).not.toContain('white-space:nowrap');
  });

  test('shortcut dialog uses dvh for max-height to handle mobile toolbars', () => {
    const dialogRule = css.match(/#shortcutDialog\{([^}]*)\}/);
    expect(dialogRule).not.toBeNull();
    expect(dialogRule[1]).toContain('dvh');
  });

  test('shortcut dialog actions keep objective pointer targets and bounded narrow-width geometry', () => {
    const buttonRule = css.match(/\.shortcut-form button\{([^}]*)\}/);
    const supportButtonRule = css.match(/\.shortcut-support-summary button\{([^}]*)\}/);
    expect(buttonRule).not.toBeNull();
    expect(buttonRule[1]).toContain('min-height:32px');
    expect(supportButtonRule).not.toBeNull();
    expect(supportButtonRule[1]).toContain('max-width:100%');
    expect(supportButtonRule[1]).toContain('white-space:nowrap');
    expect(css).toContain(
      '@media (max-width:280px){\n  .shortcut-support-summary button{white-space:normal;text-align:center}\n}',
    );
  });

  test('shortcut dialog starts on Close and keeps copy focus while reporting inside the modal', () => {
    const openBlock = js.slice(js.indexOf('const openShortcutDialog'), js.indexOf('if (shortcutDialog) {'));
    const handlerStart = js.indexOf("safeSupportSummaryBtn.addEventListener('click'");
    const handlerEnd = js.indexOf("$('#shortcutCloseBtn')", handlerStart);
    const handler = js.slice(handlerStart, handlerEnd);

    expect(openBlock).toContain("const supportStatus = $('#shortcutSupportSummaryStatus');");
    expect(openBlock).toContain("if (supportStatus) supportStatus.textContent = '';");
    expect(openBlock).toContain("if (shortcutDialog.open && closeButton) closeButton.focus();");
    expect(handler).toContain("const supportStatus = $('#shortcutSupportSummaryStatus');");
    expect(handler).not.toContain('safeSupportSummaryBtn.focus');
    expect(handler).not.toContain('shortcutDialog.close');
  });
});

// ============================================================
// Optional support dialog — static UI / privacy regression
// ============================================================
describe('optional support dialog', () => {
  const supportLinks = [
    { id: 'supportSponsorsLink', url: 'https://github.com/sponsors/himiyosh' },
    { id: 'supportGumroadLink', url: 'https://himiyosh.gumroad.com/coffee' },
  ];
  const supportBlock = js.slice(
    js.indexOf("const supportDialog = $('#supportDialog');"),
    js.indexOf('// Tab switching for inspector panels'),
  );

  test('the brand is one support trigger with one decorative inline mark', () => {
    const brandBlock = html.match(/<button id="supportBtn"[^>]*>[\s\S]*?<\/button>/)[0];
    const trigger = brandBlock.slice(0, brandBlock.indexOf('>') + 1);
    expect(trigger).toContain('class="brand support-btn"');
    expect(trigger).toContain('aria-haspopup="dialog"');
    expect(trigger).toContain('aria-controls="supportDialog"');
    expect(trigger).toContain('aria-label="Network+ for DevTools — support development, optional"');
    expect(trigger).not.toContain('aria-expanded');

    expect(brandBlock.match(/<svg\b/g)).toHaveLength(1);
    expect(brandBlock).toMatch(/<svg class="brand-support-mark"[^>]*aria-hidden="true" focusable="false">/);
    for (const part of ['brand-support-cup', 'brand-support-steam', 'brand-support-otter', 'brand-support-paws']) {
      expect(brandBlock).toContain('class="' + part);
    }
    expect(brandBlock).not.toMatch(/<img\b|<use\b|href=|url\(/);
    expect(html.match(/id="supportBtn"/g)).toHaveLength(1);
  });

  test('support dialog links are exact and external-safe', () => {
    for (const { id, url } of supportLinks) {
      const anchor = html.match(new RegExp(`<a id="${id}"[^>]*>`))[0];
      expect(anchor).toContain(`href="${url}"`);
      expect(anchor).toContain('target="_blank"');
      // rel is required: _blank without noopener leaks window.opener to the payment host.
      expect(anchor).toContain('rel="noopener noreferrer"');
    }
    expect(html).toMatch(/<dialog id="supportDialog"[^>]*aria-labelledby="supportDialogTitle"/);
    // The destination stays legible next to the action so a payment link is
    // never followed blind — in the authored English and in the Japanese
    // translation alike.
    for (const { url } of supportLinks) {
      const host = url.replace('https://', '');
      expect(html).toMatch(
        new RegExp(`<span class="support-option-hint"[^>]*>${host.replace(/[./]/g, '\\$&')} ·`),
      );
      expect(js).toContain(`ja: '${host} · `);
    }
  });

  test('support dialog states the no-transmission and no-gating boundary it must keep', () => {
    expect(html).toContain('Contributing is optional and never unlocks, limits, or changes any feature.');
    expect(html).toContain('Network+ sends them no captured traffic and no usage data');
  });

  test('support dialog issues no request and stores no contribution state', () => {
    expect(supportBlock).not.toBe('');
    for (const forbidden of [
      'fetch(',
      'XMLHttpRequest',
      'sendBeacon',
      'chrome.storage',
      'localStorage',
      'new Image',
      'navigator.clipboard',
    ]) {
      expect(supportBlock).not.toContain(forbidden);
    }
    // Opening the dialog is pure UI: the links carry the navigation themselves.
    expect(supportBlock).not.toContain('window.open');
  });

  test('support dialog keeps modal focus discipline and restores the trigger', () => {
    expect(supportBlock).toContain('if (supportDialog.open) return;');
    expect(supportBlock).toContain("const otherModal = Array.from(document.querySelectorAll('dialog[open]'))");
    expect(html).toMatch(/<h2 id="supportDialogTitle" tabindex="-1"/);
    expect(supportBlock).toContain('supportDialog.scrollHeight > supportDialog.clientHeight');
    expect(supportBlock).toContain('focusTarget.focus({ preventScroll: true });');
    expect(supportBlock).toContain('supportDialog.scrollTop = 0;');
    expect(supportBlock).toContain('if (trigger && trigger.focus && trigger.isConnected !== false) trigger.focus();');
    expect(supportBlock).toMatch(/addEventListener\('cancel'.*supportDialog\.close\(\)/);
  });

  test('the brand trigger keeps a reflow-free border box and visible focus', () => {
    const rule = css.match(/\.topbar button\.brand\{([^}]*)\}/)[1];
    // Transparent border, not removed: the toolbar keeps the border box so the
    // row never reflows when the generic hover border appears.
    expect(rule).toContain('border-color:transparent');
    expect(rule).not.toContain('border:none');
    expect(css).toMatch(/\.topbar button:hover\{[^}]*border-color:var\(--accent\)/);
    expect(css).toMatch(/\.topbar button:focus-visible[^{]*\{[^}]*outline:2px solid var\(--accent\)/);
    expect(css).toMatch(/\.brand-support-mark\{[^}]*width:\d+px;height:\d+px;flex:none/);
    expect(css).toContain('.brand-sub{display:none}');
    expect(css).toMatch(/\.brand-support-otter,\.brand-support-paws\{opacity:0;/);
    expect(css).toMatch(/\.topbar button\.brand:is\(:hover,:focus-visible\)[^{]*\{opacity:1;/);
  });

  test('the support illustration is decorative and loads one packaged image', () => {
    const hero = html.slice(html.indexOf('<div class="support-hero">'), html.indexOf('<h2 id="supportDialogTitle"'));
    expect(hero).toContain('<div class="support-hero-art" aria-hidden="true">');
    expect(hero.match(/<img\b/g)).toHaveLength(1);
    expect(hero).toMatch(/<img class="support-otter-image" src="assets\/support-otter\.png"[^>]*alt=""\s*\/>/);
    expect(hero).not.toMatch(/\bsrcset=|<use\b|href=|url\(/);
  });

  test('the support dialog separates the localized intro and payment disclosures', () => {
    expect(html).toMatch(/<dialog id="supportDialog"[^>]*aria-describedby="supportDialogIntro"/);
    const intro = html.match(/<p id="supportDialogIntro">([\s\S]*?)<\/p>/)[1];
    expect(Array.from(intro.matchAll(/<span data-i18n="([^"]+)">/g), (match) => match[1])).toEqual([
      'supportIntroProject',
      'supportIntroCoffee',
    ]);
    const note = html.match(/<div class="support-note">([\s\S]*?)<\/div>/)[1];
    expect(Array.from(note.matchAll(/<p data-i18n="([^"]+)">/g), (match) => match[1])).toEqual([
      'supportNoteOptional',
      'supportNotePayment',
      'supportNotePrivacy',
    ]);
    expect(css).toMatch(/#supportDialogIntro\{[^}]*text-align:center/);
    expect(css).toMatch(/\.support-note\{[^}]*text-align:left/);
  });

  test('each support option offers exactly one action so the ask is not diluted', () => {
    const listStart = html.indexOf('<ul class="support-options">');
    const list = html.slice(listStart, html.indexOf('</ul>', listStart));
    for (const { id } of supportLinks) {
      const anchor = html.match(new RegExp(`<a id="${id}"[^>]*>`))[0];
      expect(anchor).toContain('class="support-option-cta"');
      // Screen-reader users must learn the destination opens a new tab.
      expect(anchor).toMatch(/aria-label="[^"]*opens a new browser tab"/);
      expect(anchor).toMatch(/data-i18n-aria-label="[^"]+"/);
      expect(anchor).toMatch(/data-i18n="[^"]+"/);
    }
    // One anchor per option and no competing secondary button in the row.
    expect(list.match(/<a\b/g)).toHaveLength(supportLinks.length);
    expect(list).not.toContain('<button');
    // The panel must not imply payment happens inside DevTools.
    expect(html).toContain('the payment itself happens on that site, never inside DevTools');
  });

  test('support artwork animates only when reduced motion is off', () => {
    const motionBlocks = /@media \(prefers-reduced-motion:no-preference\)\{\n([\s\S]*?)\n\}/g;
    const animatedStyles = Array.from(css.matchAll(motionBlocks), (match) => match[1]).join('\n');
    const otherStyles = css.replace(motionBlocks, '');
    for (const motion of [
      'animation:brand-support-lift',
      'animation:brand-support-blink',
      'animation:support-otter-settle',
      'animation:support-steam-drift',
      'animation:support-heart-lift',
    ]) {
      expect(animatedStyles).toContain(motion);
      expect(otherStyles).not.toContain(motion);
    }
    expect(animatedStyles).toMatch(/\.brand-support-otter\{transition:/);
    expect(otherStyles).not.toMatch(/\.brand-support-otter\{transition:/);
    const reduced = css.match(/@media \(prefers-reduced-motion:reduce\)\{\n([\s\S]*?)\n\}/)[1];
    expect(reduced).toContain('#supportDialog[open],#supportDialog[open]::backdrop{animation:none}');
    expect(reduced).toContain('.support-option-cta:hover{transform:none;filter:none}');
  });

  test('support dialog CSS uses theme tokens and stays within the viewport', () => {
    expect(css).toContain('#supportDialog{');
    expect(css).toContain('#supportDialog::backdrop{');
    const dialogRule = css.match(/#supportDialog\{([^}]*)\}/);
    expect(dialogRule[1]).toContain('dvh');
    expect(css).toMatch(/\.support-option\{[^}]*var\(--control-border\)[^}]*var\(--content-bg\)/);
    // The primary action is a filled CTA, so it must use the accent pair whose
    // contrast is already asserted by the theme contract above.
    expect(css).toMatch(/\.support-option-cta\{[^}]*var\(--accent-fill\)[^}]*var\(--on-accent\)/);
    expect(css).toContain('.support-option-cta:focus-visible{');
    expect(css).toMatch(/@media \(max-width:440px\)\{[^@]*\.support-option-cta\{width:100%\}/);
  });
});

// ============================================================
// Two-request diff comparison — static UI / security regression
// ============================================================
describe('two-request diff comparison', () => {
  const diffTokens = [
    'diff-add-bg',
    'diff-add-border',
    'diff-remove-bg',
    'diff-remove-border',
    'diff-changed-bg',
    'diff-changed-border',
    'diff-badge-a-color',
    'diff-badge-b-color',
  ];

  test('diff color tokens are defined in all four theme locations', () => {
    for (const token of diffTokens) {
      for (const [themeName, theme] of [
        ['light', light],
        ['system dark', systemDark],
        ['forced dark', forcedDark],
        ['forced light', forcedLight],
      ]) {
        expect({ themeName, token, value: theme[token] }).toMatchObject({
          value: expect.stringMatching(/\S/),
        });
      }
    }
  });

  test('forced dark diff tokens match system dark; forced light matches light', () => {
    for (const token of diffTokens) {
      expect({ token, value: forcedDark[token] }).toMatchObject({ value: systemDark[token] });
      expect({ token, value: forcedLight[token] }).toMatchObject({ value: light[token] });
    }
  });

  test('comparePanel element is present and hidden by default in HTML', () => {
    expect(html).toContain('id="comparePanel"');
    expect(html).toMatch(/id="comparePanel"[^>]*hidden/);
    expect(html).toMatch(/id="comparePanel"[^>]*aria-hidden="true"/);
  });

  test('comparison rendering functions use textContent and createElement, not innerHTML', () => {
    const renderStart = js.indexOf('function renderComparisonPanel(');
    const renderEnd = js.indexOf('function showComparisonPanel(', renderStart);
    const renderSource = js.slice(renderStart, renderEnd);
    // No innerHTML with user data inside renderComparisonPanel
    expect(renderSource).not.toMatch(/\.innerHTML\s*=/);
    // textContent must be used for user-derived string display
    expect(renderSource).toContain('.textContent =');
    // createElement must be used for DOM construction
    expect(renderSource).toContain('createElement(');
  });

  test('diffHeaders and diffQueryParams are exported as testable pure functions', () => {
    expect(js).toContain('diffHeaders,');
    expect(js).toContain('diffQueryParams,');
    expect(js).toContain('describeBodyForComparison,');
    expect(js).toContain('describeRequestBodyForComparison,');
  });

  test('compare context menu item requires exactly two selected rows', () => {
    // The comparison action must only appear when exactly 2 rows are selected
    expect(js).toContain("selectedCount === 2");
    expect(js).toContain("createRowMenuButton(uiText('menuCompareTwo'), () => {");
    expect(js).toContain("      en: 'Compare 2 selected requests',");
  });

  test('comparison panel is dismissed when a single row is clicked (selectRow clears comparedRows)', () => {
    const selectRowStart = js.indexOf('function selectRow(');
    const selectRowEnd = js.indexOf('const titleParts', selectRowStart);
    const selectRowSource = js.slice(selectRowStart, selectRowEnd);
    expect(selectRowSource).toContain('state.comparedRows = null');
    expect(selectRowSource).toContain('hideComparisonPanel()');
  });

  test('evicted rows hide the comparison panel and clear state', () => {
    const evictStart = js.indexOf('function cleanupEvictedRowReferences(');
    const evictEnd = js.indexOf('function removeRowsFromState(', evictStart);
    const evictSource = js.slice(evictStart, evictEnd);
    expect(evictSource).toContain('state.comparedRows = null');
    expect(evictSource).toContain('hideComparisonPanel()');
    expect(evictSource).toContain('detailsWereCleared = true');
  });

  test('comparison bodies use only cached data — no new fetch is triggered', () => {
    const descStart = js.indexOf('function describeBodyForComparison(');
    const descEnd = js.indexOf('// ============================================================', descStart);
    const descSource = js.slice(descStart, descEnd);
    // Must not call cacheResponseContent or fetchResponsePayload inside the body helper
    expect(descSource).not.toContain('cacheResponseContent(');
    expect(descSource).not.toContain('fetchResponsePayload(');
    expect(descSource).not.toContain('chrome.devtools');
  });

  test('request body descriptor does not fetch — reads only requestPostData', () => {
    const reqDescStart = js.indexOf('function describeRequestBodyForComparison(');
    const reqDescEnd = js.indexOf('\n  }', reqDescStart) + 4;
    const reqDescSource = js.slice(reqDescStart, reqDescEnd);
    expect(reqDescSource).not.toContain('cacheResponseContent(');
    expect(reqDescSource).not.toContain('fetchResponsePayload(');
    expect(reqDescSource).not.toContain('chrome.devtools');
    // Must read requestPostData
    expect(reqDescSource).toContain('requestPostData');
  });

  test('comparison panel renders both request and response body sections', () => {
    const renderStart = js.indexOf('function renderComparisonPanel(');
    const renderEnd = js.indexOf('function showComparisonPanel(', renderStart);
    const renderSource = js.slice(renderStart, renderEnd);
    expect(renderSource).toContain('Request Bodies');
    expect(renderSource).toContain('Response Bodies');
    expect(renderSource).toContain('describeRequestBodyForComparison(');
    expect(renderSource).toContain('describeBodyForComparison(');
  });

  test('showComparisonPanel focuses close button via setTimeout after context menu closes', () => {
    const showStart = js.indexOf('function showComparisonPanel(');
    const showEnd = js.indexOf('function hideComparisonPanel(', showStart);
    const showSource = js.slice(showStart, showEnd);
    expect(showSource).toContain('setTimeout(');
    expect(showSource).toContain('.compare-close-btn');
    expect(showSource).toContain('.focus()');
  });

  test('comparison panel Escape key handler is installed in init', () => {
    const initStart = js.indexOf('function init()');
    const initEnd = js.indexOf('\n  document.addEventListener(', initStart);
    const initSource = js.slice(initStart, initEnd);
    expect(initSource).toContain("e.key === 'Escape'");
    expect(initSource).toContain('comparePanel');
    expect(initSource).toContain('hideComparisonPanel()');
  });

  test('close button restores focus to invoking row on click', () => {
    const renderStart = js.indexOf('function renderComparisonPanel(');
    const renderEnd = js.indexOf('function showComparisonPanel(', renderStart);
    const renderSource = js.slice(renderStart, renderEnd);
    expect(renderSource).toContain('comparisonInvokingRowId');
    expect(renderSource).toContain('focusRowOrGridFallback(invokingRowId);');
  });

  test('diffHeaders uses multimap to preserve duplicate header names', () => {
    const diffStart = js.indexOf('function diffHeaders(');
    const diffEnd = js.indexOf('function diffQueryParams(', diffStart);
    const diffSource = js.slice(diffStart, diffEnd);
    // Must use a multimap pattern (array of occurrences), not a plain Map first-occurrence
    expect(diffSource).toContain('makeMultimap');
    expect(diffSource).toContain('Math.max(listA.length, listB.length)');
  });

  test('compare-close-btn has explicit focus-visible style in CSS', () => {
    expect(css).toContain('.compare-close-btn:focus-visible');
  });
});

describe('search matches-only toggle contracts', () => {
  test('exposes a switch control in the search panel footer', () => {
    expect(html).toMatch(/id="searchMatchesOnlyToggle"[^>]*role="switch"/);
    expect(html).toContain('class="search-matches-only"');
    expect(css).toContain('.search-toggle-track');
    expect(css).toContain('.search-matches-only input:checked + .search-toggle-track');
    expect(css).toContain('.search-matches-only input:focus-visible + .search-toggle-track');
    // The switch sits directly after "+ Add keyword" so it is visible even in
    // narrow panels, and the footer wraps instead of clipping.
    expect(html).toMatch(/id="searchAddBtn"[^>]*>[^<]*<\/button>\s*<label class="search-matches-only"/);
    expect(css).toMatch(/\.search-panel-footer\{[^}]*flex-wrap:wrap/);
  });

  test('keeps capture-time search notices out of the top bar so buttons do not jitter', () => {
    expect(html).toContain('id="searchPanelNotice"');
    expect(css).toMatch(/\.search-panel-notice\{[^}]*overflow:hidden[^}]*text-overflow:ellipsis/);
    // The top-bar count must not carry the variable-width body-progress text.
    expect(js).not.toMatch(/searchCount\.textContent \+= ' · ' \+ unsearchedBodies/);
    expect(js).toContain("noticeParts.push(uiTextCount('payloadSearchCoverageTotal', unsearchedBodies))");
    expect(js).toContain('notice.title = text;');
    // The count box itself is fixed-width, so the trash/import/export icons
    // after it never move as match counts change during capture.
    expect(css).toMatch(/\.search-count\{[^}]*flex:0 0 70px[^}]*width:70px[^}]*overflow:hidden/);
  });

  test('renders and exports through the shared matches-only visibility planner', () => {
    expect(js).toContain('matchesOnly: false');
    // Both the table render and HAR export must consult the same planner so the
    // exported set is exactly what the list shows.
    const plannerCalls = js.match(/planVisibleSearchRows\(/g) || [];
    expect(plannerCalls.length).toBeGreaterThanOrEqual(3); // definition + render + export
    expect(js).toMatch(/function getExportRows\(\) \{[^}]*planVisibleSearchRows\(/s);
  });

  test('survives Clear undo like the other search settings', () => {
    expect(js).toContain('searchMatchesOnly: state.search.matchesOnly === true');
    expect(js).toContain('searchMatchesOnly: context.searchMatchesOnly === true');
    expect(js).toContain('state.search.matchesOnly = restorePlan.searchMatchesOnly;');
  });
});

describe('detail pane search contracts', () => {
  test('attaches the in-pane search bar to the Body and Raw views of both inspectors', () => {
    expect(js).toContain("attachPaneSearch(reqBodyPane, requestBodyPreview, { ...requestFullSearch, emptyContent: !requestBodyText });");
    expect(js).toContain('attachPaneSearch(reqRawPane, requestBodyPreview, requestFullSearch);');
    // The response Body pane hands its one toolbar the renderer picker too.
    expect(js).toContain('    attachPaneSearch(resBodyPane, text, {');
    expect(js).toContain('      viewToggle: bodyViewToggle,');
    expect(js).toContain('      emptyContent: !displayText,');
    expect(js).toContain('attachPaneSearch(resRawPane);');
    // A bar carrying the picker is a four-child bar, and it states so: the
    // shared 730px copy-label threshold was measured for three children, and
    // with the picker the labelled bar wraps to 870px of pane in Japanese —
    // past the 760px .details can reach — so the picker-bearing bar keeps its
    // own threshold above that band.
    expect(js).toContain("      bar.classList.add('pane-search-bar--with-view');");
    expect(css).toContain('@container (max-width: 940px){');
    expect(css).toContain('  .pane-search-bar--with-view .copy-btn .copy-btn-label{display:none}');
    expect(css).toContain("  .pane-search-bar--with-view .copy-btn::before{content:'\\29C9';font-size:12px;line-height:16px}");
    // Both thresholds are container widths in px, and a px width is a
    // measurement of one face: under a 22px face the labelled Body bar still
    // needed two rows at 960px of pane, which is where the 940px query paints
    // the labels back. The queries stay as the coarse floor and the bar is
    // measured on top of them, so the labels are withheld wherever they would
    // cost a row — at any face, in any language.
    expect(css).toContain('.pane-search-bar--icon-copy .copy-btn .copy-btn-label{display:none}');
    expect(css).toContain(".pane-search-bar--icon-copy .copy-btn::before{content:'\\29C9';font-size:12px;line-height:16px}");
    expect(js).toContain("    if (paneSearchBarWraps(bar)) bar.classList.add('pane-search-bar--icon-copy');");
    expect(js).toContain('    syncPaneSearchCopyLabels(bar);');
    expect(js).toContain('          syncPaneSearchCopyLabels(pane._paneSearchBar);');
    // Nothing in the measurement is a font-derived constant: it asks whether a
    // child starts at or below a previous child's bottom edge.
    expect(js).toContain('      if (bottom !== null && rect.top >= bottom - 0.5) return true;');
  });

  test('omits kv-pane search while keeping Query copy actions ahead of the grid', () => {
    for (const pane of ['reqHeadersPane', 'reqQueryPane', 'reqCookiesPane', 'resHeadersPane']) {
      expect(js).not.toContain('attachPaneSearch(' + pane);
    }
    expect(js).toContain('if (query.trim() && !compiledError && !emptyContent) {');
    expect(js).toContain('      addCopyActions(reqQueryPane, [');
    expect(js).toContain('    container.insertBefore(wrapper, container.firstChild);');
    expect(js).toContain('    syncScrollportBarInset(contentArea);');
  });

  test('every pane that owns a toolbar names itself from the dictionary', () => {
    // Without this the mapped key is only ever read through
    // uiText(PANE_SEARCH_LABEL_KEYS[paneId]), which the key-coverage sweep
    // cannot see: a typo there renders an empty pane name in every toolbar
    // placeholder, tooltip and copy confirmation of that pane.
    const block = js.match(/const PANE_SEARCH_LABEL_KEYS = \{([\s\S]*?)\n {2}\};/);
    expect(block).not.toBeNull();
    const mapped = Array.from(block[1].matchAll(/'([\w-]+)': '([A-Za-z][A-Za-z0-9]*)',/g));
    expect(mapped.map((entry) => entry[1])).toEqual([
      'req-body',
      'req-raw',
      'res-body',
      'res-raw',
    ]);
    for (const [, paneId, key] of mapped) {
      expect([paneId, js.includes('    ' + key + ': {\n')]).toEqual([paneId, true]);
    }
  });

  test('counts one hit per datum, and never counts the panel\'s own derived text', () => {
    // One reject list, three reasons, all the same shape of bug: a second copy
    // of text already on screen, or text the panel wrote rather than captured.
    expect(js).toContain(
      "            '.pane-search-bar,button,.json-tree-preview,.url-breakdown-full,.url-breakdown-decoded,.kv-nested,.jwt-chip,.jwt-details,.image-preview-caption,.response-preview-heading',",
    );
    // .kv-nested is generated from the raw parameter value in the same cell, so
    // 'utm_id' counted '1 / 2' with the second hit inside a closed disclosure.
    // .jwt-chip is 'JWT · expires in 2h 14m' — the panel's reading of a token,
    // searchable as if the response had sent those words; .jwt-details is the
    // rest of that reading, and .url-breakdown-decoded is the decoded copy of
    // a query the same row already shows verbatim. .image-preview-caption
    // joined them when the image stage moved into the searchable Body pane:
    // 'image/gif · 1 × 1 px · 42 B' is the panel's reading of the bytes, and
    // a search for 'gif' counted it beside the hex dump's own bytes. The
    // localized preview heading is UI, not content sent by the server.
    for (const derived of ['.url-breakdown-decoded', '.jwt-details', '.image-preview-caption', '.response-preview-heading']) {
      expect([derived, js.includes(derived + ',') || js.includes(derived + "'")]).toEqual([derived, true]);
    }
    expect(js).toContain("  const JWT_SEGMENT_CLASSES = [");
  });

  test('reveals Body hits hidden by a folded JSON string or clamped value', () => {
    expect(js).toContain(
      "    '.json-tree-str:not(.json-tree-str--expanded), .val-text.val--clamped';",
    );
    expect(js).toContain('    if (longString) setJsonTreeStringExpanded(longString, true);');
    expect(js).toContain('    unfoldPaneSearchTarget(mark.parentElement, pane);');
    expect(js).toContain("    const clamped = element.closest('.val--clamped');");
    // Lifting the Headers address clip belongs to the request-search step in
    // the details, not to the Body/Raw pane search's shared unfold.
    const unfold = js.slice(js.indexOf('  function unfoldPaneSearchTarget('), js.indexOf('  function expandPaneTruncations('));
    expect(unfold).not.toContain('url-breakdown-address');
  });

  test('renders hits through safe DOM APIs with theme-token styling', () => {
    // Hits are wrapped via createElement/textContent (never innerHTML).
    expect(js).toMatch(/mark\.className = 'pane-search-hit';\s*\n\s*mark\.textContent =/);
    expect(css).toContain('mark.pane-search-hit{background:color-mix(in srgb,var(--search-yellow) var(--hl-primary-pct),transparent)');
    expect(css).toContain('mark.pane-search-hit-current');
    // The bar is the pane's one toolbar: stuck to the top of the scrolling
    // pane, flush with its edges, with the copy actions adopted into it.
    expect(css).toMatch(/\.pane-search-bar\{[^}]*position:sticky[^}]*top:0/);
    expect(css).toMatch(/\.tab-pane\.pane-search-host\.active\{[^}]*flex-direction:column[^}]*min-height:100%/);
    expect(js).toContain('pane.insertBefore(bar, pane.firstChild);');
    expect(js).toContain("const copyActions = pane.querySelector(':scope > .copy-actions');");
    expect(js).toContain('if (copyActions) bar.appendChild(copyActions);');
    expect(css).toContain('.pane-search-bar .copy-actions{margin:0 0 0 auto;flex:0 1 auto}');
    // A 440px pane cannot hold search, Expand all, both nav buttons and both
    // copy buttons on one line under wide fallback fonts, so the bar wraps the
    // copy actions onto a second row rather than overflowing the pane.
    expect(css).toMatch(/\.pane-search-bar\{[^}]*flex-wrap:wrap/);
    expect(css).not.toMatch(/\.pane-search-bar \.copy-actions\{[^}]*flex-wrap:nowrap/);
  });

  test('bounds the hit count so huge bodies stay responsive', () => {
    expect(js).toContain('PANE_SEARCH_MAX_HITS = 1500');
    expect(js).toMatch(/marks\.length >= PANE_SEARCH_MAX_HITS/);
  });

  test('counts hits hidden in collapsed content and offers Expand all', () => {
    expect(js).toContain('function expandPaneTruncations(pane, bar)');
    expect(js).toContain(
      "count.textContent += uiTextFormat('paneSearchCollapsedSuffix', { count: collapsedHits });",
    );
    // One expand-everything owner per pane: where the JSON tree renders its
    // own controls they do the revealing and the toolbar adds no second button.
    expect(js).toContain('expandBtn.hidden = collapsedHits === 0 || treeOwnsExpansion;');
    expect(js).toContain("const treeOwnsExpansion = !!pane.querySelector('.json-tree-controls');");
    expect(js).toContain("expandBtn.addEventListener('click', expandEverything);");
    // Large payload previews stay bounded, and source matches are rendered as excerpts.
    expect(js).toContain('    attachPaneSearch(resBodyPane, text, {');
    expect(js).toContain("attachPaneSearch(reqBodyPane, requestBodyPreview, { ...requestFullSearch, emptyContent: !requestBodyText });");
    expect(js).toContain('    attachPaneSearch(body, preview, { ...fullSearch, emptyContent: !preview });');
    expect(js).toContain("fullResults.className = 'pane-search-full-results';");
    expect(css).toContain('.pane-search-expand');
  });

  test('decodes html bodies via the meta-declared charset when headers lack one', () => {
    expect(js).toContain('function extractHtmlMetaCharset(prefixText)');
    expect(js).toContain('function isHtmlLikeMime(mime)');
    // The sniff is gated on html-like mime types at every decode site.
    const gatedCalls = js.match(/isHtmlLikeMime\(/g) || [];
    expect(gatedCalls.length).toBeGreaterThanOrEqual(5); // definition + 3 live sites + SAZ
  });
});

describe('search options and preference persistence contracts', () => {
  test('exposes the three match-option buttons with pressed states', () => {
    for (const id of ['searchOptCaseBtn', 'searchOptWordBtn', 'searchOptRegexBtn']) {
      expect(html).toMatch(new RegExp(`id="${id}"[^>]*aria-pressed="false"`));
    }
    expect(css).toContain('.search-opt-btn[aria-pressed="true"]');
    expect(css).toContain('.search-keyword-input-error,.pane-search-input-error');
  });

  test('persists only boolean search preferences, never keyword text', () => {
    expect(js).toContain("const SEARCH_PREFS_KEY = 'networkPlus.searchPrefs';");
    expect(js).toContain('function normalizeSearchPrefs(raw)');
    // The saved shape is rebuilt from scope/options/matchesOnly exclusively.
    expect(js).toMatch(/function currentSearchPrefs\(\) \{\s*return \{\s*scope: \{ \.\.\.state\.search\.scope \},\s*options: \{ \.\.\.state\.search\.options \},\s*matchesOnly: state\.search\.matchesOnly === true,\s*\};/);
    expect(js).not.toMatch(/SEARCH_PREFS_KEY[^\n]*keywords/);
  });

  test('Ctrl+F prefers the focused Body/Raw pane or its selected tab', () => {
    expect(js).toContain("focused.closest('.tab-pane, .ws-messages-panel')");
    expect(js).toContain("focused.matches('.tab-btn[aria-selected=\"true\"]')");
    expect(js).toContain("document.getElementById(selectedTab.getAttribute('aria-controls'))");
    expect(js).toContain("typeof activePane._paneSearchOpen === 'function'");
    expect(js).toContain('openPaneSearch(pointerPane ? null : focused);');
  });

  test('Ctrl+F falls back to the pane last pressed only while focus names nothing', () => {
    expect(js).toContain("const pressedPane = target ? target.closest('.tab-pane, .ws-messages-panel') : null;");
    expect(js).toContain("lastPointerPane = pressedPane || (scrollport ? scrollport.querySelector(':scope > .tab-pane.active') : null);");
    expect(js).toContain('if (focusTarget !== input) returnFocus = focusTarget || null;');
    expect(js).toContain('lastPointerPane.getClientRects().length > 0 &&');
    expect(js).toContain('(!focused || focused === document.body || focused.contains(lastPointerPane))');
    expect(js).toContain('const activePane = focusedTarget || pointerPane;');
  });

  test('keeps pane search closed and unfocusable until the shortcut opens it', () => {
    expect(js).toContain("searchState = { open: false, query: '' };");
    expect(js).toContain("searchControls.className = 'pane-search-controls';");
    expect(js).toContain('searchControls.hidden = true;');
    expect(js).toContain("bar.className = 'pane-search-bar';");
    expect(css).toContain('.pane-search-controls[hidden]{display:none}');
    expect(js).toContain("closeBtn.title = uiText('paneSearchCloseTitle');");
    expect(js).toContain("uiTextFormat('paneSearchCloseLabel', { pane: paneLabel })");
  });

  test('clears pane search state when the selected request changes', () => {
    expect(js).toContain('function resetPaneSearchModes()');
    expect(js).toContain('if (row !== previousSelectedRow) resetPaneSearchModes();');
    expect(js).toContain('paneSearchStates.clear();');
    expect(js).toContain("searchState.query = '';");
    expect(js).toContain('clearPaneSearchHits(pane);');
  });
});

describe('devtools-session mirror contracts', () => {
  test('the toolbar offers a pop-out that opens this panel as a browser tab', () => {
    expect(html).toContain(
      '<button id="popoutBtn" title="Open Network+ in a browser tab; it mirrors this DevTools session (Ctrl/⌘+Shift+M)" data-i18n-title="titlePopoutBtn" aria-label="Open Network+ in a browser tab; it mirrors this DevTools session" data-i18n-aria-label="ariaPopoutBtn" aria-keyshortcuts="Control+Shift+M Meta+Shift+M" class="icon-btn" hidden>🪟</button>',
    );
    expect(js).toContain("window.open('panel.html?view=window&src=' + encodeURIComponent(String(inspectedTabId)))");
    // The button only appears where a DevTools session can host a mirror.
    expect(js).toContain('popoutBtn.hidden = false;');
  });

  test('the mirror tab drives capture remotely and reports its session state', () => {
    // Only the pop-out button itself is meaningless inside the tab; every
    // capture control stays visible and executes in the host over the port.
    expect(js).toContain('const popoutControl = $(\'#popoutBtn\');\n      if (popoutControl) popoutControl.hidden = true;');
    expect(js).toContain("pauseBtn: () => sendViewerCommand('pause-toggle', {}, 'Pause/resume'),");
    expect(js).toContain("clearBtn: () => sendViewerCommand('clear', {}, 'Clear'),");
    expect(js).toContain("undoClearBtn: () => sendViewerCommand('undo-clear', {}, 'Undo clear'),");
    expect(js).toContain("wsCaptureBtn: () => sendViewerCommand('stream-toggle', {}, 'Stream capture'),");
    expect(js).toContain('retentionSaveBtn: () =>');
    expect(js).toContain("viewerSession.sendImportFile(file.name, importBytes, reportImportResult, harSource?.token);");
    expect(js).toContain("mirrorViewerResendDispatch = (spec, epoch, done) => viewerSession.sendCommand('resend', { spec, epoch }, done);");
    // Same-element listeners fire in registration order, so remote control
    // must intercept at the document capture phase, ahead of any target
    // listener, and stop the event there.
    expect(js).toContain('viewerControlCommands[control.id]();');
    expect(js).toContain('event.stopPropagation();');
    // Host-side execution reuses the real controls so undo snapshots and
    // guards behave exactly like a local click, and every command answers.
    expect(js).toContain("done('Unknown mirror command: ' + name);");
    expect(js).toContain('streamCapture: mirrorStreamCaptureState(),');
    expect(js).toContain('undoAvailable: !!state.clearUndoSnapshot,');
    // The toolbar display rule would defeat the hidden attribute without this
    // guard, leaving "hidden" controls visible (caught by browser smoke).
    expect(css).toContain('.topbar button[hidden]{display:none}');
    expect(js).toContain("'Waiting for the DevTools session...'");
    expect(js).toContain("'Mirroring the DevTools session'");
    expect(js).toContain("'Mirroring the DevTools session (recording paused)'");
    expect(js).toContain("uiText('statusMirrorDisconnected')");
    // Opening the pop-out asks the background worker to tuck an undocked
    // DevTools window away; the worker reads no tab data and answers a
    // docked session with minimized: false.
    const backgroundJs = fs.readFileSync(path.join(root, 'background.js'), 'utf8');
    expect(js).toContain("mirrorRuntime.sendMessage({ type: 'networkplus-minimize-devtools' }, (response) => {");
    // The pop-out status reports the outcome either way; a silent no-op
    // never leaves the user guessing why DevTools did not move.
    expect(js).toContain('the DevTools window is minimized and keeps capturing');
    expect(js).toContain('DevTools stayed put — undock it into its own window');
    // The minimize outcome also rides the sync control payload, so the
    // mirror tab can explain the docked duplication itself: a one-time
    // dialog warns that closing DevTools stops capture and teaches the
    // single undock that makes future pop-outs tidy.
    expect(js).toContain('popoutDevtoolsMinimized = !!(response && response.minimized === true);');
    expect(js).toContain('devtoolsMinimized: popoutDevtoolsMinimized,');
    expect(js).toContain('if (control.devtoolsMinimized === false) maybeShowUndockHint();');
    expect(js).toContain("const UNDOCK_HINT_KEY = 'networkPlus.undockHint.v1';");
    expect(js).toContain("localStorage.getItem(UNDOCK_HINT_KEY) === '1'");
    expect(js).toContain("localStorage.setItem(UNDOCK_HINT_KEY, '1');");
    expect(html).toContain('<dialog id="undockHintDialog"');
    expect(html).toContain('Closing DevTools stops capture and freezes this tab.');
    expect(html).toContain('id="undockHintDontShowAgain"');
    expect(backgroundJs).toContain("message.type !== 'networkplus-minimize-devtools'");
    // windowTypes is ignored by getLastFocused (deprecated since Chrome 46)
    // and the fresh tab steals focus before the worker answers, so getAll
    // filters by type and focus only breaks ties between DevTools windows.
    expect(backgroundJs).toContain("chrome.windows.getAll({ windowTypes: ['devtools'] }");
    expect(backgroundJs).toContain('devtoolsWindows.find((candidate) => candidate.focused === true)');
    expect(backgroundJs).toContain("(devtoolsWindows.length === 1 ? devtoolsWindows[0] : null)");
    expect(backgroundJs).toContain("chrome.windows.update(target.id, { state: 'minimized' }");
    expect(backgroundJs).not.toMatch(/chrome\.tabs\./);
    const manifestJson = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
    expect(manifestJson.background).toEqual({ service_worker: 'background.js' });
    expect(manifestJson.action).toEqual({ default_title: 'Open Network+', default_popup: 'launcher.html' });
    expect(manifestJson.permissions).toEqual(['storage']);
    // The viewer never runs automatic body prefetch: bodies cross the port
    // only when a row asks, and a closed DevTools session must not turn the
    // queued prefetches into logged failures on the extension-errors page.
    expect(js).toContain(
      "if (getMirrorViewParams(window.location ? window.location.search : '').viewerMode) {\n      state.automaticResponsePrefetchScheduler = null;\n    }",
    );
    // Live-row commits must tolerate the absent scheduler instead of crashing.
    expect(js).toContain(
      'if (state.automaticResponsePrefetchScheduler) {\n      for (const row of liveRows) {\n        state.automaticResponsePrefetchScheduler.enqueue(row);\n      }\n    }',
    );
    // The disconnect message teaches the keep-capturing workaround instead
    // of leaving the viewer to discover why the stream stopped.
    expect(js).toContain(
      'To capture without interruption, keep DevTools open — undocked into its own window and minimized is fine.',
    );
  });

  test('the mirror link survives real life: reattach, timeouts, leaks, and disconnected controls', () => {
    // A mirror tab that outlived its DevTools session reattaches through a
    // bounded startup probe instead of stranding behind a duplicate tab.
    expect(js).toContain('let mirrorProbeAttemptsLeft = MIRROR_ADOPT_PROBE_ATTEMPTS;');
    expect(js).toContain("setStatus(uiText('statusMirrorTabReattached'));");
    expect(js).toContain("setStatus(uiText('statusMirrorTabAlreadyOpen'));");
    expect(js).toContain(
      "      en: 'An existing Network+ tab reattached and mirrors this DevTools session again.',",
    );
    expect(js).toContain(
      "      en: 'A Network+ tab is already mirroring this session; switch to it in the tab strip.',",
    );
    // An adopted tab that reloads gets fresh probe attempts.
    expect(js).toContain('mirrorProbeAttemptsLeft = MIRROR_ADOPT_PROBE_ATTEMPTS;\n            startMirrorReconnect();');
    // Commands time out instead of hanging their affordance, with a budget
    // for import decoding, parsing and rendering.
    expect(js).toContain('const MIRROR_COMMAND_TIMEOUT_MS = 30 * 1000;');
    expect(js).toContain('const MIRROR_IMPORT_RESULT_TIMEOUT_MS = 120 * 1000;');
    expect(js).toContain("'The DevTools session did not answer in time; the command may still have applied.'");
    // A disconnected viewer's accumulated import chunks are dropped, and a
    // transfer lying about its size is refused during accumulation.
    expect(js).toContain('hostSession.dropImportTransfers();');
    expect(js).toContain("'The transfer exceeded its declared size and was refused.'");
    // A disconnected remote resend reports inside the dialog instead of
    // throwing with the dialog stuck open.
    expect(js).toContain("showResendError(uiTextFormat('resendErrDispatch', { reason }));");
    // Theme and language changes propagate live between the panel and the
    // mirror tab over the shared extension storage.
    expect(js).toContain('chrome.storage.onChanged.addListener((changes, areaName) => {');
  });

  test('mirror transport stays inside the extension with no new permissions', () => {
    // The port name is namespaced and scoped per inspected tab; capture stays
    // in the DevTools session and bodies travel only on demand.
    expect(js).toContain("const MIRROR_PORT_PREFIX = 'networkplus-mirror:';");
    expect(js).toContain("mirrorRuntime.connect({ name: mirrorPortName })");
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
    expect(manifest.permissions).toEqual(['storage']);
  });

  test('the initiator column links into Sources only where DevTools exists', () => {
    expect(js).toContain('initiator && initiator.url && canOpenDevtoolsResource()');
  });
});

describe('navigation persistence contracts', () => {
  test('navigation marks unfetched bodies and never clears the table', () => {
    const navStart = js.indexOf('chrome.devtools.network.onNavigated.addListener');
    expect(navStart).toBeGreaterThan(-1);
    const navBlock = js.slice(navStart, js.indexOf("setStatus(uiText('statusCapturing'))", navStart));
    // The sweep must cover rows held by a pending clear-undo snapshot too:
    // they were detached from state.rows but keep their request objects, and
    // Undo would otherwise restore them into doomed body fetches.
    expect(navBlock).toContain('state.clearUndoSnapshot ? state.clearUndoSnapshot.rows : []');
    expect(navBlock).toContain('markUnfetchedRowsForNavigation(');
    expect(navBlock).toContain('pendingLiveRows.concat(state.rows, heldSnapshotRows)');
    expect(navBlock).toContain("'Page navigated; kept '");
    expect(navBlock).toContain("' response bodies were not retrieved in time.'");
    // DevTools forgets request ids on any URL change, pushState included;
    // bodies it still holds are read back. The HAR is read again after each
    // batch of bodies, so a same-URL request that started meanwhile drops
    // the body; Clear does not end the read-back of rows Undo can restore.
    expect(navBlock).toContain('if (navigatedBodyRows.length > 0) readBackNavigatedBodies(navigatedBodyRows, statusGeneration);');
    const planAt = navBlock.indexOf('const planned = planNavigatedBodyReads(rows, before?.[0]?.entries)');
    const bodyAt = navBlock.indexOf('readFromDevtools((done) => resourcesByUrl.get(row.url).getContent(done))');
    const afterAt = navBlock.indexOf('const after = await readFromDevtools((done) => network.getHAR(done));');
    const restoreAt = navBlock.indexOf('const restored = restoreNavigatedBodies(batch, bodies, after[0]?.entries);');
    expect(planAt).toBeGreaterThan(-1);
    expect(bodyAt).toBeGreaterThan(planAt);
    expect(afterAt).toBeGreaterThan(bodyAt);
    expect(restoreAt).toBeGreaterThan(afterAt);
    expect(navBlock).not.toContain('cutoff !== pendingCaptureCutoff');
    // Rows that can never be read back cost no DevTools call, which matters
    // for reads that fail one by one after the URL change.
    expect(navBlock).toContain('if (!rows.some(canReadBackNavigatedBody)) return;');
    expect(navBlock).toContain('readBackNavigatedBodies(rows, null);');
    // The status line counts bodies actually read back, and never replaces a
    // newer status.
    expect(navBlock).toContain('if (restored.length > 0 && statusGeneration === generation) {');
    expect(navBlock).toContain('reportNavigation(rows.length - restoredCount);');
    // The listener may mark bodies, but must never drop rows.
    for (const forbidden of [
      'removeRowsFromState(',
      'state.rows = [',
      'clearStoredRows(',
      'detachStoredRowsForClearUndo(',
    ]) {
      expect(navBlock).not.toContain(forbidden);
    }
    expect(js).toContain(
      "'The inspected page navigated away before this response body was retrieved.'",
    );
    // The mirror tab receives the same terminal reason instead of a generic
    // unavailable message.
    expect(js).toContain('row.responseContentReason');
  });
});

describe('export scope contracts', () => {
  test('CSV export is sanitized-only metadata riding the shared scope machinery', () => {
    expect(html).toMatch(/id="dataSafetyCsvBtn"[^>]*>Export sanitized CSV</);
    expect(js).toContain("$('#dataSafetyCsvBtn').addEventListener('click', () => {");
    expect(js).toContain('exportCsv(scope);');
    expect(js).toContain("'id,method,status,statusText,domain,type,operation,durationMs,sizeBytes,url'");
    // Sanitize-first: rows route through the clipboard sanitizer before any
    // CSV text exists, and no header or body fields join the line.
    expect(js).toMatch(
      /function buildCsvPayload[\s\S]{0,400}sanitizeClipboardRow\('markdown', row, '', \{ mode: 'sanitized' \}\)/,
    );
    const csvBlock = js.slice(js.indexOf('function formatRowsCsv'), js.indexOf('function buildCsvPayload'));
    expect(csvBlock).not.toMatch(/requestHeaders|responseHeaders|requestPostData|responseContent/);
  });

  test('the pop-out has a panel-scoped keyboard shortcut that no-ops without a session', () => {
    expect(html).toMatch(/id="popoutBtn"[^>]*aria-keyshortcuts="Control\+Shift\+M Meta\+Shift\+M"/);
    expect(html).toContain('Open the pop-out mirror tab (DevTools sessions only)');
    expect(js).toContain('function isPopoutShortcut(');
    expect(js).toContain('if (!popoutControl || popoutControl.hidden) return;');
  });

  test('row quick filters feed the same multiText rules the Filters popup edits', () => {
    // The pair is built for whichever column the pointer landed on, so any
    // column can be isolated or excluded in one click, not only the domain.
    expect(js).toContain("quickFilterText('menuFilterOnly', quickFilterTarget, shortValue),");
    expect(js).toContain("() => applyQuickFilter('contains'),");
    expect(js).toContain("quickFilterText('menuFilterOnly', quickFilterTarget, quickFilterTarget.value),");
    expect(js).toContain("quickFilterText('menuFilterExclude', quickFilterTarget, shortValue),");
    expect(js).toContain("() => applyQuickFilter('notcontains'),");
    expect(js).toContain("quickFilterText('menuFilterExclude', quickFilterTarget, quickFilterTarget.value),");
    // The rule carries the whole value; only the menu label is shortened, and
    // the tooltip keeps the full text so it stays inspectable before clicking.
    expect(js).toContain('applyColumnQuickFilterTo(quickFilterTarget.id, quickFilterTarget.value, op)');
    expect(js).toContain("const shortValue = shortenMenuValue(quickFilterTarget.value);");
    expect(js).toContain(
      "uiTextFormat(key, { column: menuColumnLabel(target.id, target.label), value });",
    );
    expect(js).toContain("if (title && title !== text) button.title = title;");
    // A query string is per-request state, so a rule built from one matches a
    // single request — the opposite of what excluding noise asks for.
    expect(js).toContain('const value = getQuickFilterValue(contextMenuRow, invokingColId);');
    expect(js).toContain("if (colId !== 'path' && colId !== 'url') return value;");
    // No single menu entry may stretch the menu across the viewport again.
    expect(css).toMatch(/\.context-menu\{[^}]*max-width:min\(420px,calc\(100vw - 16px\)\)/);
    expect(css).toMatch(/\.context-menu-item\{[^}]*text-overflow:ellipsis/);
    // "Only" replaces earlier inclusions so two picks never intersect to
    // zero rows; exclusions accumulate.
    expect(js).toContain("if (op === 'contains') conditions = conditions.filter((cond) => cond.op !== conditionOp);");
    expect(js).toContain("state.columnFilterRules[colId] = { mode: 'multiText', conditions };");
    // The context menu and the domain summary panel still delegate to one
    // writer, so both surfaces stay behaviorally identical.
    expect(js).toContain(
      "const applyDomainQuickFilterTo = (domain, op) => applyColumnQuickFilterTo('domain', domain, op);",
    );
    // The column is read off the clicked cell rather than counted by index,
    // which would break as soon as a column is hidden or reordered.
    expect(js).toContain('td.dataset.colId = c.id;');
    expect(js).toContain("const cell = event.target.closest('td[data-col-id]');");
    // A column with nothing to filter on falls back to the domain pair.
    expect(js).toContain('quickFilterColumn || (quickFilterDomain ?');
    expect(js).toContain('if (!invokingColId || isVisualOnlyColumn(invokingColId)) return null;');
  });

  test('full copy formats sit in the row menu, not behind a modal', () => {
    // The retired dialog picked the format and took the confirmation in one
    // modal. The picker is what people came for, so all eight formats it
    // offered are reachable straight from the menu.
    expect(js).toContain('const FULL_COPY_FORMATS = [');
    for (const action of ['summary', 'url', 'curl', 'fetch', 'powershell', 'markdown', 'rawRequest', 'requestBody']) {
      expect(js).toContain("['" + action + "', '");
    }
    expect(js).not.toContain('function requestFullRequestCopy');
    expect(js).not.toContain('showCopyFormat');
    expect(html).not.toContain('id="dataSafetyCopyFormat"');

    // Collapsed by default, so the menu keeps the height it had; the label
    // names what it hands out at the point of choosing rather than after.
    expect(js).toContain("fullCopyToggle.textContent = '▸ ' + fullCopyLabel;");
    expect(js).toContain("const fullCopyLabel = uiText('menuCopyFull');");
    expect(js).toContain("      en: 'Copy full (unsanitized)',");
    expect(js).toContain("fullCopyToggle.setAttribute('aria-expanded', 'false');");
    expect(js).toContain('fullCopyGroup.hidden = true;');
    expect(js).toContain('fullCopyGroup.hidden = !expanding;');
    // Expanding changes the menu's height, so it has to be re-clamped.
    expect(js).toContain('reclampOpenPopups();');
    // A collapsed item is not an arrow-key destination.
    expect(js).toContain("(element) => element.tabIndex !== -1 && !element.closest('[hidden]'),");
    // No display rule on the group, so the hidden attribute works unaided.
    expect(css).toMatch(/\.context-menu-submenu\{(?![^}]*display:)[^}]*\}/);

    // Full HAR export and the full body copies keep their confirmation.
    expect(js).toContain("title: uiTextFormat('copyFullTitle', { label }),");
    expect(js).toContain("onConfirm: () => exportHAR({ mode: 'full', confirmed: true, scope })");
  });

  test('a popup clamp never widens a popup past its own stylesheet cap', () => {
    // An inline style outranks the sheet, so writing the viewport width here
    // unconditionally undid the context menu's 420px bound every time it
    // opened — the CSS cap only looked like it was working.
    expect(js).toContain('const styleMaxWidth = parseFloat(window.getComputedStyle(popup).maxWidth);');
    expect(js).toContain(
      "Math.min(position.maxWidth, Number.isFinite(styleMaxWidth) ? styleMaxWidth : Infinity) + 'px';",
    );
  });

  test('the domain summary panel lives outside the pinned toolbar and tbody', () => {
    // The toolbar's button set, tab order, and fit breakpoints are pinned by
    // the responsive journeys, so the toggle lives in the Columns menu; the
    // panel itself sits above the whole workbench, outside #content and
    // #tbody, keeping every flat-grid invariant untouched.
    expect(js).toContain("const DOMAIN_SUMMARY_KEY = 'networkPlus.domainSummary.v1';");
    expect(js).toContain("contentElement.insertAdjacentElement('beforebegin', domainSummaryPanel);");
    expect(js).toContain("domainToggle.id = 'domainSummaryToggle';");
    expect(js).toContain('localStorage.removeItem(DOMAIN_SUMMARY_KEY);');
    expect(html).not.toContain('id="domainSummary"');
    expect(html).toMatch(/id="analysisDomainsBtn"[^>]*aria-controls="domainSummary"/);
    // The flex display rule must not defeat the hidden attribute (the
    // toolbar once shipped exactly that bug).
    expect(css).toContain('#domainSummary[hidden]{display:none}');
    // The refresh hook rides updateTableSummary, which every full render and
    // both incremental-append exits already call — the streaming fast path
    // needs no edits and never re-enters eligibility logic for the panel.
    const summaryStart = js.indexOf('function updateTableSummary(');
    const summaryBlock = js.slice(summaryStart, js.indexOf('\n  function ', summaryStart + 1));
    expect(summaryBlock).toContain('if (state.syncDomainSummary) state.syncDomainSummary();');
    // The panel block builds DOM without innerHTML. init() is the last
    // top-level function in the file, so the slice ends at an explicit
    // literal marker instead of the usual next-function idiom.
    const panelStart = js.indexOf('const domainSummaryPanel = document.createElement');
    const panelEnd = js.indexOf('// [U6] Roving row focus', panelStart);
    expect(panelStart).toBeGreaterThan(-1);
    expect(panelEnd).toBeGreaterThan(panelStart);
    const panelBlock = js.slice(panelStart, panelEnd);
    expect(panelBlock).not.toContain('innerHTML');
    expect(panelBlock).toContain('state.syncDomainSummary = renderDomainSummary;');
    expect(panelBlock).toContain("state.requestHostFacet = active ? '' : entry.domain;");
    // The no-host bucket is informational only: an empty-value condition
    // would be silently skipped by the filter engine.
    expect(panelBlock).toContain("if (entry.domain === '')");
    // A click on a domain that already spans every filtered row changes no
    // aggregate, so the rebuild-skip signature carries the pressed state.
    expect(panelBlock).toContain('JSON.stringify([activeLanguage, activeHost, state.sampleCaptureActive, summary]);');
  });

  test('the configurable header column rides the shared column pipeline', () => {
    expect(js).toContain("{ id: 'customHeader', label: 'Header', width: 160, visible: false },");
    expect(js).toContain("const CUSTOM_HEADER_COLUMN_KEY = 'networkPlus.customHeaderColumn.v1';");
    // Filtering, sorting, and cell rendering all resolve through one lookup
    // with response-header precedence.
    expect(js).toContain("if (colId === 'customHeader') return getRowHeaderColumnValue(row);");
    expect(js).toContain("if (c.id === 'customHeader') v = getRowHeaderColumnValue(row);");
    // The Columns menu hosts the binding UI; applying a name reveals the
    // column so the setting is never invisible.
    expect(js).toContain("headerInput.id = 'customHeaderNameInput';");
    expect(js).toContain('saveCustomHeaderColumnName(headerInput.value);');
    expect(js).toContain('if (column && customHeaderColumnName && !column.visible) {');
  });

  test('a pasted cURL command fills the resend dialog and fails closed on the unknown', () => {
    expect(html).toMatch(/id="resendCurlInput"/);
    expect(html).toMatch(/id="resendCurlFillBtn"[^>]*>Fill fields from cURL</);
    expect(js).toContain('const parsed = parseCurlCommand(resendCurlInput.value);');
    expect(js).toContain("showResendError(uiTextFormat('resendErrCurl', { error: parsed.error }));");
    expect(js).toContain("return { ok: false, error: 'the cURL flag ' + token + ' is not supported here' };");
    // The parser is pure string work: no network, DOM, or storage access.
    const parserBlock = js.slice(
      js.indexOf('function tokenizeShellCommand'),
      js.indexOf('function requestResendPermission'),
    );
    expect(parserBlock.length).toBeGreaterThan(0);
    expect(parserBlock).not.toMatch(/fetch\s*\(|XMLHttpRequest|document\.|localStorage|chrome\./);
  });

  test('the export dialog offers a selected-rows scope only when a selection exists', () => {
    expect(html).toContain('<fieldset id="dataSafetyScope" class="data-safety-scope" hidden>');
    expect(html).toContain(
      '<label><input type="radio" name="dataSafetyScopeChoice" id="dataSafetyScopeDisplayed" value="displayed" checked> <span><span data-i18n="dataSafetyScopeDisplayed">All displayed requests</span> (<span id="dataSafetyScopeDisplayedCount">0</span>)</span></label>',
    );
    expect(html).toContain(
      '<label><input type="radio" name="dataSafetyScopeChoice" id="dataSafetyScopeSelected" value="selected"> <span><span data-i18n="dataSafetyScopeSelected">Selected requests only</span> (<span id="dataSafetyScopeSelectedCount">0</span>)</span></label>',
    );
    expect(js).toContain('scope.hidden = selectedCount === 0;');
    // Displayed rows are re-checked on every open so a leftover selection
    // never silently narrows an export.
    expect(js).toContain("$('#dataSafetyScopeDisplayed').checked = true;");
    expect(css).toContain('.data-safety-scope[hidden]{display:none}');
  });

  test('both export modes honor the captured scope and the empty-selection guard', () => {
    expect(js).toContain("exportHAR({ mode: 'sanitized', scope });");
    expect(js).toContain("onConfirm: () => exportHAR({ mode: 'full', confirmed: true, scope }),");
    expect(js).toContain("setStatus(uiText('statusNoSelectedRequestsToExport'));");
    expect(js).toContain("      en: 'No selected requests to export.',");
    expect(js).toContain("(exportScope === 'selected' ? getSelectedExportRows() : getExportRows()).slice()");
  });
});

describe('method badge contracts', () => {
  const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'ws', 'sse'];

  test('every method badge pair meets WCAG AA in every theme state', () => {
    const overlay = (background, tint) => {
      const match = tint.match(/^rgba\((\d+),(\d+),(\d+),([\d.]+)\)$/);
      expect(match).not.toBeNull();
      const base = hexToRgb(background);
      const alpha = Number(match[4]);
      const rgb = base.map((channel, index) =>
        Math.round(Number(match[index + 1]) * alpha + channel * (1 - alpha)),
      );
      return '#' + rgb.map((channel) => channel.toString(16).padStart(2, '0')).join('');
    };
    for (const [name, theme] of [
      ['light', light],
      ['systemDark', systemDark],
      ['forcedDark', forcedDark],
      ['forcedLight', forcedLight],
    ]) {
      for (const method of METHODS) {
        const effectiveMethod = method === 'head' ? 'get' : method === 'ws' ? 'sse' : method;
        const fg = theme['method-' + effectiveMethod + '-fg'];
        expect(fg).toBeDefined();
        // Unfilled method text sits on the grid, a zebra row, or a selected
        // row. Check the darkest blend in all four theme states.
        for (const bg of [theme.bg, overlay(theme.bg, theme.stripe), overlay(theme.bg, theme.selected)]) {
          const ratio = contrastRatio(fg, bg);
          if (ratio < 4.5) {
            throw new Error(name + ' method-' + method + ' text contrast ' + ratio.toFixed(2) + ' < 4.5');
          }
        }
      }
    }
  });

  test('method labels use semantic text without filled pills; unknown methods stay plain', () => {
    for (const method of ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS', 'HEAD', 'WS', 'SSE']) {
      const lower = method === 'HEAD' ? 'get' : method === 'WS' ? 'sse' : method.toLowerCase();
      expect(css).toContain(
        '.grid tbody tr.method-' +
          method +
          ' .method-badge{color:var(--method-' +
          lower +
          '-fg)}',
      );
    }
    expect(css).toContain('.method-badge{display:inline-block;text-align:left;padding:1px 0;');
    expect(css).not.toMatch(/\.grid tbody tr\.method-[A-Z]+ \.method-badge\{[^}]*background:/);
    expect(js).toContain("contentHost.className = 'method-badge';");
  });
});

describe('responses served without the network', () => {
  const dictionaryStart = js.indexOf('const UI_TEXT = {');
  const dictionary = js.slice(dictionaryStart, js.indexOf('\n  };', dictionaryStart));
  const entry = (key) => {
    const match = dictionary.match(new RegExp('^ {4}' + key + ": \\{\\n {6}en: '([^']*)',\\n {6}ja: '([^']*)',\\n {4}\\},", 'm'));
    expect(match).not.toBeNull();
    return { en: match[1], ja: match[2] };
  };

  test('the Size cell shows a short translated tag with a translated tooltip', () => {
    expect(js).toContain("} else if (c.id === 'size' && normalizeServedFrom(row.servedFrom)) {");
    expect(js).toContain("tag.className = 'served-from-tag';");
    expect(js).toContain("tag.setAttribute('data-i18n', keys.tag);");
    expect(js).toContain("td.setAttribute('data-i18n-title', keys.title);");
    // The tag must fit the 72px Size column; the label and tooltip spell it out.
    for (const source of ['Memory', 'Disk', 'ServiceWorker']) {
      for (const text of Object.values(entry('sizeServedFrom' + source + 'Tag'))) expect(text.length).toBeLessThanOrEqual(6);
      expect(entry('sizeServedFrom' + source).en).toMatch(/cache|service worker/);
      expect(entry('sizeServedFrom' + source + 'Title').ja).toMatch(/。$/);
    }
    expect(css).toContain('.served-from-tag{display:inline-block;max-width:100%;box-sizing:border-box;overflow:hidden;');
    expect(css).not.toMatch(/\.served-from-tag\{[^}]*background/);
  });

  test('the details summary names the source and the status bar counts only transferred bytes', () => {
    expect(js).toContain("addItem(uiText(keys.label), 'details-summary-served-from', uiText(keys.title));");
    expect(js).toContain('state.visibleBytes += rowsToShow.reduce((total, row) => total + getTransferredBytes(row), 0);');
    expect(js).toContain('const visibleBytes = rows.reduce((total, row) => total + getTransferredBytes(row), 0);');
    expect(js).toContain('for (const row of state.selectedRows) selectedBytes += getTransferredBytes(row);');
    expect(js).not.toContain('total + (row.size || 0)');
    // Evicting a row takes back only what it added to the total.
    expect(js).toContain('(total, row) => total + (evictedSet.has(row) ? getTransferredBytes(row) : 0),');
    expect(js).toContain("{ name: 'Size',     valueA: formatRowSizeText(rowA), valueB: formatRowSizeText(rowB),");
  });
});

describe('stream capture contracts (WebSocket + SSE)', () => {
  test('WS conversations round-trip through HAR with honest losses and sanitized omission', () => {
    expect(js).toContain('function recordWsFrame(row, frame) {');
    expect(js).toContain('frames: r._wsFrames.map(toHarWebSocketMessage),');
    expect(js).toContain('entry._webSocketMessages = webSocket.frames;');
    // Chrome-shaped output: epoch seconds, opcode 1 text, opcode 2 binary
    // without data, fidelity losses declared on the entry.
    expect(js).toContain('time: Number.isFinite(frame.time) ? frame.time / 1000 : 0,');
    expect(js).toContain("if (!frame.binary) message.data = String(frame.data ?? '').slice(0, WS_FRAME_PREVIEW_CHARS);");
    expect(js).toContain('binaryFramesWithoutPayload: webSocket.binaryFramesWithoutPayload,');
    // SSE rows never get the WebSocket-entry key.
    expect(js).toContain("const hasStructuredFrame = isFrame && row.method !== 'SSE';");
    // Sanitized output stays allowlist-built and marks the omission.
    expect(js).toContain('Number.isSafeInteger(webSocketFramesOmitted) && webSocketFramesOmitted > 0');
    expect(js).toContain('webSocketFramesOmitted: webSocket.count');
  });

  test('WebSocket capture defaults on in live DevTools while SSE remains a separate opt-in', () => {
    expect(html).toContain('id="wsCaptureBtn"');
    expect(html).toContain('Record WebSocket messages in the inspected tab while live recording is running');
    expect(html).toMatch(/id="wsReloadBtn"[^>]*hidden/);
    expect(html).toMatch(/id="wsMessagesReloadBtn"[^>]*hidden/);
    expect(html).toMatch(/id="wsCaptureBtn"[^>]*aria-pressed="false"[^>]*hidden/);
    expect(html).toContain('>WebSocket capture: Off</button>');
    expect(html).toMatch(/id="sseCaptureSettings"[^>]*hidden/);
    expect(js).toContain("preference === 'on' || (preference === undefined && nativeWebSockets)");
    expect(js).toContain("chrome.storage.local.set({ [WS_CAPTURE_KEY]: enabled ? 'on' : 'off' }");
    expect(css).toContain('.ws-capture-btn[aria-pressed="true"]{');
    expect(js).toContain(
      "wsCaptureBtn.textContent = uiText(streamCapture.enabled ? 'wsCaptureOn' : 'wsCaptureOff');",
    );
    // The sentence still has a home, and a language switch repaints the label
    // the toggle writes for itself.
    expect(js).toContain("      en: 'WebSocket capture: On',");
    expect(js).toContain("      en: 'WebSocket capture: Off',");
    expect(js).toContain('    if (refreshStreamCaptureLabel) refreshStreamCaptureLabel();');
    expect(js).toContain("nativeWebSockets ? 'statusStreamCaptureNativeOn' : 'statusStreamCaptureOn'");
    expect(js).toContain("setStatus(uiText('statusStreamCaptureOff'));");
    expect(js).toContain("      en: 'WebSocket capture is off. Recorded messages stay in the table.',");
  });

  test('uses the existing HAR poll and finish event, with the page wrapper as a fallback', () => {
    expect(js).toContain('chrome.devtools.inspectedWindow.eval.bind(chrome.devtools.inspectedWindow)');
    expect(js).toContain('const injectWsWrapper = () => inspectedEval(buildWsWrapperSource(allowWsFullCapture(), fullFrameCaptureKey), () => {});');
    expect(js).toContain('readNativeWebSocketSnapshot(log?.entries);');
    expect(js).toContain('if (finishNativeWebSocket(request)) return;');
    expect(js).toContain('inspectedEval(buildSseWrapperSource(), () => {});');
    expect(js).toContain("const wsDrain = buildStreamDrainSource('__networkPlusWS__');");
    expect(js).toContain("const sseDrain = buildStreamDrainSource('__networkPlusSSE__');");
    expect(js).toContain('if (streamCapture.enabled && !nativeWebSockets) injectWsWrapper();');
    expect(js).toContain('if (streamCapture.sseEnabled) inspectedEval(buildSseWrapperSource(), () => {});');
    // Streams a page opens while loading need the wrapper before its scripts
    // run; the SSE reload keeps the user's WebSocket choice.
    expect(js).toContain('if (streamCapture.sseEnabled) scripts.push(buildSseWrapperSource());');
    expect(js).toContain("if (scripts.length > 0) inspectedPage.reload({ injectedScript: scripts.join(';\\n') });");
    expect(js).toContain("if (!streamCapture.enabled && options?.sseOnly !== true) wsCaptureBtn.click();");
    expect(js).toContain("if (!$('#sseReloadActions').hidden) reloadWsCapture({ sseOnly: true });");
    expect(js).toContain("done(reloadWsCapture({ sseOnly: args?.sseOnly === true }) ? '' : uiText('statusStreamCaptureReloadFailed'));");
    expect(html).toMatch(/id="sseReloadActions"[^>]*hidden/);
    expect(html).toContain('id="sseCaptureToggle" type="checkbox" aria-describedby="sseCaptureHelp"');
    // Fetch-read streams say so in the initiator column.
    expect(js).toContain("? { text: event.transport === 'fetch' ? 'fetch' : 'EventSource', typeLabel: 'SSE' }");
    // Recording discipline matches live capture: paused and sample sessions
    // drop drained events instead of recording them.
    expect(js).toContain('if (state.paused || state.sampleCaptureActive) return;');
    // First-batch frames arrive while the row still sits in the live-flush
    // queue; queued rows must count as alive or the connection goes silent.
    expect(js).toContain('(!state.activeRows.has(row) && !pendingSet.has(row))');
  });

  test('the SSE wrapper observes without altering and reuses the ws event dialect', () => {
    // Named events are seen only once the page listens for them; the wrapped
    // addEventListener records the type and always forwards to the native.
    expect(js).toContain('source.addEventListener = function (type, listener, options) {');
    expect(js).toContain('return nativeAdd(type, listener, options);');
    expect(js).toContain("record({ kind: 'ws-open-attempt', socketId, url: source.url, protocols: '' });");
    expect(js).toContain('Wrapped.prototype = Native.prototype;');
    expect(js).toContain("window.EventSource = Wrapped;");
    // SSE close carries no code, so the shared line formatter renders a bare close.
    expect(js).toContain("if (event.code == null) return '— ' + stamp + ' closed';");
  });
});

describe('markdown copy and HAR websocket import contracts', () => {
  test('markdown copy is offered sanitized in the menu and as a full format', () => {
    expect(js).toContain("['markdown', 'menuCopySanitizedMarkdown', 'statusCopiedSanitizedMarkdown'],");
    expect(js).toContain("uiTextFormat('menuCopySanitizedTable', { count: targetRows.length })");
    expect(js).toContain("      en: 'Copy sanitized Markdown table ({count} rows)',");
    expect(js).toContain("if (action === 'markdown') return formatRowMarkdown(targetRow);");
    expect(js).toContain("action === 'markdown' || REQUEST_CLIPBOARD_ACTIONS.has(action)");
    // The full variant moved out of the retired dialog's <select> and into the
    // row menu's collapsed full-copy group, keeping every format it offered.
    expect(js).toContain("['markdown', 'Markdown', 'menuCopyFullMarkdown'],");
    expect(html).not.toContain('id="dataSafetyCopyFormat"');
  });

  test('HAR imports thread _webSocketMessages through the shared frame pipeline', () => {
    expect(js).toContain('applyHarWebSocketMessages(row, rawEntry._webSocketMessages);');
    expect(js).toContain('const HAR_WS_MESSAGE_IMPORT_LIMIT = 1000;');
  });
});

describe('edit-and-resend contracts', () => {
  test('the resend dialog states the page-context boundary and the managed-header limit', () => {
    expect(html).toContain('<dialog id="resendDialog"');
    expect(html).toContain('to the same origin as the inspected page');
    expect(html).toContain(
      'Browser-managed headers (Host, Cookie, Content-Length, Origin, Referer, and the Sec-* and Proxy-* families) are set by the browser and cannot be overridden here.',
    );
    for (const id of ['resendMethod', 'resendUrl', 'resendHeaders', 'resendBody', 'resendCredentials', 'resendSendBtn']) {
      expect(html).toContain('id="' + id + '"');
    }
    expect(html).toContain('<p id="resendError" class="resend-error" role="alert" hidden></p>');
    expect(css).toContain('.resend-error[hidden]{display:none}');
  });

  test('resend is limited to an isolated inspected document', () => {
    expect(js).not.toContain('buildResendEvalSource');
    expect(js).toContain("world: 'ISOLATED'");
    expect(js).toContain('documentIds: [probe.documentId]');
    expect(js).toContain("mode: 'same-origin'");
    expect(js).toContain("redirect: 'error'");
    expect(js).toContain('if (resendActions && canResendRow(contextMenuRow)) {');
    expect(js).toContain("createRowMenuButton(uiText('menuResendUnchanged'), () => {");
    expect(js).toContain("createRowMenuButton(uiText('menuResendEdit'), () => {");
    expect(js).toContain("      en: 'Resend unchanged',");
    expect(js).toContain("      en: 'Edit and resend...',");
    expect(js).toContain('const response = await fetch(url.href, init);');
    expect(js).toContain("row.method !== 'WS'");
  });
});

describe('jwt decode display contracts', () => {
  test('JWT sections decode into both header panes and disclaim verification', () => {
    // The disclaimer moved into the dictionary when the disclosure was filed
    // under the Authorization row: an English paragraph directly beneath a
    // translated chip read as another product's text.
    expect(js).toContain(
      "    jwtDisplayNote: {\n      en: 'Decoded locally for display; the signature is not verified.',\n" +
        "      ja: '表示のためにローカルでデコードしています。署名は検証していません。',\n    },",
    );
    expect(js).toContain(
      "        uiText('jwtDisplayNote') + (finding.decoded.signaturePresent ? '' : uiText('jwtNoSignature'));",
    );
    expect(js).not.toContain('JWT_DISPLAY_NOTE');
    // The decoded section is filed under the header row that carries the
    // token, not below the whole grid, in both header panes.
    expect(js).toContain('const requestJwtSubRows = createHeaderJwtSubRows(row.requestHeaders);');
    expect(js).toContain('const responseJwtSubRows = createHeaderJwtSubRows(row.responseHeaders);');
    expect(js).toContain('subRow: requestJwtSubRows.get(h),');
    expect(js).toContain('subRow: responseJwtSubRows.get(h),');
    // A sub-row spans both columns and is appended after the pair, so a value
    // cell is still the key's next element sibling.
    expect(css).toContain('.kv > .kv-subrow{grid-column:1 / -1;padding:0 0 4px}');
    expect(css).toContain('.jwt-details summary.jwt-expired{color:var(--status-5xx-text)}');
    // Display only: the decoder never feeds the clipboard/export pipeline.
    expect(js).not.toContain('decodeJwt(sanitize');
    expect(js).toContain('const JWT_MAX_TOKEN_CHARS = 8192;');
  });

  test('a header value paints its token in three tinted segments and an expiry chip', () => {
    expect(js).toContain(
      "const JWT_SEGMENT_CLASSES = ['jwt-seg jwt-seg--header', 'jwt-seg jwt-seg--payload', 'jwt-seg jwt-seg--signature'];",
    );
    // Every theme block defines the two syntax tints and the muted text the
    // three segments take, so the structure reads in light and dark alike.
    // The tints, and a non-colour cue beside each of them: the three measured
    // 1.09, 1.25 and 1.14 against each other in dark and 1.20, 1.07 and 1.12 in
    // light, so hue was carrying the whole structure on its own.
    expect(css).toContain('.kv .jwt-seg--header{color:var(--syn-key);font-weight:700}');
    expect(css).toContain('.kv .jwt-seg--payload{color:var(--syn-str);font-weight:400}');
    expect(css).toContain(
      '.kv .jwt-seg--signature{color:var(--text-muted);font-weight:400;text-decoration:underline dotted;text-underline-offset:2px}',
    );
    expect(css).toContain('.kv .jwt-chip--expired{border-color:var(--status-5xx-text);color:var(--status-5xx-text)}');
    // The chip is derived text beside the value, so a drag across the row
    // carries the value and not the chip; and it wraps rather than forcing the
    // cell into a horizontal overflow on a wide fallback font.
    expect(css).toMatch(/\.kv \.jwt-chip\{[^}]*max-width:100%[^}]*\}/);
    expect(css).toMatch(/\.kv \.jwt-chip\{[^}]*user-select:none[^}]*\}/);
    expect(css).not.toMatch(/\.kv \.jwt-chip\{[^}]*white-space:nowrap[^}]*\}/);
    // Both header panes paint the chip and the JWT-aware break opportunities.
    expect(js).toContain('appendText: appendJwtAwareText,');
    expect(js).toContain('chip: createJwtExpiryChip(h.value),');
  });

  test('a row copies through the sanitizer its pane already uses, not through a name heuristic', () => {
    // The gate is the sanitizer each pane's "Copy sanitized" already uses, so
    // the row copy is never less redacted than it: an allowlist for a header
    // row, an unconditional mask for a cookie or query row.
    expect(js).toContain("  const KV_COPY_KINDS = new Set(['header', 'cookie', 'query', 'plain']);");
    expect(js).toContain('  function planKvCopyValue(kind, name, value) {');
    expect(js).toContain("    const gate = KV_COPY_KINDS.has(kind) ? kind : 'cookie';");
    expect(js).toContain("    if (gate === 'plain') return { masked: false, text };");
    expect(js).toContain("    if (gate === 'header') sanitized = sanitizeHeaders([item]).value[0].value;");
    expect(js).toContain("    else if (gate === 'query') sanitized = sanitizeNamedValues([item]).value[0].value;");
    expect(js).toContain('    else sanitized = sanitizeCookies([item]).value[0].value;');
    expect(js).toContain('    return { masked: sanitized !== text, text: sanitized };');
    // isSensitiveKey is a denylist over a display key and decides nothing here.
    expect(js).not.toContain('if (!isSensitiveKey(name)) return { masked: false, text };');
    expect(js).toContain(
      "      writeClipboardPayload(plan.text, uiText(plan.masked ? 'statusCopiedValueMasked' : 'statusCopiedValue'));",
    );
    // The control has a grid track of its own, so no line of the value can run
    // underneath it: absolutely positioned inside the cell, it painted over the
    // tail of the value's first line — the characters about to be copied.
    expect(css).toContain('.kv{display:grid;grid-template-columns:minmax(104px,32%) minmax(0,1fr) auto;gap:0;font-size:13px}');
    expect(css).toContain('.kv > .val{grid-column:2}');
    expect(css).toContain('.kv > .kv-copy-btn{grid-column:3}');
    expect(css).not.toMatch(/\.kv > \.kv-copy-btn\{[^}]*position:absolute[^}]*\}/);
    // And it is still revealed rather than inserted, and unselectable, so no
    // row moves and a drag across a token never carries the word "Copy".
    expect(css).toMatch(/\.kv > \.kv-copy-btn\{[^}]*opacity:0[^}]*\}/);
    expect(css).toMatch(/\.kv > \.kv-copy-btn\{[^}]*user-select:none[^}]*\}/);
    expect(css).toContain(
      // :focus-within rather than :focus on the control itself — a button has
      // no focusable descendants, so the two mean the same thing here, and
      // :focus is the one Chrome stops matching while the document is not the
      // focused one, which is every real-browser regression run.
      '.kv > .key:hover + .val + .kv-copy-btn,.kv > .val:hover + .kv-copy-btn,.kv > .kv-copy-btn:hover,.kv > .kv-copy-btn:focus-within{opacity:1;pointer-events:auto}',
    );
    // The stacked layout under 360px keeps the control beside the value rather
    // than dropping it to a line of its own, so it costs no extra height.
    expect(css).toContain('@container (max-width:360px){');
    expect(css).toContain('  .kv{grid-template-columns:minmax(0,1fr) auto;gap:0}');
    expect(css).toContain('  .kv > .kv-copy-btn{grid-column:2}');
    // The row-end control writes one sanitized value and offers no unsanitized
    // path of its own. Each full clipboard action goes through the existing
    // confirmation, including the alternate response preview renderer.
    expect(js).toContain("    button.textContent = uiText('kvCopyValue');");
    expect((js.match(/uiText\('paneCopyFull'\)/g) || []).length).toBe(6);
    expect((js.match(/requestFullClipboardAction\(/g) || []).length).toBe(7);
  });

  test('the row-end copies are one tab stop per grid, not one per row', () => {
    // Fifteen cookie rows cost fifteen Tab presses before this. The grid keeps
    // exactly one control in the tab order and the arrows move between them,
    // so every control stays reachable and the pane's stop count is unchanged.
    expect(js).toContain('  function armKvCopyRoving(grid, buttons) {');
    expect(js).toContain('    armKvCopyRoving(grid, copyButtons);');
    expect(js).toContain('      for (const button of buttons) button.tabIndex = button === target ? 0 : -1;');
    expect(js).toContain('    rove(buttons[0]);');
    expect(js).toContain("      if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = current + 1;");
    expect(js).toContain("      else if (event.key === 'Home') next = 0;");
    // Never a tabindex of -1 on every one of them: that would take the control
    // out of the keyboard's reach entirely rather than out of the tab sequence.
    expect(js).not.toContain('copyButton.tabIndex = -1;');
  });

  test('every kv grid declares what its rows are, and no grid infers it from a label', () => {
    // The gate reads the grid's declaration and the captured name, never the
    // rendered key: 'Set-Cookie #1' is a label with a counter in it.
    expect(js).toContain('  function createKvGrid(items, kind) {');
    expect(js).toContain('      const copyName = item.copyName != null ? String(item.copyName) : keyName;');
    expect(js).toContain('        const copyButton = createKvCopyButton(kind, keyName, copyName, copyValue);');
    expect(js).toContain('        grid.appendChild(copyButton);');
    // Eight grids, eight declarations: two stated inline, six as the second
    // argument on its own line. A grid added without one falls through to the
    // cookie gate, so a missed declaration over-redacts, never leaks.
    // Eight, not eleven: the Timing pane is a .timing-table now and both
    // Cookies panes are .cookie-tables, and all three build the same copy
    // control directly while still declaring their own gate.
    expect(js.match(/createKvGrid\(/g)).toHaveLength(8);
    expect(js.match(/^ {10}'header',$/gm)).toHaveLength(2);
    expect(js.match(/^ {10}'query',$/gm)).toHaveLength(1);
    expect(js.match(/^ {8}'query',$/gm)).toHaveLength(1);
    expect(js.match(/^ {6}'plain',$/gm)).toHaveLength(1);
    expect(js.match(/createKvGrid\([A-Za-z]+, 'plain'\)/g)).toHaveLength(2);
    expect(js).toContain("      if (timeItems.length > 0) details.appendChild(createKvGrid(timeItems, 'plain'));");
    expect(js).toContain("    if (resInfoItems.length > 0) resHeadersPane.appendChild(createKvGrid(resInfoItems, 'plain'));");
    // The Timing pane states the same gate on its own rows.
    expect(js).toContain("      const copyButton = createKvCopyButton('plain', spec.name, spec.name, durationText);");
    // Both header grids hand the sanitizer the captured header name.
    expect(js.match(/^ {12}copyName: h\.name,$/gm)).toHaveLength(2);
  });

  test('the two cookie tables declare their gate, and the response table copies the header', () => {
    // The declaration moved out of a kv grid and into the table, and it had
    // better be exactly as strong there: the request table states 'cookie'
    // (every value redacted) and the response table states 'header' (an
    // allowlist that does not contain set-cookie, so it redacts too).
    expect(js).toContain('  function createCookieTable(columns, rows, kind) {');
    expect(js).toContain(
      "      reqCookiesPane.appendChild(createCookieTable(REQUEST_COOKIE_COLUMNS, requestCookieRows, 'cookie'));",
    );
    expect(js).toContain(
      "      resCookiesPane.appendChild(createCookieTable(RESPONSE_COOKIE_COLUMNS, setCookieRows, 'header'));",
    );
    // The gate reads the row's stated CAPTURED name and CAPTURED bytes, never
    // the cookie name or the value this table parsed out of the header.
    expect(js).toContain('        const copyButton = createKvCopyButton(kind, row.copyLabel, row.copyName, row.copyValue);');
    expect(js.match(/^ {10}copyName: h\.name,$/gm)).toHaveLength(1);
    expect(js.match(/^ {10}copyValue: h\.value,$/gm)).toHaveLength(1);
    expect(js).not.toContain('          copyName: cookie.name,');
    expect(js).not.toContain('          copyValue: cookie.value,');
    // A real table, so a screen reader can say which column a cell is in —
    // a kv grid could only ever label the row 'Set-Cookie #1'.
    expect(js).toContain("      th.scope = 'col';");
    expect(js).toContain("        if (index === 0) cell.scope = 'row';");
    // And one tab stop for the table, the same roving every kv grid uses.
    expect(js).toContain('    armKvCopyRoving(table, copyButtons);');
    // No fixed track anywhere: on a wide fallback font the cells wrap inside
    // their own boxes, and the wrapper takes any residual overflow so the
    // pane itself never scrolls sideways.
    expect(css).toContain('.cookie-table-scroll{max-width:100%;overflow-x:auto}');
    expect(css).toContain('.cookie-table{width:100%;border-collapse:collapse;table-layout:auto;font-size:13px}');
    expect(css).not.toMatch(/\.cookie-table\{[^}]*table-layout:fixed[^}]*\}/);
    // Only the Value column breaks at any character; the rest keep their words
    // whole, which is what sets each column's floor. Unqualified, the pane's
    // own overflow-wrap:anywhere inherits into every cell and gives a
    // 320-character token the same 1-character minimum as the word 'Domain',
    // so Value took the table and every other column read one letter per line.
    expect(css).toMatch(/\.cookie-table th,\.cookie-table td\{[^}]*overflow-wrap:break-word[^}]*\}/);
    expect(css).toContain('.cookie-table .cookie-cell--value{overflow-wrap:anywhere}');
    expect(css).not.toMatch(/\.cookie-table th,\.cookie-table td\{[^}]*overflow-wrap:anywhere[^}]*\}/);
    // And the same rule must not starve the column it was written for: an
    // auto table sizes by minimum content width, and 'anywhere' gave Value a
    // one-character minimum while every other column kept whole words, so at
    // the 538px pane Value got 79px and "Show all" wrapped into five lines.
    // The floor is in ch so it scales with the face, and it is wider than the
    // control's longest word, so the control's words stay whole under it.
    expect(css).toContain('.cookie-table .cookie-col--value,.cookie-table .cookie-cell--value{min-width:14ch}');
    expect(css).not.toMatch(/\.cookie-table \.cookie-cell--value\{[^}]*min-width:0[^}]*\}/);
    // And keep-all, because CJK offers a break between every pair of
    // characters whatever overflow-wrap says: without it a column's floor was
    // one character, 'コピー' rendered down three lines, and every row of the
    // request table was three lines tall in Japanese.
    expect(css).toMatch(/\.cookie-table th,\.cookie-table td\{[^}]*word-break:keep-all[^}]*\}/);
    expect(css).not.toMatch(/\.cookie-(col|cell)--[a-z]+\{[^}]*(?<![-a-z])width:\d/);
    // The clamp and the code face are scoped under .kv; the table states them
    // again for its own cells or a long value renders unclipped and
    // proportional.
    expect(css).toContain(
      '.cookie-table .val-text.val--clamped{display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden}',
    );
    expect(css).toMatch(/\.cookie-table \.val--mono\{[^}]*Cascadia Code[^}]*\}/);
    // Every derived string in a cell is unselectable, so a drag across a
    // cookie carries what the response sent and nothing the panel wrote.
    expect(css).toMatch(/\.cookie-absent\{[^}]*user-select:none[^}]*\}/);
    expect(css).toMatch(/\.cookie-expiry-computed\{[^}]*user-select:none[^}]*\}/);
    expect(css).toMatch(/\.cookie-table \.kv-copy-btn\{[^}]*user-select:none[^}]*\}/);
    expect(css).toMatch(/\.cookie-table \.kv-copy-btn\{[^}]*opacity:0[^}]*\}/);
    expect(css).toContain(
      '.cookie-table tbody tr:hover .kv-copy-btn,.cookie-table .kv-copy-btn:hover,.cookie-table .kv-copy-btn:focus-within{opacity:1;pointer-events:auto}',
    );
    // A flag chip wraps inside its cell rather than forcing a wide table.
    expect(css).toMatch(/\.cookie-flag\{[^}]*max-width:100%[^}]*\}/);
    expect(css).not.toMatch(/\.cookie-flag\{[^}]*white-space:nowrap[^}]*\}/);
    // A domain is dot-separated labels, so the cell offers a break after each
    // '.'. Without it the column could only claim the whole domain's width or
    // break in the middle of a label; <wbr> adds nothing to textContent, so
    // what the cell holds is still the domain the response sent.
    expect(js).toContain('  function appendCookieDomainText(container, text) {');
    expect(js).toContain("        container.appendChild(document.createTextNode('.'));");
    expect(js).toContain("      render: (cell, row) => renderCookieAttributeCell(cell, row.cookie.domain, appendCookieDomainText),");
  });

  test('a Max-Age reads as an instant only when the response dates it, and says so', () => {
    // Max-Age is a duration. The instant it works out to is the panel's
    // arithmetic, so it is filed UNDER the literal the header sent, labelled,
    // and never becomes the text a copy carries.
    expect(js).toContain('  function planCookieExpiry(cookie, responseDate) {');
    expect(js).toContain("      const responseDate = getHeaderValue(row.responseHeaders, 'date');");
    expect(js).toContain("    computed.className = 'cookie-expiry-computed';");
    expect(js).toContain("    label.textContent = uiText('cookieExpiryComputed');");
    expect(js).toContain('    cell.appendChild(literal);');
    expect(js).toContain('    if (!plan.computed) return;');
    // Max-Age wins over Expires for the COMPUTED instant, the rule a browser
    // applies, and an unparseable anchor or a non-integer duration leaves the
    // literal alone.
    expect(js).toContain("      const seconds = /^[+-]?\\d+$/.test(maxAge) ? Number(maxAge) : NaN;");
    expect(js).toContain('      const computable = Number.isFinite(instant) && Math.abs(instant) <= COOKIE_MAX_TIME_VALUE;');
    // But an Expires sent beside the Max-Age is kept and rendered, named: the
    // plan returned expires: '' for it before, and the cell showed less than
    // the captured header carried.
    expect(js).toContain(
      "      return { source: 'max-age', maxAge, expires, computed: computable ? new Date(instant).toUTCString() : '' };",
    );
    expect(js).not.toContain("return { source: 'max-age', maxAge, expires: ''");
    expect(js).toContain("    if (plan.source === 'max-age' && plan.expires) {");
    expect(js).toContain("      sent.className = 'cookie-expiry-literal cookie-expiry-literal--sent';");
    expect(js).toContain("      sent.textContent = uiTextFormat('cookieExpiresLiteral', { value: plan.expires });");
    // A break opportunity between the Computed label and the date, so the two
    // are not one word to the table's layout — that word alone set the
    // Expires column's floor 40px wider than anything in it.
    expect(js).toContain("    computed.appendChild(document.createElement('wbr'));");
    // A name-only cookie states its absent value the way every other absent
    // attribute does; an empty cell reads the same as a value the renderer
    // dropped.
    expect(js).toContain('    if (!row.cookie.value) {\n      appendCookieAbsent(cell);\n      return;\n    }\n    if (row.mono) cell.classList.add(\'val--mono\');');
  });

  test('a Query row carries a copy, and the sub-grid inside a value opts out of one', () => {
    // The pane where the control matters most had none at all: the items pass
    // a prebuilt node, and a node-valued row has to state its copy.
    expect(js).toContain('            copyValue: p.value,');
    // Through the query gate, which redacts every value unconditionally — the
    // same sanitizer this pane's "Copy sanitized" passes.
    expect(js).toContain("          'query',");
    // The disclosure nested inside one of those values keeps its opt-out: the
    // control belongs to the rows a pane lists, not to a sub-grid inside one.
    expect(js).toContain("          copyValue: '',");
    // And the sub-grid breaks after its commas like every other Query value.
    expect(js).toContain('          appendText: appendQueryValueText,');
    // A comma segment goes through the shared helper, so it keeps the & ; /
    // break opportunities; appended raw it had break points only at commas.
    // Scoped to that function's body, because appendBreakableText itself is
    // the one place a bare text node is the right thing to append.
    const queryValueAppender = js.match(/\n {2}function appendQueryValueText\(container, text\) \{[\s\S]*?\n {2}\}\n/);
    expect(queryValueAppender).not.toBeNull();
    expect(queryValueAppender[0]).toContain('appendBreakableText(container, segment);');
    expect(queryValueAppender[0]).not.toMatch(/createTextNode\(segment\)/);
  });

  test('the header JWT finder runs once per header list, keeping its dedup', () => {
    // Called once per header, the finder's seenTokens set was rebuilt each
    // time, so a token echoed in two headers decoded twice and spent two of
    // the findings budget.
    expect(js).toContain('    for (const finding of findJwtsInHeaders(headers)) {');
    expect(js).not.toContain('      const findings = findJwtsInHeaders([header]);');
    expect(js).not.toContain('      const section = createJwtDetailsSection([header], nowEpochMs);');
    // Each finding carries the header it came from, so the sections still hang
    // under their own rows without a second pass to work out which.
    expect(js).toContain(
      "        findings.push({ header, headerName: String((header && header.name) || ''), decoded });",
    );
  });

  test('the decoded disclosure speaks the dictionary, in both languages', () => {
    // A translated chip sat directly above an English summary: the section's
    // own strings were the last hard-coded English inside it.
    expect(js).toContain("        uiTextFormat('jwtSectionSummary', { name: finding.headerName }) +");
    expect(js).toContain("        heading.textContent = uiText(labelKey);");
    expect(js).toContain('  const JWT_PART_HEADINGS = [');
    expect(js).not.toContain("      summary.textContent = 'JWT in ' + finding.headerName");
    expect(js).not.toContain("        ['Header', finding.decoded.header],");
    // en is byte-identical to the literals the section shipped with.
    expect(js).toContain("      en: 'JWT in {name}',");
    expect(js).toContain("      en: 'Header',");
    expect(js).toContain("      en: 'Payload',");
    expect(js).toContain("      en: 'expires in {time}',");
    expect(js).toContain("      en: 'expired {time} ago',");
    expect(js).toContain("      en: '{count} h',");
  });

  test('a request Cookie header row counts its pairs and opens the Cookies tab', () => {
    expect(js).toContain("activateInspectorTab('req-tab-bar', 'req-cookies', true);");
    expect(js).toContain('node: createRequestCookieRowNode(h, cookieHeader, cookies.length),');
    // One reading of one string feeds the row's count and the Cookies pane, so
    // the number in the header row and the rows in that tab cannot disagree.
    expect(js).toContain("    const cookieHeader = getHeaderValue(row.requestHeaders, 'cookie');");
    expect(js).toContain('    const cookies = cookieHeader ? parseCookieHeader(cookieHeader) : [];');
    expect(js.match(/const cookies = cookieHeader \? parseCookieHeader\(cookieHeader\) : \[\];/g)).toHaveLength(1);
    // The raw header still renders behind the shared clamp: it is clipped, not
    // removed, so selection and find-in-page still reach the whole value.
    expect(js).toContain('    renderKvValue(holder, value, appendJwtAwareText);');
    // The count line and its control are chrome like every sibling control in
    // a value cell: they were the only new in-cell chrome a drag picked up.
    expect(css).toMatch(/\.kv-cookie-summary\{[^}]*user-select:none[^}]*\}/);
    expect(css).toContain(
      ".kv .val-clamp-toggle,.cookie-table .val-clamp-toggle,.url-breakdown .link-btn,.kv-nested-summary,.kv-cookie-open-btn{display:inline-block;padding:0;font:inherit;font-size:12px;line-height:18px;user-select:none;-webkit-user-select:none}",
    );
  });
});

// Audit follow-ups: the third [hidden]-vs-display recurrence, and badge text
// that used the raw highlight palette at 9px on light backgrounds.
describe('audit layout and contrast contracts', () => {
  test('the comparison view can actually hide the inspector panels', () => {
    // display:flex outranks the UA [hidden] rule — this exact trap shipped
    // three times (.topbar button, .data-safety-choices, .inspector-panels).
    expect(css).toContain('.inspector-panels[hidden]{display:none}');
  });

  test('the langHelp fallback in panel.html matches the dictionary verbatim', () => {
    // The fallback is what renders before applyLanguage runs; a drifted copy
    // shows one wording for a beat and another after. Extract the en entry
    // from the source instead of importing it, so this stays a static pin.
    const entry = js.match(/langHelp: \{\s*en: '([^']*)'/);
    expect(entry).not.toBeNull();
    const fallback = html.match(/<p id="langHelp" data-i18n="langHelp">([^<]*)<\/p>/);
    expect(fallback).not.toBeNull();
    expect(fallback[1]).toBe(entry[1]);
  });

  test('status-details hides unconditionally, not only inside the narrow media block', () => {
    // display:contents defeats [hidden] exactly like display:flex does. Two
    // copies exist: the unconditional guard and the narrow media block's.
    const occurrences = css.split('.status-details[hidden]{display:none}').length - 1;
    expect(occurrences).toBe(2);
    expect(css.indexOf('.status-details[hidden]{display:none}')).toBeLessThan(css.indexOf('@media (max-width:800px)'));
  });

  test('the inspector halves collapse from their labels and remember the split', () => {
    // The REQUEST / RESPONSE captions are real buttons: Enter and Space come
    // free, aria-expanded names the state, and the tooltip is composed from
    // the dictionary so the language switch re-runs its sync.
    expect(html).toMatch(
      /<button id="inspector-request-toggle" class="inspector-label" type="button" aria-expanded="true" aria-controls="inspector-request-content"/,
    );
    expect(html).toMatch(
      /<button id="inspector-response-toggle" class="inspector-label" type="button" aria-expanded="true" aria-controls="inspector-response-content"/,
    );
    expect(html).toMatch(/<div class="tab-content-area" id="inspector-request-content">/);
    expect(html).toMatch(/<div class="tab-content-area" id="inspector-response-content">/);
    expect(css).toContain('.inspector-label:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}');
    // Collapsed: label + tab bar only, no 80px floor, and the other half takes the rest.
    expect(css).toContain('.inspector-half.is-collapsed{flex:0 0 auto;min-height:0}');
    expect(css).toContain('.inspector-half.is-collapsed>.tab-content-area{display:none}');
    expect(css).toContain('.inspector-panels.has-collapsed>.inspector-divider{cursor:default}');
    // Only one half may be collapsed; drag and keyboard resize pause while
    // one is; double-click restores 50/50; the split persists like the width.
    expect(js).toContain("const INSPECTOR_SPLIT_KEY = 'networkPlus.inspectorSplit.v1';");
    expect(js).toContain('setCollapsedInspectorHalf(planInspectorCollapse(collapsedInspectorHalf, half), true);');
    expect(js.split('if (collapsedInspectorHalf) return;').length - 1).toBe(2);
    expect(js).toContain("inspectorDivider.addEventListener('dblclick'");
    expect(js).toContain('resyncInspectorSplit = restoreInspectorSplit;');
    expect(js).toContain("window.addEventListener('resize', rescaleInspectorSplit);");
    expect(js).toContain('if (!collapsed && resyncInspectorSplit) resyncInspectorSplit();');
    expect(js).toContain('if (refreshInspectorToggleTitles) refreshInspectorToggleTitles();');
    // The half name is a dictionary key, not a hard-coded English noun: the
    // tooltip, the divider's value text and the status line all read it
    // through uiText, so a Japanese sentence carries a Japanese noun.
    expect(js).toContain("labelKey: 'inspectorHalfRequest' }");
    expect(js).toContain("labelKey: 'inspectorHalfResponse' }");
    expect(js).not.toMatch(/inspectorHalves = \{[\s\S]{0,400}label: 'Request'/);
    expect(js).toContain('half: uiText(labelKey),');
    // Composed once and reused across the three branches the collapse
    // announcement now has, still through uiText and still by key.
    expect(js).toContain('          const half = uiText(inspectorHalves[changedHalf].labelKey);');
    expect(js).toContain(
      "uiTextFormat('inspectorHalfCollapsedValue', { half: uiText(inspectorHalves[collapsedInspectorHalf].labelKey) }),",
    );
    expect(js).toContain("if (inspectorPref.collapsed) setCollapsedInspectorHalf(inspectorPref.collapsed, false);");
  });

  test('a short details pane collapses the split into one scrolling column', () => {
    // The pane is the size container in BOTH axes: its height comes from the
    // viewport, never from its content, so containing it costs nothing and is
    // what makes a max-height query possible at all.
    expect(css).toContain('overflow:hidden;border-left:1px solid var(--separator);container-type:size}');
    expect(css).not.toMatch(/\.details\s*\{[^}]*\bcontainer-type\s*:\s*inline-size\b/);
    const columnBlockStart = css.indexOf('@container (max-height:480px){');
    expect(columnBlockStart).toBeGreaterThan(-1);
    const columnBlock = css.slice(columnBlockStart, css.indexOf('\n}\n', columnBlockStart));
    // One scrollport for both halves, sticky captions, no divider, and no half
    // that is still a peephole inside the column.
    expect(columnBlock).toContain('  .inspector-panels{display:block;overflow:auto;scroll-padding-top:2.5em}');
    expect(columnBlock).toContain('  .inspector-half{display:block;flex:none;height:auto;min-height:0;overflow:visible}');
    expect(columnBlock).toContain('  .inspector-label{position:sticky;top:0;z-index:4}');
    expect(columnBlock).toContain('  .inspector-divider{display:none}');
    // A container query adds no specificity, so every single-class override in
    // the block only wins by coming after the base rule it replaces. That
    // ordering IS the contract; pinning the declarations alone would pass over
    // a block moved above them.
    for (const baseRule of [
      '.inspector-panels{display:flex',
      '.inspector-half{display:flex',
      '.inspector-divider{flex:0 0 3px',
    ]) {
      expect(css.indexOf(baseRule)).toBeGreaterThan(-1);
      expect(css.indexOf(baseRule)).toBeLessThan(columnBlockStart);
    }
    // The pane and its toolbar are left alone on purpose. Freeing the pane with
    // overflow:visible is what lets its sticky toolbar re-stick to the column
    // and pin itself under the caption; the fix is not to create the problem.
    const columnRules = columnBlock.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(columnRules).not.toContain('.tab-content-area');
    expect(columnRules).not.toContain('.pane-search-bar');
    // The threshold lives in the stylesheet alone: the script reads the mode
    // back from the computed display, so the two cannot drift apart.
    expect(js).toContain(
      "const isInspectorColumn = () => getComputedStyle(inspectorPanels).display === 'block';",
    );
    expect(js).not.toContain('const INSPECTOR_COLUMN_MAX_HEIGHT');
    // The bail-outs are separate statements beside the collapse guards, never
    // folded into them: an inline px height out-ranks the block's height:auto
    // and would paint the request half through the response section.
    expect(js.split('if (isInspectorColumn()) return;').length - 1).toBe(3);
    expect(js).toContain('if (state.columnMode) return \'clear\';');
    expect(js).toContain('if (state.wasColumnMode) return \'restore\';');
    expect(js).toContain('const action = planInspectorSplitApplication({');
    expect(js).toContain('wasColumnMode: wasInspectorColumn,');
    expect(js).toContain('hasInlineHeight: Boolean(requestPane.style.height),');
    // B1. The collapse sentence branches on the mode: the split's names the
    // divider, and the column has no divider to name. Three literal keys at
    // three call sites, so the composed-frame scanner sees all of them.
    expect(js).toContain("                ? uiTextFormat('inspectorHalfCollapsedColumnStatus', { half })");
    expect(js).toContain("                : uiTextFormat('inspectorHalfCollapsedStatus', { half })");
    // B2. The divider's focus is handed to the caption that still does its
    // job, and handed back only while that caption still holds it. Who held
    // it is recorded at focusin, never reconstructed from the order in which
    // the divider's blur and the resize happen to arrive: nothing orders
    // those two, and reading activeElement inside the crossing loses the
    // focus outright whenever the resize wins.
    expect(js).toContain('      let lastFocusedControl = null;');
    expect(js).toContain('      let inspectorDividerFocusHandedOver = false;');
    expect(js).toContain("      document.addEventListener('focusin', (event) => {");
    expect(js).toContain('        lastFocusedControl = target;');
    expect(js).toContain(
      '        if (target !== inspectorHalves.response.toggle) inspectorDividerFocusHandedOver = false;',
    );
    expect(js).toContain('      const handInspectorDividerFocusOver = (columnMode) => {');
    expect(js).toContain('            : lastFocusedControl;');
    expect(js).toContain('          if (held !== inspectorDivider) return;');
    expect(js).toContain('        if (!inspectorDividerFocusHandedOver || held !== responseToggle) return;');
    expect(js).toContain('        const crossedThreshold = columnMode !== wasInspectorColumn;');
    expect(js).toContain('        if (crossedThreshold) handInspectorDividerFocusOver(columnMode);');
    // The blur-driven flag the hand-over used to race on is gone, not merely
    // supplemented: leaving it in place would leave a second answer to the
    // same question, decided by event order again.
    expect(js).not.toContain('inspectorDividerFocusOwed');
    expect(js).not.toContain("inspectorDivider.addEventListener('blur'");
  });

  test('the wrap drops columns by priority without ever writing that into the preferences', () => {
    // The painted set is derived in exactly one place, and the three consumers
    // that turn columns into DOM all read that derivation. A fourth site
    // filtering on c.visible by hand is how the header and the cells come to
    // disagree, so no such filter may remain.
    expect(js).toContain('function isColumnEffectivelyVisible(column) {');
    expect(js).toContain(
      '    return !!column && column.visible === true && !state.autoHiddenColumnIds.has(column.id);',
    );
    expect(js).toContain('function getEffectiveVisibleColumns() {');
    expect(js).toContain('    return state.columns.filter(isColumnEffectivelyVisible);');
    expect(js.split('const visibleCols = getEffectiveVisibleColumns();').length - 1).toBe(3);
    expect(js).not.toContain("state.columns.filter((c) => c.visible)");
    // c.visible keeps meaning the reader's own choice everywhere it is saved,
    // presented or restored: the fit lives in its own set and is not persisted.
    expect(js).toContain(
      '    const prefs = state.columns.map((c) => ({ id: c.id, visible: c.visible, width: c.width }));',
    );
    expect(js).toContain('    autoHiddenColumnIds: new Set(),');
    const saveBlock = js.slice(js.indexOf('function saveColumnPrefs'), js.indexOf('function loadColumnPrefs'));
    expect(saveBlock).not.toContain('autoHidden');
    expect(saveBlock).not.toContain('isColumnEffectivelyVisible');
    // "Show anyway" is the one part of this the reader chose, so it alone is
    // stored — beside the column preferences, never inside a stored entry.
    expect(js).toContain("const COL_PIN_KEY = 'networkPlus.colPins.v1';");
    expect(js).toContain('    loadColumnPins();');
    // Search moves the painted set, so it renders the header with the body.
    // A body-only render there leaves the header naming the old columns and
    // the grid skews without throwing — the defect no assertion can see.
    expect(js).toContain(
      '  function renderGridAfterSearchChange() {\n' +
        '    if (recomputeAutoHiddenColumns()) renderHeader();\n' +
        '    renderBody();\n' +
        '  }',
    );
    const searchBlock = js.slice(js.indexOf('function executeSearch()'), js.indexOf('const debouncedSearch'));
    expect(searchBlock).not.toContain('renderBody();');
    // Valid keywords and empty/invalid drafts share the same header/body
    // re-plan, and both must refresh the search UI after it. The render has
    // refreshed the status, which updateSearchUI would count a second time.
    expect(searchBlock.split('renderGridAfterSearchChange();').length - 1).toBe(1);
    expect(searchBlock).toContain('    paintSearchControls();');
    expect(js).toContain('    function updateSearchUI() {\n      updateListSearchStatus();\n      paintSearchControls();\n    }');
    // A re-render mid-gesture destroys the <th> and the .col-resizer the
    // mousedown closed over, so the fit is re-planned once, on mouseup.
    expect(js).toContain('    if (columnResizeInFlight) return false;');
    expect(js).toContain('        columnResizeInFlight = false;');
    expect(js).toContain('          if (recomputeAutoHiddenColumns()) render();');
    // The note and the opt-out are new chrome inside the menu: the note must
    // not join the pinned .columns-preset-hint list, and the opt-out must be a
    // plain menuitem so the checkbox count keeps counting checkboxes.
    expect(js).toContain("        autoHiddenNote.className = 'columns-autohide-note';");
    expect(js).toContain("        showAnyway.setAttribute('role', 'menuitem');");
    expect(js).toContain(
      "        showAnyway.textContent = uiText(pinned ? 'columnsShowAnywayPinned' : 'columnsShowAnyway');",
    );
    expect(css).toContain('.columns-autohide-note{');
    expect(css).toContain('.context-menu-item.column-auto-hidden{color:var(--text-muted)}');
    // The count is formatted through the same locale as every other counted
    // frame in the panel, not interpolated raw.
    expect(js).toContain("          count: autoHiddenColumns.length.toLocaleString('en-US'),");
    expect(js).not.toContain('count: String(autoHiddenColumns.length),');
  });

  test('the sort key and the pin survive everything that could quietly retire them', () => {
    // B3. The column the rows are ordered by is the column that explains the
    // order: the fit may not drop it, and the exemption is derived on every
    // re-plan so it moves with the sort instead of accumulating.
    expect(js).toContain('  function planForcedVisibleColumnIds(sort, searchKeywords, resizingColId, searchOptions) {');
    expect(js).toContain("    if (hasActiveSearchKeywords(searchKeywords, searchOptions)) forcedIds.push('match');");
    expect(js).toContain('    const sortColId = sort && sort.direction ? sort.colId : null;');
    expect(js).toContain('      keepIds: planForcedVisibleColumnIds(\n        state.sort,\n        state.search.keywords,\n');
    expect(js).toContain("        state.search.options,\n      ),");
    expect(js).not.toContain("keepIds: hasActiveSearchKeywords(state.search.keywords) ? ['match'] : [],");
    // The column under an active keyboard resize is protected the same way:
    // dropping it ends the gesture and strands the focus that was stepping
    // its width. Read from the focus itself, so the re-render that follows a
    // step cannot leave a stale flag behind either way round.
    expect(js).toContain(
      '    if (resizingColId && !forcedIds.includes(resizingColId)) forcedIds.push(resizingColId);',
    );
    expect(js).toContain('  function findKeyboardResizeColumnId(activeElement) {');
    expect(js).toContain(
      "        findKeyboardResizeColumnId(typeof document === 'undefined' ? null : document.activeElement),",
    );
    // Painted is not the same as legible, and legible is not the same as
    // attached: inline, the arrow was the last thing in the line box and the
    // header's own ellipsis ate it; parked at the right edge it survived but
    // sat a whole cell away from the label it annotates on a wide column.
    // A sorted header wraps them in a flex row instead — one shrinking label,
    // one rigid arrow beside it. The th itself stays a table cell: as a flex
    // box it left the header row and scrolled away with the rows.
    expect(js).toContain("          content.className = 'column-header-content';");
    expect(js).toContain('          content.append(label, indicator);');
    expect(js).toContain("          th.classList.add('is-sorted');");
    expect(css).toContain(
      '.title-row th.is-sorted .column-header-content{display:flex;align-items:center;gap:0.25em;min-width:0}',
    );
    expect(css).toContain(
      '.title-row th.is-sorted .column-header-label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    );
    expect(css).toContain('.title-row th.is-sorted .sort-indicator{flex:none}');
    expect(css).not.toContain('.title-row th.is-sorted{display:flex');
    expect(css).not.toContain('.sort-indicator{position:absolute');

    // B4. Waterfall's two remaining raw reads: a column the reader enabled and
    // the wrap then dropped paints no bars, and must not cost the incremental
    // append path or a per-render range scan either.
    expect(js).toContain('    if (isColumnEffectivelyVisible(waterfallCol)) return false;');
    expect(js).toContain(
      '    state.waterfallRange = isColumnEffectivelyVisible(waterfallCol) ? computeWaterfallRange(rows) : null;',
    );
    expect(js).not.toContain('waterfallCol && waterfallCol.visible');

    // B5. The drag suppression is a property of the gesture in hand, never a
    // latch: a pointer released outside the frame delivers no mouseup here.
    expect(js).toContain('  let releaseColumnResizeGesture = () => {};');
    expect(js).toContain('        releaseColumnResizeGesture();\n        columnResizeInFlight = true;');
    expect(js).toContain('          releaseColumnResizeGesture = () => {};');
    expect(js).toContain("          window.removeEventListener('blur', handleMouseUp);");
    expect(js).toContain("          document.removeEventListener('visibilitychange', handleMouseUp);");
    expect(js).toContain("        window.addEventListener('blur', handleMouseUp);");
    expect(js).toContain("        document.addEventListener('visibilitychange', handleMouseUp);");

    // B6. A pin the reader cannot see is a pin they cannot undo, and a pin
    // left on a column they hid by hand comes back invisibly with it.
    expect(js).toContain('        const pinned = state.pinnedColumnIds.has(current.id);');
    expect(js).toContain('        if (!current.visible || (!autoHidden && !pinned)) return;');
    expect(js).toContain('          if (pinned) state.pinnedColumnIds.delete(current.id);');
    expect(js).toContain(
      '          if (!current.visible && state.pinnedColumnIds.delete(current.id)) saveColumnPins();',
    );
    // The bulk control behaves like its two siblings: hiding every column in
    // one click drops the opt-outs the same way hiding them one at a time did.
    expect(js).toContain(
      '          if (state.pinnedColumnIds.size > 0) {\n' +
        '            state.pinnedColumnIds.clear();\n' +
        '            saveColumnPins();\n' +
        '          }',
    );
    // And the set only ever holds ids that still name a column: a pin for
    // something that no longer exists can never be seen or undone, because
    // the menu only ever lists real columns.
    expect(js).toContain('      const knownIds = new Set(DEFAULT_COLUMNS.map((column) => column.id));');
    expect(js).toContain(
      '      if (state.pinnedColumnIds.size !== savedIds.length) saveColumnPins();',
    );

    // B6b. The header row keeps the focus when the column holding it goes:
    // a neighbouring header takes it, never <body>, and never the
    // neighbour's separator — that would resize a column nobody asked about.
    expect(js).toContain('  function planHeaderFocusFallbackId(columns, colId, paintedIds) {');
    expect(js).toContain('      const controlToFocus = resizerToFocus || headerToFocus || fallbackHeader;');

    // B7. The indent clears a glyph rendered in the menu's own font, so a
    // browser minimum font size that lifts the glyph lifts the indent too.
    expect(css).toContain(
      '.context-menu-item.columns-show-anyway{margin-left:1.7em;width:calc(100% - 1.7em);font-size:11px;padding:4px 8px;color:var(--text-accent)}',
    );
    expect(css).not.toContain('margin-left:18px;width:calc(100% - 18px)');
  });

  test('the details pane shows one guidance line before a selection', () => {
    expect(html).toMatch(
      /<p id="inspectorEmptyState" class="inspector-empty" data-i18n="inspectorEmptyHint" hidden>Select a request to inspect it — click a row, ↑↓ to move, Enter to open<\/p>/,
    );
    expect(html).toMatch(/id="ws-detail-tabs"[^>]*role="tablist"[^>]*hidden>/);
    expect(html).toMatch(/id="ws-messages-panel"[^>]*aria-labelledby="ws-tab-messages"[^>]*hidden>/);
    expect(html).toContain('<div class="inspector-panels" id="ws-details-panel">');
    expect(css).toContain('.inspector-empty[hidden]{display:none}');
    const clearBlock = js.slice(js.indexOf('function clearDetailsPanel()'), js.indexOf('let detailsTitlePath'));
    expect(clearBlock).toContain('setInspectorEmptyState(true);');
    // The halves come back before the pane opens so the remembered split can measure them.
    const selectBlock = js.slice(js.indexOf('function selectRow('), js.indexOf('const titleParts'));
    expect(selectBlock.indexOf('setInspectorEmptyState(false);')).toBeGreaterThan(-1);
    expect(selectBlock.indexOf('setInspectorEmptyState(false);')).toBeLessThan(selectBlock.indexOf('showDetailsPanel(row);'));
    expect(js).toContain('setInspectorEmptyState(!state.selectedRow);');
    // Reopening by selection answers the "closed" notice with the row that
    // reopened the pane, not with the message the notice displaced.
    expect(js).toContain("setStatus(uiText('statusDetailsClosed'));");
    expect(js).toContain('[UI_TEXT.statusDetailsClosed.en, UI_TEXT.statusDetailsClosed.ja],');
    expect(js).toContain("uiTextFormat('statusRowSelected', { request: selectionSummary })");
    expect(js).toContain('const selectionSummary = selectedRow ? planRowSelectionStatus(selectedRow) : \'\';');
    expect(js).not.toContain("setStatus('Request details closed. Select a request to reopen.');");
  });

  test('a method only becomes a class token through the grid allow-list', () => {
    // One allow-list, two call sites: the grid row and the details header.
    // The header used to build its class from the raw method string.
    expect(js).toContain('function methodClassToken(method)');
    expect(js).toContain("if (HTTP_METHODS.indexOf(upper) > -1 || upper === 'WS' || upper === 'SSE') return 'method-' + upper;");
    expect(js).toContain('const methodClass = methodClassToken(row.method);');
    expect(js).toContain('if (methodClass) tr.classList.add(methodClass);');
    expect(js).toContain("badge.className = ('details-title-method ' + methodClassToken(row.method)).trim();");
    expect(js).not.toContain("'details-title-method method-' + String(row.method).toUpperCase()");
  });

  test('the summary strip separator trails the item it follows so a wrapped line cannot open on it', () => {
    expect(css).toContain(".details-summary-item:has(+ .details-summary-item)::after{content:'·';margin-left:6px;color:var(--text-muted)}");
    // No leading separator survives, so the chip needs no suppression rule.
    expect(css).not.toContain('.details-summary-item + .details-summary-item::before');
    expect(css).not.toContain('.details-summary-chip::before');
    expect(css).toMatch(/\.details-summary\{[^}]*flex-wrap:wrap/);
  });

  test('the URL breakdown offers its reveal only when the full string adds something', () => {
    // Two branches, because the address has two renderings. Where the parts
    // spell the URL back the reveal earns its place only past what the lines
    // account for; where they cannot, the address IS the raw string, so the
    // reveal repeats it unless the four-line clip can hide the end of it.
    expect(js).toContain('    const revealAddsSomething = segments.segmented');
    expect(js).toContain('      ? url !== parts.scheme + parts.userinfo + parts.host + parts.pathname');
    expect(js).toContain('      : url.length > KV_CLAMP_CHARS;');
    expect(js).toContain('    if (revealAddsSomething) {');
    expect(js).toContain("toggle.className = 'link-btn url-breakdown-toggle-btn';");
    expect(js).toContain("toggle.textContent = uiText('urlBreakdownShowFull');");
  });

  test('the segmented address is built from the plan, and the decode never enters it', () => {
    // One address builder, shared by the URL row and by a Query value that is
    // itself an address — not a second renderer that can drift from the first.
    expect(js).toContain('function createUrlElement(url) {');
    expect((js.match(/createUrlElement\(/g) || []).length).toBe(3); // definition + the URL row + the Query value
    expect(js).toContain("nameEl.className = 'url-breakdown-query-name';");
    expect(css).toContain('.url-breakdown-query-name{color:var(--syn-hdr-name);font-weight:600}');
    // The decoded reading is a line beside the address, never inside it: the
    // address is the string the request sent, and a drag-select of the row has
    // to stay an address that resolves to the same place.
    // Stated over the address builder's whole body, because `address` is a
    // local of that function and the decoded reading is built in another one:
    // a regression puts the decode into the address through `span(...)` or
    // `appendBreakableText(...)`, never through `address.appendChild(decoded)`.
    const addressBuilder = js.match(/\n {2}function createUrlElement\(url\) \{[\s\S]*?\n {2}\}\n/);
    expect(addressBuilder).not.toBeNull();
    expect(addressBuilder[0]).toContain('appendBreakableText(valueEl, token.value);');
    expect(addressBuilder[0]).not.toMatch(/decoded/);
    expect(js).toContain("const decodedLine = line('url-breakdown-decoded');");
    expect(css).toMatch(/\.url-breakdown-decoded\{[^}]*user-select:none/);
    // And the clipboard never reads the rendered text: every copy path goes
    // through the payload builder over the captured row.
    expect(js).not.toMatch(/writeClipboardPayload\([^)]*(textContent|innerText)/);
    // The segmented rendering paints the plan's parts, so it is offered only
    // where those parts spell the source back byte for byte. new URL()
    // normalizes, and a Query value arrives already decoded, so without this
    // the cell rendered an address the request never sent.
    expect(js).toContain(
      '    const reconstruction = parts.scheme + parts.userinfo + parts.host + parts.pathname + parts.search + parts.hash;',
    );
    expect(js).toContain('      reconstructs: reconstruction === raw,');
    expect(js).toContain('      segmented: !!(parts.host && parts.scheme) && reconstruction === raw,');
    expect(js).toContain('    if (isAbsoluteHttpUrl(text) && planSegmentedUrl(text).reconstructs) {');
    expect(js).not.toContain('      segmented: !!(parts.host && parts.scheme),');
    expect(js).not.toContain('    if (isAbsoluteHttpUrl(text)) {');
  });

  test('the details tooltip truncates the tail and keeps the method and scheme', () => {
    expect(js).toContain('const DETAILS_TITLE_TOOLTIP_MAX_CHARS = 300;');
    expect(js).toContain("const fullTitle = titleParts.join(' ');");
    expect(js).toContain(": fullTitle.slice(0, DETAILS_TITLE_TOOLTIP_MAX_CHARS) + '…';");
    // The old rule dropped the method and the whole query past 300 chars.
    expect(js).not.toContain('url.length < 300 ? titleParts.join(\' \') : parts.host + parts.pathname');
  });

  test('the header fit is one measurement pass, not a measure-and-retry loop', () => {
    const fitBlock = js.slice(js.indexOf('function fitDetailsTitle()'), js.indexOf('function renderDetailsTitle('));
    expect(fitBlock).toContain("const operationEl = title.querySelector('.details-title-operation');");
    // The widest form and the lifted host cap are written before any exit, so
    // a row whose pathname already fits does not keep the 60% CSS cap.
    expect(fitBlock).toContain("if (hostEl) hostEl.style.maxWidth = 'none';");
    expect(fitBlock).toContain('if (operationEl) operationEl.hidden = false;');
    expect(fitBlock.indexOf("if (hostEl) hostEl.style.maxWidth = 'none';")).toBeLessThan(
      fitBlock.indexOf('if (!title.clientWidth) return;'),
    );
    // The operation gives way first; only then is the host capped.
    expect(fitBlock).toContain('if (operationEl) operationEl.hidden = !keepOperation;');
    expect(fitBlock.indexOf('if (operationEl) operationEl.hidden = !keepOperation;')).toBeLessThan(
      fitBlock.indexOf("hostEl.style.maxWidth = hostUsed + 'px';"),
    );
    // The path text is chosen once, from a pixel budget, by a pure planner.
    expect(fitBlock).toContain('const pathText = planTitlePathText(full, pool - hostUsed, measure);');
    // The path's own text is the last write, and nothing reads the DOM back
    // after it. The block that DID read the host back and deleted the path's
    // leading '…' whenever the host happened to CSS-ellipsise is gone: it
    // painted a complete-looking path across the whole 400-450px band.
    expect(fitBlock).toContain('pathEl.textContent = pathText;');
    expect(fitBlock).not.toContain('pathEl.textContent = endpoint;');
    expect(fitBlock).not.toContain('hostEl.scrollWidth > hostEl.clientWidth');
    expect(fitBlock.indexOf('pathEl.textContent = pathText;')).toBeGreaterThan(
      fitBlock.indexOf("hostEl.style.maxWidth = hostUsed + 'px';"),
    );
    // The three retry loops that each fixed one branch and broke another are gone.
    expect(fitBlock).not.toMatch(/\bwhile\s*\(/);
    expect(fitBlock).not.toContain('detailsTitlePathBudget');
  });

  test('the selection line follows the selection instead of naming a row that is no longer selected', () => {
    const showBlock = js.slice(js.indexOf('function showDetailsPanel('), js.indexOf('function closeDetailsPanel('));
    expect(showBlock).toContain('selectionStatusText = restored === summaryLine && summaryLine ? summaryLine : null;');
    expect(showBlock).toContain(
      "} else if (statusText && selectionStatusText && statusText.textContent === selectionStatusText) {",
    );
    expect(showBlock).toContain('setStatus(summaryLine);');
  });

  test('the panel exports a row-state seam instead of its mutable state object', () => {
    // A test that seeds panel state through the export block can silently
    // change how the panel behaves for every later test in the file.
    const exportBlock = js.slice(js.lastIndexOf('  return {'));
    expect(exportBlock).not.toMatch(/^\s{4}state,$/m);
    expect(js).toContain('function createTableRow(row, onClick, isTabStop, rowState) {');
    expect(js).toContain('const rowStateSource = rowState || state;');
    expect(js).toContain('const isSelected = rowStateSource.selectedRow === row || rowStateSource.selectedRows.has(row);');
    expect(js).toContain('const srch = rowStateSource.search;');
  });

  test('the summary strip states the protocol once, and both Headers panes defer to it', () => {
    // Response > Headers already dropped its repeated rows; Request > Headers
    // kept a Protocol row that said the same thing one line lower. Both now
    // fall back to a row only when the strip could not render the value.
    expect(js).toContain(
      "if (!summaryPlan.protocol) resInfoItems.push({ key: uiText('detailsInfoProtocol'), value: row.protocol || '' });",
    );
    expect(js).toContain(
      "...(summaryPlan.protocol ? [] : [{ key: uiText('detailsInfoProtocol'), value: row.protocol || '' }]),",
    );
    // Method and the GraphQL Operation are request-only facts; they stay.
    expect(js).toContain("{ key: uiText('detailsInfoMethod'), value: row.method || '' },");
    expect(js).toContain(
      "...(row.operation ? [{ key: uiText('detailsInfoOperation'), value: row.operation }] : []),",
    );
    expect(js).toContain("if (plan.protocol) addItem(plan.protocol, 'details-summary-protocol');");
  });

  test('the Columns menu groups its checkboxes and can reset to the defaults', () => {
    const menuBlock = js.slice(
      js.indexOf('const COLUMN_MENU_GROUPS'),
      js.indexOf("$('#thead').addEventListener('contextmenu'"),
    );
    expect(menuBlock).toContain("uiText('columnsSelectAll')");
    expect(menuBlock).toContain("uiText('columnsDeselectAll')");
    expect(menuBlock).toContain("uiText('columnsReset')");
    expect(menuBlock).toContain('applyDefaultColumnLayout(state.columns, DEFAULT_COLUMNS);');
    for (const key of ['columnsGroupIdentity', 'columnsGroupTiming', 'columnsGroupPayload']) {
      expect(menuBlock).toContain("key: '" + key + "'");
    }
    expect(menuBlock).toContain("groupHint.className = 'columns-preset-hint columns-group-hint';");
    expect(menuBlock).toContain("presetHint.textContent = uiText('columnsSavedView');");
    expect(js).not.toContain('Preset · columns + filters');
    // Anchored under the button and capped to the space below it.
    expect(js).toContain('const spaceBelow = Math.round(window.innerHeight - rect.bottom - POPUP_VIEWPORT_MARGIN);');
    expect(js).toContain("columnsContextMenu.style.maxHeight = spaceBelow + 'px';");
    expect(css).toContain('.columns-header-actions{');
  });

  test('the row menu leads with filters and keeps both copy groups behind disclosures', () => {
    const menuBlock = js.slice(js.indexOf('const openRowContextMenu = '), js.indexOf("tableWrap.addEventListener('contextmenu'"));
    const order = [
      "filterMenuLabel.textContent = uiText('menuFilter');",
      "createRowMenuButton(uiText(isMultiSelected ? 'menuDeselect' : 'menuSelect')",
      "colorRow.setAttribute('aria-label', uiText('menuHighlightColor'));",
      "createRowMenuButton(uiText('menuCompareTwo')",
      "createRowMenuButton(uiTextFormat('menuKeepSelected',",
      "createRowMenuButton(uiTextFormat('menuDeleteSelected',",
      "sanitizedCopyToggle.textContent = '▸ ' + sanitizedCopyLabel;",
      "fullCopyToggle.textContent = '▸ ' + fullCopyLabel;",
      "createRowMenuButton(uiText('menuResendUnchanged')",
      'showAccessiblePopupAt(contextMenu',
    ];
    const positions = order.map((marker) => menuBlock.indexOf(marker));
    expect(positions.every((position) => position > -1)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    // The domain pair stays one click away whichever cell was right-clicked.
    expect(menuBlock).toContain("quickFilterColumn && quickFilterColumn.id !== 'domain' && quickFilterDomain");
    expect(menuBlock).toContain("() => applyDomainQuickFilterTo(quickFilterDomainTarget.value, 'contains')");
    // Both copy groups share the disclosure pattern and keep the sanitized routing.
    expect(menuBlock).toContain('sanitizedCopyGroup.hidden = !expanding;');
    expect(menuBlock).toContain("sanitizedCopyGroup.setAttribute('role', 'group');");
    expect(menuBlock).toContain("copySanitizedAction(action, contextMenuRow, '', uiText(copiedKey));");
    expect(menuBlock).not.toContain("'Copy (sanitized)'");
    // Every string the menu paints goes through the dictionary, so the whole
    // menu is one language: no bare English literal is handed to a menu item.
    expect(menuBlock).not.toMatch(/createRowMenuButton\(\s*'/);
    for (const labelAssignment of [
      "filterMenuLabel.textContent = uiText('menuFilter');",
      "compareLabel.textContent = uiText('menuCompare');",
      "resendLabel.textContent = uiText('menuResend');",
      "          : uiText('menuHighlight');",
    ]) {
      expect(menuBlock).toContain(labelAssignment);
    }
  });

  test('keyword badges use text-safe palette variants split by theme', () => {
    // The light blocks must carry darker text-safe values; the dark blocks
    // keep the raw palette. Same fg/bg split the method badges already use.
    expect(css).toContain('--search-yellow-badge:#854d0e');
    expect(css).toContain('--search-yellow-badge:#fbbf24');
    expect(css).toContain('.row-state-badge--kw0{border-color:var(--search-yellow-badge);color:var(--search-yellow-badge)}');
    expect(css).not.toMatch(/\.row-state-badge--kw\d\{[^}]*color:var\(--search-yellow\)/);
  });
});

describe('panel density', () => {
  test('Settings offers Auto, Standard and Compact, Auto first, with translated help', () => {
    const select = html.match(/<select\b[^>]*id="densitySelect"[^>]*>/)[0];
    expect(select).toMatch(/aria-labelledby="densitySectionTitle"/);
    expect(select).toMatch(/aria-describedby="densityHelp"/);
    expect(html).toMatch(/<h3[^>]*id="densitySectionTitle"[^>]*data-i18n="settingsDensitySection"[^>]*>[^<]+<\/h3>/);
    const options = [
      '<option value="auto" data-i18n="settingsDensityAuto">Auto</option>',
      '<option value="standard" data-i18n="settingsDensityStandard">Standard</option>',
      '<option value="compact" data-i18n="settingsDensityCompact">Compact</option>',
    ].map((option) => html.indexOf(option));
    expect(options.every((index) => index > 0)).toBe(true);
    expect(options).toEqual([...options].sort((a, b) => a - b));
    expect(html).toMatch(/<p id="densityHelp" data-i18n="densityHelp">[^<]+<\/p>/);
    // Persisted like the theme, and followed live by the other page.
    expect(js).toContain("const DENSITY_KEY = 'networkPlus.density';");
    expect(js).toContain("const DENSITIES = ['auto', 'standard', 'compact'];");
    expect(js).toContain("loadStoredPref(DENSITY_KEY, 'Density', cb);");
    expect(js).toContain("saveStoredPref(DENSITY_KEY, 'Density', v);");
    expect(js).toContain('applyDensity(changes[DENSITY_KEY].newValue);');
    // Auto follows the panel height as DevTools is resized or redocked.
    expect(js).toContain("const SHORT_PANEL_MEDIA_QUERY = '(max-height: 360px)';");
    expect(js).toContain("query.addEventListener('change', syncDensity);");
    expect(js).toContain("document.documentElement.setAttribute('data-density', 'compact');");
  });

  test('compact tightens vertical space, keeps 24px targets and whole focus rings, and lays out the search panel by its width', () => {
    const rules = Array.from(css.matchAll(/^:root\[data-density="compact"\] ([^{]+)\{([^}]*)\}$/gm));
    expect(rules.length).toBeGreaterThanOrEqual(10);
    for (const [, selector, body] of rules) {
      // Nothing is hidden, moved, resized sideways or set in smaller type,
      // except that the open search panel lays out its own rows (below).
      const layout = selector.startsWith('.search-panel') ? /position|padding:|padding-inline|margin-inline|font|visibility|overflow/
        : /display|position|width|padding:|padding-inline|margin-inline|font|visibility|overflow/;
      expect([selector, layout.test(body)]).toEqual([selector, false]);
      for (const [, px] of body.matchAll(/min-height:(\d+)px/g)) expect([selector, Number(px)]).toEqual([selector, 24]);
      for (const [, offset] of body.matchAll(/outline-offset:(-?\d+)/g)) expect([selector, Number(offset)]).toEqual([selector, 0]);
    }
    for (const rule of [
      ':root[data-density="compact"] .topbar button{min-height:24px;padding-block:1px}',
      ':root[data-density="compact"] .analysis-bar button{min-height:24px;padding-block:1px}',
      ':root[data-density="compact"] .analysis-bar button:focus-visible{outline-offset:0}',
      ':root[data-density="compact"] .statusbar{padding-block:2px}',
      ':root[data-density="compact"] .title-row th{height:24px;padding-block:4px}',
      ':root[data-density="compact"] .grid tbody td{padding-block:2px}',
    ]) {
      expect(css).toContain(rule);
    }
    // The search panel puts its footer beside the keyword rows only when the
    // panel itself is wide enough, so a longer note never changes the layout.
    expect(css).toContain(':root[data-density="compact"] .search-panel{display:flex;flex-wrap:wrap;');
    expect(css).toMatch(/:root\[data-density="compact"\] \.search-panel\{[^}]*container-type:inline-size\}/);
    expect(css).toContain('@container (min-width:980px){');
    expect(js).toContain("searchPanel.style.display = shouldShow ? '' : 'none';");
    // The standard layout keeps its own rules unchanged.
    expect(css).toContain('.search-panel{padding:6px 8px;border-bottom:1px solid var(--border);');
    expect(css).toContain('.search-panel-footer{display:flex;align-items:center;gap:6px;margin-top:4px;flex-wrap:wrap}');
    expect(css).toContain('.topbar button{min-height:32px;padding:5px 12px;');
    expect(css).toContain('.analysis-bar button{display:inline-flex;min-height:28px;');
    expect(css).toContain('.grid tbody td{border-bottom:1px solid transparent;padding:3px 8px;line-height:1.4;');
  });
});
