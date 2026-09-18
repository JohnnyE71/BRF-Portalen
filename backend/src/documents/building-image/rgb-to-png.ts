import { createCanvas, ImageData } from '@napi-rs/canvas';

/**
 * BRF-140 - kodar om pdfjs:s råa pixeldata (kind 1/2/3 = GRAYSCALE_1BPP/
 * RGB_24BPP/RGBA_32BPP) till en PNG-fil via `@napi-rs/canvas` (redan
 * dependency, återanvänds oförändrat från `pdf-rasterizer.ts`s `createCanvas`-
 * användning). `ImageData` kräver alltid RGBA (4 bytes/pixel) - grå/RGB
 * konverteras därför upp, alfa sätts alltid till 255 (helt ogenomskinlig,
 * källbilden hade ingen alfakanal att bevara).
 */
export function encodeRgbToPng(
  data: Buffer,
  width: number,
  height: number,
  kind: number,
): Buffer {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const totalPixels = width * height;

  if (kind === 3) {
    // RGBA_32BPP - redan rätt layout.
    for (let i = 0; i < totalPixels * 4; i++) rgba[i] = data[i];
  } else if (kind === 1) {
    // GRAYSCALE_1BPP - 1 byte/pixel gråvärde.
    for (let i = 0; i < totalPixels; i++) {
      const v = data[i];
      rgba[i * 4] = v;
      rgba[i * 4 + 1] = v;
      rgba[i * 4 + 2] = v;
      rgba[i * 4 + 3] = 255;
    }
  } else {
    // RGB_24BPP (kind === 2, och default-fallback för okänt kind-värde -
    // klassificeraren har redan avgjort UNKNOWN/IMAGE_DATA_UNAVAILABLE innan
    // denna funktion anropas för ett genuint oläsbart fall).
    for (let i = 0; i < totalPixels; i++) {
      rgba[i * 4] = data[i * 3];
      rgba[i * 4 + 1] = data[i * 3 + 1];
      rgba[i * 4 + 2] = data[i * 3 + 2];
      rgba[i * 4 + 3] = 255;
    }
  }

  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  const imageData = new ImageData(rgba, width, height);
  ctx.putImageData(imageData, 0, 0);
  return canvas.toBuffer('image/png');
}
