import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  ListPopulationRunsDto,
  PreviewPopulationDiscoveryDto,
  StartPopulationDiscoveryDto,
} from './population-discovery.dto';

/**
 * BRF-019H DEL 2/14: verifierar att kommunnormaliseringen (§DEL 2, se
 * municipality-normalize.ts) faktiskt sker vid HTTP-gränsen - dvs. det
 * ValidationPipe (`transform: true`, se main.ts) verkligen kör innan
 * kontrollern anropar servicen. Testar `plainToInstance` direkt (samma
 * mekanism Nest använder internt) - inget nytt testramverk/supertest
 * behövs.
 */
describe('Population Discovery DTO:er - kommunnormalisering (BRF-019H DEL 2)', () => {
  it('PreviewPopulationDiscoveryDto normaliserar mellanslag och case', () => {
    const dto = plainToInstance(PreviewPopulationDiscoveryDto, {
      municipality: '  mölndal  ',
    });
    expect(dto.municipality).toBe('Mölndal');
  });

  it('StartPopulationDiscoveryDto normaliserar VERSALER', () => {
    const dto = plainToInstance(StartPopulationDiscoveryDto, {
      municipality: 'PARTILLE',
    });
    expect(dto.municipality).toBe('Partille');
  });

  it('ListPopulationRunsDto normaliserar det valfria municipality-filtret', () => {
    const dto = plainToInstance(ListPopulationRunsDto, {
      municipality: 'göteborg',
    });
    expect(dto.municipality).toBe('Göteborg');
  });

  it('ListPopulationRunsDto tillåter municipality att utelämnas helt', async () => {
    const dto = plainToInstance(ListPopulationRunsDto, {});
    const errors = await validate(dto);
    expect(errors).toHaveLength(0);
    expect(dto.municipality).toBeUndefined();
  });

  it('normaliseringen ändrar aldrig bokstäverna - redan korrekt indata går igenom oförändrad', () => {
    const dto = plainToInstance(PreviewPopulationDiscoveryDto, {
      municipality: 'Mölndal',
    });
    expect(dto.municipality).toBe('Mölndal');
  });
});
