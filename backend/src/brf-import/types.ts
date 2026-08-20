export type RowStatus = 'CREATED' | 'MATCHED_EXISTING' | 'SKIPPED' | 'ERROR';

export interface RowFlag {
  code:
    | 'BUILD_YEAR_NORMALIZED'
    | 'BUILD_YEAR_REVIEW'
    | 'RENOVATION_YEAR_NORMALIZED'
    | 'RENOVATION_YEAR_REVIEW'
    | 'MANAGING_AGENT_NORMALIZED'
    | 'MANAGING_AGENT_REVIEW'
    | 'APARTMENT_COUNT_OUTLIER'
    | 'ORG_NUMBER_INVALID_FORMAT'
    | 'ORG_NUMBER_INVALID_LUHN'
    | 'KOMMUN_ID_MISMATCH'
    | 'POSTAL_CITY_NORMALIZED';
  message: string;
  rawValue?: string | null;
}

export interface ImportRowResult {
  rowNumber: number;
  organisationNumber: string | null;
  name: string | null;
  status: RowStatus;
  flags: RowFlag[];
  error?: string;
}

export interface ImportReport {
  mode: 'DRY_RUN' | 'APPLY';
  sourceFile: string;
  startedAt: string;
  finishedAt: string;
  totals: {
    totalRows: number;
    created: number;
    matchedExisting: number;
    skipped: number;
    errors: number;
    normalized: number;
    reviewRequired: number;
  };
  rows: ImportRowResult[];
}
