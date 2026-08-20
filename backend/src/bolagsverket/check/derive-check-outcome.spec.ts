import {
  BrfComparisonResult,
  FieldComparison,
} from '../diff/brf-comparison.types';
import { deriveCheckOutcome } from './derive-check-outcome';

function makeResult(
  fields: FieldComparison[],
  identityConflict = false,
): BrfComparisonResult {
  return {
    brfId: 'brf-1',
    brfName: 'Test',
    localOrganisationNumber: '757200-9186',
    queriedOrganisationNumber: '7572009186',
    identityConflict,
    fields,
  };
}

function field(
  field: string,
  status: FieldComparison['status'],
): FieldComparison {
  return { field, localValue: null, remoteValue: null, status };
}

const EMPTY_CATEGORIES = {
  nameDifferent: false,
  careOfDifferent: false,
  addressDifferentCount: 0,
};

describe('deriveCheckOutcome', () => {
  it('NO_DIFFERENCES när allt är SAME/BOTH_EMPTY', () => {
    const result = makeResult([
      field('name', 'SAME'),
      field('municipality', 'BOTH_EMPTY'),
    ]);
    expect(deriveCheckOutcome(result)).toEqual({
      outcome: 'NO_DIFFERENCES',
      sameCount: 1,
      differentCount: 0,
      remoteOnlyCount: 0,
      localOnlyCount: 0,
      bothEmptyCount: 1,
      differingFieldCount: 0,
      ...EMPTY_CATEGORIES,
    });
  });

  it('HAS_DIFFERENT när minst ett fält är DIFFERENT', () => {
    const result = makeResult([
      field('name', 'DIFFERENT'),
      field('correspondenceCareOf', 'DIFFERENT'),
      field('municipality', 'SAME'),
    ]);
    const outcome = deriveCheckOutcome(result);
    expect(outcome.outcome).toBe('HAS_DIFFERENT');
    expect(outcome.differentCount).toBe(2);
    expect(outcome.differingFieldCount).toBe(2);
  });

  it('endast REMOTE_ONLY-fält -> REMOTE_ONLY_ONLY', () => {
    const result = makeResult([
      field('organisationForm', 'REMOTE_ONLY'),
      field('businessDescription', 'REMOTE_ONLY'),
    ]);
    const outcome = deriveCheckOutcome(result);
    expect(outcome.outcome).toBe('REMOTE_ONLY_ONLY');
    expect(outcome.remoteOnlyCount).toBe(2);
    expect(outcome.differingFieldCount).toBe(2);
  });

  it('REMOTE_ONLY + SAME (inga DIFFERENT) -> fortfarande REMOTE_ONLY_ONLY', () => {
    const result = makeResult([
      field('organisationForm', 'REMOTE_ONLY'),
      field('name', 'SAME'),
      field('municipality', 'SAME'),
    ]);
    const outcome = deriveCheckOutcome(result);
    expect(outcome.outcome).toBe('REMOTE_ONLY_ONLY');
    expect(outcome.sameCount).toBe(2);
    expect(outcome.remoteOnlyCount).toBe(1);
  });

  it('LOCAL_ONLY utan DIFFERENT/REMOTE_ONLY -> NO_DIFFERENCES (räknas inte som avvikelse i sig)', () => {
    const result = makeResult([
      field('municipality', 'LOCAL_ONLY'),
      field('name', 'SAME'),
    ]);
    const outcome = deriveCheckOutcome(result);
    expect(outcome.outcome).toBe('NO_DIFFERENCES');
    expect(outcome.localOnlyCount).toBe(1);
    expect(outcome.differingFieldCount).toBe(0);
  });

  it('IDENTITY_CONFLICT vinner alltid, oavsett fields (som är [] vid konflikt) - alla räknare 0/false', () => {
    const result = makeResult([], true);
    expect(deriveCheckOutcome(result)).toEqual({
      outcome: 'IDENTITY_CONFLICT',
      sameCount: 0,
      differentCount: 0,
      remoteOnlyCount: 0,
      localOnlyCount: 0,
      bothEmptyCount: 0,
      differingFieldCount: 0,
      ...EMPTY_CATEGORIES,
    });
  });

  it('IDENTITY_CONFLICT vinner även om fields (orimligt nog) skulle innehålla DIFFERENT/REMOTE_ONLY', () => {
    const result = makeResult(
      [field('name', 'DIFFERENT'), field('organisationForm', 'REMOTE_ONLY')],
      true,
    );
    expect(deriveCheckOutcome(result).outcome).toBe('IDENTITY_CONFLICT');
  });

  it('prioritetsordning: DIFFERENT vinner över REMOTE_ONLY och LOCAL_ONLY vid blandning', () => {
    const result = makeResult([
      field('name', 'DIFFERENT'),
      field('organisationForm', 'REMOTE_ONLY'),
      field('municipality', 'LOCAL_ONLY'),
    ]);
    expect(deriveCheckOutcome(result).outcome).toBe('HAS_DIFFERENT');
  });

  it('prioritetsordning: REMOTE_ONLY_ONLY vinner över LOCAL_ONLY när inget DIFFERENT finns', () => {
    const result = makeResult([
      field('organisationForm', 'REMOTE_ONLY'),
      field('municipality', 'LOCAL_ONLY'),
    ]);
    expect(deriveCheckOutcome(result).outcome).toBe('REMOTE_ONLY_ONLY');
  });

  it('tom fields-lista (utan identityConflict) ger NO_DIFFERENCES', () => {
    expect(deriveCheckOutcome(makeResult([])).outcome).toBe('NO_DIFFERENCES');
  });

  it('räknarna summerar korrekt till antalet fält vid en blandad jämförelse', () => {
    const result = makeResult([
      field('a', 'SAME'),
      field('b', 'SAME'),
      field('c', 'DIFFERENT'),
      field('d', 'REMOTE_ONLY'),
      field('e', 'LOCAL_ONLY'),
      field('f', 'BOTH_EMPTY'),
    ]);
    const outcome = deriveCheckOutcome(result);
    expect(outcome).toMatchObject({
      sameCount: 2,
      differentCount: 1,
      remoteOnlyCount: 1,
      localOnlyCount: 1,
      bothEmptyCount: 1,
      differingFieldCount: 2,
    });
    const total =
      outcome.sameCount +
      outcome.differentCount +
      outcome.remoteOnlyCount +
      outcome.localOnlyCount +
      outcome.bothEmptyCount;
    expect(total).toBe(result.fields.length);
  });

  // --- BRF-005D: semantisk klassificering ---------------------------------

  it('name-only DIFFERENT (inga andra avvikelser) sätter nameDifferent=true men INGEN adress-/c-o-flagga - inte en högprioriterad risk i sig', () => {
    const result = makeResult([
      field('name', 'DIFFERENT'),
      field('correspondenceStreet', 'SAME'),
      field('correspondenceCareOf', 'SAME'),
    ]);
    const outcome = deriveCheckOutcome(result);
    expect(outcome.nameDifferent).toBe(true);
    expect(outcome.careOfDifferent).toBe(false);
    expect(outcome.addressDifferentCount).toBe(0);
  });

  it('adressavvikelse identifieras (gata/postnr/postort DIFFERENT räknas separat från namn)', () => {
    const result = makeResult([
      field('name', 'DIFFERENT'),
      field('correspondenceStreet', 'DIFFERENT'),
      field('correspondencePostalCode', 'DIFFERENT'),
      field('correspondencePostalCity', 'SAME'),
    ]);
    const outcome = deriveCheckOutcome(result);
    expect(outcome.addressDifferentCount).toBe(2);
    expect(outcome.nameDifferent).toBe(true);
  });

  it('careOfDifferent sätts ENDAST vid status DIFFERENT (båda ifyllda) - inte REMOTE_ONLY/LOCAL_ONLY', () => {
    const bothFilled = deriveCheckOutcome(
      makeResult([field('correspondenceCareOf', 'DIFFERENT')]),
    );
    expect(bothFilled.careOfDifferent).toBe(true);

    const remoteOnly = deriveCheckOutcome(
      makeResult([field('correspondenceCareOf', 'REMOTE_ONLY')]),
    );
    expect(remoteOnly.careOfDifferent).toBe(false);

    const localOnly = deriveCheckOutcome(
      makeResult([field('correspondenceCareOf', 'LOCAL_ONLY')]),
    );
    expect(localOnly.careOfDifferent).toBe(false);
  });

  it('organisationForm REMOTE_ONLY behandlas som extern kompletteringsdata - påverkar INTE nameDifferent/careOfDifferent/addressDifferentCount', () => {
    const outcome = deriveCheckOutcome(
      makeResult([field('organisationForm', 'REMOTE_ONLY')]),
    );
    expect(outcome.outcome).toBe('REMOTE_ONLY_ONLY');
    expect(outcome.nameDifferent).toBe(false);
    expect(outcome.careOfDifferent).toBe(false);
    expect(outcome.addressDifferentCount).toBe(0);
  });

  it('businessDescription REMOTE_ONLY behandlas som extern kompletteringsdata - påverkar INTE nameDifferent/careOfDifferent/addressDifferentCount', () => {
    const outcome = deriveCheckOutcome(
      makeResult([field('businessDescription', 'REMOTE_ONLY')]),
    );
    expect(outcome.outcome).toBe('REMOTE_ONLY_ONLY');
    expect(outcome.nameDifferent).toBe(false);
    expect(outcome.careOfDifferent).toBe(false);
    expect(outcome.addressDifferentCount).toBe(0);
  });
});
