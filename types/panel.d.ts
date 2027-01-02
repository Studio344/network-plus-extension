// What the panel keeps while it runs: columns, filters, search and retention.

declare namespace NetworkPlus {
  // ---- Columns ----

  type ColumnId =
    | 'match'
    | 'id'
    | 'method'
    | 'status'
    | 'domain'
    | 'path'
    | 'type'
    | 'operation'
    | 'customHeader'
    | 'duration'
    | 'size'
    | 'clientStart'
    | 'serverDone'
    | 'initiator'
    | 'url'
    | 'waterfall';

  interface Column {
    id: ColumnId;
    label: string;
    width: number;
    /** What the reader chose. A column can still be hidden to make the rest fit. */
    visible: boolean;
  }

  interface Sort {
    colId: ColumnId | null;
    direction: 'asc' | 'desc' | null;
  }

  // ---- Column filters ----

  type FilterOperator =
    | 'contains'
    | 'notcontains'
    | 'equals'
    | 'notequals'
    | 'startswith'
    | 'endswith'
    | 'regex'
    | 'empty'
    | 'notempty'
    | 'gt'
    | 'gte'
    | 'lt'
    | 'lte';

  interface FilterCondition {
    op: FilterOperator;
    value: string;
  }

  interface OperatorFilter extends FilterCondition {
    mode?: undefined;
  }

  interface MethodFilter {
    mode: 'methodSet';
    include?: { [method: string]: boolean };
  }

  interface StatusFilter {
    mode: 'statusSet';
    /** Decides for one status code; the family decides for every other. */
    include?: { [status: string]: boolean };
    excludedFamilies?: string[];
  }

  interface UrlFilter {
    mode: 'urlAdvanced';
    /** This and the two below are comma-separated keywords. */
    includeAny?: string;
    includeAll?: string;
    excludeAny?: string;
    caseSensitive?: boolean;
  }

  /** Times of day as HH:MM. A range whose end is before its start spans midnight. */
  interface TimeFilter {
    mode: 'timeRange';
    start?: string;
    end?: string;
  }

  interface MultiConditionFilter {
    mode: 'multiText';
    conditions?: FilterCondition[];
  }

  /**
   * A stored rule is only known to be an object. Code that reads one allows for missing
   * parts, but not always for parts of another type.
   */
  type FilterRule = OperatorFilter | MethodFilter | StatusFilter | UrlFilter | TimeFilter | MultiConditionFilter;

  type ColumnFilterRules = { [Id in ColumnId]: FilterRule };

  /** The view a reader saved: which columns show, and the filters. */
  interface ViewPreset {
    columns: { [Id in ColumnId]?: boolean };
    filterRules: ColumnFilterRules;
  }

  /** The status buttons above the list. */
  type StatusFacet = 'all' | 'pending' | StatusClass;

  type StatusClass = '2xx' | '3xx' | '4xx' | '5xx' | 'other';

  /** Epoch milliseconds, from the start to before the end. */
  interface EpochRange {
    start: number;
    end: number;
  }

  /** The stretch of time chosen in the traffic overview. */
  interface TimeFacet extends EpochRange {
    /** The start of the overview when the range was chosen. */
    origin?: number;
  }

  // ---- Search ----

  interface SearchKeyword {
    query: string;
    /** Index into SEARCH_COLORS. */
    colorIdx: number;
  }

  interface SearchScope {
    url: boolean;
    reqBody: boolean;
    resBody: boolean;
    reqHeaders: boolean;
    resHeaders: boolean;
  }

  interface SearchOptions {
    caseSensitive: boolean;
    regex: boolean;
    wholeWord: boolean;
  }

  interface SearchPrefs {
    scope: SearchScope;
    options: SearchOptions;
    matchesOnly: boolean;
  }

  interface CompiledQuery {
    /** Global, and null when the query is not a valid regular expression. */
    regex: RegExp | null;
    error: string | null;
  }

  /** Matching rows, and the one the reader last went to: -1 before the first. */
  interface RowMatches {
    matches: RequestRow[];
    currentIndex: number;
  }

  /** The answers of one search refresh, for the next one to reuse. */
  interface SearchMemo {
    /** The scope and options the answers hold for. */
    contextKey: string;
    /** The keywords the bits of an entry stand for. */
    queries: string[];
    rows: SearchMemoRows;
  }

  /** The entries of a memo by row: see createRowTable. */
  interface SearchMemoRows {
    readonly size: number;
    get(row: RequestRow): SearchMemoEntry | undefined;
    set(row: RequestRow, entry: SearchMemoEntry): void;
    delete(row: RequestRow): boolean;
    keys(): IterableIterator<RequestRow>;
  }

  /** What createSearchMatcher returns. */
  interface SearchMatcher {
    memo: SearchMemo;
    changedRows: RequestRow[];
    resume(scope: Partial<SearchScope>, options: Partial<SearchOptions>, queries: string[]): boolean;
    matches(row: RequestRow, query: string): boolean;
  }

  /** The matching rows in list order, for each keyword and for all of them. */
  interface SearchMatchLists {
    all: RequestRow[];
    byKeyword: Map<number, RequestRow[]>;
    add(row: RequestRow): void;
  }

  /** The matches of a sliced search, and what they hold for. */
  interface SearchCollection {
    matcher: SearchMatcher;
    rows: RequestRow[];
    colId: Sort['colId'];
    direction: Sort['direction'];
    key: string;
    rowChanges: number;
    matches: SearchMatchLists;
  }

  interface SearchMemoEntry {
    row: RequestRow;
    /** The searched values, to tell whether the row changed. */
    fields: SearchedRowFields;
    /** One bit per keyword: whether its answer is known, and whether it was a match. */
    known: number;
    hits: number;
  }

  /** The values of a row that a search reads: see readSearchedRowFields. */
  interface SearchedRowFields {
    url: unknown;
    domain: unknown;
    path: unknown;
    method: unknown;
    status: unknown;
    type: unknown;
    failureReason: unknown;
    post: unknown;
    postText: unknown;
    requestHeaders: unknown;
    responseHeaders: unknown;
    contentState: unknown;
    contentEncoding: unknown;
    content: unknown;
    contentText: unknown;
  }

  /** Why a response body was not searched, as the end of its explanation's key. */
  type UnsearchedReason =
    'pending' | 'receiving' | 'queued' | 'missing' | 'overBudget' | 'binary' | 'timeout' | 'failed';

  /** The rows a search has dealt with: see createResponseSearchMarks. A WeakSet is one. */
  interface RowMarks {
    has(row: RequestRow): boolean;
    add(row: RequestRow): unknown;
  }

  /** A search of response bodies the cache does not hold. */
  interface FullResponseSearch {
    /** The keywords and options it searches for. */
    key: string;
    controller: AbortController;
    running: boolean;
    /** Settles when the read that is running ends, however it ends. */
    done?: Promise<void> | null;
    attempted: RowMarks;
    searched: RowMarks;
    /** The indexes of the keywords found in each body. */
    matches: WeakMap<RequestRow, Set<number>>;
    reasons: WeakMap<RequestRow, UnsearchedReason>;
  }

  interface SearchState extends SearchPrefs, RowMatches {
    keywords: SearchKeyword[];
    fullResponses?: FullResponseSearch | null;
    rowColors: Map<RequestRow, Set<number>>;
    rowKeywords: Map<RequestRow, Set<number>>;
    /** By the index of the keyword. */
    perKeyword: Map<number, RowMatches>;
    matchMemo: SearchMemo | null;
    /** The matcher of the sliced search that has just ended, for the refresh that follows it. */
    preparedMatcher?: SearchMatcher | null;
    /** The matches that search collected, for the same refresh. */
    collectedMatches?: SearchCollection | null;
    /** Moves on when a row whose answer may have been collected has changed. */
    rowChanges: number;
    /** The answers of an edited search are being worked out. */
    preparing?: boolean;
    /** Tells that work from what a later edit starts. */
    run?: number;
    /** What getSearchRenderKey gave for a search the regex engine gave up on. */
    failedKey?: string | null;
    /** Rows whose element may show the matches of an earlier search. */
    repaintCandidates: Set<RequestRow>;
  }

  // ---- Retention ----

  interface RetentionSetting {
    unlimited: boolean;
    /** How many requests to keep when not unlimited. */
    requestLimit: number;
  }

  /** What the panel dropped to stay within its limits. */
  interface RetentionTotals {
    evictedRequests: number;
    omittedBodies: number;
    evictedBodies: number;
    truncatedBodies: number;
  }

  interface RetentionState extends RetentionSetting, RetentionTotals {
    /** Why the stored setting was not used, or ''. */
    settingWarning: string;
    responseCacheBytes: number;
    /** Bytes held for each row, least recently used first. */
    responseCacheRows: Map<RequestRow, number>;
  }

  /** Loads response bodies in the background, a few at a time. */
  interface PrefetchScheduler {
    enqueue(row: RequestRow): boolean;
    /** Takes a row the reader opened off the queue and follows its own load. */
    observeForeground(row: RequestRow, promise: Promise<unknown>): boolean;
    cancelRows(rows: Iterable<RequestRow> | null | undefined): void;
    resumeRows(rows: Iterable<RequestRow> | null | undefined): void;
    markRecovered(row: RequestRow): boolean;
    resetFailureSummary(): void;
    whenIdle(): Promise<void>;
    getSnapshot(): PrefetchSnapshot;
  }

  interface PrefetchSnapshot {
    queued: number;
    queueStorage: number;
    backgroundInFlight: number;
    foregroundObserved: number;
    pendingFailureCount: number;
  }

  /** What Undo brings back after a clear. */
  interface ClearUndoSnapshot {
    rows: RequestRow[];
    originalCount: number;
    sampleCaptureActive: boolean;
    context: ClearUndoContext;
    /** What the reader did, for the messages; Clear when missing. */
    actionLabel?: string;
  }

  interface ClearUndoContext {
    columnFilterRules: ColumnFilterRules;
    webSocketOnly: boolean;
    requestStatusFacet: StatusFacet;
    responseBodyIssuesOnly: boolean;
    requestHostFacet: string;
    requestTimeFacet: TimeFacet | null;
    searchKeywords: SearchKeyword[];
    searchScope: SearchScope;
    searchCurrentRow: RequestRow | null;
    searchPerKeywordCurrentRows: [keywordIndex: number, row: RequestRow][];
    selectedRow: RequestRow | null;
    focusedRow: RequestRow | null;
    selectedRows: RequestRow[];
    highlightedRows: [row: RequestRow, colorClass: string][];
    comparedRows: RequestRow[] | null;
    comparisonInvokingRowId: string | null;
    sort: Sort;
    paused: boolean;
    autoScroll: boolean;
    sampleCaptureActive: boolean;
    sampleCapturePreviousPaused: boolean;
    sampleCapturePreviousColumnFilterRules: ColumnFilterRules | null;
    searchPanelVisible: boolean;
    searchMatchesOnly: boolean;
    searchOptions: SearchOptions;
  }

  // ---- Downloads ----

  /** Tests replace these to watch a download. */
  interface DownloadHooks {
    createAnchor?: () => HTMLAnchorElement;
    revoke?: (url: string) => void;
    schedule?: (callback: () => void, delay: number) => unknown;
  }

  // ---- State ----

  interface PanelState {
    columns: Column[];
    /** Columns hidden to make the others fit; never stored. */
    autoHiddenColumnIds: Set<ColumnId>;
    pinnedColumnIds: Set<ColumnId>;

    /** Every captured request the list can show. */
    rows: RequestRow[];
    /** Rows whose data is held: the rows above and those Undo can bring back. */
    retainedRows: Set<RequestRow>;
    activeRows: Set<RequestRow>;
    /** The rows that pass the filters and the buttons above the list. */
    filteredRows: RequestRow[];
    /** The rows that pass the filters alone, or null when no button narrows them. */
    requestScopeRows: RequestRow[] | null;
    pendingLiveRows: RequestRow[];
    liveRowsAwaitingRender: RequestRow[];
    retention: RetentionState;

    columnFilterRules: ColumnFilterRules;
    sort: Sort;
    webSocketOnly: boolean;
    requestStatusFacet: StatusFacet;
    responseBodyIssuesOnly: boolean;
    requestHostFacet: string;
    requestTimeFacet: TimeFacet | null;
    search: SearchState;

    visibleBytes: number;
    renderedActiveFilterCount: number;
    /** What getSearchRenderKey gave at the last full render. */
    renderedSearchKey: string;
    /** The time the cells of the Waterfall column span; null while it is hidden. */
    waterfallRange: EpochRange | null;
    domainSummaryVisible: boolean;

    selectedRow: RequestRow | null;
    focusedRow: RequestRow | null;
    pendingRowFocusId: string | null;
    pendingHeaderFocusId: ColumnId | null;
    pendingHeaderFocusResizer: boolean;
    selectedRows: Set<RequestRow>;
    /** The two compared rows, or null. */
    comparedRows: RequestRow[] | null;
    comparisonInvokingRowId: string | null;
    /** The CSS class of the color the reader gave a row. */
    highlightedRows: Map<RequestRow, string>;

    nextId: number;
    paused: boolean;
    /** Recording stopped since the last live sample. */
    recordingInterrupted: boolean;
    autoScroll: boolean;
    clearUndoSnapshot: ClearUndoSnapshot | null;
    sampleCaptureActive: boolean;
    sampleCapturePreviousPaused: boolean;
    sampleCapturePreviousColumnFilterRules: ColumnFilterRules | null;
    automaticResponsePrefetchScheduler: PrefetchScheduler | null;

    // Set by the parts of the panel that have to hear about a change.
    onResponseContentChanged: ((row: RequestRow) => void) | null;
    onResponseBodyIssueChanged: ((row: RequestRow, membershipChanged: boolean) => void) | null;
    onNavigatedBodyLost: ((row: RequestRow) => void) | null;
    publishResponseBodyIssue: ((row: RequestRow) => void) | null;
    streamRowEvictionSweep?: (evictedRows: Set<RequestRow>) => void;
    syncWsFullCapture?: () => void;
    clearWsFullFrames?: () => void;
    syncSearchUI: (() => void) | null;
    syncSearchKeywordCounts: (() => void) | null;
    syncDomainSummary: (() => void) | null;
    syncTrafficOverview: ((immediate?: boolean) => void) | null;
  }

  // ---- Values and widths of columns ----

  /** What filters and the sort order read from a row. Match and Waterfall are drawn, so they have no value. */
  interface ColumnValues extends Partial<
    Pick<
      RequestRow,
      | 'id'
      | 'method'
      | 'status'
      | 'domain'
      | 'path'
      | 'type'
      | 'operation'
      | 'duration'
      | 'size'
      | 'clientStart'
      | 'clientStartFilter'
      | 'serverDone'
      | 'serverDoneFilter'
      | 'initiator'
      | 'url'
      | 'requestHeaders'
      | 'responseHeaders'
    >
  > {
    match?: undefined;
    waterfall?: undefined;
  }

  type ColumnIds = Set<ColumnId> | ColumnId[];

  interface AutoHideOptions {
    /** Columns the reader brought back. */
    pinnedIds?: ColumnIds;
    /** Columns something else needs, such as the one the rows are sorted by. */
    keepIds?: ColumnIds;
    previousHiddenIds?: ColumnIds;
    /** How much room beyond its width a hidden column needs to come back, in CSS pixels. */
    hysteresis?: number;
    /** The list is so narrow that Path gets shorter and Domain may go as well. */
    compactIdentity?: boolean;
  }

  // ---- Evicting rows, and Undo ----

  /** A Set of rows, or a Map keyed by them. */
  interface RowLookup {
    has(row: RequestRow | null | undefined): boolean;
  }

  /** The places an eviction has to take the evicted rows out of. */
  interface RowReferences {
    allRows?: RequestRow[];
    selectedRow?: RequestRow | null;
    focusedRow?: RequestRow | null;
    selectedRows?: RequestRow[];
    searchMatches?: RequestRow[];
    pendingRows?: RequestRow[];
  }

  /** What Undo puts back: the cleared rows that are still held, and the context without the others. */
  interface ClearUndoRestorePlan extends ClearUndoContext {
    rows: RequestRow[];
    /** How many rows the clear removed. */
    originalCount: number;
  }

  /** What can end the offer to undo a clear. Live traffic ends it only for a cleared sample. */
  type ClearUndoAction = 'undo' | 'live' | 'clear' | 'import' | 'sample' | 'timeout' | 'retention-exhausted';

  /** A snapshot that Undo no longer offers. */
  interface ConsumedClearUndo {
    snapshot: ClearUndoSnapshot;
    disposition: 'restore' | 'dispose';
    /** The Undo button had the focus before it was hidden. */
    undoHadFocus: boolean;
  }

  // ---- Loading response bodies ahead ----

  interface PrefetchSchedulerOptions {
    /** How many rows load at once. */
    concurrency?: number;
    /** Whether the row is still in the list. Asked again before and after its load. */
    isEligible(row: RequestRow): boolean;
    isCached?(row: RequestRow): boolean;
    /** The load the row already has, which is followed instead of starting another. */
    getExistingPromise?(row: RequestRow): Promise<unknown> | null | undefined;
    loadRow(row: RequestRow): Promise<unknown>;
    /** The result is what the load resolved to: the row, or its payload. */
    onSettled?(row: RequestRow, error: unknown, source: 'foreground' | 'background', result: unknown): void;
    shouldReportFailure?(row: RequestRow, error: unknown): boolean;
    /** Milliseconds without another failure before the failures are reported. */
    failureAnnounceMs?: number;
    /** The longest a failure waits to be reported, in milliseconds. */
    failureMaxWaitMs?: number;
    /** What it gives at the first failure of a report is handed to onFailureSummary. */
    getFailureContext?(): unknown;
    onFailureSummary?(failureCount: number, context: unknown): void;
    /** Hears about an error that one of these callbacks threw. */
    onInternalError?(error: unknown): void;
  }

  /** A place in the prefetch queue. The row is null once it has left. */
  interface PrefetchQueueEntry {
    row: RequestRow | null;
  }

  /** A running load. Nobody is told how a canceled one ends. */
  interface PrefetchLoad {
    canceled: boolean;
  }

  // ---- Preferences ----

  type DensityPref = 'auto' | 'standard' | 'compact';

  /** Gets the stored value, which nothing has checked, and a warning when it could not be read. */
  type StoredPrefCallback = (value: unknown, warning?: string) => void;
}
