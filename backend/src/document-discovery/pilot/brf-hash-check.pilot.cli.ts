import 'dotenv/config';
import * as crypto from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';

async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();
  const rows = await prisma.$queryRawUnsafe<Record<string, unknown>[]>(`
    SELECT id, organisation_number, name, municipality, county,
           correspondence_care_of, correspondence_street, correspondence_postal_code,
           correspondence_postal_city, apartment_count, build_year, renovation_year,
           building_type, website, email, registered_at, organisation_form, status,
           business_description, managing_agent_id, source_reference_id
    FROM brf
    ORDER BY id ASC
  `);
  const hash = crypto
    .createHash('sha256')
    .update(JSON.stringify(rows))
    .digest('hex');
  console.log('brfHash (via Prisma):', hash);
  console.log('rowCount:', rows.length);
  await prisma.$disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
