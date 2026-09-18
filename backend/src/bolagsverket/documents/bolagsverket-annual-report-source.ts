/**
 * Bolagsverket som årsredovisningskälla: kapabilitetsbeskrivning.
 *
 * BRF-109 fastställde att API-produkten vi prenumererar på ("Värdefulla
 * datamängder" v1, scope `vardefulla-datamangder:read`) innehåller en
 * dokumentlistning per organisation och en dokumenthämtning per dokument-id,
 * men att kontraktet inte var verifierat.
 *
 * BRF-110 (2026-09-06) hämtade den officiella OpenAPI-definitionen för exakt
 * denna produkt (id ff8f9a91-1fdd-4705-8836-c1906581162f) via WSO2-
 * devportalens publika, dokumenterade listnings-API - ingen inloggning, ingen
 * CAPTCHA, ingen gissning. Råfilen: `contracts/vardefulla-datamangder-v1.
 * openapi.json`. Kontraktet: `POST /dokumentlista` { identitetsbeteckning }
 * -> { dokument: [{ dokumentId, filformat, rapporteringsperiodTom,
 * registreringstidpunkt }] } och `GET /dokument/{dokumentId}` ->
 * application/zip. Samma scope som organisationsuppslaget. Se
 * `bolagsverket-document-list.contract.ts` för tolkningen och
 * `bolagsverket-document-source.service.ts` för adaptern.
 *
 * Vad som INTE bevisas av kontraktet: att bostadsrättsföreningar/ekonomiska
 * föreningar OMFATTAS av dokumentmängden. Det avgörs bara av ett riktigt
 * svar för en känd BRF (`brfCoverageConfirmed`), och funktionen är globalt
 * avstängd tills dess (`BOLAGSVERKET_DOCUMENT_DISCOVERY_ENABLED`).
 */

export type BolagsverketDocumentCapability =
  /** Kontraktet är känt och funktionen påslagen. */
  | 'AVAILABLE'
  /** Funktionen finns i produkten men är inte aktiverad/kontraktet saknas. */
  | 'NOT_CONFIGURED'
  /** Ingen dokumentfunktion i vår produkt. */
  | 'NOT_AVAILABLE';

export interface BolagsverketDocumentCapabilityReport {
  capability: BolagsverketDocumentCapability;
  /** Är dokumentdiscovery påslagen i konfigurationen? */
  enabledByConfig: boolean;
  /** Har vi en verifierad endpoint-specifikation att anropa? */
  endpointContractKnown: boolean;
  /** Är det bekräftat att BRF-årsredovisningar omfattas? */
  brfCoverageConfirmed: boolean;
  /** Vad som konkret saknas, i den ordning det behöver lösas. */
  missing: string[];
  note: string;
}

/** Miljöflaggan som styr om dokumentdiscovery får användas alls. */
export const DOCUMENT_DISCOVERY_ENV_FLAG =
  'BOLAGSVERKET_DOCUMENT_DISCOVERY_ENABLED';

/**
 * Beskriver vad vi faktiskt kan just nu.
 *
 * Ren funktion: läser inget globalt tillstånd och gör inget anrop. Anroparen
 * skickar in konfigurationsvärdet, så beskrivningen är deterministiskt
 * testbar (samma mönster som `annual-report-import-policy.ts`).
 */
export function describeBolagsverketDocumentCapability(params: {
  documentDiscoveryEnabled: boolean;
  /**
   * Sätts till true FÖRST när Swagger-exporten för Dokumentlista finns
   * inlagd och verifierad. Ingen kod får sätta den på egen hand.
   */
  endpointContractKnown?: boolean;
  /** Sätts till true först när ett riktigt BRF-svar bekräftat täckningen. */
  brfCoverageConfirmed?: boolean;
}): BolagsverketDocumentCapabilityReport {
  // BRF-110: kontraktet ÄR nu verifierat - den officiella OpenAPI-
  // definitionen för vår produkt ligger i contracts/ och ett kontraktstest
  // läser den. Default är därför true; false kan fortfarande skickas in
  // explicit av tester som vill simulera det tidigare läget.
  const endpointContractKnown = params.endpointContractKnown ?? true;
  const brfCoverageConfirmed = params.brfCoverageConfirmed ?? false;

  const missing: string[] = [];
  if (!endpointContractKnown) {
    missing.push(
      'Endpoint-specifikation för Dokumentlista och dokumenthämtning ' +
        '(Swagger-export från Bolagsverkets WSO2-devportal).',
    );
  }
  if (!brfCoverageConfirmed) {
    missing.push(
      'Bekräftelse på att årsredovisningar för ekonomiska föreningar ' +
        '(bostadsrättsföreningar) ingår i dokumentmängden.',
    );
  }
  if (!params.documentDiscoveryEnabled) {
    missing.push(`${DOCUMENT_DISCOVERY_ENV_FLAG}=true.`);
  }

  if (missing.length === 0) {
    return {
      capability: 'AVAILABLE',
      enabledByConfig: true,
      endpointContractKnown: true,
      brfCoverageConfirmed: true,
      missing,
      note: 'Bolagsverkets dokumenthämtning är aktiverad.',
    };
  }

  return {
    capability: 'NOT_CONFIGURED',
    enabledByConfig: params.documentDiscoveryEnabled,
    endpointContractKnown,
    brfCoverageConfirmed,
    missing,
    note:
      'Dokumentfunktion finns i API-produkten "Värdefulla datamängder", men ' +
      'kontraktet är inte verifierat för vår användning. Ingen gissad ' +
      'endpoint anropas.',
  };
}

/**
 * Läser miljöflaggan.
 *
 * Allt utom exakt "true" betyder avstängd - en felstavad eller tom variabel
 * ska aldrig råka slå på en extern integration.
 */
export function isBolagsverketDocumentDiscoveryEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env[DOCUMENT_DISCOVERY_ENV_FLAG]?.trim().toLowerCase() === 'true';
}
