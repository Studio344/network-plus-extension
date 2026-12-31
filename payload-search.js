'use strict';

/**
 * @param {string} text
 * @returns {NetworkPlus.WsJsonRecord | null}
 */
function splitWsJsonRecord(text) {
  let payload = text.trimStart();
  const legacy = /^([456]):(?:\d+\+?)?:(?:\/[^:\r\n]*)?:/.exec(payload);
  const kind = legacy?.[1];
  let envelope = legacy?.[0] || /^4[23](?:\/[^,\r\n]*,)?\d*(?=\[)/.exec(payload)?.[0] || '';
  if (kind === '6') {
    const ack = /^\d+\+/.exec(payload.slice(envelope.length));
    if (!ack) return null;
    envelope += ack[0];
  }
  if (envelope) payload = payload.slice(envelope.length).trimStart();
  if (!/^[[{]/.test(payload) || (kind === '5' && !payload.startsWith('{')) ||
      (kind === '6' && !payload.startsWith('['))) return null;
  return { payload, envelope };
}

/**
 * @param {string} text
 * @returns {string}
 */
function decodeWsJsonDisplayEscapes(text) {
  // Consume each escape as a unit so \\uXXXX stays a literal backslash followed by text.
  return text.replace(/\\u([dD][89aAbB][\da-fA-F]{2})\\u([dD][c-fC-F][\da-fA-F]{2})|\\u([\da-fA-F]{4})|\\[\s\S]/g,
    /**
     * @param {string} escape
     * @param {string | undefined} high
     * @param {string | undefined} low
     * @param {string | undefined} single
     */
    (escape, high, low, single) => {
      if (!high && !single) return escape;
      const character = high
        ? String.fromCharCode(parseInt(high, 16), parseInt(/** @type {string} */ (low), 16))
        : String.fromCharCode(parseInt(/** @type {string} */ (single), 16));
      // Keep the joiner and variation selectors used in emoji sequences.
      if (character === '\u200d' || character === '\ufe0e' || character === '\ufe0f') return character;
      return /** @type {number} */ (character.codePointAt(0)) >= 0xa0 &&
        !/[\p{C}\p{Z}\p{Default_Ignorable_Code_Point}]/u.test(character) ? character : escape;
    });
}

/**
 * @param {string} text
 * @returns {string}
 */
function wsDisplayText(text) {
  if (!text.includes('\\u')) return text;
  const separator = '\u001e';
  const framed = text.includes(separator);
  const records = framed ? text.split(separator, 18) : [text];
  if (framed && (records.length > 17 || records.pop() !== '')) return text;
  const decoded = [];
  try {
    for (const record of records) {
      const json = splitWsJsonRecord(record);
      if (!json || (framed && !record.trimStart().startsWith('{'))) return text;
      JSON.parse(json.payload);
      const start = record.length - record.trimStart().length + json.envelope.length;
      decoded.push(record.slice(0, start) + decodeWsJsonDisplayEscapes(record.slice(start)));
    }
  } catch (_error) {
    return text;
  }
  return decoded.join(separator) + (framed ? separator : '');
}

/**
 * @param {string} text
 * @param {RegExp} regex with the global flag
 * @param {number} after hits that end by this offset are left out
 * @returns {NetworkPlus.PayloadSearchPage}
 */
function findPayloadHits(text, regex, after) {
  regex.lastIndex = 0;
  /** @type {NetworkPlus.PayloadSearchHit[]} */
  const hits = [];
  let match;
  while ((match = regex.exec(text)) !== null) {
    if (!match[0].length) {
      regex.lastIndex += 1;
      continue;
    }
    const end = regex.lastIndex;
    if (end <= after) continue;
    if (hits.length === 100) return { hits, more: true };
    const shownEnd = Math.min(end, match.index + 160);
    hits.push({
      offset: match.index,
      before: text.slice(Math.max(0, match.index - 80), match.index),
      match: text.slice(match.index, shownEnd),
      after: shownEnd === end ? text.slice(end, end + 80) : '',
    });
  }
  return { hits, more: false };
}

// Search the source text off the inspector thread. Only hit flags or
// bounded excerpts come back; never send the source back to the view.
/** @param {MessageEvent<NetworkPlus.PayloadSearchRequest>} event */
function scanPayload({ data }) {
  const { text, rules, after, webSocketAliases } = data;
  /** @type {string | undefined} */
  let displayText;
  /** @type {NetworkPlus.PayloadSearchResults} */
  const results = rules.map(({ source, flags }) => {
    const regex = new RegExp(source, flags);
    if (after === null) return regex.test(text);
    const result = findPayloadHits(text, regex, after);
    if (webSocketAliases && !result.hits.length) {
      if (displayText === undefined) displayText = wsDisplayText(text);
      if (displayText !== text) return findPayloadHits(displayText, regex, 0);
    }
    return result;
  });
  self.postMessage(results);
}

// A body the import found in the file: the bytes between its quotes are the
// text itself (BODY_VERBATIM) or hold the plain escapes of JSON.stringify
// (BODY_ESCAPED). Zero stands for a body that was not located.
const BODY_VERBATIM = 1;

// Searches the response bodies of HAR entries the panel has already validated,
// reading their byte ranges in one go. Each entry gets one hit flag per rule,
// or 0 when no rule matched; a body that is encoded or absent comes back as
// its content object, because decoding it needs the row's charset. Null asks
// the panel to read row by row.
//
// ranges holds two numbers per entry: its first byte and its end.
//
// bodies holds three numbers per entry for the bodies the import located: the
// offset of the opening quote inside the entry, the length of the string with
// its quotes, and its kind. Such a body is searched in the bytes of the file,
// without parsing its entry. A rule with a needle is looked for in the whole
// read at once: the needle is printable ASCII without a quote or a backslash,
// so it cannot reach across the quotes around a body, each of its characters
// stands for itself in the file, and wherever the decoded text holds it, so
// do the bytes. A find in a verbatim body is a match of an exact rule; every
// other find is checked against the decoded text, which also answers the
// rules without a needle.
/**
 * @param {NetworkPlus.ArchiveSearchRequest} data
 * @param {Promise<ArrayBuffer>} reading the bytes from the first entry to the end of the last
 */
async function scanArchive({ ranges, rules, bodies }, reading) {
  let results;
  try {
    const count = ranges.length / 2;
    const start = ranges[0];
    const bytes = new Uint8Array(await reading);
    const decoder = new TextDecoder();
    const regexes = rules.map(({ source, flags }) => new RegExp(source, flags));
    /** @type {NetworkPlus.ArchiveSearchAnswer[]} */
    const answers = new Array(count).fill(0);
    const mark = (/** @type {number} */ entry, /** @type {number} */ rule) => {
      if (answers[entry] === 0) answers[entry] = new Array(rules.length).fill(false);
      /** @type {boolean[]} */ (answers[entry])[rule] = true;
    };
    /** @type {number[]} */
    const located = [];
    for (let entry = 0; bodies && entry < count; entry += 1) {
      if (bodies[entry * 3 + 2]) located.push(entry);
    }
    if (bodies && located.length) {
      // A body that starts with U+FEFF keeps it, as it does inside its entry.
      const bodyDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
      // The text of a body lies between these two places of the read.
      const from = (/** @type {number} */ entry) => ranges[entry * 2] - start + bodies[entry * 3] + 1;
      const to = (/** @type {number} */ entry) => from(entry) + bodies[entry * 3 + 1] - 2;
      // A place that does not lie between two quotes is not a body: the catch
      // below then leaves every entry of the read to be searched alone.
      for (const entry of located) {
        if (bytes[from(entry) - 1] !== 34 || bytes[to(entry)] !== 34) throw new Error('body position');
      }
      /** @type {Map<number, string>} */
      const texts = new Map();
      const matches = (/** @type {number} */ entry, /** @type {number} */ rule) => {
        let text = texts.get(entry);
        if (text === undefined) {
          text = bodies[entry * 3 + 2] === BODY_VERBATIM
            ? bodyDecoder.decode(bytes.subarray(from(entry), to(entry)))
            : /** @type {string} */ (JSON.parse(bodyDecoder.decode(bytes.subarray(from(entry) - 1, to(entry) + 1))));
          texts.set(entry, text);
        }
        regexes[rule].lastIndex = 0;
        return regexes[rule].test(text);
      };
      // One character for each byte, so a place in it is a place in the read.
      let raw = '';
      rules.forEach(({ needle, flags, exact }, rule) => {
        if (typeof needle !== 'string') {
          for (const entry of located) {
            if (matches(entry, rule)) mark(entry, rule);
          }
          return;
        }
        if (!raw) raw = new TextDecoder('latin1').decode(bytes);
        const probe = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags);
        let next = 0;
        probe.lastIndex = from(located[0]);
        for (let found = probe.exec(raw); found; found = probe.exec(raw)) {
          const end = found.index + needle.length;
          while (next < located.length && to(located[next]) < end) next += 1;
          if (next === located.length) break;
          const entry = located[next];
          if (found.index < from(entry)) {
            // Between two bodies: the search goes on at the next one.
            probe.lastIndex = from(entry);
            continue;
          }
          if ((exact && bodies[entry * 3 + 2] === BODY_VERBATIM) || matches(entry, rule)) mark(entry, rule);
          probe.lastIndex = to(entry);
          next += 1;
          // Nothing after the last body can count.
          if (next === located.length) break;
        }
      });
    }
    for (let entry = 0; entry < count; entry += 1) {
      if (bodies && bodies[entry * 3 + 2]) continue;
      // The panel has read this entry before, so it has a response.
      const parsed = /** @type {{ response: { content?: Record<string, unknown> | null } }} */ (
        JSON.parse(decoder.decode(bytes.subarray(ranges[entry * 2] - start, ranges[entry * 2 + 1] - start)))
      );
      const content = parsed.response.content;
      const text = content?.text;
      if (typeof text !== 'string' || content?.encoding === 'base64') {
        answers[entry] = content || {};
        continue;
      }
      regexes.forEach((regex, rule) => {
        regex.lastIndex = 0;
        if (regex.test(text)) mark(entry, rule);
      });
    }
    results = answers;
  } catch (_error) {
    results = null;
  }
  self.postMessage(results);
}

const payloadSearch = Object.freeze({ splitWsJsonRecord, decodeWsJsonDisplayEscapes });
if (typeof module !== 'undefined' && module.exports) module.exports = payloadSearch;
else if (typeof document === 'undefined') {
  // Answers go back in the order of the questions, which can come while the
  // file is read for an earlier one. The next read then runs beside its scan.
  let turn = Promise.resolve();
  let queued = 0;
  self.onmessage = (event) => {
    const { data } = event;
    if (!data.file && !queued) {
      scanPayload(event);
      return;
    }
    queued += 1;
    /** @type {Promise<ArrayBuffer> | null} */
    const reading = data.file ? data.file.slice(data.ranges[0], data.ranges[data.ranges.length - 1]).arrayBuffer() : null;
    // scanArchive reports a failed read when its turn comes.
    reading?.catch(() => {});
    turn = turn.then(() => (reading ? scanArchive(data, reading) : scanPayload(event)))
      // The panel hears of a scan that throws through the worker's error event.
      .catch((error) => { setTimeout(() => { throw error; }); })
      .then(() => { queued -= 1; });
  };
}
else globalThis.NetworkPlusPayloadSearch = payloadSearch;
