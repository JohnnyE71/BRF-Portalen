import 'dotenv/config';

import { PrismaClient } from '../../../generated/prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { loadLantmaterietConfig } from '../../lantmateriet/config/lantmateriet-config';
import { LantmaterietAuthService } from '../../lantmateriet/auth/lantmateriet-auth.service';
import { LantmaterietHttpClient } from '../../lantmateriet/http/lantmateriet-http-client';
import { BelagenhetsadressClient } from '../../lantmateriet/belagenhetsadress/belagenhetsadress-client.service';
import { ByggnadClient } from '../../lantmateriet/byggnad/byggnad-client.service';
import { FastighetsindelningClient } from '../../lantmateriet/fastighetsindelning/fastighetsindelning-client.service';
import { BelagenhetsadressLantmaterietLookup } from '../lantmateriet-address-lookup';
import { LantmaterietPropertyChainLookup } from '../lantmateriet-property-lookup';
import {
  runValidationSuite,
  runRepeatedLookupDiagnostic,
  ValidationCase,
  ValidationResult,
} from './physical-identity-validation';

/**
 * BRF-117C - pilot: kör den generella fysiska identitetskedjan READ-ONLY mot
 * ett litet, kontrollerat urval av RIKTIGA, befintliga BRF:er (plus Dalen nr
 * 26 som regression). Tunn wrapper (BRF-084A) - all logik i
 * `physical-identity-validation.ts`.
 *
 * Körs (efter `npm run build`, med dev-backend stoppad enligt BRF-094):
 *   node dist/src/physical-address/pilot/physical-identity-validation.pilot.cli.js
 */
const CASES: ValidationCase[] = [
  {
    label: 'REGRESSION: Dalen nr 26 (VERIFIED, referens)',
    brfId: 'cmtbmcpo40005roohg685qtpi',
  },
  {
    label: 'A. Normal fysisk adress, samstämmiga källor',
    brfId: 'cmtbmcpiz0001roohsvx63jyh',
  }, // Björnskidan
  {
    label: 'B. Postbox (Box 31060, c/o Riksbyggen i båda källorna)',
    brfId: 'cmskwgk15000w70oh73iv1c01',
  }, // Flintgodset
  {
    label: 'C. c/o i lokalt fält, ren gatuadress i Bolagsverket-snapshot',
    brfId: 'cmskwgk1a000y70ohlx9urdhd',
  }, // Furan 12
  {
    label: 'D. Känd adresskonflikt (Toppsegelsgatan 11 vs 13)',
    brfId: 'cmtbxkson00osq8ohaw01vbyu',
  }, // Grankotten nr 2
  {
    label: 'E. Stor förening (1190 lgh) - kandidat för flera byggnader',
    brfId: 'cmskwgk5o002c70ohyr7eimym',
  }, // Masthugget
  {
    label: 'UNRESOLVED: ingen användbar adress i någon källa',
    brfId: 'cmtbxn5qg02x9q8ohztmij58l',
  }, // Södertull 1
];

function printResult(r: ValidationResult): void {
  console.log(`\n=== ${r.label} ===`);
  console.log(
    `BRF: ${r.brfName} (${r.organisationNumber ?? 'org.nr saknas'}), id=${r.brfId}`,
  );
  console.log(
    `Lokal adress: careOf=${r.localAddress?.careOf ?? '–'} street=${r.localAddress?.street ?? '–'}`,
  );
  console.log(
    `Bolagsverket-snapshot: careOf=${r.snapshotAddress?.careOf ?? '–'} street=${r.snapshotAddress?.street ?? '–'}`,
  );
  console.log(`Adressupplösning: ${r.addressStatus}`);
  if (r.addressConflicts.length)
    console.log(`  Konflikter: ${r.addressConflicts.join(' | ')}`);
  for (const n of r.addressNotes) console.log(`  not: ${n}`);
  console.log(`PhysicalIdentity: ${r.identity.status}`);
  if (r.identity.primaryAddress) {
    console.log(
      `  Adress: ${r.identity.primaryAddress.street} (lat=${r.identity.primaryAddress.latitude ?? '–'}, lng=${r.identity.primaryAddress.longitude ?? '–'})`,
    );
  }
  for (const p of r.identity.properties) {
    console.log(
      `  Fastighet: ${p.designation ?? p.objectId} (${p.municipality ?? '–'}) geometri=${p.geometry?.type ?? 'ingen'}`,
    );
  }
  for (const b of r.identity.buildings) {
    console.log(
      `  Byggnad: ${b.objectId} geometri=${b.geometry?.type ?? 'ingen'} centroid=${b.centroid ? `${b.centroid.lat.toFixed(5)},${b.centroid.lng.toFixed(5)}` : '–'}`,
    );
  }
  for (const n of r.identity.notes) console.log(`  identity-not: ${n}`);
}

async function main(): Promise<void> {
  console.log(
    '=== BRF-117C: Validering av fysisk identitet på varierade BRF-fall ===',
  );

  const config = loadLantmaterietConfig();
  if (!config) {
    console.error('\nSTOPP: Lantmäteriet-konfigurationen är ofullständig.');
    process.exitCode = 1;
    return;
  }
  if (
    process.env.LANTMATERIET_PHYSICAL_ADDRESS_LOOKUP_ENABLED?.trim().toLowerCase() !==
    'true'
  ) {
    console.error(
      '\nSTOPP: LANTMATERIET_PHYSICAL_ADDRESS_LOOKUP_ENABLED är inte "true".',
    );
    process.exitCode = 1;
    return;
  }

  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
  const auth = new LantmaterietAuthService(config);
  const http = new LantmaterietHttpClient(config, auth);
  const belagenhetsadress = new BelagenhetsadressClient(config, http);
  const byggnad = new ByggnadClient(config, http);
  const fastighetsindelning = new FastighetsindelningClient(config, http);
  const addressLookup = BelagenhetsadressLantmaterietLookup.fromConfig(
    belagenhetsadress,
    config,
  );
  const propertyLookup = new LantmaterietPropertyChainLookup(
    belagenhetsadress,
    byggnad,
    fastighetsindelning,
    [config.consumerKey, config.consumerSecret],
  );

  try {
    await prisma.$connect();
    const results = await runValidationSuite(
      prisma,
      addressLookup,
      propertyLookup,
      CASES,
    );
    for (const r of results) printResult(r);

    console.log(
      '\n\n=== DEL 12: Lantmäteriet-flakighetsdiagnostik (Dalen, 3 identiska anrop i rad) ===',
    );
    const dalenAddress = {
      streetName: 'Växthusgatan',
      houseNumber: '20',
      houseNumberSuffix: 'B',
      postalCode: '43160',
      postalCity: 'Mölndal',
      comparisonKey: 'växthusgatan|20|b|43160|mölndal',
      display: 'Växthusgatan 20 B, 431 60 Mölndal',
    };
    const observations = await runRepeatedLookupDiagnostic(
      addressLookup,
      dalenAddress,
      3,
    );
    for (const o of observations) {
      console.log(
        `  anrop ${o.attempt}: ${o.outcomeKind} (exakta träffar=${o.exactMatchCount}, fel=${o.errorReason ?? '–'}, ${o.elapsedMs}ms)`,
      );
    }

    console.log(
      '\nDB-writes: 0 (endast läsande Brf/BolagsverketOrganisation-frågor).',
    );
    console.log('RESULTAT: KLART');
  } finally {
    await prisma.$disconnect();
  }
}

void main();
