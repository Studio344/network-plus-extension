'use strict';

const { execFileSync, spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { version: CURRENT_VERSION } = require('../package.json');
const { EXPECTED_RELEASE_SHA256 } = require('../scripts/check-store-readiness');
const { CUT_FILES, isNewer, parseArgs } = require('../scripts/cut-release');

const ROOT = path.join(__dirname, '..');
const CHROME_DOSSIER = 'docs/chrome-web-store-submission.md';
const EDGE_DOSSIER = 'docs/edge-addons-submission.md';
const CHANGELOG = 'docs/CHANGELOG.md';
const ENTRY = '- ✨ **A thing** — It was added.';
const PLACEHOLDER = '- No changes have been recorded since';
const EVIDENCE_ROW = /^\| \[(?:Public )?v\d+\.\d+\.\d+ release\]/;
const temporaryDirectories = [];

const git = (root, ...args) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.test', ...args], {
    cwd: root,
    encoding: 'utf8',
  }).trim();
const read = (root, file) => fs.readFileSync(path.join(root, file), 'utf8');
const commit = (root) => git(root, 'commit', '--quiet', '--no-verify', '--no-gpg-sign', '--all', '--message', 'change');
const edit = (root, file, change) => fs.writeFileSync(path.join(root, file), change(read(root, file)));
const cut = (root, ...args) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, ['scripts/cut-release.js', ...args], {
    cwd: root,
    encoding: 'utf8',
  });
  return { status, stdout, stderr };
};

// A repository released at the current version, with one entry to release.
let template;
const createTemplate = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'network-plus-cut-template-'));
  template = root;
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' })
    .split('\0')
    .filter((file) => file && !/^(?:\.|tests\/|docs\/media\/|web\/)/.test(file))
    .filter((file) => fs.lstatSync(path.join(ROOT, file)).isFile());
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.copyFileSync(path.join(ROOT, file), path.join(root, file));
  }
  fs.writeFileSync(path.join(root, '.gitignore'), 'dist/\n');
  edit(root, CHANGELOG, (text) => text.replace(/^## Unreleased\n[\s\S]*?(?=^## )/m, `## Unreleased\n\n${ENTRY}\n\n`));
  // The real table may already record the current version; the cases add that row themselves.
  edit(root, EDGE_DOSSIER, (text) =>
    text
      .split('\n')
      .filter((line) => !(EVIDENCE_ROW.test(line) && line.includes(`v${CURRENT_VERSION} release]`)))
      .join('\n'),
  );
  git(root, 'init', '--quiet');
  git(root, 'add', '--all');
  commit(root);
  git(root, 'tag', `v${CURRENT_VERSION}`);
};

// Each case gets its own copy of it.
const createRepository = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'network-plus-cut-'));
  temporaryDirectories.push(root);
  fs.cpSync(template, root, { recursive: true });
  return root;
};

beforeAll(createTemplate);

afterAll(() => {
  if (template) fs.rmSync(template, { recursive: true, force: true });
});

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

describe('release cut', () => {
  test('moves every version and digest to the new archive and commits nothing', () => {
    const root = createRepository();
    const head = git(root, 'rev-parse', 'HEAD');
    const oldRows = read(root, EDGE_DOSSIER)
      .split('\n')
      .filter((line) => EVIDENCE_ROW.test(line));

    const result = cut(root, '99.0.0', '--date', '2030-01-02');

    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(git(root, 'rev-parse', 'HEAD')).toBe(head);
    expect(git(root, 'diff', '--name-only').split('\n').sort()).toEqual([...CUT_FILES].sort());

    const archive = fs.readFileSync(path.join(root, 'dist/network-plus-extension-99.0.0.zip'));
    const sha256 = crypto.createHash('sha256').update(archive).digest('hex');
    expect(read(root, 'scripts/check-store-readiness.js')).toContain(`EXPECTED_RELEASE_SHA256 = '${sha256}'`);
    for (const dossier of [CHROME_DOSSIER, EDGE_DOSSIER]) {
      const lines = read(root, dossier).split('\n');
      const current = lines.filter((line) => !EVIDENCE_ROW.test(line)).join('\n');
      expect(current).toContain(sha256);
      expect(current).toContain(`${archive.length} bytes`);
      expect(current).toContain(`reviewed commit \`${head}\``);
      expect(current).toContain('Last reviewed: 2030-01-02');
      expect(current).toContain(`v99.0.0 is higher than v${CURRENT_VERSION};`);
      expect(current.split(CURRENT_VERSION)).toHaveLength(2);
      expect(current).not.toContain(EXPECTED_RELEASE_SHA256);
    }

    const rows = read(root, EDGE_DOSSIER)
      .split('\n')
      .filter((line) => EVIDENCE_ROW.test(line));
    expect(rows.slice(0, -1)).toEqual(oldRows);
    expect(rows.at(-1)).toContain(`[v${CURRENT_VERSION} release]`);
    expect(rows.at(-1)).toContain(EXPECTED_RELEASE_SHA256);
    expect(rows.at(-1)).toContain('Superseded as the upload source by v99.0.0');

    expect(read(root, CHANGELOG)).toContain(
      `## Unreleased\n\n${PLACEHOLDER} v99.0.0.\n\n## v99.0.0 - 2030-01-02\n\n${ENTRY}\n`,
    );
    expect(result.stdout).toContain(`unchanged since v${CURRENT_VERSION}: merging to main submits to both stores`);
  });

  test('keeps a recorded publication as it is and only marks it superseded', () => {
    const root = createRepository();
    const row = `| [Public v${CURRENT_VERSION} release](https://github.com/Studio344) | One 1-byte ZIP with SHA-256 ${EXPECTED_RELEASE_SHA256}, re-read | 2030-01-01 |`;
    edit(root, EDGE_DOSSIER, (text) => `${text.trimEnd()}\n${row} Current upload source |\n`);
    commit(root);

    expect(cut(root, '99.0.0', '--date', '2030-01-02').status).toBe(0);

    const rows = read(root, EDGE_DOSSIER)
      .split('\n')
      .filter((line) => EVIDENCE_ROW.test(line) && line.includes(`v${CURRENT_VERSION} release]`));
    expect(rows).toEqual([`${row} Superseded as the upload source by v99.0.0 |`]);
  });

  test('does not carry words about the published release over to the next one', () => {
    for (const dossier of [CHROME_DOSSIER, EDGE_DOSSIER]) {
      const root = createRepository();
      const claim = 'Public observation of the release is a post-merge step and is not claimed here.';
      expect(read(root, dossier)).toContain(claim);
      edit(root, dossier, (text) => text.replace(claim, 'The public asset was read back and matched.'));
      commit(root);

      const result = cut(root, '99.0.0');

      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`${dossier} cut-time statement: expected 1, found 0`);
      expect(git(root, 'status', '--porcelain')).toBe('');
    }
  });

  test('stops at a sentence about the published release that it does not know', () => {
    for (const [dossier, claim, message] of [
      [CHROME_DOSSIER, `The public v${CURRENT_VERSION} asset was read back.`, 'mentions of the previous version'],
      [EDGE_DOSSIER, `The public asset matched ${EXPECTED_RELEASE_SHA256}.`, 'archive digest: expected 1, found 2'],
    ]) {
      const root = createRepository();
      edit(root, dossier, (text) => `${text.trimEnd()}\n\n${claim}\n`);
      commit(root);

      const result = cut(root, '99.0.0');

      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`${dossier} ${message}`);
      expect(git(root, 'status', '--porcelain')).toBe('');
    }
  });

  test('names the store images that turn the submission into a draft', () => {
    const root = createRepository();
    fs.appendFileSync(path.join(root, 'docs/store-assets/logo-300.png'), 'x');
    commit(root);

    const result = cut(root, '99.0.0');

    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`1 file(s) changed since v${CURRENT_VERSION}: merging to main leaves drafts`);
    expect(result.stdout).toContain('docs/store-assets/logo-300.png');
  });

  test('puts every file back when a later step fails', () => {
    const root = createRepository();
    // Found only after the version was written and the archive built.
    edit(root, EDGE_DOSSIER, (text) => text.replace(' is higher than v', ' is above v'));
    commit(root);

    const result = cut(root, '99.0.0');

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`${EDGE_DOSSIER} version comparison: expected 1, found 0`);
    expect(git(root, 'status', '--porcelain')).toBe('');
  });

  test('pins nothing when two builds of the same source differ', () => {
    const root = createRepository();
    edit(root, 'scripts/check-extension-package.js', (text) =>
      text.replace(
        'fs.writeFileSync(outputPath, archive);',
        "fs.writeFileSync(outputPath, Buffer.concat([archive, require('crypto').randomBytes(8)]));",
      ),
    );
    commit(root);

    const result = cut(root, '99.0.0');

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('two builds differ');
    expect(git(root, 'status', '--porcelain')).toBe('');
  });

  test('refuses a cut that would pin or claim something wrong, and changes nothing', () => {
    const root = createRepository();
    const refuse = (message, ...args) => {
      const before = git(root, 'status', '--porcelain');
      const result = cut(root, ...args);
      expect(result.stderr).toContain(message);
      expect(result.status).toBe(1);
      expect(git(root, 'status', '--porcelain')).toBe(before);
    };

    refuse('usage:');
    refuse('version must be MAJOR.MINOR.PATCH', '99.0');
    refuse('date must be a calendar date', '99.0.0', '--date', '2030-02-30');
    refuse(`v${CURRENT_VERSION} is not newer than v${CURRENT_VERSION}`, CURRENT_VERSION);
    refuse(`date 2020-01-01 is before v${CURRENT_VERSION}`, '99.0.0', '--date', '2020-01-01');
    git(root, 'tag', 'v99.0.0');
    refuse('v99.0.0 is already tagged', '99.0.0');
    git(root, 'tag', '--delete', `v${CURRENT_VERSION}`);
    refuse(`v${CURRENT_VERSION} has no tag here`, '99.0.1');
    git(root, 'tag', `v${CURRENT_VERSION}`);

    fs.writeFileSync(path.join(root, 'stray.txt'), 'x');
    refuse('the working tree has changes', '99.0.1');
    fs.rmSync(path.join(root, 'stray.txt'));

    edit(root, CHANGELOG, (text) => text.replace(ENTRY, `${ENTRY}\n${PLACEHOLDER} v${CURRENT_VERSION}.`));
    commit(root);
    refuse('still carries the "No changes" placeholder', '99.0.1');
    edit(root, CHANGELOG, (text) => text.replace(`${ENTRY}\n`, ''));
    commit(root);
    refuse('has no Unreleased entry to release', '99.0.1');
  });

  test('compares versions by number and reads its arguments strictly', () => {
    expect(isNewer('0.10.0', '0.9.9')).toBe(true);
    expect(isNewer('1.0.0', '0.99.99')).toBe(true);
    expect(isNewer('0.9.9', '0.10.0')).toBe(false);
    expect(isNewer('0.9.9', '0.9.9')).toBe(false);
    expect(parseArgs(['1.2.3', '--date', '2030-01-02'])).toEqual({ version: '1.2.3', date: '2030-01-02' });
    expect(parseArgs(['1.2.3']).date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(() => parseArgs(['1.2.3', '--day', '2030-01-02'])).toThrow(/usage/);
  });

  // The suites that read the release version or digest. Others use made-up
  // versions, which a real release may reach one day without being tied to it.
  test('leaves no test to edit: none spells out the version or digest it checks', () => {
    for (const suite of ['panel', 'extension-package', 'store-readiness']) {
      const source = read(ROOT, `tests/${suite}.test.js`);
      for (const literal of [`'${CURRENT_VERSION}'`, `-${CURRENT_VERSION}.zip`, EXPECTED_RELEASE_SHA256]) {
        expect(source.includes(literal)).toBe(false);
      }
    }
  });
});
