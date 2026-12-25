/**
 * Network+ Web: the static site assembled by scripts/build-web.js.
 */

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const np = require('../panel.js');
const { CONTENT_SECURITY_POLICY, PANEL_FILES, WEB_FILES, buildWebSite, renderIndex } = require('../scripts/build-web');

const ROOT = path.join(__dirname, '..');
const read = (relative) => fs.readFileSync(path.join(ROOT, relative), 'utf8');
const sha256 = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');
const decodeHtml = (markup) =>
  markup
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');

describe('Network+ Web build', () => {
  let outDir;
  let result;
  let index;

  beforeAll(() => {
    outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'network-plus-web-build-'));
    result = buildWebSite({ outDir });
    index = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8');
  });

  afterAll(() => {
    fs.rmSync(outDir, { recursive: true, force: true });
  });

  test('writes exactly the panel runtime, the web layer and the page', () => {
    expect(result.files).toEqual(['.network-plus-web', '.nojekyll', 'index.html', ...PANEL_FILES, ...WEB_FILES].sort());
  });

  test('ships the panel files byte for byte', () => {
    for (const file of PANEL_FILES) {
      expect({ file, sha256: sha256(fs.readFileSync(path.join(outDir, file))) }).toEqual({
        file,
        sha256: sha256(fs.readFileSync(path.join(ROOT, file))),
      });
    }
  });

  test('keeps every element of panel.html and only adds to it', () => {
    const panelLines = read('panel.html').split('\n');
    const indexLines = new Set(index.split('\n'));
    const changed = panelLines.filter((line) => !indexLines.has(line));
    expect(changed).toEqual(['  <title>Network+</title>']);
  });

  test('loads the bootstrap before the panel and the web layer after it', () => {
    const scripts = Array.from(index.matchAll(/<script src="([^"]+)"><\/script>/g), (match) => match[1]);
    expect(scripts).toEqual([
      'web-boot.js',
      'vendor/fflate.js',
      'payload-search.js',
      'diagnostics.js',
      'panel.js',
      'trace-import.js',
      'web-app.js',
    ]);
    expect(index).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>/);
  });

  test('declares a policy that blocks every outgoing connection', () => {
    const policy = index.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"\/>/)[1];
    expect(policy).toBe(CONTENT_SECURITY_POLICY);
    const directives = Object.fromEntries(
      policy.split('; ').map((directive) => [directive.split(' ')[0], directive.split(' ').slice(1)]),
    );
    expect(directives['default-src']).toEqual(["'none'"]);
    expect(directives['connect-src']).toEqual(["'none'"]);
    expect(directives['script-src']).toEqual(["'self'"]);
    expect(directives['form-action']).toEqual(["'none'"]);
    expect(directives['base-uri']).toEqual(["'none'"]);
    // No directive names a remote host, a wildcard or an inline or eval script.
    expect(policy).not.toMatch(/https?:|\*|unsafe-eval|script-src[^;]*unsafe-inline/);
    // The policy must come before anything that could load.
    expect(index.indexOf('Content-Security-Policy')).toBeLessThan(index.indexOf('<link'));
  });

  test('loads nothing from another origin and embeds no tracker', () => {
    const loaded = Array.from(
      index.matchAll(
        /<(?:script|link|img|iframe|source|video|audio|embed|object)\b[^>]*?\s(?:src|href|data)="([^"]+)"/g,
      ),
      (match) => match[1],
    );
    expect(loaded.length).toBeGreaterThan(5);
    for (const url of loaded) {
      expect({ url, relative: !/^(?:[a-z][a-z0-9+.-]*:|\/\/|\/)/i.test(url) }).toEqual({ url, relative: true });
      expect(result.files).toContain(url);
    }
    for (const file of WEB_FILES) {
      const source = read(path.join('web', file));
      expect({
        file,
        match: source.match(/\bfetch\s*\(|XMLHttpRequest|sendBeacon|new WebSocket|EventSource|gtag|analytics\.js/)?.[0],
      }).toEqual({
        file,
        match: undefined,
      });
    }
  });

  test('links only to the stores, the repository and its documents', () => {
    const landing = read('web/landing.html');
    const links = Array.from(landing.matchAll(/<a\s[^>]*href="([^"]+)"[^>]*>/g));
    const readme = read('README.md');
    expect(links.map((match) => match[1]).sort()).toEqual([
      'https://chromewebstore.google.com/detail/mhidipnhdnonbjkfklcohmnnmfggjlpo',
      'https://github.com/Studio344/network-plus-extension',
      'https://github.com/Studio344/network-plus-extension/blob/main/docs/privacy.md',
      'https://github.com/Studio344/network-plus-extension/issues/new/choose',
      'https://microsoftedge.microsoft.com/addons/detail/network-for-devtools/dhmafmhaagefmichhmmkknapalhmlmal',
    ]);
    for (const [tag, href] of links) {
      // The store links are the ones version:check verifies in the README.
      if (/chromewebstore|microsoftedge/.test(href)) expect(readme).toContain(`(${href})`);
      expect(tag).toContain('target="_blank"');
      expect(tag).toContain('rel="noopener noreferrer"');
    }
  });

  test('has English and Japanese copy for every landing string', () => {
    const app = read('web/web-app.js');
    const block = (language) => {
      const start = app.indexOf(`    ${language}: {`);
      const end = app.indexOf('\n    },', start);
      return Array.from(app.slice(start, end).matchAll(/^ {6}'?([A-Za-z.-]+)'?:/gm), (match) => match[1]).sort();
    };
    const english = block('en');
    expect(english.length).toBeGreaterThan(30);
    expect(block('ja')).toEqual(english);

    const landing = read('web/landing.html');
    const used = Array.from(landing.matchAll(/data-web(?:-aria)?="([^"]+)"/g), (match) => match[1]);
    expect(used.length).toBeGreaterThan(20);
    for (const key of used) expect(english).toContain(key);
    // The static markup is the English copy, so the page reads correctly
    // before, and without, the script.
    for (const [, key, textContent] of landing.matchAll(/data-web="([^"]+)">([^<]*)</g)) {
      const quoted = app.match(new RegExp(`^ {6}'?${key}'?:\\s*\\n?\\s*(['"])(.*)\\1,$`, 'm'));
      expect({ key, text: decodeHtml(textContent) }).toEqual({ key, text: quoted[2].replace(/\\'/g, "'") });
    }
  });

  test('shows a sanitized-export illustration the sanitizer really produces', () => {
    const landing = read('web/landing.html');
    const [before, after] = Array.from(landing.matchAll(/<pre><code>([\s\S]*?)<\/code><\/pre>/g), (match) =>
      decodeHtml(match[1]).split('\n'),
    );
    const [method, target] = before[0].split(' ');
    const headers = before.slice(1).map((line) => {
      const separator = line.indexOf(': ');
      return { name: line.slice(0, separator), value: line.slice(separator + 2) };
    });
    const sanitized = np.sanitizeHar({
      log: {
        version: '1.2',
        creator: { name: 'fixture', version: '1' },
        entries: [
          {
            startedDateTime: '2026-12-24T01:00:00.000Z',
            time: 1,
            request: {
              method,
              url: 'https://api.example.test' + target,
              httpVersion: 'HTTP/2',
              headers,
              queryString: [],
              cookies: [],
              headersSize: -1,
              bodySize: 0,
            },
            response: {
              status: 200,
              statusText: 'OK',
              httpVersion: 'HTTP/2',
              headers: [],
              cookies: [],
              content: { size: 0, mimeType: 'application/json' },
              redirectURL: '',
              headersSize: -1,
              bodySize: 0,
            },
            cache: {},
            timings: { send: 0, wait: 1, receive: 0 },
          },
        ],
      },
    }).log.entries[0].request;
    const url = new URL(sanitized.url);
    const rendered = [
      `${sanitized.method} ${url.pathname}${decodeURIComponent(url.search)}`,
      ...sanitized.headers.map((header) => `${header.name}: ${header.value}`),
    ];
    expect(rendered).toEqual(after);
  });

  test('fails loudly when panel.html loses an anchor the page depends on', () => {
    const panel = read('panel.html');
    const landing = read('web/landing.html');
    expect(() => renderIndex(panel.replace('<script src="panel.js"></script>', ''), landing)).toThrow(/panel script/);
    expect(() => renderIndex(panel.replace('<body>\n', '<body>\n<body>\n'), landing)).toThrow(/body/);
  });

  test('refuses to replace a directory it does not own', () => {
    // dist/ also holds release archives; only dist/web is the build's own.
    expect(() => buildWebSite({ outDir: path.join(ROOT, 'scripts') })).toThrow(/refusing to replace/);
    const foreign = fs.mkdtempSync(path.join(os.tmpdir(), 'network-plus-web-foreign-'));
    try {
      fs.writeFileSync(path.join(foreign, 'keep.txt'), 'user data');
      expect(() => buildWebSite({ outDir: foreign })).toThrow(/refusing to replace/);
      expect(fs.readFileSync(path.join(foreign, 'keep.txt'), 'utf8')).toBe('user data');
    } finally {
      fs.rmSync(foreign, { recursive: true, force: true });
    }
  });

  test('publishes only on a confirmed manual run from main, with pinned actions and no force push', () => {
    const workflow = read('.github/workflows/web-pages.yml');
    const quality = read('.github/workflows/quality-gates.yml');

    // The only trigger is a manual dispatch; a merge publishes nothing.
    const triggers = workflow.slice(workflow.indexOf('\non:\n'), workflow.indexOf('\npermissions:'));
    expect(triggers).toContain('workflow_dispatch:');
    expect(triggers).not.toMatch(/^ {2}(?:push|pull_request|pull_request_target|schedule|release|workflow_run):/m);
    expect(workflow).toContain("if: github.ref == 'refs/heads/main' && inputs.confirm == 'publish'");

    // Read-only by default; the one job that pushes the branch asks for write.
    expect(workflow).toMatch(/\npermissions:\n {2}contents: read\n/);
    expect(workflow.match(/contents: write/g)).toHaveLength(1);
    expect(workflow).not.toMatch(/pages: write|id-token|secrets\./);

    // Every action is pinned to a commit the quality gates already use.
    const uses = Array.from(workflow.matchAll(/uses: (\S+)/g), (match) => match[1]);
    expect(uses).toHaveLength(2);
    for (const action of uses) {
      expect(action).toMatch(/^actions\/(?:checkout|setup-node)@[0-9a-f]{40}$/);
      expect(quality).toContain(action);
    }
    expect(workflow).toContain('persist-credentials: false');

    // No dependency runs beside the write token, and history is never rewritten.
    expect(workflow).not.toMatch(/npm (?:ci|install)|npx /);
    expect(workflow).not.toMatch(/--force|\s-f\s|\+gh-pages|push\s+--mirror/);
    expect(workflow).toContain('node scripts/build-web.js --out "$RUNNER_TEMP/site"');
  });

  test('keeps the site out of the extension package', () => {
    const packaged = read('scripts/check-extension-package.js');
    for (const file of WEB_FILES) expect(packaged).not.toContain(file);
    expect(read('panel.html')).not.toContain('web-boot.js');
  });
});
