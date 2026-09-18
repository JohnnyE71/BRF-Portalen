import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ScbBusinessRegistryClient } from '../scb-business-registry/scb-business-registry-client';
import { SCB_BUSINESS_REGISTRY_CLIENT } from '../scb-business-registry/scb-business-registry-client.token';
import { ScbBusinessRegistryError } from '../scb-business-registry/scb-business-registry.errors';
import {
  mapScbContactRow,
  ScbBusinessContactObservation,
} from '../scb-business-registry/contact/scb-business-contact-observation';
import {
  normalizeEmailForComparison,
  normalizePhoneForComparison,
} from '../external-sources/contact-normalize';
import { normalizeOrgNumberDigits } from '../document-discovery/providers/org-number-match';
import { municipalitiesMatch } from './scb-contact-preview.service';
import { SourceType } from '../../generated/prisma/client';

export type ScbContactImportField = 'PHONE' | 'EMAIL';

export interface ScbContactImportRequestItem {
  organisationNumber: string;
  field: ScbContactImportField;
}

export type ScbContactImportOutcome =
  | 'CREATED'
  | 'ALREADY_EXISTS'
  | 'SKIPPED_INVALID'
  | 'SKIPPED_NO_BRF'
  // SCB-BRF-146 STEG 17/20: samma två skyddsgrindar som preview-servicens
  // `matchStatus`, men omkontrollerade FÄRSKT server-side vid import -
  // aldrig bara en kopia av preview-postens redan lagrade värde.
  | 'SKIPPED_MUNICIPALITY_CONFLICT'
  | 'SKIPPED_DUPLICATE_ORG_NUMBER'
  | 'FAILED';

export interface ScbContactImportItemResult {
  organisationNumber: string;
  field: ScbContactImportField;
  outcome: ScbContactImportOutcome;
  brfId: string | null;
  value: string | null;
  message: string | null;
}

export interface ScbContactImportResult {
  items: ScbContactImportItemResult[];
  summary: Record<ScbContactImportOutcome, number>;
}

/**
 * BRF-023D DEL13-20: den ENDA platsen som faktiskt SKAPAR en `BrfContact`-
 * rad från SCB-data i denna sprint. Alltid en explicit, mänskligt utlöst
 * handling (aldrig automatisk import, DEL16/STOPPREGLER).
 *
 * DEL17: "revalidered SERVER-SIDE, lita ALDRIG enbart på frontend-
 * previewen" - löses genom att servern gör en EGEN, färsk, riktad
 * SCB-uppslagning per organisationsnummer (samma `variabler`/`OrgNr`-
 * mönster som `ScbDiscrepancyService.checkOrganisation()`, DEL 8) istället
 * för att lita på ett värde skickat från klienten. Frontend väljer ENDAST
 * VILKET organisationsnummer + VILKET fält (telefon/e-post) som ska
 * importeras (DEL16: kryssrutor) - aldrig det faktiska värdet.
 *
 * DEL13: skriver ALDRIG över en befintlig BRF_GENERAL-kontakt - ett
 * avvikande SCB-värde blir en NY, ytterligare `BrfContact`-rad med egen
 * proveniens. DEL15: `dataQuality: 'INFERRED'` / `verificationStatus:
 * 'UNVERIFIED'` - samma etablerade konvention som `board-contact.service.ts`
 * använder för maskinellt hittad, ännu ej mänskligt verifierad data.
 */
@Injectable()
export class ScbContactImportService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(SCB_BUSINESS_REGISTRY_CLIENT)
    private readonly client: ScbBusinessRegistryClient | null,
  ) {}

  /**
   * `expectedMunicipalityName` är den kommun förhandsgranskningen som
   * urvalet härstammar från gällde - STEG 17/20: importen omvärderar
   * ALLTID kommun-konflikt och dubblett-org.nr på nytt mot FÄRSK data här,
   * den litar aldrig på preview-postens redan lagrade `matchStatus`.
   */
  async importSelected(
    items: ScbContactImportRequestItem[],
    expectedMunicipalityName: string,
  ): Promise<ScbContactImportResult> {
    const results: ScbContactImportItemResult[] = [];

    const byOrgNumber = new Map<string, ScbContactImportRequestItem[]>();
    for (const item of items) {
      const normalized = normalizeOrgNumberDigits(item.organisationNumber);
      if (normalized.length !== 10) {
        results.push({
          organisationNumber: item.organisationNumber,
          field: item.field,
          outcome: 'FAILED',
          brfId: null,
          value: null,
          message: `Organisationsnumret "${item.organisationNumber}" är inte ett giltigt 10-siffrigt nummer.`,
        });
        continue;
      }
      const group = byOrgNumber.get(normalized) ?? [];
      group.push({ ...item, organisationNumber: normalized });
      byOrgNumber.set(normalized, group);
    }

    for (const [organisationNumber, groupItems] of byOrgNumber) {
      const observation = await this.fetchFreshObservation(organisationNumber);
      for (const item of groupItems) {
        results.push(
          await this.importOne(
            organisationNumber,
            item.field,
            observation,
            expectedMunicipalityName,
          ),
        );
      }
    }

    return { items: results, summary: summarize(results) };
  }

  /** DEL17: alltid en FÄRSK, riktad uppslagning - aldrig ett värde från klienten. `null` = tekniskt fel (klient ej konfigurerad/SCB-anropet misslyckades). */
  private async fetchFreshObservation(
    organisationNumber: string,
  ): Promise<ScbBusinessContactObservation | 'CLIENT_NOT_CONFIGURED' | Error> {
    if (!this.client) return 'CLIENT_NOT_CONFIGURED';
    const requestBody = {
      variabler: [
        {
          Varde1: organisationNumber,
          Varde2: '',
          Operator: 'ArLikaMed',
          Variabel: 'OrgNr (10 siffror)',
        },
      ],
    };
    let rawRows: unknown;
    try {
      rawRows = await this.client.fetchCompanies(requestBody);
    } catch (err) {
      return err instanceof ScbBusinessRegistryError
        ? err
        : new Error(String(err));
    }
    const fetchedAt = new Date();
    if (
      !Array.isArray(rawRows) ||
      rawRows.length === 0 ||
      typeof rawRows[0] !== 'object' ||
      rawRows[0] === null
    ) {
      return new Error(
        `Organisationsnumret hittades inte i SCB Företagsregister vid den färska kontrollen.`,
      );
    }
    return mapScbContactRow(rawRows[0] as Record<string, unknown>, {
      municipalityName: null,
      fetchedAt,
    });
  }

  private async importOne(
    organisationNumber: string,
    field: ScbContactImportField,
    observation:
      ScbBusinessContactObservation | 'CLIENT_NOT_CONFIGURED' | Error,
    expectedMunicipalityName: string,
  ): Promise<ScbContactImportItemResult> {
    const base = { organisationNumber, field, brfId: null, value: null };

    if (observation === 'CLIENT_NOT_CONFIGURED') {
      return {
        ...base,
        outcome: 'FAILED',
        message:
          'SCB Företagsregister är inte konfigurerat (certifikat/lösenord saknas i miljön).',
      };
    }
    if (observation instanceof Error) {
      return { ...base, outcome: 'FAILED', message: observation.message };
    }

    // DEL8: EXAKT org.nr-matchning mot en riktig Brf - BrfCandidate räcker ALDRIG.
    const lookup = await this.findBrfByOrgNumber(organisationNumber);
    if (lookup === 'DUPLICATE') {
      return {
        ...base,
        outcome: 'SKIPPED_DUPLICATE_ORG_NUMBER',
        message: `Organisationsnumret ${organisationNumber} matchar FLERA registrerade Brf - ingen automatisk import görs.`,
      };
    }
    if (!lookup) {
      return {
        ...base,
        outcome: 'SKIPPED_NO_BRF',
        message: `Inget organisationsnummer ${organisationNumber} matchar en registrerad Brf.`,
      };
    }
    // STEG 17: exakt org.nr-match kringgår ALDRIG en geografisk konflikt -
    // "rätt organisation i fel kommun" blockeras precis som "fel
    // organisation i rätt kommun".
    if (!municipalitiesMatch(lookup.municipality, expectedMunicipalityName)) {
      return {
        ...base,
        brfId: lookup.id,
        outcome: 'SKIPPED_MUNICIPALITY_CONFLICT',
        message: `Organisationsnumret ${organisationNumber} matchar en Brf i "${lookup.municipality}", inte den valda kommunen "${expectedMunicipalityName}" - importeras inte.`,
      };
    }
    const matchedBrf = { id: lookup.id };

    const original =
      field === 'PHONE' ? observation.phoneOriginal : observation.emailOriginal;
    const validity =
      field === 'PHONE' ? observation.phoneValidity : observation.emailValidity;
    const normalized =
      field === 'PHONE'
        ? observation.phoneNormalized
        : observation.emailNormalized;

    if (!original || !normalized) {
      return {
        ...base,
        brfId: matchedBrf.id,
        outcome: 'SKIPPED_INVALID',
        message:
          'SCB har inget värde för detta fält vid den färska kontrollen.',
      };
    }
    // DEL5/DEL26: endast tydligt giltiga värden importeras - INVALID och
    // AMBIGUOUS blockeras båda (aldrig "reparera" ett oklart värde).
    if (validity !== 'VALID') {
      return {
        ...base,
        brfId: matchedBrf.id,
        value: original,
        outcome: 'SKIPPED_INVALID',
        message: `Värdet klassificerades som ${validity ?? 'okänt'}, inte VALID - importeras inte.`,
      };
    }

    const existing = await this.prisma.brfContact.findMany({
      where: { brfId: matchedBrf.id, category: 'BRF_GENERAL' },
      select: { id: true, email: true, phone: true },
    });
    const matchingExisting = existing.find((c) => {
      const value = field === 'PHONE' ? c.phone : c.email;
      if (!value) return false;
      const existingNormalized =
        field === 'PHONE'
          ? normalizePhoneForComparison(value)
          : normalizeEmailForComparison(value);
      return existingNormalized === normalized;
    });

    if (matchingExisting) {
      // DEL19: idempotent - ingen dubblett skapas, bara en lätt "touch" av observationstidpunkten.
      await this.prisma.brfContact.update({
        where: { id: matchingExisting.id },
        data: { lastObservedAt: observation.fetchedAt },
      });
      return {
        ...base,
        brfId: matchedBrf.id,
        value: original,
        outcome: 'ALREADY_EXISTS',
        message: null,
      };
    }

    // DEL14: Source/SourceReference PER organisation-fetch (inte per fält) - samma mönster som ScbDiscrepancyService.
    const source = await this.prisma.source.create({
      data: {
        type: SourceType.EXTERNAL_API,
        url: `scb://je/hamtaforetag?OrgNr=${organisationNumber}`,
        description: `SCB Företagsregister – kontaktimport för organisationsnummer ${organisationNumber} (BRF-023D)`,
        capturedAt: observation.fetchedAt,
        reliability: 'HIGH',
      },
    });
    const sourceReference = await this.prisma.sourceReference.create({
      data: {
        sourceId: source.id,
        excerpt: JSON.stringify(observation),
      },
    });

    // DEL3/13: ALLTID category=BRF_GENERAL, ALDRIG BOARD_ROLE/MANAGING_AGENT.
    // DEL15: INFERRED/UNVERIFIED - aldrig automatiskt VERIFIED.
    await this.prisma.brfContact.create({
      data: {
        brfId: matchedBrf.id,
        category: 'BRF_GENERAL',
        email: field === 'EMAIL' ? original : undefined,
        phone: field === 'PHONE' ? original : undefined,
        dataQuality: 'INFERRED',
        verificationStatus: 'UNVERIFIED',
        sourceReferenceId: sourceReference.id,
      },
    });

    return {
      ...base,
      brfId: matchedBrf.id,
      value: original,
      outcome: 'CREATED',
      message: null,
    };
  }

  /**
   * STEG 32: FÄRSK duplicate-kontroll vid varje import - `'DUPLICATE'`
   * betyder fler än en Brf delar detta normaliserade org.nr, `null`
   * betyder ingen Brf alls. En upptäckt dubblett blockerar ALDRIG bara
   * detta ena importförsök tyst - anroparen (`importOne()`) mappar det
   * till ett eget, synligt `SKIPPED_DUPLICATE_ORG_NUMBER`-utfall.
   */
  private async findBrfByOrgNumber(
    organisationNumber: string,
  ): Promise<{ id: string; municipality: string | null } | 'DUPLICATE' | null> {
    const candidates = await this.prisma.brf.findMany({
      where: { organisationNumber: { not: null } },
      select: { id: true, organisationNumber: true, municipality: true },
    });
    const matches = candidates.filter(
      (brf) =>
        brf.organisationNumber &&
        normalizeOrgNumberDigits(brf.organisationNumber) === organisationNumber,
    );
    if (matches.length > 1) return 'DUPLICATE';
    if (matches.length === 0) return null;
    return { id: matches[0].id, municipality: matches[0].municipality };
  }
}

function summarize(
  results: ScbContactImportItemResult[],
): Record<ScbContactImportOutcome, number> {
  const summary: Record<ScbContactImportOutcome, number> = {
    CREATED: 0,
    ALREADY_EXISTS: 0,
    SKIPPED_INVALID: 0,
    SKIPPED_NO_BRF: 0,
    SKIPPED_MUNICIPALITY_CONFLICT: 0,
    SKIPPED_DUPLICATE_ORG_NUMBER: 0,
    FAILED: 0,
  };
  for (const result of results) {
    summary[result.outcome] += 1;
  }
  return summary;
}
