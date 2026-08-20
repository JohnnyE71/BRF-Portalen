import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { classifyScope } from './scope-classification';
import { BrfPopulationScopeType } from '../../generated/prisma/client';

/**
 * BRF-019I2 DEL 14: integrationstest mot dev-databasen - classifyScope()
 * slår nu mot det riktiga, officiella Municipality-registret (SCB) istället
 * för en hårdkodad lista. Förutsätter att registret är importerat (se
 * municipality-registry.service.spec.ts/DEL 3-testet som verifierar
 * importen självständigt) - läser bara, skriver aldrig.
 */
describe('classifyScope (BRF-019I/BRF-019I2 DEL 3/4/5)', () => {
  let prisma: PrismaService;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('klassificerar en riktig, importerad kommun som MUNICIPALITY', async () => {
    expect(await classifyScope(prisma, 'Partille')).toEqual({
      scopeType: BrfPopulationScopeType.MUNICIPALITY,
      municipalityCode: '1402',
      municipalityName: 'Partille',
    });
    expect(await classifyScope(prisma, 'Mölndal')).toEqual({
      scopeType: BrfPopulationScopeType.MUNICIPALITY,
      municipalityCode: '1481',
      municipalityName: 'Mölndal',
    });
    expect(await classifyScope(prisma, 'Göteborg')).toEqual({
      scopeType: BrfPopulationScopeType.MUNICIPALITY,
      municipalityCode: '1480',
      municipalityName: 'Göteborg',
    });
  });

  it('DEL 14: en kommun som TIDIGARE saknades i den lilla hårdkodade listan (Kungsbacka) klassificeras nu KORREKT som MUNICIPALITY via registret', async () => {
    expect(await classifyScope(prisma, 'Kungsbacka')).toEqual({
      scopeType: BrfPopulationScopeType.MUNICIPALITY,
      municipalityCode: '1384',
      municipalityName: 'Kungsbacka',
    });
  });

  it('klassificerar den verifierade orten Mölnlycke som LOCALITY med korrekt kommun (kod uppslagen live i registret, inte hårdkodad)', async () => {
    expect(await classifyScope(prisma, 'Mölnlycke')).toEqual({
      scopeType: BrfPopulationScopeType.LOCALITY,
      municipalityCode: '1401',
      municipalityName: 'Härryda',
    });
  });

  it('returnerar UNKNOWN för ett ej verifierat område - gissar ALDRIG', async () => {
    expect(await classifyScope(prisma, 'Ett Helt Påhittat Område')).toEqual({
      scopeType: BrfPopulationScopeType.UNKNOWN,
      municipalityCode: null,
      municipalityName: null,
    });
  });

  it('är strikt exakt matchning - fel casing/mellanslag ska INTE matcha (indata måste redan vara normaliserad)', async () => {
    expect(await classifyScope(prisma, 'mölnlycke')).toEqual({
      scopeType: BrfPopulationScopeType.UNKNOWN,
      municipalityCode: null,
      municipalityName: null,
    });
    expect(await classifyScope(prisma, 'Mölnlycke ')).toEqual({
      scopeType: BrfPopulationScopeType.UNKNOWN,
      municipalityCode: null,
      municipalityName: null,
    });
  });
});
