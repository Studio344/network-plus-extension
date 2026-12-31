// Request search, and the worker in payload-search.js that searches whole bodies and messages.

declare namespace NetworkPlus {
  /** What payload-search.js shares with the panel when it is not the worker. */
  interface PayloadSearchApi {
    splitWsJsonRecord(text: string): WsJsonRecord | null;
    decodeWsJsonDisplayEscapes(text: string): string;
  }

  /** A JSON payload and the Socket.IO envelope in front of it, if there is one. */
  interface WsJsonRecord {
    payload: string;
    envelope: string;
  }

  /** The source and flags of a RegExp, which can be posted to a worker. */
  interface PayloadSearchRule {
    source: string;
    flags: string;
  }

  interface PayloadSearchRequest {
    text: string;
    rules: PayloadSearchRule[];
    /** null asks only whether each rule matches; an offset asks for the hits past it. */
    after: number | null;
    webSocketAliases: boolean;
  }

  /** A keyword of an archive search: see planArchiveSearchRules. */
  interface ArchiveSearchRule extends PayloadSearchRule {
    needle?: string;
    exact?: boolean;
  }

  /** HAR entries to search in one read of their file: see scanArchive in payload-search.js. */
  interface ArchiveSearchRequest {
    file: Blob;
    /** The first byte and the end of each entry. */
    ranges: Float64Array;
    rules: ArchiveSearchRule[];
    /** Offset, length and kind of the response text of each entry. */
    bodies: Uint32Array | null;
  }

  /** Zero when no rule matched, a flag per rule, or the content of a body the panel has to decode. */
  type ArchiveSearchAnswer = 0 | boolean[] | Record<string, unknown>;

  /** Rows whose entries are read from the archive at once, in the order of the file. */
  interface ArchiveSearchBatch {
    rows: RequestRow[];
    /** The first byte and the end of the entry of each row. */
    ranges: Float64Array;
  }

  interface PayloadSearchHit {
    offset: number;
    before: string;
    match: string;
    after: string;
  }

  interface PayloadSearchPage {
    hits: PayloadSearchHit[];
    more: boolean;
  }

  /** One answer for each rule. */
  type PayloadSearchResults = (boolean | PayloadSearchPage)[];

  /** Results are null when the text was not searched, and the reason then says why. */
  interface PayloadSearchAnswer {
    results: PayloadSearchResults | null;
    reason?: UnsearchedReason | null;
  }

  /** Searches texts in a worker, one after the other. */
  interface PayloadSearcher {
    /** One answer for each rule, or null when the text was not searched. */
    scan(...args: Parameters<PayloadSearcher['scanWithStatus']>): Promise<PayloadSearchResults | null>;
    scanWithStatus(
      text: string | null | undefined,
      regexes: (RegExp | null)[],
      after?: number | null,
      webSocketAliases?: boolean,
    ): Promise<PayloadSearchAnswer>;
    close(): void;
  }

  /** Has the DevTools session search the whole response body of one of its rows. */
  interface MirrorResponseSearch {
    (
      queries: string[],
      options: Partial<SearchOptions>,
      after: number | null,
      signal: AbortSignal,
      coverage: true,
    ): Promise<PayloadSearchAnswer>;
    (
      queries: string[],
      options: Partial<SearchOptions>,
      after: number | null,
      signal: AbortSignal,
      coverage?: false,
    ): Promise<PayloadSearchResults | null>;
  }

  /** The WebSocket messages a query was looked for in, by id, and the first hit in each that has one. */
  interface StreamSearchResult {
    checked: Iterable<number>;
    matches: Iterable<[messageId: number, hit: PayloadSearchHit]>;
  }

  /** Offsets in a text, from the first character to after the last. */
  interface TextRange {
    start: number;
    end: number;
  }

  /** Where a keyword was found, and which one. */
  interface KeywordHighlight extends TextRange {
    colorIdx: number;
    keywordIndex: number;
  }

  /** What the request counter is written from. A missing number counts as 0. */
  interface RequestCountContext {
    totalCount?: number;
    /** What the filters and the search leave of the total. */
    shownCount?: number;
    /** How many of the shown rows the search found. */
    matchedCount?: number;
    activeFilterCount?: number;
    hasActiveSearch?: boolean;
    matchesOnly?: boolean;
  }

  /** How many response bodies were not searched, by the reason. */
  type UnsearchedBodyCounts = { [Reason in UnsearchedReason]?: number };
}

/** Where the panel finds payload-search.js in a page. */
declare var NetworkPlusPayloadSearch: NetworkPlus.PayloadSearchApi;
