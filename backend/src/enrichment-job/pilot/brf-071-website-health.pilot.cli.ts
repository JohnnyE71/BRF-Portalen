import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../../generated/prisma/client';
import { SafeHttpClient } from '../../document-discovery/safe-fetch/safe-http-client';
import { checkWebsiteHealth } from '../../search-discovery/website-health-check';

/**
 * BRF-071 DEL 2: read-only, on-demand hälsokontroll av de 85 BRF med
 * bekräftad Brf.website - EN gång per website, ENDAST för att dela
 * populationen i cohort A/B/C/D (se sprintuppdraget). Skriver INGET till
 * databasen (BRF-069 DEL 24: ingen ny persistenskolumn motiveras av detta
 * engångsbehov) - skriver bara ut JSON på stdout. Återanvänder den redan
 * befintliga, oförändrade `checkWebsiteHealth()` (samma klassificering som
 * website-review.service.ts DEL 11 redan använder för enskilda kandidater).
 */
async function main() {
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
  const http = new SafeHttpClient();
  try {
    const brfs = await prisma.brf.findMany({
      where: { website: { not: null } },
      select: { id: true, name: true, website: true },
    });
    const filtered = brfs.filter((b) => b.website && b.website.trim() !== '');
    const results: Array<{
      id: string;
      name: string;
      website: string;
      status: string;
      finalUrl: string | null;
    }> = [];
    for (const b of filtered) {
      const res = await checkWebsiteHealth(http, b.website as string);
      results.push({
        id: b.id,
        name: b.name,
        website: b.website as string,
        status: res.status,
        finalUrl: res.finalUrl,
      });
      process.stderr.write(`${b.name}: ${res.status}\n`);
    }
    console.log(JSON.stringify(results, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
