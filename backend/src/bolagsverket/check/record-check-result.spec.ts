import { CheckResultWriter, recordCheckResult } from './record-check-result';

function makeWriter(): { writer: CheckResultWriter; upsert: jest.Mock } {
  const upsert = jest.fn().mockResolvedValue(undefined);
  return { writer: { bolagsverketCheckResult: { upsert } }, upsert };
}

const NOW = new Date('2026-08-15T10:00:00.000Z');

const ZERO_COUNTS = {
  sameCount: 0,
  differentCount: 0,
  remoteOnlyCount: 0,
  localOnlyCount: 0,
  bothEmptyCount: 0,
  differingFieldCount: 0,
  nameDifferent: false,
  careOfDifferent: false,
  addressDifferentCount: 0,
};

describe('recordCheckResult', () => {
  it('sätter lastSucceededAt (create OCH update) vid lyckad kontroll, med fältnivåräknarna', async () => {
    const { writer, upsert } = makeWriter();
    await recordCheckResult(
      writer,
      {
        brfId: 'brf-1',
        succeeded: true,
        outcome: 'HAS_DIFFERENT',
        sameCount: 3,
        differentCount: 2,
        remoteOnlyCount: 1,
        localOnlyCount: 1,
        bothEmptyCount: 0,
        differingFieldCount: 3,
        nameDifferent: true,
        careOfDifferent: false,
        addressDifferentCount: 2,
      },
      NOW,
    );
    expect(upsert).toHaveBeenCalledWith({
      where: { brfId: 'brf-1' },
      create: {
        brfId: 'brf-1',
        lastAttemptedAt: NOW,
        lastSucceededAt: NOW,
        outcome: 'HAS_DIFFERENT',
        sameCount: 3,
        differentCount: 2,
        remoteOnlyCount: 1,
        localOnlyCount: 1,
        bothEmptyCount: 0,
        differingFieldCount: 3,
        nameDifferent: true,
        careOfDifferent: false,
        addressDifferentCount: 2,
        errorMessage: null,
      },
      update: {
        lastAttemptedAt: NOW,
        lastSucceededAt: NOW,
        outcome: 'HAS_DIFFERENT',
        sameCount: 3,
        differentCount: 2,
        remoteOnlyCount: 1,
        localOnlyCount: 1,
        bothEmptyCount: 0,
        differingFieldCount: 3,
        nameDifferent: true,
        careOfDifferent: false,
        addressDifferentCount: 2,
        errorMessage: null,
      },
    });
  });

  it(
    'vid misslyckad kontroll (CHECK_ERROR): create sätter lastSucceededAt=null och alla räknare 0, ' +
      'update saknar NYCKELN lastSucceededAt helt (exakt objektmatchning bevisar frånvaron)',
    async () => {
      const { writer, upsert } = makeWriter();
      await recordCheckResult(
        writer,
        {
          brfId: 'brf-1',
          succeeded: false,
          outcome: 'CHECK_ERROR',
          errorMessage: 'nätverksfel',
        },
        NOW,
      );
      expect(upsert).toHaveBeenCalledWith({
        where: { brfId: 'brf-1' },
        create: {
          brfId: 'brf-1',
          lastAttemptedAt: NOW,
          lastSucceededAt: null,
          outcome: 'CHECK_ERROR',
          ...ZERO_COUNTS,
          errorMessage: 'nätverksfel',
        },
        update: {
          lastAttemptedAt: NOW,
          outcome: 'CHECK_ERROR',
          ...ZERO_COUNTS,
          errorMessage: 'nätverksfel',
        },
      });
    },
  );

  it('samtliga räknare och errorMessage defaultar till 0/null om utelämnade', async () => {
    const { writer, upsert } = makeWriter();
    await recordCheckResult(
      writer,
      { brfId: 'brf-1', succeeded: true, outcome: 'NO_DIFFERENCES' },
      NOW,
    );
    expect(upsert).toHaveBeenCalledWith({
      where: { brfId: 'brf-1' },
      create: {
        brfId: 'brf-1',
        lastAttemptedAt: NOW,
        lastSucceededAt: NOW,
        outcome: 'NO_DIFFERENCES',
        ...ZERO_COUNTS,
        errorMessage: null,
      },
      update: {
        lastAttemptedAt: NOW,
        lastSucceededAt: NOW,
        outcome: 'NO_DIFFERENCES',
        ...ZERO_COUNTS,
        errorMessage: null,
      },
    });
  });
});
