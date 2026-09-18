import 'dotenv/config';
import { PrismaService } from '../prisma/prisma.service';
import { AgreementsService } from './agreement.service';

/**
 * Integrationstest mot den lokala BRF-Portalen-dev-databasen. Skapar en
 * egen, tydligt namngiven testBRF (med apartmentCount=199 för att kunna
 * verifiera prisberäkningen mot sprintens eget exempel) och en testleverantör,
 * och städar bort ALLT den skapat i afterAll (cascade från Brf/Supplier).
 */
describe('AgreementsService (integrationstest mot dev-databasen)', () => {
  let prisma: PrismaService;
  let service: AgreementsService;
  let testBrfId: string;
  let testBrfNoApartmentCountId: string;
  let testSupplierId: string;
  const testRunStartedAt = new Date();

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    service = new AgreementsService(prisma);

    const brf = await prisma.brf.create({
      data: {
        name: `BRF-006 Testfixtur ${Date.now()}`,
        organisationNumber: `BRF006-${Date.now()}`,
        apartmentCount: 199,
      },
    });
    testBrfId = brf.id;

    const brfNoCount = await prisma.brf.create({
      data: {
        name: `BRF-006 Testfixtur utan lgh-antal ${Date.now()}`,
        organisationNumber: `BRF006B-${Date.now()}`,
      },
    });
    testBrfNoApartmentCountId = brfNoCount.id;

    const supplier = await prisma.supplier.create({
      data: { name: `BRF-006 Testleverantör ${Date.now()}` },
    });
    testSupplierId = supplier.id;
  }, 30000);

  afterAll(async () => {
    // cascade: agreement -> agreement_service, agreement_field_evidence,
    // agreement_service_field_evidence, price_record, price_calculation_basis
    await prisma.brf.delete({ where: { id: testBrfId } });
    await prisma.brf.delete({ where: { id: testBrfNoApartmentCountId } });
    await prisma.supplier.delete({ where: { id: testSupplierId } });
    // Source/SourceReference-rader kaskaderar INTE bort via Brf/Agreement -
    // städa dem separat via alla Source av typen MANUAL_ENTRY/DOCUMENT som
    // pekar på evidens vi skapade. Enklast: hitta alla SourceReference som nu
    // är föräldralösa (ingen evidens pekar längre på dem) skapade under testet.
    await prisma.sourceReference.deleteMany({
      where: {
        agreementFieldEvidences: { none: {} },
        agreementServiceFieldEvidences: { none: {} },
        priceRecords: { none: {} },
        source: { type: { in: ['MANUAL_ENTRY', 'DOCUMENT'] } },
        createdAt: { gte: testRunStartedAt },
      },
    });
    // BRF-091 DEL "sourceId-reversion"-incidenten: `type` läggs nu till här
    // (samma typer SourceReference-städningen ovan redan filtrerar på) - se
    // brf-bolagsverket-compare.service.integration.spec.ts för bakgrunden.
    await prisma.source.deleteMany({
      where: {
        type: { in: ['MANUAL_ENTRY', 'DOCUMENT'] },
        references: { none: {} },
        createdAt: { gte: testRunStartedAt },
      },
    });
    await prisma.$disconnect();
  }, 30000);

  it('skapar ett avtal med evidens när en källa anges (SOURCE, krav #15-16)', async () => {
    const created = await service.create(testBrfId, {
      name: 'Tele2 gruppavtal 2024-2029',
      startDate: '2024-01-01',
      endDate: '2029-12-31',
      noticePeriodMonths: 12,
      autoRenew: true,
      renewalPeriodMonths: 24,
      source: { dataQuality: 'VERIFIED' },
    });

    expect(created.name).toBe('Tele2 gruppavtal 2024-2029');
    expect(created.startDate).not.toBeNull();
    expect(created.endDate).not.toBeNull();
    expect(created.autoRenew).toBe(true);
    expect(created.renewalPeriodMonths).toBe(24);
    expect(created.status).toBe('ACTIVE'); // 2024-2029 omsluter dagens datum

    const evidenceFields = created.fieldEvidence.map((e) => e.fieldName).sort();
    expect(evidenceFields).toEqual([
      'AUTO_RENEW',
      'END_DATE',
      'NOTICE_PERIOD_MONTHS',
      'RENEWAL_PERIOD_MONTHS',
      'START_DATE',
    ]);
    expect(
      created.fieldEvidence.every((e) => e.source.type === 'MANUAL_ENTRY'),
    ).toBe(true);
  });

  it('skapar INGEN evidens om ingen källa anges (fältet sparas ändå)', async () => {
    const created = await service.create(testBrfId, {
      name: 'Avtal utan angiven källa',
      startDate: '2024-01-01',
    });
    expect(created.startDate).not.toBeNull();
    expect(created.fieldEvidence).toEqual([]);
  });

  it('beräknar UPCOMING/EXPIRED/UNKNOWN korrekt (avtalsstatus, krav #5)', async () => {
    const upcoming = await service.create(testBrfId, {
      startDate: '2099-01-01',
    });
    expect(upcoming.status).toBe('UPCOMING');

    const expired = await service.create(testBrfId, {
      startDate: '2000-01-01',
      endDate: '2001-01-01',
    });
    expect(expired.status).toBe('EXPIRED');

    const unknown = await service.create(testBrfId, {});
    expect(unknown.status).toBe('UNKNOWN');
  });

  it('terminate() sätter TERMINATED oavsett datum, och statusen kan inte ändras tillbaka via update()', async () => {
    const agreement = await service.create(testBrfId, {
      startDate: '2020-01-01',
      endDate: '2099-01-01', // skulle annars vara ACTIVE
    });
    const terminated = await service.terminate(agreement.id, {
      comment: 'Uppsagt av styrelsen i förtid',
    });
    expect(terminated.status).toBe('TERMINATED');
    expect(terminated.comment).toContain('Uppsagt av styrelsen i förtid');

    // update() kan INTE sätta status - den beräknas alltid, utom TERMINATED
    // som bara terminate() kan sätta.
    const afterUpdate = await service.update(agreement.id, {
      name: 'Nytt namn',
    });
    expect(afterUpdate.status).toBe('TERMINATED');
  });

  it('update() skapar ny evidens ENDAST för fält som faktiskt ändras', async () => {
    const agreement = await service.create(testBrfId, {
      startDate: '2024-01-01',
      noticePeriodMonths: 12,
      source: { dataQuality: 'VERIFIED' },
    });
    // Samma värde igen - ska INTE skapa ny evidens för noticePeriodMonths.
    const unchanged = await service.update(agreement.id, {
      noticePeriodMonths: 12,
      source: { dataQuality: 'VERIFIED' },
    });
    const noticeEvidenceCountUnchanged = unchanged.fieldEvidence.filter(
      (e) => e.fieldName === 'NOTICE_PERIOD_MONTHS',
    ).length;
    expect(noticeEvidenceCountUnchanged).toBe(1); // bara den ursprungliga

    // Ändrat värde - SKA skapa ny evidens (append-only, gamla kvarstår).
    const changed = await service.update(agreement.id, {
      noticePeriodMonths: 6,
      source: { dataQuality: 'VERIFIED' },
    });
    const noticeEvidenceCountChanged = changed.fieldEvidence.filter(
      (e) => e.fieldName === 'NOTICE_PERIOD_MONTHS',
    ).length;
    expect(noticeEvidenceCountChanged).toBe(2);
  });

  it('skapar en bredbandstjänst med hastighet, gruppavtal och leverantör', async () => {
    const agreement = await service.create(testBrfId, {
      name: 'Bredbandsavtal',
    });
    const updated = await service.createService(agreement.id, {
      serviceType: 'BROADBAND',
      supplierId: testSupplierId,
      speedDownMbps: 1000,
      speedUpMbps: 1000,
      groupAgreement: true,
      source: { dataQuality: 'VERIFIED' },
    });

    const broadband = updated.services.find(
      (s) => s.serviceType === 'BROADBAND',
    );
    expect(broadband).toBeDefined();
    expect(broadband?.speedDownMbps).toBe(1000);
    expect(broadband?.speedUpMbps).toBe(1000);
    expect(broadband?.groupAgreement).toBe(true);
    expect(broadband?.supplierName).toBeDefined();

    const full = await service.findOne(agreement.id);
    const fullBroadband = full.services.find(
      (s) => s.serviceType === 'BROADBAND',
    )!;
    const evidenceFields = fullBroadband.fieldEvidence
      .map((e) => e.fieldName)
      .sort();
    expect(evidenceFields).toEqual([
      'GROUP_AGREEMENT',
      'SPEED_DOWN',
      'SPEED_UP',
      'SUPPLIER_ID',
    ]);
  });

  it('skapar en TV-tjänst med paket och antal boxar', async () => {
    const agreement = await service.create(testBrfId, { name: 'TV-avtal' });
    const updated = await service.createService(agreement.id, {
      serviceType: 'TV',
      tvPackageName: 'TV Bas',
      tvBoxCount: 2,
      groupAgreement: true,
    });
    const tv = updated.services.find((s) => s.serviceType === 'TV');
    expect(tv?.tvPackageName).toBe('TV Bas');
    expect(tv?.tvBoxCount).toBe(2);
  });

  it('avvisar en okänd supplierId med 404-liknande NotFoundException', async () => {
    const agreement = await service.create(testBrfId, {});
    await expect(
      service.createService(agreement.id, {
        serviceType: 'BROADBAND',
        supplierId: 'not-a-real-supplier-id',
      }),
    ).rejects.toThrow();
  });

  it('räknar ut totalpris per månad/år från pris per lägenhet (sprintens exempel: 129 kr x 199 lgh)', async () => {
    const agreement = await service.create(testBrfId, { name: 'Prisavtal' });
    const withService = await service.createService(agreement.id, {
      serviceType: 'BROADBAND',
      price: {
        amount: 129,
        unit: 'PER_APARTMENT_MONTH',
        dataQuality: 'VERIFIED',
      },
    });
    const broadband = withService.services.find(
      (s) => s.serviceType === 'BROADBAND',
    )!;
    expect(broadband.currentPrice?.amount).toBe(129);
    expect(broadband.currentPrice?.unit).toBe('PER_APARTMENT_MONTH');
    expect(broadband.currentPrice?.dataQuality).toBe('VERIFIED');

    const derived = broadband.currentPrice!.derivedPrices;
    const totalMonth = derived.find((d) => d.unit === 'TOTAL_MONTH');
    const totalYear = derived.find((d) => d.unit === 'TOTAL_YEAR');
    expect(totalMonth?.amount).toBe(25671);
    expect(totalMonth?.dataQuality).toBe('CALCULATED');
    expect(totalYear?.amount).toBe(308052);
    expect(totalYear?.dataQuality).toBe('CALCULATED');
  });

  it('gissar INGET totalpris när BRF:en saknar apartmentCount (krav #11)', async () => {
    const agreement = await service.create(testBrfNoApartmentCountId, {
      name: 'Prisavtal utan lgh-antal',
    });
    const withService = await service.createService(agreement.id, {
      serviceType: 'BROADBAND',
      price: {
        amount: 129,
        unit: 'PER_APARTMENT_MONTH',
        dataQuality: 'VERIFIED',
      },
    });
    const broadband = withService.services.find(
      (s) => s.serviceType === 'BROADBAND',
    )!;
    expect(broadband.currentPrice?.derivedPrices).toEqual([]);
  });

  it('prishistorik är append-only: en ny pris-rad döljer inte den gamla', async () => {
    const agreement = await service.create(testBrfId, {
      name: 'Historikavtal',
    });
    const withService = await service.createService(agreement.id, {
      serviceType: 'BROADBAND',
      price: {
        amount: 99,
        unit: 'PER_APARTMENT_MONTH',
        dataQuality: 'VERIFIED',
        validFrom: '2024-01-01',
      },
    });
    const serviceId = withService.services[0].id;
    await service.addPriceToService(serviceId, {
      amount: 129,
      unit: 'PER_APARTMENT_MONTH',
      dataQuality: 'VERIFIED',
      validFrom: '2025-01-01',
    });

    const full = await service.findOne(agreement.id);
    const priceHistory = full.services[0].priceHistory;
    expect(priceHistory).toHaveLength(2);
    // Senaste validFrom vinner som "currentPrice".
    expect(full.services[0].currentPrice?.amount).toBe(129);
  });

  it('404 för okänt avtals-id', async () => {
    await expect(service.findOne('does-not-exist')).rejects.toThrow();
  });

  it('404 för okänt BRF-id vid listning', async () => {
    await expect(service.listForBrf('does-not-exist')).rejects.toThrow();
  });

  // -------------------------------------------------------------------
  // BRF-025A: infrastruktur/ingår-i-avgiften-fälten (additiv komplettering)
  // -------------------------------------------------------------------

  it('BRF-025A: sparar includedInFee/fiberToProperty/openNetwork som tri-state samt nätägare/kommunikationsoperatör som egna leverantörsroller', async () => {
    const networkOwner = await prisma.supplier.create({
      data: { name: `BRF-025A Nätägare ${Date.now()}` },
    });
    const commsOperator = await prisma.supplier.create({
      data: { name: `BRF-025A KO ${Date.now()}` },
    });

    const agreement = await service.create(testBrfId, { name: 'Fiberavtal' });
    const updated = await service.createService(agreement.id, {
      serviceType: 'BROADBAND',
      supplierId: testSupplierId,
      includedInFee: true,
      fiberToProperty: true,
      openNetwork: false,
      networkOwnerId: networkOwner.id,
      communicationsOperatorId: commsOperator.id,
      source: { dataQuality: 'VERIFIED' },
    });
    const broadband = updated.services.find(
      (s) => s.serviceType === 'BROADBAND',
    )!;
    expect(broadband.includedInFee).toBe(true);
    expect(broadband.fiberToProperty).toBe(true);
    expect(broadband.openNetwork).toBe(false);
    expect(broadband.networkOwnerId).toBe(networkOwner.id);
    expect(broadband.networkOwnerName).toBe(networkOwner.name);
    expect(broadband.communicationsOperatorId).toBe(commsOperator.id);
    expect(broadband.communicationsOperatorName).toBe(commsOperator.name);

    const full = await service.findOne(agreement.id);
    const evidenceFields = full.services[0].fieldEvidence
      .map((e) => e.fieldName)
      .sort();
    expect(evidenceFields).toEqual(
      [
        'COMMUNICATIONS_OPERATOR_ID',
        'FIBER_TO_PROPERTY',
        'INCLUDED_IN_FEE',
        'NETWORK_OWNER_ID',
        'OPEN_NETWORK',
        'SUPPLIER_ID',
      ].sort(),
    );
    const networkOwnerEvidence = full.services[0].fieldEvidence.find(
      (e) => e.fieldName === 'NETWORK_OWNER_ID',
    );
    expect(networkOwnerEvidence?.valueSupplierName).toBe(networkOwner.name);

    await prisma.supplier.delete({ where: { id: networkOwner.id } });
    await prisma.supplier.delete({ where: { id: commsOperator.id } });
  });

  it('BRF-025A: null/utelämnat tri-state-fält lämnas som okänt (null), inte som "nej"', async () => {
    const agreement = await service.create(testBrfId, {});
    const updated = await service.createService(agreement.id, {
      serviceType: 'BROADBAND',
    });
    const broadband = updated.services[0];
    expect(broadband.includedInFee).toBeNull();
    expect(broadband.fiberToProperty).toBeNull();
    expect(broadband.openNetwork).toBeNull();
    expect(broadband.networkOwnerId).toBeNull();
  });

  it('BRF-025A DEL 22: redigering av ett fält lägger till NY evidens utan att radera den gamla (historik, ingen destruktiv overwrite)', async () => {
    const agreement = await service.create(testBrfId, {});
    const created = await service.createService(agreement.id, {
      serviceType: 'BROADBAND',
      includedInFee: false,
      source: { dataQuality: 'VERIFIED' },
    });
    const serviceId = created.services[0].id;

    const updated = await service.updateService(serviceId, {
      includedInFee: true,
      source: { dataQuality: 'VERIFIED' },
    });
    const broadband = updated.services.find((s) => s.id === serviceId)!;
    expect(broadband.includedInFee).toBe(true); // huvudfältet reflekterar senaste värdet

    const full = await service.findOne(agreement.id);
    const includedInFeeEvidence = full.services[0].fieldEvidence.filter(
      (e) => e.fieldName === 'INCLUDED_IN_FEE',
    );
    // BÅDA evidensraderna finns kvar (append-only) - den gamla (false) raderas aldrig.
    expect(includedInFeeEvidence).toHaveLength(2);
    expect(includedInFeeEvidence.map((e) => e.valueBool).sort()).toEqual([
      false,
      true,
    ]);
  });

  it('BRF-025A DEL 21: manuell registrering utan explicit dataQuality defaultar till VERIFIED (etablerad projektprincip - se SourceInputDto)', async () => {
    const agreement = await service.create(testBrfId, {});
    const updated = await service.createService(agreement.id, {
      serviceType: 'BROADBAND',
      groupAgreement: true,
      source: {}, // ingen dataQuality angiven
    });
    const full = await service.findOne(agreement.id);
    const groupAgreementEvidence = full.services[0].fieldEvidence.find(
      (e) => e.fieldName === 'GROUP_AGREEMENT',
    );
    expect(groupAgreementEvidence?.dataQuality).toBe('VERIFIED');
    void updated;
  });

  it('BRF-025A DEL 21: en explicit UNKNOWN-dataQuality registreras UNVERIFIED-liknande (kräver granskning) istället för att auto-bli VERIFIED', async () => {
    const agreement = await service.create(testBrfId, {});
    await service.createService(agreement.id, {
      serviceType: 'BROADBAND',
      groupAgreement: true,
      source: { dataQuality: 'UNKNOWN' },
    });
    const full = await service.findOne(agreement.id);
    const groupAgreementEvidence = full.services[0].fieldEvidence.find(
      (e) => e.fieldName === 'GROUP_AGREEMENT',
    );
    expect(groupAgreementEvidence?.dataQuality).toBe('UNKNOWN');
  });
});
