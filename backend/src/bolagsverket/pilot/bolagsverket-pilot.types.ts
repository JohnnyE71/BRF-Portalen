import { BrfComparisonResult } from '../diff/brf-comparison.types';

export type PilotRowOutcome =
  'COMPARED' | 'NO_LOCAL_MATCH' | 'BOLAGSVERKET_ERROR' | 'NOT_CONFIGURED';

export interface PilotReportRow {
  organisationNumber: string;
  brfName: string | null;
  outcome: PilotRowOutcome;
  errorReason?: string;
  comparison?: BrfComparisonResult;
  /** Alltid 0 i BRF-004D - dokumentlista-providern är en medveten stub. */
  documentCandidateCount: number;
}

export interface PilotReport {
  runAt: string;
  environment: string;
  rows: PilotReportRow[];
}
