import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  classifyCollectiveStatus,
  classifyDocumentOpportunity,
  classifyFeeStatus,
  classifySupplier,
  classifyTechnology,
  computeIdentityConfidence,
  extractExplicitSpeed,
  IdentityConfidenceAudit,
} from '../broker-source-audit-logic';

/**
 * BRF-098: READ-ONLY rapportgenerator för källaudit-resultatet. 0 DB-writes,
 * 0 externa anrop (all datainsamling gjordes manuellt/semi-automatiskt via
 * Claudes egna WebSearch/WebFetch-verktyg under sprintens live-granskning,
 * INTE av detta script). Detta CLI gör ENDAST: ta redan insamlade,
 * dokumenterade fynd (hårdkodade nedan, en-till-en mot vad som faktiskt
 * observerades och citerades i Slutrapporten/DOKUMENTATION.md) och köra dem
 * genom den redan separat testade, rena klassificeringslogiken i
 * `broker-source-audit-logic.ts` (BRF-084A-mönstret) - detta gör
 * klassificeringen REPRODUCERBAR: samma indata ger alltid samma utdata,
 * verifierbart oberoende av denna körning.
 *
 * Körs via: node dist/src/document-discovery/pilot/broker-source-audit.pilot.cli.js
 * (samma stop->build->run->restart-väg som BRF-097s audit-CLI, BRF-INFRA-001).
 */

type SourceId =
  | 'BOOLI'
  | 'SVENSK_FASTIGHETSFORMEDLING'
  | 'BJURFORS'
  | 'LANSFORSAKRINGAR_FASTIGHETSFORMEDLING'
  | 'ERIK_OLSSON'
  | 'HUSMANHAGBERG'
  | 'FASTIGHETSBYRAN'
  | 'MAKLARHUSET'
  | 'NOTAR'
  | 'SKANDIAMAKLARNA';

interface RobotsFinding {
  status:
    | 'ACCESSIBLE'
    | 'ROBOTS_BLOCKED'
    | 'LOGIN_REQUIRED'
    | 'CAPTCHA_BLOCKED'
    | 'NOT_TESTED';
  note: string;
}

interface TelecomFindingInput {
  brfNameOrAddress: string;
  sourceUrl: string;
  identitySignals: {
    organisationNumberMatch: boolean;
    exactBrfNameMatch: boolean;
    addressMatch: boolean;
    municipalityMatch: boolean;
    organisationNumberConflict: boolean;
  };
  supplierText: string | null;
  technologyText: string | null;
  collectiveSignals: {
    statedIncludedInFee: boolean;
    statedIndividualContract: boolean;
    statedOptional: boolean;
  };
  feeSignals: {
    includedInFee: boolean;
    mandatorySurchargeAmountSek: number | null;
    optionalCost: boolean;
  };
  speedText: string | null;
  evidenceText: string;
}

interface DocumentOpportunityInput {
  brfNameOrAddress: string;
  sourceUrl: string;
  fiscalYear: number | null;
  identityConfidence: IdentityConfidenceAudit;
}

// ---------------------------------------------------------------------------
// DEL 9/56: robots.txt-status, live-kontrollerad under sprinten (WebFetch mot
// robots.txt direkt, se Slutrapporten för fullständig citering per källa).
// ---------------------------------------------------------------------------
const ROBOTS_FINDINGS: Record<SourceId, RobotsFinding> = {
  BOOLI: {
    status: 'ACCESSIBLE',
    note: '/bostadsrattsforening/ och /bostad/ ej disallowed. Ekonomi/dokument bakom applikationsnivå-LOGIN (ej robots.txt).',
  },
  SVENSK_FASTIGHETSFORMEDLING: {
    status: 'ACCESSIBLE',
    note: '/bostadsratt/ ej disallowed. /resurs/dokument/ ÄR disallowed - PDF-dokument kan vara opåverkbara beroende på var de faktiskt hostas.',
  },
  BJURFORS: {
    status: 'ACCESSIBLE',
    note: 'Listningssidor ej disallowed, men /contentassets/*.pdf ÄR explicit disallowed - samma mönster som redan känt för hsb.se (BRF-071).',
  },
  LANSFORSAKRINGAR_FASTIGHETSFORMEDLING: {
    status: 'ACCESSIBLE',
    note: 'Fullt öppen, inga listnings-/dokumentrestriktioner.',
  },
  ERIK_OLSSON: {
    status: 'ACCESSIBLE',
    note: 'Fullt öppen för listningar/dokument, endast /dashboard/, /api/, /password, /beta blockerat.',
  },
  HUSMANHAGBERG: { status: 'ACCESSIBLE', note: '"Allow: /" - helt öppen.' },
  FASTIGHETSBYRAN: {
    status: 'ACCESSIBLE',
    note: 'robots.txt ej explicit blockerande, men sidan omdirigerar till .com och renderas via JavaScript - INGET innehåll läsbart utan en riktig webbläsare (headless browser krävs, inte tillgängligt i denna audit). Klassificerad NOT_SUITABLE_FOR_AUTOMATION separat av teknisk komplexitet, inte robots.',
  },
  MAKLARHUSET: {
    status: 'NOT_TESTED',
    note: 'robots.txt ej explicit kontrollerad denna sprint - sökindexerat innehåll bekräftat existera.',
  },
  NOTAR: {
    status: 'NOT_TESTED',
    note: 'robots.txt ej explicit kontrollerad denna sprint - sökindexerat innehåll bekräftat existera.',
  },
  SKANDIAMAKLARNA: {
    status: 'NOT_TESTED',
    note: 'robots.txt ej explicit kontrollerad denna sprint - sökindexerat innehåll bekräftat existera.',
  },
};

// ---------------------------------------------------------------------------
// Verkliga telecom-fynd, live-verifierade citat från sprintens WebSearch/
// WebFetch-granskning (se Slutrapporten för fullständig källista).
// ---------------------------------------------------------------------------
const TELECOM_FINDINGS: Record<SourceId, TelecomFindingInput[]> = {
  SVENSK_FASTIGHETSFORMEDLING: [
    {
      brfNameOrAddress: 'Brf Stenbiten 7, Batterigatan 7A, Göteborg',
      sourceUrl:
        'https://www.svenskfast.se/bostadsratt/vastra-gotaland/goteborg/goteborg/ostra-centrum/gamlestaden/batterigatan-7a/421801/',
      identitySignals: {
        organisationNumberMatch: false,
        exactBrfNameMatch: true,
        addressMatch: true,
        municipalityMatch: true,
        organisationNumberConflict: false,
      },
      supplierText: 'Bahnhof',
      technologyText: 'fiber',
      collectiveSignals: {
        statedIncludedInFee: true,
        statedIndividualContract: false,
        statedOptional: false,
      },
      feeSignals: {
        includedInFee: true,
        mandatorySurchargeAmountSek: null,
        optionalCost: false,
      },
      speedText: null,
      evidenceText:
        'Föreningen har tecknat gruppavtal för bredband via fiber med Bahnhof (ingår i avgiften). Det går att köpa kabel-tv genom Bahnhof för den som önskar, annars får man lösa TV med andra digitala tjänster.',
    },
    {
      brfNameOrAddress: 'Morängatan 8, Göteborg (Strömmensberg)',
      sourceUrl:
        'https://www.svenskfast.se/bostadsratt/vastra-gotaland/goteborg/goteborg/ostra-centrum/strommensberg/morangatan-8/454931/',
      identitySignals: {
        organisationNumberMatch: false,
        exactBrfNameMatch: false,
        addressMatch: true,
        municipalityMatch: true,
        organisationNumberConflict: false,
      },
      supplierText: 'ComHem',
      technologyText: 'fiber',
      collectiveSignals: {
        statedIncludedInFee: false,
        statedIndividualContract: false,
        statedOptional: false,
      },
      feeSignals: {
        includedInFee: false,
        mandatorySurchargeAmountSek: 85,
        optionalCost: false,
      },
      speedText: null,
      evidenceText:
        'Broadband via ComHem eller Bredbandsbolaget via fiber, gruppavtal med obligatoriskt tillägg 85 kr/mån.',
    },
    {
      brfNameOrAddress: 'Gustavsplatsen 1E, Göteborg (Bagaregården)',
      sourceUrl:
        'https://www.svenskfast.se/bostadsratt/vastra-gotaland/goteborg/goteborg/ostra-centrum/bagaregarden/gustavsplatsen-1e/321757/',
      identitySignals: {
        organisationNumberMatch: false,
        exactBrfNameMatch: false,
        addressMatch: true,
        municipalityMatch: true,
        organisationNumberConflict: false,
      },
      supplierText: 'Telia',
      technologyText: 'fiber',
      collectiveSignals: {
        statedIncludedInFee: false,
        statedIndividualContract: false,
        statedOptional: false,
      },
      feeSignals: {
        includedInFee: false,
        mandatorySurchargeAmountSek: 212,
        optionalCost: false,
      },
      speedText: '100/100 Mbit/s',
      evidenceText:
        'Obligatoriskt tillägg 212 kr/mån för bredband, TV och telefoni med fiberbredband 100/100 Mbit/s från Telia.',
    },
  ],
  BJURFORS: [
    {
      brfNameOrAddress: 'Marklandsgatan 67, Göteborg (Högsbo)',
      sourceUrl:
        'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/goteborg/hogsbo/marklandsgatan-672/',
      identitySignals: {
        organisationNumberMatch: false,
        exactBrfNameMatch: false,
        addressMatch: true,
        municipalityMatch: true,
        organisationNumberConflict: false,
      },
      supplierText: null,
      technologyText: null,
      collectiveSignals: {
        statedIncludedInFee: true,
        statedIndividualContract: false,
        statedOptional: false,
      },
      feeSignals: {
        includedInFee: true,
        mandatorySurchargeAmountSek: null,
        optionalCost: false,
      },
      speedText: '500/500',
      evidenceText:
        'Vatten, digital-TV, bredband (500/500) och IP-telefoni ingår i avgiften.',
    },
    {
      brfNameOrAddress: 'Brunnehagen 39, Göteborg (Tuve)',
      sourceUrl:
        'https://www.bjurfors.se/sv/tillsalu/vastra-gotaland/goteborg/tuve/brunnehagen-39/',
      identitySignals: {
        organisationNumberMatch: false,
        exactBrfNameMatch: false,
        addressMatch: true,
        municipalityMatch: true,
        organisationNumberConflict: false,
      },
      supplierText: 'Telenor',
      technologyText: 'fiber',
      collectiveSignals: {
        statedIncludedInFee: true,
        statedIndividualContract: false,
        statedOptional: false,
      },
      feeSignals: {
        includedInFee: true,
        mandatorySurchargeAmountSek: null,
        optionalCost: false,
      },
      speedText: '250/250',
      evidenceText:
        'Gruppavtal med Telenor för TV och fiberbredband, kabel-TV och 250/250 Mbit bredband ingår i avgiften.',
    },
  ],
  LANSFORSAKRINGAR_FASTIGHETSFORMEDLING: [
    {
      brfNameOrAddress: 'Anna Branzells Gata 10, Göteborg',
      sourceUrl:
        'https://www.lansfast.se/hitta/bostadsratt/vastra-gotaland/goteborg/goteborg/anna-branzells-gata-10/cmbolgh5263ljjdkbgg1hi1/',
      identitySignals: {
        organisationNumberMatch: false,
        exactBrfNameMatch: false,
        addressMatch: true,
        municipalityMatch: true,
        organisationNumberConflict: false,
      },
      supplierText: 'Telenor',
      technologyText: null,
      collectiveSignals: {
        statedIncludedInFee: true,
        statedIndividualContract: false,
        statedOptional: false,
      },
      feeSignals: {
        includedInFee: true,
        mandatorySurchargeAmountSek: null,
        optionalCost: false,
      },
      speedText: '250/100',
      evidenceText:
        'Gruppavtal med Telenor där TV (grundutbud), Internet och IP-Telefoni ingår i avgiften, 250/100 Mbit/s per lägenhet.',
    },
  ],
  ERIK_OLSSON: [
    {
      brfNameOrAddress: 'Volrat Thamsgatan 7B, Göteborg',
      sourceUrl:
        'https://www.erikolsson.se/bostader-till-salu/OBJ31253_1772396133',
      identitySignals: {
        organisationNumberMatch: false,
        exactBrfNameMatch: false,
        addressMatch: true,
        municipalityMatch: true,
        organisationNumberConflict: false,
      },
      supplierText: 'Bredbandsbolaget',
      technologyText: 'fiber',
      collectiveSignals: {
        statedIncludedInFee: false,
        statedIndividualContract: false,
        statedOptional: false,
      },
      feeSignals: {
        includedInFee: false,
        mandatorySurchargeAmountSek: 200,
        optionalCost: false,
      },
      speedText: null,
      evidenceText:
        'Bredband via fiber genom föreningens gruppavtal med Bredbandsbolaget kostar 200 kr/mån.',
    },
  ],
  HUSMANHAGBERG: [
    {
      brfNameOrAddress:
        'Stationsvägen 34A, Stuvsta (referensexempel, ej Göteborgsregionen)',
      sourceUrl:
        'https://www.husmanhagberg.se/objekt/stationsvagen-34a-centrala-stuvsta/',
      identitySignals: {
        organisationNumberMatch: false,
        exactBrfNameMatch: false,
        addressMatch: true,
        municipalityMatch: false,
        organisationNumberConflict: false,
      },
      supplierText: 'Tele2',
      technologyText: null,
      collectiveSignals: {
        statedIncludedInFee: true,
        statedIndividualContract: false,
        statedOptional: false,
      },
      feeSignals: {
        includedInFee: false,
        mandatorySurchargeAmountSek: 329,
        optionalCost: false,
      },
      speedText: null,
      evidenceText:
        'Gruppavtal med Tele2 för telefoni, bredband och TV-kanaler i HD-kvalitet, 329 kr/mån per medlem.',
    },
  ],
  NOTAR: [
    {
      brfNameOrAddress:
        'Upplandsgatan 30, Vasastan (referensexempel, ej Göteborgsregionen)',
      sourceUrl: 'https://www.notar.se/kopa-bostad/objekt/54GJR9UVHDE604SG',
      identitySignals: {
        organisationNumberMatch: false,
        exactBrfNameMatch: false,
        addressMatch: true,
        municipalityMatch: false,
        organisationNumberConflict: false,
      },
      supplierText: 'Telenor',
      technologyText: 'fiber',
      collectiveSignals: {
        statedIncludedInFee: false,
        statedIndividualContract: false,
        statedOptional: false,
      },
      feeSignals: {
        includedInFee: false,
        mandatorySurchargeAmountSek: 222,
        optionalCost: false,
      },
      speedText: null,
      evidenceText:
        'Gruppavtal för TV och internet via fiber från Telenor, obligatorisk avgift 222 kr/mån.',
    },
  ],
  SKANDIAMAKLARNA: [
    {
      brfNameOrAddress:
        'Fatburs kvarngata 1, Stockholm (referensexempel, ej Göteborgsregionen)',
      sourceUrl:
        'https://www.skandiamaklarna.se/hitta-hem/bostadsratt/stockholm/sodermalm/86780476/',
      identitySignals: {
        organisationNumberMatch: false,
        exactBrfNameMatch: false,
        addressMatch: true,
        municipalityMatch: false,
        organisationNumberConflict: false,
      },
      supplierText: 'ComHem',
      technologyText: null,
      collectiveSignals: {
        statedIncludedInFee: true,
        statedIndividualContract: false,
        statedOptional: false,
      },
      feeSignals: {
        includedInFee: true,
        mandatorySurchargeAmountSek: null,
        optionalCost: false,
      },
      speedText: null,
      evidenceText:
        'Gruppavtal med ComHem som inkluderar bredband och IP-telefoniabonnemang i lägenhetsavgiften.',
    },
  ],
  MAKLARHUSET: [
    {
      brfNameOrAddress:
        'Bergslagsvägen 40a, Finspång (referensexempel, ej Göteborgsregionen)',
      sourceUrl:
        'https://www.maklarhuset.se/bostad/sverige/ostergotland/finspang/bergslagsvagen/660563',
      identitySignals: {
        organisationNumberMatch: false,
        exactBrfNameMatch: false,
        addressMatch: true,
        municipalityMatch: false,
        organisationNumberConflict: false,
      },
      supplierText: 'Telia',
      technologyText: null,
      collectiveSignals: {
        statedIncludedInFee: false,
        statedIndividualContract: false,
        statedOptional: false,
      },
      feeSignals: {
        includedInFee: false,
        mandatorySurchargeAmountSek: 205,
        optionalCost: false,
      },
      speedText: null,
      evidenceText:
        'Telia-gruppavtal för TV/bredband, 205 kr/mån som obligatorisk kostnad.',
    },
  ],
  BOOLI: [],
  FASTIGHETSBYRAN: [],
};

// ---------------------------------------------------------------------------
// Dokumentmöjligheter (årsredovisningslänkar), live-funna under granskningen.
// ---------------------------------------------------------------------------
const DOCUMENT_OPPORTUNITIES: Record<SourceId, DocumentOpportunityInput[]> = {
  SVENSK_FASTIGHETSFORMEDLING: [
    {
      brfNameOrAddress: 'Brf Stenbiten 7, Batterigatan 7A, Göteborg',
      sourceUrl:
        'https://www.svenskfast.se/bostadsratt/vastra-gotaland/goteborg/goteborg/ostra-centrum/gamlestaden/batterigatan-7a/421801/',
      fiscalYear: 2024,
      identityConfidence: 'IDENTITY_HIGH',
    },
  ],
  BOOLI: [
    {
      brfNameOrAddress: 'HSB BRF Furan 12, Göteborg',
      sourceUrl: 'https://www.booli.se/bostadsrattsforening/79491',
      fiscalYear: 2025,
      identityConfidence: 'IDENTITY_MEDIUM', // namn matchar, inget org.nr synligt på sidan
    },
    {
      brfNameOrAddress: 'HSB BRF Anneberg i Partille',
      sourceUrl: 'https://www.booli.se/bostadsrattsforening/43854',
      fiscalYear: 2025,
      identityConfidence: 'IDENTITY_MEDIUM',
    },
  ],
  BJURFORS: [],
  LANSFORSAKRINGAR_FASTIGHETSFORMEDLING: [],
  ERIK_OLSSON: [],
  HUSMANHAGBERG: [],
  FASTIGHETSBYRAN: [],
  MAKLARHUSET: [],
  NOTAR: [],
  SKANDIAMAKLARNA: [],
};

function printHeader(title: string) {
  console.log(`\n${'='.repeat(78)}\n${title}\n${'='.repeat(78)}`);
}

function main() {
  const currentYear = new Date().getFullYear();
  const outputDir =
    process.env.BRF098_OUTPUT_DIR ??
    path.join(process.cwd(), '..', 'BRF-098-output');
  fs.mkdirSync(outputDir, { recursive: true });

  console.log(
    '=== SPRINT BRF-098: BROKER & BOOLI SOURCE AUDIT (READ-ONLY) ===',
  );
  console.log('Körningstidpunkt:', new Date().toISOString());
  console.log(
    '0 DB-writes, 0 externa anrop från detta script (data insamlad manuellt under sprinten).',
  );

  printHeader('TELECOM FINDINGS (klassificerade)');
  const telecomOutput: Record<string, unknown[]> = {};
  let totalTelecomFindings = 0;
  let identityHighTelecom = 0;
  for (const [source, findings] of Object.entries(TELECOM_FINDINGS) as [
    SourceId,
    TelecomFindingInput[],
  ][]) {
    const classified = findings.map((f) => {
      const identity = computeIdentityConfidence(f.identitySignals);
      const supplier = f.supplierText ? classifySupplier(f.supplierText) : null;
      const technology = classifyTechnology(f.technologyText);
      const collective = classifyCollectiveStatus(f.collectiveSignals);
      const fee = classifyFeeStatus(f.feeSignals);
      const speed = extractExplicitSpeed(f.speedText);
      if (identity === 'IDENTITY_HIGH') identityHighTelecom += 1;
      totalTelecomFindings += 1;
      return {
        brfNameOrAddress: f.brfNameOrAddress,
        sourceUrl: f.sourceUrl,
        identityConfidence: identity,
        supplier,
        technology,
        collectiveStatus: collective,
        feeStatus: fee,
        speed,
        evidenceText: f.evidenceText,
      };
    });
    telecomOutput[source] = classified;
    if (findings.length > 0) {
      console.log(`${source}: ${findings.length} telecom-fynd`);
      for (const c of classified) {
        console.log(
          `  - ${c.brfNameOrAddress} | identity=${c.identityConfidence} | supplier=${(c.supplier as { supplier: string } | null)?.supplier ?? 'N/A'} | tech=${c.technology} | collective=${c.collectiveStatus} | fee=${c.feeStatus} | speed=${JSON.stringify(c.speed)}`,
        );
      }
    }
  }
  console.log(`\nTOTAL_TELECOM_FINDINGS: ${totalTelecomFindings}`);
  console.log(`IDENTITY_HIGH_TELECOM_FINDINGS: ${identityHighTelecom}`);

  printHeader(
    'DOCUMENT OPPORTUNITIES (klassificerade mot BRF-097s sexårspolicy)',
  );
  const documentOutput: Record<string, unknown[]> = {};
  for (const [source, opps] of Object.entries(DOCUMENT_OPPORTUNITIES) as [
    SourceId,
    DocumentOpportunityInput[],
  ][]) {
    const classified = opps.map((o) => ({
      ...o,
      outcome: classifyDocumentOpportunity({
        fiscalYear: o.fiscalYear,
        currentYear,
        identityConfidence: o.identityConfidence,
        alreadyImportedFileHashMatch: false,
        existingCandidateUrlMatch: false,
      }),
    }));
    documentOutput[source] = classified;
    if (opps.length > 0) {
      console.log(`${source}:`);
      for (const c of classified) {
        console.log(
          `  - ${c.brfNameOrAddress} | fiscalYear=${c.fiscalYear} | identity=${c.identityConfidence} | outcome=${c.outcome}`,
        );
      }
    }
  }

  printHeader('ROBOTS/ACCESS STATUS');
  for (const [source, r] of Object.entries(ROBOTS_FINDINGS)) {
    console.log(`${source}: ${r.status} - ${r.note}`);
  }

  fs.writeFileSync(
    path.join(outputDir, 'telecom-findings.json'),
    JSON.stringify(telecomOutput, null, 2),
  );
  fs.writeFileSync(
    path.join(outputDir, 'document-opportunities.json'),
    JSON.stringify(documentOutput, null, 2),
  );
  fs.writeFileSync(
    path.join(outputDir, 'robots-access-status.json'),
    JSON.stringify(ROBOTS_FINDINGS, null, 2),
  );

  console.log('\n=== BRF-098 AUDIT-RAPPORT SKRIVEN TILL ===', outputDir);
}

try {
  main();
} catch (err) {
  console.error('BRF-098 audit misslyckades:', err);
  process.exit(1);
}
