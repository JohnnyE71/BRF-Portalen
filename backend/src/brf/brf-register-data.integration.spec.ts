import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { BrfRegisterDataService } from './brf-register-data.service';
import { PhysicalIdentityPersistenceService } from '../physical-address/physical-identity-persistence.service';
import { PhysicalIdentityService } from '../physical-address/physical-identity.service';
import { NoopLantmaterietPropertyLookup } from '../physical-address/lantmateriet-property-lookup';
import { NoopLantmaterietAddressLookup } from '../physical-address/lantmateriet-address-lookup';
import {
  PhysicalAddressService,
  PrismaPhysicalAddressReader,
} from '../physical-address/physical-address.service';

/**
 * BRF-141 — integrationstest mot dev-databasen. Egna, unikt suffixade
 * fixturer per test - påverkar aldrig riktig data. Ingen extern klient
 * (`NoopLantmaterietAddressLookup`/`NoopLantmaterietPropertyLookup`)
 * injiceras alls - bevisar strukturellt att 0 externa nätverksanrop görs
 * (det finns ingen riktig HTTP-klient i grafen som skulle kunna anropas).
 */
describe('BrfRegisterDataService (integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let service: BrfRegisterDataService;
  const suffix = Date.now();
  const createdBrfIds: string[] = [];
  const createdRunIds: string[] = [];

  beforeAll(() => {
    prisma = new PrismaService();
    const reader = new PrismaPhysicalAddressReader(prisma);
    const addressService = new PhysicalAddressService(
      reader,
      prisma,
      new NoopLantmaterietAddressLookup(),
    );
    const identityService = new PhysicalIdentityService(
      addressService,
      new NoopLantmaterietPropertyLookup(),
    );
    const persistence = new PhysicalIdentityPersistenceService(
      prisma,
      identityService,
      new NoopLantmaterietPropertyLookup(),
    );
    service = new BrfRegisterDataService(prisma, persistence);
  });

  afterAll(async () => {
    for (const id of createdRunIds) {
      await prisma.scbContactPreviewRun.delete({ where: { id } }).catch(() => undefined);
    }
    for (const id of createdBrfIds) {
      await prisma.brf.delete({ where: { id } }).catch(() => undefined);
    }
    await prisma.$disconnect();
  }, 30000);

  async function makeBrf(overrides: Partial<Parameters<typeof prisma.brf.create>[0]['data']> = {}) {
    const brf = await prisma.brf.create({
      data: {
        name: `RegisterData Test ${suffix}-${createdBrfIds.length}`,
        ...overrides,
      },
    });
    createdBrfIds.push(brf.id);
    return brf;
  }

  it('BRF utan någon extern registerdata: samtliga tre källor NOT_AVAILABLE/UNRESOLVED', async () => {
    const brf = await makeBrf();
    const result = await service.getRegisterData(brf.id);
    expect(result.bolagsverket.status).toBe('NOT_AVAILABLE');
    expect(result.bolagsverket.data).toBeNull();
    expect(result.scb.status).toBe('NOT_AVAILABLE');
    expect(result.scb.data).toBeNull();
    expect(result.lantmateriet.status).toBe('UNRESOLVED');
    expect(result.lantmateriet.properties).toEqual([]);
  });

  it('BRF med Bolagsverket-data: status AVAILABLE, korrekta fält', async () => {
    const orgNumber = `556${suffix}`.slice(0, 10);
    const brf = await makeBrf({ organisationNumber: orgNumber });
    await prisma.bolagsverketOrganisation.create({
      data: {
        brfId: brf.id,
        organisationNumber: orgNumber,
        name: 'Officiellt Namn AB',
        organisationForm: 'Bostadsrättsförening',
        status: 'Aktiv',
        correspondenceStreet: 'Box 123',
        correspondencePostalCode: '40010',
        correspondencePostalCity: 'Göteborg',
        fetchedAt: new Date(),
      },
    });
    const result = await service.getRegisterData(brf.id);
    expect(result.bolagsverket.status).toBe('AVAILABLE');
    expect(result.bolagsverket.data?.organisationNumber).toBe(orgNumber);
    expect(result.bolagsverket.data?.organisationForm).toBe('Bostadsrättsförening');
    expect(result.comparison.organisationNumber).toBe('OVERENSSTAMMER');
  });

  it('BRF med avvikande organisationsnummer mellan Brf och Bolagsverket ger AVVIKER', async () => {
    const brf = await makeBrf({ organisationNumber: `769${suffix}`.slice(0, 10) });
    await prisma.bolagsverketOrganisation.create({
      data: {
        brfId: brf.id,
        organisationNumber: `999${suffix}`.slice(0, 10),
        fetchedAt: new Date(),
      },
    });
    const result = await service.getRegisterData(brf.id);
    expect(result.comparison.organisationNumber).toBe('AVVIKER');
  });

  it('en boxadress hos Bolagsverket och en riktig fysisk Lantmäteriet-adress flaggas ALDRIG som AVVIKER — de jämförs aldrig mot varandra', async () => {
    const brf = await makeBrf({
      correspondenceStreet: 'Box 999',
      correspondencePostalCode: '40010',
      correspondencePostalCity: 'Göteborg',
    });
    await prisma.bolagsverketOrganisation.create({
      data: {
        brfId: brf.id,
        organisationNumber: `111${suffix}`.slice(0, 10),
        correspondenceStreet: 'Box 999',
        correspondencePostalCode: '40010',
        correspondencePostalCity: 'Göteborg',
        fetchedAt: new Date(),
      },
    });
    const physicalAddress = await prisma.brfPhysicalAddress.create({
      data: {
        brfId: brf.id,
        status: 'VERIFIED',
        lastCheckOutcome: 'VERIFIED',
        addressSource: 'Lantmäteriet Belägenhetsadress Direkt v4.2',
        firstVerifiedAt: new Date(),
        lastVerifiedAt: new Date(),
        properties: {
          create: {
            lantmaterietObjectId: `prop-${suffix}`,
            designation: 'Testfastigheten 1',
            addresses: {
              create: {
                lantmaterietObjectId: `addr-${suffix}`,
                street: 'Riktiga Gatan 5',
                postalCode: '41234',
                city: 'Göteborg',
                isPrimary: true,
              },
            },
          },
        },
      },
    });
    expect(physicalAddress).toBeTruthy();

    const result = await service.getRegisterData(brf.id);
    // Brf/Bolagsverket-adressen är IDENTISK (samma boxadress) -> OVERENSSTAMMER.
    expect(result.comparison.correspondenceAddress).toBe('OVERENSSTAMMER');
    // Lantmäteriets riktiga fysiska adress (Riktiga Gatan 5) deltog ALDRIG i
    // jämförelsen - den ligger bara i lantmateriet.primaryAddress, oberoende.
    expect(result.lantmateriet.status).toBe('VERIFIED');
    expect(result.lantmateriet.primaryAddress?.street).toBe('Riktiga Gatan 5');
    expect(result.comparison.correspondenceAddress).not.toBe('AVVIKER');
  });

  it('BRF med multi-property Lantmäteriet-identitet listar samtliga fastigheter', async () => {
    const brf = await makeBrf();
    await prisma.brfPhysicalAddress.create({
      data: {
        brfId: brf.id,
        status: 'VERIFIED',
        lastCheckOutcome: 'VERIFIED',
        addressSource: 'Lantmäteriet Belägenhetsadress Direkt v4.2',
        properties: {
          create: [
            {
              lantmaterietObjectId: `multi-a-${suffix}`,
              designation: 'Fastighet A',
              addresses: {
                create: { lantmaterietObjectId: `multi-a-addr-${suffix}`, street: 'Gata A 1', isPrimary: true },
              },
            },
            {
              lantmaterietObjectId: `multi-b-${suffix}`,
              designation: 'Fastighet B',
              addresses: {
                create: { lantmaterietObjectId: `multi-b-addr-${suffix}`, street: 'Gata B 2', isPrimary: false },
              },
            },
          ],
        },
      },
    });
    const result = await service.getRegisterData(brf.id);
    expect(result.lantmateriet.properties).toHaveLength(2);
    expect(result.lantmateriet.properties.map((p) => p.designation).sort()).toEqual([
      'Fastighet A',
      'Fastighet B',
    ]);
  });

  it('BRF med Lantmäteriet CONFLICT-status returnerar CONFLICT och tomma fastighets-/byggnadslistor', async () => {
    const brf = await makeBrf();
    await prisma.brfPhysicalAddress.create({
      data: {
        brfId: brf.id,
        status: 'CONFLICT',
        lastCheckOutcome: 'CONFLICT',
        addressSource: 'Lantmäteriet Belägenhetsadress Direkt v4.2',
      },
    });
    const result = await service.getRegisterData(brf.id);
    expect(result.lantmateriet.status).toBe('CONFLICT');
    expect(result.lantmateriet.properties).toEqual([]);
    expect(result.lantmateriet.primaryAddress).toBeNull();
  });

  it('BRF med en matchad SCB-post: status MATCHED, kommun från körningen', async () => {
    const brf = await makeBrf();
    const run = await prisma.scbContactPreviewRun.create({
      data: {
        municipalityCode: '1440',
        municipalityName: 'Mölndal',
        status: 'COMPLETED',
      },
    });
    createdRunIds.push(run.id);
    await prisma.scbContactPreviewItem.create({
      data: {
        runId: run.id,
        organisationNumber: `769${suffix}1`.slice(0, 10),
        scbName: 'BOSTADSRÄTTSFÖRENINGEN TEST',
        brfId: brf.id,
        brfName: brf.name,
        matchStatus: 'MATCHED',
        phoneStatus: 'EMPTY',
        emailStatus: 'EMPTY',
      },
    });
    const result = await service.getRegisterData(brf.id);
    expect(result.scb.status).toBe('MATCHED');
    expect(result.scb.data?.municipalityName).toBe('Mölndal');
    expect(result.comparison.municipality).toBe('SAKNAS'); // Brf.municipality inte satt i denna fixtur
  });

  it('BRF-isolering: data för en BRF läcker aldrig in i en annan BRF:s svar', async () => {
    const brfA = await makeBrf({ organisationNumber: `100${suffix}`.slice(0, 10) });
    const brfB = await makeBrf({ organisationNumber: `200${suffix}`.slice(0, 10) });
    await prisma.bolagsverketOrganisation.create({
      data: { brfId: brfA.id, organisationNumber: `100${suffix}`.slice(0, 10), fetchedAt: new Date() },
    });
    const resultA = await service.getRegisterData(brfA.id);
    const resultB = await service.getRegisterData(brfB.id);
    expect(resultA.bolagsverket.status).toBe('AVAILABLE');
    expect(resultB.bolagsverket.status).toBe('NOT_AVAILABLE');
  });

  it('en icke-existerande BRF ger NotFoundException', async () => {
    await expect(service.getRegisterData('does-not-exist')).rejects.toThrow();
  });
});
