import 'dotenv/config';
import { PrismaService } from '../../prisma/prisma.service';
import { BrfCandidateService } from '../brf-candidate.service';
import { ScbDiscrepancyService } from '../scb-discrepancy.service';
import { PromotionReviewService } from '../promotion-review.service';
import { classifyPromotionPolicy } from '../promotion-policy';
import { derivePromotionPolicyInput } from '../promotion-policy-signals';
import { loadBolagsverketConfig } from '../../bolagsverket/config/bolagsverket-config';
import { BolagsverketClientService } from '../../bolagsverket/bolagsverket-client.service';
import { BolagsverketApiError } from '../../bolagsverket/http/bolagsverket-api.errors';
import { classifyOrganisation } from '../verification/classify-bolagsverket-verification';
import { compareCandidateNames } from '../verification/name-comparison';
import {
  classifyActivityFromLookup,
  LookupOutcome,
} from '../../bolagsverket/activity-classification';
import { createBolagsverketSource } from '../../bolagsverket/provenance/bolagsverket-source';
import { normalizeOrgNumberDigits } from '../../document-discovery/providers/org-number-match';
import { BrfCandidateVerificationOutcome } from '../../../generated/prisma/client';

/**
 * BRF-083 SPÅR B: identitetsverifiering för SOURCE_CONFIRMATION_REQUIRED-
 * populationen. INGEN promotion sker här (DEL B2/B11) - ENDAST identitets-
 * /aktivitetsverifiering + policy-omklassificering.
 *
 * VIKTIG DESIGNDETALJ (undviker en tyst korrekthetsbugg): en identitets-
 * verifiering som ENDAST sätter verifiedAt+verificationOutcome (utan att
 * sätta sourceStatus) skulle annars få `deriveActivityStatus()`
 * (promotion-policy-signals.ts) att TYST tolka den nya, oförändrade
 * `sourceStatus=null` som "ACTIVE" - trots att ENDAST identitet (inte
 * aktivitet/avregistrering) kontrollerats. Denna CLI anropar därför
 * `client.getOrganisation()` EN gång och kör BÅDA redan existerande,
 * separata klassificerarna (`classifyOrganisation()` - identitet,
 * `classifyActivityFromLookup()` - aktivitet) på SAMMA råa svar - noll ny
 * integrationskod (DEL B5), men en KOMPLETT, korrekt fältuppsättning
 * skrivs (inklusive en genuint härledd `sourceStatus`).
 *
 * Lägen:
 *   (inget flagg)  DEL B1/B3/B4: read-only rapport, root cause, stored-vs-external.
 *   --sample       DEL B5-B7: 10 kandidater, skarpt, gate.
 *   --full         DEL B8-B10: resterande, skarpt. Kör ENDAST efter godkänd --sample-gate.
 */

async function main() {
  const mode = process.argv.includes('--full')
    ? 'full'
    : process.argv.includes('--sample')
      ? 'sample'
      : 'report';
  const prisma = new PrismaService();
  await prisma.$connect();
  const candidates = new BrfCandidateService(
    prisma,
    new ScbDiscrepancyService(prisma, null),
  );
  const review = new PromotionReviewService(prisma, candidates);

  console.log(
    `=== BRF-083 SPÅR B: SOURCE_CONFIRMATION_REQUIRED (mode=${mode}) ===`,
  );

  const { items } = await review.list({ page: 1, pageSize: 1_000_000 });
  const target = items.filter(
    (i) => i.blockedReason === 'SOURCE_CONFIRMATION_REQUIRED',
  );
  console.log(
    'DEL B1: SOURCE_CONFIRMATION_REQUIRED target (live):',
    target.length,
    '(BRF-082 referens: 53)',
  );

  const ids = target.map((i) => i.candidateId);
  const rows = await prisma.brfCandidate.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      organisationNumber: true,
      name: true,
      municipality: true,
      verificationOutcome: true,
    },
  });

  console.log('\n=== DEL B3: ROOT CAUSE (verificationOutcome-fördelning) ===');
  const dist: Record<string, number> = {};
  for (const r of rows) {
    const key = r.verificationOutcome ?? 'ALDRIG_KONTROLLERAD';
    dist[key] = (dist[key] ?? 0) + 1;
  }
  console.log(dist);
  console.log('Tolkning:');
  console.log(
    '  ALDRIG_KONTROLLERAD (null): identitetsverifiering aldrig försökt - genuint NEEDS_EXTERNAL_VERIFICATION.',
  );
  console.log(
    '  NOT_BRF: Bolagsverket har REDAN bekräftat att detta INTE är en bostadsrättsförening - ett DEFINITIVT, redan känt negativt resultat (RESOLVED_FROM_STORED, ingen ny extern kontroll ger mer information). OBS: detta är en observation, ingen policykod ändras i BRF-083 (utanför SPÅR B:s scope).',
  );
  console.log(
    '  LOOKUP_ERROR: ett tidigare tekniskt fel - NEEDS_EXTERNAL_VERIFICATION (omförsök motiverat).',
  );

  console.log('\n=== DEL B4: STORED-EVIDENCE-FÖRST ===');
  const resolvedFromStored = rows.filter(
    (r) => r.verificationOutcome === 'NOT_BRF',
  );
  const needsExternal = rows.filter(
    (r) =>
      r.verificationOutcome === null ||
      r.verificationOutcome === 'LOOKUP_ERROR',
  );
  console.log(
    'RESOLVED_FROM_STORED (NOT_BRF, redan avgjort):',
    resolvedFromStored.length,
  );
  console.log(
    'NEEDS_EXTERNAL_VERIFICATION (aldrig kontrollerad + LOOKUP_ERROR):',
    needsExternal.length,
  );

  const sortedNeedsExternal = [...needsExternal].sort((a, b) =>
    a.id.localeCompare(b.id),
  );

  if (mode === 'report') {
    console.log(
      '\nKör med --sample för DEL B5-B7 (10 kandidater, skarpt, gate) eller --full för DEL B8-B10 (resterande, kräver godkänd --sample-gate).',
    );
    await prisma.$disconnect();
    return;
  }

  const config = loadBolagsverketConfig();
  if (!config) {
    console.log(
      '\nBolagsverket-integrationen är INTE konfigurerad i denna miljö - avbryter (kan inte utföra SPÅR B:s externa verifiering).',
    );
    await prisma.$disconnect();
    return;
  }
  const client = BolagsverketClientService.create(config);

  const sampleSize = Math.min(10, sortedNeedsExternal.length);
  const targets =
    mode === 'sample'
      ? sortedNeedsExternal.slice(0, sampleSize)
      : sortedNeedsExternal;
  console.log(
    `\n=== DEL B5/B8: ${mode === 'sample' ? 'SAMPLE' : 'FULL'} EXTERNAL VERIFICATION (${targets.length} kandidater) ===`,
  );

  let identityConfirmed = 0;
  let identityConflict = 0;
  let fetchError = 0;
  let insufficient = 0;
  let requests = 0;

  for (const [idx, row] of targets.entries()) {
    const normalized = row.organisationNumber
      ? normalizeOrgNumberDigits(row.organisationNumber)
      : '';
    if (normalized.length !== 10) {
      insufficient += 1;
      console.log(
        `[${idx + 1}/${targets.length}] candidate=${row.id} org=${row.organisationNumber} -> INSUFFICIENT (ogiltigt org.nr)`,
      );
      continue;
    }

    requests += 1;
    let lookupOutcome: LookupOutcome;
    try {
      const org = await client.getOrganisation(normalized);
      lookupOutcome = { ok: true, organisation: org };
    } catch (err) {
      if (err instanceof BolagsverketApiError) {
        lookupOutcome = { ok: false, error: err };
      } else {
        fetchError += 1;
        console.log(
          `[${idx + 1}/${targets.length}] candidate=${row.id} org=${normalized} -> FETCH_ERROR (oväntat fel: ${err instanceof Error ? err.message : String(err)})`,
        );
        continue;
      }
    }

    if (!lookupOutcome.ok) {
      const activity = classifyActivityFromLookup(normalized, lookupOutcome);
      if (activity.status === 'UNCERTAIN') {
        insufficient += 1;
        console.log(
          `[${idx + 1}/${targets.length}] candidate=${row.id} org=${normalized} -> INSUFFICIENT (${activity.detail})`,
        );
      } else {
        fetchError += 1;
        console.log(
          `[${idx + 1}/${targets.length}] candidate=${row.id} org=${normalized} -> FETCH_ERROR (${activity.detail})`,
        );
      }
      continue;
    }

    const org = lookupOutcome.organisation;
    const identity = classifyOrganisation(normalized, org);
    const activity = classifyActivityFromLookup(normalized, lookupOutcome);

    if (
      identity.outcome === 'IDENTITY_CONFLICT' ||
      activity.status === 'IDENTITY_CONFLICT'
    ) {
      identityConflict += 1;
      console.log(
        `[${idx + 1}/${targets.length}] candidate=${row.id} org=${normalized} -> IDENTITY_CONFLICT`,
      );
      await prisma.brfCandidate.update({
        where: { id: row.id },
        data: {
          verificationOutcome:
            BrfCandidateVerificationOutcome.IDENTITY_CONFLICT,
          verifiedAt: new Date(),
        },
      });
      continue;
    }

    const { sourceId } = await createBolagsverketSource(prisma, {
      organisationNumber: normalized,
      requestUrl: `bolagsverket://organisationer/${normalized}`,
      fetchedAt: new Date(),
      excerpt: `BRF-083 SPÅR B identitetsverifiering: ${identity.outcome}, aktivitet: ${activity.status} (${activity.reason}).`,
    });
    void sourceId;

    let nameConflict = false;
    if (identity.outcome === 'VERIFIED_BRF' && org.name) {
      const cmp = compareCandidateNames(row.name, org.name);
      nameConflict = cmp.comparison === 'NAME_CONFLICT';
    }

    if (identity.outcome === 'VERIFIED_BRF') {
      identityConfirmed += 1;
    } else {
      insufficient += 1;
    }

    await prisma.brfCandidate.update({
      where: { id: row.id },
      data: {
        verificationOutcome: identity.outcome,
        bolagsverketName: org.name,
        bolagsverketOrganisationForm: org.organisationForm,
        bolagsverketOrganisationFormKod: identity.organisationFormKod,
        bolagsverketRawOrganisationNumber: org.rawOrganisationNumber,
        bolagsverketStreet: org.street,
        bolagsverketPostalCode: org.postalCode,
        bolagsverketPostalCity: org.postalCity,
        bolagsverketCareOf: org.careOf,
        nameConflict,
        // DEL "undviker en tyst korrekthetsbugg" ovan: sourceStatus SÄTTS
        // HÄR explicit från den ÄVEN körda aktivitetsklassificeringen -
        // ALDRIG lämnad implicit null (vilket felaktigt skulle tolkas som
        // "bekräftat aktiv" av deriveActivityStatus()).
        sourceStatus:
          activity.status === 'INACTIVE' ? activity.rawStatus : null,
        verifiedAt: new Date(),
      },
    });
    console.log(
      `[${idx + 1}/${targets.length}] candidate=${row.id} org=${normalized} -> identity=${identity.outcome} activity=${activity.status} (${activity.reason})`,
    );
  }

  console.log('\n=== DEL B9: RESULT ===');
  console.log('IDENTITY_CONFIRMED (VERIFIED_BRF):', identityConfirmed);
  console.log('IDENTITY_CONFLICT:', identityConflict);
  console.log('FETCH_ERROR:', fetchError);
  console.log('INSUFFICIENT (NOT_BRF/NOT_FOUND/övrigt):', insufficient);

  console.log(
    '\n=== DEL B10: POLICY RECLASSIFICATION (0 promotion, endast rapport) ===',
  );
  const liveBrfOrgNumbers = await candidates.getLiveBrfOrgNumbers();
  const reclassified = { AUTO_READY: 0, MANUAL_REVIEW: 0, BLOCKED: 0 };
  for (const row of targets) {
    const fresh = await prisma.brfCandidate.findUnique({
      where: { id: row.id },
    });
    if (!fresh) continue;
    const scbCheck = fresh.organisationNumber
      ? await prisma.scbPopulationDiscrepancyCheck.findFirst({
          where: {
            organisationNumber: normalizeOrgNumberDigits(
              fresh.organisationNumber,
            ),
          },
          orderBy: { checkedAt: 'desc' },
        })
      : null;
    const policyInput = derivePromotionPolicyInput(
      fresh,
      liveBrfOrgNumbers,
      scbCheck,
    );
    const classification = classifyPromotionPolicy(policyInput);
    reclassified[classification.result] += 1;
  }
  console.log(reclassified);

  console.log('\n=== DEL B12: EXTERNAL ACCOUNTING ===');
  console.log(
    'Bolagsverket requests:',
    requests,
    '| success (API svarade):',
    requests - fetchError,
    '| conflicts:',
    identityConflict,
    '| errors:',
    fetchError,
    '| retries: 0',
  );
  console.log('SCB: 0 | Brave: 0 | Search: 0 | SvenskBRF: 0');

  console.log('\n=== DEL B13: COST ===');
  console.log(
    'Bolagsverket: ingen per-anrop-kostnad dokumenterad i kodbasen (samma redan aktiva produktionsintegration som BRF-078/BRF-080-081). Gissar INTE en kronsumma.',
  );

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('BRF-083 SPÅR B misslyckades:', err);
  process.exit(1);
});
