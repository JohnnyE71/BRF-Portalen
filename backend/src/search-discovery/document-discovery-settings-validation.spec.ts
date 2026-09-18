import {
  clampQueriesPerBrfForSettings,
  validateDocumentDiscoverySettings,
} from './document-discovery-settings-validation';

const VALID: Parameters<typeof validateDocumentDiscoverySettings>[0] = {
  annualReportEnabled: true,
  managementReportEnabled: true,
  priorityYears: [2025, 2024, 2023, 2022],
  primaryYear: 2025,
  localCrawlEnabled: true,
  externalSearchEnabled: true,
  queriesPerBrf: 2,
  earlyStopEnabled: true,
  allowUnknownYearToReview: true,
  hsbRiksbyggenEnabled: true,
  brokerSiteEnabled: true,
};

describe('validateDocumentDiscoverySettings', () => {
  it('godkänner default-konfigurationen', () => {
    expect(validateDocumentDiscoverySettings(VALID)).toEqual({
      valid: true,
      errors: [],
    });
  });

  it('avvisar dupliceradeår', () => {
    const result = validateDocumentDiscoverySettings({
      ...VALID,
      priorityYears: [2025, 2025, 2024],
    });
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes('flera gånger'))).toBe(true);
  });

  it('avvisar orimliga år', () => {
    const result = validateDocumentDiscoverySettings({
      ...VALID,
      priorityYears: [1850, 2025],
    });
    expect(result.valid).toBe(false);
  });

  it('avvisar tom prioritetslista', () => {
    const result = validateDocumentDiscoverySettings({
      ...VALID,
      priorityYears: [],
      primaryYear: 2025,
    });
    expect(result.valid).toBe(false);
  });

  it('kräver att primaryYear ingår i priorityYears', () => {
    const result = validateDocumentDiscoverySettings({
      ...VALID,
      primaryYear: 2021,
    });
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes('2021'))).toBe(true);
  });

  it('avvisar querybudget under 1', () => {
    const result = validateDocumentDiscoverySettings({
      ...VALID,
      queriesPerBrf: 0,
    });
    expect(result.valid).toBe(false);
  });

  it('avvisar querybudget över SEARCH_BUDGET.MAX_QUERIES_PER_BRF (6)', () => {
    const result = validateDocumentDiscoverySettings({
      ...VALID,
      queriesPerBrf: 7,
    });
    expect(result.valid).toBe(false);
  });

  it('kräver minst en aktiv dokumenttyp när extern sökning är påslagen', () => {
    const result = validateDocumentDiscoverySettings({
      ...VALID,
      annualReportEnabled: false,
      managementReportEnabled: false,
      externalSearchEnabled: true,
    });
    expect(result.valid).toBe(false);
  });

  it('tillåter 0 aktiva dokumenttyper OM extern sökning samtidigt är avslagen', () => {
    const result = validateDocumentDiscoverySettings({
      ...VALID,
      annualReportEnabled: false,
      managementReportEnabled: false,
      externalSearchEnabled: false,
    });
    expect(result.valid).toBe(true);
  });
});

describe('clampQueriesPerBrfForSettings', () => {
  it('klampar till taket 6 om ett högre värde skickas in', () => {
    expect(clampQueriesPerBrfForSettings(20)).toBe(6);
  });

  it('klampar till golvet 1 om ett lägre/negativt värde skickas in', () => {
    expect(clampQueriesPerBrfForSettings(-5)).toBe(1);
  });

  it('lämnar ett giltigt värde oförändrat', () => {
    expect(clampQueriesPerBrfForSettings(3)).toBe(3);
  });
});
