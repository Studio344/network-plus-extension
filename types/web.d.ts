// Network+ Web: the conversion in web/trace-import.js that web/web-app.js calls.

declare namespace NetworkPlus {
  type TraceImportErrorCode = 'not-a-zip' | 'not-a-trace' | 'no-requests' | 'too-large' | 'unreadable';

  interface TraceImportError extends Error {
    readonly code: TraceImportErrorCode;
  }

  interface TraceImportStats {
    entries: number;
    inlinedBodies: number;
    missingBodies: number;
    omittedBodies: number;
    droppedEntries: number;
    unreadableLines: number;
  }

  /** The converted HAR. Entries keep whatever else the trace recorded, unchecked. */
  interface TraceHar {
    log: { version: string; creator: { name: string; version: string }; entries: TraceRecord[] };
  }

  type TraceRecord = Record<string, unknown>;

  /** A request the trace recorded. Only its request and response are known to be objects. */
  interface TraceSnapshot extends TraceRecord {
    request: TraceRecord;
    response: TraceRecord;
  }

  interface TraceImportApi {
    readonly MAX_TRACE_SOURCE_BYTES: number;
    readonly MAX_BODY_BYTES: number;
    readonly MAX_TOTAL_BODY_BYTES: number;
    readonly MAX_ENTRIES: number;
    readonly TraceImportError: new (code: TraceImportErrorCode, message: string) => TraceImportError;
    convertPlaywrightTrace(archive: Uint8Array, fflate: Fflate): { har: TraceHar; stats: TraceImportStats };
  }
}
