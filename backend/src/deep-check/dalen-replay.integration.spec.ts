import 'dotenv/config';

import { PrismaService } from '../prisma/prisma.service';
import { summarizeFieldComparisons } from './bolagsverket-change-mapping';
import { summarizeChanges } from './change-detection';

/**
 * BRF-106 - READ-ONLY replay av BRF-105:s Dalen-körning.
 *
 * Sprintuppdraget förbjuder både en ny reset och en ny Deep Check på Dalen
 * nr 26; resultatet ska ligga kvar för inspektion. I stället läses den
 * SPARADE körningens faktiska jämförelseresultat och körs genom den nya
 * mappningen. Det visar att samma fältstatusar nu skulle ge NEW = 6 - utan
 * ett enda externt anrop och utan att någon historisk rad ändras.
 *
 * Testet skriver ALDRIG. Hittas ingen sparad körning hoppas det över i
 * stället för att fabricera data.
 */

const DALEN_BRF_ID = 'cmtbmcpo40005roohg685qtpi';

interface ComparisonField {
  field: string;
  status: string;
}

let prisma: PrismaService;

beforeAll(async () => {
  prisma = new PrismaService();
  await prisma.$connect();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('BRF-106: replay av BRF-105:s Dalen-körning (read-only)', () => {
  it('de sex REMOTE_ONLY-fälten skulle nu ge NEW = 6 och totalChanges = 6', async () => {
    const run = await prisma.brfDeepCheckRun.findFirst({
      where: { brfId: DALEN_BRF_ID, status: 'COMPLETED' },
      orderBy: { completedAt: 'desc' },
      select: { id: true, result: true, summary: true },
    });

    if (!run?.result) {
      // Ingen sparad körning i denna miljö - hoppa hellre över än att hitta på.
      expect(run).toBeNull();
      return;
    }

    const result = run.result as unknown as {
      bolagsverket?: { fields?: ComparisonField[] };
    };
    const fields = result.bolagsverket?.fields ?? [];
    expect(fields.length).toBeGreaterThan(0);

    const { summary } = summarizeFieldComparisons(
      fields as { field: string; status: never }[],
    );

    // Exakt det BRF-105 mätte: 10 fält, 6 av dem bara hos Bolagsverket.
    expect(summary.checked).toBe(10);
    expect(summary.remoteOnly).toBe(6);
    expect(summary.newInformation).toBe(6);
    expect(summary.different).toBe(0);

    // Och så här skulle förändringssammanfattningen ha sett ut.
    const { outcomes } = summarizeFieldComparisons(
      fields as { field: string; status: never }[],
    );
    const changes = summarizeChanges(
      outcomes
        .map((o) => o.classification)
        .filter((c): c is NonNullable<typeof c> => c !== null),
    );
    expect(changes.newInformation).toBe(6);
    expect(changes.totalChanges).toBe(6);

    // Den lagrade raden läses men skrivs ALDRIG om - replayen härleder
    // siffran på nytt i stället för att patcha historik.
    //
    // Notera att en körning gjord EFTER BRF-106 redan har den nya
    // semantiken lagrad (totalChanges 6), medan BRF-105:s ursprungliga
    // körning har 0. Båda är korrekta för sin tidpunkt, och testet får
    // därför inte låsa sig vid ett av dem.
    const stored = run.summary as unknown as { totalChanges: number };
    expect([0, changes.totalChanges]).toContain(stored.totalChanges);

    // Ingenting applicerades då, och ingenting appliceras av denna replay.
    expect(outcomes.every((o) => !o.applied)).toBe(true);
  });

  it('replayen ändrar ingenting i databasen', async () => {
    const before = await prisma.brfDeepCheckRun.count({
      where: { brfId: DALEN_BRF_ID },
    });
    const brfBefore = await prisma.brf.findUnique({
      where: { id: DALEN_BRF_ID },
      select: { updatedAt: true, organisationForm: true, website: true },
    });

    const run = await prisma.brfDeepCheckRun.findFirst({
      where: { brfId: DALEN_BRF_ID },
      select: { result: true },
    });
    if (run?.result) {
      const fields =
        (
          run.result as unknown as {
            bolagsverket?: { fields?: ComparisonField[] };
          }
        ).bolagsverket?.fields ?? [];
      summarizeFieldComparisons(fields as { field: string; status: never }[]);
    }

    expect(
      await prisma.brfDeepCheckRun.count({ where: { brfId: DALEN_BRF_ID } }),
    ).toBe(before);
    expect(
      await prisma.brf.findUnique({
        where: { id: DALEN_BRF_ID },
        select: { updatedAt: true, organisationForm: true, website: true },
      }),
    ).toEqual(brfBefore);
  });
});
