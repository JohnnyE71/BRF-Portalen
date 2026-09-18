import 'dotenv/config';

import { loadLantmaterietConfig } from '../../lantmateriet/config/lantmateriet-config';
import {
  DALEN_ADDRESS_FROM_DB,
  DALEN_ORGNR,
  KNOWN_FACIT,
  runDalenAddressCompletenessProbe,
} from './dalen-address-completeness-probe';

/**
 * Capability-test (2026-09-09) - varför visar Dalen nr 26:s redan
 * verifierade fysiska identitet bara Växthusgatan 20 B, inte 20 A?
 *
 * Tunn wrapper (BRF-084A) - all logik i `dalen-address-completeness-probe.ts`.
 * READ-ONLY: ingen databasskrivning, ingen ändring av resolver/persistens.
 *
 * Körs (efter `npm run build`, med dev-backend stoppad enligt BRF-094):
 *   node dist/src/physical-address/pilot/dalen-address-completeness-probe.pilot.cli.js
 */
async function main(): Promise<void> {
  console.log(
    '=== Capability-test: Dalen nr 26 - adresskomplethet (20 A + 20 B) ===\n',
  );
  console.log('--- DEL 0: sökingång (ENDAST organisationsnumret) ---');
  console.log(`Organisationsnummer: ${DALEN_ORGNR}`);
  console.log(
    `Adress hämtad ur databasen via WHERE organisation_number = '${DALEN_ORGNR}' (Bolagsverket-snapshot, eftersom Brf.correspondence* är tomt för denna förening): "${DALEN_ADDRESS_FROM_DB.street}, ${DALEN_ADDRESS_FROM_DB.postalCode} ${DALEN_ADDRESS_FROM_DB.postalCity}"`,
  );
  console.log(
    `(Facit - används ENDAST för jämförelse, aldrig som sökparameter: fastighet="${KNOWN_FACIT.fastighet}", registerenhet=${KNOWN_FACIT.registerenhetObjektidentitet}, adresser=[${KNOWN_FACIT.addresses.join(' | ')}])`,
  );

  const config = loadLantmaterietConfig();
  if (!config) {
    console.error(
      '\nSTOPP: Lantmäteriet-konfigurationen är ofullständig. Ingen extern request gjordes.',
    );
    process.exitCode = 1;
    return;
  }
  if (
    process.env.LANTMATERIET_PHYSICAL_ADDRESS_LOOKUP_ENABLED?.trim().toLowerCase() !==
    'true'
  ) {
    console.error(
      '\nSTOPP: LANTMATERIET_PHYSICAL_ADDRESS_LOOKUP_ENABLED är inte "true". Ingen extern request gjordes.',
    );
    process.exitCode = 1;
    return;
  }

  try {
    const report = await runDalenAddressCompletenessProbe(config);

    console.log(
      '\n--- STEG 1: exakt samma fritextsökning produktionskoden redan gör ---',
    );
    console.log(
      `query="${report.step1_exactSearch.query}" -> ${report.step1_exactSearch.hits} träff(ar)`,
    );
    for (const m of report.step1_exactSearch.matches)
      console.log(`  "${m.adress}" (${m.objektidentitet})`);

    console.log(
      '\n--- STEG 2: bredare fritextsökning (diagnostisk, utan husnummer) ---',
    );
    console.log(
      `query="${report.step2_broadSearch.query}" -> ${report.step2_broadSearch.hits} träff(ar)`,
    );
    for (const m of report.step2_broadSearch.matches)
      console.log(`  "${m.adress}" (${m.objektidentitet})`);

    console.log('\n--- STEG 3: fullständigt adressobjekt för 20 B ---');
    if (report.step3_addressDetail) {
      console.log(
        `objektidentitet=${report.step3_addressDetail.objektidentitet}`,
      );
      console.log(
        `registerenhetsreferens=${report.step3_addressDetail.registerenhetsreferensId ?? '<saknas>'}`,
      );
      console.log(
        `matchar facit-registerenhet: ${report.step3_addressDetail.matchesFacitRegisterenhet}`,
      );
    } else {
      console.log(
        '20 B hittades inte i STEG 1 - kunde inte hämta fullständigt adressobjekt.',
      );
    }

    console.log(
      '\n--- STEG 4: GET /registerenhet/{id} (tidigare medvetet oimplementerad) ---',
    );
    console.log(
      `attempted=${report.step4_registerenhetEndpoint.attempted}, outcome=${report.step4_registerenhetEndpoint.outcome}`,
    );
    console.log(
      `addressCountReturned=${report.step4_registerenhetEndpoint.addressCountReturned ?? '<n/a>'}`,
    );
    for (const a of report.step4_registerenhetEndpoint.addressLabelsReturned)
      console.log(`  ${a}`);
    console.log(`note: ${report.step4_registerenhetEndpoint.note}`);

    console.log(
      '\n--- STEG 5: 20 A - hittad? samma registerenhet som 20 B? ---',
    );
    console.log(JSON.stringify(report.step5_siblingDetail, null, 2));

    console.log(
      '\n--- STEG 6: byggnader för registerenheten (redan implementerad ByggnadClient.findByRegisterenhet) ---',
    );
    console.log(
      JSON.stringify(report.step6_buildingsForRegisterenhet, null, 2),
    );

    console.log('\n--- SLUTSATS ---');
    for (const c of report.conclusion) console.log(`- ${c}`);

    console.log(
      '\nDB-writes: 0 (denna probe har ingen Prisma-/databasanslutning). Ingen resolver-/persistenskod ändrad.',
    );
  } catch (err) {
    console.error('\nRESULTAT: STOP (oväntat fel)');
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}

void main();
