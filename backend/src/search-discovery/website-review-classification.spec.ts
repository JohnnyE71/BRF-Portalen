import { ExternalSourceCandidateStatus } from '../../generated/prisma/client';
import {
  classifyCandidate,
  PENDING_QUEUE_VISIBLE_CLASSIFICATIONS,
} from './website-review-classification';

/**
 * BRF-072A DEL 25: rent enhetstest (ingen databas) för den delade
 * klassificeringsfunktionen - täcker samtliga 8 taxonomivärden och den
 * dokumenterade prioritetsordningen (DEL 2/5/6).
 */
describe('classifyCandidate (BRF-072A DEL 2/5/6/25)', () => {
  const brfNoWebsite = { website: null };
  const brfWithWebsite = { website: 'https://brfexempel.se/' };

  it('ALREADY_APPLIED: appliedAt satt vinner över allt annat', () => {
    const result = classifyCandidate(
      {
        status: ExternalSourceCandidateStatus.PENDING,
        url: 'https://www.allabrf.se/nagot', // annars DIRECTORY
        appliedAt: new Date(),
      },
      brfWithWebsite,
    );
    expect(result).toBe('ALREADY_APPLIED');
  });

  it('ALREADY_REJECTED: status=REJECTED', () => {
    const result = classifyCandidate(
      {
        status: ExternalSourceCandidateStatus.REJECTED,
        url: 'https://brf-annan.se/',
        appliedAt: null,
      },
      brfNoWebsite,
    );
    expect(result).toBe('ALREADY_REJECTED');
  });

  it('ALREADY_APPLIED: status=SAME_AS_CURRENT (redan reconcilerad) räknas som klar, inte pending', () => {
    const result = classifyCandidate(
      {
        status: ExternalSourceCandidateStatus.SAME_AS_CURRENT,
        url: 'https://brfexempel.se/',
        appliedAt: null,
      },
      brfWithWebsite,
    );
    expect(result).toBe('ALREADY_APPLIED');
  });

  it('INVALID_URL: en trasig URL', () => {
    const result = classifyCandidate(
      {
        status: ExternalSourceCandidateStatus.PENDING,
        url: 'inte-en-giltig-url',
        appliedAt: null,
      },
      brfNoWebsite,
    );
    expect(result).toBe('INVALID_URL');
  });

  it('SAME_AS_CURRENT: kandidatens URL motsvarar redan Brf.website (icke-katalogdomän)', () => {
    const result = classifyCandidate(
      {
        status: ExternalSourceCandidateStatus.PENDING,
        url: 'https://www.brfexempel.se',
        appliedAt: null,
      },
      brfWithWebsite,
    );
    expect(result).toBe('SAME_AS_CURRENT');
  });

  it('LEGACY_CONFLICT: kandidatens URL motsvarar Brf.website MEN domänen är en känd katalog - kräver fortfarande mänskligt beslut', () => {
    const result = classifyCandidate(
      {
        status: ExternalSourceCandidateStatus.PENDING,
        url: 'https://www.allabrf.se/brf-exempel',
        appliedAt: null,
      },
      { website: 'https://www.allabrf.se/brf-exempel' },
    );
    expect(result).toBe('LEGACY_CONFLICT');
  });

  it('DIRECTORY: känd katalogdomän utan URL-match mot nuvarande website', () => {
    const result = classifyCandidate(
      {
        status: ExternalSourceCandidateStatus.PENDING,
        url: 'https://www.northdata.com/brf-exempel',
        appliedAt: null,
      },
      brfNoWebsite,
    );
    expect(result).toBe('DIRECTORY');
  });

  it('REAL_REVIEW: en normal, oavgjord kandidat utan katalog-match och utan URL-match', () => {
    const result = classifyCandidate(
      {
        status: ExternalSourceCandidateStatus.PENDING,
        url: 'https://ny-kandidat.se/',
        appliedAt: null,
      },
      brfNoWebsite,
    );
    expect(result).toBe('REAL_REVIEW');
  });

  it('REAL_REVIEW: en oavgjord kandidat trots att BRF redan har en (annan) website', () => {
    const result = classifyCandidate(
      {
        status: ExternalSourceCandidateStatus.PENDING,
        url: 'https://en-annan-kandidat.se/',
        appliedAt: null,
      },
      brfWithWebsite,
    );
    expect(result).toBe('REAL_REVIEW');
  });

  it('DEL 16: PENDING_QUEUE_VISIBLE_CLASSIFICATIONS innehåller EXAKT REAL_REVIEW och LEGACY_CONFLICT', () => {
    expect(PENDING_QUEUE_VISIBLE_CLASSIFICATIONS.has('REAL_REVIEW')).toBe(true);
    expect(PENDING_QUEUE_VISIBLE_CLASSIFICATIONS.has('LEGACY_CONFLICT')).toBe(
      true,
    );
    expect(PENDING_QUEUE_VISIBLE_CLASSIFICATIONS.has('SAME_AS_CURRENT')).toBe(
      false,
    );
    expect(PENDING_QUEUE_VISIBLE_CLASSIFICATIONS.has('DIRECTORY')).toBe(false);
    expect(PENDING_QUEUE_VISIBLE_CLASSIFICATIONS.has('ALREADY_APPLIED')).toBe(
      false,
    );
    expect(PENDING_QUEUE_VISIBLE_CLASSIFICATIONS.has('ALREADY_REJECTED')).toBe(
      false,
    );
    expect(PENDING_QUEUE_VISIBLE_CLASSIFICATIONS.has('INVALID_URL')).toBe(
      false,
    );
    expect(PENDING_QUEUE_VISIBLE_CLASSIFICATIONS.has('OTHER')).toBe(false);
    expect(PENDING_QUEUE_VISIBLE_CLASSIFICATIONS.size).toBe(2);
  });
});
