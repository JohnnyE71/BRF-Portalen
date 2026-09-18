import 'dotenv/config';
import { Test } from '@nestjs/testing';
import { PrismaService } from '../prisma/prisma.service';
import { BrokerSourceSettingsService } from './broker-source-settings.service';

/**
 * BRF-102 (tillägg): mäklarkällornas konfiguration mot dev-databasen.
 *
 * Kärnfrågan testerna svarar på: kan gränssnittet någonsin ge intryck av att
 * en funktion fungerar när den inte gör det? Svaret ska vara nej, även om
 * någon skriver ett "påslaget" värde direkt i databasen.
 *
 * STÄDNING: raderna identifieras på sourceId - testet äger dem entydigt och
 * tar bort exakt de rader det självt skapade.
 */
describe('BRF-102 mäklarkällor - konfiguration (integration)', () => {
  let prisma: PrismaService;
  let service: BrokerSourceSettingsService;
  const touchedSourceIds = new Set<string>();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [PrismaService, BrokerSourceSettingsService],
    }).compile();
    prisma = moduleRef.get(PrismaService);
    await prisma.$connect();
    service = moduleRef.get(BrokerSourceSettingsService);
  });

  afterAll(async () => {
    const ids = [...touchedSourceIds];
    if (ids.length > 0) {
      await prisma.brokerSourceSetting.deleteMany({
        where: { sourceId: { in: ids } },
      });
    }
    await prisma.$disconnect();
  });

  it('listar hela registret i prioritetsordning', async () => {
    const sources = await service.list();
    expect(sources.length).toBeGreaterThanOrEqual(11);
    expect(sources[0].id).toBe('BJURFORS');
    const priorities = sources.map((s) => s.priority);
    expect([...priorities].sort((a, b) => a - b)).toEqual(priorities);
  });

  it('Bjurfors är aktiv med samtliga förmågor som standard', async () => {
    const bjurfors = await service.get('BJURFORS');
    expect(bjurfors.status).toBe('IMPLEMENTED');
    expect(bjurfors.enabled).toBe(true);
    expect(bjurfors.municipalityDiscoveryEnabled).toBe(true);
    expect(bjurfors.telecomEnabled).toBe(true);
    expect(bjurfors.documentDiscoveryEnabled).toBe(true);
  });

  it('en obyggd källa är aldrig aktiv och är inte konfigurerbar', async () => {
    const sf = await service.get('SVENSK_FASTIGHETSFORMEDLING');
    expect(sf.status).toBe('NOT_IMPLEMENTED');
    expect(sf.enabled).toBe(false);
    expect(sf.configurable).toBe(false);
  });

  it('försök att aktivera en obyggd källa avvisas', async () => {
    await expect(
      service.update('SVENSK_FASTIGHETSFORMEDLING', { enabled: true }),
    ).rejects.toThrow(/kan inte aktiveras/i);
  });

  it('Hemnet kan inte aktiveras - policyn gäller även via API:t', async () => {
    await expect(service.update('HEMNET', { enabled: true })).rejects.toThrow(
      /kan inte aktiveras/i,
    );
  });

  it('Booli kan inte få telekom påslaget - den är en härledd källa', async () => {
    await expect(
      service.update('BOOLI', { telecomEnabled: true }),
    ).rejects.toThrow(/stödjer inte/i);
  });

  it('Bjurfors förmågor kan stängas av och sättas på igen', async () => {
    touchedSourceIds.add('BJURFORS');
    const off = await service.update('BJURFORS', { telecomEnabled: false });
    expect(off.telecomEnabled).toBe(false);
    // Övriga förmågor påverkas inte av att en stängs av.
    expect(off.municipalityDiscoveryEnabled).toBe(true);

    const on = await service.update('BJURFORS', { telecomEnabled: true });
    expect(on.telecomEnabled).toBe(true);
  });

  it('en avstängd källa har ALLA förmågor avstängda, oavsett sparade värden', async () => {
    touchedSourceIds.add('BJURFORS');
    // Skriv medvetet ett motsägelsefullt tillstånd DIREKT i databasen:
    // källan avstängd men varje förmåga påslagen.
    await prisma.brokerSourceSetting.upsert({
      where: { sourceId: 'BJURFORS' },
      create: {
        sourceId: 'BJURFORS',
        enabled: false,
        priority: 1,
        municipalityDiscoveryEnabled: true,
        identityCheckEnabled: true,
        telecomEnabled: true,
        documentDiscoveryEnabled: true,
      },
      update: {
        enabled: false,
        municipalityDiscoveryEnabled: true,
        telecomEnabled: true,
        documentDiscoveryEnabled: true,
      },
    });
    const resolved = await service.get('BJURFORS');
    expect(resolved.enabled).toBe(false);
    expect(resolved.municipalityDiscoveryEnabled).toBe(false);
    expect(resolved.telecomEnabled).toBe(false);
    expect(resolved.documentDiscoveryEnabled).toBe(false);

    // Återställ till påslaget så efterföljande körningar utgår från normalläget.
    await service.update('BJURFORS', {
      enabled: true,
      municipalityDiscoveryEnabled: true,
      identityCheckEnabled: true,
      telecomEnabled: true,
      documentDiscoveryEnabled: true,
    });
  });

  it('en PATCH med bara ETT fält behåller källans övriga standardvärden', async () => {
    touchedSourceIds.add('BJURFORS');
    await prisma.brokerSourceSetting.deleteMany({
      where: { sourceId: 'BJURFORS' },
    });
    // Samma form som controllern skickar in: en DTO-instans där utelämnade
    // fält finns som egna `undefined`-properties. Utan filtreringen i
    // update() skulle de skriva över defaults och ge databasens schemastandard.
    const dtoLike = {
      enabled: false,
      priority: undefined,
      municipalityDiscoveryEnabled: undefined,
      identityCheckEnabled: undefined,
      telecomEnabled: undefined,
      documentDiscoveryEnabled: undefined,
    };
    await service.update('BJURFORS', dtoLike);

    const stored = await prisma.brokerSourceSetting.findUnique({
      where: { sourceId: 'BJURFORS' },
    });
    expect(stored?.enabled).toBe(false);
    // Registrets prioritet, inte databasens schemastandard (100).
    expect(stored?.priority).toBe(1);
    // Förmågorna finns kvar påslagna i raden - de är bara inte verksamma
    // så länge källan är avstängd.
    expect(stored?.telecomEnabled).toBe(true);
    expect(stored?.documentDiscoveryEnabled).toBe(true);

    const reEnabled = await service.update('BJURFORS', { enabled: true });
    expect(reEnabled.telecomEnabled).toBe(true);
    expect(reEnabled.documentDiscoveryEnabled).toBe(true);
  });

  it('prioritet valideras', async () => {
    touchedSourceIds.add('BJURFORS');
    await expect(service.update('BJURFORS', { priority: 0 })).rejects.toThrow(
      /Prioritet/i,
    );
    await expect(
      service.update('BJURFORS', { priority: 1000 }),
    ).rejects.toThrow(/Prioritet/i);
  });

  it('okänd källa avvisas', async () => {
    await expect(service.get('FINNS_INTE')).rejects.toThrow(/Okänd/i);
  });
});
