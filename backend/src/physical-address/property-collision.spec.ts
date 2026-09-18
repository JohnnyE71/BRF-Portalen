import { checkPropertyCollision } from './property-collision';

describe('checkPropertyCollision (BRF-122A STEG 9) — defense-in-depth, oberoende av delad-adress-signalen', () => {
  it('ingen tidigare claim ⇒ ingen kollision', () => {
    const r = checkPropertyCollision('brf-a', []);
    expect(r).toEqual({ hasCollision: false, note: null });
  });

  it('endast föreningen SJÄLV har redan denna fastighet (en omkontroll av samma rad) ⇒ ingen kollision', () => {
    const r = checkPropertyCollision('brf-a', [{ brfId: 'brf-a' }]);
    expect(r.hasCollision).toBe(false);
  });

  it('en ANNAN förening har redan denna fastighet VERIFIED ⇒ kollision, med läsbar anteckning', () => {
    const r = checkPropertyCollision('brf-b', [{ brfId: 'brf-a' }]);
    expect(r.hasCollision).toBe(true);
    expect(r.note).toMatch(/redan VERIFIED/);
  });

  it('flera andra föreningar (BRF-122: 5-vägs Gösta Berlings gata-fallet) ⇒ kollision, antalet syns i anteckningen', () => {
    const r = checkPropertyCollision('brf-f', [
      { brfId: 'brf-a' },
      { brfId: 'brf-b' },
      { brfId: 'brf-c' },
      { brfId: 'brf-d' },
      { brfId: 'brf-e' },
    ]);
    expect(r.hasCollision).toBe(true);
    expect(r.note).toContain('5');
  });
});
