import 'dotenv/config';

import { loadLantmaterietConfig } from '../../config/lantmateriet-config';
import { LantmaterietAuthService } from '../../auth/lantmateriet-auth.service';
import { LantmaterietHttpClient } from '../../http/lantmateriet-http-client';
import { FastighetsindelningClient } from '../fastighetsindelning-client.service';

/**
 * BRF-129 STEG 4 — READ-ONLY utredning av VARFÖR Blåvalens ("Olivedal 6:34")
 * och Nordostens ("Olivedal 5:24") fastighetsbeteckning-uppslag klassades
 * AMBIGUOUS (se `PropertyDesignationLookup`-historiken, kommun/trakt/block/
 * enhet redan persisterat sedan tidigare körningar denna sprint). Skriver
 * INGENTING - varken databas eller `PhysicalIdentity` (sprintuppdraget:
 * "dry-run-rapport, INGEN skrivning ännu"). Gör INGEN databasanslutning alls
 * (samma mönster som `designation-recovery-probe.pilot.cli.ts`) - kan därför
 * köras direkt via ts-node UTAN att röra `backend/dist/` eller den levande
 * `nest start --watch`-instansen (BRF-094 gäller ENDAST Prisma-kod).
 *
 * Körs: npx ts-node -r tsconfig-paths/register src/lantmateriet/fastighetsindelning/pilot/brf129-ambiguous-investigation.pilot.cli.ts
 */
interface Case {
  label: string;
  kommunnamn: string;
  trakt: string;
  block: string | null;
  enhet: number;
}

const CASES: Case[] = [
  {
    label: 'Blåvalen (Olivedal 6:34)',
    kommunnamn: 'GÖTEBORG',
    trakt: 'OLIVEDAL',
    block: '6',
    enhet: 34,
  },
  {
    label: 'Nordosten (Olivedal 5:24)',
    kommunnamn: 'GÖTEBORG',
    trakt: 'OLIVEDAL',
    block: '5',
    enhet: 24,
  },
];

async function main(): Promise<void> {
  console.log(
    '=== BRF-129 STEG 4: AMBIGUOUS-utredning (READ-ONLY, 0 databasskrivningar) ===\n',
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

  const auth = new LantmaterietAuthService(config);
  const http = new LantmaterietHttpClient(config, auth);
  const client = new FastighetsindelningClient(config, http);

  for (const c of CASES) {
    console.log(`--- ${c.label} ---`);
    console.log(
      `Sökning: kommunnamn=${c.kommunnamn} trakt=${c.trakt} block=${c.block} enhet=${c.enhet}`,
    );
    try {
      const result = await client.getParcelByDesignation(
        c.kommunnamn,
        c.trakt,
        c.enhet,
        c.block,
      );
      const features = result.data.features ?? [];
      console.log(`Antal features: ${features.length}`);
      for (const f of features) {
        console.log(
          JSON.stringify(
            {
              featureObjektidentitet: f.properties?.objektidentitet ?? null,
              registerenhetsreferens:
                f.properties?.registerenhetsreferens ?? null,
              kommunnamn: f.properties?.kommunnamn ?? null,
              trakt: f.properties?.trakt ?? null,
              block: f.properties?.block ?? null,
              enhet: f.properties?.enhet ?? null,
              etikett: f.properties?.etikett ?? null,
              geometryType: f.geometry?.type ?? null,
            },
            null,
            2,
          ),
        );
      }
    } catch (err) {
      console.error(`FEL: ${err instanceof Error ? err.message : String(err)}`);
    }
    console.log('');
    // Samma artighetsfördröjning som designation-recovery-probe.pilot.cli.ts.
    await new Promise((resolve) => setTimeout(resolve, 2200));
  }

  console.log(
    'RESULTAT: KLART. DB-writes: 0 (ingen databasanslutning i detta skript).',
  );
}

void main();
