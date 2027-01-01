'use strict';

// npm run release:cut -- X.Y.Z [--date YYYY-MM-DD]
//
// Makes every mechanical edit of a release cut: the version, the changelog
// heading, two builds that must be identical, and the digest and version in
// both submission dossiers. It edits the working tree and nothing else. The
// commit, the pull request, its merge and every store action stay where the
// runbook (.claude/skills/store-release) puts them.

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { describeArchive } = require('./build-release-notes');
const { PLACEHOLDER_ENTRY_PATTERN, extractUnreleasedEntries } = require('./check-changelog');
const { getReleaseArchiveName } = require('./check-extension-package');

const CHANGELOG = 'docs/CHANGELOG.md';
const CHROME_DOSSIER = 'docs/chrome-web-store-submission.md';
const EDGE_DOSSIER = 'docs/edge-addons-submission.md';
const DIGEST_PIN = 'scripts/check-store-readiness.js';
const VERSION_FILES = Object.freeze(['package.json', 'package-lock.json', 'manifest.json', 'panel.js']);
const CUT_FILES = Object.freeze([...VERSION_FILES, CHANGELOG, CHROME_DOSSIER, EDGE_DOSSIER, DIGEST_PIN]);
const RELEASES_URL = 'https://github.com/Studio344/network-plus-extension/releases';
const VERSION_PATTERN = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
// "Public" marks a release whose published asset someone read back.
const EVIDENCE_ROW = /^\| \[(?:Public )?v(\d+\.\d+\.\d+) release\]/;
// What a dossier may say about an archive that is not published yet. A dossier
// that says anything else here stops the cut: words about the last release
// must not be carried over to this one.
const cutStatement = (commit) =>
  `Two \`TZ=UTC npm run extension:package\` builds produced identical bytes. The archive was built from reviewed commit \`${commit}\` with the version update applied. Public observation of the release is a post-merge step and is not claimed here.`;

// How often each dossier names the version it describes, outside the evidence
// rows. One more is a sentence the cut does not know, such as a readback of the
// published archive, and moving that to the next version would make it false.
// Change the number together with a reviewed change to the dossier's wording.
const VERSION_MENTIONS = Object.freeze({ [CHROME_DOSSIER]: 7, [EDGE_DOSSIER]: 8 });

const isNewer = (next, previous) => {
  const [a, b] = [next, previous].map((version) => version.split('.').map(Number));
  const index = a.findIndex((part, position) => part !== b[position]);
  return index >= 0 && a[index] > b[index];
};

const isCalendarDate = (value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
};

const escapePattern = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Every edit states how often its target occurs, so a file that changed shape
// stops the cut instead of being half updated.
const replaceCounted = (text, pattern, replacement, expected, label) => {
  const found = (text.match(pattern) ?? []).length;
  if (found !== expected) throw new Error(`${label}: expected ${expected}, found ${found}`);
  return text.replace(pattern, () => replacement);
};

// "1.2.0" must not match inside "11.2.0", "1.2.01" or "1.2.0.1".
const versionPattern = (version) => new RegExp(`(?<![\\d.])${escapePattern(version)}(?!\\d|\\.\\d)`, 'g');

const readField = (text, pattern, label) => {
  const match = text.match(pattern);
  if (!match) throw new Error(`${CHROME_DOSSIER} does not state ${label}`);
  return match[1];
};

// What the dossiers say about the release they describe now.
const readPreviousRelease = (files) => {
  const dossier = files[CHROME_DOSSIER];
  return {
    version: JSON.parse(files['package.json']).version,
    dossierVersion: readField(dossier, /^- \*\*Release candidate\*\* — `v([\d.]+)`/m, 'the release candidate'),
    size: readField(dossier, /^- \*\*Size\*\* — `(\d+) bytes`$/m, 'the archive size'),
    sha256: readField(dossier, /^- \*\*SHA-256\*\* — `([0-9a-f]{64})`$/m, 'the archive digest'),
    commit: readField(dossier, /built from reviewed commit `([0-9a-f]{40})`/, 'the reviewed commit'),
  };
};

const bumpVersions = (files, previous, version) => {
  const old = escapePattern(previous);
  const quoted = new RegExp(`(?<=^  "version": ")${old}(?=")`, 'gm');
  const locked = new RegExp(`(?<="name": "network-plus-extension",\\n\\s+"version": ")${old}(?=")`, 'g');
  const fallback = new RegExp(`(?<=const TEST_EXTENSION_VERSION_FALLBACK = ')${old}(?=';)`, 'g');
  return {
    'package.json': replaceCounted(files['package.json'], quoted, version, 1, 'package.json version'),
    'package-lock.json': replaceCounted(files['package-lock.json'], locked, version, 2, 'package-lock.json versions'),
    'manifest.json': replaceCounted(files['manifest.json'], quoted, version, 1, 'manifest.json version'),
    'panel.js': replaceCounted(files['panel.js'], fallback, version, 1, 'panel.js version fallback'),
  };
};

// The entries become the release; Unreleased starts again with the placeholder
// that the changelog gate requires and the release notes leave out.
const cutChangelog = (changelog, version, date) => {
  const entries = extractUnreleasedEntries(changelog);
  if (!entries.some((entry) => !PLACEHOLDER_ENTRY_PATTERN.test(entry))) {
    throw new Error(`${CHANGELOG} has no Unreleased entry to release`);
  }
  if (entries.some((entry) => PLACEHOLDER_ENTRY_PATTERN.test(entry))) {
    throw new Error(`${CHANGELOG} still carries the "No changes" placeholder beside its Unreleased entries`);
  }
  const reopened = `## Unreleased\n\n- No changes have been recorded since v${version}.\n\n## v${version} - ${date}`;
  return replaceCounted(changelog, /^## Unreleased$/gm, reopened, 1, `${CHANGELOG} Unreleased heading`);
};

const repointDossier = (text, label, previous, next) => {
  // Evidence rows are history: they keep the version and digest they record.
  const lines = text.split('\n');
  const history = new Map();
  lines.forEach((line, index) => {
    if (EVIDENCE_ROW.test(line)) history.set(index, line);
  });
  let current = lines.filter((_, index) => !history.has(index)).join('\n');
  const edit = (pattern, replacement, expected, what) => {
    current = replaceCounted(current, pattern, replacement, expected, `${label} ${what}`);
  };
  edit(versionPattern(previous.version), next.version, VERSION_MENTIONS[label], 'mentions of the previous version');
  // The one sentence that names two versions moves both of them on.
  edit(/(?<= is higher than v)\d+\.\d+\.\d+/g, previous.version, 1, 'version comparison');
  edit(new RegExp(previous.sha256, 'g'), next.sha256, 1, 'archive digest');
  edit(new RegExp(`(?<!\\d)${previous.size}(?= bytes)`, 'g'), String(next.size), 1, 'archive size');
  const statement = new RegExp(escapePattern(cutStatement(previous.commit)), 'g');
  edit(statement, cutStatement(next.commit), 1, 'cut-time statement');
  edit(/(?<=^Last reviewed: )\d{4}-\d{2}-\d{2}$/gm, next.date, 1, 'review date');

  const result = current.split('\n');
  for (const [index, line] of history) result.splice(index, 0, line);
  return result.join('\n');
};

const addEvidenceRow = (text, previous, next) => {
  const lines = text.split('\n');
  const last = lines.findLastIndex((line) => EVIDENCE_ROW.test(line));
  if (last < 0) throw new Error(`${EDGE_DOSSIER} has no release evidence table`);
  const tag = `v${previous.version}`;
  const use = `Superseded as the upload source by v${next.version}`;
  const recorded = lines.findIndex((line) => line.match(EVIDENCE_ROW)?.[1] === previous.version);
  if (recorded >= 0) {
    // Someone recorded this release already; only what it is used for changes.
    lines[recorded] = replaceCounted(lines[recorded], /(?<=\| )[^|]*(?= \|$)/g, use, 1, `${EDGE_DOSSIER} ${tag} row`);
    return lines.join('\n');
  }
  lines.splice(
    last + 1,
    0,
    `| [${tag} release](${RELEASES_URL}/tag/${tag}) | Tagged ${previous.taggedOn} in the repository. This dossier pinned one ${previous.size}-byte ZIP with SHA-256 \`${previous.sha256}\`. The public asset was not re-read at the v${next.version} cut. | ${next.date} | ${use} |`,
  );
  return lines.join('\n');
};

// next: { version, date, commit, size, sha256 }; previous adds taggedOn.
const repointStoreKits = (files, previous, next) => {
  const chrome = repointDossier(files[CHROME_DOSSIER], CHROME_DOSSIER, previous, next);
  const edge = repointDossier(files[EDGE_DOSSIER], EDGE_DOSSIER, previous, next);
  return {
    [CHROME_DOSSIER]: replaceCounted(
      chrome,
      /(?<=\(cut )\d{4}-\d{2}-\d{2}(?=\)$)/gm,
      next.date,
      1,
      `${CHROME_DOSSIER} cut date`,
    ),
    [EDGE_DOSSIER]: addEvidenceRow(edge, previous, next),
    [DIGEST_PIN]: replaceCounted(
      files[DIGEST_PIN],
      new RegExp(`(?<=const EXPECTED_RELEASE_SHA256 = ')${previous.sha256}(?=';)`, 'g'),
      next.sha256,
      1,
      `${DIGEST_PIN} digest`,
    ),
  };
};

const run = (root, command, args, environment = {}) => {
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', env: { ...process.env, ...environment } });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout, detail: (result.stderr || result.stdout).trim() };
};

const git = (root, ...args) => {
  const { status, stdout, detail } = run(root, 'git', args);
  if (status !== 0) throw new Error(`git ${args.join(' ')} failed: ${detail}`);
  return stdout.trim();
};

const runScript = (root, script, args = [], environment = {}) => {
  const { status, detail } = run(root, process.execPath, [path.join('scripts', script), ...args], environment);
  if (status !== 0) throw new Error(`${script} failed:\n${detail}`);
};

const buildArchive = (root, version) => {
  const archivePath = path.join(root, 'dist', getReleaseArchiveName(version));
  fs.rmSync(archivePath, { force: true });
  runScript(root, 'check-extension-package.js', ['--package'], { TZ: 'UTC' });
  return { ...describeArchive(archivePath), bytes: fs.readFileSync(archivePath) };
};

const buildTwice = (root, version) => {
  const first = buildArchive(root, version);
  const second = buildArchive(root, version);
  if (!first.bytes.equals(second.bytes)) {
    throw new Error(`two builds differ (${first.sha256} and ${second.sha256}); the digest cannot be pinned`);
  }
  return second;
};

const cutRelease = (root, { version, date }) => {
  if (!VERSION_PATTERN.test(version)) throw new Error(`version must be MAJOR.MINOR.PATCH, not ${version}`);
  if (!isCalendarDate(date)) throw new Error(`date must be a calendar date (YYYY-MM-DD), not ${date}`);
  // The dossiers name HEAD as the reviewed source of the archive.
  if (git(root, 'status', '--porcelain')) throw new Error('the working tree has changes; commit or remove them first');

  const files = Object.fromEntries(CUT_FILES.map((file) => [file, fs.readFileSync(path.join(root, file), 'utf8')]));
  const previous = readPreviousRelease(files);
  if (previous.dossierVersion !== previous.version) {
    throw new Error(`the Chrome dossier describes v${previous.dossierVersion}, package.json v${previous.version}`);
  }
  if (!isNewer(version, previous.version)) throw new Error(`v${version} is not newer than v${previous.version}`);
  if (git(root, 'tag', '--list', `v${version}`)) throw new Error(`v${version} is already tagged`);
  const previousTag = `v${previous.version}`;
  if (!git(root, 'tag', '--list', previousTag)) {
    throw new Error(`${previousTag} has no tag here; run git fetch --tags, or finish that release first`);
  }
  previous.taggedOn = git(root, 'log', '-1', '--format=%cs', previousTag);
  if (date < previous.taggedOn) throw new Error(`date ${date} is before ${previousTag} (${previous.taggedOn})`);
  const commit = git(root, 'rev-parse', 'HEAD');
  const mediaChanged = git(root, 'diff', '--name-only', previousTag, '--', 'docs/store-assets').split('\n');

  const write = (contents) => {
    for (const [file, text] of Object.entries(contents)) fs.writeFileSync(path.join(root, file), text);
  };
  try {
    write({
      ...bumpVersions(files, previous.version, version),
      [CHANGELOG]: cutChangelog(files[CHANGELOG], version, date),
    });
    const archive = buildTwice(root, version);
    write(repointStoreKits(files, previous, { version, date, commit, size: archive.size, sha256: archive.sha256 }));
    runScript(root, 'check-version-sync.js');
    runScript(root, 'check-store-readiness.js');
    return { previous: previous.version, commit, archive, mediaChanged: mediaChanged.filter(Boolean) };
  } catch (error) {
    try {
      write(files);
    } catch (restoreError) {
      throw new Error(`${error.message}\nand the files could not be put back: ${restoreError.message}`, {
        cause: restoreError,
      });
    }
    throw error;
  }
};

const localDate = (now = new Date()) =>
  [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, '0')).join('-');

const parseArgs = (args) => {
  const [version, ...rest] = args;
  if (!version || (rest.length !== 0 && !(rest.length === 2 && rest[0] === '--date'))) {
    throw new Error('usage: npm run release:cut -- X.Y.Z [--date YYYY-MM-DD]');
  }
  return { version, date: rest[1] ?? localDate() };
};

const describeCut = ({ version, date }, { previous, commit, archive, mediaChanged }) =>
  [
    `OK: cut v${version} (${date}) from v${previous}; ${CUT_FILES.length} files edited, nothing committed`,
    `  archive  ${archive.name}, ${archive.size} bytes, two identical builds`,
    `  SHA-256  ${archive.sha256}`,
    `  source   ${commit}`,
    mediaChanged.length === 0
      ? `  images   unchanged since v${previous}: merging to main submits to both stores for review`
      : `  images   ${mediaChanged.length} file(s) changed since v${previous}: merging to main leaves drafts, then swap the images`,
    ...mediaChanged.map((file) => `             ${file}`),
  ].join('\n');

if (require.main === module) {
  try {
    const options = parseArgs(process.argv.slice(2));
    console.log(describeCut(options, cutRelease(process.cwd(), options)));
  } catch (error) {
    console.error(`ERROR: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { CUT_FILES, cutRelease, describeCut, isNewer, parseArgs };
