import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { Readable } from 'node:stream';
import {
  Injectable,
  InternalServerErrorException,
  Optional,
} from '@nestjs/common';
import { SaveFileInput, StorageProvider } from './storage-provider.interface';

const SAFE_SEGMENT = /^[a-zA-Z0-9_-]+$/;
const ALLOWED_FILE_NAMES = new Set(['original.pdf']);
// BRF-140: till skillnad från original.pdf (exakt EN fil per dokument) kan
// ett dokument ha FLERA byggnadsbildskandidater - filnamnet måste därför
// vara ett kontrollerat MÖNSTER, inte en enda literal. Fortfarande ett
// strikt whitelist-mönster (siffror + exakt 8 hex-tecken av kandidatens
// egen SHA-256-hash) - aldrig uppladdarens/anroparens fria text.
const ALLOWED_FILE_NAME_PATTERNS = [
  /^building-image-candidate-p\d+-[a-f0-9]{8}\.png$/,
];

function isAllowedFileName(fileName: string): boolean {
  return (
    ALLOWED_FILE_NAMES.has(fileName) ||
    ALLOWED_FILE_NAME_PATTERNS.some((pattern) => pattern.test(fileName))
  );
}

/**
 * Lagrar filer lokalt under backend/storage/. Katalogstruktur:
 *   storage/brfs/<brfId>/documents/<documentId>/original.pdf
 *
 * Path traversal-skydd: varje segment valideras mot ett strikt
 * whitelist-mönster INNAN det sätts ihop till en sökväg, och den slutliga
 * upplösta sökvägen verifieras ligga inom lagringsroten innan någon
 * fil-I/O sker.
 */
@Injectable()
export class LocalFilesystemStorageProvider implements StorageProvider {
  private readonly rootDir: string;

  constructor(@Optional() rootDir?: string) {
    // BRF-021B2: ETT `__dirname`-baserat default var en allvarlig, tyst
    // dataförluststbugg - `__dirname` pekar på VARIFRÅN den körande koden
    // FAKTISKT laddades (`dist/src/storage/...` för `nest start`/`node
    // dist/main`, `src/storage/...` bara vid en ren ts-node-körning), inte
    // på ett stabilt, av byggprocessen oberoende ställe. Eftersom
    // `nest-cli.json` har `deleteOutDir: true` RADERAR varje `nest build`
    // (även ett rent verifieringsanrop) hela `dist/` - och därmed, med det
    // gamla defaultvärdet, ALLA sparade original-PDF:er, helt tyst (bara
    // `Document`-raden i databasen överlevde, och pekade på ingenting).
    // `process.cwd()` är däremot stabilt: NestJS/npm startar ALLTID
    // processen med cwd = `backend/` (både `npm run start:dev` och `node
    // dist/main`), oavsett varifrån den körande koden själv laddades.
    this.rootDir = rootDir ?? path.resolve(process.cwd(), 'storage');
  }

  private safeSegment(input: string, label: string): string {
    if (!SAFE_SEGMENT.test(input)) {
      throw new InternalServerErrorException(
        `Osäkert ${label}-värde för lagring.`,
      );
    }
    return input;
  }

  private buildKey(
    brfId: string,
    documentId: string,
    fileName: string,
  ): string {
    const safeBrf = this.safeSegment(brfId, 'brfId');
    const safeDoc = this.safeSegment(documentId, 'documentId');
    if (!isAllowedFileName(fileName)) {
      throw new InternalServerErrorException('Otillåtet filnamn för lagring.');
    }
    return `brfs/${safeBrf}/documents/${safeDoc}/${fileName}`;
  }

  private resolvePath(key: string): string {
    if (key.includes('..')) {
      throw new InternalServerErrorException('Ogiltig storage key.');
    }
    const resolved = path.resolve(this.rootDir, key);
    const rootWithSep = this.rootDir.endsWith(path.sep)
      ? this.rootDir
      : this.rootDir + path.sep;
    if (resolved !== this.rootDir && !resolved.startsWith(rootWithSep)) {
      throw new InternalServerErrorException(
        'Storage key pekar utanför lagringsroten.',
      );
    }
    return resolved;
  }

  async save(input: SaveFileInput): Promise<string> {
    const key = this.buildKey(input.brfId, input.documentId, input.fileName);
    const fullPath = this.resolvePath(key);
    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, input.data);
    return key;
  }

  async read(key: string): Promise<Buffer> {
    return fs.readFile(this.resolvePath(key));
  }

  createReadStream(key: string): Readable {
    return fsSync.createReadStream(this.resolvePath(key));
  }

  async exists(key: string): Promise<boolean> {
    try {
      await fs.access(this.resolvePath(key));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * BRF-104: raderar EN fil. Använder `fs.unlink`, aldrig `fs.rm` med
   * `recursive` - en katalog kan alltså inte raderas via denna väg ens om
   * nyckeln skulle peka på en. `resolvePath()` garanterar dessutom att
   * nyckeln ligger inom lagringsroten.
   *
   * Den tomma dokumentkatalogen lämnas kvar med avsikt: att städa kataloger
   * skulle kräva just den sortens rekursiva operation som sprintens
   * säkerhetsregler förbjuder, och en tom katalog är ofarlig.
   */
  async deleteFile(key: string): Promise<boolean> {
    const fullPath = this.resolvePath(key);
    try {
      await fs.unlink(fullPath);
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw err;
    }
  }
}
