import { shouldProceedToDocumentCrawl } from './website-discovery-gate';

describe('shouldProceedToDocumentCrawl (BRF-020A DEL 3)', () => {
  it('släpper igenom VERY_HIGH', () => {
    const result = shouldProceedToDocumentCrawl('VERY_HIGH');
    expect(result.proceed).toBe(true);
  });

  it('släpper igenom HIGH', () => {
    const result = shouldProceedToDocumentCrawl('HIGH');
    expect(result.proceed).toBe(true);
  });

  it('stoppar MEDIUM med en förklarande anledning', () => {
    const result = shouldProceedToDocumentCrawl('MEDIUM');
    expect(result.proceed).toBe(false);
    expect(result.reason).toContain('MEDIUM');
  });

  it('stoppar LOW', () => {
    const result = shouldProceedToDocumentCrawl('LOW');
    expect(result.proceed).toBe(false);
  });

  it('stoppar ALLTID CONFLICT, oavsett att CONFLICT inte är en "svag" nivå i sig', () => {
    const result = shouldProceedToDocumentCrawl('CONFLICT');
    expect(result.proceed).toBe(false);
    expect(result.reason).toContain('konflikt');
  });
});
