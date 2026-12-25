// WebSocket connections and event streams: their messages, the events that report them, and their HAR entries.

declare namespace NetworkPlus {
  // ---- Messages ----

  interface StreamFrame {
    type: 'send' | 'receive';
    /** Epoch milliseconds, or null when the capture does not say. */
    time: number | null;
    binary: boolean;
    /** The start of a text message; empty for a binary one, whose payload is not captured. */
    data: string;
  }

  interface StreamMessage extends StreamFrame {
    id: number;
    bytes: number | null;
    /** The data is only the start of the message. */
    truncated: boolean;
    // How to read the whole message: by its position in the source, or by the page wrapper's id.
    fullIndex?: number;
    fullId?: string;
    fullLength?: number;
    fullGeneration?: number;
  }

  interface StreamMessagesSnapshot {
    revision: number;
    frames: StreamMessage[];
    omitted: number;
  }

  /** What a page wrapper or DevTools' own record reports about a stream. */
  type StreamEvent = StreamOpenAttempt | StreamDataEvent | StreamCloseEvent | StreamStateEvent;

  interface StreamEventBase {
    socketId: number;
    /** Epoch milliseconds. */
    at: number;
  }

  interface StreamOpenAttempt extends StreamEventBase {
    kind: 'ws-open-attempt';
    url: string;
    protocols?: string;
    transport?: 'fetch';
  }

  interface StreamDataEvent extends StreamEventBase {
    kind: 'ws-sent' | 'ws-received';
    preview: string;
    binary?: boolean;
    truncated?: boolean;
    /**
     * How to read the whole message. The three fields are checked where they are used,
     * except for a length that comes with an index: the panel measured that one itself.
     */
    fullId?: unknown;
    fullIndex?: unknown;
    fullLength?: unknown;
  }

  interface StreamCloseEvent extends StreamEventBase {
    kind: 'ws-closed';
    code?: number;
    reason?: string;
  }

  interface StreamStateEvent extends StreamEventBase {
    kind: 'ws-open' | 'ws-error' | 'ws-reconnecting';
  }

  /** What a HAR export writes about a WebSocket: its frames, or only how many there were. */
  interface WebSocketExport {
    count: number;
    droppedFrames: number;
    binaryFramesWithoutPayload: number;
    frames?: HarWebSocketMessage[];
  }

  /** The same, or only that the DevTools session did not answer. */
  interface WebSocketExportAnswer extends Partial<WebSocketExport> {
    unavailable?: boolean;
  }

  // ---- Events ----

  /** Event streams report the same events as WebSockets. */
  type StreamVariant = 'ws' | 'sse';

  /** What a page wrapper's queue holds, with the fields of every kind of event. */
  interface DrainedStreamEvent {
    kind: StreamEvent['kind'] | 'ws-overflow';
    socketId: number;
    at: number;
    url: string;
    protocols: string;
    transport: string;
    preview: string;
    binary: boolean;
    truncated: boolean;
    fullId: string;
    fullLength: number;
    code: number;
    reason: string;
    /** How many events the page dropped, for an overflow. */
    count: number;
  }

  /** What a line of a transcript is written from. The time is null when the capture does not say. */
  type StreamLineEvent = { at: number | null } & (
    | Pick<StreamDataEvent, 'kind' | 'preview'>
    | Pick<StreamCloseEvent, 'kind' | 'code' | 'reason'>
    | Pick<StreamStateEvent, 'kind'>
  );

  /** New messages of a stream in DevTools' own record. */
  interface StreamReadPlan {
    events: StreamDataEvent[];
    /** Where the next read starts. */
    cursor: number;
    /** How many were too many to take at once. */
    skipped: number;
  }

  /** Where ingestWsEvents finds the rows, and how much it may keep. */
  interface StreamIngestContext {
    variant?: StreamVariant;
    /** Needed when the events can include a new connection, as those of a page wrapper do. */
    createRow?: (event: StreamOpenAttempt) => unknown;
    getRow: (socketId: number) => RequestRow | null | undefined;
    /** Asked before the Messages pane keeps a message. The bytes are negative when a longer one leaves for it. */
    allowMessage?: (row: RequestRow, bytes: number) => boolean;
    /** Asked before the transcript, and the frames a HAR export writes, get anything new. */
    allowTranscript?: (
      row: RequestRow,
      event: Exclude<StreamEvent, StreamOpenAttempt>,
      addedLength: number,
      hasFrame: boolean,
    ) => boolean;
    /** The number of the document that whole messages can be read from. */
    fullFrameGeneration?: number;
  }

  // ---- In a HAR ----

  interface HarEventSourceMessage {
    /** Seconds since the epoch. */
    time?: number;
    eventName?: string;
    eventId?: string;
    data?: string;
  }

  /** A message of an imported WebSocket, of which only the direction has been checked. */
  type ImportedWebSocketMessage = NonNullable<Untrusted<HarWebSocketMessage>> & Pick<HarWebSocketMessage, 'type'>;

  /** An entry isNativeWebSocketEntry accepted. Its messages have not been checked. */
  type NativeWebSocketEntry = NonNullable<Untrusted<HarEntry>> & {
    readonly request: NonNullable<Untrusted<HarRequest>> & { readonly url: string };
    readonly _webSocketMessages: Untrusted<HarWebSocketMessage>[];
  };

  /**
   * An entry isEventStreamHarEntry accepted. It is a type of its own so that the false
   * branch keeps every other entry possible.
   */
  type EventStreamEntry = NonNullable<Untrusted<HarEntry>> & {
    readonly response: NonNullable<Untrusted<HarResponse>>;
    readonly [eventStreamEntry]: true;
  };
  const eventStreamEntry: unique symbol;

  /** One that isRecordableEventStream accepted as well. */
  type RecordableEventStream = EventStreamEntry & {
    readonly request: NonNullable<Untrusted<HarRequest>> & { readonly url: string };
  };
}
