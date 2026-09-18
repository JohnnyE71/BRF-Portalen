import { inflateRawSync } from 'node:zlib';

/**
 * BRF-110 - minimal, read-only ZIP-läsare för Bolagsverkets dokumentsvar.
 *
 * `GET /dokument/{dokumentId}` returnerar `application/zip`. Projektet har
 * inget zip-beroende, och ett helt arkivbibliotek vore mer än vad som behövs
 * för att packa upp EN liten fil i minnet. Läsaren följer PKWARE APPNOTE:
 * den går via CENTRAL DIRECTORY (från slutet, EOCD-signatur) i stället för
 * de lokala headrarna, eftersom central directory alltid bär korrekta
 * storlekar även när en skrivare använt data descriptors.
 *
 * Stödjer komprimeringsmetod 0 (stored) och 8 (deflate) - de två som täcker
 * i praktiken alla vanliga zip-filer. Zip64, kryptering och andra metoder
 * avvisas med ett tydligt fel i stället för att tolkas fel.
 *
 * Ren modul: inga filsystemsanrop, inget nätverk.
 */

export interface ZipEntry {
  name: string;
  compressedSize: number;
  uncompressedSize: number;
  method: number;
}

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;

/** PK\x03\x04 - det första ett zip-arkiv ska börja med. */
export function hasZipMagic(bytes: Buffer): boolean {
  return bytes.length >= 4 && bytes.readUInt32LE(0) === SIG_LOCAL;
}

/** %PDF- */
export function hasPdfMagic(bytes: Buffer): boolean {
  return (
    bytes.length >= 5 && bytes.subarray(0, 5).toString('latin1') === '%PDF-'
  );
}

function findEocd(buf: Buffer): number {
  // EOCD är minst 22 byte och kan följas av en kommentar på max 65535 byte.
  const minPos = Math.max(0, buf.length - 22 - 65535);
  for (let i = buf.length - 22; i >= minPos; i -= 1) {
    if (buf.readUInt32LE(i) === SIG_EOCD) return i;
  }
  return -1;
}

export function listZipEntries(buf: Buffer): ZipEntry[] {
  if (!hasZipMagic(buf)) {
    throw new Error('Inte ett zip-arkiv (saknar PK-signatur).');
  }
  const eocd = findEocd(buf);
  if (eocd < 0) throw new Error('Zip-arkivet saknar central directory.');
  const entryCount = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (entryCount === 0xffff || cdOffset === 0xffffffff) {
    throw new Error('Zip64-arkiv stöds inte.');
  }

  const entries: ZipEntry[] = [];
  let p = cdOffset;
  for (let i = 0; i < entryCount; i += 1) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== SIG_CENTRAL) {
      throw new Error('Trasig central directory i zip-arkivet.');
    }
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const compressedSize = buf.readUInt32LE(p + 20);
    const uncompressedSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    if (flags & 0x1) throw new Error('Krypterade zip-poster stöds inte.');
    const name = buf
      .subarray(p + 46, p + 46 + nameLen)
      .toString(flags & 0x800 ? 'utf8' : 'latin1');
    entries.push({ name, compressedSize, uncompressedSize, method });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/**
 * Packar upp EN post (efter namn) till minnet.
 *
 * `maxBytes` skyddar mot en zip-bomb: ett uppgivet okomprimerat värde över
 * gränsen avvisas innan någon dekomprimering påbörjas.
 */
export function readZipEntry(
  buf: Buffer,
  name: string,
  maxBytes: number,
): Buffer {
  const eocd = findEocd(buf);
  if (eocd < 0) throw new Error('Zip-arkivet saknar central directory.');
  const entryCount = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);

  for (let i = 0; i < entryCount; i += 1) {
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const compressedSize = buf.readUInt32LE(p + 20);
    const uncompressedSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const entryName = buf
      .subarray(p + 46, p + 46 + nameLen)
      .toString(flags & 0x800 ? 'utf8' : 'latin1');

    if (entryName === name) {
      if (uncompressedSize > maxBytes) {
        throw new Error(
          `Zip-posten "${name}" är ${uncompressedSize} byte - över gränsen ${maxBytes}.`,
        );
      }
      if (buf.readUInt32LE(localOffset) !== SIG_LOCAL) {
        throw new Error('Trasig lokal header i zip-arkivet.');
      }
      const localNameLen = buf.readUInt16LE(localOffset + 26);
      const localExtraLen = buf.readUInt16LE(localOffset + 28);
      const dataStart = localOffset + 30 + localNameLen + localExtraLen;
      const data = buf.subarray(dataStart, dataStart + compressedSize);
      if (method === 0) return Buffer.from(data);
      if (method === 8) {
        const out = inflateRawSync(data, { maxOutputLength: maxBytes });
        return out;
      }
      throw new Error(`Komprimeringsmetod ${method} stöds inte.`);
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  throw new Error(`Zip-posten "${name}" finns inte i arkivet.`);
}
