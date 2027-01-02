// Captured requests: what comes in, and the rows the panel keeps of them.

declare namespace NetworkPlus {
  /** Where a response came from when it did not come over the network. */
  type ServedFrom = '' | HarCacheSource | 'service-worker';

  type BodyEncoding = '' | 'base64';

  type ResponseContentState =
    | 'not-loaded'
    | 'loading'
    | 'pending-admission'
    | 'cached'
    | 'omitted'
    | 'evicted'
    | 'row-evicted'
    | 'unavailable'
    | 'error';

  /** Why reading a response body failed, as a key of its explanation. */
  type ResponseBodyIssue = 'timeout' | 'browser' | 'processing' | 'unavailable' | 'navigation';

  type CaptureSource = 'live' | 'import' | 'sample';

  // ---- Entries ----

  /**
   * A request in the shape of a HAR entry, as buildRowFromRequest takes it from DevTools,
   * an imported file or the sample, or in the pop-out tab from the DevTools session. What
   * the source does not state is missing.
   */
  interface CapturedEntry extends BodySource {
    startedDateTime?: string;
    time?: number;
    request?: CapturedRequest;
    response?: CapturedResponse;
    timings?: HarTimings;
    initiator?: HarInitiator | null;
    /** The same in a HAR file. */
    _initiator?: HarInitiator | null;
    _fromCache?: HarCacheSource;
    _resourceType?: string;
    /**
     * The start is a stand-in, so the overview leaves the request out. A missing start
     * does not set this: see clientStartEpoch.
     */
    overviewUnknownStart?: boolean;
    overviewUnknownDuration?: boolean;
    /** An imported WebSocket conversation, which gets no further messages. */
    wsArchive?: boolean;
    /** How many messages the imported file left out. */
    wsArchiveOmitted?: number;
  }

  interface CapturedRequest {
    method?: string;
    url?: string;
    httpVersion?: string;
    headers?: NamedValue[];
    postData?: HarPostData | null;
    bodySize?: number;
  }

  interface CapturedResponse {
    /** '' for a stream without an HTTP status, in the pop-out tab. */
    status?: number | '';
    statusText?: string;
    httpVersion?: string;
    headers?: NamedValue[];
    content?: Partial<HarContent>;
    redirectURL?: string;
    bodySize?: number;
    /** null when the request did not fail. */
    _error?: string | null;
    _fetchedViaServiceWorker?: boolean;
    _transferSize?: number;
  }

  /** A DevTools request, which can be asked for its body, or a stand-in that holds one. */
  interface BodySource {
    getContent?(callback: (content: unknown, encoding: unknown) => void): void;
    /** Set on a stand-in for a body that was read back after a navigation. */
    holdsNavigatedBody?: boolean;
    releaseNavigatedBody?(): void;
  }

  /** A body as its source gave it. */
  interface RawResponsePayload {
    content?: unknown;
    encoding?: unknown;
  }

  /** The same for a search, which says why there is no text. */
  interface SearchableResponsePayload extends RawResponsePayload {
    reason?: UnsearchedReason;
  }

  /** A measured body. Content and text are null when the content alone exceeds the limit it was measured against. */
  interface ResponsePayload {
    content: string | null;
    encoding: BodyEncoding;
    /** The decoded text; the content itself when that is text already. */
    text: string | null;
    /** UTF-8 bytes of the content, plus those of the text when it differs; a lower bound when the content is null. */
    bytes: number;
  }

  // ---- Rows ----

  interface RowInitiator {
    text: string;
    typeLabel: string;
    url?: string;
    lineNumber?: number;
  }

  /** One request in the list. */
  interface RequestRow extends RowInternals {
    id: number;
    method: string;
    url: string;
    domain: string;
    path: string;
    /** 0 until a response arrives, and when none does; '' for a stream without an HTTP status. */
    status: number | '';
    statusText: string;
    /** The response's MIME type. */
    type: string;
    protocol: string;
    /** Transferred bytes, or the content size when the capture has no other. */
    size: number;
    /** What Chrome counted on the network, headers included; 0 when the capture does not say. */
    transferSize?: number;
    /**
     * This size and the two below are -1 when not known. What the capture leaves out is
     * measured from the request body or taken from the content size.
     */
    requestBodySize: number;
    responseBodySize: number;
    responseContentSize: number;
    /** null when the capture does not state it. */
    responseCompression: number | null;
    /** Local time of day, for the grid; the captured text itself when that is not a date. */
    clientStart: string;
    serverDone: string;
    clientStartFilter: string;
    serverDoneFilter: string;
    /**
     * Epoch milliseconds, like serverDoneEpoch. Without a date, both are
     * Number.MAX_SAFE_INTEGER, which sorts after every date.
     */
    clientStartEpoch: number;
    serverDoneEpoch: number;
    duration: number;
    startedDateTime: string;
    requestHeaders: NamedValue[];
    responseHeaders: NamedValue[];
    requestPostData: HarPostData | null;
    /** The GraphQL operation or JSON-RPC method the request body names. */
    operation: string;
    timings: HarTimings;
    initiator: RowInitiator | null;
    /** Chromium's word for what was requested, such as 'xhr', or ''. */
    resourceType?: string;
    /** Where the capture says a redirect went, or ''. */
    redirectURL?: string;
    responseContent: string | null;
    responseContentEncoding: BodyEncoding;
    /** The body as text, once it was read; decoded when it came as base64. */
    responseContentText: string | null;
    responseContentBytes: number;
    responseContentState: ResponseContentState;
    /** Why there is no body, in English; localizeBodyReason translates it for display. */
    responseContentReason: string;
    responseContentError: Error | null;
    /** A Chromium network error such as net::ERR_FAILED, or '' when the request did not fail. */
    failureReason: string;
    servedFrom: ServedFrom;
  }

  /** What names a GraphQL or JSON-RPC call in a request body. */
  interface OperationCall {
    operationName: string;
    query: string;
    method: string;
  }

  /** The panel's own bookkeeping for a row. */
  interface RowInternals {
    _captureSource?: CaptureSource;
    _pendingRequest?: boolean;
    /** A pending request whose status and headers have arrived. */
    _receivingResponse?: boolean;
    /** DevTools never reported the end of the request. */
    _unfinishedResponse?: boolean;
    _overviewUnknownStart?: boolean;
    _overviewUnknownDuration?: boolean;

    // Reading the response body.
    _reqObj?: BodySource | null;
    _responseContentPromise?: Promise<RequestRow> | null;
    _responsePayloadPromise?: Promise<ResponsePayload> | null;
    /** The same with the per-body limit, which an export must not share. */
    _boundedResponsePayloadPromise?: Promise<ResponsePayload> | null;
    _liveRawResponsePromise?: Promise<RawResponsePayload> | null;
    _responseBodyIssue?: ResponseBodyIssue | null;
    /** The page navigated after this request, so DevTools may no longer have its body. */
    _responseBodyNavigationObserved?: boolean;

    // Retention.
    _managedRetention?: boolean;
    /** The row was dropped, and nothing may fill it again. */
    _retentionDisposed?: boolean;
    _responseOmissionCounted?: boolean;
    _previewTruncationCounted?: boolean;

    // An imported file the row can be read from again.
    _originalHarHasBody?: boolean;
    _readImportedHarEntry?: ((isCurrent: () => boolean) => Promise<HarEntrySource>) | null;
    _responseSearchSource?: HarBodyLocation | SazBodyLocation | null;
    _mirrorHarSource?: MirrorHarSource | null;

    // WebSocket and event-stream rows.
    _wsArchive?: boolean;
    _wsArchiveOmitted?: number;
    /** The socket's number; only a live stream has one. */
    _wsSocketId?: number;
    /** The frames a HAR export writes, from the first one on. */
    _wsFrames?: StreamFrame[] | null;
    _wsFramesDropped?: number;
    /** The latest messages, for the Messages pane. */
    _wsMessages?: StreamMessage[];
    _wsMessagesOmitted?: number;
    _wsMessageId?: number;
    _wsSentCount?: number;
    _wsReceivedCount?: number;
    _readWsFullFrame?: (frame: StreamMessage, offset: number, timeout: number) => Promise<unknown>;
    _readWsHarEntry?: ((isCurrent: () => boolean, frame: StreamMessage) => Promise<unknown>) | null;
    /** Goes up with every change, so the pop-out can tell an old answer from a new one. */
    _streamRevision?: number;
    // The first three name and follow a WebSocket in DevTools' own record, the others an event stream.
    _nativeWsKey?: string;
    _nativeWsCursor?: number;
    _nativeWsFinished?: boolean;
    _nativeStreamKey?: string;
    _nativeStreamCursor?: number;
    _nativeStreamFinished?: boolean;
    _nativeStreamLive?: boolean;

    // The pop-out tab: rows there ask the DevTools session for what they lack.
    _mirrorStreamRevision?: number | null;
    _mirrorBodyConnected?: () => boolean;
    _mirrorFetchBody?: () => Promise<RawResponsePayload>;
    _mirrorFetchStreamHar?: (minimumRevision: number, includeBodies: boolean) => Promise<HarEntrySource>;
    _mirrorFetchWebSocketExport?: (includeFrames: boolean) => Promise<WebSocketExport>;
    _mirrorFetchWsMessages?: (minimumRevision: number) => Promise<StreamMessagesSnapshot>;
    _mirrorSearchResponse?: MirrorResponseSearch;
    _mirrorSearchWs?: (query: string, messageIds: number[], signal: AbortSignal) => Promise<StreamSearchResult | null>;
  }

  /** Bytes of a file: from the first to before the second. */
  type ByteRange = [start: number, end: number];

  /**
   * The JSON string of a response text in its file, quotes included. Kind 1: the bytes between
   * the quotes are the text. Kind 2: they hold only the escapes JSON.stringify writes.
   */
  type BodyByteRange = [start: number, end: number, kind: 1 | 2];

  interface HarBodyLocation {
    file: File;
    index: number;
    /** Where the entry is, once the whole file has been indexed. */
    byteRange: () => ByteRange | null;
    /** The response text inside the entry: see BodyByteRange. All zero when it was not located. */
    bodyOffset: number;
    bodyLength: number;
    bodyKind: number;
    /** The search that last asked for this body, and the one that last searched it. */
    attemptedBy: object | null;
    searchedBy: object | null;
    id?: undefined;
  }

  interface SazBodyLocation {
    file: File;
    /** The session number in the names of its archive members. */
    id: string;
    index?: undefined;
    byteRange?: undefined;
    bodyOffset?: undefined;
    bodyLength?: undefined;
    bodyKind?: undefined;
    attemptedBy?: object | null;
    searchedBy?: object | null;
  }

  /** An entry of an imported HAR, for a pop-out tab that has the same file. */
  interface MirrorHarSource {
    token: string;
    index: number;
    size: number;
    range: ByteRange | null;
    byteIndex: ByteIndex | null;
  }

  /** Whether the entry positions read during an import can be trusted. */
  interface ByteIndex {
    usable: boolean;
  }
}
