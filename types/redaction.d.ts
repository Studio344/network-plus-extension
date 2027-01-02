// What may leave the panel. docs/architecture.md, "Outbound data safety", has the
// policy; these types keep captured text and redacted text apart.
//
// The clipboard and the CSV and HAR files take only outbound text, and a plain string is
// never that. A redaction function turns one into it with a cast, and so do the builders
// of a confirmed full output, the formatters, which add nothing captured, and
// planKvCopyValue, for PanelText. scripts/outbound-type-rules.js lists every function that
// has such a cast.
//
// Saving one whole WebSocket message or one body writes captured text, after a dialog.
// The script lists the functions that do so, and nothing checks what they write.
//
// No type can tell whether a function redacts enough, and nothing checks a field that is
// KeptText, unknown or a plain string. A change to this file changes what may leave the
// panel.

declare namespace NetworkPlus {
  type RedactionMarker = '[REDACTED]';
  type OmissionMarker = '[OMITTED BY NETWORK+]';

  const sanitizedText: unique symbol;
  const fullOutputText: unique symbol;
  const panelText: unique symbol;

  /**
   * What a redaction function returned, or what the panel wrote itself. It includes text
   * in which the function found nothing to redact.
   */
  type SanitizedText = (string & { readonly [sanitizedText]: true }) | RedactionMarker | OmissionMarker | '';

  /** Captured text as it was, for an action with full output: see OutboundPolicy. */
  type FullOutputText = (string & { readonly [fullOutputText]: true }) | '';

  /**
   * Text copied as it is from a row of kind 'plain': what the panel computed, and the
   * method, operation, protocol and status text as captured.
   */
  type PanelText = (string & { readonly [panelText]: true }) | '';

  type OutboundText = SanitizedText | FullOutputText | PanelText;

  /**
   * Captured text the policy copies as it is: a method, a header name, a MIME type,
   * a date. An alias, so it records that decision and checks nothing. An imported file
   * can have any text there.
   */
  type KeptText = string;

  /** 'strict' removes unmistakable secrets only; 'standard' also what merely looks like one. */
  type RedactionLevel = 'strict' | 'standard';

  interface Redaction {
    text: SanitizedText;
    count: number;
  }

  /** How much was removed, and from where. */
  interface SanitizationSummary {
    redactedValues: number;
    redactedHeaders: number;
    redactedCookies: number;
    redactedQueryValues: number;
    redactedBodyValues: number;
    redactedMetadataValues: number;
    sanitizedUrls: number;
    omittedBodies: number;
    failures: number;
    redactedUrlUsernames: number;
    redactedUrlPasswords: number;
  }

  interface Sanitized<Value> {
    value: Value;
    summary: SanitizationSummary;
  }

  /** One segment, or all, of a URL's path. */
  interface SanitizedPath {
    value: SanitizedText;
    redacted: number;
  }

  /** What the word before a path segment says about the segment; '' when it says nothing. */
  type CredentialPathWordKind = '' | 'one-time' | 'secret' | 'named';

  /** A query or form field; `bare` when it was written without "=", so that its name is a value. */
  interface NamedField extends NamedValue {
    bare?: boolean;
  }

  interface SanitizedNamedValue {
    name: KeptText;
    value: SanitizedText;
  }

  /** The value is always redacted. Attributes are copied unchecked from the capture. */
  interface SanitizedCookie {
    name: KeptText;
    value: RedactionMarker;
    path?: unknown;
    domain?: unknown;
    expires?: unknown;
    httpOnly?: unknown;
    secure?: unknown;
    sameSite?: unknown;
  }

  /** A JSON value whose strings are all redacted text. It says nothing about object keys. */
  type SanitizedJson =
    SanitizedText | number | boolean | null | undefined | SanitizedJson[] | { [key: string]: SanitizedJson };

  interface SanitizedBody {
    text: SanitizedText;
    encoding: '';
    omitted: boolean;
    /** Why the body was omitted. Written by Network+. */
    reason: string;
    summary: SanitizationSummary;
  }

  interface SanitizedPostData {
    mimeType: KeptText;
    text?: SanitizedText;
    params?: SanitizedNamedValue[];
    _networkPlus?: BodyNotice;
  }

  interface SanitizedContent {
    size: number;
    compression?: number;
    mimeType: KeptText;
    text?: SanitizedText;
    _networkPlus?: BodyNotice;
  }

  /** Limits past which a body is omitted instead of sanitized. */
  interface BodyLimits {
    maxBytes: number;
    maxDepth: number;
    maxNodes: number;
  }

  // ---- Copies ----

  /**
   * A request as a copy, a table or the Raw pane shows it. What a formatter returns
   * is of the same kind as the row's Text, because it adds nothing captured: a plain
   * string for a captured row, and outbound text for a sanitized one.
   */
  interface OutboundRow<Text extends string> {
    id: number | undefined;
    method: KeptText;
    url: Text;
    domain: Text;
    path: Text;
    status: number | '';
    statusText: Text;
    /** A Chromium network error code such as net::ERR_FAILED, or ''. */
    failureReason: KeptText;
    servedFrom: ServedFrom;
    type: KeptText;
    operation: KeptText;
    protocol: KeptText;
    size: number;
    duration: number;
    clientStart: KeptText;
    serverDone: string;
    initiator: { text: Text } | null;
    requestHeaders?: OutboundHeader<Text>[];
    requestPostData?: { text?: Text } | null;
    responseHeaders?: OutboundHeader<Text>[];
    /** Set on a captured row whose response has not arrived. */
    _pendingRequest?: boolean;
  }

  interface OutboundHeader<Text extends string> {
    name: KeptText;
    value: Text;
  }

  /** What tells whether a request failed, and how to say so. */
  type RequestOutcome = Pick<OutboundRow<string>, 'status' | 'statusText' | 'failureReason' | '_pendingRequest'>;

  type ClipboardAction =
    | 'summary'
    | 'markdown'
    | 'url'
    | 'requestBody'
    | 'responseBody'
    | 'rawRequest'
    | 'rawResponse'
    | 'curl'
    | 'fetch'
    | 'powershell';

  /**
   * Full output needs `confirmed` for every action. A dialog sets it, and so does the
   * menu entry that offers the full copy.
   */
  interface OutboundPolicy {
    mode?: 'sanitized' | 'full';
    confirmed?: boolean;
  }

  interface ClipboardOptions extends OutboundPolicy, Partial<BodyLimits> {
    responseBody?: string | null;
    /** Tests replace a sanitizer to see that its failure copies nothing. */
    sanitizers?: Partial<Sanitizers>;
  }

  interface Sanitizers {
    sanitizeUrl(rawUrl: unknown): Sanitized<SanitizedText>;
    sanitizeHeaders(headers: Untrusted<NamedValue[]>): Sanitized<SanitizedNamedValue[]>;
    sanitizeRequestPostData(
      postData: Untrusted<HarPostData>,
      requestHeaders: Untrusted<NamedValue[]>,
      options?: Partial<BodyLimits>,
    ): Sanitized<SanitizedPostData | null>;
    sanitizeBody(text: unknown, mimeType: unknown, encoding: unknown, options?: Partial<BodyLimits>): SanitizedBody;
  }

  interface SanitizedClipboardRow extends Sanitized<OutboundRow<SanitizedText>> {
    responseBody: SanitizedText;
  }

  interface ClipboardPayload<Text extends OutboundText> {
    text: Text;
    summary: SanitizationSummary;
    mode: 'sanitized' | 'full';
  }

  /** A table or a list of requests; ok is false, and the text empty, when sanitizing failed. */
  interface SanitizedTextResult {
    ok: boolean;
    text: SanitizedText;
  }

  /** What a value in the inspector is, which decides how its Copy button redacts it. */
  type KvCopyKind = 'header' | 'cookie' | 'query' | 'plain';

  /** What to export, and how. */
  interface ExportPolicy extends OutboundPolicy {
    scope?: 'selected' | 'displayed';
  }

  // ---- HAR ----
  // Only what these types list reaches a sanitized file, so a field added to a
  // capture stays out of one until it is added here and in sanitizeHar.

  /** A HAR to sanitize. Entries can come from an imported file or from the DevTools session. */
  interface UnsanitizedHar {
    log?: {
      version?: unknown;
      pages?: Untrusted<HarPage[]>;
      entries?: Untrusted<HarEntry[]>;
      _networkPlus?: unknown;
    };
  }

  interface SanitizedHar {
    log: {
      version: KeptText;
      creator: { name: string; version: string };
      pages: SanitizedPage[];
      entries: SanitizedHarEntry[];
      _networkPlus: SanitizedExportNotice;
    };
  }

  interface SanitizedPage {
    startedDateTime: KeptText;
    id: KeptText;
    title: 'Network+';
    pageTimings: { [milestone: string]: number };
  }

  /** The note a sanitized file carries about what was done to it. */
  interface SanitizedExportNotice {
    sanitized: true;
    policyVersion: number;
    failedClosed: boolean;
    redactionMarker: RedactionMarker;
    omissionMarker: OmissionMarker;
    counts: SanitizationSummary;
    bodyCompleteness: string;
    sourceMetadata?: SanitizedJson;
  }

  interface SanitizedHarEntry {
    pageref: KeptText;
    startedDateTime: KeptText;
    time: number;
    request: SanitizedHarRequest;
    response: SanitizedHarResponse;
    cache: Record<string, never>;
    timings: { [phase: string]: number };
    serverIPAddress?: RedactionMarker;
    connection?: KeptText;
    _fromCache?: HarCacheSource;
    /**
     * The type and one location, whose URL ends with the path. The URLs are redacted, but
     * plain strings, because the function that redacts them has no types yet.
     */
    _initiator?: { type: string; url?: string; lineNumber?: number; stack?: { callFrames: SanitizedCallFrame[] } };
    _resourceType?: string;
    _networkPlus?: SanitizedJson;
  }

  interface SanitizedCallFrame {
    url: string;
    lineNumber: number;
  }

  interface SanitizedHarRequest {
    method: KeptText;
    url: SanitizedText;
    httpVersion: KeptText;
    cookies: SanitizedCookie[];
    headers: SanitizedNamedValue[];
    queryString: SanitizedNamedValue[];
    postData?: SanitizedPostData | null;
    headersSize: number;
    bodySize: number;
  }

  interface SanitizedHarResponse {
    status: number;
    statusText: SanitizedText;
    httpVersion: KeptText;
    cookies: SanitizedCookie[];
    headers: SanitizedNamedValue[];
    content: SanitizedContent;
    /** Redacted as well. A plain string for the same reason as the URLs of _initiator. */
    redirectURL: string;
    headersSize: number;
    bodySize: number;
    /** A Chromium network error code such as net::ERR_FAILED. */
    _error?: KeptText;
    _fetchedViaServiceWorker?: boolean;
    _transferSize?: number;
  }
}
