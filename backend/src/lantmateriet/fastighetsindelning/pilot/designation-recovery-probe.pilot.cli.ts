import 'dotenv/config';
import { readFileSync, writeFileSync } from 'node:fs';

import { loadLantmaterietConfig } from '../../config/lantmateriet-config';
import { LantmaterietAuthService } from '../../auth/lantmateriet-auth.service';
import { LantmaterietHttpClient } from '../../http/lantmateriet-http-client';
import { FastighetsindelningClient } from '../fastighetsindelning-client.service';
import {
  runDesignationRecoveryProbe,
  DesignationCandidate,
} from './designation-recovery-probe';

/**
 * BRF-124 STEG 16 — kör en lista av redan extraherade fastighetsbeteckning-
 * kandidater (BRF-123) READ-ONLY mot Fastighetsindelning Direkts nya,
 * dokumenterade `getParcelByDesignation()`. Tunn wrapper enligt BRF-084A -
 * all testbar logik ligger i `designation-recovery-probe.ts`.
 *
 * SKRIVER INGENTING till databasen eller till PhysicalIdentity - se STEG 17
 * i sprintuppdraget ("Även om 60 av 83 matchar perfekt: SKRIV INTE
 * PhysicalIdentity"). Detta är enbart en capability-mätning.
 *
 * Körs (efter `npm run build`, med dev-backend stoppad enligt BRF-094):
 *   node dist/src/lantmateriet/fastighetsindelning/pilot/designation-recovery-probe.pilot.cli.js \
 *     --input=<path-to-candidates.json> --output=<path-to-report.json>
 *
 * Indatafilen ska vara en JSON-array av
 * `{ brfId: string; rawSnippet: string; knownMunicipality: string | null }`.
 */
function parseArg(name: string): string | undefined {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit?.slice(prefix.length);
}

async function main(): Promise<void> {
  console.log(
    '=== BRF-124 STEG 16: fastighetsbeteckning → registerenhet, read-only ===',
  );

  const config = loadLantmaterietConfig();
  if (!config) {
    console.error('STOPP: Lantmäteriet-konfigurationen är ofullständig.');
    process.exitCode = 1;
    return;
  }
  if (!config.ogcFeaturesBaseUrl) {
    console.error(
      'STOPP: Fastighetsindelning Direkt (OGC Features) är inte konfigurerat.',
    );
    process.exitCode = 1;
    return;
  }

  const inputPath = parseArg('input');
  if (!inputPath) {
    console.error(
      'STOPP: --input=<path.json> krävs (array av {brfId, rawSnippet, knownMunicipality}).',
    );
    process.exitCode = 1;
    return;
  }
  const candidates = JSON.parse(
    readFileSync(inputPath, 'utf8'),
  ) as DesignationCandidate[];
  console.log(`Läste ${candidates.length} kandidater från ${inputPath}.`);

  const auth = new LantmaterietAuthService(config);
  const http = new LantmaterietHttpClient(config, auth);
  const client = new FastighetsindelningClient(config, http);

  console.log(
    'Startar READ-ONLY-körning (CONCURRENCY=1, ~2.2s mellan anrop)...\n',
  );

  const report = await runDesignationRecoveryProbe(
    candidates,
    async (kommunnamn, trakt, enhet, block) => {
      const result = await client.getParcelByDesignation(
        kommunnamn,
        trakt,
        enhet,
        block,
      );
      return result.data;
    },
  );

  console.log('--- SAMMANFATTNING ---');
  console.log(`TOTAL: ${report.total}`);
  console.log(`VALID_EXTRACTIONS: ${report.validExtractions}`);
  console.log(`LOOKUP_ATTEMPTED: ${report.lookupAttempted}`);
  console.log(`EXACT_MATCH: ${report.exactMatch}`);
  console.log(`NO_MATCH: ${report.noMatch}`);
  console.log(`AMBIGUOUS: ${report.ambiguous}`);
  console.log(`ERROR: ${report.error}`);
  console.log(`POTENTIAL_RECOVERY_COUNT: ${report.potentialRecoveryCount}`);
  console.log(
    '\nPhysicalIdentity-writes: 0 (denna prob har ingen databasanslutning alls).',
  );

  const outputPath = parseArg('output');
  if (outputPath) {
    writeFileSync(outputPath, JSON.stringify(report, null, 2));
    console.log(`\nFullständig rapport skriven till ${outputPath}.`);
  }
}

void main();
