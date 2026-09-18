import { normalizeScbOrgNumber } from './scb-org-number';

/**
 * BRF-023B DEL 7/31: rena, deterministiska tester - inget nätverk, inget
 * certifikat. `7164116597` (Väderkvarnens riktiga org.nr, redan känt
 * giltigt Luhn-format i denna kodbas) används som referensvärde.
 */
describe('normalizeScbOrgNumber - BRF-023B DEL 7', () => {
  it('använder OrgNr (10 siffror) direkt när det är giltigt', () => {
    const result = normalizeScbOrgNumber({
      orgNr: '7164116597',
      peOrgNr: '167164116597',
    });
    expect(result).toEqual({
      value: '7164116597',
      valid: true,
      rawOrgNr: '7164116597',
      rawPeOrgNr: '167164116597',
    });
  });

  it('trunkerar PeOrgNr (12 siffror, sekelprefix) till 10 siffror om OrgNr saknas', () => {
    const result = normalizeScbOrgNumber({
      orgNr: null,
      peOrgNr: '167164116597',
    });
    expect(result.value).toBe('7164116597');
    expect(result.valid).toBe(true);
  });

  it('exempel ur sprintuppdraget: 167164116597 -> 7164116597', () => {
    const result = normalizeScbOrgNumber({ peOrgNr: '167164116597' });
    expect(result.value).toBe('7164116597');
  });

  it('ger valid=false om OrgNr inte klarar Luhn-kontrollen, TRUNKERAR eller GISSAR ALDRIG istället', () => {
    const result = normalizeScbOrgNumber({ orgNr: '7164116598' }); // sista siffran ändrad -> trasig kontrollsiffra
    expect(result.value).toBeNull();
    expect(result.valid).toBe(false);
  });

  it('ger valid=false om varken OrgNr eller PeOrgNr finns', () => {
    const result = normalizeScbOrgNumber({});
    expect(result).toEqual({
      value: null,
      valid: false,
      rawOrgNr: null,
      rawPeOrgNr: null,
    });
  });

  it('ger valid=false för fel längd (varken 10 eller 12 siffror)', () => {
    const result = normalizeScbOrgNumber({ orgNr: '12345', peOrgNr: '999' });
    expect(result.valid).toBe(false);
    expect(result.value).toBeNull();
  });

  it('rensar mellanslag/bindestreck innan validering', () => {
    const result = normalizeScbOrgNumber({ orgNr: '716411-6597' });
    expect(result.value).toBe('7164116597');
    expect(result.valid).toBe(true);
  });

  it('faller tillbaka till PeOrgNr om det angivna OrgNr:et är ogiltigt men PeOrgNr validerar', () => {
    const result = normalizeScbOrgNumber({
      orgNr: 'inte-ett-orgnr',
      peOrgNr: '167164116597',
    });
    expect(result.value).toBe('7164116597');
    expect(result.valid).toBe(true);
  });

  it('bevarar originalvärdena oförändrade för felsökning, oavsett giltighet', () => {
    const result = normalizeScbOrgNumber({
      orgNr: '  7164116597  ',
      peOrgNr: ' 167164116597 ',
    });
    expect(result.rawOrgNr).toBe('7164116597');
    expect(result.rawPeOrgNr).toBe('167164116597');
  });
});
