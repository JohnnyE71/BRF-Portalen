/**
 * BRF-117B — read-only pilot-probe: löser Dalen nr 26:s fysiska identitet
 * mot RIKTIGA Lantmäteriet-tjänster, via EXAKT samma kod som produktionen
 * använder (`resolvePhysicalAddress()` + `buildPhysicalIdentity()` +
 * `LantmaterietPropertyChainLookup`) - ingen egen, parallell logik.
 *
 * Ligger MEDVETET i en egen, icke-körbar modul (BRF-084A): ingen
 * top-level-exekvering här. `pilot/dalen-physical-identity-probe.pilot.cli.ts`
 * är den tunna wrappern.
 *
 * Gör inga databasanrop. Skriver aldrig något.
 */
import { LantmaterietAuthService } from '../../lantmateriet/auth/lantmateriet-auth.service';
import { BelagenhetsadressClient } from '../../lantmateriet/belagenhetsadress/belagenhetsadress-client.service';
import { ByggnadClient } from '../../lantmateriet/byggnad/byggnad-client.service';
import { FastighetsindelningClient } from '../../lantmateriet/fastighetsindelning/fastighetsindelning-client.service';
import { LantmaterietConfig } from '../../lantmateriet/config/lantmateriet-config';
import { LantmaterietApiError } from '../../lantmateriet/http/lantmateriet-api.errors';
import { LantmaterietHttpClient } from '../../lantmateriet/http/lantmateriet-http-client';
import { BelagenhetsadressLantmaterietLookup } from '../lantmateriet-address-lookup';
import { LantmaterietPropertyChainLookup } from '../lantmateriet-property-lookup';
import {
  resolvePhysicalAddress,
  PhysicalAddressResolution,
} from '../physical-address-resolver';
import { buildPhysicalIdentity } from '../physical-identity-resolver';
import { PhysicalIdentity } from '../physical-identity-types';

export interface DalenProbeReport {
  byggnadHealth: { status: 'PASS' | 'FAIL'; detail: string };
  addressResolution: PhysicalAddressResolution;
  identity: PhysicalIdentity;
}

/** Adressen som är känd sedan tidigare (Bolagsverkets registrerade adress för Dalen nr 26, org.nr 769621-1437). */
export const DALEN_KNOWN_ADDRESS = {
  street: 'Växthusgatan 20B',
  postalCode: '43160',
  postalCity: 'Mölndal',
} as const;

function describeError(err: unknown): string {
  if (err instanceof LantmaterietApiError) {
    return `${err.reason}${err.httpStatus ? ` (HTTP ${err.httpStatus})` : ''} - ${err.message}`;
  }
  return err instanceof Error ? err.message : String(err);
}

export async function runDalenPhysicalIdentityProbe(
  config: LantmaterietConfig,
): Promise<DalenProbeReport> {
  const auth = new LantmaterietAuthService(config);
  const http = new LantmaterietHttpClient(config, auth);
  const belagenhetsadress = new BelagenhetsadressClient(config, http);
  const byggnad = new ByggnadClient(config, http);
  const fastighetsindelning = new FastighetsindelningClient(config, http);

  let byggnadHealth: DalenProbeReport['byggnadHealth'];
  try {
    const h = await byggnad.health();
    byggnadHealth = {
      status: h.data.up ? 'PASS' : 'FAIL',
      detail: `HTTP ${h.trace.httpStatus}, up=${String(h.data.up)}`,
    };
  } catch (err) {
    byggnadHealth = { status: 'FAIL', detail: describeError(err) };
  }

  const addressLookup = BelagenhetsadressLantmaterietLookup.fromConfig(
    belagenhetsadress,
    config,
  );
  const addressResolution = await resolvePhysicalAddress(
    'dalen-nr-26-pilot-brf-117b',
    [
      {
        source: 'BRF_RECORD',
        sourceReference:
          'BRF-117B pilot-CLI (känd adress: Bolagsverkets registrerade adress för Dalen nr 26)',
        address: {
          careOf: null,
          street: DALEN_KNOWN_ADDRESS.street,
          postalCode: DALEN_KNOWN_ADDRESS.postalCode,
          postalCity: DALEN_KNOWN_ADDRESS.postalCity,
        },
      },
    ],
    addressLookup,
  );

  const propertyLookup = new LantmaterietPropertyChainLookup(
    belagenhetsadress,
    byggnad,
    fastighetsindelning,
    [config.consumerKey, config.consumerSecret],
  );
  const identity = await buildPhysicalIdentity(addressResolution, (id) =>
    propertyLookup.resolveChain(id),
  );

  return { byggnadHealth, addressResolution, identity };
}
