import { normalizeManagingAgentFromCoAddress } from './managing-agent-normalizer';

describe('normalizeManagingAgentFromCoAddress', () => {
  it('EMPTY för tomt/null värde', () => {
    expect(normalizeManagingAgentFromCoAddress(null)).toEqual({
      name: null,
      status: 'EMPTY',
    });
    expect(normalizeManagingAgentFromCoAddress('   ')).toEqual({
      name: null,
      status: 'EMPTY',
    });
  });

  it('MATCHED_KNOWN för "SBC"', () => {
    expect(normalizeManagingAgentFromCoAddress('SBC')).toEqual({
      name: 'SBC',
      status: 'MATCHED_KNOWN',
    });
  });

  it('MATCHED_KNOWN för "c/o HSB Mölndal" (matchar HSB-prefix)', () => {
    expect(normalizeManagingAgentFromCoAddress('c/o HSB Mölndal')).toEqual({
      name: 'HSB',
      status: 'MATCHED_KNOWN',
    });
  });

  it('MATCHED_KNOWN för "c/o Riksbyggen"', () => {
    expect(normalizeManagingAgentFromCoAddress('c/o Riksbyggen')).toEqual({
      name: 'Riksbyggen',
      status: 'MATCHED_KNOWN',
    });
  });

  it('NORMALIZED för ett tydligt bolagsnamn med AB-ändelse', () => {
    expect(
      normalizeManagingAgentFromCoAddress('c/o Fastum UBC Förvaltning AB'),
    ).toEqual({
      name: 'Fastum UBC Förvaltning AB',
      status: 'NORMALIZED',
    });
  });

  it('NORMALIZED för "c/o PRIMÄR Fastighetsförvaltning AB"', () => {
    expect(
      normalizeManagingAgentFromCoAddress(
        'c/o PRIMÄR Fastighetsförvaltning AB',
      ),
    ).toEqual({
      name: 'PRIMÄR Fastighetsförvaltning AB',
      status: 'NORMALIZED',
    });
  });

  it('REVIEW för ett rent personnamn (skapar inte ManagingAgent automatiskt)', () => {
    expect(normalizeManagingAgentFromCoAddress('c/o Ferngren')).toEqual({
      name: null,
      status: 'REVIEW',
    });
  });

  it('REVIEW för en blandning av personnamn och fragment', () => {
    expect(
      normalizeManagingAgentFromCoAddress('c/o Daniel Gråsjö, Primär'),
    ).toEqual({ name: null, status: 'REVIEW' });
  });
});
