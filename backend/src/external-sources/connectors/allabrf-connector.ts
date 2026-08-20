import * as cheerio from 'cheerio';
import {
  ExternalSourceFieldName,
  IdentityEvidenceType,
} from '../../../generated/prisma/client';
import {
  dedupeEvidence,
  IdentityEvidenceItem,
} from '../../document-discovery/providers/identity';
import { orgNumbersMatch } from '../../document-discovery/providers/org-number-match';
import {
  computeExternalSourceIdentityConfidence,
  hasExactSubstringMatch,
} from '../external-source-identity';
import { ExtractedFieldCandidate } from '../generic-field-extractor';
import {
  BrfForExternalSourceConnector,
  ConnectorFieldResult,
  ConnectorIdentityResult,
  SourceConnector,
} from './source-connector.interface';

/**
 * Första dedikerade source-connectorn (BRF-015 DEL B).
 *
 * Verifierat FÖRE implementation (read-only research, se sprintrapporten)
 * mot 5 verkliga, oberoende funna allabrf.se-sidor (olika BRF:er, olika
 * kommuner/storlekar/registreringsår): samtliga innehåller en identisk
 * "faktatabell" - en <table> vars FÖRSTA rad är ["Förening", <namn>], följt
 * av rader ["Organisationsnr", ...], ["Registreringsår", ...],
 * ["Kommun", ...], ["Antal lägenheter", ...], ["Antal följare", ...],
 * ["Senast uppdaterad", ...]. Detta är en påtagligt säkrare källa för
 * ORG.NUMMER och LÄGENHETSANTAL än den generiska fritextsökningen.
 *
 * Vad som INTE extraheras här (medvetet, inte en försummelse):
 * - MANAGING_AGENT: sidans enda "förvaltare"-omnämnanden är allabrf.se:s
 *   EGEN marknadsföring ("Byt förvaltare hos oss!"), inte en uppgift om
 *   BRF:ens faktiska förvaltare - hade blivit ett falskt fynd.
 * - Dokumentlänkar (årsredovisning/stadgar): sidan innehåller inga PDF-
 *   länkar alls, verifierat vid research.
 * - "Registreringsår" mappas INTE till BUILD_YEAR - det är BRF-föreningens
 *   registreringsår (samma begrepp som Bolagsverkets registeredAt), inte
 *   fastighetens byggår. Det finns inget motsvarande ExternalSourceFieldName
 *   idag, så det extraheras inte snarare än att gissa fel fält.
 */

interface AllabrfFactsTable {
  name: string | null;
  organisationNumber: string | null;
  apartmentCount: string | null;
}

function extractFactsTable(html: string): AllabrfFactsTable {
  const $ = cheerio.load(html);
  const result: AllabrfFactsTable = {
    name: null,
    organisationNumber: null,
    apartmentCount: null,
  };

  $('table').each((_, table) => {
    if (result.name !== null) return; // redan hittad faktatabell
    const firstRowCells = $(table)
      .find('tr')
      .first()
      .find('td,th')
      .map((_i, cell) => $(cell).text().trim())
      .get();
    if (firstRowCells[0] !== 'Förening') return;

    $(table)
      .find('tr')
      .each((_i, tr) => {
        const cells = $(tr)
          .find('td,th')
          .map((_j, cell) => $(cell).text().trim())
          .get();
        if (cells.length < 2) return;
        const [label, value] = cells;
        if (label === 'Förening') result.name = value;
        if (label === 'Organisationsnr') result.organisationNumber = value;
        if (label === 'Antal lägenheter') result.apartmentCount = value;
      });
  });

  return result;
}

function isValidApartmentCount(value: string): boolean {
  return /^\d{1,4}$/.test(value);
}

export const allabrfConnector: SourceConnector = {
  id: 'allabrf',

  matches(url: string): boolean {
    try {
      return new URL(url).hostname.toLowerCase().endsWith('allabrf.se');
    } catch {
      return false;
    }
  },

  identify(
    html: string,
    _url: string,
    brf: BrfForExternalSourceConnector,
  ): ConnectorIdentityResult {
    const facts = extractFactsTable(html);
    const evidence: IdentityEvidenceItem[] = [];

    if (facts.organisationNumber && brf.organisationNumber) {
      if (orgNumbersMatch(facts.organisationNumber, brf.organisationNumber)) {
        evidence.push({
          type: IdentityEvidenceType.ORGANISATION_NUMBER_ON_PAGE,
          detail: facts.organisationNumber,
        });
      } else {
        // Strukturerat "Organisationsnr"-fält som INTE matchar BRF:ens eget
        // - en mycket starkare konfliktsignal än en regex-träff i fri text.
        evidence.push({
          type: IdentityEvidenceType.ORGANISATION_NUMBER_CONFLICT,
          detail: facts.organisationNumber,
        });
      }
    }

    if (facts.name && hasExactSubstringMatch(facts.name, brf.name)) {
      evidence.push({ type: IdentityEvidenceType.EXACT_BRF_NAME_ON_PAGE });
    }

    const deduped = dedupeEvidence(evidence);
    return {
      evidence: deduped,
      identityConfidence: computeExternalSourceIdentityConfidence(deduped),
      title: facts.name,
    };
  },

  extractFields(html: string): ConnectorFieldResult {
    const facts = extractFactsTable(html);
    const fields: ExtractedFieldCandidate[] = [];
    if (facts.apartmentCount && isValidApartmentCount(facts.apartmentCount)) {
      fields.push({
        fieldName: ExternalSourceFieldName.APARTMENT_COUNT,
        rawValue: facts.apartmentCount,
      });
    }
    return { fields };
  },

  // Ingen discoverDocuments - verifierat att allabrf.se-sidor inte länkar
  // till några PDF:er.
};
