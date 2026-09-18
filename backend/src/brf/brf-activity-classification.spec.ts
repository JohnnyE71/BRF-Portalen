import { classifyBrfActivity } from './brf-activity-classification';

/**
 * BRF-085 DEL C3: regressionstester för den kanoniska aktivitets-
 * klassificeraren (DEL A17). Ren funktion, ingen databas.
 */
describe('classifyBrfActivity', () => {
  // #1: null-status (ingen snapshot alls) betyder INTE automatiskt VERIFIED_ACTIVE.
  it('DEL C3 #1: ingen evidens (snapshot=null) -> UNKNOWN, ALDRIG implicit VERIFIED_ACTIVE', () => {
    const result = classifyBrfActivity({ snapshot: null });
    expect(result.status).toBe('UNKNOWN');
  });

  // #2: explicit inaktiv-evidens -> VERIFIED_INACTIVE.
  it('DEL C3 #2: snapshot.status satt (avregistrerad) -> VERIFIED_INACTIVE, rawStatus bevarad', () => {
    const result = classifyBrfActivity({
      snapshot: { status: 'Konkurs' },
    });
    expect(result.status).toBe('VERIFIED_INACTIVE');
    expect(result.rawStatus).toBe('Konkurs');
    expect(result.evidenceSource).toBe('BOLAGSVERKET_SNAPSHOT');
  });

  // #3: explicit aktiv-evidens -> VERIFIED_ACTIVE.
  it('DEL C3 #3: snapshot.status=null (ingen avregistrering funnen) -> VERIFIED_ACTIVE', () => {
    const result = classifyBrfActivity({ snapshot: { status: null } });
    expect(result.status).toBe('VERIFIED_ACTIVE');
    expect(result.rawStatus).toBeNull();
  });

  // #4: otillräcklig evidens -> UNKNOWN (samma som #1, men uttryckt explicit för DEL A13).
  it('DEL C3 #4: otillräcklig evidens (ingen snapshot) -> UNKNOWN, ALDRIG INACTIVE av misstag', () => {
    const result = classifyBrfActivity({ snapshot: null });
    expect(result.status).toBe('UNKNOWN');
    expect(result.status).not.toBe('VERIFIED_INACTIVE');
  });

  // #5: SCB påverkar aldrig denna klassificering - funktionen tar bara Bolagsverket-formad indata.
  it('DEL C3 #5: klassificeraren har INGEN SCB-indata i sin typsignatur - strukturellt oberoende av SCB', () => {
    // BolagsverketOrganisation-snapshoten är den ENDA indatan - ingen SCB-typ
    // existerar i BrfActivityEvidenceInput, vilket strukturellt garanterar
    // att SCB_STATUS_POPULATION_EXCLUDED aldrig kan påverka detta resultat
    // (BRF-080s permanenta princip: Bolagsverket ACTIVE ≠ SCB-population-inkluderad).
    const result = classifyBrfActivity({ snapshot: { status: null } });
    expect(result.status).toBe('VERIFIED_ACTIVE');
  });

  it('detaljtexten skiljer korrekt mellan de olika utfallen', () => {
    expect(classifyBrfActivity({ snapshot: null }).detail).toContain(
      'Ingen Bolagsverket-snapshot',
    );
    expect(
      classifyBrfActivity({ snapshot: { status: 'Likvidation' } }).detail,
    ).toContain('Likvidation');
  });
});
