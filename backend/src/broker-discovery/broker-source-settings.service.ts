/**
 * BRF-102 (tillägg) — den CENTRALA konfigurationen för mäklarkällor.
 *
 * En enda väg in: Inställningar -> denna tjänst -> discovery/Deep Check.
 * Deep Check har medvetet INGEN egen Bjurfors-switch; det skulle innebära två
 * sanningar om samma sak.
 *
 * Tjänsten slår ihop två saker som aldrig får blandas:
 *   - REGISTRET (kod): vilka källor som finns och vad de FAKTISKT kan.
 *   - INSTÄLLNINGEN (databas): vad administratören valt.
 * En inställning kan aldrig slå på något registret inte stödjer, så ett
 * gammalt eller manipulerat värde i databasen kan inte få systemet att
 * försöka använda en connector som inte finns.
 */

import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  BROKER_SOURCE_REGISTRY,
  BrokerCapabilityKey,
  BrokerImplementationStatus,
  findBrokerSource,
  mayEnableCapability,
  mayEnableSource,
} from './broker-source-registry';

export interface ResolvedBrokerSource {
  id: string;
  name: string;
  status: BrokerImplementationStatus;
  note: string;
  /** Vad koden stödjer - avgör vad som ens går att slå på. */
  supports: Record<BrokerCapabilityKey, boolean>;
  /** Vad som faktiskt gäller nu (registret ∧ administratörens val). */
  enabled: boolean;
  priority: number;
  municipalityDiscoveryEnabled: boolean;
  identityCheckEnabled: boolean;
  telecomEnabled: boolean;
  documentDiscoveryEnabled: boolean;
  /** Får källan aktiveras alls? Falskt för policy-avstängda och obyggda. */
  configurable: boolean;
}

export interface UpdateBrokerSourceInput {
  enabled?: boolean;
  priority?: number;
  municipalityDiscoveryEnabled?: boolean;
  identityCheckEnabled?: boolean;
  telecomEnabled?: boolean;
  documentDiscoveryEnabled?: boolean;
}

const CAPABILITY_FIELDS: {
  field: keyof UpdateBrokerSourceInput;
  capability: BrokerCapabilityKey;
}[] = [
  {
    field: 'municipalityDiscoveryEnabled',
    capability: 'municipalityDiscovery',
  },
  { field: 'identityCheckEnabled', capability: 'identityCheck' },
  { field: 'telecomEnabled', capability: 'telecom' },
  { field: 'documentDiscoveryEnabled', capability: 'documents' },
];

@Injectable()
export class BrokerSourceSettingsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Samtliga källor, i körordning. Källor utan sparad rad använder registrets
   * standardvärden - ingen rad behöver skapas i förväg.
   */
  async list(): Promise<ResolvedBrokerSource[]> {
    const rows = await this.prisma.brokerSourceSetting.findMany();
    const byId = new Map(rows.map((row) => [row.sourceId, row]));

    return BROKER_SOURCE_REGISTRY.map((definition) => {
      const stored = byId.get(definition.id);
      const configurable = mayEnableSource(definition);
      // Registret vinner ALLTID över en sparad inställning. En källa som inte
      // är byggd (eller är policy-avstängd) kan aldrig vara aktiv, oavsett
      // vad som råkar stå i databasen.
      const enabled =
        configurable && (stored ? stored.enabled : definition.defaultEnabled);
      const capability = (
        key: BrokerCapabilityKey,
        storedValue: boolean | undefined,
      ): boolean => {
        if (!mayEnableCapability(definition, key)) return false;
        if (!enabled) return false;
        // Utan sparad rad gäller: en implementerad, påslagen källa använder
        // allt den kan. Det speglar hur Bjurfors faktiskt kördes i BRF-102.
        return storedValue ?? true;
      };

      return {
        id: definition.id,
        name: definition.name,
        status: definition.status,
        note: definition.note,
        supports: {
          municipalityDiscovery: definition.supports.municipalityDiscovery,
          identityCheck: definition.supports.identityCheck,
          telecom: definition.supports.telecom,
          documents: definition.supports.documents,
        },
        enabled,
        priority: stored?.priority ?? definition.defaultPriority,
        municipalityDiscoveryEnabled: capability(
          'municipalityDiscovery',
          stored?.municipalityDiscoveryEnabled,
        ),
        identityCheckEnabled: capability(
          'identityCheck',
          stored?.identityCheckEnabled,
        ),
        telecomEnabled: capability('telecom', stored?.telecomEnabled),
        documentDiscoveryEnabled: capability(
          'documents',
          stored?.documentDiscoveryEnabled,
        ),
        configurable,
      };
    }).sort((a, b) => a.priority - b.priority);
  }

  /** Den upplösta konfigurationen för EN källa - vad discovery faktiskt läser. */
  async get(sourceId: string): Promise<ResolvedBrokerSource> {
    const all = await this.list();
    const found = all.find((source) => source.id === sourceId);
    if (!found) {
      throw new BadRequestException(`Okänd mäklarkälla: ${sourceId}.`);
    }
    return found;
  }

  /**
   * Sparar administratörens val. Varje förmåga valideras mot registret INNAN
   * den skrivs - ett försök att slå på något som inte finns byggt avvisas med
   * ett tydligt fel i stället för att sparas och tyst ignoreras.
   */
  async update(
    sourceId: string,
    input: UpdateBrokerSourceInput,
    updatedById?: string,
  ): Promise<ResolvedBrokerSource> {
    const definition = findBrokerSource(sourceId);
    if (!definition) {
      throw new BadRequestException(`Okänd mäklarkälla: ${sourceId}.`);
    }
    if (input.enabled === true && !mayEnableSource(definition)) {
      throw new BadRequestException(
        `${definition.name} kan inte aktiveras: ${definition.note}`,
      );
    }
    for (const { field, capability } of CAPABILITY_FIELDS) {
      if (
        input[field] === true &&
        !mayEnableCapability(definition, capability)
      ) {
        throw new BadRequestException(
          `${definition.name} stödjer inte "${capability}" i nuvarande implementation.`,
        );
      }
    }
    if (
      input.priority !== undefined &&
      (!Number.isInteger(input.priority) ||
        input.priority < 1 ||
        input.priority > 999)
    ) {
      throw new BadRequestException(
        'Prioritet måste vara ett tal mellan 1 och 999.',
      );
    }

    const defaults = {
      enabled: definition.defaultEnabled && mayEnableSource(definition),
      priority: definition.defaultPriority,
      municipalityDiscoveryEnabled: definition.supports.municipalityDiscovery,
      identityCheckEnabled: definition.supports.identityCheck,
      telecomEnabled: definition.supports.telecom,
      documentDiscoveryEnabled: definition.supports.documents,
    };

    // `input` kommer från en DTO-instans, och class-transformer ger sådana ALLA
    // deklarerade fält som egna properties - utelämnade som `undefined`. En rak
    // spread hade därför skrivit över varje default med `undefined`, varpå
    // Prisma utelämnar fältet och databasens schemastandard gäller i stället.
    // Konkret följd innan detta upptäcktes: en PATCH med bara `enabled` skapade
    // en rad med prioritet 100 och alla förmågor avstängda, trots att Bjurfors
    // stödjer samtliga. Bara faktiskt angivna fält får därför gå vidare.
    const provided = Object.fromEntries(
      Object.entries(input).filter(([, value]) => value !== undefined),
    );

    await this.prisma.brokerSourceSetting.upsert({
      where: { sourceId },
      create: { sourceId, ...defaults, ...provided, updatedById },
      update: { ...provided, updatedById },
    });
    return this.get(sourceId);
  }
}
