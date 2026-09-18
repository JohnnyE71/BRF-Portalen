import type { Readable } from 'node:stream';

export const STORAGE_PROVIDER = 'STORAGE_PROVIDER';

export interface SaveFileInput {
  /** Brf.id - valideras som ett säkert sökvägssegment innan det används. */
  brfId: string;
  /** Ett eget, av oss genererat unikt id för lagringsmappen (INTE Document.id nödvändigtvis, men typiskt detsamma). */
  documentId: string;
  /**
   * Logiskt filnamn inom dokumentmappen. Måste vara ett känt, kontrollerat
   * värde (t.ex. "original.pdf") - ANVÄND ALDRIG uppladdarens originalFilename
   * här, det lagras bara som metadata.
   */
  fileName: string;
  data: Buffer;
}

/**
 * Abstraktion för var/hur original-PDF:er lagras. Implementationen (lokalt
 * filsystem i dev) väljer och genererar SJÄLV den slutliga, säkra storage
 * key:en - anroparen skickar bara strukturerade, redan validerade delar
 * (brfId/documentId/fileName), aldrig en färdig sökväg. Det gör det möjligt
 * att byta ut mot S3/Azure Blob/MinIO senare utan att ändra anropande kod.
 */
export interface StorageProvider {
  /** Sparar filen och returnerar den logiska storage key som ska lagras i Document.storagePath. */
  save(input: SaveFileInput): Promise<string>;
  read(key: string): Promise<Buffer>;
  createReadStream(key: string): Readable;
  exists(key: string): Promise<boolean>;
  /**
   * Raderar EN enskild fil (BRF-104).
   *
   * Raderar aldrig en katalog och aldrig rekursivt - endast den exakta fil
   * nyckeln pekar ut. Returnerar `false` om filen inte fanns, så att en
   * upprepad reset förblir idempotent i stället för att kasta.
   *
   * Anroparen ansvarar för att först ha bevisat att filen tillhör rätt BRF
   * (se `BrfResetPlanService`s `withinBrfScope`) - implementationen
   * kontrollerar bara att nyckeln ligger inom lagringsroten.
   */
  deleteFile(key: string): Promise<boolean>;
}
