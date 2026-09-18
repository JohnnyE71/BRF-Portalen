import {
  BoardCompositionMember,
  compareBoardComposition,
} from './board-composition-comparison';

function m(
  name: string,
  role: BoardCompositionMember['role'],
): BoardCompositionMember {
  return { name, role };
}

describe('BRF-048 DEL 10: compareBoardComposition', () => {
  it('INSUFFICIENT_DATA (bägge dimensioner) när historisk data saknas helt', () => {
    const result = compareBoardComposition(
      [],
      [m('Anna Andersson', 'ORDFORANDE')],
    );
    expect(result.chairOutcome).toBe('INSUFFICIENT_DATA');
    expect(result.memberSetOutcome).toBe('INSUFFICIENT_DATA');
  });

  it('INSUFFICIENT_DATA när aktuell data saknas helt', () => {
    const result = compareBoardComposition(
      [m('Anna Andersson', 'ORDFORANDE')],
      [],
    );
    expect(result.chairOutcome).toBe('INSUFFICIENT_DATA');
    expect(result.memberSetOutcome).toBe('INSUFFICIENT_DATA');
  });

  it('SAME_CHAIR: samma person (skiftlägesokänsligt) är ordförande i båda', () => {
    const result = compareBoardComposition(
      [m('Anna Andersson', 'ORDFORANDE')],
      [m('ANNA ANDERSSON', 'ORDFORANDE')],
    );
    expect(result.chairOutcome).toBe('SAME_CHAIR');
  });

  it('NEW_CHAIR: olika personer är ordförande', () => {
    const result = compareBoardComposition(
      [m('Anna Andersson', 'ORDFORANDE')],
      [m('Erik Eriksson', 'ORDFORANDE')],
    );
    expect(result.chairOutcome).toBe('NEW_CHAIR');
  });

  it('chairOutcome=INSUFFICIENT_DATA när ingen av sidorna har en registrerad ordförande, trots att annan data finns', () => {
    const result = compareBoardComposition(
      [m('Anna Andersson', 'LEDAMOT')],
      [m('Anna Andersson', 'LEDAMOT')],
    );
    expect(result.chairOutcome).toBe('INSUFFICIENT_DATA');
    expect(result.memberSetOutcome).toBe('SAME_MEMBER_SET');
  });

  it('SAME_MEMBER_SET: exakt samma personmängd (oavsett rollförändring)', () => {
    const result = compareBoardComposition(
      [m('Anna Andersson', 'ORDFORANDE'), m('Erik Eriksson', 'LEDAMOT')],
      [m('Anna Andersson', 'ORDFORANDE'), m('Erik Eriksson', 'KASSOR')],
    );
    expect(result.memberSetOutcome).toBe('SAME_MEMBER_SET');
    expect(result.overlapCount).toBe(2);
  });

  it('PARTIAL_OVERLAP: viss men inte fullständig överlappning', () => {
    const result = compareBoardComposition(
      [m('Anna Andersson', 'ORDFORANDE'), m('Erik Eriksson', 'LEDAMOT')],
      [m('Anna Andersson', 'ORDFORANDE'), m('Maria Svensson', 'LEDAMOT')],
    );
    expect(result.memberSetOutcome).toBe('PARTIAL_OVERLAP');
    expect(result.overlapCount).toBe(1);
  });

  it('NO_OVERLAP: ingen gemensam person alls', () => {
    const result = compareBoardComposition(
      [m('Anna Andersson', 'ORDFORANDE')],
      [m('Erik Eriksson', 'ORDFORANDE')],
    );
    expect(result.memberSetOutcome).toBe('NO_OVERLAP');
    expect(result.overlapCount).toBe(0);
  });

  it('SAME_MEMBER_SET kräver samma STORLEK på båda mängderna, inte bara att alla historiska hittas', () => {
    // Historisk mängd är en DELMÄNGD av den aktuella (nya medlemmar tillkom) - inte identiskt.
    const result = compareBoardComposition(
      [m('Anna Andersson', 'ORDFORANDE')],
      [m('Anna Andersson', 'ORDFORANDE'), m('Erik Eriksson', 'LEDAMOT')],
    );
    expect(result.memberSetOutcome).toBe('PARTIAL_OVERLAP');
  });
});
