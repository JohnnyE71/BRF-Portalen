import { matchBuildingsToProperties } from './building-property-matching';

describe('BRF-140 STEG 5/6/13: matchBuildingsToProperties() - deterministisk, aldrig gissande', () => {
  it('A: 1 property / 1 building - exakt match', () => {
    const result = matchBuildingsToProperties(
      [{ objectId: 'p1' }],
      [{ objectId: 'b1', propertyObjectId: 'p1' }],
    );
    expect(result.unresolvedBuildingIds).toEqual([]);
    expect(result.assignments.get('p1')).toHaveLength(1);
  });

  it('B: 1 property / flera buildings, INGEN exakt träff - konservativ fallback (entydigheten bevisad av att det bara finns en fastighet)', () => {
    const result = matchBuildingsToProperties(
      [{ objectId: 'p1' }],
      [
        { objectId: 'b1', propertyObjectId: 'registerenhet-x' },
        { objectId: 'b2', propertyObjectId: 'registerenhet-x' },
      ],
    );
    expect(result.unresolvedBuildingIds).toEqual([]);
    expect(result.assignments.get('p1')).toHaveLength(2);
  });

  it('C: flera properties, exakt external ID - matchar korrekt utan gissning', () => {
    const result = matchBuildingsToProperties(
      [{ objectId: 'p1' }, { objectId: 'p2' }],
      [
        { objectId: 'b1', propertyObjectId: 'p1' },
        { objectId: 'b2', propertyObjectId: 'p2' },
      ],
    );
    expect(result.unresolvedBuildingIds).toEqual([]);
    expect(result.assignments.get('p1')).toHaveLength(1);
    expect(result.assignments.get('p2')).toHaveLength(1);
  });

  it('D: flera properties, stabil registerenhetId-relation (INGEN exakt objectId-träff) - matchar korrekt via Tier 2', () => {
    const result = matchBuildingsToProperties(
      [
        { objectId: 'p1', registerenhetId: 'reg-A' },
        { objectId: 'p2', registerenhetId: 'reg-B' },
      ],
      [
        { objectId: 'b1', propertyObjectId: 'reg-A' },
        { objectId: 'b2', propertyObjectId: 'reg-B' },
        { objectId: 'b3', propertyObjectId: 'reg-B' },
      ],
    );
    expect(result.unresolvedBuildingIds).toEqual([]);
    expect(result.assignments.get('p1')).toHaveLength(1);
    expect(result.assignments.get('p2')).toHaveLength(2);
  });

  it('E: flera properties / flera buildings per property, blandad exakt + registerenhetId-matchning', () => {
    const result = matchBuildingsToProperties(
      [
        { objectId: 'p1', registerenhetId: 'reg-A' },
        { objectId: 'p2', registerenhetId: 'reg-B' },
      ],
      [
        { objectId: 'b1', propertyObjectId: 'p1' }, // exakt
        { objectId: 'b2', propertyObjectId: 'reg-A' }, // registerenhetId
        { objectId: 'b3', propertyObjectId: 'reg-B' }, // registerenhetId
        { objectId: 'b4', propertyObjectId: 'reg-B' }, // registerenhetId
      ],
    );
    expect(result.unresolvedBuildingIds).toEqual([]);
    expect(result.assignments.get('p1')).toHaveLength(2);
    expect(result.assignments.get('p2')).toHaveLength(2);
  });

  it('F: building saknar entydig property-relation (2+ properties delar SAMMA registerenhetId) - unresolved, ingen gissning', () => {
    const result = matchBuildingsToProperties(
      [
        { objectId: 'p1', registerenhetId: 'reg-shared' },
        { objectId: 'p2', registerenhetId: 'reg-shared' },
        { objectId: 'p3', registerenhetId: 'reg-shared' },
      ],
      [{ objectId: 'b1', propertyObjectId: 'reg-shared' }],
    );
    expect(result.unresolvedBuildingIds).toEqual(['b1']);
    expect(result.assignments.get('p1')).toEqual([]);
    expect(result.assignments.get('p2')).toEqual([]);
    expect(result.assignments.get('p3')).toEqual([]);
  });

  it('F (variant): building propertyObjectId matchar INGET (varken objectId eller registerenhetId), flera properties - unresolved', () => {
    const result = matchBuildingsToProperties(
      [
        { objectId: 'p1', registerenhetId: 'reg-A' },
        { objectId: 'p2', registerenhetId: 'reg-B' },
      ],
      [{ objectId: 'b1', propertyObjectId: 'helt-okänd-referens' }],
    );
    expect(result.unresolvedBuildingIds).toEqual(['b1']);
  });

  it('F (variant): building helt utan propertyObjectId, flera properties - unresolved', () => {
    const result = matchBuildingsToProperties(
      [{ objectId: 'p1' }, { objectId: 'p2' }],
      [{ objectId: 'b1', propertyObjectId: null }],
    );
    expect(result.unresolvedBuildingIds).toEqual(['b1']);
  });

  it('0 buildings ⇒ alltid fullt löst (tomma listor för samtliga properties)', () => {
    const result = matchBuildingsToProperties(
      [{ objectId: 'p1' }, { objectId: 'p2' }],
      [],
    );
    expect(result.unresolvedBuildingIds).toEqual([]);
    expect(result.assignments.get('p1')).toEqual([]);
    expect(result.assignments.get('p2')).toEqual([]);
  });

  it('en delvis olöst mängd (några byggnader matchar, en inte) rapporterar BARA den olösta - de lösta är fortfarande korrekt tilldelade', () => {
    const result = matchBuildingsToProperties(
      [
        { objectId: 'p1', registerenhetId: 'reg-shared' },
        { objectId: 'p2', registerenhetId: 'reg-shared' },
      ],
      [
        { objectId: 'b1', propertyObjectId: 'p1' }, // exakt, ska matcha
        { objectId: 'b2', propertyObjectId: 'reg-shared' }, // ambiguous
      ],
    );
    expect(result.unresolvedBuildingIds).toEqual(['b2']);
    expect(result.assignments.get('p1')).toHaveLength(1);
    expect(result.assignments.get('p2')).toEqual([]);
  });
});
