// The messages between a DevTools session and its pop-out tab, and what the two ends ask of the panel around them.
// The code calls the DevTools session the host, and the tab the viewer.

declare namespace NetworkPlus {
  // ---- What the tab sends ----

  type MirrorViewerMessage =
    | MirrorHello
    | MirrorSnapshotRequest
    | MirrorPollPending
    | MirrorRowRequest
    | MirrorSearchCancel
    | MirrorCommand
    | MirrorImportBegin
    | MirrorImportChunk
    | MirrorImportStep<'import-end'>
    | MirrorImportStep<'import-cancel'>;

  interface MirrorHello {
    type: 'hello';
    protocolVersion: number;
    /** Older tabs leave this out and are not sent requests that wait for a response. */
    pendingRows?: boolean;
  }

  interface MirrorSnapshotRequest {
    type: 'snapshot-request';
  }

  /** Has a hidden panel look for requests that wait for a response, because its own timers are throttled. */
  interface MirrorPollPending {
    type: 'poll-pending';
  }

  /** Asks about one row. */
  type MirrorRowRequest =
    | MirrorBodyRequest
    | MirrorWebSocketExportRequest
    | MirrorMessagesRequest
    | MirrorFullSearchRequest
    | MirrorStreamHarRequest;

  interface MirrorRowRequestBase<Type extends string> {
    type: Type;
    /** Counts up in the tab; the answer repeats it. */
    requestId: number;
    rowId: number;
    /** The tab's token. A duplicated tab shares the port, so an answer says whom it is for. */
    viewer: string;
  }

  type MirrorBodyRequest = MirrorRowRequestBase<'body-request'>;

  interface MirrorSessionRequestBase<Type extends string> extends MirrorRowRequestBase<Type> {
    /** The session token that came with the row, because row ids restart in every session. It is only compared. */
    session: unknown;
  }

  interface MirrorWebSocketExportRequest extends MirrorSessionRequestBase<'ws-export-request'> {
    /** Without the frames, the answer only counts them. */
    includeFrames: boolean;
  }

  interface MirrorMessagesRequest extends MirrorSessionRequestBase<'ws-messages-request'> {
    minimumRevision: number;
  }

  interface MirrorFullSearchRequest extends MirrorSessionRequestBase<'full-search-request'> {
    queries: string[];
    options: Partial<SearchOptions>;
    /** null asks only whether each query matches; an offset asks for the hits past it. */
    after: number | null;
    /** The stream messages to search, or null to search the response body. */
    frameIds: number[] | null;
    /** Asks for the reason when the body is not searched. */
    coverage?: boolean;
  }

  interface MirrorStreamHarRequest extends MirrorSessionRequestBase<'stream-har-request'> {
    minimumRevision: number;
    includeBodies: boolean;
  }

  interface MirrorSearchCancel {
    type: 'full-search-cancel';
    requestId: number;
    viewer: string;
    session: unknown;
  }

  interface MirrorCommand {
    type: 'command';
    commandId: number;
    viewer: string;
    name: MirrorCommandName;
    args: MirrorCommandArgs;
  }

  /** What the tab's controls have the DevTools session do. */
  type MirrorCommandName =
    | 'pause-toggle'
    | 'clear'
    | 'undo-clear'
    | 'retention-set'
    | 'stream-toggle'
    | 'stream-reload'
    | 'sse-toggle'
    | 'resend';

  /** The arguments of all commands; each command sends only its own. */
  interface MirrorCommandArgs extends Partial<RetentionSetting> {
    /** For a toggle; stream-toggle without it switches to the other state. */
    enabled?: boolean;
    sseOnly?: boolean;
    spec?: ResendSpec;
    /** The resendEpoch the tab last heard of. */
    epoch?: number;
  }

  /** One step of an import. The command id names the transfer, which as a whole is answered like one command. */
  interface MirrorImportStep<Type extends string> {
    type: Type;
    commandId: number;
    viewer: string;
  }

  interface MirrorImportBegin extends MirrorImportStep<'import-begin'> {
    fileName: string;
    size: number;
    /** The import reads the chunks as they come, and each has to be acknowledged before the next. */
    stream?: true;
    /** The tab's name for the file, so that its rows can read their bodies from the file there. */
    harSourceToken?: string;
  }

  interface MirrorImportChunk extends MirrorImportStep<'import-chunk'> {
    /** Base64. */
    data: string;
  }

  // ---- What the DevTools session sends ----

  type MirrorHostMessage =
    | MirrorSnapshotStart
    | MirrorSnapshotRows
    | MirrorSnapshotEnd
    | MirrorSync
    | MirrorRowPush
    | MirrorResponseBodyIssue
    | MirrorBodyResult
    | MirrorWebSocketExportResult
    | MirrorMessagesResult
    | MirrorFullSearchResult
    | MirrorStreamHarResult
    | MirrorImportAck
    | MirrorCommandResult;

  interface MirrorSnapshotStart {
    type: 'snapshot-start';
    /** Tells the chunks of this snapshot from those of an earlier one. */
    generation: number;
    session: string;
    total: number;
    protocolVersion: number;
    // The requests this session answers. An older one leaves out those it does not know.
    webSocketExport: boolean;
    webSocketMessages: boolean;
    fullPayloadSearch: boolean;
    streamHarExport: boolean;
  }

  interface MirrorSnapshotRows {
    type: 'snapshot-rows';
    generation: number;
    rows: MirrorWireRow[];
  }

  interface MirrorSnapshotEnd {
    type: 'snapshot-end';
    generation: number;
  }

  /** Sent every second. When the count or the largest id is not the tab's own, the tab asks for a snapshot. */
  interface MirrorSync {
    type: 'sync';
    session: string;
    count: number;
    maxId: number;
    paused: boolean;
    control: MirrorControlState | null;
  }

  /** The state of the DevTools session's controls, for those of the tab. */
  interface MirrorControlState {
    paused: boolean;
    retention: RetentionSetting;
    undoAvailable: boolean;
    streamCapture: MirrorStreamCaptureState;
    /** The origin a request can be sent again to, or ''. */
    resendOrigin: string;
    /** Goes up with every navigation, so that a resend meant for an earlier document is refused. */
    resendEpoch: number;
    /** Whether opening the tab minimized DevTools; null until the browser has answered. */
    devtoolsMinimized: boolean | null;
  }

  interface MirrorStreamCaptureState {
    supported: boolean;
    enabled: boolean;
    // Missing while the session has no stream capture.
    /** Messages come from DevTools' own record, not from a wrapper in the page. */
    native?: boolean;
    sseSupported?: boolean;
    sseEnabled?: boolean;
    sseNative?: boolean;
    reloadSupported?: boolean;
  }

  /** A row as the DevTools session sends it to the pop-out tab, which asks for the body when it needs one. */
  interface MirrorWireRow {
    id: number;
    /** null when an earlier issue is over. */
    responseBodyIssue?: ResponseBodyIssue | null;
    harSource?: MirrorWireHarSource;
    pending?: true;
    receiving?: true;
    unfinished?: true;
    overviewUnknownStart?: true;
    overviewUnknownDuration?: true;
    wsArchive?: true;
    wsArchiveOmitted?: number;
    /** Only a live stream has one. */
    streamRevision?: number;
    webSocket?: true;
    startedDateTime: string;
    time: number;
    initiator: RowInitiator | null;
    _fromCache?: HarCacheSource;
    _resourceType?: string;
    request: {
      method: string;
      url: string;
      headers: NamedValue[];
      postData: HarPostData | null;
      bodySize: number;
    };
    response: {
      status: number | '';
      statusText: string;
      _error?: string;
      redirectURL?: string;
      _fetchedViaServiceWorker?: boolean;
      _transferSize?: number;
      httpVersion: string;
      headers: NamedValue[];
      bodySize: number;
      content: { mimeType: string; size: number; compression?: number };
    };
    timings: HarTimings;
  }

  /** The range is null when the positions read during the import cannot be trusted. */
  interface MirrorWireHarSource extends Omit<MirrorHarSource, 'byteIndex'> {
    /** Whether the entry in the file has a body. */
    body?: boolean;
    /** The DevTools session left the body out. */
    omitted?: true;
  }

  interface MirrorRowPush {
    type: 'row';
    session: string;
    row: MirrorWireRow;
  }

  interface MirrorResponseBodyIssue {
    type: 'response-body-issue';
    session: string;
    rowId: number;
    /** null when the body has none any more. */
    responseBodyIssue: ResponseBodyIssue | null;
  }

  interface MirrorBodyResult extends RawResponsePayload {
    type: 'body-result';
    // Repeated from the request without a check.
    requestId: unknown;
    viewer: unknown;
    ok: boolean;
    /** Why there is no body. */
    error?: string;
  }

  /**
   * What an answer about a row repeats from its request. An answer that is not ok has no
   * result; one to a search may say why.
   */
  interface MirrorRowAnswer<Type extends string> {
    type: Type;
    requestId: number;
    viewer: string;
    rowId: number;
    session: string;
  }

  /** Frames come in chunks. */
  interface MirrorWebSocketExportResult extends MirrorRowAnswer<'ws-export-result'>, Partial<WebSocketExport> {
    ok: boolean;
    /** The number of the first frame in this chunk. */
    offset?: number;
    /** This is the last chunk. */
    complete?: boolean;
  }

  interface MirrorMessagesResult extends MirrorRowAnswer<'ws-messages-result'>, Partial<StreamMessagesSnapshot> {
    ok: boolean;
  }

  interface MirrorFullSearchResult extends MirrorRowAnswer<'full-search-result'> {
    ok: boolean;
    /** What was found in the stream messages asked about, or in the response body. */
    hits?: MirrorMessageHits | PayloadSearchResults | null;
    /** Why the body was not searched, if the request asked. */
    reason?: UnsearchedReason;
  }

  /** A StreamSearchResult with arrays, which a port can carry, unlike a Set or a Map. */
  interface MirrorMessageHits extends StreamSearchResult {
    checked: number[];
    matches: [messageId: number, hit: PayloadSearchHit][];
  }

  /** The entry comes as JSON, in chunks. */
  interface MirrorStreamHarResult extends MirrorRowAnswer<'stream-har-result'> {
    ok: boolean;
    revision?: number;
    /** Where this chunk starts, and how long the text is: both in UTF-16 units. */
    offset?: number;
    total?: number;
    data?: string;
  }

  /** The import took a chunk of a file that is read as it comes. */
  interface MirrorImportAck {
    type: 'import-ack';
    // Repeated from the import without a check.
    commandId: unknown;
    viewer: unknown;
  }

  interface MirrorCommandResult {
    type: 'command-result';
    // Repeated from the command without a check.
    commandId: unknown;
    viewer: unknown;
    ok: boolean;
    /** '' when the command worked. */
    error: string;
  }

  // ---- What arrives ----

  /**
   * A message as it comes out of the port. Comparing its type says what it claims to be; nothing else about it has
   * been checked, and code ignores a type that is not listed.
   */
  type MirrorReceived<Message extends { type: string }> = Message extends unknown
    ? { readonly type: Message['type'] } & {
        readonly [Key in Exclude<keyof Message, 'type'>]?: Untrusted<Message[Key]>;
      }
    : never;

  // ---- The end in the DevTools session ----

  interface MirrorHostOptions {
    postMessage: (message: MirrorHostMessage) => void;
    getRows: () => RequestRow[];
    isPaused: () => boolean;
    /** The id is what the tab sent. */
    fetchBodyForRow: (rowId: unknown) => Promise<RawResponsePayload>;
    getControlState?: () => MirrorControlState;
    executeCommand?: (name: string, args: NonNullable<Untrusted<MirrorCommandArgs>>, done: MirrorDone) => void;
    receiveImportFile?: (
      fileName: string,
      parts: Uint8Array<ArrayBuffer>[],
      done: MirrorDone,
      harSourceToken: string | null,
    ) => void;
    receiveHarStream?: (
      fileName: string,
      stream: ReadableStream<Uint8Array<ArrayBuffer>>,
      done: MirrorDone,
      harSourceToken: string | null,
      size: number,
    ) => void;
  }

  /** Takes '' when it worked, or the reason why not. */
  type MirrorDone = (error: string) => void;

  /** An import that is coming in from the tab. */
  interface MirrorImportTransfer {
    commandId: unknown;
    viewer: unknown;
    fileName: string;
    size: number;
    harSourceToken: string | null;
    /** The file so far, when nothing reads it as it comes. */
    parts: Uint8Array<ArrayBuffer>[];
    receivedBytes: number;
    writer: WritableStreamDefaultWriter<Uint8Array<ArrayBuffer>> | null;
    /** The last chunk has not been taken yet. */
    writing: boolean;
    /** The tab sent everything, and the writer is closing. */
    ending?: boolean;
  }

  // ---- The end in the tab ----

  interface MirrorViewerOptions {
    /** Throws when the session is not connected. */
    postMessage: (message: MirrorViewerMessage) => void;
    /** The session is what the message said, unchecked. */
    appendWireRow: (wireRow: NonNullable<Untrusted<MirrorWireRow>>, session: unknown) => void;
    applyWireSnapshot: (wireRows: Untrusted<MirrorWireRow>[], options: MirrorSnapshotOptions) => void;
    applyWireResponseBodyIssue?: (rowId: number, issue: ResponseBodyIssue | null) => void;
    getLocalCount: () => number;
    getLocalMaxId: () => number;
    onHostSync?: (message: MirrorReceived<MirrorSync>) => void;
  }

  interface MirrorSnapshotOptions {
    /** The rows on screen are another session's, so none of them has a counterpart in the snapshot. */
    sessionChanged: boolean;
    /** null when the session did not name itself. */
    session: string | null;
  }

  /** A snapshot that is still coming in, and what its session can answer. */
  interface MirrorPendingSnapshot extends MirrorSnapshotOptions {
    generation: unknown;
    rows: Untrusted<MirrorWireRow>[];
    webSocketExport: boolean;
    webSocketMessages: boolean;
    fullPayloadSearch: boolean;
    streamHarExport: boolean;
  }

  /** What the callback of each request gets once the answer has been checked. */
  interface MirrorAnswers {
    'body-request': RawResponsePayload;
    'ws-export-request': WebSocketExport;
    'ws-messages-request': StreamMessagesSnapshot;
    'full-search-request': MirrorSearchAnswer;
    'stream-har-request': HarEntrySource;
  }

  /** null when nothing was searched. */
  type MirrorSearchAnswer = StreamSearchResult | PayloadSearchResults | PayloadSearchAnswer | null;

  /** Called once, with an error or with the answer. */
  type MirrorCallback<Answer> = (...result: [error: Error, answer: null] | [error: null, answer: Answer]) => void;

  /** What a request says besides its number, its row and its tab. */
  type MirrorRequestOptions<Type extends MirrorRowRequest['type']> = Omit<
    Extract<MirrorRowRequest, { type: Type }>,
    keyof MirrorRowRequestBase<Type>
  >;

  /** A request that waits for its answer. */
  type MirrorPendingRequest =
    | MirrorPending<MirrorBodyRequest>
    | MirrorPendingWebSocketExport
    | MirrorPending<MirrorMessagesRequest>
    | MirrorPending<MirrorFullSearchRequest>
    | MirrorPendingStreamHar;

  type MirrorPending<Request extends MirrorRowRequest> = Omit<Request, 'requestId' | 'viewer'> & {
    /** A request for a body names none. */
    session?: unknown;
    /** The answer is the one MirrorAnswers lists for the type of the request. */
    callback: (error: Error | null, answer: MirrorAnswers[keyof MirrorAnswers] | null) => void;
    timer: MirrorTimer;
  };

  interface MirrorPendingWebSocketExport extends MirrorPending<MirrorWebSocketExportRequest> {
    /** What has arrived of the answer. */
    payload?: Required<WebSocketExport>;
  }

  interface MirrorPendingStreamHar extends MirrorPending<MirrorStreamHarRequest> {
    /** What has arrived of the entry's JSON, and its length. */
    chunks?: string[];
    received?: number;
    /** What the first chunk said, which the others have to repeat. */
    revision?: number;
    total?: number;
  }

  /** What setTimeout returns: in Node, where the tests run, an object whose unref lets the process end. */
  type MirrorTimer = ReturnType<typeof setTimeout> & { unref?(): void };

  /** A command or an import that waits for its result. */
  interface MirrorPendingCommand {
    callback: (error: Error | null) => void;
    timer: MirrorTimer | null;
    restartTimer: () => void;
    /** Set while a chunk waits to be taken. */
    acknowledge?: (() => void) | null;
  }

  /** Has the DevTools session search the whole of what a row holds. */
  interface MirrorFullSearch {
    /** Searches stream messages, by their ids. */
    (
      rowId: number,
      session: unknown,
      queries: string[],
      options: Partial<SearchOptions>,
      after: null,
      frameIds: number[],
      signal?: AbortSignal,
    ): Promise<StreamSearchResult | null>;
    /** Searches the response body. With coverage, the answer says why a body was not searched. */
    (
      rowId: number,
      session: unknown,
      queries: string[],
      options: Partial<SearchOptions>,
      after: number | null,
      frameIds: null,
      signal?: AbortSignal,
      coverage?: boolean,
    ): Promise<PayloadSearchAnswer | PayloadSearchResults | null>;
  }
}
