import {
  buildPersonKeyBackfillPlan,
  PersonKeyPlannerInputRow,
} from './board-person-key-backfill-planner';

function row(
  overrides: Partial<PersonKeyPlannerInputRow>,
): PersonKeyPlannerInputRow {
  return {
    id: 'id-default',
    brfId: 'brf-1',
    name: 'Anna Andersson',
    personKey: null,
    verificationStatus: 'UNVERIFIED',
    role: 'LEDAMOT',
    reportingYear: null,
    documentId: null,
    phone: null,
    email: null,
    ...overrides,
  };
}

function classificationOf(
  plan: ReturnType<typeof buildPersonKeyBackfillPlan>,
  id: string,
) {
  const entry = plan.entries.find((e) => e.boardMemberId === id);
  if (!entry) throw new Error(`Ingen entry för ${id}`);
  return entry;
}

describe('buildPersonKeyBackfillPlan', () => {
  // 1. Samma person, samma BRF, flera år.
  it('grupperar samma person över flera år i samma BRF som SAFE_AUTO_BACKFILL med samma nyckel', () => {
    const rows = [
      row({ id: 'a', reportingYear: 2023, name: 'Anna Andersson' }),
      row({ id: 'b', reportingYear: 2024, name: 'Anna Andersson' }),
    ];
    const plan = buildPersonKeyBackfillPlan(rows);
    const a = classificationOf(plan, 'a');
    const b = classificationOf(plan, 'b');
    expect(a.classification).toBe('SAFE_AUTO_BACKFILL');
    expect(b.classification).toBe('SAFE_AUTO_BACKFILL');
    expect(a.proposedPersonKey).toBe(b.proposedPersonKey);
  });

  // 2. Samma person med rollbyte.
  it('tillåter rollbyte över år utan att blockera', () => {
    const rows = [
      row({ id: 'a', reportingYear: 2024, role: 'LEDAMOT' }),
      row({ id: 'b', reportingYear: 2025, role: 'ORDFORANDE' }),
    ];
    const plan = buildPersonKeyBackfillPlan(rows);
    expect(classificationOf(plan, 'a').classification).toBe(
      'SAFE_AUTO_BACKFILL',
    );
    expect(classificationOf(plan, 'b').classification).toBe(
      'SAFE_AUTO_BACKFILL',
    );
  });

  // 3. Samma namn i två olika BRF:er - ska INTE blockeras, olika grupper.
  it('behandlar samma namn i två olika BRF som helt oberoende (ingen cross-BRF-koppling)', () => {
    const rows = [
      row({ id: 'a', brfId: 'brf-1' }),
      row({ id: 'b', brfId: 'brf-2' }),
    ];
    const plan = buildPersonKeyBackfillPlan(rows);
    expect(classificationOf(plan, 'a').classification).toBe(
      'SAFE_AUTO_BACKFILL',
    );
    expect(classificationOf(plan, 'b').classification).toBe(
      'SAFE_AUTO_BACKFILL',
    );
    expect(plan.summary.collisionAudit.crossBrfBlockerCount).toBe(0);
    expect(plan.summary.collisionAudit.personKeyReusedAcrossBrfCount).toBe(1);
  });

  // 4. Två personer med samma namn i samma BRF, samma år, olika roll -> blockeras.
  it('blockerar två rader med samma namn, samma BRF, samma år men olika roll', () => {
    const rows = [
      row({ id: 'a', reportingYear: 2024, role: 'LEDAMOT' }),
      row({ id: 'b', reportingYear: 2024, role: 'ORDFORANDE' }),
    ];
    const plan = buildPersonKeyBackfillPlan(rows);
    expect(classificationOf(plan, 'a').classification).toBe('REVIEW_REQUIRED');
    expect(classificationOf(plan, 'b').classification).toBe('REVIEW_REQUIRED');
    expect(classificationOf(plan, 'a').blockers).toContain(
      'SAME_YEAR_ROLE_CONFLICT:2024',
    );
  });

  // literal duplicate: samma år, samma roll, två olika id -> flaggas också.
  it('flaggar en literal duplicerad rad (samma år+roll, olika id) som REVIEW_REQUIRED', () => {
    const rows = [
      row({ id: 'a', reportingYear: 2024, role: 'LEDAMOT' }),
      row({ id: 'b', reportingYear: 2024, role: 'LEDAMOT' }),
    ];
    const plan = buildPersonKeyBackfillPlan(rows);
    expect(classificationOf(plan, 'a').classification).toBe('REVIEW_REQUIRED');
    expect(classificationOf(plan, 'a').blockers).toContain(
      'DUPLICATE_SAME_YEAR_ROLE:2024',
    );
  });

  // 5. Whitespace/case-normalisering.
  it('normaliserar whitespace och case till samma nyckel', () => {
    const rows = [
      row({ id: 'a', name: 'Anna Andersson' }),
      row({ id: 'b', name: '  ANNA   ANDERSSON ' }),
    ];
    const plan = buildPersonKeyBackfillPlan(rows);
    expect(classificationOf(plan, 'a').proposedPersonKey).toBe(
      classificationOf(plan, 'b').proposedPersonKey,
    );
    expect(classificationOf(plan, 'a').classification).toBe(
      'SAFE_AUTO_BACKFILL',
    );
  });

  // 6. Unicode/diakritik.
  it('normaliserar diakritiska tecken till samma nyckel (Åsa vs Asa)', () => {
    const rows = [
      row({ id: 'a', name: 'Åsa Öberg' }),
      row({ id: 'b', name: 'Asa Oberg' }),
    ];
    const plan = buildPersonKeyBackfillPlan(rows);
    expect(classificationOf(plan, 'a').proposedPersonKey).toBe(
      classificationOf(plan, 'b').proposedPersonKey,
    );
  });

  // 7. Initial + efternamn ska INTE räknas som samma person.
  it('behandlar en initial-förkortning som en ANNAN identitet än fullt namn', () => {
    const rows = [
      row({ id: 'a', name: 'Anna Andersson' }),
      row({ id: 'b', name: 'A Andersson' }),
    ];
    const plan = buildPersonKeyBackfillPlan(rows);
    expect(classificationOf(plan, 'a').proposedPersonKey).not.toBe(
      classificationOf(plan, 'b').proposedPersonKey,
    );
    // Båda ensamma i sina respektive grupper -> fortfarande säkra var för sig.
    expect(classificationOf(plan, 'a').classification).toBe(
      'SAFE_AUTO_BACKFILL',
    );
    expect(classificationOf(plan, 'b').classification).toBe(
      'SAFE_AUTO_BACKFILL',
    );
  });

  // 8. Osäker stavningsvariation ska INTE slås ihop.
  it('behandlar en stavningsvariation ("Anne" vs "Anna") som olika identiteter', () => {
    const rows = [
      row({ id: 'a', name: 'Anna Andersson' }),
      row({ id: 'b', name: 'Anne Andersson' }),
    ];
    const plan = buildPersonKeyBackfillPlan(rows);
    expect(classificationOf(plan, 'a').proposedPersonKey).not.toBe(
      classificationOf(plan, 'b').proposedPersonKey,
    );
  });

  // 9. Motstridiga kontaktuppgifter blockerar.
  it('blockerar en grupp med motstridiga telefonnummer', () => {
    const rows = [
      row({ id: 'a', reportingYear: 2023, phone: '070-111 11 11' }),
      row({ id: 'b', reportingYear: 2024, phone: '070-222 22 22' }),
    ];
    const plan = buildPersonKeyBackfillPlan(rows);
    expect(classificationOf(plan, 'a').classification).toBe('REVIEW_REQUIRED');
    expect(classificationOf(plan, 'a').blockers).toContain('PHONE_CONFLICT');
  });

  it('blockerar en grupp med motstridiga e-postadresser', () => {
    const rows = [
      row({ id: 'a', reportingYear: 2023, email: 'anna@example.com' }),
      row({ id: 'b', reportingYear: 2024, email: 'anna@other.com' }),
    ];
    const plan = buildPersonKeyBackfillPlan(rows);
    expect(classificationOf(plan, 'a').classification).toBe('REVIEW_REQUIRED');
    expect(classificationOf(plan, 'a').blockers).toContain('EMAIL_CONFLICT');
  });

  it('tillåter samma (normaliserade) kontaktuppgift upprepad över flera rader', () => {
    const rows = [
      row({ id: 'a', reportingYear: 2023, phone: '070-111 11 11' }),
      row({ id: 'b', reportingYear: 2024, phone: '0701111111' }),
    ];
    const plan = buildPersonKeyBackfillPlan(rows);
    expect(classificationOf(plan, 'a').classification).toBe(
      'SAFE_AUTO_BACKFILL',
    );
  });

  // 10. Befintlig korrekt personKey.
  it('markerar en rad vars personKey redan matchar den beräknade nyckeln som ALREADY_LINKED', () => {
    const rows = [row({ id: 'a', personKey: 'anna andersson' })];
    const plan = buildPersonKeyBackfillPlan(rows);
    expect(classificationOf(plan, 'a').classification).toBe('ALREADY_LINKED');
  });

  // 11. Befintlig motstridig personKey.
  it('markerar en rad vars personKey INTE matchar den beräknade nyckeln som AMBIGUOUS', () => {
    const rows = [row({ id: 'a', personKey: 'ett-helt-annat-varde' })];
    const plan = buildPersonKeyBackfillPlan(rows);
    expect(classificationOf(plan, 'a').classification).toBe('AMBIGUOUS');
    expect(classificationOf(plan, 'a').blockers).toContain(
      'EXISTING_PERSON_KEY_MISMATCH',
    );
  });

  it('blockerar även syskonrader i samma grupp när en av dem har en motstridig befintlig personKey', () => {
    const rows = [
      row({ id: 'a', reportingYear: 2023, personKey: 'fel-nyckel' }),
      row({ id: 'b', reportingYear: 2024, personKey: null }),
    ];
    const plan = buildPersonKeyBackfillPlan(rows);
    expect(classificationOf(plan, 'a').classification).toBe('AMBIGUOUS');
    expect(classificationOf(plan, 'b').classification).toBe('AMBIGUOUS');
    expect(classificationOf(plan, 'b').proposedPersonKey).toBeNull();
  });

  // 12. Cross-BRF isolation - se test 3 ovan (tydligare namngivet här).
  it('isolerar identitet strikt per brfId (cross-BRF isolation)', () => {
    const rows = [
      row({ id: 'a', brfId: 'brf-1', personKey: 'anna andersson' }),
      row({ id: 'b', brfId: 'brf-2', personKey: null }),
    ];
    const plan = buildPersonKeyBackfillPlan(rows);
    expect(classificationOf(plan, 'a').classification).toBe('ALREADY_LINKED');
    expect(classificationOf(plan, 'b').classification).toBe(
      'SAFE_AUTO_BACKFILL',
    );
  });

  // 13. Deterministisk personKey.
  it('ger samma proposedPersonKey vid upprepad körning (determinism)', () => {
    const rows = [row({ id: 'a', name: 'Anna Andersson' })];
    const plan1 = buildPersonKeyBackfillPlan(rows);
    const plan2 = buildPersonKeyBackfillPlan(rows);
    expect(classificationOf(plan1, 'a').proposedPersonKey).toBe(
      classificationOf(plan2, 'a').proposedPersonKey,
    );
    expect(plan1.summary.fingerprint).toBe(plan2.summary.fingerprint);
  });

  // 15. Stale-plan/fingerprint-skydd (fingerprint ändras när populationen ändras).
  it('ger olika fingerprint när SAFE-populationen förändras', () => {
    const rows1 = [row({ id: 'a' })];
    const rows2 = [row({ id: 'a' }), row({ id: 'b', brfId: 'brf-2' })];
    const plan1 = buildPersonKeyBackfillPlan(rows1);
    const plan2 = buildPersonKeyBackfillPlan(rows2);
    expect(plan1.summary.fingerprint).not.toBe(plan2.summary.fingerprint);
  });

  it('ger samma fingerprint när endast icke-SAFE-rader förändras', () => {
    const rowsA = [
      row({ id: 'a' }),
      row({
        id: 'x',
        reportingYear: 2023,
        role: 'LEDAMOT',
        name: 'Konflikt Person',
      }),
      row({
        id: 'y',
        reportingYear: 2023,
        role: 'ORDFORANDE',
        name: 'Konflikt Person',
      }),
    ];
    const rowsB = [
      row({ id: 'a' }),
      row({
        id: 'x',
        reportingYear: 2030,
        role: 'LEDAMOT',
        name: 'Konflikt Person',
      }),
      row({
        id: 'y',
        reportingYear: 2030,
        role: 'ORDFORANDE',
        name: 'Konflikt Person',
      }),
    ];
    const planA = buildPersonKeyBackfillPlan(rowsA);
    const planB = buildPersonKeyBackfillPlan(rowsB);
    expect(classificationOf(planB, 'x').classification).toBe('REVIEW_REQUIRED');
    // 'a' är SAFE i båda, x/y förblir blockerade i båda (fast med olika
    // blockers) - SAFE-mängden (id+nyckel) är identisk -> samma fingerprint.
    expect(planA.summary.fingerprint).toBe(planB.summary.fingerprint);
  });

  // EXCLUDED (REJECTED).
  it('exkluderar en REJECTED-rad helt, oavsett övriga rader i gruppen', () => {
    const rows = [
      row({ id: 'a', verificationStatus: 'REJECTED' }),
      row({ id: 'b', reportingYear: 2024 }),
    ];
    const plan = buildPersonKeyBackfillPlan(rows);
    expect(classificationOf(plan, 'a').classification).toBe('EXCLUDED');
    expect(classificationOf(plan, 'a').proposedPersonKey).toBeNull();
    expect(classificationOf(plan, 'b').classification).toBe(
      'SAFE_AUTO_BACKFILL',
    );
  });

  it('en REJECTED-rad med ett namn som annars skulle kollidera stör inte gruppens övriga bedömning', () => {
    const rows = [
      row({
        id: 'a',
        verificationStatus: 'REJECTED',
        reportingYear: 2023,
        role: 'ORDFORANDE',
      }),
      row({ id: 'b', reportingYear: 2024, role: 'LEDAMOT' }),
    ];
    const plan = buildPersonKeyBackfillPlan(rows);
    expect(classificationOf(plan, 'a').classification).toBe('EXCLUDED');
    // Ingen SAME_YEAR_ROLE_CONFLICT eftersom 'a' aldrig deltar i grupperingen.
    expect(classificationOf(plan, 'b').classification).toBe(
      'SAFE_AUTO_BACKFILL',
    );
  });

  // INSUFFICIENT_IDENTITY.
  it('markerar ett extremt kort/tomt normaliserat namn som INSUFFICIENT_IDENTITY', () => {
    const rows = [row({ id: 'a', name: '  ' })];
    const plan = buildPersonKeyBackfillPlan(rows);
    expect(classificationOf(plan, 'a').classification).toBe(
      'INSUFFICIENT_IDENTITY',
    );
  });

  // Summering / totals.
  it('summerar countsByClassification så att totalen matchar antalet rader', () => {
    const rows = [
      row({ id: 'a' }),
      row({ id: 'b', verificationStatus: 'REJECTED' }),
      row({ id: 'c', personKey: 'anna andersson' }),
      row({ id: 'd', name: '' }),
    ];
    const plan = buildPersonKeyBackfillPlan(rows);
    const total = Object.values(plan.summary.countsByClassification).reduce(
      (a, b) => a + b,
      0,
    );
    expect(total).toBe(rows.length);
  });

  it('returnerar tomt resultat för tom indata utan att kasta fel', () => {
    const plan = buildPersonKeyBackfillPlan([]);
    expect(plan.entries).toHaveLength(0);
    expect(plan.summary.totalRows).toBe(0);
  });
});
