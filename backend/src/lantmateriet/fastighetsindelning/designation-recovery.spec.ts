import {
  classifyDesignationCandidate,
  detectMunicipalityMismatch,
  detectPossibleGenitiveForm,
  DesignationRecoveryCandidateInput,
  normalizeDesignationInput,
} from './designation-recovery';
import { FastighetsindelningFeatureCollection } from './fastighetsindelning.dto';
import { ExistingPropertyClaimant } from '../../physical-address/property-collision';

const OFFICIAL_MUNICIPALITIES = new Set(['GÖTEBORG', 'MÖLNDAL', 'STOCKHOLM']);

function baseCandidate(
  overrides: Partial<DesignationRecoveryCandidateInput> = {},
): DesignationRecoveryCandidateInput {
  return {
    brfId: 'brf-1',
    knownMunicipality: 'GÖTEBORG',
    rawSnippet: 'Johanneberg 16:1',
    sourceDocumentId: 'doc-1',
    sourceEvidenceText: 'Föreningen äger fastigheten Johanneberg 16:1.',
    existingStatus: 'UNRESOLVED',
    alreadyResolvedNormalizedDesignations: [],
    ...overrides,
  };
}

function featureCollection(
  features: FastighetsindelningFeatureCollection['features'],
): FastighetsindelningFeatureCollection {
  return { type: 'FeatureCollection', features };
}

function oneMatch(objektidentitet = 'obj-1', registerenhetsreferens = 'reg-1') {
  return featureCollection([
    {
      type: 'Feature',
      geometry: null,
      properties: { objektidentitet, registerenhetsreferens },
    },
  ]);
}

describe('BRF-125: normalizeDesignationInput()', () => {
  it('trimmar och normaliserar whitespace utan att röra siffror/bokstäver', () => {
    expect(normalizeDesignationInput('  Johanneberg   16:1  ')).toEqual({
      normalized: 'Johanneberg 16:1',
      prefixStripped: false,
    });
  });

  it('stripper prefixet "fastigheten " (skiftlägesokänsligt)', () => {
    expect(normalizeDesignationInput('fastigheten Dalén 26')).toEqual({
      normalized: 'Dalén 26',
      prefixStripped: true,
    });
    expect(normalizeDesignationInput('Fastigheten Dalén 26')).toEqual({
      normalized: 'Dalén 26',
      prefixStripped: true,
    });
  });

  it('stripper prefixet "fastigheterna "', () => {
    expect(normalizeDesignationInput('fastigheterna Dalén 26')).toEqual({
      normalized: 'Dalén 26',
      prefixStripped: true,
    });
  });

  it('lämnar en text utan det dokumenterade prefixet helt orörd', () => {
    expect(normalizeDesignationInput('Dalén 26')).toEqual({
      normalized: 'Dalén 26',
      prefixStripped: false,
    });
  });
});

describe('BRF-125: detectPossibleGenitiveForm() (utreds men används inte i skarp klassificering)', () => {
  it('upptäcker en genitivform av en känd kommun', () => {
    expect(
      detectPossibleGenitiveForm('Mölndals Spinetten 5', 'Mölndal'),
    ).toEqual({
      isPossibleGenitive: true,
      strippedTrakt: 'Spinetten 5',
    });
  });

  it('returnerar false när texten inte matchar genitivformen', () => {
    expect(detectPossibleGenitiveForm('Dalén 26', 'Mölndal')).toEqual({
      isPossibleGenitive: false,
      strippedTrakt: null,
    });
  });

  it('returnerar false utan känd kommun', () => {
    expect(detectPossibleGenitiveForm('Mölndals Spinetten 5', null)).toEqual({
      isPossibleGenitive: false,
      strippedTrakt: null,
    });
  });
});

describe('BRF-125: detectMunicipalityMismatch()', () => {
  it('flaggar när texten uttryckligen anger en ANNAN officiell kommun', () => {
    expect(
      detectMunicipalityMismatch(
        'Stockholm Fooo 5',
        'Göteborg',
        OFFICIAL_MUNICIPALITIES,
      ),
    ).toBe('STOCKHOLM');
  });

  it('flaggar inte när förstaordet matchar BRF:ens egen kommun', () => {
    expect(
      detectMunicipalityMismatch(
        'Göteborg Tuve 10:120',
        'Göteborg',
        OFFICIAL_MUNICIPALITIES,
      ),
    ).toBeNull();
  });

  it('flaggar inte när förstaordet inte är en känd, officiell kommun (t.ex. en trakt)', () => {
    expect(
      detectMunicipalityMismatch(
        'Dalén 26',
        'Göteborg',
        OFFICIAL_MUNICIPALITIES,
      ),
    ).toBeNull();
  });

  it('flaggar inte utan känd kommun att jämföra mot', () => {
    expect(
      detectMunicipalityMismatch(
        'Stockholm Fooo 5',
        null,
        OFFICIAL_MUNICIPALITIES,
      ),
    ).toBeNull();
  });
});

describe('BRF-125: classifyDesignationCandidate()', () => {
  const noClaimants: ExistingPropertyClaimant[] = [];
  const fetchNoClaimants = jest.fn().mockResolvedValue(noClaimants);

  afterEach(() => jest.clearAllMocks());

  it('EXACT_MATCH: exakt en Lantmäteriet-feature, ingen kollision', async () => {
    const lookup = jest.fn().mockResolvedValue(oneMatch());
    const result = await classifyDesignationCandidate(
      baseCandidate(),
      OFFICIAL_MUNICIPALITIES,
      lookup,
      fetchNoClaimants,
    );
    expect(result.outcome).toBe('EXACT_MATCH');
    expect(result.eligibleForPopulation).toBe(true);
    expect(result.lantmaterietObjectId).toBe('obj-1');
    expect(result.registerenhetsreferens).toBe('reg-1');
    expect(result.trakt).toBe('JOHANNEBERG');
    expect(result.block).toBe('16');
    expect(result.enhet).toBe(1);
    expect(lookup).toHaveBeenCalledWith('GÖTEBORG', 'JOHANNEBERG', 1, '16');
  });

  it('kolon-fritt format ⇒ block=null, enhet=talet, korrekt anropat mot lookup', async () => {
    const lookup = jest.fn().mockResolvedValue(oneMatch());
    const result = await classifyDesignationCandidate(
      baseCandidate({ rawSnippet: 'Dalén 26' }),
      OFFICIAL_MUNICIPALITIES,
      lookup,
      fetchNoClaimants,
    );
    expect(result.outcome).toBe('EXACT_MATCH');
    expect(result.block).toBeNull();
    expect(result.enhet).toBe(26);
    expect(lookup).toHaveBeenCalledWith('GÖTEBORG', 'DALÉN', 26, null);
  });

  it('"fastigheten"-prefix normaliseras bort före parsning/uppslag', async () => {
    const lookup = jest.fn().mockResolvedValue(oneMatch());
    const result = await classifyDesignationCandidate(
      baseCandidate({ rawSnippet: 'fastigheten Dalén 26' }),
      OFFICIAL_MUNICIPALITIES,
      lookup,
      fetchNoClaimants,
    );
    expect(result.outcome).toBe('EXACT_MATCH');
    expect(result.normalizedDesignation).toBe('Dalén 26');
    expect(lookup).toHaveBeenCalledWith('GÖTEBORG', 'DALÉN', 26, null);
  });

  it('"fastigheterna"-prefix normaliseras bort före parsning/uppslag', async () => {
    const lookup = jest.fn().mockResolvedValue(oneMatch());
    const result = await classifyDesignationCandidate(
      baseCandidate({ rawSnippet: 'fastigheterna Dalén 26' }),
      OFFICIAL_MUNICIPALITIES,
      lookup,
      fetchNoClaimants,
    );
    expect(result.outcome).toBe('EXACT_MATCH');
    expect(result.normalizedDesignation).toBe('Dalén 26');
  });

  it('kommun tas alltid från BRF:ens egen, kända kommun - inte ur beteckningstexten', async () => {
    const lookup = jest.fn().mockResolvedValue(oneMatch());
    await classifyDesignationCandidate(
      baseCandidate({
        knownMunicipality: 'MÖLNDAL',
        rawSnippet: 'Spinetten 5',
      }),
      OFFICIAL_MUNICIPALITIES,
      lookup,
      fetchNoClaimants,
    );
    expect(lookup).toHaveBeenCalledWith('MÖLNDAL', 'SPINETTEN', 5, null);
  });

  it('NO_MATCH: 0 träffar från Fastighetsindelning Direkt', async () => {
    const lookup = jest.fn().mockResolvedValue(featureCollection([]));
    const result = await classifyDesignationCandidate(
      baseCandidate(),
      OFFICIAL_MUNICIPALITIES,
      lookup,
      fetchNoClaimants,
    );
    expect(result.outcome).toBe('NO_MATCH');
    expect(result.eligibleForPopulation).toBe(false);
  });

  it('AMBIGUOUS: fler än en träff väljer aldrig automatiskt en vinnare', async () => {
    const lookup = jest.fn().mockResolvedValue(
      featureCollection([
        {
          type: 'Feature',
          geometry: null,
          properties: { objektidentitet: 'a', registerenhetsreferens: 'ra' },
        },
        {
          type: 'Feature',
          geometry: null,
          properties: { objektidentitet: 'b', registerenhetsreferens: 'rb' },
        },
      ]),
    );
    const result = await classifyDesignationCandidate(
      baseCandidate(),
      OFFICIAL_MUNICIPALITIES,
      lookup,
      fetchNoClaimants,
    );
    expect(result.outcome).toBe('AMBIGUOUS');
    expect(result.eligibleForPopulation).toBe(false);
  });

  it('MUNICIPALITY_MISMATCH: källtexten anger uttryckligen en annan officiell kommun - gör inget lookup-anrop', async () => {
    const lookup = jest.fn();
    const result = await classifyDesignationCandidate(
      baseCandidate({
        rawSnippet: 'Stockholm Fooo 5',
        knownMunicipality: 'GÖTEBORG',
      }),
      OFFICIAL_MUNICIPALITIES,
      lookup,
      fetchNoClaimants,
    );
    expect(result.outcome).toBe('MUNICIPALITY_MISMATCH');
    expect(lookup).not.toHaveBeenCalled();
  });

  it('ALREADY_VERIFIED: DENNA EXAKTA beteckning är redan en persisterad VERIFIED fastighet - inget lookup-anrop (idempotens)', async () => {
    const lookup = jest.fn();
    const result = await classifyDesignationCandidate(
      baseCandidate({
        existingStatus: 'VERIFIED',
        alreadyResolvedNormalizedDesignations: ['Johanneberg 16:1'],
      }),
      OFFICIAL_MUNICIPALITIES,
      lookup,
      fetchNoClaimants,
    );
    expect(result.outcome).toBe('ALREADY_VERIFIED');
    expect(result.eligibleForPopulation).toBe(false);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('BRF-127: VERIFIED BRF men en ANNAN, ännu ej persisterad beteckning ⇒ fortsätter klassificera fullt ut (multi-property, ingen blank per-BRF-spärr längre)', async () => {
    const lookup = jest.fn().mockResolvedValue(oneMatch());
    const result = await classifyDesignationCandidate(
      baseCandidate({
        existingStatus: 'VERIFIED',
        // BRF:en har redan EN VERIFIED fastighet ("Dalén 26"), men DENNA
        // kandidat gäller en HELT ANNAN beteckning - ska INTE kortslutas.
        alreadyResolvedNormalizedDesignations: ['Dalén 26'],
      }),
      OFFICIAL_MUNICIPALITIES,
      lookup,
      fetchNoClaimants,
    );
    expect(result.outcome).toBe('EXACT_MATCH');
    expect(result.eligibleForPopulation).toBe(true);
    expect(lookup).toHaveBeenCalled();
  });

  it('CONFLICT: befintlig olöst CONFLICT-status kortsluter allt - inget nytt lookup-anrop (CONFLICT får aldrig auto-resolvas)', async () => {
    const lookup = jest.fn();
    const result = await classifyDesignationCandidate(
      baseCandidate({ existingStatus: 'CONFLICT' }),
      OFFICIAL_MUNICIPALITIES,
      lookup,
      fetchNoClaimants,
    );
    expect(result.outcome).toBe('CONFLICT');
    expect(result.eligibleForPopulation).toBe(false);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('CANDIDATE-status existing identity är INTE skyddad - ett nytt EXACT_MATCH får fortsätta (legitim uppgradering, ingen konflikt)', async () => {
    const lookup = jest.fn().mockResolvedValue(oneMatch());
    const result = await classifyDesignationCandidate(
      baseCandidate({ existingStatus: 'CANDIDATE' }),
      OFFICIAL_MUNICIPALITIES,
      lookup,
      fetchNoClaimants,
    );
    expect(result.outcome).toBe('EXACT_MATCH');
    expect(lookup).toHaveBeenCalled();
  });

  it('CONFLICT: registerenheten är redan VERIFIED för en annan förening', async () => {
    const lookup = jest.fn().mockResolvedValue(oneMatch());
    const fetchClaimants = jest
      .fn()
      .mockResolvedValue([
        { brfId: 'brf-annan' } satisfies ExistingPropertyClaimant,
      ]);
    const result = await classifyDesignationCandidate(
      baseCandidate({ brfId: 'brf-1' }),
      OFFICIAL_MUNICIPALITIES,
      lookup,
      fetchClaimants,
    );
    expect(result.outcome).toBe('CONFLICT');
    expect(result.eligibleForPopulation).toBe(false);
  });

  it('ingen CONFLICT när kollisionen bara är BRF:ens EGEN, redan existerande rad', async () => {
    const lookup = jest.fn().mockResolvedValue(oneMatch());
    const fetchClaimants = jest
      .fn()
      .mockResolvedValue([
        { brfId: 'brf-1' } satisfies ExistingPropertyClaimant,
      ]);
    const result = await classifyDesignationCandidate(
      baseCandidate({ brfId: 'brf-1' }),
      OFFICIAL_MUNICIPALITIES,
      lookup,
      fetchClaimants,
    );
    expect(result.outcome).toBe('EXACT_MATCH');
  });

  it('PARSE_FAILED: beteckningen saknar ett avslutande, parsningsbart tal', async () => {
    const lookup = jest.fn();
    const result = await classifyDesignationCandidate(
      baseCandidate({ rawSnippet: 'BRF Viiduren' }),
      OFFICIAL_MUNICIPALITIES,
      lookup,
      fetchNoClaimants,
    );
    expect(result.outcome).toBe('PARSE_FAILED');
    expect(lookup).not.toHaveBeenCalled();
  });

  it('SOURCE_INVALID: tom källevidens', async () => {
    const result = await classifyDesignationCandidate(
      baseCandidate({ sourceEvidenceText: '  ' }),
      OFFICIAL_MUNICIPALITIES,
      jest.fn(),
      fetchNoClaimants,
    );
    expect(result.outcome).toBe('SOURCE_INVALID');
  });

  it('SOURCE_INVALID: tom rådata (rawSnippet)', async () => {
    const result = await classifyDesignationCandidate(
      baseCandidate({ rawSnippet: '  ' }),
      OFFICIAL_MUNICIPALITIES,
      jest.fn(),
      fetchNoClaimants,
    );
    expect(result.outcome).toBe('SOURCE_INVALID');
  });

  it('SOURCE_INVALID: BRF saknar känd kommun - gör inget lookup-anrop', async () => {
    const lookup = jest.fn();
    const result = await classifyDesignationCandidate(
      baseCandidate({ knownMunicipality: null }),
      OFFICIAL_MUNICIPALITIES,
      lookup,
      fetchNoClaimants,
    );
    expect(result.outcome).toBe('SOURCE_INVALID');
    expect(lookup).not.toHaveBeenCalled();
  });

  it('ERROR: Lantmäteriet-anropet kastar (t.ex. API-fel/timeout)', async () => {
    const lookup = jest
      .fn()
      .mockRejectedValue(new Error('Lantmäteriet svarade 503'));
    const result = await classifyDesignationCandidate(
      baseCandidate(),
      OFFICIAL_MUNICIPALITIES,
      lookup,
      fetchNoClaimants,
    );
    expect(result.outcome).toBe('ERROR');
    expect(result.reason).toContain('503');
  });

  it('ERROR: träffen saknar objektidentitet/registerenhetsreferens', async () => {
    const lookup = jest
      .fn()
      .mockResolvedValue(
        featureCollection([
          { type: 'Feature', geometry: null, properties: {} },
        ]),
      );
    const result = await classifyDesignationCandidate(
      baseCandidate(),
      OFFICIAL_MUNICIPALITIES,
      lookup,
      fetchNoClaimants,
    );
    expect(result.outcome).toBe('ERROR');
  });

  it('provenance: resultatet bär rawDesignation, normalizedDesignation, kommun, trakt/block/enhet för persistens', async () => {
    const lookup = jest.fn().mockResolvedValue(oneMatch());
    const result = await classifyDesignationCandidate(
      baseCandidate({ rawSnippet: 'fastigheten Johanneberg 16:1' }),
      OFFICIAL_MUNICIPALITIES,
      lookup,
      fetchNoClaimants,
    );
    expect(result).toMatchObject({
      rawDesignation: 'fastigheten Johanneberg 16:1',
      normalizedDesignation: 'Johanneberg 16:1',
      lookupMunicipality: 'GÖTEBORG',
      trakt: 'JOHANNEBERG',
      block: '16',
      enhet: 1,
      lantmaterietObjectId: 'obj-1',
      registerenhetsreferens: 'reg-1',
    });
  });
});
