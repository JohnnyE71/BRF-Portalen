/**
 * BRF-104 - dependency map för Single-BRF Reset.
 *
 * Ren, nätverks- och databasfri klassificering av VARJE modell som direkt
 * eller indirekt kan tillhöra en Brf. Härledd ur den faktiska FK-grafen i
 * PostgreSQL (`information_schema` + `referential_constraints`, inklusive
 * varje relations ON DELETE-regel), inte ur antaganden om vad koden gör.
 *
 * Klassificeringen är det enda som avgör vad reset-logiken får röra:
 *
 *  BRF_OWNED     Raden tillhör exakt en Brf via en NOT NULL brf_id (direkt),
 *                eller via en obruten kedja av CASCADE-relationer från en
 *                sådan rad (indirekt). Får raderas när brfId är verifierat.
 *
 *  BRF_LINKED    Raden överlever den BRF den pekar på. Endast RELATIONEN
 *                får röras, aldrig raden. (`BrfCandidate.linkedBrfId` är
 *                SET NULL: kandidaten är discovery-historik som medvetet
 *                aldrig raderas - se CLAUDE.md §20.)
 *
 *  SHARED_GLOBAL Raden kan användas av flera BRF:er eller av systemet som
 *                helhet. Får ALDRIG raderas av Single-BRF Reset.
 *
 *  CONDITIONAL   Ägarskapet kan inte avgöras av modellen ensam - det måste
 *                bevisas per rad vid körning. Används för `Source`/
 *                `SourceReference`, som helt saknar `brf_id`. En sådan rad
 *                raderas ENDAST när en explicit exklusivitetskontroll visar
 *                att den uteslutande refereras av den aktuella BRF:ens egna
 *                rader (se `brf-reset-plan.service.ts`).
 *
 *  UNKNOWN       Ägarskapet är inte fastställt. STOPPAR reset för den delen.
 *                Ingen modell får ligga kvar här när en sharp operation körs.
 */

export type ResetOwnership =
  'BRF_OWNED' | 'BRF_LINKED' | 'SHARED_GLOBAL' | 'CONDITIONAL' | 'UNKNOWN';

/** Om raden ingår i RESET_DATA, endast i DELETE_BRF, eller aldrig. */
export type ResetPhase = 'RESET_AND_DELETE' | 'DELETE_ONLY' | 'NEVER';

export interface ResetModelOwnership {
  /** Prisma-modellnamn (camelCase på PrismaClient). */
  model: string;
  /** Fysiskt tabellnamn - används i rapporter och verifieringsfrågor. */
  table: string;
  ownership: ResetOwnership;
  phase: ResetPhase;
  /** Hur raden knyts till en Brf. */
  linkage: string;
  /** Varför den är klassificerad som den är. */
  rationale: string;
}

/**
 * Raderingsordningen ÄR listans ordning.
 *
 * Den är byggd så att varje RESTRICT-relation i FK-grafen får sitt barn
 * raderat före sin förälder. Postgres skulle visserligen hantera CASCADE
 * själv, men explicit ordning ger (a) exakta, deterministiska counts per
 * modell i previewen, och (b) möjlighet att skydda enskilda rader
 * selektivt - vilket en blind cascade inte kan.
 *
 * Kritiska RESTRICT-kedjor som ordningen respekterar:
 *   extracted_finding_apply -> brf_field_evidence
 *   extracted_finding / board_member / brf_contact / brf_field_evidence /
 *   external_source_finding / agreement*_field_evidence -> source_reference
 */
export const RESET_DEPENDENCY_MAP: ResetModelOwnership[] = [
  // --- Nivå 1: barn med RESTRICT uppåt, måste bort först -----------------
  {
    model: 'extractedFindingApply',
    table: 'extracted_finding_apply',
    ownership: 'BRF_OWNED',
    phase: 'RESET_AND_DELETE',
    linkage: 'brf_id (NOT NULL, CASCADE)',
    rationale:
      'Applicerings-logg för ett fynd på denna BRF. RESTRICT mot brf_field_evidence - måste raderas före evidensen.',
  },
  {
    model: 'extractedFindingReview',
    table: 'extracted_finding_review',
    ownership: 'BRF_OWNED',
    phase: 'RESET_AND_DELETE',
    linkage: 'finding_id -> extracted_finding.brf_id (CASCADE)',
    rationale: 'Granskningslogg för ett fynd som tillhör denna BRF.',
  },
  {
    model: 'extractedFinding',
    table: 'extracted_finding',
    ownership: 'BRF_OWNED',
    phase: 'RESET_AND_DELETE',
    linkage: 'brf_id (NOT NULL, CASCADE)',
    rationale:
      'AI-/regelextraherade fynd från denna BRF:s dokument. RESTRICT mot source_reference.',
  },
  {
    model: 'documentText',
    table: 'document_text',
    ownership: 'BRF_OWNED',
    phase: 'RESET_AND_DELETE',
    linkage: 'document_id -> document.brf_id (CASCADE)',
    rationale:
      'Extraherad text per sida för denna BRF:s dokument. Återskapas av textextraktion/OCR vid ny import.',
  },
  {
    model: 'boardMember',
    table: 'board_member',
    ownership: 'BRF_OWNED',
    phase: 'RESET_AND_DELETE',
    linkage: 'brf_id (NOT NULL, CASCADE)',
    rationale:
      'Styrelsedata för denna BRF, historisk såväl som aktuell. RESTRICT mot source_reference.',
  },
  {
    model: 'brfContact',
    table: 'brf_contact',
    ownership: 'BRF_OWNED',
    phase: 'RESET_AND_DELETE',
    linkage: 'brf_id (NOT NULL, CASCADE)',
    rationale:
      'Kontaktuppgifter för denna BRF. RESTRICT mot source_reference. Pekar på ManagingAgent (SHARED_GLOBAL) - endast relationen försvinner.',
  },
  {
    model: 'brfFieldEvidence',
    table: 'brf_field_evidence',
    ownership: 'BRF_OWNED',
    phase: 'RESET_AND_DELETE',
    linkage: 'brf_id (NOT NULL, CASCADE)',
    rationale:
      'Provenance för denna BRF:s egna fältvärden. Måste bort tillsammans med de fält den motiverar, annars pekar evidensen på ett värde som inte längre finns.',
  },
  {
    model: 'externalSourceFinding',
    table: 'external_source_finding',
    ownership: 'BRF_OWNED',
    phase: 'RESET_AND_DELETE',
    linkage: 'brf_id (NOT NULL, CASCADE)',
    rationale:
      'TV/bredbands- och övriga fynd från externa källor för denna BRF. RESTRICT mot source_reference.',
  },

  // --- Nivå 2: avtalskedjan ---------------------------------------------
  {
    model: 'priceCalculationBasis',
    table: 'price_calculation_basis',
    ownership: 'BRF_OWNED',
    phase: 'RESET_AND_DELETE',
    linkage: 'result_price_record_id -> price_record -> agreement.brf_id',
    rationale:
      'Beräkningsunderlag för ett CALCULATED-pris i denna BRF:s avtal. RESTRICT mot source_reference.',
  },
  {
    model: 'priceRecord',
    table: 'price_record',
    ownership: 'BRF_OWNED',
    phase: 'RESET_AND_DELETE',
    linkage: 'agreement_id / agreement_service_id -> agreement.brf_id',
    rationale: 'Prishistorik knuten till denna BRF:s avtal.',
  },
  {
    model: 'agreementServiceFieldEvidence',
    table: 'agreement_service_field_evidence',
    ownership: 'BRF_OWNED',
    phase: 'RESET_AND_DELETE',
    linkage: 'agreement_service_id -> agreement.brf_id (CASCADE)',
    rationale:
      'Provenance för tjänstefält i denna BRF:s avtal. RESTRICT mot source_reference.',
  },
  {
    model: 'agreementFieldEvidence',
    table: 'agreement_field_evidence',
    ownership: 'BRF_OWNED',
    phase: 'RESET_AND_DELETE',
    linkage: 'agreement_id -> agreement.brf_id (CASCADE)',
    rationale:
      'Provenance för avtalsfält i denna BRF:s avtal. RESTRICT mot source_reference.',
  },
  {
    model: 'agreementService',
    table: 'agreement_service',
    ownership: 'BRF_OWNED',
    phase: 'RESET_AND_DELETE',
    linkage: 'agreement_id -> agreement.brf_id (CASCADE)',
    rationale:
      'Tjänst+leverantör+period i denna BRF:s avtal. Pekar på Supplier (SHARED_GLOBAL) - endast relationen försvinner.',
  },
  {
    model: 'agreement',
    table: 'agreement',
    ownership: 'BRF_OWNED',
    phase: 'RESET_AND_DELETE',
    linkage: 'brf_id (NOT NULL, CASCADE)',
    rationale: 'Avtalshöljet tillhör exakt en BRF.',
  },

  // --- Nivå 3: officiella kontroller ------------------------------------
  {
    model: 'bolagsverketOrganisation',
    table: 'bolagsverket_organisation',
    ownership: 'BRF_OWNED',
    phase: 'RESET_AND_DELETE',
    linkage: 'brf_id (NOT NULL, unique, CASCADE)',
    rationale:
      'Cachad Bolagsverket-ögonblicksbild för denna BRF. Hämtas på nytt vid BRF-kontroll.',
  },
  {
    model: 'bolagsverketCheckResult',
    table: 'bolagsverket_check_result',
    ownership: 'BRF_OWNED',
    phase: 'RESET_AND_DELETE',
    linkage: 'brf_id (NOT NULL, unique, CASCADE)',
    rationale: 'Jämförelseresultat mot Bolagsverket för denna BRF.',
  },

  // --- Nivå 4: kandidater och dokument ----------------------------------
  {
    model: 'documentImportAttempt',
    table: 'document_import_attempt',
    ownership: 'BRF_OWNED',
    phase: 'RESET_AND_DELETE',
    linkage:
      'brf_id (NOT NULL, CASCADE); candidate_id -> document_candidate (CASCADE)',
    rationale:
      'BRF-113A: auditrad för ett preview-/importförsök i dokumentinkorgen på denna BRF. Ingen binärdata; återskapas vid nästa försök.',
  },
  {
    model: 'documentCandidateEvidence',
    table: 'document_candidate_evidence',
    ownership: 'BRF_OWNED',
    phase: 'RESET_AND_DELETE',
    linkage: 'candidate_id -> document_candidate.brf_id (CASCADE)',
    rationale: 'Identitetsevidens för en dokumentkandidat på denna BRF.',
  },
  {
    model: 'documentCandidate',
    table: 'document_candidate',
    ownership: 'BRF_OWNED',
    phase: 'RESET_AND_DELETE',
    linkage: 'brf_id (NOT NULL, CASCADE)',
    rationale:
      'Upptäckt dokumentkandidat för denna BRF. Återupptäcks av dokumentdiscovery.',
  },
  {
    model: 'externalSourceCandidateEvidence',
    table: 'external_source_candidate_evidence',
    ownership: 'BRF_OWNED',
    phase: 'RESET_AND_DELETE',
    linkage: 'candidate_id -> external_source_candidate.brf_id (CASCADE)',
    rationale: 'Identitetsevidens för en webbplatskandidat på denna BRF.',
  },
  {
    model: 'externalSourceCandidate',
    table: 'external_source_candidate',
    ownership: 'BRF_OWNED',
    phase: 'RESET_AND_DELETE',
    linkage: 'brf_id (NOT NULL, CASCADE)',
    rationale:
      'Upptäckt webbplats-/mäklarkandidat för denna BRF. Återupptäcks av website-/broker-discovery.',
  },
  {
    model: 'document',
    table: 'document',
    ownership: 'BRF_OWNED',
    phase: 'RESET_AND_DELETE',
    linkage: 'brf_id (NOT NULL, CASCADE)',
    rationale:
      'Ett Document tillhör exakt en Brf - brf_id är NOT NULL och det finns ingen join-tabell som skulle kunna dela ett dokument mellan föreningar. Verifierat mot livedata: noll Source-rader delas av mer än ett dokument.',
  },

  // --- Nivå 5: körnings-/processhistorik --------------------------------
  {
    model: 'brfDeepCheckRun',
    table: 'brf_deep_check_run',
    ownership: 'BRF_OWNED',
    phase: 'RESET_AND_DELETE',
    linkage: 'brf_id (NOT NULL, CASCADE)',
    rationale: 'Deep Check-körningar för denna BRF.',
  },
  {
    model: 'discoveryRun',
    table: 'discovery_run',
    ownership: 'BRF_OWNED',
    phase: 'RESET_AND_DELETE',
    linkage: 'brf_id (NOT NULL, CASCADE)',
    rationale: 'Per-BRF discovery-körningar.',
  },
  {
    model: 'externalSourceDiscoveryRun',
    table: 'external_source_discovery_run',
    ownership: 'BRF_OWNED',
    phase: 'RESET_AND_DELETE',
    linkage: 'brf_id (NOT NULL, CASCADE)',
    rationale: 'Per-BRF webbplatsdiscovery-körningar.',
  },
  {
    model: 'boardContactSearchRun',
    table: 'board_contact_search_run',
    ownership: 'BRF_OWNED',
    phase: 'RESET_AND_DELETE',
    linkage: 'brf_id (NOT NULL, CASCADE)',
    rationale: 'Per-BRF styrelse-/kontaktsökningar.',
  },
  {
    model: 'brfWorkItem',
    table: 'brf_work_item',
    ownership: 'BRF_OWNED',
    phase: 'RESET_AND_DELETE',
    linkage: 'brf_id (NOT NULL, CASCADE)',
    rationale: 'Arbetskö-poster för denna BRF.',
  },
  {
    model: 'bulkDiscoveryRunItem',
    table: 'bulk_discovery_run_item',
    ownership: 'BRF_OWNED',
    phase: 'RESET_AND_DELETE',
    linkage: 'brf_id (NOT NULL, CASCADE)',
    rationale:
      'Denna BRF:s rad i en bulkkörning. Själva BulkDiscoveryRun är SHARED_GLOBAL och rörs aldrig - bara denna BRF:s item.',
  },

  // --- Nivå 6: provenance med villkorat ägarskap ------------------------
  {
    model: 'sourceReference',
    table: 'source_reference',
    ownership: 'CONDITIONAL',
    phase: 'RESET_AND_DELETE',
    linkage:
      'Saknar brf_id helt. Ägarskap härleds från vilka rader som refererar den.',
    rationale:
      'Raderas ENDAST när varje referent bevisligen tillhör denna BRF och inga referenter finns kvar efteråt. En referens från en annan BRF, från en BrfCandidate, eller en oidentifierbar referent gör raden skyddad. Verifierat mot livedata: ingen source_reference refereras av mer än en BRF - men kontrollen görs ändå per rad vid körning, aldrig på förhand.',
  },
  {
    model: 'source',
    table: 'source',
    ownership: 'CONDITIONAL',
    phase: 'RESET_AND_DELETE',
    linkage:
      'Saknar brf_id helt. Knyts till BRF via document_id eller via sina SourceReference-rader.',
    rationale:
      'Raderas ENDAST när samtliga dess SourceReference-rader raderas i samma operation OCH ett eventuellt document_id pekar på ett dokument som tillhör denna BRF. Annars behålls raden.',
  },

  // --- Nivå 7: länkad men aldrig raderad --------------------------------
  {
    model: 'brfCandidate',
    table: 'brf_candidate',
    ownership: 'BRF_LINKED',
    phase: 'NEVER',
    linkage: 'linked_brf_id (nullable, SET NULL)',
    rationale:
      'Discovery-historik som medvetet aldrig raderas (CLAUDE.md §20). RESET_DATA behåller länken - att nulla den skulle göra kandidaten promoteringsbar igen och kunna skapa en dubblett-Brf. Vid DELETE_BRF nullas linked_brf_id av databasens egen SET NULL-regel, vilket är avsett: kandidaten blir då åter tillgänglig.',
  },
  {
    model: 'brfCandidateEvidence',
    table: 'brf_candidate_evidence',
    ownership: 'BRF_LINKED',
    phase: 'NEVER',
    linkage: 'candidate_id -> brf_candidate (CASCADE)',
    rationale: 'Följer BrfCandidate - rörs aldrig av Single-BRF Reset.',
  },

  // --- Nivå 8: delad/global data som ALDRIG rörs ------------------------
  {
    model: 'supplier',
    table: 'supplier',
    ownership: 'SHARED_GLOBAL',
    phase: 'NEVER',
    linkage: 'Refereras av AgreementService hos många BRF:er.',
    rationale: 'Leverantörsregister. Delas av hela systemet.',
  },
  {
    model: 'supplierAlias',
    table: 'supplier_alias',
    ownership: 'SHARED_GLOBAL',
    phase: 'NEVER',
    linkage: 'supplier_id -> supplier',
    rationale: 'Del av det globala leverantörsregistret.',
  },
  {
    model: 'managingAgent',
    table: 'managing_agent',
    ownership: 'SHARED_GLOBAL',
    phase: 'NEVER',
    linkage: 'Refereras av Brf och BrfContact hos många BRF:er.',
    rationale:
      'Förvaltarregister (SBC, HSB, Riksbyggen ...). Endast BRF:ens relation till en förvaltare nollställs, aldrig förvaltaren.',
  },
  {
    model: 'municipality',
    table: 'municipality',
    ownership: 'SHARED_GLOBAL',
    phase: 'NEVER',
    linkage: 'Ingen FK till Brf.',
    rationale: 'Officiellt kommunregister (290 rader).',
  },
  {
    model: 'brfPopulationDiscoveryRun',
    table: 'brf_population_discovery_run',
    ownership: 'SHARED_GLOBAL',
    phase: 'NEVER',
    linkage: 'Kommun-/populationsscopad, inte BRF-scopad.',
    rationale: 'Populationsupptäckt per kommun - aldrig per BRF.',
  },
  {
    model: 'brfPopulationRunSample',
    table: 'brf_population_run_sample',
    ownership: 'SHARED_GLOBAL',
    phase: 'NEVER',
    linkage: 'run_id -> brf_population_discovery_run',
    rationale: 'Följer populationskörningen.',
  },
  {
    model: 'bulkDiscoveryRun',
    table: 'bulk_discovery_run',
    ownership: 'SHARED_GLOBAL',
    phase: 'NEVER',
    linkage: 'Omfattar många BRF:er.',
    rationale:
      'Bulkkörningens huvudrad delas av alla ingående BRF:er. Endast denna BRF:s BulkDiscoveryRunItem raderas.',
  },
  {
    model: 'searchExecutionCache',
    table: 'search_execution_cache',
    ownership: 'SHARED_GLOBAL',
    phase: 'NEVER',
    linkage: 'Fingerprint-nyckel, ingen FK till Brf.',
    rationale:
      'Kostnadsidempotens-cache (BRF-060). Att rensa den skulle tvinga fram nya betalda externa anrop - och cachen är dessutom nyckelad på fingerprint, inte på brf_id som FK. Rörs aldrig.',
  },
  {
    model: 'searchProviderUsage',
    table: 'search_provider_usage',
    ownership: 'SHARED_GLOBAL',
    phase: 'NEVER',
    linkage: 'Global kostnads-/användningsstatistik.',
    rationale: 'Historisk kostnadsredovisning får aldrig förvanskas.',
  },
  {
    model: 'brokerMunicipalityInventory',
    table: 'broker_municipality_inventory',
    ownership: 'SHARED_GLOBAL',
    phase: 'NEVER',
    linkage: 'Kommunscopad (BRF-102).',
    rationale: 'Kommunens annonsindex delas av alla BRF:er i kommunen.',
  },
  {
    model: 'brokerSourceSetting',
    table: 'broker_source_setting',
    ownership: 'SHARED_GLOBAL',
    phase: 'NEVER',
    linkage: 'Systeminställning.',
    rationale: 'Connector-inställningar per mäklarkälla.',
  },
  {
    model: 'documentDiscoverySettings',
    table: 'document_discovery_settings',
    ownership: 'SHARED_GLOBAL',
    phase: 'NEVER',
    linkage: 'Systeminställning.',
    rationale: 'Global discovery-konfiguration.',
  },
  {
    model: 'discoveryScopeAuthorization',
    table: 'discovery_scope_authorization',
    ownership: 'SHARED_GLOBAL',
    phase: 'NEVER',
    linkage: 'Scope-/kommunnivå.',
    rationale: 'Godkännanden för discovery-scope, inte per BRF.',
  },
  {
    model: 'documentImportBatchRun',
    table: 'document_import_batch_run',
    ownership: 'SHARED_GLOBAL',
    phase: 'NEVER',
    linkage: 'Batchkörning över många BRF:er.',
    rationale: 'Delad batchstatus.',
  },
  {
    model: 'brfEnrichmentRun',
    table: 'brf_enrichment_run',
    ownership: 'SHARED_GLOBAL',
    phase: 'NEVER',
    linkage: 'Saknar brf_id helt - körningen omfattar en lista av BRF:er.',
    rationale:
      'Verifierat i schemat: BrfEnrichmentRun har ingen brf_id-kolumn. Den kan alltså inte scopas till en enskild BRF och rörs aldrig.',
  },
  {
    model: 'bolagsverketBulkCheckRun',
    table: 'bolagsverket_bulk_check_run',
    ownership: 'SHARED_GLOBAL',
    phase: 'NEVER',
    linkage: 'Bulkkörning.',
    rationale: 'Omfattar många BRF:er.',
  },
  {
    model: 'bolagsverketBulkImportRun',
    table: 'bolagsverket_bulk_import_run',
    ownership: 'SHARED_GLOBAL',
    phase: 'NEVER',
    linkage: 'Bulkkörning.',
    rationale: 'Omfattar många BRF:er.',
  },
  {
    model: 'brfBulkApprovalRun',
    table: 'brf_bulk_approval_run',
    ownership: 'SHARED_GLOBAL',
    phase: 'NEVER',
    linkage: 'Bulkkörning.',
    rationale: 'Omfattar många kandidater.',
  },
  {
    model: 'scbPopulationDiscrepancyCheck',
    table: 'scb_population_discrepancy_check',
    ownership: 'SHARED_GLOBAL',
    phase: 'NEVER',
    linkage: 'Org.nr-nyckel utan FK till Brf.',
    rationale:
      'SCB-medlemskapskontroller (BRF-080). Nyckelade på organisationsnummer, inte brf_id, och utgör en historisk analysserie som inte får luckor.',
  },
  {
    model: 'scbContactPreviewRun',
    table: 'scb_contact_preview_run',
    ownership: 'SHARED_GLOBAL',
    phase: 'NEVER',
    linkage: 'Kommunscopad förhandsgranskning.',
    rationale: 'Omfattar många BRF:er.',
  },
  {
    model: 'scbContactPreviewItem',
    table: 'scb_contact_preview_item',
    ownership: 'SHARED_GLOBAL',
    phase: 'NEVER',
    linkage: 'run_id -> scb_contact_preview_run',
    rationale: 'Följer förhandsgranskningskörningen.',
  },
  {
    model: 'officialStatisticSnapshot',
    table: 'official_statistic_snapshot',
    ownership: 'SHARED_GLOBAL',
    phase: 'NEVER',
    linkage: 'Kommun-/riksnivå.',
    rationale: 'Officiell statistik, aldrig per BRF.',
  },
  {
    model: 'user',
    table: 'user',
    ownership: 'SHARED_GLOBAL',
    phase: 'NEVER',
    linkage: 'Refereras av många modeller som skapare/granskare.',
    rationale: 'Användarregister.',
  },
];

/** Modeller som raderas, i den ordning FK-grafen kräver. */
export function modelsToDelete(
  mode: 'RESET_DATA' | 'DELETE_BRF',
): ResetModelOwnership[] {
  return RESET_DEPENDENCY_MAP.filter(
    (m) =>
      m.phase === 'RESET_AND_DELETE' ||
      (mode === 'DELETE_BRF' && m.phase === 'DELETE_ONLY'),
  );
}

/** Modeller som uttryckligen skyddas - redovisas i varje preview. */
export function protectedModels(): ResetModelOwnership[] {
  return RESET_DEPENDENCY_MAP.filter(
    (m) => m.ownership === 'SHARED_GLOBAL' || m.ownership === 'BRF_LINKED',
  );
}

/**
 * Ingen modell får vara UNKNOWN när en sharp operation körs. Anropas som en
 * grind före varje RESET_DATA/DELETE_BRF - se sprintens stoppregel.
 */
export function unknownOwnershipModels(): ResetModelOwnership[] {
  return RESET_DEPENDENCY_MAP.filter((m) => m.ownership === 'UNKNOWN');
}
