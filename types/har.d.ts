// HAR 1.2 as Network+ reads and writes it, with the fields Chromium adds.
// http://www.softwareishard.com/blog/har-12-spec/

declare namespace NetworkPlus {
  /**
   * Data from a page, a file or a message in the shape it should have. Nothing has
   * been verified: any part may be missing, and code has to test a value before the
   * types let it use one. A primitive in place of an object is not listed, because
   * reading a property of one is harmless and gives undefined. An object in place of a
   * list is not listed either, so a list has to be tested with Array.isArray.
   */
  type Untrusted<Shape> = Shape extends null | undefined
    ? Shape
    : Shape extends readonly (infer Item)[]
      ? Untrusted<Item>[] | string | number | boolean | null | undefined
      : Shape extends object
        ? { readonly [Key in keyof Shape]?: Untrusted<Shape[Key]> } | null | undefined
        : unknown;

  interface NamedValue {
    name: string;
    value: string;
  }

  interface HarCookie extends NamedValue {
    path?: string;
    domain?: string;
    expires?: string;
    httpOnly?: boolean;
    secure?: boolean;
    sameSite?: string;
  }

  interface HarPostParam {
    name: string;
    value?: string;
    fileName?: string;
    contentType?: string;
    comment?: string;
  }

  interface HarPostData {
    mimeType: string;
    text?: string;
    encoding?: '' | 'base64';
    params?: HarPostParam[];
  }

  interface HarContent {
    size?: number;
    compression?: number;
    mimeType: string;
    text?: string;
    encoding?: '' | 'base64';
    /** Why the text is missing. Written by Network+. */
    _networkPlus?: BodyNotice;
  }

  interface BodyNotice {
    status: string;
    reason: string;
  }

  interface HarRequest {
    method: string;
    url: string;
    httpVersion: string;
    cookies: HarCookie[];
    headers: NamedValue[];
    queryString: NamedValue[];
    postData?: HarPostData;
    headersSize: number;
    bodySize: number;
  }

  interface HarResponse {
    /** Zero when no response arrived. */
    status: number;
    statusText: string;
    httpVersion: string;
    cookies: HarCookie[];
    headers: NamedValue[];
    content: HarContent;
    redirectURL: string;
    headersSize: number;
    bodySize: number;
    /** A Chromium network error such as net::ERR_FAILED. */
    _error?: string;
    _fetchedViaServiceWorker?: boolean;
    /** Bytes Chrome counted on the network, headers included. */
    _transferSize?: number;
  }

  type TimingPhase = 'blocked' | 'dns' | 'connect' | 'ssl' | 'send' | 'wait' | 'receive';

  /** Milliseconds for each phase; -1 or absent when the capture does not say. */
  type HarTimings = { [Phase in TimingPhase]?: number };

  type HarCacheSource = 'memory' | 'disk';

  interface HarEntry {
    pageref?: string;
    startedDateTime: string;
    time: number;
    request: HarRequest;
    response: HarResponse;
    cache: object;
    timings: HarTimings;
    serverIPAddress?: string;
    connection?: string;
    _fromCache?: HarCacheSource;
    _initiator?: HarInitiator | null;
    /** What Chromium takes the request for, such as 'xhr' or 'eventsource'. */
    _resourceType?: string;
    _webSocketMessages?: HarWebSocketMessage[];
    /** The events of an event stream. */
    _eventSourceMessages?: HarEventSourceMessage[];
    _networkPlus?: EntryNotice;
  }

  /** What made the browser send the request. */
  interface HarInitiator {
    type?: string;
    /** The page or script, when there is no stack. */
    url?: string;
    lineNumber?: number;
    stack?: CallStack;
  }

  interface CallStack {
    callFrames?: CallFrame[];
    /** The stack of what scheduled a timer or promise callback. */
    parent?: CallStack;
  }

  interface CallFrame {
    functionName?: string;
    url: string;
    lineNumber: number;
  }

  interface HarWebSocketMessage {
    type: 'send' | 'receive';
    /** Seconds since the epoch. */
    time?: number;
    opcode: number;
    data?: string;
  }

  /** What an exported entry leaves out or could not tell. Written by Network+. */
  interface EntryNotice {
    webSocketFramesOmitted?: number;
    webSocketExport?: {
      droppedFrames?: number;
      binaryFramesWithoutPayload?: number;
      textPreviewLimit?: number;
      mirrorFramesUnavailable?: boolean;
    };
    streamHarExport?: { snapshotUnavailable: boolean };
    overviewUnknownStart?: boolean;
    overviewUnknownDuration?: boolean;
  }

  interface HarPage {
    startedDateTime: string;
    id: string;
    title: string;
    pageTimings: { [milestone: string]: number };
  }

  interface HarLog {
    version: string;
    creator: { name: string; version: string };
    pages?: HarPage[];
    entries: HarEntry[];
    _networkPlus?: object;
  }

  interface Har {
    log: HarLog;
  }
}
