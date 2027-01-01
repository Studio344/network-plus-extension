/**
 * Network+ Web: the static site assembled by scripts/build-web.js.
 */

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const np = require('../panel.js');
const vm = require('vm');
const {
  CONTENT_SECURITY_POLICY,
  PANEL_FILES,
  WEB_FILES,
  buildWebSite,
  renderIndex,
  renderPagesStylesheet,
} = require('../scripts/build-web');
const {
  INDEX,
  LANGUAGES,
  PAGE_CONTENT_SECURITY_POLICY,
  PAGES,
  SHOTS,
  SITE_URL,
  STORE_LINKS,
  SUPPORT_LINKS,
  TEAM_INTEREST_URL,
  TEAM_PAGE,
  escapeHtml,
  jsonLd,
  landingIllustration,
  pagePath,
  shotPath,
} = require('../scripts/web-pages');

const ROOT = path.join(__dirname, '..');
const read = (relative) => fs.readFileSync(path.join(ROOT, relative), 'utf8');
const sha256 = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');
const GUIDE_PATHS = PAGES.flatMap((page) => LANGUAGES.map((language) => pagePath(page.slug, language)));
const TEAM_PATHS = LANGUAGES.map((language) => pagePath(TEAM_PAGE.slug, language));
const SHOT_PATHS = Object.keys(SHOTS).map(shotPath);
// Every address the site may link to outside itself.
const OUTSIDE_LINKS = [
  STORE_LINKS.chrome,
  'https://github.com/Studio344/network-plus-extension',
  'https://github.com/Studio344/network-plus-extension/blob/main/docs/privacy.md',
  'https://github.com/Studio344/network-plus-extension/issues/new/choose',
  STORE_LINKS.edge,
  SUPPORT_LINKS.sponsors,
  SUPPORT_LINKS.gumroad,
];
const structuredData = (html) =>
  Array.from(html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g), (match) =>
    JSON.parse(match[1]),
  );
const attribute = (html, pattern) => (html.match(pattern) || [])[1];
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
    expect(result.files).toEqual(
      [
        '.network-plus-web',
        '.nojekyll',
        'index.html',
        'pages.css',
        'sitemap.xml',
        ...GUIDE_PATHS,
        ...TEAM_PATHS,
        ...SHOT_PATHS,
        ...PANEL_FILES,
        ...WEB_FILES,
      ].sort(),
    );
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
      'sample-capture.js',
      'web-app.js',
    ]);
    // The one element without a source is structured data, which cannot run.
    const inline = Array.from(index.matchAll(/<script(?![^>]*\ssrc=)[^>]*>/g), (match) => match[0]);
    expect(inline).toEqual(['<script type="application/ld+json">']);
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
        /<(?:script|link(?! rel="(?:canonical|alternate)")|img|iframe|source|video|audio|embed|object)\b[^>]*?\s(?:src|href|data)="([^"]+)"/g,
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

  test('links only to the stores, the repository and its documents, and the two donation pages', () => {
    const landing = read('web/landing.html');
    const all = Array.from(landing.matchAll(/<a\s[^>]*href="([^"]+)"[^>]*>/g));
    const readme = read('README.md');
    // The guides and the team-edition page are pages of this site and open in the same tab.
    const guides = all.filter(([, href]) => !/^https:/.test(href));
    expect(guides.map((match) => match[1])).toEqual([...PAGES, TEAM_PAGE].map((page) => pagePath(page.slug, 'en')));
    for (const [tag] of guides) expect(tag).not.toContain('target=');
    const links = all.filter(([, href]) => /^https:/.test(href));
    expect(Array.from(new Set(links.map((match) => match[1]))).sort()).toEqual([...OUTSIDE_LINKS].sort());
    // Each store is linked beside the drop area and again where recording is explained.
    for (const store of Object.values(STORE_LINKS)) {
      expect(links.filter(([, href]) => href === store)).toHaveLength(2);
    }
    expect(landing.indexOf('class="web-store-line"')).toBeLessThan(landing.indexOf('class="web-evidence"'));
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

  test('asks for support with the links the project already has, after everything a visitor came for', () => {
    const landing = read('web/landing.html');
    const funding = read('.github/FUNDING.yml');
    const panel = read('panel.html');
    expect(SUPPORT_LINKS.sponsors).toBe('https://github.com/sponsors/' + funding.match(/^github: (\S+)$/m)[1]);
    expect(funding).toContain(`custom: '${SUPPORT_LINKS.gumroad}'`);
    for (const href of Object.values(SUPPORT_LINKS)) {
      expect(panel).toContain(`href="${href}"`);
      expect(landing.split(`href="${href}"`)).toHaveLength(2);
    }
    // The store drafts name the same two pages in the text that goes to each store.
    for (const [file, marker] of [
      ['docs/chrome-web-store-submission.md', 'chrome-store-description'],
      ['docs/edge-addons-submission.md', 'store-description'],
    ]) {
      const listing = read(file).split(`<!-- ${marker}:start -->`)[1].split(`<!-- ${marker}:end -->`)[0];
      expect(listing).toContain('Every feature is free, with or without a contribution.');
      for (const href of Object.values(SUPPORT_LINKS)) expect(listing).toContain(`(${href})`);
    }
    const app = read('web/web-app.js');
    const pages = [
      ['en', landing],
      ...[...PAGES, TEAM_PAGE].flatMap((page) =>
        LANGUAGES.map((language) => [
          language,
          fs.readFileSync(path.join(outDir, pagePath(page.slug, language)), 'utf8'),
        ]),
      ),
    ];
    for (const [language, html] of pages) {
      const section = html.match(/<section class="web-support"[\s\S]*?<\/section>/)[0];
      expect(html.lastIndexOf('<section')).toBe(html.indexOf(section));
      // It says first that nothing is withheld, in the words of the landing, and has no button.
      const body = decodeHtml(section.match(/<p[^>]*>([^<]+)<\/p>/)[1]);
      expect(body).toMatch(language === 'en' ? /^Every feature of Network\+ is free/ : /^Network\+ は全機能を無料で/);
      expect(app).toContain(body);
      expect(section).not.toMatch(/<button|web-button|<img/);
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

  test('describes the viewer to search engines and link previews without claiming a rating', () => {
    expect(attribute(index, /<link rel="canonical" href="([^"]+)"\/>/)).toBe(SITE_URL);
    expect(attribute(index, /<meta property="og:url" content="([^"]+)"\/>/)).toBe(SITE_URL);
    expect(attribute(index, /<meta property="og:title" content="([^"]+)"\/>/)).toBe(
      attribute(index, /<title>([^<]+)<\/title>/),
    );
    expect(attribute(index, /<meta property="og:description" content="([^"]+)"\/>/)).toBe(
      attribute(index, /<meta name="description" content="([^"]+)"\/>/),
    );
    // The same limits as the guide pages: short enough not to be cut in a result list.
    expect(Array.from(INDEX.title).length).toBeLessThanOrEqual(65);
    expect(Array.from(INDEX.description).length).toBeLessThanOrEqual(160);
    const image = attribute(index, /<meta property="og:image" content="([^"]+)"\/>/);
    expect(image.startsWith(SITE_URL)).toBe(true);
    expect(result.files).toContain(image.slice(SITE_URL.length));
    const [application] = structuredData(index);
    expect(application).toMatchObject({
      '@context': 'https://schema.org',
      '@type': 'WebApplication',
      name: 'Network+ Web',
      url: SITE_URL,
      isAccessibleForFree: true,
    });
    expect(JSON.stringify(application)).not.toMatch(/aggregateRating|ratingValue|review/i);
    // The policy still comes before anything that could load.
    expect(index.indexOf('Content-Security-Policy')).toBeLessThan(index.indexOf('<link'));
  });

  describe('guide pages', () => {
    const guides = () =>
      PAGES.flatMap((page) =>
        LANGUAGES.map((language) => ({
          page,
          language,
          path: pagePath(page.slug, language),
          html: fs.readFileSync(path.join(outDir, pagePath(page.slug, language)), 'utf8'),
        })),
      );
    // Where a relative address on a page points, as a file of the site.
    const resolve = (from, href) => {
      const target = path.posix.join(path.posix.dirname(from), href.split(/[?#]/)[0]);
      return target === './' ? 'index.html' : target;
    };

    test('each has its own title, description, canonical address and language alternates', () => {
      const titles = new Set();
      const descriptions = new Set();
      for (const { page, language, path: file, html } of guides()) {
        const copy = page[language];
        expect(html).toContain(`<html lang="${language}">`);
        expect(decodeHtml(attribute(html, /<title>([^<]+)<\/title>/))).toBe(copy.title);
        expect(decodeHtml(attribute(html, /<meta name="description" content="([^"]+)"\/>/))).toBe(copy.description);
        expect(attribute(html, /<link rel="canonical" href="([^"]+)"\/>/)).toBe(SITE_URL + file);
        expect(attribute(html, /<meta property="og:url" content="([^"]+)"\/>/)).toBe(SITE_URL + file);
        for (const code of LANGUAGES) {
          expect(html).toContain(
            `<link rel="alternate" hreflang="${code}" href="${SITE_URL + pagePath(page.slug, code)}"/>`,
          );
        }
        expect(html).toContain(`hreflang="x-default" href="${SITE_URL + pagePath(page.slug, 'en')}"`);
        expect(html.match(/<h1[ >]/g)).toHaveLength(1);
        expect(html).toContain(`>${copy.heading}</h1>`);
        titles.add(copy.title);
        descriptions.add(copy.description);
        // Short enough not to be cut in a result list.
        const limit = language === 'ja' ? { title: 45, description: 90 } : { title: 65, description: 160 };
        expect({ file, title: Array.from(copy.title).length <= limit.title }).toEqual({ file, title: true });
        expect({ file, description: Array.from(copy.description).length <= limit.description }).toEqual({
          file,
          description: true,
        });
      }
      expect(titles.size).toBe(GUIDE_PATHS.length);
      expect(descriptions.size).toBe(GUIDE_PATHS.length);
    });

    test('are named on the landing as they name themselves', () => {
      const app = read('web/web-app.js');
      for (const page of PAGES) {
        const key = 'guide' + page.slug.replace(/(^|-)([a-z])/g, (match, dash, letter) => letter.toUpperCase());
        for (const language of LANGUAGES) {
          const block = app.slice(app.indexOf(`    ${language}: {`));
          const value = (name) => block.match(new RegExp(`^ {6}${name}: '([^']+)',$`, 'm'))[1];
          expect({ key, language, name: value(key + 'Title'), summary: value(key) }).toEqual({
            key,
            language,
            name: page[language].name,
            summary: page[language].summary,
          });
        }
      }
    });

    test('pair every term with a description and show a picture of the stated size', () => {
      for (const { path: file, html } of guides()) {
        expect({ file, terms: html.match(/<dt>/g).length }).toEqual({ file, terms: html.match(/<dd>/g).length });
      }
      for (const shot of SHOT_PATHS) {
        const png = fs.readFileSync(path.join(outDir, shot));
        expect(png.subarray(1, 4).toString('latin1')).toBe('PNG');
        // The size the pages and the share tags declare.
        expect({ shot, width: png.readUInt32BE(16), height: png.readUInt32BE(20) }).toEqual({
          shot,
          width: 1280,
          height: 800,
        });
      }
    });

    test('escape what goes into markup and structured data', () => {
      expect(escapeHtml('a < b & "c" > d')).toBe('a &lt; b &amp; &quot;c&quot; &gt; d');
      const block = jsonLd({ text: '</script><script>alert(1)</script>' });
      expect(block.match(/<\/script>/g)).toHaveLength(1);
      expect(JSON.parse(block.replace(/^<script[^>]*>|<\/script>$/g, '')).text).toBe(
        '</script><script>alert(1)</script>',
      );
    });

    test('fail the build when the landing illustration moves or gains a nested block', () => {
      const landing = read('web/landing.html');
      expect(landingIllustration(landing, 'ja')).toContain('<figcaption>開いた記録</figcaption>');
      expect(() => landingIllustration(landing.replace('class="web-evidence-pair"', 'class="moved"'), 'en')).toThrow(
        /illustration/,
      );
      expect(() =>
        landingIllustration(
          landing.replace('<div class="web-evidence-pair">', '<div class="web-evidence-pair"><div>'),
          'en',
        ),
      ).toThrow(/illustration/);
      expect(() => landingIllustration(landing.replace('>In the file you share<', '>Shared<'), 'en')).toThrow(
        /evidenceAfter/,
      );
    });

    test('say the same things in English and Japanese', () => {
      for (const page of PAGES) {
        expect(Object.keys(page.ja).sort()).toEqual(Object.keys(page.en).sort());
        for (const key of ['steps', 'facts', 'limits', 'faq']) {
          expect({ slug: page.slug, key, length: page.ja[key].length }).toEqual({
            slug: page.slug,
            key,
            length: page.en[key].length,
          });
        }
      }
    });

    test('run no script and load only files of this site', () => {
      for (const { path: file, html } of guides()) {
        expect(attribute(html, /<meta http-equiv="Content-Security-Policy" content="([^"]+)"\/>/)).toBe(
          PAGE_CONTENT_SECURITY_POLICY,
        );
        expect(html.indexOf('Content-Security-Policy')).toBeLessThan(html.indexOf('<link'));
        const scripts = Array.from(html.matchAll(/<script[^>]*>/g), (match) => match[0]);
        expect(scripts).toEqual(['<script type="application/ld+json">']);
        expect(html).not.toMatch(/\son[a-z]+=|javascript:|<iframe|<form|<style|\sstyle=/i);
        const loaded = Array.from(
          html.matchAll(/<(?:link rel="(?:stylesheet|icon)"|img)[^>]*?\s(?:src|href)="([^"]+)"/g),
          (match) => match[1],
        );
        expect(loaded.length).toBeGreaterThanOrEqual(4);
        for (const url of loaded) {
          expect({ file, url, built: result.files.includes(resolve(file, url)) }).toEqual({ file, url, built: true });
        }
      }
      expect(PAGE_CONTENT_SECURITY_POLICY).not.toMatch(/https?:|\*|unsafe|script-src|connect-src/);
    });

    test('link into the viewer, to the other guides and to the same outside addresses as the landing', () => {
      const readme = read('README.md');
      for (const { page, language, path: file, html } of guides()) {
        const links = Array.from(html.matchAll(/<a\s[^>]*href="([^"]+)"[^>]*>/g));
        const outside = links.filter(([, href]) => /^[a-z][a-z0-9+.-]*:/i.test(href));
        expect(Array.from(new Set(outside.map((match) => match[1]))).sort()).toEqual([...OUTSIDE_LINKS].sort());
        for (const [tag, href] of outside) {
          if (/chromewebstore|microsoftedge/.test(href)) expect(readme).toContain(`(${href})`);
          expect(tag).toContain('target="_blank"');
          expect(tag).toContain('rel="noopener noreferrer"');
        }
        const inside = links.filter((link) => !outside.includes(link)).map((match) => decodeHtml(match[1]));
        const viewer = (language === 'en' ? './' : '../') + '?lang=' + language;
        // The way into the viewer keeps the language of the page, and one link opens the sample.
        expect(inside.filter((href) => href === viewer).length).toBeGreaterThanOrEqual(2);
        expect(inside.filter((href) => href === viewer + '&sample=1')).toHaveLength(1);
        const targets = inside.map((href) => resolve(file, href));
        for (const [position, target] of targets.entries()) {
          expect({ file, href: inside[position], built: result.files.includes(target) }).toEqual({
            file,
            href: inside[position],
            built: true,
          });
        }
        for (const other of PAGES.filter((candidate) => candidate !== page)) {
          expect(targets).toContain(pagePath(other.slug, language));
        }
        for (const code of LANGUAGES) expect(targets).toContain(pagePath(page.slug, code));
        expect(targets).toContain(pagePath(TEAM_PAGE.slug, language));
      }
    });

    test('carry structured data that matches what the page shows', () => {
      for (const { page, language, path: file, html } of guides()) {
        const [data] = structuredData(html);
        expect(data['@context']).toBe('https://schema.org');
        const byType = Object.fromEntries(data['@graph'].map((node) => [node['@type'], node]));
        expect(Object.keys(byType).sort()).toEqual(['FAQPage', 'WebApplication', 'WebPage']);
        expect(byType.WebPage).toMatchObject({
          url: SITE_URL + file,
          name: page[language].title,
          description: page[language].description,
          inLanguage: language,
        });
        expect(byType.WebPage.primaryImageOfPage.url).toBe(SITE_URL + shotPath(page.shot));
        expect(byType.WebApplication.url).toBe(SITE_URL);
        expect(byType.FAQPage.mainEntity.length).toBeGreaterThanOrEqual(3);
        // Marked-up answers have to be on the page as written.
        const text = decodeHtml(html);
        for (const question of byType.FAQPage.mainEntity) {
          expect(html).toContain(`<dt>${question.name}</dt>`);
          expect(text).toContain(question.acceptedAnswer.text);
        }
        expect(JSON.stringify(data)).not.toMatch(/aggregateRating|ratingValue|review/i);
      }
    });

    test('claim nothing the viewer does not do', () => {
      for (const { html } of guides()) {
        const text = decodeHtml(html.replace(/<script[\s\S]*?<\/script>/g, ''));
        // No popularity, ranking or guarantee wording, and no user or review counts.
        expect(text).not.toMatch(/\b(?:best|fastest|trusted by|guarantee[sd]?|users? love|award)\b|#1|100%/i);
        expect(text).not.toMatch(/最高|最速|No\.?\s?1|ナンバーワン|保証します|業界/);
        expect(text).not.toMatch(/\b\d[\d,]*\+?\s+(?:users|installs|reviews|downloads)\b/i);
      }
      // The limits quoted on the SAZ page are the ones the panel enforces.
      const panel = read('panel.js');
      expect(panel).toContain('const MAX_SAZ_SOURCE_BYTES = 32 * 1024 * 1024;');
      expect(panel).toContain('const MAX_SAZ_ARCHIVE_ENTRIES = 20000;');
      expect(panel).toContain('const MAX_SAZ_TOTAL_UNCOMPRESSED_BYTES = 64 * 1024 * 1024;');
      for (const language of LANGUAGES) {
        const limits = PAGES.find((page) => page.slug === 'saz-viewer')[language].limits.join(' ');
        expect(limits).toMatch(/32 MiB.*20,000.*64 MiB/);
        // One larger message refuses the whole archive, and a larger body stays compressed.
        expect(limits).toMatch(/\b4 MiB, the archive does not open|\b4 MiBを超える[^。]+開けません/);
        expect(limits).toMatch(/16 MiB/);
      }
      expect(panel).toContain('const MAX_SAZ_ENTRY_BYTES = 4 * 1024 * 1024;');
      expect(panel).toContain('const MAX_SAZ_DECODED_BODY_BYTES = 16 * 1024 * 1024;');
      // A browser can leave cookies and tokens out of the HAR it saves, so no page says they are always there.
      const sanitizerPage = PAGES.find((page) => page.slug === 'har-sanitizer');
      expect(sanitizerPage.en.lead).toMatch(/^A HAR can hold /);
      expect(sanitizerPage.ja.lead).toContain('入っていることがあります');
      // Trace import is not yet checked against a recorded archive (docs/web.md), so no guide promises it.
      // (The viewer's own description, repeated in the structured data, already named traces.)
      for (const { path: file, html } of guides()) {
        const shown = html.replace(/<script[\s\S]*?<\/script>/g, '');
        expect({ file, playwright: /Playwright/i.test(shown) }).toEqual({ file, playwright: false });
      }
      // The illustration on the sanitizer page is the landing's own, captions included.
      const app = read('web/web-app.js');
      for (const language of LANGUAGES) {
        const sanitizer = fs.readFileSync(path.join(outDir, pagePath('har-sanitizer', language)), 'utf8');
        const block = app.slice(app.indexOf(`    ${language}: {`));
        for (const key of ['evidenceBefore', 'evidenceAfter']) {
          const caption = block.match(new RegExp(`^ {6}${key}: '([^']+)',$`, 'm'))[1];
          expect(sanitizer).toContain(`<figcaption>${caption}</figcaption>`);
        }
        expect(sanitizer).toContain('<b>[REDACTED]</b>');
      }
    });

    test('are listed in the sitemap with the viewer', () => {
      const sitemap = fs.readFileSync(path.join(outDir, 'sitemap.xml'), 'utf8');
      const listed = Array.from(sitemap.matchAll(/<loc>([^<]+)<\/loc>/g), (match) => match[1]);
      expect(listed.sort()).toEqual(
        [SITE_URL, ...[...GUIDE_PATHS, ...TEAM_PATHS].map((file) => SITE_URL + file)].sort(),
      );
    });

    test('take their colors from the panel, and fail the build when the panel moves them', () => {
      const pagesCss = fs.readFileSync(path.join(outDir, 'pages.css'), 'utf8');
      const panelCss = read('panel.css');
      const light = panelCss.match(/\n:root\{\n {2}(--bg:[^;]+;)/)[1];
      const dark = panelCss.match(/prefers-color-scheme: dark\)\{:root\{\n {2}(--bg:[^;]+;)/)[1];
      expect(light).not.toBe(dark);
      expect(pagesCss).toContain(light);
      expect(pagesCss).toContain(dark);
      expect(pagesCss).toContain(read('web/pages.css'));
      expect(() => renderPagesStylesheet(panelCss.replace('\n:root{', '\nhtml{'), '')).toThrow(/theme variables/);
      // Every variable the guide pages use is one the panel defines.
      const used = new Set(
        Array.from((read('web/web.css') + read('web/pages.css')).matchAll(/var\((--[a-z0-9-]+)/g), (match) => match[1]),
      );
      expect(used.size).toBeGreaterThan(8);
      for (const name of used) {
        expect({ name, defined: pagesCss.includes(name + ':') }).toEqual({ name, defined: true });
      }
    });
  });

  describe('team-edition page', () => {
    const pages = () =>
      LANGUAGES.map((language) => {
        const file = pagePath(TEAM_PAGE.slug, language);
        const html = fs.readFileSync(path.join(outDir, file), 'utf8');
        const shown = decodeHtml(html.replace(/<script[\s\S]*?<\/script>/g, ''));
        return { language, file, html, shown, copy: TEAM_PAGE[language] };
      });

    test('has its own metadata in both languages and is indexable', () => {
      for (const { language, file, html, copy } of pages()) {
        expect(html).toContain(`<html lang="${language}">`);
        expect(decodeHtml(attribute(html, /<title>([^<]+)<\/title>/))).toBe(copy.title);
        expect(decodeHtml(attribute(html, /<meta name="description" content="([^"]+)"\/>/))).toBe(copy.description);
        expect(attribute(html, /<link rel="canonical" href="([^"]+)"\/>/)).toBe(SITE_URL + file);
        expect(attribute(html, /<meta property="og:url" content="([^"]+)"\/>/)).toBe(SITE_URL + file);
        for (const code of LANGUAGES) {
          expect(html).toContain(`hreflang="${code}" href="${SITE_URL + pagePath(TEAM_PAGE.slug, code)}"`);
        }
        const limit = language === 'ja' ? { title: 45, description: 90 } : { title: 65, description: 160 };
        expect(Array.from(copy.title).length).toBeLessThanOrEqual(limit.title);
        expect(Array.from(copy.description).length).toBeLessThanOrEqual(limit.description);
        expect(html.match(/<h1[ >]/g)).toHaveLength(1);
        expect(html).not.toMatch(/noindex/);
        const [data] = structuredData(html);
        // No application and no offer: there is nothing to install or buy.
        expect(data['@graph'].map((node) => node['@type'])).toEqual(['WebPage', 'FAQPage']);
        expect(data['@graph'][0]).not.toHaveProperty('primaryImageOfPage');
        expect(html).not.toContain('<figure');
        for (const question of data['@graph'][1].mainEntity) {
          expect(decodeHtml(html)).toContain(question.acceptedAnswer.text);
        }
      }
    });

    test('says it is only under consideration and names no price or date', () => {
      for (const { language, shown, copy } of pages()) {
        const undecided = language === 'en' ? /under consideration|are considering/ : /検討/;
        for (const text of [copy.title, copy.description, copy.heading, copy.lead]) expect(text).toMatch(undecided);
        expect(copy.lead).toMatch(language === 'en' ? /does not exist yet/ : /まだ提供していません/);
        expect(shown).toContain(
          language === 'en' ? 'No price and no release date' : '価格と提供時期は決まっていません',
        );
        expect(shown).not.toMatch(/[$€£¥]|\b(?:USD|JPY|EUR)\b|\d\s*円|per (?:seat|user|month)|月額|coming soon|近日/i);
        expect(shown).not.toMatch(/\b(?:best|fastest|trusted by|guarantee[sd]?|award)\b|最高|最速|保証します/i);
      }
      expect(Object.keys(TEAM_PAGE.ja).sort()).toEqual(Object.keys(TEAM_PAGE.en).sort());
      for (const key of ['facts', 'status', 'steps', 'faq']) {
        expect(TEAM_PAGE.ja[key]).toHaveLength(TEAM_PAGE.en[key].length);
      }
    });

    test('registers interest only through the public issue form, and collects nothing itself', () => {
      const form = TEAM_INTEREST_URL.match(/\/issues\/new\?template=([a-z-]+\.yml)$/)[1];
      expect(fs.existsSync(path.join(ROOT, '.github/ISSUE_TEMPLATE', form))).toBe(true);
      for (const { language, html, copy } of pages()) {
        const links = Array.from(html.matchAll(/<a\s[^>]*href="([^"]+)"[^>]*>/g)).filter(([, href]) =>
          /^[a-z][a-z0-9+.-]*:/i.test(href),
        );
        const { chrome, edge } = STORE_LINKS;
        expect(Array.from(new Set(links.map((match) => match[1]))).sort()).toEqual(
          [TEAM_INTEREST_URL, ...OUTSIDE_LINKS.filter((href) => href !== chrome && href !== edge)].sort(),
        );
        for (const [tag] of links) expect(tag).toContain('target="_blank" rel="noopener noreferrer"');
        expect(html).toContain(PAGE_CONTENT_SECURITY_POLICY);
        expect(html).not.toMatch(/<form|<input|<textarea|<iframe|mailto:|\son[a-z]+=|\sstyle=/i);
        // The visitor learns that the post is public before leaving the page.
        expect(copy.registerNote).toMatch(language === 'en' ? /public/ : /公開/);
        // The form cannot be submitted without its confirmations, so the steps name them.
        expect(read('.github/ISSUE_TEMPLATE/' + form)).toMatch(/- label: [^\n]+\n\s+required: true/);
        expect(copy.steps.join(' ')).toMatch(language === 'en' ? /tick the confirmations/ : /確認欄にチェック/);
      }
    });
  });

  describe('sample capture', () => {
    const loadSample = () => {
      const window = { btoa: (text) => Buffer.from(text, 'binary').toString('base64') };
      vm.runInNewContext(read('web/sample-capture.js'), { window, URL });
      // Through JSON, as the page hands it to the panel, and out of the other realm.
      return {
        fileName: window.NetworkPlusSample.fileName,
        har: JSON.parse(JSON.stringify(window.NetworkPlusSample.har)),
      };
    };

    test('is a made-up HAR on reserved hosts with the cases the landing names', () => {
      const sample = loadSample();
      expect(sample.fileName).toBe('network-plus-sample.har');
      const { entries } = sample.har.log;
      expect(sample.har.log.version).toBe('1.2');
      expect(entries).toHaveLength(12);
      for (const entry of entries) {
        expect(new URL(entry.request.url).hostname).toMatch(/\.example\.test$/);
        expect(Number.isNaN(Date.parse(entry.startedDateTime))).toBe(false);
        const phases = Object.values(entry.timings).filter((phase) => phase >= 0);
        expect(entry.time).toBe(phases.reduce((sum, phase) => sum + phase, 0));
        expect(entry.response.content.size).toBe(Buffer.byteLength(entry.response.content.text));
      }
      // A slow request, a failed order and an expired token.
      expect(entries.map((entry) => entry.response.status)).toEqual(expect.arrayContaining([503, 401, 404, 201]));
      expect(Math.max(...entries.map((entry) => entry.timings.wait))).toBeGreaterThan(2000);
      expect(JSON.stringify(sample.har)).toContain('token_expired');
    });

    test('has its tokens and cookie removed by the sanitized export', () => {
      const sample = loadSample();
      const raw = JSON.stringify(sample.har);
      const secrets = Array.from(
        new Set(
          sample.har.log.entries.flatMap((entry) =>
            entry.request.headers
              .filter((header) => /^(?:authorization|cookie)$/.test(header.name))
              .map((header) => header.value.replace(/^Bearer |^sid=|; theme=dark$/g, '')),
          ),
        ),
      );
      expect(secrets).toHaveLength(3);
      const refresh = JSON.parse(
        sample.har.log.entries.find((entry) => /oauth/.test(entry.request.url)).request.postData.text,
      ).refresh_token;
      secrets.push(refresh);
      const sanitized = JSON.stringify(np.sanitizeHar(JSON.parse(raw)));
      // The values are built when the script runs; the file holds none of them.
      const source = read('web/sample-capture.js');
      for (const secret of secrets) {
        expect(secret.length).toBeGreaterThanOrEqual(40);
        expect(raw).toContain(secret);
        expect(sanitized).not.toContain(secret);
        expect(source).not.toContain(secret);
      }
    });
  });

  test('says which bodies a sanitized export leaves out, as the sanitizer does', () => {
    const entry = (mimeType, text, extra = {}) => ({
      request: { method: 'GET', url: 'https://api.example.test/', headers: [] },
      response: { status: 200, headers: [], content: { size: text.length, mimeType, text } },
      ...extra,
    });
    const json = '{"ok":true}';
    const cases = [
      // [the word the copy uses in English and in Japanese, an entry, whether its body is kept]
      ['JSON', 'JSON', entry('application/json', json), true],
      ['URL-encoded form', 'URLエンコード形式のフォーム', entry('application/x-www-form-urlencoded', 'page=1'), true],
      ['plain-text', 'プレーンテキスト', entry('text/plain', 'ok'), false],
      ['HTML', 'HTML', entry('text/html', '<p>ok</p>'), false],
      ['XML', 'XML', entry('application/xml', '<ok/>'), false],
      ['CSS', 'CSS', entry('text/css', 'p{margin:0}'), false],
      ['JavaScript', 'JavaScript', entry('text/javascript', 'ok()'), false],
      // Well under the size limit, but more values than the sanitizer walks.
      [
        'JSON with very many values',
        '値が非常に多いJSON',
        entry('application/json', JSON.stringify(Array(6000).fill(1))),
        false,
      ],
      [
        'WebSocket messages',
        'WebSocketのメッセージ',
        entry('application/json', json, { _webSocketMessages: [{ type: 'send', time: 1, opcode: 1, data: 'ok' }] }),
        false,
      ],
    ];
    const { entries } = np.sanitizeHar({ log: { version: '1.2', entries: cases.map(([, , source]) => source) } }).log;
    expect(entries.map(({ response }) => typeof response.content.text === 'string')).toEqual(
      cases.map(([, , , kept]) => kept),
    );
    expect(JSON.stringify(entries)).not.toContain('_webSocketMessages');

    // A JSON body past the limit is left out too, so the copy states the limit.
    const sizeLimit = np.MAX_SANITIZED_BODY_BYTES;
    const large = entry('application/json', JSON.stringify({ note: 'ok '.repeat(sizeLimit / 3) }));
    const [{ response }] = np.sanitizeHar({ log: { version: '1.2', entries: [large] } }).log.entries;
    expect(response.content).not.toHaveProperty('text');

    const app = read('web/web-app.js');
    const sanitizer = PAGES.find((page) => page.slug === 'har-sanitizer');
    for (const language of LANGUAGES) {
      const block = app.slice(app.indexOf(`    ${language}: {`));
      const landing = block.match(/^ {6}factShare:\s*'([^']+)',$/m)[1];
      const guide = sanitizer[language].facts.map(([, detail]) => detail).join(' ');
      for (const copy of [landing, guide]) {
        const sentence =
          copy.match(language === 'en' ? /Only JSON[^.]+\./ : /本文は[^。]+だけを残し[^。]+。/)?.[0] || '';
        const [keeps, leavesOut] = sentence.split(language === 'en' ? ':' : '残し');
        expect(keeps).toContain(`${sizeLimit / 1024} KiB`);
        for (const [english, japanese, , kept] of cases) {
          expect(kept ? keeps : leavesOut).toContain(language === 'en' ? english : japanese);
        }
      }
    }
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
