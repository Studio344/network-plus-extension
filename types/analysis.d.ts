// Comparing two requests, the traffic overview and the statistics of the list.

declare namespace NetworkPlus {
  // ---- Comparison ----

  /** A header or a query parameter. The value is null for the request that does not have it. */
  interface DiffEntry {
    name: string;
    valueA: string | null;
    valueB: string | null;
    state: 'match' | 'changed' | 'only-a' | 'only-b';
  }

  /** A body as the comparison shows it. */
  interface ComparedBody {
    text: string | null;
    stateLabel: 'available' | 'empty' | 'truncated' | 'missing' | 'omitted' | 'evicted' | 'unavailable';
    /** Characters of the whole body, when the text is only its start. */
    totalLength?: number;
  }

  // ---- Traffic overview and statistics ----

  /** A column of the overview's chart: the requests that started in it. */
  interface TrafficBin extends EpochRange {
    count: number;
    errors: number;
  }

  interface TrafficTimeline {
    bins: TrafficBin[];
    /** How many requests have no known start. */
    untimed: number;
    /** The bin with the most errors; null when there are no errors. */
    peak: TrafficBin | null;
    /** The time the bins cover; null when no request has a known start. */
    range: EpochRange | null;
    /** The time of all requests: the same object as the range, unless that is zoomed in. */
    fullRange?: EpochRange;
  }

  /** A request's bar in the overview. */
  interface OverviewEntry {
    row: RequestRow;
    /** This and the width are shares of the range, from 0 to 1. */
    startsAt: number;
    width: number;
    /** null for a live stream, while the request is under way, and when the capture does not say. */
    duration: number | null;
    statusClass: 'failed' | 'pending' | StatusClass;
  }

  interface LatencyDistribution {
    /** How many requests are in each of LATENCY_BANDS. */
    bands: number[];
    measured: number;
    slowest: RequestRow | null;
    pending: number;
    /** Requests that are not pending but have no duration, such as streams. */
    unmeasured: number;
  }

  interface TrafficStats {
    count: number;
    /** How many requests have a duration. The durations below are theirs, and 0 when there are none. */
    measured: number;
    totalDuration: number;
    avgDuration: number;
    minDuration: number;
    maxDuration: number;
    totalSize: number;
    statusClassCounts: Record<StatusClass, number>;
  }

  interface DomainSummary {
    domain: string;
    count: number;
    totalBytes: number;
    errorCount: number;
  }

  /** The elements of the summary in the status bar, and the statistics they show. */
  interface StatsSummaryStructure {
    accessibleSummary: HTMLElement;
    duration: HTMLElement;
    /** Missing until the first statistics are shown. */
    stats?: TrafficStats;
  }
}
