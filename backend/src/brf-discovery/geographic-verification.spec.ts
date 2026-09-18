import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { classifyStoredGeographicEvidence } from './geographic-verification';

/**
 * BRF-077 DEL 33: integrationstest (kräver riktig `classifyScope()`-
 * uppslagning mot Municipality-registret, samma mönster som
 * scope-classification.spec.ts). Läser bara, skriver aldrig.
 */
describe('classifyStoredGeographicEvidence (BRF-077)', () => {
  let prisma: PrismaService;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  const goteborg = { code: '1480', name: 'Göteborg' };
  const molndal = { code: '1481', name: 'Mölndal' };

  it('#1: Bolagsverket-postort matchar EXAKT målkommunen -> VERIFIED_TARGET_MUNICIPALITY', async () => {
    const result = await classifyStoredGeographicEvidence(prisma, {
      bolagsverketPostalCity: 'GÖTEBORG',
      city: null,
      targetMunicipalityCode: goteborg.code,
      targetMunicipalityName: goteborg.name,
    });
    expect(result.outcome).toBe('VERIFIED_TARGET_MUNICIPALITY');
  });

  it('#2: municipality normalization - versaler/mellanslag normaliseras innan matchning', async () => {
    const result = await classifyStoredGeographicEvidence(prisma, {
      bolagsverketPostalCity: '  göteborg  ',
      city: null,
      targetMunicipalityCode: goteborg.code,
      targetMunicipalityName: goteborg.name,
    });
    expect(result.outcome).toBe('VERIFIED_TARGET_MUNICIPALITY');
  });

  it('#3: Bolagsverket-postort matchar en ANNAN, känd kommun -> OTHER_MUNICIPALITY med destination', async () => {
    const result = await classifyStoredGeographicEvidence(prisma, {
      bolagsverketPostalCity: 'SUNDSVALL',
      city: null,
      targetMunicipalityCode: goteborg.code,
      targetMunicipalityName: goteborg.name,
    });
    expect(result.outcome).toBe('OTHER_MUNICIPALITY');
    expect(result.destinationMunicipalityName).toBe('Sundsvall');
  });

  it('#4: motstridiga lagrade signaler (candidate.city pekar mot en annan kommun än Bolagsverkets postort) -> CONFLICT', async () => {
    const result = await classifyStoredGeographicEvidence(prisma, {
      bolagsverketPostalCity: 'GÖTEBORG',
      city: 'Mölndal',
      targetMunicipalityCode: goteborg.code,
      targetMunicipalityName: goteborg.name,
    });
    expect(result.outcome).toBe('CONFLICT');
  });

  it('#4b: candidate.city pekar mot SAMMA kommun som Bolagsverkets postort -> ingen konflikt, fortsatt VERIFIED', async () => {
    const result = await classifyStoredGeographicEvidence(prisma, {
      bolagsverketPostalCity: 'GÖTEBORG',
      city: 'Göteborg',
      targetMunicipalityCode: goteborg.code,
      targetMunicipalityName: goteborg.name,
    });
    expect(result.outcome).toBe('VERIFIED_TARGET_MUNICIPALITY');
  });

  it('#5: saknad Bolagsverket-postort -> INSUFFICIENT_STORED_EVIDENCE/NO_ADDRESS', async () => {
    const result = await classifyStoredGeographicEvidence(prisma, {
      bolagsverketPostalCity: null,
      city: null,
      targetMunicipalityCode: goteborg.code,
      targetMunicipalityName: goteborg.name,
    });
    expect(result.outcome).toBe('INSUFFICIENT_STORED_EVIDENCE');
    expect(result.insufficientReason).toBe('NO_ADDRESS');
  });

  it('#6: postort som varken matchar registret eller det enda kända ortundantaget -> INSUFFICIENT_STORED_EVIDENCE/AMBIGUOUS_POSTAL_LOCALITY (postort ensam får ALDRIG över-verifiera)', async () => {
    // "Västra Frölunda" är INTE i Municipality-registret och INTE den enda
    // källbelagda ort-undantagsrelationen (endast Mölnlycke->Härryda finns)
    // - trots att den mänskligt "ser ut" som en del av Göteborg ska den
    // ALDRIG klassas VERIFIED utan en riktig, källbelagd relation (DEL 10).
    const result = await classifyStoredGeographicEvidence(prisma, {
      bolagsverketPostalCity: 'Västra Frölunda',
      city: null,
      targetMunicipalityCode: goteborg.code,
      targetMunicipalityName: goteborg.name,
    });
    expect(result.outcome).toBe('INSUFFICIENT_STORED_EVIDENCE');
    expect(result.insufficientReason).toBe('AMBIGUOUS_POSTAL_LOCALITY');
  });

  it('#6b: Mölnlycke (KÄND, källbelagd ort-undantagsrelation -> Härryda) klassas korrekt som OTHER_MUNICIPALITY mot Göteborg, aldrig VERIFIED', async () => {
    const result = await classifyStoredGeographicEvidence(prisma, {
      bolagsverketPostalCity: 'Mölnlycke',
      city: null,
      targetMunicipalityCode: goteborg.code,
      targetMunicipalityName: goteborg.name,
    });
    expect(result.outcome).toBe('OTHER_MUNICIPALITY');
    expect(result.destinationMunicipalityName).toBe('Härryda');
  });

  it('#7: saknad målkommun -> INSUFFICIENT_STORED_EVIDENCE/NO_MUNICIPALITY', async () => {
    const result = await classifyStoredGeographicEvidence(prisma, {
      bolagsverketPostalCity: 'GÖTEBORG',
      city: null,
      targetMunicipalityCode: null,
      targetMunicipalityName: null,
    });
    expect(result.outcome).toBe('INSUFFICIENT_STORED_EVIDENCE');
    expect(result.insufficientReason).toBe('NO_MUNICIPALITY');
  });

  it('Mölndal som målkommun fungerar identiskt (ingen hårdkodning enbart för Göteborg)', async () => {
    const result = await classifyStoredGeographicEvidence(prisma, {
      bolagsverketPostalCity: 'MÖLNDAL',
      city: null,
      targetMunicipalityCode: molndal.code,
      targetMunicipalityName: molndal.name,
    });
    expect(result.outcome).toBe('VERIFIED_TARGET_MUNICIPALITY');
  });
});
