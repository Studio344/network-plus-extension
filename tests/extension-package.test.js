const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const packageJson = require('../package.json');
const { unzipSync } = require('../vendor/fflate');
const {
  EXPECTED_PERMISSIONS,
  RUNTIME_FILES,
  checkExtensionPackage,
  createArchive,
  getReleaseArchiveName,
  validateArchiveAllowlist,
  validateArchiveEntries,
  validateExtension,
  writeExtensionPackage,
} = require('../scripts/check-extension-package');
const {
  README_CONFIGS,
  STORE_LISTING_URLS,
  getGitHubReleaseBaseUrl,
  getLatestReleaseUrl,
  getReleaseDownloadUrl,
  getReleaseTagUrl,
  validateReadmeReleaseReferences,
  validateReadmeStoreListings,
  validateReleaseVersions,
} = require('../scripts/check-version-sync');

const repositoryRoot = path.join(__dirname, '..');
const temporaryDirectories = [];

const createFixture = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'network-plus-package-'));
  temporaryDirectories.push(root);

  for (const file of RUNTIME_FILES) {
    const destination = path.join(root, file);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(path.join(repositoryRoot, file), destination);
  }

  return root;
};

const readManifest = (root) => JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const writeManifest = (root, manifest) => {
  fs.writeFileSync(path.join(root, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
};

const mockFsResultForPath = (method, targetPath, replacement) => {
  const original = fs[method];
  const resolvedTarget = path.resolve(targetPath);
  return jest.spyOn(fs, method).mockImplementation((candidate, ...args) => {
    if (path.resolve(candidate) === resolvedTarget) return replacement(candidate, ...args);
    return Reflect.apply(original, fs, [candidate, ...args]);
  });
};

afterEach(() => {
  jest.restoreAllMocks();
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('release version integrity', () => {
  const DEFAULT_REPOSITORY = {
    type: 'git',
    url: 'git+https://github.com/Studio344/network-plus-extension.git',
  };
  const EN_CONFIG = README_CONFIGS.find((config) => config.path === 'README.md');
  const JA_CONFIG = README_CONFIGS.find((config) => config.path === 'README.ja.md');
  const createReadmeSource = (
    config,
    {
      repository = DEFAULT_REPOSITORY,
      setupPrelude = [],
      boundaryHeading = '### Install from source',
      trailingLines = [],
      quickTryTarget,
      setupTarget,
      extraBody = [],
    } = {},
  ) => {
    const latestUrl = getLatestReleaseUrl(repository);
    return [
      `${config.quickTryPrefix} [Download the latest release ZIP](${quickTryTarget ?? latestUrl})`,
      config.setupHeading,
      ...setupPrelude,
      `1. Download the ZIP from the [latest release](${setupTarget ?? latestUrl}).`,
      boundaryHeading,
      ...trailingLines,
      ...extraBody,
    ].join('\n');
  };
  const createVersionInput = (version = '1.6.0', readmeOptions = {}) => {
    const repository = readmeOptions.repository ?? DEFAULT_REPOSITORY;
    const readmeRepository = readmeOptions.readmeRepository ?? repository;
    return {
      packageJson: { version, repository },
      lockfile: {
        version,
        packages: { '': { version } },
      },
      manifest: { version },
      panelSource: `const TEST_EXTENSION_VERSION_FALLBACK = '${version}';`,
      readmeSources: README_CONFIGS.map((config) => ({
        config,
        source: createReadmeSource(config, { ...readmeOptions, repository: readmeRepository }),
      })),
    };
  };

  test('normalizes GitHub repository metadata into a canonical release base URL', () => {
    expect(getGitHubReleaseBaseUrl(DEFAULT_REPOSITORY)).toBe(
      'https://github.com/Studio344/network-plus-extension/releases',
    );
    expect(getGitHubReleaseBaseUrl('https://github.com/example/network-plus-extension.git')).toBe(
      'https://github.com/example/network-plus-extension/releases',
    );
    expect(getLatestReleaseUrl(DEFAULT_REPOSITORY)).toBe(
      'https://github.com/Studio344/network-plus-extension/releases/latest',
    );
  });

  test.each([
    ['missing metadata', undefined, 'package.json repository must be a URL string or a git repository object'],
    [
      'non-git object metadata',
      { type: 'svn', url: 'https://github.com/example/network-plus-extension.git' },
      'package.json repository.type must be "git"',
    ],
    [
      'non-GitHub host',
      'https://gitlab.com/example/network-plus-extension.git',
      'package.json repository URL must use github.com',
    ],
    [
      'missing owner or repository',
      'https://github.com/network-plus-extension.git',
      'package.json repository URL must identify exactly one GitHub owner and repository',
    ],
    [
      'query parameters',
      'https://github.com/example/network-plus-extension.git?ref=main',
      'package.json repository URL must not include query parameters or fragments',
    ],
    [
      'fragments',
      'https://github.com/example/network-plus-extension.git#readme',
      'package.json repository URL must not include query parameters or fragments',
    ],
    [
      'credentials',
      'https://user:token@github.com/example/network-plus-extension.git',
      'package.json repository URL must not include credentials',
    ],
    [
      'ambiguous extra path segments',
      'https://github.com/example/network-plus-extension/tree/main',
      'package.json repository URL must identify exactly one GitHub owner and repository',
    ],
  ])('rejects %s', (_, repository, expectedError) => {
    expect(() => getGitHubReleaseBaseUrl(repository)).toThrow(expectedError);
  });

  test('accepts synchronized release versions and version-free README routes in both languages', () => {
    expect(validateReleaseVersions(createVersionInput())).toEqual([]);
  });

  test('the checked-in READMEs satisfy the version-free latest-release contract', () => {
    const repository = JSON.parse(fs.readFileSync(path.join(repositoryRoot, 'package.json'), 'utf8')).repository;
    for (const config of README_CONFIGS) {
      const source = fs.readFileSync(path.join(repositoryRoot, config.path), 'utf8');
      expect(validateReadmeReleaseReferences(source, repository, config)).toEqual([]);
    }
  });

  test('derives the latest route from fork repository metadata and rejects stale original routes', () => {
    const repository = {
      type: 'git',
      url: 'git+https://github.com/example/network-plus-extension.git',
    };
    expect(validateReleaseVersions(createVersionInput('1.6.0', { repository }))).toEqual([]);

    const staleInput = createVersionInput('1.6.0', {
      repository,
      readmeRepository: DEFAULT_REPOSITORY,
    });
    const forkLatestUrl = getLatestReleaseUrl(repository);
    expect(validateReleaseVersions(staleInput)).toEqual(
      expect.arrayContaining([
        `README.md primary release CTA must link to ${forkLatestUrl}`,
        `README.md release ZIP setup must link to ${forkLatestUrl}`,
        `README.ja.md primary release CTA must link to ${forkLatestUrl}`,
        `README.ja.md release ZIP setup must link to ${forkLatestUrl}`,
      ]),
    );
  });

  test('fails closed when package repository metadata is missing or unsupported', () => {
    const missing = createVersionInput();
    delete missing.packageJson.repository;
    // The repository error surfaces once per README, since each file's route
    // validation depends on the same metadata.
    expect(validateReleaseVersions(missing)).toEqual([
      'package.json repository must be a URL string or a git repository object',
      'package.json repository must be a URL string or a git repository object',
    ]);

    const unsupported = createVersionInput();
    unsupported.packageJson.repository = {
      type: 'git',
      url: 'https://gitlab.com/example/network-plus-extension.git',
    };
    expect(validateReleaseVersions(unsupported)).toEqual([
      'package.json repository URL must use github.com',
      'package.json repository URL must use github.com',
    ]);
  });

  test('bounds the release ZIP setup at the next h2 while allowing deeper headings', () => {
    const input = createVersionInput('1.6.0', {
      setupPrelude: ['#### Download notes'],
      boundaryHeading: '## For developers',
      trailingLines: ['1. This step sits outside the release ZIP section.'],
    });

    expect(validateReleaseVersions(input)).toEqual([]);
  });

  test('bounds the release ZIP setup at the next h3 before trailing numbered steps', () => {
    const input = createVersionInput('1.6.0', {
      boundaryHeading: '### Install from source',
      trailingLines: ['1. Run npm ci.'],
    });

    expect(validateReleaseVersions(input)).toEqual([]);
  });

  test('rejects missing or duplicated README release route landmarks per language', () => {
    const missing = createVersionInput();
    missing.readmeSources[0].source = missing.readmeSources[0].source
      .split('\n')
      .filter((line) => !line.startsWith(EN_CONFIG.quickTryPrefix))
      .join('\n');
    expect(validateReleaseVersions(missing)).toEqual(
      expect.arrayContaining([`README.md must contain exactly one ${EN_CONFIG.quickTryPrefix} line`]),
    );

    const duplicated = createVersionInput();
    duplicated.readmeSources[1].source = `${duplicated.readmeSources[1].source}\n${JA_CONFIG.setupHeading}`;
    expect(validateReleaseVersions(duplicated)).toEqual(
      expect.arrayContaining([`README.ja.md must contain exactly one ${JA_CONFIG.setupHeading} section`]),
    );
  });

  test('rejects panel fallback drift', () => {
    const input = createVersionInput();
    input.panelSource = "const TEST_EXTENSION_VERSION_FALLBACK = '1.5.0';";

    expect(validateReleaseVersions(input)).toEqual([
      'Version mismatch: package.json=1.6.0, manifest.json=1.6.0, package-lock.json=1.6.0, package-lock.json root=1.6.0, panel.js fallback=1.5.0',
    ]);
  });

  test('rejects a missing or duplicated panel fallback constant', () => {
    const missing = createVersionInput();
    missing.panelSource = '';
    expect(validateReleaseVersions(missing)).toEqual(
      expect.arrayContaining(['panel.js must define TEST_EXTENSION_VERSION_FALLBACK exactly once']),
    );

    const duplicated = createVersionInput();
    duplicated.panelSource += duplicated.panelSource;
    expect(validateReleaseVersions(duplicated)).toEqual(
      expect.arrayContaining(['panel.js must define TEST_EXTENSION_VERSION_FALLBACK exactly once']),
    );
  });

  test('rejects versioned routes and version literals left behind in a README', () => {
    const version = '1.6.0';
    const repository = DEFAULT_REPOSITORY;
    const input = createVersionInput(version, {
      extraBody: [
        `Old CTA: [Download v${version}](${getReleaseDownloadUrl(repository, version)})`,
        `Old notes: [what changed](${getReleaseTagUrl(repository, version)})`,
        `Old archive: ${getReleaseArchiveName(version)}`,
      ],
    });

    expect(validateReleaseVersions(input)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('README.md must stay version-free but contains a versioned release download route'),
        expect.stringContaining('README.md must stay version-free but contains a versioned release tag route'),
        expect.stringContaining('README.md must stay version-free but contains a release version literal'),
        expect.stringContaining('README.md must stay version-free but contains a versioned archive name'),
      ]),
    );
  });
});

describe('extension source integrity', () => {
  test('accepts the checked-in runtime and proves every permission is used', () => {
    expect(validateExtension(repositoryRoot)).toEqual([]);
    const manifest = readManifest(repositoryRoot);
    expect(manifest.permissions).toEqual(EXPECTED_PERMISSIONS);
    expect(manifest.optional_permissions).toEqual(['scripting']);
    expect(manifest.optional_host_permissions).toEqual(['http://*/*', 'https://*/*']);
    expect(fs.readFileSync(path.join(repositoryRoot, 'panel.js'), 'utf8')).toContain('chrome.storage.local');
    expect(fs.readFileSync(path.join(repositoryRoot, 'panel.js'), 'utf8')).not.toContain('chrome.downloads');
  });

  test.each([
    undefined,
    {},
    { default_title: 'Another action' },
    { default_title: 'Open Network+', default_popup: 'panel.html' },
    { default_title: 'Open Network+', default_popup: 'https://example.test/launcher.html' },
    { default_title: 'Open Network+', default_popup: 'launcher.html', default_icon: 'https://example.test/icon.png' },
  ])('rejects unaudited toolbar action declarations: %p', (action) => {
    const root = createFixture();
    const manifest = readManifest(root);
    manifest.action = action;
    writeManifest(root, manifest);
    expect(validateExtension(root)).toContain(
      'manifest action must be exactly: {"default_title":"Open Network+","default_popup":"launcher.html"}',
    );
  });

  test('rejects overriding the browser New Tab page', () => {
    const root = createFixture();
    const manifest = readManifest(root);
    manifest.chrome_url_overrides = { newtab: 'panel.html' };
    writeManifest(root, manifest);
    expect(validateExtension(root)).toContain('manifest contains unapproved top-level key: chrome_url_overrides');
  });

  test('rejects missing, extra, and unused permissions', () => {
    const root = createFixture();
    const manifest = readManifest(root);
    manifest.permissions.push('downloads');
    writeManifest(root, manifest);

    expect(validateExtension(root)).toEqual(
      expect.arrayContaining([
        'manifest permissions must be exactly: storage',
        'manifest permission has no audited usage rule: downloads',
      ]),
    );

    manifest.permissions = [];
    writeManifest(root, manifest);
    expect(validateExtension(root)).toContain('manifest permissions must be exactly: storage');
  });

  test('rejects manifest identity drift and privileged attack surfaces', () => {
    const root = createFixture();
    const manifest = readManifest(root);
    manifest.manifest_version = 2;
    manifest.name = 'Unexpected extension';
    manifest.version = '1.6.0-beta.1';
    manifest.icons = { 16: 'icons/unreviewed.svg' };
    manifest.minimum_chrome_version = '120';
    manifest.background = {};
    manifest.content_scripts = [];
    manifest.externally_connectable = {};
    manifest.host_permissions = [];
    manifest.optional_host_permissions = [];
    manifest.optional_permissions = [];
    manifest.sandbox = {};
    manifest.web_accessible_resources = [];
    writeManifest(root, manifest);

    expect(validateExtension(root)).toEqual(
      expect.arrayContaining([
        'manifest contains unapproved top-level key: minimum_chrome_version',
        // The background surface is allowed for exactly one audited worker;
        // anything else about its shape is rejected.
        'manifest background must be exactly: { "service_worker": "background.js" }',
        'manifest privileged surface is not allowed: content_scripts',
        'manifest privileged surface is not allowed: externally_connectable',
        'manifest privileged surface is not allowed: host_permissions',
        'manifest optional host permissions must be exactly: http://*/*, https://*/*',
        'manifest optional permissions must be exactly: scripting',
        'manifest privileged surface is not allowed: sandbox',
        'manifest privileged surface is not allowed: web_accessible_resources',
        'manifest_version must be exactly 3',
        'manifest name must be exactly: Network+ for DevTools',
        'manifest version must be a stable MAJOR.MINOR.PATCH value',
        'manifest icons must reference the audited 16, 48, and 128 PNG files',
      ]),
    );

    const swappedWorker = readManifest(createFixture());
    const swappedRoot = createFixture();
    swappedWorker.background = { service_worker: 'panel.js' };
    writeManifest(swappedRoot, swappedWorker);
    expect(validateExtension(swappedRoot)).toContain(
      'manifest background must be exactly: { "service_worker": "background.js" }',
    );
  });

  test('rejects remote, imported, and unallowlisted static resources', () => {
    const root = createFixture();
    fs.appendFileSync(
      path.join(root, 'panel.html'),
      '<img src="README.md"><iframe src="//example.com/frame"></iframe><object data="data:text/plain,unsafe"></object>\n',
    );
    fs.appendFileSync(
      path.join(root, 'panel.css'),
      "\n@import './theme.css';\n.remote{background:url(https://example.com/image.png)}\n.protocol{background:url(//example.com/image.png)}\n",
    );

    fs.appendFileSync(path.join(root, 'launcher.html'), '<script src="https://example.com/launcher.js"></script>');
    fs.appendFileSync(path.join(root, 'launcher.css'), '.invalid{background:url(unbundled.png)}');

    expect(validateExtension(root)).toEqual(
      expect.arrayContaining([
        'launcher.html script must be local: https://example.com/launcher.js',
        'static resource is not in the archive allowlist: unbundled.png',
        'panel.html iframe src must be local: //example.com/frame',
        'panel.html object data must be local: data:text/plain,unsafe',
        'static resource is not in the archive allowlist: README.md',
        'static resource is missing: README.md',
        'panel.css must not use CSS @import',
        'panel.css url() must be local: https://example.com/image.png',
        'panel.css url() must be local: //example.com/image.png',
      ]),
    );
  });

  test('rejects runtime symlinks and parent-directory root escapes', () => {
    const root = createFixture();
    const panelCssPath = path.join(root, 'panel.css');
    const symbolicLinkStat = Object.create(fs.lstatSync(panelCssPath));
    symbolicLinkStat.isSymbolicLink = () => true;
    const lstatMock = mockFsResultForPath('lstatSync', panelCssPath, () => symbolicLinkStat);

    expect(validateExtension(root)).toContain('runtime file must not be a symbolic link: panel.css');
    expect(() => createArchive(root)).toThrow('runtime file must not be a symbolic link: panel.css');
    lstatMock.mockRestore();

    const parentLinkRoot = createFixture();
    const outsideVendor = fs.mkdtempSync(path.join(os.tmpdir(), 'network-plus-vendor-'));
    temporaryDirectories.push(outsideVendor);
    const outsideVendorFile = path.join(outsideVendor, 'fflate.js');
    fs.copyFileSync(path.join(repositoryRoot, 'vendor/fflate.js'), outsideVendorFile);
    const vendorFile = path.join(parentLinkRoot, 'vendor/fflate.js');
    mockFsResultForPath('realpathSync', vendorFile, () => outsideVendorFile);

    expect(validateExtension(parentLinkRoot)).toContain(
      'runtime file resolves outside extension root: vendor/fflate.js',
    );
  });

  test('rejects unsafe or unlisted HTML references and inline script', () => {
    const root = createFixture();
    fs.writeFileSync(
      path.join(root, 'devtools.html'),
      "<!doctype html><script src='https://example.com/remote.js'>alert('unsafe')</script>\n",
    );
    fs.appendFileSync(path.join(root, 'panel.html'), '<button onclick="alert(1)">Unsafe</button>\n');

    expect(validateExtension(root)).toEqual(
      expect.arrayContaining([
        'devtools.html script must be local: https://example.com/remote.js',
        'devtools.html contains inline script content',
        'panel.html contains an inline event handler',
      ]),
    );
  });

  test('rejects missing runtime files and unsafe manifest mutations', () => {
    const root = createFixture();
    const manifest = readManifest(root);
    manifest.content_security_policy.extension_pages = "script-src 'unsafe-inline'";
    manifest.devtools_page = 'https://example.com/devtools.html';
    writeManifest(root, manifest);
    fs.rmSync(path.join(root, 'panel.css'));

    expect(validateExtension(root)).toEqual(
      expect.arrayContaining([
        'runtime file is missing: panel.css',
        "manifest CSP must be exactly: script-src 'self'; object-src 'self'",
        'manifest devtools_page must be a local file',
        'static resource is missing: panel.css',
      ]),
    );
  });

  test('rejects a tampered vendored decompressor via the pinned digest', () => {
    const root = createFixture();
    fs.appendFileSync(path.join(root, 'vendor/fflate.js'), '\n// tampered\n');

    expect(validateExtension(root)).toContain(
      'vendor/fflate.js sha256 digest does not match the pinned value; a deliberate vendor upgrade must update VENDOR_FFLATE_SHA256',
    );
    // The pristine copy passes, proving the pin matches the checked-in file.
    expect(validateExtension(createFixture())).toEqual([]);
  });
});

describe('extension archive integrity', () => {
  test('contains exactly the allowlisted runtime files with byte-identical content', () => {
    const { archive, errors } = checkExtensionPackage(repositoryRoot);
    expect(errors).toEqual([]);

    const entries = unzipSync(new Uint8Array(archive));
    expect(Object.keys(entries).sort()).toEqual([...RUNTIME_FILES].sort());
    expect(Object.keys(entries)).not.toEqual(
      expect.arrayContaining(['README.md', 'package.json', 'tests/panel.test.js']),
    );

    for (const file of RUNTIME_FILES) {
      expect(Buffer.from(entries[file])).toEqual(fs.readFileSync(path.join(repositoryRoot, file)));
    }
  });

  test('rejects missing or extra archive allowlist entries', () => {
    expect(validateArchiveAllowlist(RUNTIME_FILES.slice(1))).toContain(
      `archive allowlist is missing ${RUNTIME_FILES[0]}`,
    );
    expect(validateArchiveAllowlist([...RUNTIME_FILES, 'README.md'])).toContain(
      'archive allowlist contains unexpected file README.md',
    );

    const entries = unzipSync(new Uint8Array(createArchive(repositoryRoot)));
    delete entries['panel.js'];
    entries['package.json'] = new Uint8Array();
    expect(validateArchiveEntries(entries, repositoryRoot)).toEqual(
      expect.arrayContaining([
        'archive allowlist is missing panel.js',
        'archive allowlist contains unexpected file package.json',
      ]),
    );
  });

  test('writes a versioned package and leaves no output after fixture cleanup', () => {
    const root = createFixture();
    const { outputPath, size } = writeExtensionPackage(root);

    expect(path.basename(outputPath)).toBe(`network-plus-extension-${packageJson.version}.zip`);
    expect(size).toBeGreaterThan(0);
    expect(fs.existsSync(outputPath)).toBe(true);
    expect(validateArchiveEntries(unzipSync(fs.readFileSync(outputPath)), root)).toEqual([]);
  });
});

describe('archive determinism', () => {
  test('produces identical bytes for identical runtime content', () => {
    expect(createArchive(repositoryRoot)).toEqual(createArchive(repositoryRoot));
  });

  // Determinism inside one process was never the whole claim: fflate writes each
  // entry's DOS timestamp out of a Date's local fields, so a JST build wrote
  // 01-01-1980 09:00 where CI wrote 00:00 and landed on a different SHA-256 at
  // the same byte count and the same entry CRCs. CI runs in UTC, so nothing there
  // could catch it, and the release digest was only ever verifiable from one zone.
  test('produces identical bytes regardless of the timezone it is built in', () => {
    const zones = ['UTC', 'Asia/Tokyo', 'America/Los_Angeles', 'Australia/Sydney', 'Asia/Kathmandu'];
    const original = process.env.TZ;
    const digests = new Map();

    try {
      for (const zone of zones) {
        process.env.TZ = zone;
        delete require.cache[require.resolve('../scripts/check-extension-package')];
        const { createArchive: buildInZone } = require('../scripts/check-extension-package');
        digests.set(zone, crypto.createHash('sha256').update(buildInZone(repositoryRoot)).digest('hex'));
      }
    } finally {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
      delete require.cache[require.resolve('../scripts/check-extension-package')];
    }

    expect(Object.fromEntries(digests)).toEqual(Object.fromEntries(zones.map((zone) => [zone, digests.get('UTC')])));
  });
});

// The two stores identify a listing differently and only one of the two ids is
// interchangeable with its API id. Chrome's public URL carries the same item id
// the Items API takes; Edge's storefront id is separate from the Partner Center
// GUID the Update API takes. Both READMEs linked Edge by that GUID and returned
// 404 to every reader until 2026-08-27, with no check looking at it.
describe('README store listing routes', () => {
  const readme = (config) => fs.readFileSync(path.join(repositoryRoot, config.path), 'utf8');

  test.each(README_CONFIGS.map((config) => [config.path, config]))('%s links both storefronts', (_path, config) => {
    expect(validateReadmeStoreListings(readme(config), config)).toEqual([]);
  });

  test('the checked-in READMEs reach a live listing for every store', () => {
    for (const config of README_CONFIGS) {
      const source = readme(config);
      for (const { url } of STORE_LISTING_URLS) expect(source).toContain(url);
    }
  });

  test('rejects the Edge storefront addressed by Partner Center product GUID', () => {
    const source = STORE_LISTING_URLS.map(({ url }) => url)
      .join('\n')
      .replace(
        'https://microsoftedge.microsoft.com/addons/detail/network-for-devtools/dhmafmhaagefmichhmmkknapalhmlmal',
        'https://microsoftedge.microsoft.com/addons/detail/4fcf1d3e-d1fe-4d4a-a741-97d8d8fa4241',
      );
    const errors = validateReadmeStoreListings(source, { path: 'README.md' });
    expect(errors).toHaveLength(2);
    expect(errors[0]).toContain('must link to the Edge Add-ons listing');
    expect(errors[1]).toContain('is not a storefront id and returns 404');
  });

  test('rejects a README that dropped a storefront link entirely', () => {
    const errors = validateReadmeStoreListings('no store links here', { path: 'README.ja.md' });
    expect(errors).toHaveLength(STORE_LISTING_URLS.length);
    expect(errors.every((error) => error.startsWith('README.ja.md must link to'))).toBe(true);
  });
});
