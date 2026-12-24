'use strict';
// Builds Network+ Web into a throwaway directory and serves it with the same
// static server the local preview uses, which records every request it gets.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { serveWebSite: servePreview } = require('../../scripts/serve-web');

async function serveWebSite() {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'network-plus-web-'));
  const site = await servePreview({ outDir });
  return {
    ...site,
    close: async () => {
      await site.close();
      fs.rmSync(outDir, { recursive: true, force: true });
    },
  };
}

module.exports = { serveWebSite };
