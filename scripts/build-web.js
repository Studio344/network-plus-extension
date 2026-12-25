'use strict';

// Assembles Network+ Web, the static site, into dist/web.
//
// The site is the extension's own panel served as a plain web page: panel.html
// is the page, and panel.js, panel.css, payload-search.js, diagnostics.js and
// vendor/fflate.js are copied byte for byte. Only web/ is specific to the site.
// Keeping a single copy of the panel in Git means the web viewer cannot drift
// from the extension.

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DEFAULT_OUT_DIR = path.join(ROOT, 'dist', 'web');

// Copied unchanged from the extension. Paths are identical in the site.
const PANEL_FILES = Object.freeze([
  'diagnostics.js',
  'panel.css',
  'panel.js',
  'payload-search.js',
  'vendor/fflate.js',
  'icons/icon16.png',
  'icons/icon48.png',
  'icons/icon128.png',
  'assets/support-otter.png',
]);
// Site-only sources, flattened into the site root.
const WEB_FILES = Object.freeze(['web.css', 'web-boot.js', 'web-app.js', 'trace-import.js']);

// The page promises that an opened capture is never sent anywhere. This policy
// makes the browser enforce it: no fetch, XHR, WebSocket, beacon or form post
// can leave the page, and scripts, styles and workers load from the site only.
// GitHub Pages cannot set response headers, so the policy ships in a meta tag.
const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  'media-src data: blob:',
  'font-src data:',
  "worker-src 'self'",
  "connect-src 'none'",
  "object-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ');

const HEAD_ADDITIONS = [
  `<meta http-equiv="Content-Security-Policy" content="${CONTENT_SECURITY_POLICY}"/>`,
  '<meta name="referrer" content="no-referrer"/>',
  '<meta name="description" content="Open HAR, SAZ and Playwright trace files in your browser. The file is processed in the tab and never uploaded. Search, filter, inspect and export with secrets redacted."/>',
  '<link rel="icon" type="image/png" sizes="48x48" href="icons/icon48.png"/>',
].join('\n  ');

function replaceOnce(source, needle, replacement, label) {
  const first = source.indexOf(needle);
  if (first === -1 || source.indexOf(needle, first + needle.length) !== -1) {
    throw new Error(`build-web: expected exactly one "${label}" anchor in panel.html`);
  }
  return source.slice(0, first) + replacement + source.slice(first + needle.length);
}

// Every edit is anchored on text that must occur exactly once, so a change to
// panel.html that would silently drop the bootstrap, the policy or the landing
// fails the build instead.
function renderIndex(panelHtml, landingHtml) {
  let html = panelHtml;
  html = replaceOnce(html, '<meta charset="utf-8"/>', '<meta charset="utf-8"/>\n  ' + HEAD_ADDITIONS, 'charset');
  html = replaceOnce(
    html,
    '<title>Network+</title>',
    '<title>Network+ Web: open HAR, SAZ and Playwright traces in your browser</title>',
    'title',
  );
  html = replaceOnce(
    html,
    '<link rel="stylesheet" href="panel.css"/>',
    '<link rel="stylesheet" href="panel.css"/>\n  <link rel="stylesheet" href="web.css"/>',
    'panel stylesheet',
  );
  html = replaceOnce(html, '<body>\n', '<body>\n' + landingHtml.replace(/\s*$/, '\n'), 'body');
  html = replaceOnce(
    html,
    '<script src="vendor/fflate.js"></script>',
    '<script src="web-boot.js"></script>\n  <script src="vendor/fflate.js"></script>',
    'fflate script',
  );
  html = replaceOnce(
    html,
    '<script src="panel.js"></script>',
    '<script src="panel.js"></script>\n  <script src="trace-import.js"></script>\n  <script src="web-app.js"></script>',
    'panel script',
  );
  return html;
}

function buildWebSite({ root = ROOT, outDir = DEFAULT_OUT_DIR } = {}) {
  const resolvedOut = path.resolve(outDir);
  const relativeOut = path.relative(path.resolve(root), resolvedOut);
  const isDefaultOut = relativeOut === path.join('dist', 'web');
  if (fs.existsSync(resolvedOut)) {
    // Only ever clear a directory this script owns: dist/web, an empty one, or
    // one that a previous run marked. dist/ itself also holds release archives.
    const owned =
      isDefaultOut ||
      fs.readdirSync(resolvedOut).length === 0 ||
      fs.existsSync(path.join(resolvedOut, '.network-plus-web'));
    if (!owned) {
      throw new Error(`build-web: refusing to replace ${resolvedOut}; it was not created by this script`);
    }
    fs.rmSync(resolvedOut, { recursive: true, force: true });
  }
  fs.mkdirSync(resolvedOut, { recursive: true });

  const written = [];
  const write = (relative, content) => {
    const target = path.join(resolvedOut, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
    written.push(relative.split(path.sep).join('/'));
  };

  for (const file of PANEL_FILES) write(file, fs.readFileSync(path.join(root, file)));
  for (const file of WEB_FILES) write(file, fs.readFileSync(path.join(root, 'web', file)));
  write(
    'index.html',
    renderIndex(
      fs.readFileSync(path.join(root, 'panel.html'), 'utf8'),
      fs.readFileSync(path.join(root, 'web', 'landing.html'), 'utf8'),
    ),
  );
  // GitHub Pages runs Jekyll unless this file exists; the site needs no build.
  write('.nojekyll', '');
  write('.network-plus-web', '');
  return { outDir: resolvedOut, files: written.sort() };
}

if (require.main === module) {
  const outFlag = process.argv.indexOf('--out');
  const outDir = outFlag === -1 ? DEFAULT_OUT_DIR : process.argv[outFlag + 1];
  if (!outDir) throw new Error('build-web: --out needs a directory');
  const result = buildWebSite({ outDir });
  console.log(`Network+ Web: wrote ${result.files.length} files to ${path.relative(process.cwd(), result.outDir)}`);
}

module.exports = {
  CONTENT_SECURITY_POLICY,
  DEFAULT_OUT_DIR,
  PANEL_FILES,
  WEB_FILES,
  buildWebSite,
  renderIndex,
};
