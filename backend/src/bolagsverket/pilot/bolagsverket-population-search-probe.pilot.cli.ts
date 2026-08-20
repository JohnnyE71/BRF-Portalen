import 'dotenv/config';
import { loadBolagsverketConfig } from '../config/bolagsverket-config';
import { BolagsverketAuthService } from '../auth/bolagsverket-auth.service';
import { BolagsverketHttpClient } from '../http/bolagsverket-http-client';
import { BolagsverketApiError } from '../http/bolagsverket-api.errors';

/**
 * BRF-020B DEL 11: minimal, READ-ONLY sondering av det RIKTIGA kontraktet
 * för Bolagsverkets "Värdefulla datamängder"-API - INTE en gissning. Vi vet
 * redan (BRF-004D-B, bekräftat mot en Swagger-export från WSO2-devportalen)
 * att POST /organisationer med { identitetsbeteckning } är den ENDA
 * dokumenterade vägen in. Denna sondering testar EXPLICIT om GET mot samma
 * resurs (utan identitetsbeteckning, dvs ett tänkbart "lista alla"-anrop)
 * ens accepteras av gatewayen - bara 2 GET-anrop, ingen POST, ingen
 * skrivning, respekterar samma rate limiter som all annan Bolagsverket-
 * trafik i denna kodbas.
 */
async function probe(
  client: BolagsverketHttpClient,
  label: string,
  path: string,
) {
  try {
    const result = await client.getJson(path);
    console.log(
      `${label}: OK (oväntat) - svar:`,
      JSON.stringify(result).slice(0, 300),
    );
  } catch (err) {
    if (err instanceof BolagsverketApiError) {
      console.log(
        `${label}: ${err.reason}${err.httpStatus ? ` (HTTP ${err.httpStatus})` : ''} - ${err.message}`,
      );
    } else {
      console.log(`${label}: okänt fel -`, (err as Error).message);
    }
  }
}

async function main() {
  const config = loadBolagsverketConfig();
  console.log(
    '\n=== BRF-020B DEL 11: Bolagsverket population-search-sondering (READ-ONLY, GET-only) ===\n',
  );
  if (!config) {
    console.log(
      'Bolagsverket är inte konfigurerat i denna miljö - avbryter utan nätverksanrop.',
    );
    process.exit(1);
  }
  console.log(`Miljö: ${config.environment}, bas-URL: ${config.apiBaseUrl}\n`);

  const auth = new BolagsverketAuthService(config);
  const client = new BolagsverketHttpClient(config, auth);

  await probe(
    client,
    'GET /organisationer (utan identitetsbeteckning)',
    '/organisationer',
  );
  await probe(
    client,
    'GET /organisationer?juridiskForm=53 (gissat listningsförsök)',
    '/organisationer?juridiskForm=53',
  );

  console.log('\nKlart. Inga POST/skrivande anrop gjorda i denna sondering.\n');
}

main().catch((err) => {
  console.error('Sonderingen misslyckades:', err);
  process.exit(1);
});
