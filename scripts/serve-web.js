'use strict';

// Local preview of Network+ Web: builds the site and serves it from 127.0.0.1
// the way a static host would. Nothing here ships; the site itself is dist/web.

const fs = require('fs');
const http = require('http');
const path = require('path');
const { DEFAULT_OUT_DIR, buildWebSite } = require('./build-web');

const CONTENT_TYPES = Object.freeze({
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.xml': 'application/xml; charset=utf-8',
});

// Serves only the files the build wrote. The request path is used as a lookup
// key against that list and never joined into a file system path on its own.
async function serveWebSite({ outDir = DEFAULT_OUT_DIR, port = 0 } = {}) {
  const { files } = buildWebSite({ outDir });
  const requests = [];
  const server = http.createServer((request, response) => {
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
    } catch {
      pathname = '';
    }
    requests.push({ method: request.method, path: pathname });
    const relative = pathname === '/' ? 'index.html' : pathname.slice(1);
    if (request.method !== 'GET' || !files.includes(relative)) {
      response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('Not found');
      return;
    }
    response.writeHead(200, {
      'Content-Type': CONTENT_TYPES[path.extname(relative)] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    response.end(fs.readFileSync(path.join(outDir, relative)));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return {
    origin: 'http://127.0.0.1:' + server.address().port,
    outDir,
    files,
    requests,
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

if (require.main === module) {
  const portFlag = process.argv.indexOf('--port');
  const port = portFlag === -1 ? 4173 : Number(process.argv[portFlag + 1]);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('serve-web: --port needs a port number');
  serveWebSite({ port }).then(
    (site) => console.log(`Network+ Web preview: ${site.origin}/  (Ctrl+C to stop)`),
    (error) => {
      console.error(`serve-web: could not start the preview server: ${error.message}`);
      process.exitCode = 1;
    },
  );
}

module.exports = { serveWebSite };
