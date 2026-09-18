/**
 * BRF-117A — port mot Lantmäteriet för fysisk adressupplösning.
 *
 * Resolvern (physical-address-resolver.ts) känner bara detta gränssnitt.
 * I produktion binds `NoopLantmaterietAddressLookup` tills prenumerationen på
 * Belägenhetsadress Direkt v4.2 finns i verifieringsmiljön (BRF-117A:
 * HTTP 403 "Scope validation failed" med scope=default). Adaptern
 * `BelagenhetsadressLantmaterietLookup` är klar och testad mot mockade svar,
 * men aktiveras ENDAST via `LANTMATERIET_PHYSICAL_ADDRESS_LOOKUP_ENABLED=true`
 * - och gör då exakt ett `GET /referens/fritext?maxHits=…`-anrop per kandidat.
 *
 * Inga credentials eller tokens lämnar någonsin adaptern: felmeddelanden går
 * genom `redactSecrets()` en gång till innan de returneras.
 */
import { BelagenhetsadressClient } from '../lantmateriet/belagenhetsadress/belagenhetsadress-client.service';
import { BelagenhetsadressReferens } from '../lantmateriet/belagenhetsadress/belagenhetsadress.dto';
import { LantmaterietConfig } from '../lantmateriet/config/lantmateriet-config';
import {
  LantmaterietApiError,
  LantmaterietErrorReason,
} from '../lantmateriet/http/lantmateriet-api.errors';
import { redactSecrets } from '../lantmateriet/http/redact-secrets';
import { NormalizedStreetAddress } from './address-shape';

/** En referens som Lantmäteriet gav tillbaka - fältnamnen är produktens egna (belagenhetsadress-4.2.2.json). */
export interface LantmaterietAddressReference {
  /** `belagenhetsadressreferens.objektidentitet` - adressens UUID i fastighetsregistret. */
  objektidentitet: string;
  /** `belagenhetsadressreferens.adress` - etikett, t.ex. "Växthusgatan 20B". */
  adress: string;
  /** `adressComponents` när produkten skickar dem med. */
  adressComponents: {
    kommun?: string;
    adressomrade?: string;
    adressplatsnummer?: string;
    bokstavstillagg?: string;
    postnummer?: number;
    postort?: string;
  } | null;
}

export type LantmaterietLookupOutcome =
  | { kind: 'NOT_ENABLED'; note: string }
  | {
      kind: 'MATCHES';
      references: LantmaterietAddressReference[];
      requests: number;
    }
  | { kind: 'NO_MATCH'; requests: number }
  | {
      kind: 'UNAVAILABLE';
      reason: LantmaterietErrorReason | 'MALFORMED_RESPONSE';
      httpStatus: number | null;
      note: string;
      requests: number;
    };

export interface LantmaterietAddressLookup {
  readonly enabled: boolean;
  lookup(address: NormalizedStreetAddress): Promise<LantmaterietLookupOutcome>;
}

export class NoopLantmaterietAddressLookup implements LantmaterietAddressLookup {
  readonly enabled = false;
  constructor(
    private readonly note = 'Lantmäteriet-uppslag är avstängt (LANTMATERIET_PHYSICAL_ADDRESS_LOOKUP_ENABLED är inte true).',
  ) {}
  lookup(
    _address: NormalizedStreetAddress,
  ): Promise<LantmaterietLookupOutcome> {
    void _address;
    return Promise.resolve({ kind: 'NOT_ENABLED', note: this.note });
  }
}

export const DEFAULT_LOOKUP_MAX_HITS = 5;

export class BelagenhetsadressLantmaterietLookup implements LantmaterietAddressLookup {
  readonly enabled = true;
  constructor(
    private readonly client: Pick<BelagenhetsadressClient, 'searchFritext'>,
    private readonly secrets: ReadonlyArray<string | undefined | null>,
    private readonly maxHits = DEFAULT_LOOKUP_MAX_HITS,
  ) {}

  static fromConfig(
    client: Pick<BelagenhetsadressClient, 'searchFritext'>,
    config: LantmaterietConfig,
  ): BelagenhetsadressLantmaterietLookup {
    return new BelagenhetsadressLantmaterietLookup(client, [
      config.consumerKey,
      config.consumerSecret,
    ]);
  }

  private redact(text: string): string {
    return redactSecrets(text, this.secrets);
  }

  async lookup(
    address: NormalizedStreetAddress,
  ): Promise<LantmaterietLookupOutcome> {
    const query = `${address.streetName} ${address.houseNumber}${address.houseNumberSuffix ?? ''} ${address.postalCity}`;
    let data: unknown;
    try {
      const result = await this.client.searchFritext({
        adress: query,
        maxHits: this.maxHits,
      });
      data = result.data;
    } catch (err) {
      if (err instanceof LantmaterietApiError) {
        return {
          kind: 'UNAVAILABLE',
          reason: err.reason,
          httpStatus: err.httpStatus ?? null,
          note: this.redact(err.message),
          requests: 1,
        };
      }
      return {
        kind: 'UNAVAILABLE',
        reason: 'NETWORK_ERROR',
        httpStatus: null,
        note: this.redact(err instanceof Error ? err.message : String(err)),
        requests: 1,
      };
    }
    if (!Array.isArray(data)) {
      return {
        kind: 'UNAVAILABLE',
        reason: 'MALFORMED_RESPONSE',
        httpStatus: 200,
        note: 'Svaret från /referens/fritext var inte en lista av referenser.',
        requests: 1,
      };
    }
    const references: LantmaterietAddressReference[] = [];
    for (const item of data as unknown[]) {
      const ref = item as Partial<BelagenhetsadressReferens> | null;
      if (
        !ref ||
        typeof ref.objektidentitet !== 'string' ||
        typeof ref.adress !== 'string'
      ) {
        return {
          kind: 'UNAVAILABLE',
          reason: 'MALFORMED_RESPONSE',
          httpStatus: 200,
          note: 'En referens saknade objektidentitet/adress.',
          requests: 1,
        };
      }
      references.push({
        objektidentitet: ref.objektidentitet,
        adress: ref.adress,
        adressComponents: ref.adressComponents ?? null,
      });
    }
    return references.length === 0
      ? { kind: 'NO_MATCH', requests: 1 }
      : { kind: 'MATCHES', references, requests: 1 };
  }
}
