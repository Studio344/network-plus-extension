// How the panel divides its space, its shortcuts and texts, and the sample guide.

declare namespace NetworkPlus {
  // ---- Dividers ----

  /** The divider between the list and the details pane, in CSS pixels along its axis. */
  interface MainSplit {
    axis: 'width' | 'height';
    primarySize: number;
    detailsSize: number;
    /** The list's share. */
    primaryPercent: number;
  }

  type InspectorHalf = 'request' | 'response';

  /** The divider between the two halves of the details pane, in CSS pixels. */
  interface InspectorSplit {
    requestSize: number;
    responseSize: number;
    requestPercent: number;
  }

  /** What the panel remembers of that divider. */
  interface InspectorSplitPref {
    /** The request half's share, or null for the even split of the stylesheet. */
    percent: number | null;
    collapsed: InspectorHalf | null;
  }

  // ---- Keyboard ----

  /** What a shortcut is recognized by. A key that is not mentioned is not pressed. */
  type ShortcutEvent = Partial<
    Pick<KeyboardEvent, 'key' | 'repeat' | 'isComposing' | 'altKey' | 'shiftKey' | 'ctrlKey' | 'metaKey'>
  >;

  // ---- UI text ----

  /** An element that was found by this attribute, which names an entry of UI_TEXT. */
  interface TranslatedElement<Attribute extends string, Key extends string> extends HTMLElement {
    getAttribute(name: Attribute): Key;
    getAttribute(name: string): string | null;
  }

  // ---- Sample guide ----

  /** What the sample guide tells about the request that failed. */
  interface SampleGuideEvidence {
    method: string;
    path: string;
    status: number;
    totalDurationMs: number;
    /** The longest phase, or '' when no phase has a time. */
    dominantPhase: TimingPhase | '';
    dominantPhaseLabel: string;
    dominantDurationMs: number;
    /** This and the next are '' without a Retry-After header. */
    retryHeaderName: string;
    retryAfter: string;
    /** What the timings do not prove. */
    limitation: string;
  }

  /** A details tab the sample guide leads to. */
  interface SampleEvidenceDestination {
    readonly tabId: 'res-timing' | 'res-headers';
    readonly tabLabel: string;
  }

  /** Where the sample guide leads, or why it cannot. */
  type SampleEvidencePlan =
    | {
        available: true;
        reason: '';
        targetRow: RequestRow;
        tabId: SampleEvidenceDestination['tabId'];
        tabLabel: string;
        /** The columns whose filters hide the row. */
        blockingFilterIds: ColumnId[];
      }
    | {
        available: false;
        reason: string;
        targetRow: null;
        /** Null when the destination is unknown. */
        tabId: SampleEvidenceDestination['tabId'] | null;
        tabLabel: string;
        blockingFilterIds: ColumnId[];
      };
}
