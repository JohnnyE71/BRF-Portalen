import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  PrismaClient,
  BrfPopulationSource,
} from '../../generated/prisma/client';
import { normalizeMunicipalityName } from './municipality-normalize';
import { classifyScope } from './scope-classification';

/**
 * BRF-019I DEL 6: engångsbackfill - migrerar de två kommuner som redan var
 * EXPLICIT godkända för skarp discovery via den nu borttagna
 * PRODUCTION_ALLOWED_MUNICIPALITIES-konstanten (BRF-019B/F) till den nya
 * DiscoveryScopeAuthorization-modellen. Ingen annan kommun/ort aktiveras -
 * se STOPPREGLER i sprintuppdraget. Idempotent (upsert) - kan köras om utan
 * att skapa dubbletter eller skriva över en manuell inaktivering.
 *
 * Körs engångsvis: npx ts-node -r tsconfig-paths/register src/brf-discovery/backfill-discovery-scope-authorizations.cli.ts
 */
const ALREADY_APPROVED_MUNICIPALITIES = ['Partille', 'Mölndal'];

async function main() {
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });

  console.log('\n=== BRF-019I: backfill av DiscoveryScopeAuthorization ===\n');

  for (const scopeValueInput of ALREADY_APPROVED_MUNICIPALITIES) {
    const normalizedScopeValue = normalizeMunicipalityName(scopeValueInput);
    const classification = await classifyScope(prisma, normalizedScopeValue);
    const result = await prisma.discoveryScopeAuthorization.upsert({
      where: {
        provider_normalizedScopeValue: {
          provider: BrfPopulationSource.SVENSKBRF_DIRECTORY,
          normalizedScopeValue,
        },
      },
      create: {
        provider: BrfPopulationSource.SVENSKBRF_DIRECTORY,
        scopeValue: normalizedScopeValue,
        normalizedScopeValue,
        ...classification,
        productionEnabled: true,
      },
      update: {
        productionEnabled: true,
        scopeValue: normalizedScopeValue,
        ...classification,
      },
    });
    console.log(
      `  ${result.scopeValue} -> productionEnabled=${result.productionEnabled}, scopeType=${result.scopeType}, id=${result.id}`,
    );
  }

  console.log('\nKlart.\n');
  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('Backfill misslyckades:', err);
  process.exit(1);
});
