import 'dotenv/config';

import {
  describeLantmaterietConfigStatus,
  loadLantmaterietConfig,
} from '../config/lantmateriet-config';
import { LantmaterietTokenGrantInfo } from '../auth/lantmateriet-auth.service';
import { LantmaterietApiError } from '../http/lantmateriet-api.errors';
import { runCapabilityProbe } from '../lantmateriet-capability-probe';

/**
 * Skriver ut token-metadata. Anropas så snart en token erhållits, INNAN
 * dataanropet - så att detta block finns i utskriften även när det
 * efterföljande API-anropet misslyckas. access_token visas ALDRIG.
 */
function printTokenGrant(grant: LantmaterietTokenGrantInfo): void {
  console.log('--- TOKEN_REQUEST ---');
  console.log(`HTTP status: ${grant.httpStatus}`);
  console.log(`grant_type: ${grant.grantType}`);
  console.log(`klientautentisering: ${grant.clientAuthMethod}`);
  console.log(`token_type: ${grant.tokenType ?? '<saknas>'}`);
  console.log(`expires_in: ${grant.expiresInSeconds ?? '<saknas>'}`);
  console.log(`scope: ${grant.scope ?? '<saknas>'}`);
  console.log(
    `access_token: <REDACTED> (${grant.accessTokenLength} tecken mottagna)`,
  );
}

/**
 * BRF-103A - capability probe mot Lantmäteriets VERIFIERINGSMILJÖ.
 *
 * Tunn wrapper enligt CLAUDE.md/BRF-084A: denna fil innehåller ENDAST
 * argumentparsning, ett `main()` och dess ovillkorliga anrop. All testbar
 * logik ligger i `../lantmateriet-capability-probe.ts` och importeras
 * härifrån - aldrig tvärtom.
 *
 * Gör exakt: 1-2 token-anrop (det andra endast om det första nekas med 401,
 * för att fastställa vilken klientautentiseringsmetod som gäller) och EXAKT
 * ETT dataanrop mot Belägenhetsadress Direkt v4.2 med maxHits=1.
 *
 * Skriver ALDRIG till databasen och skriver ALDRIG ut consumer key,
 * consumer secret eller access token.
 *
 * Körs (efter `npm run build`, med dev-backend stoppad enligt BRF-094):
 *   node dist/src/lantmateriet/pilot/lantmateriet-capability-probe.pilot.cli.js --adress="goteborg ahrenbergsgatan 7"
 */
function parseArg(name: string): string | undefined {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit?.slice(prefix.length);
}

async function main(): Promise<void> {
  const config = loadLantmaterietConfig();
  console.log('=== BRF-103A: Lantmateriet capability probe ===');
  console.log(describeLantmaterietConfigStatus(config));

  if (!config) {
    console.error(
      '\nSTOPP: konfigurationen ar ofullstandig. Ingen extern request gjordes.',
    );
    process.exitCode = 1;
    return;
  }

  const searchAddress = parseArg('adress');
  if (!searchAddress) {
    console.error(
      '\nSTOPP: --adress="<soktext>" kravs. Ingen extern request gjordes.',
    );
    process.exitCode = 1;
    return;
  }

  console.log(`\nSoktext (${searchAddress.length} tecken) angiven.`);
  console.log('Startar probe...\n');

  try {
    const report = await runCapabilityProbe({
      config,
      searchAddress,
      onTokenGrant: printTokenGrant,
    });

    console.log(
      `(provade klientautentisering: ` +
        `${report.attemptedClientAuthMethods.join(' -> ')})`,
    );

    console.log('\n--- API_CALL ---');
    console.log(`Metod: ${report.apiCall.method}`);
    console.log(`URL: ${report.apiCall.url}`);
    console.log(`HTTP status: ${report.apiCall.httpStatus}`);
    console.log(`Content-Type: ${report.apiCall.contentType ?? '<saknas>'}`);
    console.log(`Svarsstorlek: ${report.apiCall.responseBytes} byte`);

    console.log('\n--- RESPONSE_SHAPE ---');
    console.log(JSON.stringify(report.shape, null, 2));

    console.log('\n--- SANERAT_EXEMPEL ---');
    console.log(JSON.stringify(report.sampleObject, null, 2));

    console.log('\n--- EXTERNA_ANROP ---');
    console.log(
      `token: ${report.requestCounts.tokenRequests}, ` +
        `api: ${report.requestCounts.apiRequests}, ` +
        `totalt: ${
          report.requestCounts.tokenRequests + report.requestCounts.apiRequests
        }`,
    );
    console.log('\nDB-writes: 0 (proben har ingen databasanslutning alls).');
    console.log('\nRESULTAT: PASS');
  } catch (err) {
    if (err instanceof LantmaterietApiError) {
      console.error(`\nRESULTAT: STOP (${err.reason})`);
      console.error(err.message);
      if (err.httpStatus) console.error(`HTTP-status: ${err.httpStatus}`);
    } else {
      console.error('\nRESULTAT: STOP (oväntat fel)');
      console.error(err instanceof Error ? err.message : String(err));
    }
    process.exitCode = 1;
  }
}

void main();
