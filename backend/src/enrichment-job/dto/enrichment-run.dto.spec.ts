import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  EnrichmentPreflightDto,
  StartEnrichmentRunDto,
} from './enrichment-run.dto';

/**
 * BRF-064 DEL 7/STOPPREGEL: regressionstest för det uttryckliga beslutet att
 * höja `MAX_BRF_IDS_PER_RUN` från 150 (BRF-063) till EXAKT 300 (BRF-064:s
 * egen, uttryckligt godkända 300-BRF-körning, se STOPPREGEL "ingen run
 * >300 BRF"). Verifierar båda gränserna direkt mot class-validator (samma
 * mekanism `ValidationPipe` kör vid HTTP-gränsen) - ingen gissning om vad
 * som faktiskt valideras.
 */
describe('EnrichmentPreflightDto/StartEnrichmentRunDto - BRF-064: taket är EXAKT 300', () => {
  const ids300 = Array.from({ length: 300 }, (_, i) => `brf-${i}`);
  const ids301 = Array.from({ length: 301 }, (_, i) => `brf-${i}`);

  it('EnrichmentPreflightDto: exakt 300 brfIds är giltigt', async () => {
    const dto = plainToInstance(EnrichmentPreflightDto, { brfIds: ids300 });
    const errors = await validate(dto);
    expect(errors).toHaveLength(0);
  });

  it('EnrichmentPreflightDto: 301 brfIds avvisas (taket är INTE höjt obegränsat)', async () => {
    const dto = plainToInstance(EnrichmentPreflightDto, { brfIds: ids301 });
    const errors = await validate(dto);
    expect(errors).toHaveLength(1);
    expect(errors[0].constraints).toHaveProperty('arrayMaxSize');
  });

  it('StartEnrichmentRunDto: exakt 300 brfIds är giltigt', async () => {
    const dto = plainToInstance(StartEnrichmentRunDto, { brfIds: ids300 });
    const errors = await validate(dto);
    expect(errors).toHaveLength(0);
  });

  it('StartEnrichmentRunDto: 301 brfIds avvisas', async () => {
    const dto = plainToInstance(StartEnrichmentRunDto, { brfIds: ids301 });
    const errors = await validate(dto);
    expect(errors).toHaveLength(1);
    expect(errors[0].constraints).toHaveProperty('arrayMaxSize');
  });

  it('BRF-064 DEL 9-11: braveEligibleBrfIds är valfritt - utelämnat betyder ingen begränsning', async () => {
    const dtoWithout = plainToInstance(StartEnrichmentRunDto, {
      brfIds: ['brf-1', 'brf-2'],
    });
    expect(await validate(dtoWithout)).toHaveLength(0);

    const dtoWith = plainToInstance(StartEnrichmentRunDto, {
      brfIds: ['brf-1', 'brf-2'],
      braveEligibleBrfIds: ['brf-1'],
    });
    expect(await validate(dtoWith)).toHaveLength(0);
  });
});
