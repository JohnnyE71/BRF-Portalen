import {
  findOrgNumbersInText,
  normalizeOrgNumberDigits,
  orgNumbersMatch,
} from './org-number-match';

describe('org-number-match', () => {
  describe('findOrgNumbersInText', () => {
    it('hittar ett giltigt (Luhn-godkänt) organisationsnummer i löptext', () => {
      const matches = findOrgNumbersInText(
        'Föreningen har organisationsnummer 757200-9186 och säte i Göteborg.',
      );
      expect(matches).toHaveLength(1);
      expect(matches[0].normalized).toBe('7572009186');
      expect(matches[0].formatted).toBe('757200-9186');
    });

    it('hittar org.nr både med och utan bindestreck', () => {
      const withHyphen = findOrgNumbersInText('757200-9186');
      const withoutHyphen = findOrgNumbersInText('7572009186');
      expect(withHyphen[0].normalized).toBe('7572009186');
      expect(withoutHyphen[0].normalized).toBe('7572009186');
    });

    it('filtrerar bort 10-siffriga tal som INTE klarar Luhn-kontrollen (t.ex. ett telefonnummer/fakturanummer)', () => {
      // 123456-7890 klarar inte Luhn - ska inte tolkas som ett org.nr.
      const matches = findOrgNumbersInText(
        'Ring oss på 123456-7890 vid frågor.',
      );
      expect(matches).toHaveLength(0);
    });

    it('hittar flera olika giltiga org.nr i samma text utan dubbletter', () => {
      const text =
        'Från 757200-9186 till 769609-5228 och tillbaka till 757200-9186.';
      const matches = findOrgNumbersInText(text);
      const normalized = matches.map((m) => m.normalized).sort();
      expect(normalized).toEqual(['7572009186', '7696095228']);
    });

    it('returnerar tom lista för text utan siffror', () => {
      expect(findOrgNumbersInText('Ingen sifferföljd här alls.')).toEqual([]);
    });
  });

  describe('orgNumbersMatch', () => {
    it('matchar oavsett bindestreck', () => {
      expect(orgNumbersMatch('757200-9186', '7572009186')).toBe(true);
      expect(orgNumbersMatch('7572009186', '757200-9186')).toBe(true);
      expect(orgNumbersMatch('757200-9186', '757200-9186')).toBe(true);
    });

    it('matchar inte två olika organisationsnummer', () => {
      expect(orgNumbersMatch('757200-9186', '769609-5228')).toBe(false);
    });

    it('matchar inte null/undefined', () => {
      expect(orgNumbersMatch(null, '757200-9186')).toBe(false);
      expect(orgNumbersMatch('757200-9186', undefined)).toBe(false);
      expect(orgNumbersMatch(null, undefined)).toBe(false);
    });

    it('matchar inte ofullständiga/felaktigt formaterade nummer', () => {
      expect(orgNumbersMatch('757200-918', '7572009186')).toBe(false);
    });
  });

  describe('normalizeOrgNumberDigits', () => {
    it('tar bort allt utom siffror', () => {
      expect(normalizeOrgNumberDigits('757200-9186')).toBe('7572009186');
      expect(normalizeOrgNumberDigits('75 72 00-9186')).toBe('7572009186');
    });
  });
});
