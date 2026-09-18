import * as crypto from 'node:crypto';
import type { DocumentType } from '../../generated/prisma/client';

/**
 * BRF-113 - server-side lagring av en VERIFIERAD uppladdning mellan preview
 * och explicit godkännande.
 *
 * Preview och commit är två separata anrop (sprintkrav 15). Commit avser
 * exakt den fil som verifierades - identifierad av ett slumpmässigt
 * preview-id som servern äger. Klienten kan därför inte byta BRF,
 * dokumenttyp eller räkenskapsår mellan stegen: de ligger i posten, inte i
 * requesten.
 *
 * Lagringen är i processminnet med TTL. Det är avsiktligt: en preview är ett
 * kort, mänskligt arbetsmoment i ett admin-flöde, inte data som ska
 * överleva en omstart. En omstart innebär bara att användaren får göra om
 * previewen - aldrig att något importeras utan den.
 *
 * BRF-113A: varje post bär `attemptId` (den persistenta auditraden,
 * `DocumentImportAttempt`) så att utgång/avbrott kan speglas i databasen.
 * `onExpired` anropas när en post faktiskt kastas p.g.a. TTL - aldrig vid
 * förbrukning eller uttrycklig release.
 */
export interface StoredPreview {
  id: string;
  attemptId: string;
  candidateId: string;
  brfId: string;
  documentType: DocumentType;
  fiscalYear: number;
  fileHash: string;
  buffer: Buffer;
  originalFileName: string;
  mimeType: string;
  createdAt: Date;
  expiresAt: Date;
  consumedAt: Date | null;
}

export const PREVIEW_TTL_MS = 15 * 60 * 1000;
/** Skydd mot minnesläckage om många previews aldrig committas. */
const MAX_STORED = 50;

/** Hash av preview-id för korrelation i audit - biljetten själv lagras aldrig. */
export function hashPreviewId(previewId: string): string {
  return crypto
    .createHash('sha256')
    .update(previewId)
    .digest('hex')
    .slice(0, 32);
}

export class PreviewStore {
  private readonly items = new Map<string, StoredPreview>();

  constructor(
    private readonly now: () => Date = () => new Date(),
    private readonly onExpired?: (preview: StoredPreview) => void,
  ) {}

  put(
    input: Omit<StoredPreview, 'id' | 'createdAt' | 'expiresAt' | 'consumedAt'>,
  ): StoredPreview {
    this.evictExpired();
    if (this.items.size >= MAX_STORED) {
      // Äldsta först - den som väntat längst är minst sannolik att committas.
      const oldest = [...this.items.values()].sort(
        (a, b) => a.createdAt.getTime() - b.createdAt.getTime(),
      )[0];
      if (oldest) {
        this.items.delete(oldest.id);
        this.onExpired?.(oldest);
      }
    }
    const createdAt = this.now();
    const preview: StoredPreview = {
      ...input,
      id: crypto.randomBytes(24).toString('base64url'),
      createdAt,
      expiresAt: new Date(createdAt.getTime() + PREVIEW_TTL_MS),
      consumedAt: null,
    };
    this.items.set(preview.id, preview);
    return preview;
  }

  /** Hämtar en giltig (ej förbrukad, ej utgången) preview, annars null. */
  getValid(id: string): StoredPreview | null {
    const p = this.items.get(id);
    if (!p) return null;
    if (p.consumedAt) return null;
    if (p.expiresAt.getTime() <= this.now().getTime()) {
      this.items.delete(id);
      this.onExpired?.(p);
      return null;
    }
    return p;
  }

  /**
   * Förbrukar previewen atomiskt (i processens händelseloop). Två samtidiga
   * commits på samma id: exakt en får posten.
   */
  consume(id: string): StoredPreview | null {
    const p = this.getValid(id);
    if (!p) return null;
    p.consumedAt = this.now();
    return p;
  }

  /** Efter en förbrukad/avbruten preview behövs bufferten inte längre. */
  release(id: string): void {
    this.items.delete(id);
  }

  /** Kastar utgångna poster och rapporterar dem via onExpired. */
  evictExpired(): void {
    const t = this.now().getTime();
    for (const [id, p] of this.items) {
      if (p.consumedAt) {
        this.items.delete(id);
      } else if (p.expiresAt.getTime() <= t) {
        this.items.delete(id);
        this.onExpired?.(p);
      }
    }
  }

  size(): number {
    return this.items.size;
  }
}
