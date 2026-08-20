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
    this.rootDir = rootDir ?? path.resolve(__dirname, '../../storage');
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
    if (!ALLOWED_FILE_NAMES.has(fileName)) {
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
}
