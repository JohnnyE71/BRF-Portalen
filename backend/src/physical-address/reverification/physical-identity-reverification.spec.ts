import {
  classifyReverification,
  hasMissingBrf130Attributes,
  isAddressBasedVerification,
  reconcilePartialScopePropertySet,
  shouldApply,
} from './physical-identity-reverification';
import { PhysicalIdentity } from '../physical-identity-types';

function identity(overrides: Partial<PhysicalIdentity> = {}): PhysicalIdentity {
  return {
    brfId: 'brf-1',
    status: 'VERIFIED',
    primaryAddress: null,
    properties: [],
    buildings: [],
    addresses: [],
    provenance: {
      addressSource: 'Lantmäteriet Belägenhetsadress Direkt v4.2',
      propertySource: null,
      buildingSource: null,
      resolvedAt: '2026-09-12T00:00:00.000Z',
    },
    notes: [],
    applied: false,
    ...overrides,
  };
}

describe('BRF-131 STEG 8 (pilotupptäckt): isAddressBasedVerification()', () => {
  it('addressSource === Belägenhetsadress Direkt v4.2 ⇒ true (adressbaserad)', () => {
    expect(
      isAddressBasedVerification(
        identity({
          provenance: {
            addressSource: 'Lantmäteriet Belägenhetsadress Direkt v4.2',
            propertySource: null,
            buildingSource: null,
            resolvedAt: '',
          },
        }),
      ),
    ).toBe(true);
  });

  it('addressSource === Fastighetsindelning Direkt (fastighetsbeteckning) ⇒ false (registerenhet-verifierad, stöds ännu inte av BRF-131)', () => {
    expect(
      isAddressBasedVerification(
        identity({
          provenance: {
            addressSource:
              'Lantmäteriet Fastighetsindelning Direkt (fastighetsbeteckning)',
            propertySource: null,
            buildingSource: null,
            resolvedAt: '',
          },
        }),
      ),
    ).toBe(false);
  });
});

describe('BRF-131: hasMissingBrf130Attributes()', () => {
  it('inte VERIFIED ⇒ aldrig en kandidat, oavsett innehåll', () => {
    expect(
      hasMissingBrf130Attributes(
        identity({
          status: 'CONFLICT',
          properties: [
            {
              objectId: 'p1',
              designation: null,
              municipality: null,
              geometry: null,
              centroid: null,
              arealSqm: null,
              addresses: [],
            },
          ],
        }),
      ),
    ).toBe(false);
  });

  it('VERIFIED, fastighet saknar centroid ⇒ kandidat', () => {
    expect(
      hasMissingBrf130Attributes(
        identity({
          properties: [
            {
              objectId: 'p1',
              designation: null,
              municipality: null,
              geometry: null,
              centroid: null,
              arealSqm: null,
              addresses: [],
            },
          ],
        }),
      ),
    ).toBe(true);
  });

  it('VERIFIED, byggnad saknar samtliga BRF-130-attribut ⇒ kandidat', () => {
    expect(
      hasMissingBrf130Attributes(
        identity({
          properties: [
            {
              objectId: 'p1',
              designation: null,
              municipality: null,
              geometry: null,
              centroid: { lat: 1, lng: 1 },
              arealSqm: null,
              addresses: [],
            },
          ],
          buildings: [
            {
              objectId: 'b1',
              propertyObjectId: 'p1',
              centroid: null,
              geometry: null,
              isMainBuilding: null,
              constructionYear: null,
            },
          ],
        }),
      ),
    ).toBe(true);
  });

  it('VERIFIED, byggnad har minst ETT känt BRF-130-attribut (t.ex. isMainBuilding=false) ⇒ INTE en kandidat via den byggnaden', () => {
    expect(
      hasMissingBrf130Attributes(
        identity({
          properties: [
            {
              objectId: 'p1',
              designation: null,
              municipality: null,
              geometry: null,
              centroid: { lat: 1, lng: 1 },
              arealSqm: null,
              addresses: [],
            },
          ],
          buildings: [
            {
              objectId: 'b1',
              propertyObjectId: 'p1',
              centroid: null,
              geometry: null,
              isMainBuilding: false,
              constructionYear: null,
            },
          ],
        }),
      ),
    ).toBe(false);
  });

  it('samtliga attribut redan kända ⇒ INTE en kandidat (POPULATED)', () => {
    expect(
      hasMissingBrf130Attributes(
        identity({
          properties: [
            {
              objectId: 'p1',
              designation: null,
              municipality: null,
              geometry: null,
              centroid: { lat: 1, lng: 1 },
              arealSqm: null,
              addresses: [],
            },
          ],
          buildings: [
            {
              objectId: 'b1',
              propertyObjectId: 'p1',
              centroid: { lat: 1, lng: 1 },
              geometry: null,
              isMainBuilding: true,
              constructionYear: 1990,
            },
          ],
        }),
      ),
    ).toBe(false);
  });

  it('inga fastigheter/byggnader alls (VERIFIED men tomt) ⇒ INTE en kandidat (inget att berika)', () => {
    expect(hasMissingBrf130Attributes(identity())).toBe(false);
  });
});

describe('BRF-131: classifyReverification()', () => {
  const oneBuilding = (
    overrides: Partial<PhysicalIdentity['buildings'][number]> = {},
  ) => ({
    objectId: 'b1',
    propertyObjectId: 'p1',
    centroid: null,
    geometry: null,
    isMainBuilding: null,
    constructionYear: null,
    ...overrides,
  });
  const oneProperty = (
    overrides: Partial<PhysicalIdentity['properties'][number]> = {},
  ) => ({
    objectId: 'p1',
    designation: 'X 1:1',
    municipality: 'Mölndal',
    geometry: null,
    centroid: null,
    arealSqm: null,
    addresses: [],
    ...overrides,
  });

  it('checkError satt ⇒ ERROR', () => {
    const old = identity({
      properties: [oneProperty()],
      buildings: [oneBuilding()],
    });
    expect(
      classifyReverification(old, null, 'Timeout mot Lantmäteriet')
        .classification,
    ).toBe('ERROR');
  });

  it('fresh === null utan checkError ⇒ SOURCE_UNAVAILABLE', () => {
    const old = identity({
      properties: [oneProperty()],
      buildings: [oneBuilding()],
    });
    expect(classifyReverification(old, null, null).classification).toBe(
      'SOURCE_UNAVAILABLE',
    );
  });

  it('fresh.status === CONFLICT ⇒ IDENTITY_CONFLICT, aldrig auto-applicerat', () => {
    const old = identity({
      properties: [oneProperty()],
      buildings: [oneBuilding()],
    });
    const fresh = identity({ status: 'CONFLICT' });
    const result = classifyReverification(old, fresh, null);
    expect(result.classification).toBe('IDENTITY_CONFLICT');
    expect(shouldApply(result.classification)).toBe(false);
  });

  it('fresh.status === UNRESOLVED (degraderad) ⇒ IDENTITY_CONFLICT, aldrig auto-applicerat', () => {
    const old = identity({
      properties: [oneProperty()],
      buildings: [oneBuilding()],
    });
    const fresh = identity({
      status: 'UNRESOLVED',
      properties: [],
      buildings: [],
    });
    expect(classifyReverification(old, fresh, null).classification).toBe(
      'IDENTITY_CONFLICT',
    );
  });

  it('helt disjunkta fastighets-objektidentiteter ⇒ IDENTITY_CONFLICT (fysisk adress motsäger tidigare identitet)', () => {
    const old = identity({ properties: [oneProperty({ objectId: 'p1' })] });
    const fresh = identity({
      properties: [oneProperty({ objectId: 'p-helt-annan' })],
    });
    expect(classifyReverification(old, fresh, null).classification).toBe(
      'IDENTITY_CONFLICT',
    );
  });

  it('samma fastigheter/byggnader, inga skillnader alls ⇒ NO_CHANGE, skrivs ALDRIG i skarpt läge', () => {
    const old = identity({
      properties: [oneProperty({ centroid: { lat: 1, lng: 1 } })],
      buildings: [
        oneBuilding({
          isMainBuilding: true,
          constructionYear: 1990,
          centroid: { lat: 1, lng: 1 },
        }),
      ],
    });
    const fresh = identity({
      properties: [oneProperty({ centroid: { lat: 1, lng: 1 } })],
      buildings: [
        oneBuilding({
          isMainBuilding: true,
          constructionYear: 1990,
          centroid: { lat: 1, lng: 1 },
        }),
      ],
    });
    const result = classifyReverification(old, fresh, null);
    expect(result.classification).toBe('NO_CHANGE');
    expect(shouldApply(result.classification)).toBe(false);
  });

  it('byggnadens huvudbyggnad/byggår/centroid går från null till kända värden ⇒ ATTRIBUTE_ENRICHMENT, FÅR auto-appliceras', () => {
    const old = identity({
      properties: [oneProperty()],
      buildings: [oneBuilding()],
    });
    const fresh = identity({
      properties: [oneProperty({ centroid: { lat: 57.7, lng: 12.0 } })],
      buildings: [
        oneBuilding({
          isMainBuilding: true,
          constructionYear: 1939,
          centroid: { lat: 57.7, lng: 12.0 },
        }),
      ],
    });
    const result = classifyReverification(old, fresh, null);
    expect(result.classification).toBe('ATTRIBUTE_ENRICHMENT');
    expect(shouldApply(result.classification)).toBe(true);
  });

  it('BRF-130 STEG 8-fallet (Dalen nr 26): huvudbyggnad går från null till FALSE räknas fortfarande som enrichment (false är ett känt värde, inte "inget hände")', () => {
    const old = identity({
      properties: [oneProperty()],
      buildings: [oneBuilding()],
    });
    const fresh = identity({
      properties: [oneProperty()],
      buildings: [
        oneBuilding({ isMainBuilding: false, constructionYear: 1939 }),
      ],
    });
    expect(classifyReverification(old, fresh, null).classification).toBe(
      'ATTRIBUTE_ENRICHMENT',
    );
  });

  it('ett tidigare KÄNT byggår ändras till ett ANNAT tal ⇒ STRUCTURAL_CHANGE (konservativt - aldrig tyst tolkat som enrichment)', () => {
    const old = identity({
      properties: [oneProperty()],
      buildings: [oneBuilding({ constructionYear: 1939 })],
    });
    const fresh = identity({
      properties: [oneProperty()],
      buildings: [oneBuilding({ constructionYear: 1990 })],
    });
    const result = classifyReverification(old, fresh, null);
    expect(result.classification).toBe('STRUCTURAL_CHANGE');
    expect(shouldApply(result.classification)).toBe(false);
  });

  it('en ny fastighet tillkommer utöver den kända ⇒ STRUCTURAL_CHANGE, aldrig auto-applicerat', () => {
    const old = identity({ properties: [oneProperty({ objectId: 'p1' })] });
    const fresh = identity({
      properties: [
        oneProperty({ objectId: 'p1' }),
        oneProperty({ objectId: 'p2' }),
      ],
    });
    expect(classifyReverification(old, fresh, null).classification).toBe(
      'STRUCTURAL_CHANGE',
    );
  });

  it('en byggnad försvinner ⇒ STRUCTURAL_CHANGE', () => {
    const old = identity({
      properties: [oneProperty()],
      buildings: [
        oneBuilding({ objectId: 'b1' }),
        oneBuilding({ objectId: 'b2' }),
      ],
    });
    const fresh = identity({
      properties: [oneProperty()],
      buildings: [oneBuilding({ objectId: 'b1' })],
    });
    expect(classifyReverification(old, fresh, null).classification).toBe(
      'STRUCTURAL_CHANGE',
    );
  });
});

describe('BRF-142: reconcilePartialScopePropertySet() - "frånvaro av återupptäckt är inte negativ evidens"', () => {
  const property = (
    id: string,
    overrides: Partial<PhysicalIdentity['properties'][number]> = {},
  ) => ({
    objectId: id,
    designation: `Design ${id}`,
    municipality: 'Göteborg',
    geometry: null,
    centroid: null,
    arealSqm: null,
    addresses: [],
    ...overrides,
  });
  const building = (
    id: string,
    propertyObjectId: string,
    overrides: Partial<PhysicalIdentity['buildings'][number]> = {},
  ) => ({
    objectId: id,
    propertyObjectId,
    centroid: null,
    geometry: null,
    isMainBuilding: null,
    constructionYear: null,
    ...overrides,
  });

  // STEG 6 — multi-property subset: current = {P1,P2,P3}, adressbaserad
  // omkontroll återupptäcker bara P1 (den enda den strukturellt KAN nå).
  it('multi-property subset (BRF-141s 16 bevisade fall): P1/P2/P3 → resolver hittar bara P1 ⇒ P2/P3 behålls, ingen PROPERTY_REMOVED', () => {
    const old = identity({
      properties: [property('P1'), property('P2'), property('P3')],
      buildings: [
        building('B1', 'P1'),
        building('B2', 'P2'),
        building('B3', 'P3'),
      ],
    });
    const freshFromResolver = identity({
      properties: [property('P1')],
      buildings: [building('B1', 'P1')],
    });

    const reconciled = reconcilePartialScopePropertySet(old, freshFromResolver);

    expect(reconciled.properties.map((p) => p.objectId).sort()).toEqual([
      'P1',
      'P2',
      'P3',
    ]);
    expect(reconciled.buildings.map((b) => b.objectId).sort()).toEqual([
      'B1',
      'B2',
      'B3',
    ]);
    expect(reconciled.notes.some((n) => n.includes('BRF-142'))).toBe(true);

    // Den fulla BRF-131-kedjan: klassificeringen mot den rekonsilierade
    // fresh:en får ALDRIG bli en property-removal längre.
    const { classification } = classifyReverification(old, reconciled, null);
    expect(classification).not.toBe('STRUCTURAL_CHANGE');
    expect(classification).toBe('NO_CHANGE');
  });

  // STEG 7 — en äkta ny (främmande) fastighet tillkommer SAMTIDIGT som en
  // annan känd fastighet inte återupptäcks. P2 ska INTE tappas; P3 (främmande)
  // ska ALDRIG tyst merge:as in som bekräftad - befintlig granskningspolicy
  // (STRUCTURAL_CHANGE) ska fortsatt fånga den.
  it('additiv property + samtidig utebliven rediscovery: P1/P2 → resolver hittar P1+P3 ⇒ P2 behålls, P3 granskas normalt (STRUCTURAL_CHANGE), inga dubbletter', () => {
    const old = identity({
      properties: [property('P1'), property('P2')],
    });
    const freshFromResolver = identity({
      properties: [property('P1'), property('P3')],
    });

    const reconciled = reconcilePartialScopePropertySet(old, freshFromResolver);
    const ids = reconciled.properties.map((p) => p.objectId).sort();

    expect(ids).toEqual(['P1', 'P2', 'P3']);
    expect(new Set(ids).size).toBe(ids.length); // inga dubbletter

    const { classification } = classifyReverification(old, reconciled, null);
    expect(classification).toBe('STRUCTURAL_CHANGE'); // P3 måste fortfarande granskas
  });

  // STEG 8 — dokumenterat: ingen authoritative väg för en GENUIN borttagning
  // av en additivt tillagd fastighet finns idag för den adressbaserade vägen.
  // En "riktig" borttagning (helt disjunkt fresh) ska FORTFARANDE ge
  // IDENTITY_CONFLICT precis som innan denna sprint - reconciliation rör
  // aldrig detta fall (se STEG 9-testet nedan för samma gate, ur ett annat
  // vinkel). BRF-132s registerenhetsbaserade väg (untouched av denna
  // funktion) förblir den enda vägen som kan detektera en genuin removal
  // inom sin egen, fullt kända registerenhetsmängd.
  it('dokumenterat: reconciliation uppfinner INGEN authoritative removal-väg - en fullt disjunkt fresh ger fortsatt IDENTITY_CONFLICT, oförändrat', () => {
    const old = identity({ properties: [property('P1'), property('P2')] });
    const freshFromResolver = identity({ properties: [property('P9')] });

    const reconciled = reconcilePartialScopePropertySet(old, freshFromResolver);
    expect(reconciled).toBe(freshFromResolver); // helt orörd

    const { classification } = classifyReverification(old, reconciled, null);
    expect(classification).toBe('IDENTITY_CONFLICT');
  });

  // STEG 9 — en helt främmande fastighet (ingen delad alls) får ALDRIG
  // tyst merge:as in - redan täckt av STEG 8-testet ovan, men verifierar
  // här explicit att reconciliation-funktionen returnerar `fresh` BOKSTAVLIGEN
  // oförändrad (samma referens) i detta fall, inte bara samma innehåll.
  it('helt främmande fastighet (ingen överlappning): reconciliation gör INGENTING, systemet blir inte mer permissivt', () => {
    const old = identity({ properties: [property('P1')] });
    const freshFromResolver = identity({ properties: [property('P9')] });
    expect(reconcilePartialScopePropertySet(old, freshFromResolver)).toBe(
      freshFromResolver,
    );
  });

  // STEG 10 — samma objektidentitet men en kosmetiskt annorlunda
  // `designation`-text ska jämföras via identity (objectId), inte text -
  // redan garanterat av `idSet()`s objectId-baserade nycklar, men verifierat
  // explicit här mot en regression.
  it('samma objectId, annorlunda designation-text ⇒ ingen dubblett, ingen felaktig "removal" av den andra fastigheten', () => {
    const old = identity({
      properties: [
        property('P1', { designation: 'Gamla Stan 1:1' }),
        property('P2'),
      ],
    });
    const freshFromResolver = identity({
      properties: [property('P1', { designation: 'GAMLA STAN 1:1' })],
    });

    const reconciled = reconcilePartialScopePropertySet(old, freshFromResolver);
    expect(reconciled.properties).toHaveLength(2);
    expect(
      reconciled.properties.find((p) => p.objectId === 'P1')?.designation,
    ).toBe('GAMLA STAN 1:1'); // fresh's (nyare) representation vinner för den återupptäckta
    expect(
      reconciled.properties.find((p) => p.objectId === 'P2'),
    ).toBeDefined(); // oförändrad, kvar
  });

  // STEG 6/11 — exakt samma mängd (inget att rekonsiliera) ska vara en
  // ren no-op, INTE trigga en onödig `notes`-tillägg eller kopiering.
  it('fresh matchar old exakt (inget saknas) ⇒ no-op, returnerar fresh oförändrad', () => {
    const old = identity({ properties: [property('P1'), property('P2')] });
    const freshFromResolver = identity({
      properties: [property('P1'), property('P2')],
    });
    expect(reconcilePartialScopePropertySet(old, freshFromResolver)).toBe(
      freshFromResolver,
    );
  });

  // STEG 11 — reconciliation rör ALDRIG BUILDING_ADDED-mönstret: när
  // fastighetsmängden redan är identisk (BRF-141s 46 fall) finns inget att
  // rekonsiliera - byggnadsberikning (fler kända byggnader) passerar
  // igenom oförändrad, exakt som innan denna sprint.
  it('BUILDING_ADDED-mönstret (identisk fastighetsmängd, fler kända byggnader) rörs inte alls', () => {
    const old = identity({
      properties: [property('P1'), property('P2')],
      buildings: [building('B1', 'P1')],
    });
    const freshFromResolver = identity({
      properties: [property('P1'), property('P2')],
      buildings: [
        building('B1', 'P1'),
        building('B2', 'P1'),
        building('B3', 'P2'),
      ],
    });
    const reconciled = reconcilePartialScopePropertySet(old, freshFromResolver);
    expect(reconciled).toBe(freshFromResolver);
    expect(reconciled.buildings).toHaveLength(3);
  });

  // Ett fresh-resultat som INTE är VERIFIED (t.ex. de tre kända
  // IDENTITY_CONFLICT-fallen, BRF-141) får ALDRIG genomgå reconciliation -
  // klassificeringens "fresh.status !== VERIFIED ⇒ IDENTITY_CONFLICT"-gren
  // ska fortsätta fungera bit-för-bit oförändrad.
  it('fresh.status !== VERIFIED (t.ex. UNRESOLVED/CANDIDATE) ⇒ reconciliation gör ingenting, IDENTITY_CONFLICT-semantiken oförändrad', () => {
    const old = identity({
      properties: [
        property('P1'),
        property('P2'),
        property('P3'),
        property('P4'),
      ],
    });
    const freshUnresolved = identity({ status: 'UNRESOLVED', properties: [] });
    expect(reconcilePartialScopePropertySet(old, freshUnresolved)).toBe(
      freshUnresolved,
    );
    expect(
      classifyReverification(old, freshUnresolved, null).classification,
    ).toBe('IDENTITY_CONFLICT');

    const freshCandidate = identity({ status: 'CANDIDATE', properties: [] });
    expect(reconcilePartialScopePropertySet(old, freshCandidate)).toBe(
      freshCandidate,
    );
  });
});
