import {
  BOARD_EXTRACTOR_VERSION,
  extractBoardObservations,
  verifyEvidence,
} from './board-observation-extractor';

/**
 * BRF-114 §31 - deterministisk styrelseobservation. Fixturerna speglar
 * verkliga format (platt PDF_TEXT_LAYER-text utan radbrytningar, samt
 * OCR-liknande text med radbrytningar). Inga riktiga personer.
 */

const KERSTINS_LIKE_PAGE =
  'Brf Testgården Org.nr 769600-0001 2 (14) Förvaltning Föreningen har avtal med Fastum AB gällande ekonomisk förvaltning. ' +
  'Styrelse Styrelsen har efter ordinarie föreningsstämma den 2 april 2025 haft följande sammansättning: ' +
  'Ledamöter Anna Andersson Ordförande Bertil Bengtsson Cecilia Carlsson Erik Eriksson (Avgått 2026) ' +
  'Suppleanter Nils Nilsson Jenny Johansson Föreningens firma tecknas, förutom av styrelsen, av styrelsens ledamöter två i förening. ' +
  'Styrelsen har under året haft tolv protokollförda sammanträden. ' +
  'Valberedning Vid föreningsstämman valdes följande personer in i valberedningen: Sammankallande Viktor Valberg Sara Svensson ' +
  'Revisorer Ordinarie revisor Rolf Revisorsson och suppleant Rut Ruthsson verksamma på Förenade Revisorer. ' +
  'Arvoden Stämman beslöt att arvodet till styrelsens ledamöter ska vara två prisbasbelopp.';

const SIGNATURE_PAGE =
  'Brf Testgården Org.nr 769600-0001 14 (14) Göteborg den dag som framgår av våra elektroniska underskrifter Anna Andersson Bertil Bengtsson';

describe('BRF-114 board-observation-extractor', () => {
  it('rubriklista (platt Fastum-format): ordförande explicit, ledamöter/suppleanter ur rubriken, valberedning/revisorer exkluderade', () => {
    const r = extractBoardObservations([
      { pageNumber: 5, text: KERSTINS_LIKE_PAGE },
      { pageNumber: 14, text: SIGNATURE_PAGE },
    ]);
    const byName = Object.fromEntries(r.members.map((m) => [m.name, m]));
    expect(byName['Anna Andersson'].role).toBe('ORDFORANDE');
    expect(byName['Anna Andersson'].canonicalRole).toBe('CHAIR');
    expect(byName['Anna Andersson'].sourceRoleText).toBe('Ordförande');
    // återkommer på signatursidan -> HIGH bumpas till VERY_HIGH
    expect(byName['Anna Andersson'].confidence).toBe('VERY_HIGH');
    expect(byName['Bertil Bengtsson'].role).toBe('LEDAMOT');
    expect(byName['Bertil Bengtsson'].sourceRoleText).toBe('Ledamöter');
    expect(byName['Bertil Bengtsson'].matchKind).toBe('HEADING_LIST');
    expect(byName['Bertil Bengtsson'].confidence).toBe('HIGH'); // MEDIUM + signatursida
    expect(byName['Cecilia Carlsson'].confidence).toBe('MEDIUM');
    expect(byName['Erik Eriksson'].role).toBe('LEDAMOT');
    expect(byName['Erik Eriksson'].notes).toEqual(['(Avgått 2026)']);
    expect(byName['Nils Nilsson'].role).toBe('SUPPLEANT');
    expect(byName['Jenny Johansson'].canonicalRole).toBe('DEPUTY');
    expect(r.members).toHaveLength(6);
    expect(r.members.every((m) => m.classification === 'BOARD')).toBe(true);
    // Ordföranden listas inte dessutom som generell ledamot.
    expect(r.members.filter((m) => m.name === 'Anna Andersson')).toHaveLength(
      1,
    );

    const ex = Object.fromEntries(r.excluded.map((e) => [e.name, e.reason]));
    expect(ex['Viktor Valberg']).toBe('NOMINATION_COMMITTEE');
    expect(ex['Sara Svensson']).toBe('NOMINATION_COMMITTEE');
    expect(ex['Rolf Revisorsson']).toBe('AUDITOR');
    expect(ex['Rut Ruthsson']).toBeDefined();
    expect(Object.keys(ex)).not.toContain('Förenade Revisorer');
    expect(Object.keys(ex)).not.toContain('Arvoden Stämman');
    expect(r.members.map((m) => m.name)).not.toContain('Föreningens firma');
    expect(r.boardContext).toMatch(
      /efter ordinarie föreningsstämma den 2 april 2025/,
    );
    expect(r.pagesConsidered).toEqual([5]);
    expect(r.candidateTextChars).toBeGreaterThan(0);
    expect(r.candidateTextChars).toBeLessThan(
      KERSTINS_LIKE_PAGE.length + SIGNATURE_PAGE.length,
    );
  });

  it('evidensen återfinns ordagrant i sidtexten för varje observation', () => {
    const pages = [{ pageNumber: 5, text: KERSTINS_LIKE_PAGE }];
    const r = extractBoardObservations(pages);
    for (const m of [...r.members, ...r.excluded]) {
      expect(verifyEvidence(pages[0].text, m.evidenceText)).toBe(true);
      expect(m.pageNumber).toBe(5);
    }
    expect(verifyEvidence(pages[0].text, 'Detta står inte i dokumentet')).toBe(
      false,
    );
    expect(verifyEvidence(undefined, 'x')).toBe(false);
  });

  it('vice ordförande, kassör, sekreterare, ledamot, suppleant via explicita "Namn, Roll"-segment med svenska tecken och radbrytningar', () => {
    const text =
      'Styrelsen har under året bestått av:\nÅsa Öberg, ordförande\nLars-Erik Ährlund, vice ordförande\nMärta Källström, kassör\nBo Sjöö, sekreterare\nPer Persson, ledamot\nKarin Karlsson, suppleant\nRevisor: Rune Revisor\n';
    const r = extractBoardObservations([{ pageNumber: 3, text }]);
    const roles = Object.fromEntries(r.members.map((m) => [m.name, m.role]));
    expect(roles['Åsa Öberg']).toBe('ORDFORANDE');
    expect(roles['Lars-Erik Ährlund']).toBe('VICE_ORDFORANDE');
    expect(roles['Märta Källström']).toBe('KASSOR');
    expect(roles['Bo Sjöö']).toBe('SEKRETERARE');
    expect(roles['Per Persson']).toBe('LEDAMOT');
    expect(roles['Karin Karlsson']).toBe('SUPPLEANT');
    expect(r.members.every((m) => m.confidence === 'HIGH')).toBe(true);
    expect(r.excluded.map((e) => e.name)).toContain('Rune Revisor');
    expect(r.members.map((m) => m.name)).not.toContain('Rune Revisor');
  });

  it('tabellayout "Namn Roll" utan avgränsare och grupproll "med A och B som suppleanter"', () => {
    const text =
      'Styrelsens sammansättning: Klas Pettersson Ordförande Susanne Lundberg Sekreterare med Maria Nilsson och Lars Persson som suppleanter. Resultaträkning';
    const r = extractBoardObservations([{ pageNumber: 2, text }]);
    const roles = Object.fromEntries(r.members.map((m) => [m.name, m.role]));
    expect(roles['Klas Pettersson']).toBe('ORDFORANDE');
    expect(roles['Susanne Lundberg']).toBe('SEKRETERARE');
    expect(roles['Maria Nilsson']).toBe('SUPPLEANT');
    expect(roles['Lars Persson']).toBe('SUPPLEANT');
  });

  it('förvaltare, stämmoordförande och stämmosekreterare exkluderas med orsak; en person i både styrelse- och exkluderad roll blir REVIEW_REQUIRED', () => {
    const text =
      'Styrelsen har bestått av: Anna Andersson, ordförande; Bo Bosson, ledamot; Cia Cison, suppleant. ' +
      'Ekonomisk förvaltare: Fanny Förvaltare. Stämmoordförande: Sten Stämma. Sekreterare vid stämman: Siv Sekreterare. ' +
      'Revisor: Bo Bosson.';
    const r = extractBoardObservations([{ pageNumber: 4, text }]);
    const ex = Object.fromEntries(r.excluded.map((e) => [e.name, e.reason]));
    expect(ex['Fanny Förvaltare']).toBe('MANAGER');
    expect(ex['Sten Stämma']).toBe('MEETING_CHAIR');
    expect(ex['Siv Sekreterare']).toBe('MEETING_SECRETARY');
    expect(r.members.map((m) => m.name)).not.toContain('Fanny Förvaltare');
    expect(r.members.map((m) => m.name)).not.toContain('Sten Stämma');
    const bo = r.members.find((m) => m.name === 'Bo Bosson')!;
    expect(bo.classification).toBe('REVIEW_REQUIRED');
    expect(bo.confidence).toBe('LOW');
  });

  it('tvetydig rubriklista (udda antal namnord) blir REVIEW_REQUIRED i stället för en gissad delning', () => {
    const text =
      'Styrelsen har haft följande sammansättning: Ledamöter Anna Andersson Bertil Bengtsson Cecilia Föreningens firma tecknas av styrelsen.';
    const r = extractBoardObservations([{ pageNumber: 1, text }]);
    expect(r.members).toHaveLength(1);
    expect(r.members[0].classification).toBe('REVIEW_REQUIRED');
    expect(r.members[0].confidence).toBe('LOW');
    expect(r.warnings.join(' ')).toMatch(/kunde inte delas säkert/);
  });

  it('samma namn med två specifika roller eller två personer på en enpersonsroll -> CONFLICT', () => {
    const text =
      'Styrelsen har bestått av: Anna Andersson, ordförande; Bo Bosson, ordförande; Cia Cison, kassör; Cia Cison, sekreterare.';
    const r = extractBoardObservations([{ pageNumber: 1, text }]);
    const anna = r.members.filter((m) => m.name === 'Anna Andersson');
    const bo = r.members.filter((m) => m.name === 'Bo Bosson');
    const cia = r.members.filter((m) => m.name === 'Cia Cison');
    expect(anna.every((m) => m.confidence === 'CONFLICT')).toBe(true);
    expect(bo.every((m) => m.confidence === 'CONFLICT')).toBe(true);
    expect(cia).toHaveLength(2);
    expect(
      cia.every(
        (m) =>
          m.confidence === 'CONFLICT' && m.classification === 'REVIEW_REQUIRED',
      ),
    ).toBe(true);
  });

  it('samma person i två sektioner dedupliceras (tidigaste sidan), och inget styrelseavsnitt ger tom, varnad output', () => {
    const t1 = 'Styrelsen har bestått av: Anna Andersson, ordförande.';
    const t2 = 'Föreningens styrelse: Anna Andersson, ordförande.';
    const r = extractBoardObservations([
      { pageNumber: 2, text: t1 },
      { pageNumber: 9, text: t2 },
    ]);
    expect(r.members.filter((m) => m.name === 'Anna Andersson')).toHaveLength(
      1,
    );
    expect(r.members[0].pageNumber).toBe(2);
    const none = extractBoardObservations([
      { pageNumber: 1, text: 'Resultaträkning Balansräkning' },
    ]);
    expect(none.members).toEqual([]);
    expect(none.warnings[0]).toMatch(/Inget styrelseavsnitt/);
  });

  // -------------------------------------------------------------------
  // BRF-114 (hardening) §22 - negativa fixturer
  // -------------------------------------------------------------------

  it('extraktionsreglerna bär en versionsstämpel', () => {
    expect(BOARD_EXTRACTOR_VERSION).toMatch(/^BRF-114\.\d+$/);
  });

  it('F: ett namn som bara nämns i löptext utanför styrelseavsnittet blir aldrig en styrelseobservation', () => {
    const r = extractBoardObservations([
      {
        pageNumber: 3,
        text: 'Under året har Karin Karlsson skött trädgårdsgruppen och Olof Olsson hållit i grillkvällen. Styrelse Styrelsen har haft följande sammansättning: Anna Andersson, Ordförande; Bertil Bengtsson, Ledamot.',
      },
    ]);
    expect(r.members.map((m) => m.name).sort()).toEqual([
      'Anna Andersson',
      'Bertil Bengtsson',
    ]);
    expect(r.members.some((m) => /Karin|Olof/.test(m.name))).toBe(false);
  });

  it('G: illa formaterad tabell (extra blanksteg, radbrytningar mitt i) ger antingen rätt roll eller REVIEW_REQUIRED - aldrig en gissad fel roll', () => {
    const r = extractBoardObservations([
      {
        pageNumber: 4,
        text: 'Styrelse\nStyrelsen har bestått av:\nAnna    Andersson\n\nOrdförande\nBertil Bengtsson   Ledamot\nCecilia\nCarlsson Suppleant\n',
      },
    ]);
    const byName = new Map(
      r.members.map((m) => [m.name.replace(/\s+/g, ' '), m]),
    );
    const anna = byName.get('Anna Andersson');
    const bertil = byName.get('Bertil Bengtsson');
    expect(bertil?.role).toBe('LEDAMOT');
    if (anna && anna.classification === 'BOARD')
      expect(anna.role).toBe('ORDFORANDE');
    for (const m of r.members)
      expect(['ORDFORANDE', 'LEDAMOT', 'SUPPLEANT']).toContain(m.role);
  });

  it('J: endast revisorer utan styrelseavsnitt ger noll styrelseobservationer, exkluderade revisorer och en varning', () => {
    const r = extractBoardObservations([
      {
        pageNumber: 2,
        text: 'Revisorer Ordinarie revisor Rolf Revisorsson och revisorssuppleant Rut Ruthsson, båda från Revisionsbyrån AB. Arvoden Stämman beslöt om arvode.',
      },
    ]);
    // Utan styrelseavsnitt görs ingen styrelseobservation alls - revisorerna
    // blir varken styrelse eller (utanför ett styrelseavsnitt) exkluderingsrader.
    expect(r.members).toEqual([]);
    expect(r.sections).toEqual([]);
    expect(r.excluded.some((e) => e.reason === 'OTHER')).toBe(false);
    expect(r.warnings.length).toBeGreaterThan(0);
  });

  it('K: firmatecknare utan styrelseroll exkluderas (SIGNATORY_ONLY); firmatecknare som uttryckligen också är ledamot behåller styrelserollen', () => {
    const r = extractBoardObservations([
      {
        pageNumber: 5,
        text: 'Styrelse Styrelsen har haft följande sammansättning: Anna Andersson, Ordförande; Bertil Bengtsson, Ledamot. Firmatecknare: Fredrik Firmason. Bertil Bengtsson valdes till firmatecknare tillsammans med ordföranden.',
      },
    ]);
    expect(
      r.excluded.some(
        (e) => e.name === 'Fredrik Firmason' && e.reason === 'SIGNATORY_ONLY',
      ),
    ).toBe(true);
    expect(r.members.some((m) => m.name === 'Fredrik Firmason')).toBe(false);
    const bertil = r.members.find((m) => m.name === 'Bertil Bengtsson');
    expect(bertil).toBeDefined();
    expect(bertil!.role).toBe('LEDAMOT');
  });

  it('justerare, stämmans protokolljusterare och kontaktperson exkluderas med egen orsak', () => {
    const r = extractBoardObservations([
      {
        pageNumber: 5,
        text: 'Styrelse Styrelsen har haft följande sammansättning: Anna Andersson, Ordförande; Bertil Bengtsson, Ledamot. Vid stämman valdes Justerare: Jonas Justersson. Kontaktperson: Kalle Kontaktsson, tel växel.',
      },
    ]);
    expect(r.members.map((m) => m.name).sort()).toEqual([
      'Anna Andersson',
      'Bertil Bengtsson',
    ]);
    expect(r.excluded.find((e) => e.name === 'Jonas Justersson')?.reason).toBe(
      'MEETING_ADJUSTER',
    );
    expect(r.excluded.find((e) => e.name === 'Kalle Kontaktsson')?.reason).toBe(
      'CONTACT_PERSON',
    );
  });

  it('L: två snarlika namn blir två separata observationer, aldrig ihopslagna', () => {
    const r = extractBoardObservations([
      {
        pageNumber: 5,
        text: 'Styrelse Styrelsen har haft följande sammansättning: Anna Andersson, Ordförande; Anna Andersson-Berg, Ledamot; Anders Andersson, Suppleant.',
      },
    ]);
    expect(r.members.map((m) => `${m.name}|${m.role}`).sort()).toEqual([
      'Anders Andersson|SUPPLEANT',
      'Anna Andersson-Berg|LEDAMOT',
      'Anna Andersson|ORDFORANDE',
    ]);
  });

  it('pilot A-mönster: "Revisorer har varit: X med Y som suppleant" ger Y som revisorssuppleant - aldrig styrelsesuppleant', () => {
    const r = extractBoardObservations([
      {
        pageNumber: 6,
        text:
          'Styrelsens sammansättning Namn Roll Zeynep Zeta Ordförande Fredrik Fors Ledamot Marko Mark Ledamot Firman tecknas av styrelsen. ' +
          'Revisorer har varit: Eva Ek med Yvonne Yster som suppleant valda av föreningen, samt en av HSB Riksförbund utsedd revisor hos Borevision i Sverige AB. ' +
          'Valberedning har varit: Anna-Lena Undén (sammankallande), Ann Alm samt Markus Moln, valda vid föreningsstämman.',
      },
    ]);
    expect(r.members.map((m) => `${m.name}|${m.role}`).sort()).toEqual([
      'Fredrik Fors|LEDAMOT',
      'Marko Mark|LEDAMOT',
      'Zeynep Zeta|ORDFORANDE',
    ]);
    expect(r.members.some((m) => m.name === 'Yvonne Yster')).toBe(false);
    expect(r.excluded.find((e) => e.name === 'Yvonne Yster')?.reason).toBe(
      'AUDITOR_DEPUTY',
    );
    expect(r.excluded.some((e) => /^hos /.test(e.name))).toBe(false);
  });

  it('pilot D-mönster: tabellhuvud ("Uppdrag Mandat") blir aldrig en person - varken styrelse eller exkluderad', () => {
    const r = extractBoardObservations([
      {
        pageNumber: 6,
        text:
          'Styrelse Efter senaste stämman och därpå följande konstituerande har styrelsen haft följande sammansättning Ordinarie ledamöter Uppdrag Mandat t.o.m ordinarie stämma Henrik Hav Ordförande 2026 Klas Kal Vice ordförande 2026 Emma Eng Sekreterare 2027 Fredrik Fjäll Ledamot 2026 ' +
          'Styrelsesuppleanter Uppdrag Mandat t.o.m ordinarie stämma Jakob Jord Suppleant 2026 Avgått under räkenskapsåret Thea Trä Suppleant 2027 ' +
          'Revisorer och övriga funktionärer Ordinarie revisorer Uppdrag Mandat t.o.m ordinarie stämma Lars Lund Revisor 2026 Valberedning Mandat t.o.m ordinarie stämma Charlotte Cham 2026',
      },
    ]);
    expect(r.members.map((m) => m.name)).not.toContain('Uppdrag');
    expect(r.members.map((m) => `${m.name}|${m.role}`).sort()).toEqual([
      'Emma Eng|SEKRETERARE',
      'Fredrik Fjäll|LEDAMOT',
      'Henrik Hav|ORDFORANDE',
      'Jakob Jord|SUPPLEANT',
      'Klas Kal|VICE_ORDFORANDE',
      'Thea Trä|SUPPLEANT',
    ]);
    expect(r.excluded.every((e) => e.name !== 'Uppdrag Mandat')).toBe(true);
    // §18: "avgått under året" bevaras som evidens på observationen, personen finns kvar.
    expect(
      r.members
        .find((m) => m.name === 'Jakob Jord')
        ?.notes.some((n) => /^Avgått under räkenskapsåret/.test(n)),
    ).toBe(true);
    expect(
      r.members
        .find((m) => m.name === 'Thea Trä')
        ?.notes.some((n) => /Avgått/.test(n)),
    ).toBe(false);
    expect(r.excluded.find((e) => e.name === 'Lars Lund')?.reason).toBe(
      'AUDITOR',
    );
    expect(r.excluded.find((e) => e.name === 'Charlotte Cham')?.reason).toBe(
      'NOMINATION_COMMITTEE',
    );
  });

  it('pilot B-mönster: "Revisorer Bernt B Internrevisor Tommy T Revisorssuppleant" ger inga skräpnamn ("Sammanträden och", "Internrevisor Tommy")', () => {
    const r = extractBoardObservations([
      {
        pageNumber: 5,
        text:
          'Styrelsens sammansättning Markus Berg Ordförande Christer Norr Vice ordförande Petra Ny Suppleant Valberedning Anna Hjelm Gunnar Jon ' +
          'Firmateckning Föreningen tecknas av två av ledamöterna i förening Revisorer Bernt Nord Internrevisor Tommy Torp Revisorssuppleant Revisorsringen Sverige AB Revisor Sammanträden och styrelsemöten Ordinarie föreningsstämma hölls 2025-05-21.',
      },
    ]);
    expect(r.members.map((m) => `${m.name}|${m.role}`).sort()).toEqual([
      'Christer Norr|VICE_ORDFORANDE',
      'Markus Berg|ORDFORANDE',
      'Petra Ny|SUPPLEANT',
    ]);
    const exNames = r.excluded.map((e) => e.name);
    expect(exNames).not.toContain('Sammanträden och');
    expect(exNames).not.toContain('Internrevisor Tommy');
    expect(exNames).toContain('Tommy Torp');
    expect(exNames).toContain('Bernt Nord');
  });
});
