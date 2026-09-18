import 'dotenv/config';

import { loadLantmaterietConfig } from '../../lantmateriet/config/lantmateriet-config';
import {
  DALEN_KNOWN_ADDRESS,
  runDalenPhysicalIdentityProbe,
} from './dalen-physical-identity-probe';

/**
 * BRF-117B - pilot: löser Dalen nr 26:s fysiska identitet mot riktiga
 * Lantmäteriet-tjänster. Tunn wrapper (BRF-084A) - all logik ligger i
 * `dalen-physical-identity-probe.ts`.
 *
 * Körs (efter `npm run build`, med dev-backend stoppad enligt BRF-094):
 *   node dist/src/physical-address/pilot/dalen-physical-identity-probe.pilot.cli.js
 *
 * Kräver LANTMATERIET_PHYSICAL_ADDRESS_LOOKUP_ENABLED=true i miljön (annars
 * avbryts körningen utan externa anrop, precis som produktionskoden).
 */
async function main(): Promise<void> {
  console.log('=== BRF-117B: Dalen nr 26 - fysisk identitet (pilot) ===');
  console.log(
    `Känd adress (Bolagsverket): ${DALEN_KNOWN_ADDRESS.street}, ${DALEN_KNOWN_ADDRESS.postalCode} ${DALEN_KNOWN_ADDRESS.postalCity}`,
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
    const report = await runDalenPhysicalIdentityProbe(config);

    console.log('\n--- BYGGNAD_DIREKT_HEALTH ---');
    console.log(`Status: ${report.byggnadHealth.status}`);
    console.log(report.byggnadHealth.detail);

    console.log('\n--- ADRESSUPPLÖSNING (Belägenhetsadress Direkt) ---');
    console.log(`status: ${report.addressResolution.status}`);
    console.log(
      `resolutionMethod: ${report.addressResolution.resolutionMethod}`,
    );
    console.log(`confidence: ${report.addressResolution.confidence}`);
    console.log(
      `lantmateriet.outcome: ${report.addressResolution.lantmateriet.outcome ?? '<ej försökt>'}`,
    );
    console.log(
      `lantmateriet.requests: ${report.addressResolution.lantmateriet.requests}`,
    );
    for (const m of report.addressResolution.lantmateriet.matches) {
      console.log(
        `  träff: "${m.adress}" objektidentitet=${m.objektidentitet} exactHouseNumber=${String(m.exactHouseNumber)}`,
      );
    }
    for (const n of report.addressResolution.notes) console.log(`  not: ${n}`);

    console.log('\n--- PHYSICAL_IDENTITY ---');
    console.log(`status: ${report.identity.status}`);
    console.log(
      'primaryAddress:',
      JSON.stringify(report.identity.primaryAddress, null, 2),
    );
    console.log(
      `\nBELÄGENHETSADRESS: ${report.addressResolution.status === 'VERIFIED' ? 'PASS' : 'FAIL'}`,
    );
    console.log(
      `FASTIGHETSINDELNING: ${report.identity.properties.length > 0 ? 'PASS' : 'FAIL'} (${report.identity.properties.length} fastighetsyta/-or)`,
    );
    console.log(
      `BYGGNAD: ${report.identity.buildings.length > 0 ? 'PASS' : 'FAIL'} (${report.identity.buildings.length} byggnad(er))`,
    );

    console.log('\n--- FASTIGHETER ---');
    for (const p of report.identity.properties) {
      console.log(
        `  objectId=${p.objectId} designation=${p.designation ?? '<okänd>'} kommun=${p.municipality ?? '<okänd>'} arealSqm=${p.arealSqm ?? '<okänd>'} geometri=${p.geometry?.type ?? 'ingen'}`,
      );
    }

    console.log('\n--- BYGGNADER ---');
    for (const b of report.identity.buildings) {
      console.log(
        `  objectId=${b.objectId} propertyObjectId=${b.propertyObjectId ?? '<okänd>'} centroid=${b.centroid ? `${b.centroid.lat.toFixed(6)},${b.centroid.lng.toFixed(6)}` : '<ingen>'} geometri=${b.geometry?.type ?? 'ingen'}`,
      );
    }

    console.log('\n--- NOTES ---');
    for (const n of report.identity.notes) console.log(`  ${n}`);

    console.log('\nDB-writes: 0 (proben har ingen databasanslutning alls).');
    console.log(`applied: ${String(report.identity.applied)}`);
    console.log('\nRESULTAT: KLART (se PASS/FAIL per produkt ovan)');
  } catch (err) {
    console.error('\nRESULTAT: STOP (oväntat fel)');
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}

void main();
