/**
 * BRF-140 - Building Image Discovery: ren, deterministisk klassificering av
 * en redan extraherad rasterbild-kandidat. INGEN databas, INGET nätverk,
 * INGEN AI/vision-integration (medvetet, se sprintuppdragets STEG 7 - "bygg
 * inte en ny extern AI-integration enbart för BRF-140 om den inte behövs").
 *
 * Ärlig, dokumenterad gräns: ren pixelstatistik kan INTE skilja ett foto av
 * en byggnad från ett foto av en person (t.ex. ett styrelseporträtt) eller
 * ett annat objekt - båda är "riktiga fotografier" med liknande färgvarians.
 * Klassificeraren avgör därför bara "är detta sannolikt INTE ett användbart
 * foto" (logotyp/QR-kod/underskrift/skannad textsida) med hög säkerhet, och
 * lutar sig mot sidans egen text (om känd) för att skilja LIKELY från
 * POSSIBLE när inget avvisande mönster slår till. Den avgör ALDRIG säkert
 * att en bild föreställer en byggnad - det kräver alltid mänsklig granskning
 * (se sprintuppdragets STEG 6: "Klassificering är endast ett förslag").
 */

export type BuildingImageClassification =
  | 'LIKELY_BUILDING'
  | 'POSSIBLE_BUILDING'
  | 'NOT_BUILDING'
  | 'UNUSABLE'
  | 'UNKNOWN';

export interface BuildingImagePixelStats {
  width: number;
  height: number;
  brightnessMean: number;
  brightnessStdDev: number;
  /** Andel samplade pixlar med R>240 && G>240 && B>240. */
  nearWhiteFraction: number;
}

const TARGET_SAMPLE_COUNT = 75_000;
const NEAR_WHITE_THRESHOLD = 240;

/**
 * Samplar var N:te pixel (aldrig varje pixel - en helsidesrastrerad bild kan
 * ha tiotals miljoner pixlar) och beräknar grov ljushets-/färgstatistik.
 * `bytesPerPixel` speglar pdfjs `ImageKind`: 1=GRAYSCALE_1BPP (redan
 * 1 byte/pixel gråvärde), 3=RGB_24BPP, 4=RGBA_32BPP (alfakanalen ignoreras).
 */
export function computePixelStats(
  data: Uint8ClampedArray | Buffer,
  width: number,
  height: number,
  bytesPerPixel: 1 | 3 | 4,
): BuildingImagePixelStats {
  const totalPixels = width * height;
  const sampleStride = Math.max(
    1,
    Math.floor(totalPixels / TARGET_SAMPLE_COUNT),
  );

  let sampleCount = 0;
  let brightnessSum = 0;
  let nearWhiteCount = 0;
  const brightnessSamples: number[] = [];

  for (
    let pixelIndex = 0;
    pixelIndex < totalPixels;
    pixelIndex += sampleStride
  ) {
    const byteOffset = pixelIndex * bytesPerPixel;
    let r: number;
    let g: number;
    let b: number;
    if (bytesPerPixel === 1) {
      r = g = b = data[byteOffset];
    } else {
      r = data[byteOffset];
      g = data[byteOffset + 1];
      b = data[byteOffset + 2];
    }
    const brightness = (r + g + b) / 3;
    brightnessSum += brightness;
    brightnessSamples.push(brightness);
    if (
      r > NEAR_WHITE_THRESHOLD &&
      g > NEAR_WHITE_THRESHOLD &&
      b > NEAR_WHITE_THRESHOLD
    ) {
      nearWhiteCount++;
    }
    sampleCount++;
  }

  const brightnessMean = sampleCount > 0 ? brightnessSum / sampleCount : 0;
  const variance =
    sampleCount > 0
      ? brightnessSamples.reduce(
          (sum, v) => sum + (v - brightnessMean) ** 2,
          0,
        ) / sampleCount
      : 0;

  return {
    width,
    height,
    brightnessMean,
    brightnessStdDev: Math.sqrt(variance),
    nearWhiteFraction: sampleCount > 0 ? nearWhiteCount / sampleCount : 0,
  };
}

export interface ClassifyBuildingImageInput {
  stats: BuildingImagePixelStats;
  /** DocumentText.rawText för samma sida, eller null om okänd/saknas. */
  pageText: string | null;
}

export interface ClassifyBuildingImageResult {
  classification: BuildingImageClassification;
  reasonCodes: string[];
}

const SIGNATURE_PAGE_KEYWORDS = [
  'revisionsberättelse',
  'undertecknad',
  'underskrift',
  'ort och datum',
  'försäkran',
  'vår revision',
];

const BUILDING_KEYWORDS = [
  'fastigheten',
  'byggnaden',
  'byggåret',
  'fasaden',
  'föreningens hus',
  'vår fastighet',
];

function containsAnyKeyword(text: string, keywords: string[]): boolean {
  const lower = text.toLowerCase();
  return keywords.some((keyword) => {
    const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`\\b${escaped}\\b`, 'i').test(lower);
  });
}

/**
 * Regler i STRIKT ordning - första matchande regel vinner. Ändra inte
 * ordningen utan att uppdatera `building-image-classifier.spec.ts`.
 */
export function classifyBuildingImageCandidate(
  input: ClassifyBuildingImageInput,
): ClassifyBuildingImageResult {
  const { stats, pageText } = input;

  if (stats.width < 150 || stats.height < 150) {
    return { classification: 'UNUSABLE', reasonCodes: ['TINY_IMAGE'] };
  }

  const aspectRatio = stats.width / stats.height;
  if (aspectRatio > 6 || aspectRatio < 1 / 6) {
    return {
      classification: 'NOT_BUILDING',
      reasonCodes: ['EXTREME_ASPECT_RATIO'],
    };
  }

  if (stats.nearWhiteFraction > 0.85 && stats.brightnessStdDev < 25) {
    return {
      classification: 'NOT_BUILDING',
      reasonCodes: ['MOSTLY_WHITE_LOW_VARIANCE'],
    };
  }

  if (stats.brightnessStdDev < 12) {
    return {
      classification: 'NOT_BUILDING',
      reasonCodes: ['LOW_COLOR_VARIANCE'],
    };
  }

  // Bilden är sannolikt ett riktigt fotografi - avgör LIKELY vs POSSIBLE via
  // sidans text (om känd). Se filkommentaren högst upp: detta kan ALDRIG
  // säkert avgöra ATT motivet är en byggnad, bara ge en bättre sorterad kö.
  if (pageText === null) {
    return {
      classification: 'POSSIBLE_BUILDING',
      reasonCodes: [
        'PHOTOGRAPHIC_CONTENT_UNCLASSIFIED_SUBJECT',
        'PAGE_TEXT_UNAVAILABLE',
      ],
    };
  }

  if (containsAnyKeyword(pageText, SIGNATURE_PAGE_KEYWORDS)) {
    return {
      classification: 'NOT_BUILDING',
      reasonCodes: ['PAGE_TEXT_SIGNATURE_PAGE'],
    };
  }

  if (containsAnyKeyword(pageText, BUILDING_KEYWORDS)) {
    return {
      classification: 'LIKELY_BUILDING',
      reasonCodes: ['PAGE_TEXT_BUILDING_KEYWORDS'],
    };
  }

  return {
    classification: 'POSSIBLE_BUILDING',
    reasonCodes: ['PHOTOGRAPHIC_CONTENT_UNCLASSIFIED_SUBJECT'],
  };
}
