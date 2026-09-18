import {
  computePixelStats,
  classifyBuildingImageCandidate,
  type BuildingImagePixelStats,
} from './building-image-classifier';

function solidColorBuffer(
  width: number,
  height: number,
  r: number,
  g: number,
  b: number,
): Buffer {
  const buf = Buffer.alloc(width * height * 3);
  for (let i = 0; i < width * height; i++) {
    buf[i * 3] = r;
    buf[i * 3 + 1] = g;
    buf[i * 3 + 2] = b;
  }
  return buf;
}

function noisyPhotoBuffer(width: number, height: number): Buffer {
  const buf = Buffer.alloc(width * height * 3);
  // Deterministisk pseudo-brus (inte Math.random - reproducerbart test) med
  // hög varians och en blandning av mörka/ljusa/färgade pixlar, som ett
  // riktigt fotografi (himmel/fasad/skuggor).
  for (let i = 0; i < width * height; i++) {
    const v = (i * 97) % 256;
    buf[i * 3] = v;
    buf[i * 3 + 1] = (v + 80) % 256;
    buf[i * 3 + 2] = (v + 160) % 256;
  }
  return buf;
}

describe('computePixelStats', () => {
  it('beräknar korrekt medelvärde/nearWhiteFraction för en helvit bild', () => {
    const buf = solidColorBuffer(200, 200, 255, 255, 255);
    const stats = computePixelStats(buf, 200, 200, 3);
    expect(stats.brightnessMean).toBeCloseTo(255, 0);
    expect(stats.nearWhiteFraction).toBe(1);
    expect(stats.brightnessStdDev).toBeCloseTo(0, 5);
  });

  it('ger hög standardavvikelse för en högvarierad "foto-lik" bild', () => {
    const buf = noisyPhotoBuffer(300, 300);
    const stats = computePixelStats(buf, 300, 300, 3);
    expect(stats.brightnessStdDev).toBeGreaterThan(20);
  });

  it('hanterar 1 byte/pixel (gråskala) korrekt', () => {
    const buf = Buffer.alloc(100 * 100).fill(128);
    const stats = computePixelStats(buf, 100, 100, 1);
    expect(stats.brightnessMean).toBeCloseTo(128, 0);
  });
});

describe('classifyBuildingImageCandidate', () => {
  const photoStats: BuildingImagePixelStats = {
    width: 800,
    height: 600,
    brightnessMean: 130,
    brightnessStdDev: 45,
    nearWhiteFraction: 0.1,
  };

  it('TINY_IMAGE -> UNUSABLE när bredd < 150', () => {
    const result = classifyBuildingImageCandidate({
      stats: { ...photoStats, width: 149, height: 600 },
      pageText: null,
    });
    expect(result).toEqual({
      classification: 'UNUSABLE',
      reasonCodes: ['TINY_IMAGE'],
    });
  });

  it('TINY_IMAGE -> UNUSABLE när höjd < 150', () => {
    const result = classifyBuildingImageCandidate({
      stats: { ...photoStats, width: 800, height: 149 },
      pageText: null,
    });
    expect(result.classification).toBe('UNUSABLE');
    expect(result.reasonCodes).toContain('TINY_IMAGE');
  });

  it('gränsfall: exakt 150x150 räknas INTE som TINY_IMAGE', () => {
    const result = classifyBuildingImageCandidate({
      stats: { ...photoStats, width: 150, height: 150 },
      pageText: null,
    });
    expect(result.classification).not.toBe('UNUSABLE');
  });

  it('EXTREME_ASPECT_RATIO -> NOT_BUILDING för en mycket bred banderoll', () => {
    const result = classifyBuildingImageCandidate({
      stats: { ...photoStats, width: 2000, height: 200 },
      pageText: null,
    });
    expect(result).toEqual({
      classification: 'NOT_BUILDING',
      reasonCodes: ['EXTREME_ASPECT_RATIO'],
    });
  });

  it('EXTREME_ASPECT_RATIO -> NOT_BUILDING för en mycket smal/hög bild (t.ex. signatur)', () => {
    const result = classifyBuildingImageCandidate({
      stats: { ...photoStats, width: 200, height: 2000 },
      pageText: null,
    });
    expect(result.classification).toBe('NOT_BUILDING');
    expect(result.reasonCodes).toContain('EXTREME_ASPECT_RATIO');
  });

  it('gränsfall: aspectRatio exakt 6 räknas INTE som EXTREME_ASPECT_RATIO', () => {
    const result = classifyBuildingImageCandidate({
      stats: { ...photoStats, width: 1200, height: 200 },
      pageText: null,
    });
    expect(result.reasonCodes).not.toContain('EXTREME_ASPECT_RATIO');
  });

  it('MOSTLY_WHITE_LOW_VARIANCE -> NOT_BUILDING för en skannad textsida', () => {
    const result = classifyBuildingImageCandidate({
      stats: {
        ...photoStats,
        nearWhiteFraction: 0.9,
        brightnessStdDev: 20,
      },
      pageText: null,
    });
    expect(result).toEqual({
      classification: 'NOT_BUILDING',
      reasonCodes: ['MOSTLY_WHITE_LOW_VARIANCE'],
    });
  });

  it('gränsfall: nearWhiteFraction 0.85 exakt räknas INTE som MOSTLY_WHITE_LOW_VARIANCE', () => {
    const result = classifyBuildingImageCandidate({
      stats: { ...photoStats, nearWhiteFraction: 0.85, brightnessStdDev: 20 },
      pageText: null,
    });
    expect(result.reasonCodes).not.toContain('MOSTLY_WHITE_LOW_VARIANCE');
  });

  it('LOW_COLOR_VARIANCE -> NOT_BUILDING för en enfärgad logotyp', () => {
    const result = classifyBuildingImageCandidate({
      stats: { ...photoStats, nearWhiteFraction: 0.1, brightnessStdDev: 5 },
      pageText: null,
    });
    expect(result).toEqual({
      classification: 'NOT_BUILDING',
      reasonCodes: ['LOW_COLOR_VARIANCE'],
    });
  });

  it('gränsfall: brightnessStdDev exakt 12 räknas INTE som LOW_COLOR_VARIANCE', () => {
    const result = classifyBuildingImageCandidate({
      stats: { ...photoStats, nearWhiteFraction: 0.1, brightnessStdDev: 12 },
      pageText: null,
    });
    expect(result.reasonCodes).not.toContain('LOW_COLOR_VARIANCE');
  });

  it('pageText null efter passerade filter -> POSSIBLE_BUILDING + PAGE_TEXT_UNAVAILABLE', () => {
    const result = classifyBuildingImageCandidate({
      stats: photoStats,
      pageText: null,
    });
    expect(result.classification).toBe('POSSIBLE_BUILDING');
    expect(result.reasonCodes).toEqual([
      'PHOTOGRAPHIC_CONTENT_UNCLASSIFIED_SUBJECT',
      'PAGE_TEXT_UNAVAILABLE',
    ]);
  });

  it('sidtext med signatursidenyckelord -> NOT_BUILDING trots att pixelfiltren släpper igenom', () => {
    const result = classifyBuildingImageCandidate({
      stats: photoStats,
      pageText:
        'Revisionsberättelse för Brf Test, ort och datum, undertecknad.',
    });
    expect(result).toEqual({
      classification: 'NOT_BUILDING',
      reasonCodes: ['PAGE_TEXT_SIGNATURE_PAGE'],
    });
  });

  it('sidtext med byggnadsnyckelord -> LIKELY_BUILDING', () => {
    const result = classifyBuildingImageCandidate({
      stats: photoStats,
      pageText:
        'Föreningens fastighet uppfördes 1965 och fasaden renoverades 2018.',
    });
    expect(result).toEqual({
      classification: 'LIKELY_BUILDING',
      reasonCodes: ['PAGE_TEXT_BUILDING_KEYWORDS'],
    });
  });

  it('sidtext utan matchande nyckelord -> POSSIBLE_BUILDING', () => {
    const result = classifyBuildingImageCandidate({
      stats: photoStats,
      pageText:
        'Styrelsen har under året haft sex protokollförda sammanträden.',
    });
    expect(result).toEqual({
      classification: 'POSSIBLE_BUILDING',
      reasonCodes: ['PHOTOGRAPHIC_CONTENT_UNCLASSIFIED_SUBJECT'],
    });
  });

  it('ordgränsmedveten matchning: "ombyggnaden" matchar INTE nyckelordet "byggnaden" (samma fälla som "noter" i "Notering", CLAUDE.md-regeln)', () => {
    const result = classifyBuildingImageCandidate({
      stats: photoStats,
      pageText: 'En större ombyggnaden genomfördes under räkenskapsåret.',
    });
    expect(result.classification).toBe('POSSIBLE_BUILDING');
  });

  it('signatursidenyckelord prioriteras före byggnadsnyckelord om båda finns', () => {
    const result = classifyBuildingImageCandidate({
      stats: photoStats,
      pageText:
        'Föreningens fastighet. Revisionsberättelse, ort och datum, undertecknad.',
    });
    expect(result.classification).toBe('NOT_BUILDING');
    expect(result.reasonCodes).toEqual(['PAGE_TEXT_SIGNATURE_PAGE']);
  });
});
