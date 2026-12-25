// What the details pane shows of a request: its timing, its tokens, and the form that sends it again.

declare namespace NetworkPlus {
  // ---- Timing ----

  interface TimingSegment {
    label: TimingPhase;
    /** Milliseconds; 0 when the capture does not state them. Connect leaves out the TLS part. */
    duration: number;
    /** The capture states a time for this phase, which can be 0. */
    available: boolean;
  }

  /** A phase in the Timing pane's table. Percentages are of the whole table's time. */
  interface TimingTableRow {
    phase: TimingPhase;
    duration: number;
    available: boolean;
    muted: boolean;
    offsetPct: number;
    widthPct: number;
    sharePct: number;
  }

  /** A piece of the timing bar at the top of the inspector. */
  interface TimingOverviewSegment {
    phase: TimingPhase | 'unaccounted';
    widthPct: number;
  }

  type InspectorTimingOverview =
    | { visible: false; segments: TimingOverviewSegment[] }
    | {
        visible: true;
        /** The key of the text in front of the duration. */
        labelKey: 'detailsTimingOverview' | 'detailsTimingPhaseSum';
        duration: number;
        segments: TimingOverviewSegment[];
      };

  // ---- Bodies ----

  /** What the Body pane says instead of a body. */
  interface MissingBodyDescription {
    label: 'omitted' | 'evicted' | 'unavailable' | 'error';
    /** In English; localizeBodyReason translates it for display. */
    reason: string;
  }

  // ---- Tokens ----

  /** The readable parts of a JWT. Its signature was not verified. */
  interface DecodedJwt {
    header: Record<string, unknown>;
    payload: Record<string, unknown>;
    signaturePresent: boolean;
  }

  interface JwtFinding {
    /** The header the token is in: the object itself, not a copy. */
    header: NamedValue;
    headerName: string;
    decoded: DecodedJwt;
  }

  /** A piece of a header value: a decodable token with its segments, or the text around one. */
  type JwtRun = { jwt: false; text: string } | { jwt: true; text: string; segments: string[] };

  // ---- Resending a request ----

  /** A request to send again. The values are the captured or typed ones, never redacted. */
  interface ResendSpec {
    method: string;
    url: string;
    headers: NamedValue[];
    body: string;
    /** Whether the browser adds the cookies it has for the site. */
    credentials?: boolean;
  }
}
