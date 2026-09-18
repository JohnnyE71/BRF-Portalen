import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  runDesignationRecoveryProbe,
  DesignationCandidate,
  LookupFn,
} from './designation-recovery-probe';
import { FastighetsindelningFeatureCollection } from '../fastighetsindelning.dto';

function fc(
  features: FastighetsindelningFeatureCollection['features'],
): FastighetsindelningFeatureCollection {
  return { type: 'FeatureCollection', features };
}

function feature(objektidentitet: string, registerenhetsreferens: string) {
  return {
    type: 'Feature' as const,
    geometry: null,
    properties: { objektidentitet, registerenhetsreferens },
  };
}

const noSleep = () => Promise.resolve();

describe('BRF-124 STEG 16: runDesignationRecoveryProbe (ren logik, ingen persist)', () => {
  it('EXACT_MATCH när uppslaget ger exakt en feature', async () => {
    const candidates: DesignationCandidate[] = [
      {
        brfId: 'b1',
        rawSnippet: 'fastigheten Täckdiket 3',
        knownMunicipality: 'Göteborg',
      },
    ];
    const lookup: LookupFn = () =>
      Promise.resolve(fc([feature('obj-1', 'reg-1')]));
    const report = await runDesignationRecoveryProbe(
      candidates,
      lookup,
      0,
      noSleep,
    );
    expect(report.exactMatch).toBe(1);
    expect(report.potentialRecoveryCount).toBe(1);
    expect(report.results[0].objektidentitet).toBe('obj-1');
  });

  it('NO_MATCH när uppslaget ger 0 features', async () => {
    const candidates: DesignationCandidate[] = [
      {
        brfId: 'b1',
        rawSnippet: 'fastigheten Ickeexisterande 999',
        knownMunicipality: 'Göteborg',
      },
    ];
    const lookup: LookupFn = () => Promise.resolve(fc([]));
    const report = await runDesignationRecoveryProbe(
      candidates,
      lookup,
      0,
      noSleep,
    );
    expect(report.noMatch).toBe(1);
    expect(report.potentialRecoveryCount).toBe(0);
  });

  it('AMBIGUOUS när uppslaget ger fler än en feature - räknas ALDRIG som recovery', async () => {
    const candidates: DesignationCandidate[] = [
      {
        brfId: 'b1',
        rawSnippet: 'fastigheten Järnbrott 12',
        knownMunicipality: 'Göteborg',
      },
    ];
    const lookup: LookupFn = () =>
      Promise.resolve(
        fc([feature('obj-1', 'reg-1'), feature('obj-2', 'reg-2')]),
      );
    const report = await runDesignationRecoveryProbe(
      candidates,
      lookup,
      0,
      noSleep,
    );
    expect(report.ambiguous).toBe(1);
    expect(report.potentialRecoveryCount).toBe(0);
  });

  it('INVALID_EXTRACTION för en sträng utan avslutande tal - inget uppslag görs alls', async () => {
    const candidates: DesignationCandidate[] = [
      {
        brfId: 'b1',
        rawSnippet: 'BRF Viiduren',
        knownMunicipality: 'Göteborg',
      },
    ];
    const lookup = jest.fn();
    const report = await runDesignationRecoveryProbe(
      candidates,
      lookup,
      0,
      noSleep,
    );
    expect(report.results[0].verdict).toBe('INVALID_EXTRACTION');
    expect(report.validExtractions).toBe(0);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('NO_MUNICIPALITY när BRF:en saknar en känd kommun - inget uppslag görs (ingen gissning)', async () => {
    const candidates: DesignationCandidate[] = [
      {
        brfId: 'b1',
        rawSnippet: 'fastigheten Täckdiket 3',
        knownMunicipality: null,
      },
    ];
    const lookup = jest.fn();
    const report = await runDesignationRecoveryProbe(
      candidates,
      lookup,
      0,
      noSleep,
    );
    expect(report.results[0].verdict).toBe('NO_MUNICIPALITY');
    expect(report.validExtractions).toBe(1);
    expect(report.lookupAttempted).toBe(0);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('ERROR fångas per kandidat utan att avbryta resten av körningen', async () => {
    const candidates: DesignationCandidate[] = [
      {
        brfId: 'b1',
        rawSnippet: 'fastigheten A 1',
        knownMunicipality: 'Göteborg',
      },
      {
        brfId: 'b2',
        rawSnippet: 'fastigheten B 2',
        knownMunicipality: 'Göteborg',
      },
    ];
    let call = 0;
    const lookup: LookupFn = () => {
      call += 1;
      if (call === 1) return Promise.reject(new Error('simulerat nätverksfel'));
      return Promise.resolve(fc([feature('obj-2', 'reg-2')]));
    };
    const report = await runDesignationRecoveryProbe(
      candidates,
      lookup,
      0,
      noSleep,
    );
    expect(report.results[0].verdict).toBe('ERROR');
    expect(report.results[0].errorMessage).toContain('simulerat nätverksfel');
    expect(report.results[1].verdict).toBe('EXACT_MATCH');
    expect(report.error).toBe(1);
    expect(report.exactMatch).toBe(1);
  });

  it('lookup anropas med versaliserad kommun/trakt och korrekt block/enhet-uppdelning', async () => {
    const candidates: DesignationCandidate[] = [
      {
        brfId: 'b1',
        rawSnippet: 'Göteborg Tuve 10:120',
        knownMunicipality: 'Göteborg',
      },
    ];
    const lookup = jest.fn().mockResolvedValue(fc([feature('obj-1', 'reg-1')]));
    await runDesignationRecoveryProbe(candidates, lookup, 0, noSleep);
    expect(lookup).toHaveBeenCalledWith('Göteborg', 'TUVE', 120, '10');
  });

  it('respekterar delayMs mellan varje anrop (rate limit)', async () => {
    const candidates: DesignationCandidate[] = [
      {
        brfId: 'b1',
        rawSnippet: 'fastigheten A 1',
        knownMunicipality: 'Göteborg',
      },
      {
        brfId: 'b2',
        rawSnippet: 'fastigheten B 2',
        knownMunicipality: 'Göteborg',
      },
    ];
    const sleepCalls: number[] = [];
    const lookup: LookupFn = () => Promise.resolve(fc([]));
    await runDesignationRecoveryProbe(candidates, lookup, 2200, (ms) => {
      sleepCalls.push(ms);
      return Promise.resolve();
    });
    expect(sleepCalls).toEqual([2200, 2200]);
  });

  it('strukturellt: modulen importerar ingen Prisma/persistensklass - skriver ingenting', () => {
    const text = readFileSync(
      join(__dirname, 'designation-recovery-probe.ts'),
      'utf8',
    );
    expect(/PrismaService|@prisma\/client|prisma\./i.test(text)).toBe(false);
  });
});
