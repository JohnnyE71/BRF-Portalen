import { BolagsverketApiError } from '../http/bolagsverket-api.errors';
import { BolagsverketClientService } from '../bolagsverket-client.service';
import {
  compareBrfWithBolagsverket,
  BrfForComparison,
} from '../diff/brf-comparison.service';
import { PilotReport, PilotReportRow } from './bolagsverket-pilot.types';
import { normalizeOrgNumberDigits } from '../../document-discovery/providers/org-number-match';

export interface PilotBrfReader {
  brf: {
    findUnique: (args: {
      where: { organisationNumber: string };
    }) => Promise<BrfForComparisonRow | null>;
  };
}

/** Det piloten faktiskt läser ur Brf-tabellen - endast SELECT, aldrig update/delete. */
export type BrfForComparisonRow = Omit<BrfForComparison, 'registeredAt'> & {
  registeredAt: Date | string | null;
};

function toIsoDateOrNull(value: Date | string | null): string | null {
  if (!value) return null;
  if (typeof value === 'string') return value;
  return value.toISOString().slice(0, 10);
}

/**
 * Kör 10-BRF-piloten (krav #14): READ-ONLY. Läser lokala Brf-rader, anropar
 * Bolagsverket (via en redan konstruerad klient), jämför - och returnerar
 * ENDAST en rapport. Anropar ALDRIG prisma.brf.update/create/delete. Ett
 * enskilt organisationsnummers fel (saknas lokalt, Bolagsverket-fel) stoppar
 * INTE resten av körningen - varje rad hanteras isolerat, precis som
 * document-discovery redan gör per-provider.
 */
export async function runBolagsverketPilot(
  db: PilotBrfReader,
  client: Pick<BolagsverketClientService, 'getOrganisation'>,
  organisationNumbers: string[],
  environment: string,
): Promise<PilotReport> {
  const rows: PilotReportRow[] = [];

  for (const rawOrgNumber of organisationNumbers) {
    const organisationNumber = normalizeOrgNumberDigits(rawOrgNumber);
    const local = await db.brf.findUnique({
      where: { organisationNumber: rawOrgNumber },
    });

    if (!local) {
      rows.push({
        organisationNumber: rawOrgNumber,
        brfName: null,
        outcome: 'NO_LOCAL_MATCH',
        errorReason: `Ingen lokal Brf med organisationsnummer ${rawOrgNumber} hittades.`,
        documentCandidateCount: 0,
      });
      continue;
    }

    try {
      const remote = await client.getOrganisation(organisationNumber);
      const comparison = compareBrfWithBolagsverket(
        { ...local, registeredAt: toIsoDateOrNull(local.registeredAt) },
        remote,
      );
      rows.push({
        organisationNumber: rawOrgNumber,
        brfName: local.name,
        outcome: 'COMPARED',
        comparison,
        // Dokumentlista-providern är en medveten stub i BRF-004D (se
        // bolagsverket-document-list.provider.ts) - alltid 0 tills en
        // riktig endpoint bekräftats i BRF-004D-B.
        documentCandidateCount: 0,
      });
    } catch (err) {
      const message =
        err instanceof BolagsverketApiError
          ? `${err.reason}: ${err.message}`
          : err instanceof Error
            ? err.message
            : String(err);
      rows.push({
        organisationNumber: rawOrgNumber,
        brfName: local.name,
        outcome: 'BOLAGSVERKET_ERROR',
        errorReason: message,
        documentCandidateCount: 0,
      });
    }
  }

  return { runAt: new Date().toISOString(), environment, rows };
}

/** Formaterar rapporten som en enkel Markdown-tabell (krav #14). */
export function formatPilotReportAsMarkdown(report: PilotReport): string {
  const header =
    '| BRF | Org.nr | Bolagsverket-träff | Match | Skillnader | Dokumentmetadata |\n' +
    '| --- | ------ | ------------------- | ----- | ---------- | ---------------- |';
  const lines = report.rows.map((row) => {
    const brf = row.brfName ?? '(ingen lokal BRF)';
    if (row.outcome === 'NO_LOCAL_MATCH') {
      return `| ${brf} | ${row.organisationNumber} | – | – | ${row.errorReason} | – |`;
    }
    if (row.outcome === 'BOLAGSVERKET_ERROR') {
      return `| ${brf} | ${row.organisationNumber} | Nej | – | ${row.errorReason} | – |`;
    }
    const comparison = row.comparison!;
    if (comparison.identityConflict) {
      return `| ${brf} | ${row.organisationNumber} | Ja | ⚠ IDENTITETSKONFLIKT | Org.nr i svaret matchar inte lokal BRF | – |`;
    }
    const same = comparison.fields.filter((f) => f.status === 'SAME').length;
    const different = comparison.fields.filter(
      (f) => f.status === 'DIFFERENT',
    ).length;
    const localOnly = comparison.fields.filter(
      (f) => f.status === 'LOCAL_ONLY',
    ).length;
    const remoteOnly = comparison.fields.filter(
      (f) => f.status === 'REMOTE_ONLY',
    ).length;
    return `| ${brf} | ${row.organisationNumber} | Ja | ${same} lika, ${different} olika | ${different} skiljer sig, ${localOnly} saknas hos Bolagsverket, ${remoteOnly} saknas lokalt | ${row.documentCandidateCount} |`;
  });
  return [header, ...lines].join('\n');
}
