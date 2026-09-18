import 'dotenv/config';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { PhysicalIdentityReverificationService } from '../reverification/physical-identity-reverification.service';
import { RegisterUnitReverificationService } from '../register-unit-reverification/register-unit-reverification.service';
import { PhysicalIdentityPersistenceService } from '../physical-identity-persistence.service';
import { PhysicalIdentityService } from '../physical-identity.service';
import { NoopLantmaterietPropertyLookup } from '../lantmateriet-property-lookup';
import { computeIdentityFingerprint } from '../physical-identity-review/physical-identity-review-fingerprint';
import { PhysicalIdentity } from '../physical-identity-types';
import { PopulationRunService, MAX_BATCH_SIZE } from './population-run.service';

/**
 * BRF-134 — orkestreringstester. Använder FEJKADE BRF-131/132-tjänster
 * (samma mönster som BRF-131/132s egna `FakeResolver`/`FakePropertyLookup`)
 * för att isolerat testa orkestreringsspecifika egenskaper (frysning,
 * resume, safety-gate, target-scoping) utan att duplicera BRF-131/132s
 * redan uttömmande egna klassificeringstester.
 */
type QueuedOutcome =
  { outcome: string; reason?: string; applied?: boolean } | Error;

class FakeRunner {
  candidates: {
    brfId: string;
    brfName: string;
    propertyCount: number;
    buildingCount: number;
  }[] = [];
  private queueByBrfId = new Map<string, QueuedOutcome[]>();

  queueFor(brfId: string, x: QueuedOutcome) {
    const q = this.queueByBrfId.get(brfId) ?? [];
    q.push(x);
    this.queueByBrfId.set(brfId, q);
  }

  findEligibleCandidates = jest.fn((limit?: number) => {
    return Promise.resolve(
      limit != null ? this.candidates.slice(0, limit) : this.candidates,
    );
  });

  run = jest.fn((brfIds: string[], opts: { apply: boolean }) => {
    const results = brfIds.map((brfId) => {
      const q = this.queueByBrfId.get(brfId);
      const next = q?.shift();
      if (!next) throw new Error(`FakeRunner: inget köat för ${brfId}`);
      if (next instanceof Error) throw next;
      const candidate = this.candidates.find((c) => c.brfId === brfId);
      return {
        brfId,
        brfName: candidate?.brfName ?? '(okänd)',
        outcome: next.outcome,
        reason: next.reason ?? 'Test',
        applied:
          opts.apply &&
          (next.applied ?? next.outcome === 'ATTRIBUTE_ENRICHMENT'),
        before: {
          status: 'VERIFIED',
          propertyCount: 1,
          buildingCount: 1,
          buildings: [],
          propertiesWithCentroid: 0,
        },
        after: null,
      };
    });
    return Promise.resolve({
      mode: opts.apply ? ('SHARP' as const) : ('DRY_RUN' as const),
      targets: brfIds,
      results,
      counts: {},
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      durationMs: 1,
    });
  });
}

async function createBrf(prisma: PrismaService, suffix: string) {
  return prisma.brf.create({
    data: {
      name: `BRF-134 Testfixtur ${suffix} ${Date.now()}`,
      organisationNumber: `BRF134-${suffix}-${Date.now()}`,
    },
  });
}

async function cleanup(prisma: PrismaService, brfIds: string[]) {
  // Måste köras FÖRE brf-raderingen: en `PopulationRun` har ingen egen FK
  // mot `Brf` (bara indirekt via sina `PopulationRunTarget`-rader, som
  // kaskadraderas när brf:en tas bort) - utan detta lämnas en föräldralös
  // `population_run`-rad kvar i den delade utvecklingsdatabasen för alltid.
  await prisma.populationRun.deleteMany({
    where: { targets: { some: { brfId: { in: brfIds } } } },
  });
  await prisma.brf.deleteMany({ where: { id: { in: brfIds } } });
}

describe('BRF-134: PopulationRunService (integrationstest mot dev-databasen, fejkade runners)', () => {
  let prisma: PrismaService;
  let addressRunner: FakeRunner;
  let registerUnitRunner: FakeRunner;
  let persistence: PhysicalIdentityPersistenceService;
  let service: PopulationRunService;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    // BRF-136: äkta `PhysicalIdentityPersistenceService` för `getStored()`
    // (ren DB-läsning, används av review-aware eligibility) - `resolver`/
    // `propertyLookup` anropas ALDRIG av `getStored()`, oskadliga stubbar.
    persistence = new PhysicalIdentityPersistenceService(
      prisma,
      {} as unknown as PhysicalIdentityService,
      new NoopLantmaterietPropertyLookup(),
    );
  }, 30000);

  beforeEach(() => {
    addressRunner = new FakeRunner();
    registerUnitRunner = new FakeRunner();
    service = new PopulationRunService(
      prisma,
      addressRunner as unknown as PhysicalIdentityReverificationService,
      registerUnitRunner as unknown as RegisterUnitReverificationService,
      persistence,
    );
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  describe('prepare() (STEG 2)', () => {
    it('fryser exakt de kandidater findEligibleCandidates() gav, som PopulationRunTarget-rader', async () => {
      const a = await createBrf(prisma, 'prep-a');
      const b = await createBrf(prisma, 'prep-b');
      addressRunner.candidates = [
        { brfId: a.id, brfName: a.name, propertyCount: 1, buildingCount: 2 },
        { brfId: b.id, brfName: b.name, propertyCount: 2, buildingCount: 0 },
      ];
      try {
        const run = await service.prepare({
          mode: 'ADDRESS_BASED',
          batchSize: 25,
        });
        expect(run.status).toBe('PREPARED');
        expect(run.targetCount).toBe(2);
        expect(run.targets.map((t) => t.brfId).sort()).toEqual(
          [a.id, b.id].sort(),
        );
        expect(run.targets.every((t) => t.status === 'PENDING')).toBe(true);
        // BRF-136: prepare() hämtar nu HELA rå-eligible-listan (utan limit)
        // och skär till batchSize FÖRST EFTER review-aware filtrering - se
        // "BRF-136: Review-aware eligibility" nedan för själva filtreringen.
        expect(addressRunner.findEligibleCandidates).toHaveBeenCalledWith();
      } finally {
        await cleanup(prisma, [a.id, b.id]);
      }
    });

    it('batchSize > MAX_BATCH_SIZE ⇒ avvisas innan något skapas', async () => {
      await expect(
        service.prepare({
          mode: 'ADDRESS_BASED',
          batchSize: MAX_BATCH_SIZE + 1,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('ADDRESS_BASED använder ENDAST addressRunner, REGISTER_UNIT_BASED ENDAST registerUnitRunner', async () => {
      const a = await createBrf(prisma, 'mode-a');
      addressRunner.candidates = [
        { brfId: a.id, brfName: a.name, propertyCount: 1, buildingCount: 1 },
      ];
      try {
        await service.prepare({ mode: 'ADDRESS_BASED', batchSize: 25 });
        expect(addressRunner.findEligibleCandidates).toHaveBeenCalled();
        expect(
          registerUnitRunner.findEligibleCandidates,
        ).not.toHaveBeenCalled();
      } finally {
        await cleanup(prisma, [a.id]);
      }
    });
  });

  describe('runDryRun() / runApply() (STEG 4/5/7)', () => {
    it('apply utan färdig dry-run ⇒ avvisas, ingen skrivning', async () => {
      const a = await createBrf(prisma, 'no-dryrun');
      addressRunner.candidates = [
        { brfId: a.id, brfName: a.name, propertyCount: 1, buildingCount: 1 },
      ];
      try {
        const run = await service.prepare({
          mode: 'ADDRESS_BASED',
          batchSize: 25,
        });
        await expect(service.runApply(run.id)).rejects.toBeInstanceOf(
          BadRequestException,
        );
      } finally {
        await cleanup(prisma, [a.id]);
      }
    });

    it('ATTRIBUTE_ENRICHMENT: dry-run klassificerar, apply applicerar - target blir APPLY_DONE med applied=true', async () => {
      const a = await createBrf(prisma, 'enrich');
      addressRunner.candidates = [
        { brfId: a.id, brfName: a.name, propertyCount: 1, buildingCount: 1 },
      ];
      addressRunner.queueFor(a.id, { outcome: 'ATTRIBUTE_ENRICHMENT' });
      addressRunner.queueFor(a.id, {
        outcome: 'ATTRIBUTE_ENRICHMENT',
        applied: true,
      });
      try {
        const prepared = await service.prepare({
          mode: 'ADDRESS_BASED',
          batchSize: 25,
        });
        const afterDryRun = await service.runDryRun(prepared.id);
        expect(afterDryRun.status).toBe('DRY_RUN_COMPLETED');
        expect(afterDryRun.enrichmentCount).toBe(1);
        expect(afterDryRun.targets[0].status).toBe('DRY_RUN_DONE');

        const afterApply = await service.runApply(prepared.id);
        expect(afterApply.status).toBe('COMPLETED');
        expect(afterApply.targets[0].status).toBe('APPLY_DONE');
        expect(afterApply.targets[0].applied).toBe(true);
      } finally {
        await cleanup(prisma, [a.id]);
      }
    });

    it('STRUCTURAL_CHANGE räknas korrekt i aggregaten (orkestreringsnivå - review-item-skapande testas i BRF-131/132s egna svit)', async () => {
      const a = await createBrf(prisma, 'structural');
      addressRunner.candidates = [
        { brfId: a.id, brfName: a.name, propertyCount: 1, buildingCount: 1 },
      ];
      addressRunner.queueFor(a.id, { outcome: 'STRUCTURAL_CHANGE' });
      addressRunner.queueFor(a.id, {
        outcome: 'STRUCTURAL_CHANGE',
        applied: false,
      });
      try {
        const prepared = await service.prepare({
          mode: 'ADDRESS_BASED',
          batchSize: 25,
        });
        await service.runDryRun(prepared.id);
        const afterApply = await service.runApply(prepared.id);
        expect(afterApply.structuralCount).toBe(1);
        expect(afterApply.targets[0].applied).toBe(false);
      } finally {
        await cleanup(prisma, [a.id]);
      }
    });

    it('IDENTITY_CONFLICT över tröskeln ⇒ SAFETY_BLOCKED vid apply, ingen skrivning görs', async () => {
      const ids: string[] = [];
      const candidates: {
        brfId: string;
        brfName: string;
        propertyCount: number;
        buildingCount: number;
      }[] = [];
      for (let i = 0; i < 5; i++) {
        const b = await createBrf(prisma, `conflict-${i}`);
        ids.push(b.id);
        candidates.push({
          brfId: b.id,
          brfName: b.name,
          propertyCount: 1,
          buildingCount: 1,
        });
      }
      addressRunner.candidates = candidates;
      // 2 av 5 = 40% > 20%-tröskeln.
      addressRunner.queueFor(ids[0], { outcome: 'IDENTITY_CONFLICT' });
      addressRunner.queueFor(ids[1], { outcome: 'IDENTITY_CONFLICT' });
      addressRunner.queueFor(ids[2], { outcome: 'ATTRIBUTE_ENRICHMENT' });
      addressRunner.queueFor(ids[3], { outcome: 'ATTRIBUTE_ENRICHMENT' });
      addressRunner.queueFor(ids[4], { outcome: 'NO_CHANGE' });
      try {
        const prepared = await service.prepare({
          mode: 'ADDRESS_BASED',
          batchSize: 25,
        });
        await service.runDryRun(prepared.id);
        const afterApply = await service.runApply(prepared.id);
        expect(afterApply.status).toBe('SAFETY_BLOCKED');
        expect(afterApply.failureReason).toContain('IDENTITY_CONFLICT');
        // Inget apply-anrop skall ha skett - run() anropades bara EN gång per mål (dry-run).
        expect(addressRunner.run).toHaveBeenCalledTimes(5);
      } finally {
        await cleanup(prisma, ids);
      }
    });

    it('en terminal run (SAFETY_BLOCKED) kan aldrig återupptas implicit', async () => {
      const ids: string[] = [];
      const candidates: {
        brfId: string;
        brfName: string;
        propertyCount: number;
        buildingCount: number;
      }[] = [];
      for (let i = 0; i < 5; i++) {
        const b = await createBrf(prisma, `terminal-${i}`);
        ids.push(b.id);
        candidates.push({
          brfId: b.id,
          brfName: b.name,
          propertyCount: 1,
          buildingCount: 1,
        });
      }
      addressRunner.candidates = candidates;
      for (const id of ids)
        addressRunner.queueFor(id, { outcome: 'IDENTITY_CONFLICT' });
      try {
        const prepared = await service.prepare({
          mode: 'ADDRESS_BASED',
          batchSize: 25,
        });
        await service.runDryRun(prepared.id);
        const blocked = await service.runApply(prepared.id);
        expect(blocked.status).toBe('SAFETY_BLOCKED');

        await expect(service.runDryRun(prepared.id)).rejects.toBeInstanceOf(
          ConflictException,
        );
        await expect(service.runApply(prepared.id)).rejects.toBeInstanceOf(
          ConflictException,
        );
      } finally {
        await cleanup(prisma, ids);
      }
    });
  });

  describe('Resume (STEG 8)', () => {
    it('en process som avbryts mellan mål (1 av 3 redan klart i DB) återupptas korrekt - det redan klara målet omprocessas ALDRIG', async () => {
      // Simulerar den REALISTISKA krasch-situationen: en tidigare process-
      // instans hann skriva klart mål 1:s `PopulationRunTarget`-rad (atomärt,
      // per mål) innan den dog - mål 2/3 står kvar som PENDING precis som de
      // frystes vid `prepare()`. Detta är exakt det tillstånd en riktig
      // backend-omstart mitt i en körning skulle lämna, till skillnad från
      // att låta ett köat fel simulera "krasch" (vilket bara triggar
      // orkestrerarens EGEN, redan avsedda per-mål-felisolering - se STEG 16
      // "ett fel på ETT mål får aldrig stoppa resten av batchen" - inte en
      // extern processkrasch).
      const ids: string[] = [];
      const candidates: {
        brfId: string;
        brfName: string;
        propertyCount: number;
        buildingCount: number;
      }[] = [];
      for (let i = 0; i < 3; i++) {
        const b = await createBrf(prisma, `resume-${i}`);
        ids.push(b.id);
        candidates.push({
          brfId: b.id,
          brfName: b.name,
          propertyCount: 1,
          buildingCount: 1,
        });
      }
      addressRunner.candidates = candidates;
      try {
        const prepared = await service.prepare({
          mode: 'ADDRESS_BASED',
          batchSize: 25,
        });
        // Simulera att en tidigare, nu död processinstans redan hann
        // slutföra mål 1 innan den avbröts.
        await prisma.populationRunTarget.updateMany({
          where: { runId: prepared.id, brfId: ids[0] },
          data: {
            status: 'DRY_RUN_DONE',
            dryRunClassification: 'ATTRIBUTE_ENRICHMENT',
            dryRunReason: 'Från en tidigare körning',
            dryRunAt: new Date(),
          },
        });

        addressRunner.queueFor(ids[1], { outcome: 'NO_CHANGE' });
        addressRunner.queueFor(ids[2], { outcome: 'STRUCTURAL_CHANGE' });
        const afterResume = await service.runDryRun(prepared.id);

        expect(afterResume.status).toBe('DRY_RUN_COMPLETED');
        // Endast mål 2 och 3 (de facto PENDING) kördes - mål 1 rördes ALDRIG.
        expect(addressRunner.run).toHaveBeenCalledTimes(2);
        expect(addressRunner.run).not.toHaveBeenCalledWith([ids[0]], {
          apply: false,
        });
        const finalTarget1 = afterResume.targets.find(
          (t) => t.brfId === ids[0],
        )!;
        expect(finalTarget1.dryRunClassification).toBe('ATTRIBUTE_ENRICHMENT');
        expect(finalTarget1.dryRunReason).toBe('Från en tidigare körning'); // oförändrat, inte omkört.
      } finally {
        await cleanup(prisma, ids);
      }
    });

    it('apply kan återupptas: ett mål redan APPLY_DONE (från en tidigare, nu död processinstans) körs aldrig om', async () => {
      const ids: string[] = [];
      const candidates: {
        brfId: string;
        brfName: string;
        propertyCount: number;
        buildingCount: number;
      }[] = [];
      for (let i = 0; i < 2; i++) {
        const b = await createBrf(prisma, `resume-apply-${i}`);
        ids.push(b.id);
        candidates.push({
          brfId: b.id,
          brfName: b.name,
          propertyCount: 1,
          buildingCount: 1,
        });
      }
      addressRunner.candidates = candidates;
      addressRunner.queueFor(ids[0], { outcome: 'ATTRIBUTE_ENRICHMENT' });
      addressRunner.queueFor(ids[1], { outcome: 'ATTRIBUTE_ENRICHMENT' });
      try {
        const prepared = await service.prepare({
          mode: 'ADDRESS_BASED',
          batchSize: 25,
        });
        await service.runDryRun(prepared.id);

        // Simulera att en tidigare processinstans redan hann apply-behandla
        // mål 1 (och verkligen skriva - `applied: true`) innan den avbröts.
        await prisma.populationRunTarget.updateMany({
          where: { runId: prepared.id, brfId: ids[0] },
          data: {
            status: 'APPLY_DONE',
            applyClassification: 'ATTRIBUTE_ENRICHMENT',
            applyReason: 'Från en tidigare körning',
            applied: true,
            appliedAt: new Date(),
          },
        });

        addressRunner.run.mockClear();
        addressRunner.queueFor(ids[1], {
          outcome: 'ATTRIBUTE_ENRICHMENT',
          applied: true,
        });
        const resumedApply = await service.runApply(prepared.id);
        expect(resumedApply.status).toBe('COMPLETED');
        // Endast mål 2 (fortfarande DRY_RUN_DONE) apply-kördes - mål 1 rördes ALDRIG.
        expect(addressRunner.run).toHaveBeenCalledTimes(1);
        expect(addressRunner.run).toHaveBeenCalledWith([ids[1]], {
          apply: true,
        });
        const finalTarget0 = resumedApply.targets.find(
          (t) => t.brfId === ids[0],
        )!;
        expect(finalTarget0.applyReason).toBe('Från en tidigare körning'); // oförändrat, inte omapplicerat.
      } finally {
        await cleanup(prisma, ids);
      }
    });
  });

  describe('Target-scoping (ingen skrivning utanför frusna mål)', () => {
    it('run() anropas ALDRIG med ett brfId utanför det frusna target-setet', async () => {
      const target = await createBrf(prisma, 'scoped-target');
      const bystander = await createBrf(prisma, 'scoped-bystander');
      addressRunner.candidates = [
        {
          brfId: target.id,
          brfName: target.name,
          propertyCount: 1,
          buildingCount: 1,
        },
      ];
      addressRunner.queueFor(target.id, { outcome: 'ATTRIBUTE_ENRICHMENT' });
      addressRunner.queueFor(target.id, {
        outcome: 'ATTRIBUTE_ENRICHMENT',
        applied: true,
      });
      try {
        const prepared = await service.prepare({
          mode: 'ADDRESS_BASED',
          batchSize: 25,
        });
        await service.runDryRun(prepared.id);
        await service.runApply(prepared.id);
        for (const call of addressRunner.run.mock.calls) {
          const brfIds = call[0];
          expect(brfIds).not.toContain(bystander.id);
        }
      } finally {
        await cleanup(prisma, [target.id, bystander.id]);
      }
    });
  });

  describe('listRuns() / getRun() (STEG 10)', () => {
    it('listar skapade runs, senaste först', async () => {
      const a = await createBrf(prisma, 'list-a');
      addressRunner.candidates = [
        { brfId: a.id, brfName: a.name, propertyCount: 1, buildingCount: 1 },
      ];
      try {
        const run = await service.prepare({
          mode: 'ADDRESS_BASED',
          batchSize: 25,
        });
        const runs = await service.listRuns();
        expect(runs.some((r) => r.id === run.id)).toBe(true);
      } finally {
        await cleanup(prisma, [a.id]);
      }
    });
  });

  describe('BRF-136: Review-aware eligibility', () => {
    const ADDRESS_SOURCE = 'Lantmäteriet Belägenhetsadress Direkt v4.2';

    async function createIdentityFixture(suffix: string) {
      const brf = await createBrf(prisma, suffix);
      await prisma.brfPhysicalAddress.create({
        data: {
          brfId: brf.id,
          status: 'VERIFIED',
          addressSource: ADDRESS_SOURCE,
          lastCheckOutcome: 'VERIFIED',
          firstVerifiedAt: new Date(),
          lastVerifiedAt: new Date(),
          properties: {
            create: [
              {
                lantmaterietObjectId: `prop-${suffix}-${Date.now()}`,
                designation: `Testtrakt ${suffix}`,
              },
            ],
          },
        },
      });
      return brf;
    }

    async function currentFingerprintFor(brfId: string): Promise<string> {
      const identity = await persistence.getStored(brfId);
      return computeIdentityFingerprint(identity);
    }

    async function seedReviewItem(opts: {
      brfId: string;
      verificationMode: 'ADDRESS_BASED' | 'REGISTER_UNIT_BASED';
      status: 'OPEN' | 'APPROVED' | 'REJECTED' | 'STALE' | 'SUPERSEDED';
      currentFingerprint: string;
    }) {
      const minimalIdentity: PhysicalIdentity = {
        brfId: opts.brfId,
        status: 'VERIFIED',
        primaryAddress: null,
        properties: [],
        buildings: [],
        addresses: [],
        provenance: {
          addressSource: ADDRESS_SOURCE,
          propertySource: null,
          buildingSource: null,
          resolvedAt: new Date().toISOString(),
        },
        notes: [],
        applied: false,
      };
      return prisma.physicalIdentityReviewItem.create({
        data: {
          brfId: opts.brfId,
          verificationMode: opts.verificationMode,
          classification: 'STRUCTURAL_CHANGE',
          status: opts.status,
          currentSnapshot: minimalIdentity as never,
          proposedSnapshot: minimalIdentity as never,
          currentFingerprint: opts.currentFingerprint,
          proposedFingerprint: 'irrelevant-for-test',
          reason: 'BRF-136 testfixtur',
          reviewVersion: 'irrelevant-for-test',
        },
      });
    }

    it('OPEN review + samma läge + aktuell fingerprint matchar ⇒ exkluderad (REVIEW_PENDING)', async () => {
      const brf = await createIdentityFixture('review-pending');
      const fp = await currentFingerprintFor(brf.id);
      addressRunner.candidates = [
        {
          brfId: brf.id,
          brfName: brf.name,
          propertyCount: 1,
          buildingCount: 0,
        },
      ];
      try {
        await seedReviewItem({
          brfId: brf.id,
          verificationMode: 'ADDRESS_BASED',
          status: 'OPEN',
          currentFingerprint: fp,
        });
        const run = await service.prepare({
          mode: 'ADDRESS_BASED',
          batchSize: 25,
        });
        expect(run.targetCount).toBe(0);
        expect(run.eligibilitySummary).toEqual({
          rawEligibleCount: 1,
          reviewPendingExcludedCount: 1,
          effectiveEligibleCount: 0,
        });
        // Ett run med 0 mål har INGEN `PopulationRunTarget`-rad att relatera
        // via - `cleanup()`s relationsbaserade radering hittar det aldrig.
        // Explicit ID-radering krävs för DENNA typ av run (BRF-091-mönstret:
        // en explicit ID är alltid säkrast när en heuristik inte räcker).
        await prisma.populationRun.deleteMany({ where: { id: run.id } });
      } finally {
        await cleanup(prisma, [brf.id]);
      }
    });

    it('OPEN review i ANDRA läget blockerar INTE detta lägets population (mode-isolering, riktning 1: ADDRESS_BASED-review blockerar inte REGISTER_UNIT_BASED)', async () => {
      const brf = await createIdentityFixture('mode-iso-1');
      const fp = await currentFingerprintFor(brf.id);
      registerUnitRunner.candidates = [
        {
          brfId: brf.id,
          brfName: brf.name,
          propertyCount: 1,
          buildingCount: 0,
        },
      ];
      try {
        await seedReviewItem({
          brfId: brf.id,
          verificationMode: 'ADDRESS_BASED',
          status: 'OPEN',
          currentFingerprint: fp,
        });
        const run = await service.prepare({
          mode: 'REGISTER_UNIT_BASED',
          batchSize: 25,
        });
        expect(run.targetCount).toBe(1);
        expect(run.eligibilitySummary.reviewPendingExcludedCount).toBe(0);
      } finally {
        await cleanup(prisma, [brf.id]);
      }
    });

    it('OPEN review i ANDRA läget blockerar INTE detta lägets population (mode-isolering, riktning 2: REGISTER_UNIT_BASED-review blockerar inte ADDRESS_BASED)', async () => {
      const brf = await createIdentityFixture('mode-iso-2');
      const fp = await currentFingerprintFor(brf.id);
      addressRunner.candidates = [
        {
          brfId: brf.id,
          brfName: brf.name,
          propertyCount: 1,
          buildingCount: 0,
        },
      ];
      try {
        await seedReviewItem({
          brfId: brf.id,
          verificationMode: 'REGISTER_UNIT_BASED',
          status: 'OPEN',
          currentFingerprint: fp,
        });
        const run = await service.prepare({
          mode: 'ADDRESS_BASED',
          batchSize: 25,
        });
        expect(run.targetCount).toBe(1);
        expect(run.eligibilitySummary.reviewPendingExcludedCount).toBe(0);
      } finally {
        await cleanup(prisma, [brf.id]);
      }
    });

    it('OPEN review med INAKTUELL (stale) fingerprint blockerar INTE - behandlas inte som en aktuell REVIEW_PENDING', async () => {
      const brf = await createIdentityFixture('stale-fp');
      addressRunner.candidates = [
        {
          brfId: brf.id,
          brfName: brf.name,
          propertyCount: 1,
          buildingCount: 0,
        },
      ];
      try {
        await seedReviewItem({
          brfId: brf.id,
          verificationMode: 'ADDRESS_BASED',
          status: 'OPEN',
          currentFingerprint: 'en-helt-annan-inaktuell-fingerprint',
        });
        const run = await service.prepare({
          mode: 'ADDRESS_BASED',
          batchSize: 25,
        });
        expect(run.targetCount).toBe(1);
        expect(run.eligibilitySummary.reviewPendingExcludedCount).toBe(0);
      } finally {
        await cleanup(prisma, [brf.id]);
      }
    });

    it.each(['APPROVED', 'REJECTED', 'STALE', 'SUPERSEDED'] as const)(
      '%s granskningsstatus är INTE en permanent blockerare - BRF blir eligible igen',
      async (status) => {
        const brf = await createIdentityFixture(`terminal-${status}`);
        const fp = await currentFingerprintFor(brf.id);
        addressRunner.candidates = [
          {
            brfId: brf.id,
            brfName: brf.name,
            propertyCount: 1,
            buildingCount: 0,
          },
        ];
        try {
          await seedReviewItem({
            brfId: brf.id,
            verificationMode: 'ADDRESS_BASED',
            status,
            currentFingerprint: fp,
          });
          const run = await service.prepare({
            mode: 'ADDRESS_BASED',
            batchSize: 25,
          });
          expect(run.targetCount).toBe(1);
          expect(run.eligibilitySummary.reviewPendingExcludedCount).toBe(0);
        } finally {
          await cleanup(prisma, [brf.id]);
        }
      },
    );

    it('inget review item alls ⇒ normal eligibility, oförändrat beteende', async () => {
      const brf = await createIdentityFixture('no-review');
      addressRunner.candidates = [
        {
          brfId: brf.id,
          brfName: brf.name,
          propertyCount: 1,
          buildingCount: 0,
        },
      ];
      try {
        const run = await service.prepare({
          mode: 'ADDRESS_BASED',
          batchSize: 25,
        });
        expect(run.targetCount).toBe(1);
        expect(run.eligibilitySummary).toEqual({
          rawEligibleCount: 1,
          reviewPendingExcludedCount: 0,
          effectiveEligibleCount: 1,
        });
      } finally {
        await cleanup(prisma, [brf.id]);
      }
    });

    it('ett review item som skapas EFTER prepare() ändrar INTE det redan frusna målsetet (shrinking-target safety gäller oförändrat)', async () => {
      const brf = await createIdentityFixture('post-prepare-review');
      addressRunner.candidates = [
        {
          brfId: brf.id,
          brfName: brf.name,
          propertyCount: 1,
          buildingCount: 0,
        },
      ];
      try {
        const run = await service.prepare({
          mode: 'ADDRESS_BASED',
          batchSize: 25,
        });
        expect(run.targetCount).toBe(1);

        // Ett nytt OPEN review-item dyker upp EFTER frysningen (t.ex. skapat
        // av en helt annan, samtidig BRF-131/132-körning).
        const fp = await currentFingerprintFor(brf.id);
        await seedReviewItem({
          brfId: brf.id,
          verificationMode: 'ADDRESS_BASED',
          status: 'OPEN',
          currentFingerprint: fp,
        });

        const reloaded = await service.getRun(run.id);
        expect(reloaded.targetCount).toBe(1);
        expect(reloaded.targets.map((t) => t.brfId)).toEqual([brf.id]);
      } finally {
        await cleanup(prisma, [brf.id]);
      }
    });

    it('review-lookup är EN batchad fråga oavsett kandidatantal (ingen N+1)', async () => {
      const brfs = await Promise.all(
        [0, 1, 2, 3, 4].map((i) => createIdentityFixture(`n-plus-one-${i}`)),
      );
      addressRunner.candidates = brfs.map((b) => ({
        brfId: b.id,
        brfName: b.name,
        propertyCount: 1,
        buildingCount: 0,
      }));
      const spy = jest.spyOn(prisma.physicalIdentityReviewItem, 'findMany');
      try {
        const run = await service.prepare({
          mode: 'ADDRESS_BASED',
          batchSize: 25,
        });
        expect(run.targetCount).toBe(5);
        expect(spy).toHaveBeenCalledTimes(1);
      } finally {
        spy.mockRestore();
        await cleanup(
          prisma,
          brfs.map((b) => b.id),
        );
      }
    });

    it('eligibility-beräkningen gör inga skrivningar mot review-kön (0 create/update)', async () => {
      const brf = await createIdentityFixture('no-writes-during-eligibility');
      const fp = await currentFingerprintFor(brf.id);
      addressRunner.candidates = [
        {
          brfId: brf.id,
          brfName: brf.name,
          propertyCount: 1,
          buildingCount: 0,
        },
      ];
      const createSpy = jest.spyOn(prisma.physicalIdentityReviewItem, 'create');
      const updateSpy = jest.spyOn(prisma.physicalIdentityReviewItem, 'update');
      try {
        await seedReviewItem({
          brfId: brf.id,
          verificationMode: 'ADDRESS_BASED',
          status: 'OPEN',
          currentFingerprint: fp,
        });
        createSpy.mockClear();
        const run = await service.prepare({
          mode: 'ADDRESS_BASED',
          batchSize: 25,
        });
        expect(createSpy).not.toHaveBeenCalled();
        expect(updateSpy).not.toHaveBeenCalled();
        // Kandidaten exkluderas (REVIEW_PENDING) ⇒ run har 0 mål och saknar
        // därmed en `PopulationRunTarget`-rad att relatera via - se
        // motsvarande kommentar i testet ovan.
        await prisma.populationRun.deleteMany({ where: { id: run.id } });
      } finally {
        createSpy.mockRestore();
        updateSpy.mockRestore();
        await cleanup(prisma, [brf.id]);
      }
    });

    it('getEligibilitySummary() är read-only och skapar inget PopulationRun', async () => {
      const brf = await createIdentityFixture('summary-read-only');
      addressRunner.candidates = [
        {
          brfId: brf.id,
          brfName: brf.name,
          propertyCount: 1,
          buildingCount: 0,
        },
      ];
      try {
        const before = await prisma.populationRun.count();
        const summary = await service.getEligibilitySummary('ADDRESS_BASED');
        const after = await prisma.populationRun.count();
        expect(summary.rawEligibleCount).toBe(1);
        expect(summary.effectiveEligibleCount).toBe(1);
        expect(after).toBe(before);
      } finally {
        await cleanup(prisma, [brf.id]);
      }
    });
  });
});
