// Reading HAR and SAZ files, and DevTools' own HAR after a navigation.

declare namespace NetworkPlus {
  type ImportFormat = 'har' | 'saz';

  /**
   * An entry as a HAR file or the DevTools session gives it. Its request and response are
   * known to be objects; the type promises nothing else about it.
   */
  type HarEntrySource = NonNullable<Untrusted<HarEntry>> & {
    readonly request: NonNullable<Untrusted<HarRequest>>;
    readonly response: NonNullable<Untrusted<HarResponse>>;
  };

  /** Is given the entries of a HAR one by one, in file order. */
  type HarEntryHandler = (
    entry: HarEntrySource,
    /** Length of the entry's JSON, without the text of its response body. */
    metadataChars: number,
    /** How many JSON values the entry consists of. */
    metadataNodes: number,
    /** null when the reader was not asked for positions or can no longer tell them. */
    byteRange: ByteRange | null,
    /** Where the response text is, when it can be searched in the bytes of the file. */
    bodyRange: BodyByteRange | null,
  ) => void;

  /** The document, or an object or array in it, while the HAR reader is inside. */
  interface HarNode {
    kind: 'root' | 'object' | 'array';
    /** What has to come next. */
    state: 'value' | 'valueOrEnd' | 'key' | 'keyOrEnd' | 'colon' | 'commaOrEnd' | 'done';
    /** Which part of a HAR it is; '' for everything the reader only skips or copies. */
    role: '' | 'root' | 'log' | 'entries' | 'entry' | 'response' | 'content';
    /** The key read last, or '' when the reader has no use for it. */
    key?: string;
  }

  /** The text of a response body while the HAR reader is inside it. */
  interface HarBodyBuffer {
    /** Where it starts or goes on in the current chunk. */
    start: number;
    chars: number;
    parts: string[];
    /** It exceeds the limit, so its parts were dropped. */
    omitted: boolean;
    limit: number;
  }

  /**
   * A range isHarByteRange accepted for its file. It is a type of its own so that the
   * false branch keeps a range that reaches past the end of the file possible.
   */
  type CheckedByteRange = ByteRange & { readonly [checkedByteRange]: true };
  const checkedByteRange: unique symbol;

  /** An imported entry after normalizeHarEntry: every value in it has its type. */
  interface ImportedEntry extends CapturedEntry {
    startedDateTime: string;
    time: number;
    request: CapturedRequest;
    response: CapturedResponse & { content: HarContent };
    timings: HarTimings;
  }

  // ---- Bodies of the page before ----

  /** The requests in DevTools' own HAR by their URL; null for a URL that several of them have. */
  type NavigatedRequests = Map<string, NavigatedRequest | null>;

  interface NavigatedRequest {
    readonly request: { readonly url?: unknown; readonly method?: unknown };
    readonly startedDateTime?: unknown;
  }
}
