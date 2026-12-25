// @ts-check
// Playwright trace (trace.zip) to HAR conversion for Network+ Web.
//
// A trace archive stores its network log as newline-delimited JSON in entries
// named "*.network". Each "resource-snapshot" line wraps a HAR entry whose
// bodies are not inline: `_sha1` on response.content and request.postData
// names a file under "resources/". This module rebuilds a plain HAR 1.2
// document so the panel's existing HAR import can read it. Everything happens
// in memory; nothing is fetched or sent.
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else /** @type {{ NetworkPlusTrace: NetworkPlus.TraceImportApi }} */ (root).NetworkPlusTrace = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MAX_TRACE_SOURCE_BYTES = 512 * 1024 * 1024;
  const MAX_NETWORK_LOG_BYTES = 256 * 1024 * 1024;
  const MAX_BODY_BYTES = 8 * 1024 * 1024;
  const MAX_TOTAL_BODY_BYTES = 128 * 1024 * 1024;
  const MAX_ENTRIES = 100000;
  const BINARY_MIME = /^(?:image|audio|video|font)\/|^application\/(?:octet-stream|pdf|zip|gzip|wasm|x-protobuf|grpc)/i;
  const SVG_MIME = /^image\/svg\+xml/i;
  const ARCHIVE_KEYS = ['_sha1', '_file'];

  class TraceImportError extends Error {
    /**
     * @param {NetworkPlus.TraceImportErrorCode} code
     * @param {string} message
     */
    constructor(code, message) {
      super(message);
      /** @type {string} */
      this.name = 'TraceImportError';
      /** @type {NetworkPlus.TraceImportErrorCode} */
      this.code = code;
    }
  }

  /**
   * @param {unknown} value
   * @returns {value is NetworkPlus.TraceRecord}
   */
  function isRecord(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
  }

  // Resource names come from the archive being read, so they are only ever
  // used as a lookup key. A name with a path separator cannot be a resource.
  /**
   * @param {unknown} holder
   * @returns {string}
   */
  function resourceName(holder) {
    if (!isRecord(holder)) return '';
    const name = typeof holder._sha1 === 'string' ? holder._sha1 : typeof holder._file === 'string' ? holder._file : '';
    return /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/.test(name) ? name : '';
  }

  /**
   * @param {Uint8Array} bytes
   * @returns {string}
   */
  function toBase64(bytes) {
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
      // apply() takes any array-like object.
      binary += String.fromCharCode.apply(
        null,
        /** @type {number[]} */ (/** @type {unknown} */ (bytes.subarray(offset, offset + 0x8000))),
      );
    }
    return btoa(binary);
  }

  /**
   * @param {Uint8Array} bytes
   * @returns {string | null} null when the bytes are not UTF-8
   */
  function decodeUtf8(bytes) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      return null;
    }
  }

  // Copies a parsed JSON object without the keys that must not carry over.
  // "__proto__" is skipped because assigning it would swap the copy's
  // prototype instead of setting a field.
  /**
   * @param {NetworkPlus.TraceRecord} holder
   * @param {string[]} dropped
   * @returns {NetworkPlus.TraceRecord}
   */
  function copyWithout(holder, dropped) {
    /** @type {NetworkPlus.TraceRecord} */
    const copy = {};
    for (const key of Object.keys(holder)) {
      if (key !== '__proto__' && !dropped.includes(key)) copy[key] = holder[key];
    }
    return copy;
  }

  // A stored (uncompressed) entry is copied at its stored size whatever the
  // directory declares, so budgets count the larger of the two.
  /**
   * @param {NetworkPlus.FflateFileInfo} file
   * @returns {number}
   */
  function entryBytes(file) {
    return Math.max(file.size || 0, file.originalSize || 0);
  }

  /**
   * @param {Uint8Array} archive
   * @param {NetworkPlus.Fflate} fflate
   * @param {NetworkPlus.TraceImportStats} stats
   * @returns {NetworkPlus.TraceSnapshot[]}
   */
  function readNetworkLogs(archive, fflate, stats) {
    let networkLogBytes = 0;
    let logs;
    try {
      logs = fflate.unzipSync(archive, {
        filter: (file) => {
          if (!/(?:^|\/)[^/]*\.network$/.test(file.name)) return false;
          networkLogBytes += entryBytes(file);
          if (networkLogBytes > MAX_NETWORK_LOG_BYTES) {
            throw new TraceImportError('too-large', 'The trace network log exceeds the 256 MiB limit.');
          }
          return true;
        },
      });
    } catch (error) {
      if (error instanceof TraceImportError) throw error;
      throw new TraceImportError('not-a-zip', 'The file is not a readable ZIP archive.');
    }
    const logNames = Object.keys(logs).sort();
    if (logNames.length === 0) {
      throw new TraceImportError('not-a-trace', 'The ZIP has no Playwright network log (*.network).');
    }
    /** @type {NetworkPlus.TraceSnapshot[]} */
    const snapshots = [];
    const decoder = new TextDecoder('utf-8');
    for (const name of logNames) parseNetworkLog(decoder.decode(logs[name]), snapshots, stats);
    return snapshots;
  }

  /**
   * @param {string} text
   * @param {NetworkPlus.TraceSnapshot[]} snapshots
   * @param {NetworkPlus.TraceImportStats} stats
   */
  function parseNetworkLog(text, snapshots, stats) {
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        stats.unreadableLines += 1;
        continue;
      }
      if (!isRecord(event) || event.type !== 'resource-snapshot') continue;
      const snapshot = event.snapshot;
      if (!isRecord(snapshot) || !isRecord(snapshot.request) || !isRecord(snapshot.response)) {
        stats.unreadableLines += 1;
        continue;
      }
      if (snapshots.length >= MAX_ENTRIES) {
        stats.droppedEntries += 1;
        continue;
      }
      snapshots.push(/** @type {NetworkPlus.TraceSnapshot} */ (snapshot));
    }
  }

  /**
   * @param {NetworkPlus.TraceRecord} entry
   * @returns {number}
   */
  function startedAt(entry) {
    // NaN when there is none, or when it is not a date.
    const time = Date.parse(/** @type {string} */ (entry.startedDateTime));
    return Number.isFinite(time) ? time : Infinity;
  }

  /**
   * @param {Uint8Array} archive bytes of a Playwright trace.zip
   * @param {NetworkPlus.Fflate} fflate the vendored decompressor
   * @returns {{ har: NetworkPlus.TraceHar, stats: NetworkPlus.TraceImportStats }}
   */
  function convertPlaywrightTrace(archive, fflate) {
    if (!(archive instanceof Uint8Array)) throw new TraceImportError('unreadable', 'The trace could not be read.');
    if (archive.length > MAX_TRACE_SOURCE_BYTES) {
      throw new TraceImportError('too-large', 'The trace exceeds the 512 MiB limit.');
    }
    const stats = {
      entries: 0,
      inlinedBodies: 0,
      missingBodies: 0,
      omittedBodies: 0,
      droppedEntries: 0,
      unreadableLines: 0,
    };

    // The decompressed logs are released when this call returns, before the
    // bodies are read.
    const snapshots = readNetworkLogs(archive, fflate, stats);
    if (snapshots.length === 0) {
      throw new TraceImportError('no-requests', 'The trace has no recorded network requests.');
    }

    // Second pass: decompress only the bodies the log refers to, within a
    // total budget, so a trace full of screenshots stays cheap to open.
    /** @type {Set<string>} */
    const wanted = new Set();
    for (const snapshot of snapshots) {
      const response = resourceName(snapshot.response.content);
      const request = resourceName(snapshot.request.postData);
      if (response) wanted.add('resources/' + response);
      if (request) wanted.add('resources/' + request);
    }
    let bodyBytes = 0;
    /** @type {Set<string>} */
    const oversized = new Set();
    /** @type {Record<string, Uint8Array | undefined>} */
    const bodies =
      wanted.size === 0
        ? {}
        : fflate.unzipSync(archive, {
            filter: (file) => {
              if (!wanted.has(file.name)) return false;
              const bytes = entryBytes(file);
              if (bytes > MAX_BODY_BYTES || bodyBytes + bytes > MAX_TOTAL_BODY_BYTES) {
                oversized.add(file.name);
                return false;
              }
              bodyBytes += bytes;
              return true;
            },
          });

    const entries = snapshots.map((snapshot) => {
      const entry = copyWithout(snapshot, []);
      const response = copyWithout(snapshot.response, []);
      const request = copyWithout(snapshot.request, []);
      entry.response = response;
      entry.request = request;

      if (isRecord(response.content)) {
        const name = resourceName(response.content);
        const content = copyWithout(response.content, ARCHIVE_KEYS);
        response.content = content;
        if (name && typeof content.text !== 'string') {
          const bytes = bodies['resources/' + name];
          if (bytes) {
            const mime = typeof content.mimeType === 'string' ? content.mimeType : '';
            const text = BINARY_MIME.test(mime) && !SVG_MIME.test(mime) ? null : decodeUtf8(bytes);
            if (text === null) {
              content.text = toBase64(bytes);
              content.encoding = 'base64';
            } else {
              content.text = text;
              delete content.encoding;
            }
            stats.inlinedBodies += 1;
          } else if (oversized.has('resources/' + name)) {
            content.comment = 'Response body omitted: over the Network+ Web trace import limit.';
            stats.omittedBodies += 1;
          } else {
            content.comment = 'Response body is not stored in this trace.';
            stats.missingBodies += 1;
          }
        }
      }

      if (isRecord(request.postData)) {
        const name = resourceName(request.postData);
        const postData = copyWithout(request.postData, ARCHIVE_KEYS);
        request.postData = postData;
        if (name && typeof postData.text !== 'string') {
          const bytes = bodies['resources/' + name];
          const text = bytes ? decodeUtf8(bytes) : null;
          if (text !== null) {
            postData.text = text;
            stats.inlinedBodies += 1;
          } else {
            postData.text = '';
            postData.comment = bytes
              ? 'Request body omitted: binary data.'
              : oversized.has('resources/' + name)
                ? 'Request body omitted: over the Network+ Web trace import limit.'
                : 'Request body is not stored in this trace.';
            if (bytes || oversized.has('resources/' + name)) stats.omittedBodies += 1;
            else stats.missingBodies += 1;
          }
        }
      }
      return entry;
    });

    entries.sort((left, right) => {
      const a = startedAt(left);
      const b = startedAt(right);
      return a < b ? -1 : a > b ? 1 : 0;
    });
    stats.entries = entries.length;
    return {
      har: {
        log: {
          version: '1.2',
          creator: { name: 'Network+ Web (from a Playwright trace)', version: '1' },
          entries,
        },
      },
      stats,
    };
  }

  return {
    MAX_TRACE_SOURCE_BYTES,
    MAX_BODY_BYTES,
    MAX_TOTAL_BODY_BYTES,
    MAX_ENTRIES,
    TraceImportError,
    convertPlaywrightTrace,
  };
});
