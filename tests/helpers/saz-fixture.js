'use strict';
/**
 * A SAZ archive in the layout Fiddler Classic saves: [Content_Types].xml,
 * _index.htm and zero-padded raw/N_c.txt, N_s.txt and N_m.xml, with a BOM on
 * the XML, 100 ns timestamps and session flags. The traffic is synthetic and
 * the layout is written from the known format, not captured from Fiddler.
 */

const { strToU8, zipSync } = require('../../vendor/fflate');

const UNSET = '0001-01-01T00:00:00';

// Secret-shaped values are assembled at run time so the repository holds no
// literal that a secret scanner would report.
const fill = (alphabet, length) =>
  Array.from({ length }, (_unused, index) => alphabet[(index * 7 + 3) % alphabet.length]).join('');
const ALNUM = 'aB3dE5gH7jK9mN2pQ4rS6tU8vW1xY0zCfLiOqT';
const SECRETS = Object.freeze({
  bearer: fill(ALNUM, 48),
  session: fill('0123456789abcdef', 32),
  cookie: fill(ALNUM, 40),
});
// What Fiddler's session flags say about the machine that made the capture.
const FLAGS = Object.freeze({
  'x-processinfo': 'fixturebrowser:4242',
  'x-clientip': '192.0.2.77',
  'x-hostip': '198.51.100.23',
  'ui-comments': 'fixture-private-comment',
});

const at = (time) => '2026-12-24T10:00:' + time + '+09:00';

function sessionXml(id, timers) {
  const values = {
    ClientConnected: UNSET,
    ClientBeginRequest: UNSET,
    GotRequestHeaders: UNSET,
    ClientDoneRequest: UNSET,
    GatewayTime: '0',
    DNSTime: '0',
    TCPConnectTime: '0',
    HTTPSHandshakeTime: '0',
    ServerConnected: UNSET,
    FiddlerBeginRequest: UNSET,
    ServerGotRequest: UNSET,
    ServerBeginResponse: UNSET,
    GotResponseHeaders: UNSET,
    ServerDoneResponse: UNSET,
    ClientBeginResponse: UNSET,
    ClientDoneResponse: UNSET,
    ...timers,
  };
  const attributes = Object.entries(values).map(([name, value]) => `${name}="${value}"`).join(' ');
  const flags = Object.entries(FLAGS).map(([name, value]) => `    <SessionFlag N="${name}" V="${value}" />`).join('\r\n');
  return '\ufeff<?xml version="1.0" encoding="utf-8"?>\r\n' +
    `<Session SID="${id}" BitFlags="1b">\r\n  <SessionTimers ${attributes} />\r\n  <PipeInfo />\r\n` +
    `  <SessionFlags>\r\n${flags}\r\n  </SessionFlags>\r\n</Session>`;
}

const http = (...lines) => strToU8(lines.join('\r\n'));

function buildSazFiles() {
  return {
    '[Content_Types].xml': strToU8('<?xml version="1.0" encoding="utf-8" ?><Types />'),
    '_index.htm': strToU8('<html><body><table><tr><td>fixture index</td></tr></table></body></html>'),
    // 1: a new TLS connection with every timer set.
    'raw/1_c.txt': http('GET https://api.example.test/v1/complete HTTP/1.1', 'Host: api.example.test', '', ''),
    'raw/1_s.txt': http('HTTP/1.1 200 OK', 'Content-Type: application/json', '', '{"ok":true}'),
    'raw/1_m.xml': strToU8(sessionXml(1, {
      ClientConnected: at('00.1200000'),
      ClientBeginRequest: at('00.1234567'),
      GotRequestHeaders: at('00.1240000'),
      ClientDoneRequest: at('00.1240000'),
      DNSTime: '12',
      TCPConnectTime: '30',
      HTTPSHandshakeTime: '45',
      ServerConnected: at('00.2130000'),
      FiddlerBeginRequest: at('00.2134567'),
      ServerGotRequest: at('00.2139567'),
      ServerBeginResponse: at('00.3339567'),
      GotResponseHeaders: at('00.3340000'),
      ServerDoneResponse: at('00.3639567'),
      ClientBeginResponse: at('00.3640000'),
      ClientDoneResponse: at('00.3734567'),
    })),
    // 2: aborted before any response: Fiddler leaves _s.txt at zero bytes.
    'raw/2_c.txt': http(
      'POST https://api.example.test/v1/aborted?session=' + SECRETS.session + ' HTTP/1.1',
      'Host: api.example.test', 'Authorization: Bearer ' + SECRETS.bearer, 'Content-Type: application/json', '',
      '{"password":"' + SECRETS.cookie + '","item":7}',
    ),
    'raw/2_s.txt': new Uint8Array(0),
    'raw/2_m.xml': strToU8(sessionXml(2, {
      ClientBeginRequest: at('01.0000000'),
      FiddlerBeginRequest: at('01.0100000'),
      ServerGotRequest: at('01.0120000'),
    })),
    // 3: a response whose request half is absent.
    'raw/3_s.txt': http(
      'HTTP/1.1 502 Bad Gateway', 'Set-Cookie: sid=' + SECRETS.cookie, 'Content-Type: application/json', '',
      '{"token":"' + SECRETS.bearer + '","error":"upstream_gone"}',
    ),
    'raw/3_m.xml': strToU8(sessionXml(3, {
      ClientBeginRequest: at('02.0000000'),
      ClientDoneResponse: at('02.0400000'),
    })),
    // 4: a complete session saved without metadata.
    'raw/4_c.txt': http('GET https://api.example.test/v1/untimed HTTP/1.1', 'Host: api.example.test', '', ''),
    'raw/4_s.txt': http('HTTP/1.1 204 No Content', '', ''),
    // 5: nothing was recorded on either side, so there is no request to show.
    'raw/5_c.txt': new Uint8Array(0),
    'raw/5_s.txt': new Uint8Array(0),
    'raw/5_m.xml': strToU8(sessionXml(5, {})),
  };
}

const buildSaz = () => zipSync(buildSazFiles());

const join = (parts) => {
  const bytes = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
};

/** One half of a session: the start line and headers, then the body as stored. */
const message = (lines, body = new Uint8Array(0)) => join([strToU8(lines.join('\r\n') + '\r\n\r\n'), body]);

/** A body in chunks of `size` bytes, as RFC 9112 section 7.1 frames it. */
function chunked(body, size, extension = '', trailer = '') {
  const parts = [];
  for (let offset = 0; offset < body.length; offset += size) {
    const chunk = body.subarray(offset, offset + size);
    parts.push(strToU8(chunk.length.toString(16) + extension + '\r\n'), chunk, strToU8('\r\n'));
  }
  parts.push(strToU8('0\r\n' + trailer + '\r\n'));
  return join(parts);
}

module.exports = { FLAGS, SECRETS, UNSET, buildSaz, buildSazFiles, chunked, message, sessionXml };
