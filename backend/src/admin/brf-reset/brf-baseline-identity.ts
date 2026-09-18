/**
 * BRF-104 - baseline identity för Single-BRF Reset.
 *
 * RESET_DATA får inte betyda "nolla allt utom id". Brf-tabellen blandar
 * fält med helt olika ursprung, och bara några av dem kan återupptäckas.
 * Klassificeringen nedan är härledd ur den FAKTISKA skrivvägen för varje
 * fält i `backend/src` - inte ur fältnamnens utseende:
 *
 *   CandidatePromotionService.promote()      skapar raden
 *   BrfBolagsverketApplyService              officiella uppgifter
 *   WebsiteReviewService.applyCandidate()    website
 *   AnnualReportFindingsService.apply()      apartmentCount, managingAgentId
 *   ImportExcelService                       buildYear, renovationYear,
 *                                            buildingType, email
 *
 * Kategorier:
 *
 *  CORE_IDENTITY        Utan detta upphör BRF:en att vara ett identifierbart
 *                       testobjekt. Behålls ALLTID.
 *
 *  OPERATIONAL          Teknisk rad-metadata. Behålls (och får inte förfalskas).
 *
 *  EXTERNAL_ENRICHMENT  Hämtat från en extern källa. Nollas ENDAST om samma
 *                       källa kan hämta det igen vid BRF-kontroll.
 *
 *  DERIVED              Härlett ur BRF:ens egna dokument. Nollas - dokumenten
 *                       raderas ändå av samma reset och fältet skulle annars
 *                       stå kvar utan sin evidens.
 *
 *  UNKNOWN              Ursprunget kunde inte fastställas. Nollas ALDRIG.
 */

export type BrfFieldClassification =
  | 'CORE_IDENTITY'
  | 'OPERATIONAL'
  | 'EXTERNAL_ENRICHMENT'
  | 'DERIVED'
  | 'UNKNOWN';

export interface BrfFieldPolicy {
  /** Prisma-fältnamn på Brf. */
  field: string;
  classification: BrfFieldClassification;
  /** Nollas fältet av RESET_DATA? */
  resetToNull: boolean;
  /** Vilken kod som skriver fältet. */
  writtenBy: string;
  /** Går fältet att få tillbaka genom att köra BRF-kontroll igen? */
  recoverable: boolean;
  rationale: string;
}

export const BRF_FIELD_POLICIES: BrfFieldPolicy[] = [
  // --- CORE_IDENTITY -----------------------------------------------------
  {
    field: 'id',
    classification: 'CORE_IDENTITY',
    resetToNull: false,
    writtenBy: 'Prisma @default(cuid()) vid skapandet',
    recoverable: false,
    rationale:
      'Primärnyckeln. Hela reset-operationen är scopad till detta värde - att röra det vore att byta objekt mitt i.',
  },
  {
    field: 'organisationNumber',
    classification: 'CORE_IDENTITY',
    resetToNull: false,
    writtenBy: 'CandidatePromotionService.promote()',
    recoverable: false,
    rationale:
      'Den kanoniska identifieraren och dubblettskyddet (CLAUDE.md §8). Används dessutom som confirmation-nyckel för själva reset-operationen - att nolla det skulle göra en andra reset omöjlig att bekräfta.',
  },
  {
    field: 'name',
    classification: 'CORE_IDENTITY',
    resetToNull: false,
    writtenBy:
      'CandidatePromotionService.promote(), därefter BrfBolagsverketApplyService',
    recoverable: true,
    rationale:
      'NOT NULL i schemat - kan strukturellt inte nollas. Utan namn går föreningen inte att känna igen i UI eller i en granskningskö. Bolagsverket-apply skriver visserligen fältet, men det gör det till ett uppdaterbart CORE_IDENTITY-fält, inte till enrichment.',
  },
  {
    field: 'municipality',
    classification: 'CORE_IDENTITY',
    resetToNull: false,
    writtenBy: 'CandidatePromotionService.promote()',
    recoverable: false,
    rationale:
      'Kommunen avgör vilken population, vilket kommunindex och vilket Deep Check-sammanhang föreningen tillhör. Nollas den kan BRF-kontroll inte längre placera föreningen - testobjektet blir obrukbart. Skrivs aldrig av någon enrichment-väg.',
  },
  {
    field: 'county',
    classification: 'CORE_IDENTITY',
    resetToNull: false,
    writtenBy: 'CandidatePromotionService.promote()',
    recoverable: false,
    rationale:
      'Samma geografiska grundhemvist som municipality, satt vid skapandet och aldrig av enrichment.',
  },

  // --- OPERATIONAL -------------------------------------------------------
  {
    field: 'createdAt',
    classification: 'OPERATIONAL',
    resetToNull: false,
    writtenBy: 'Prisma @default(now())',
    recoverable: false,
    rationale:
      'När raden faktiskt skapades. Att skriva om den vore att förfalska historik.',
  },
  {
    field: 'updatedAt',
    classification: 'OPERATIONAL',
    resetToNull: false,
    writtenBy: 'Prisma @updatedAt',
    recoverable: false,
    rationale:
      'Underhålls av Prisma och sätts automatiskt av själva reset-skrivningen.',
  },

  // --- EXTERNAL_ENRICHMENT, återupptäckbar -> nollas ---------------------
  {
    field: 'correspondenceCareOf',
    classification: 'EXTERNAL_ENRICHMENT',
    resetToNull: true,
    writtenBy: 'BrfBolagsverketApplyService (CORRESPONDENCE_CARE_OF)',
    recoverable: true,
    rationale: 'Bolagsverkets registrerade c/o-adress. Hämtas på nytt.',
  },
  {
    field: 'correspondenceStreet',
    classification: 'EXTERNAL_ENRICHMENT',
    resetToNull: true,
    writtenBy: 'BrfBolagsverketApplyService (CORRESPONDENCE_STREET)',
    recoverable: true,
    rationale: 'Bolagsverkets registrerade gatuadress. Hämtas på nytt.',
  },
  {
    field: 'correspondencePostalCode',
    classification: 'EXTERNAL_ENRICHMENT',
    resetToNull: true,
    writtenBy: 'BrfBolagsverketApplyService (CORRESPONDENCE_POSTAL_CODE)',
    recoverable: true,
    rationale: 'Bolagsverkets registrerade postnummer. Hämtas på nytt.',
  },
  {
    field: 'correspondencePostalCity',
    classification: 'EXTERNAL_ENRICHMENT',
    resetToNull: true,
    writtenBy: 'BrfBolagsverketApplyService (CORRESPONDENCE_POSTAL_CITY)',
    recoverable: true,
    rationale: 'Bolagsverkets registrerade postort. Hämtas på nytt.',
  },
  {
    field: 'registeredAt',
    classification: 'EXTERNAL_ENRICHMENT',
    resetToNull: true,
    writtenBy: 'BrfBolagsverketApplyService (REGISTERED_AT)',
    recoverable: true,
    rationale: 'Registreringsdatum enligt Bolagsverket. Hämtas på nytt.',
  },
  {
    field: 'organisationForm',
    classification: 'EXTERNAL_ENRICHMENT',
    resetToNull: true,
    writtenBy: 'BrfBolagsverketApplyService (ORGANISATION_FORM)',
    recoverable: true,
    rationale: 'Organisationsform enligt Bolagsverket. Hämtas på nytt.',
  },
  {
    field: 'status',
    classification: 'EXTERNAL_ENRICHMENT',
    resetToNull: true,
    writtenBy: 'BrfBolagsverketApplyService (STATUS)',
    recoverable: true,
    rationale: 'Registreringsstatus enligt Bolagsverket. Hämtas på nytt.',
  },
  {
    field: 'businessDescription',
    classification: 'EXTERNAL_ENRICHMENT',
    resetToNull: true,
    writtenBy: 'BrfBolagsverketApplyService (BUSINESS_DESCRIPTION)',
    recoverable: true,
    rationale: 'Verksamhetsbeskrivning enligt Bolagsverket. Hämtas på nytt.',
  },
  {
    field: 'website',
    classification: 'EXTERNAL_ENRICHMENT',
    resetToNull: true,
    writtenBy: 'WebsiteReviewService.applyCandidate()',
    recoverable: true,
    rationale:
      'Bekräftad webbplats. Kandidaterna raderas av samma reset och återupptäcks av website discovery - fältet måste följa med, annars pekar det på en bekräftelse som inte längre finns.',
  },
  {
    field: 'managingAgentId',
    classification: 'EXTERNAL_ENRICHMENT',
    resetToNull: true,
    writtenBy: 'AnnualReportFindingsService (MANAGING_AGENT)',
    recoverable: true,
    rationale:
      'Relationen till en förvaltare, härledd ur årsredovisning. Endast RELATIONEN nollas - ManagingAgent-raden är SHARED_GLOBAL och rörs aldrig.',
  },
  {
    field: 'sourceReferenceId',
    classification: 'EXTERNAL_ENRICHMENT',
    resetToNull: true,
    writtenBy: 'CandidatePromotionService.promote()',
    recoverable: true,
    rationale:
      'Provenance för själva registreringen. Måste nollas innan den underliggande SourceReference kan raderas (FK är SET NULL, men reset gör det explicit för att previewens counts ska stämma).',
  },

  // --- DERIVED -> nollas -------------------------------------------------
  {
    field: 'apartmentCount',
    classification: 'DERIVED',
    resetToNull: true,
    writtenBy: 'AnnualReportFindingsService via apply-target-registry',
    recoverable: true,
    rationale:
      'Härlett ur en årsredovisning. Dokumentet och dess ExtractedFinding raderas av samma reset - värdet skulle annars stå kvar utan sin evidens, i strid med CLAUDE.md §11.',
  },

  // --- EXTERNAL_ENRICHMENT, EJ återupptäckbar -> behålls -----------------
  {
    field: 'buildYear',
    classification: 'EXTERNAL_ENRICHMENT',
    resetToNull: false,
    writtenBy: 'ImportExcelService (kolumn "Byggnadsår")',
    recoverable: false,
    rationale:
      'Kommer enbart från en manuell Excel-import. Ingen discovery-, Deep Check- eller enrichment-väg kan hämta det igen. Uppdraget nollar endast fält som kan upptäckas på nytt - att nolla detta vore permanent dataförlust utan återställningsväg.',
  },
  {
    field: 'renovationYear',
    classification: 'EXTERNAL_ENRICHMENT',
    resetToNull: false,
    writtenBy: 'ImportExcelService (kolumn "Renoveradår")',
    recoverable: false,
    rationale: 'Samma som buildYear - endast Excel-import, ej återupptäckbar.',
  },
  {
    field: 'buildingType',
    classification: 'EXTERNAL_ENRICHMENT',
    resetToNull: false,
    writtenBy: 'ImportExcelService (kolumn "Hustyp")',
    recoverable: false,
    rationale: 'Samma som buildYear - endast Excel-import, ej återupptäckbar.',
  },
  {
    field: 'email',
    classification: 'EXTERNAL_ENRICHMENT',
    resetToNull: false,
    writtenBy: 'ImportExcelService (kolumn "Bolagets Epostadress")',
    recoverable: false,
    rationale:
      'Endast Excel-import skriver Brf.email. SCB-kontaktimporten skriver till BrfContact, inte hit - verifierat i koden. Ej återupptäckbar.',
  },
];

/** Fält som RESET_DATA nollställer. */
export function fieldsResetByResetData(): BrfFieldPolicy[] {
  return BRF_FIELD_POLICIES.filter((f) => f.resetToNull);
}

/** Fält som RESET_DATA behåller. */
export function fieldsRetainedByResetData(): BrfFieldPolicy[] {
  return BRF_FIELD_POLICIES.filter((f) => !f.resetToNull);
}

/**
 * Prisma-update-payloaden för RESET_DATA. Byggs av policyn, aldrig
 * handskriven - så att ett nytt fält inte kan glömmas bort på ett ställe.
 */
export function buildBrfResetUpdateData(): Record<string, null> {
  const data: Record<string, null> = {};
  for (const policy of fieldsResetByResetData()) {
    data[policy.field] = null;
  }
  return data;
}

/** Ingen kategori får vara UNKNOWN när en sharp operation körs. */
export function unknownClassificationFields(): BrfFieldPolicy[] {
  return BRF_FIELD_POLICIES.filter((f) => f.classification === 'UNKNOWN');
}
