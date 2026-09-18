import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  AgreementServiceFieldName,
  DataQuality,
  Prisma,
  SourceType,
} from '../../generated/prisma/client';
import { CreateAgreementDto } from './dto/create-agreement.dto';
import { UpdateAgreementDto } from './dto/update-agreement.dto';
import { TerminateAgreementDto } from './dto/terminate-agreement.dto';
import { CreateAgreementServiceDto } from './dto/create-agreement-service.dto';
import { UpdateAgreementServiceDto } from './dto/update-agreement-service.dto';
import { CreatePriceRecordDto } from './dto/create-price-record.dto';
import { SourceInputDto } from './dto/source-input.dto';
import {
  AGREEMENT_DETAIL_INCLUDE,
  AGREEMENT_LIST_INCLUDE,
  toAgreementDetailResponse,
  toAgreementListResponse,
} from './agreement-response.mapper';

type Tx = Prisma.TransactionClient;

interface AgreementFieldEntry {
  fieldName:
    | 'START_DATE'
    | 'END_DATE'
    | 'NOTICE_PERIOD_MONTHS'
    | 'CONTRACT_LENGTH_MONTHS'
    | 'AUTO_RENEW'
    | 'RENEWAL_PERIOD_MONTHS';
  valueDate?: Date | null;
  valueInt?: number | null;
  valueBool?: boolean | null;
}

export interface ServiceFieldEntry {
  fieldName: AgreementServiceFieldName;
  valueSupplierId?: string | null;
  valueInt?: number | null;
  valueText?: string | null;
  valueBool?: boolean | null;
}

@Injectable()
export class AgreementsService {
  constructor(private readonly prisma: PrismaService) {}

  // ---------------------------------------------------------------------
  // Läsning
  // ---------------------------------------------------------------------

  async listForBrf(brfId: string) {
    const brf = await this.prisma.brf.findUnique({
      where: { id: brfId },
      select: { apartmentCount: true },
    });
    if (!brf) {
      throw new NotFoundException(`BRF med id ${brfId} hittades inte.`);
    }
    const agreements = await this.prisma.agreement.findMany({
      where: { brfId },
      include: AGREEMENT_LIST_INCLUDE,
      orderBy: { createdAt: 'desc' },
    });
    return agreements.map((a) =>
      toAgreementListResponse(a, brf.apartmentCount),
    );
  }

  async findOne(id: string) {
    const agreement = await this.prisma.agreement.findUnique({
      where: { id },
      include: AGREEMENT_DETAIL_INCLUDE,
    });
    if (!agreement) {
      throw new NotFoundException(`Avtal med id ${id} hittades inte.`);
    }
    return toAgreementDetailResponse(agreement);
  }

  // ---------------------------------------------------------------------
  // Avtal
  // ---------------------------------------------------------------------

  async create(brfId: string, dto: CreateAgreementDto) {
    const brf = await this.prisma.brf.findUnique({ where: { id: brfId } });
    if (!brf) {
      throw new NotFoundException(`BRF med id ${brfId} hittades inte.`);
    }

    const agreementId = await this.prisma.$transaction(async (tx) => {
      const startDate = dto.startDate ? new Date(dto.startDate) : null;
      const endDate = dto.endDate ? new Date(dto.endDate) : null;
      const agreement = await tx.agreement.create({
        data: {
          brfId,
          name: dto.name ?? null,
          startDate,
          endDate,
          noticePeriodMonths: dto.noticePeriodMonths ?? null,
          contractLengthMonths: dto.contractLengthMonths ?? null,
          autoRenew: dto.autoRenew ?? null,
          renewalPeriodMonths: dto.renewalPeriodMonths ?? null,
          comment: dto.comment ?? null,
        },
      });

      const entries: AgreementFieldEntry[] = [];
      if (startDate)
        entries.push({ fieldName: 'START_DATE', valueDate: startDate });
      if (endDate) entries.push({ fieldName: 'END_DATE', valueDate: endDate });
      if (dto.noticePeriodMonths !== undefined) {
        entries.push({
          fieldName: 'NOTICE_PERIOD_MONTHS',
          valueInt: dto.noticePeriodMonths,
        });
      }
      if (dto.contractLengthMonths !== undefined) {
        entries.push({
          fieldName: 'CONTRACT_LENGTH_MONTHS',
          valueInt: dto.contractLengthMonths,
        });
      }
      if (dto.autoRenew !== undefined) {
        entries.push({ fieldName: 'AUTO_RENEW', valueBool: dto.autoRenew });
      }
      if (dto.renewalPeriodMonths !== undefined) {
        entries.push({
          fieldName: 'RENEWAL_PERIOD_MONTHS',
          valueInt: dto.renewalPeriodMonths,
        });
      }
      await this.recordAgreementFieldEvidence(
        tx,
        agreement.id,
        dto.source,
        entries,
      );

      return agreement.id;
    });

    return this.findOne(agreementId);
  }

  async update(id: string, dto: UpdateAgreementDto) {
    const existing = await this.prisma.agreement.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException(`Avtal med id ${id} hittades inte.`);
    }

    await this.prisma.$transaction(async (tx) => {
      const data: Prisma.AgreementUpdateInput = {};
      const entries: AgreementFieldEntry[] = [];

      if (dto.name !== undefined) data.name = dto.name;
      if (dto.comment !== undefined) data.comment = dto.comment;

      if (dto.startDate !== undefined) {
        const value = new Date(dto.startDate);
        data.startDate = value;
        if (existing.startDate?.getTime() !== value.getTime()) {
          entries.push({ fieldName: 'START_DATE', valueDate: value });
        }
      }
      if (dto.endDate !== undefined) {
        const value = new Date(dto.endDate);
        data.endDate = value;
        if (existing.endDate?.getTime() !== value.getTime()) {
          entries.push({ fieldName: 'END_DATE', valueDate: value });
        }
      }
      if (dto.noticePeriodMonths !== undefined) {
        data.noticePeriodMonths = dto.noticePeriodMonths;
        if (existing.noticePeriodMonths !== dto.noticePeriodMonths) {
          entries.push({
            fieldName: 'NOTICE_PERIOD_MONTHS',
            valueInt: dto.noticePeriodMonths,
          });
        }
      }
      if (dto.contractLengthMonths !== undefined) {
        data.contractLengthMonths = dto.contractLengthMonths;
        if (existing.contractLengthMonths !== dto.contractLengthMonths) {
          entries.push({
            fieldName: 'CONTRACT_LENGTH_MONTHS',
            valueInt: dto.contractLengthMonths,
          });
        }
      }
      if (dto.autoRenew !== undefined) {
        data.autoRenew = dto.autoRenew;
        if (existing.autoRenew !== dto.autoRenew) {
          entries.push({ fieldName: 'AUTO_RENEW', valueBool: dto.autoRenew });
        }
      }
      if (dto.renewalPeriodMonths !== undefined) {
        data.renewalPeriodMonths = dto.renewalPeriodMonths;
        if (existing.renewalPeriodMonths !== dto.renewalPeriodMonths) {
          entries.push({
            fieldName: 'RENEWAL_PERIOD_MONTHS',
            valueInt: dto.renewalPeriodMonths,
          });
        }
      }

      await tx.agreement.update({ where: { id }, data });
      await this.recordAgreementFieldEvidence(tx, id, dto.source, entries);
    });

    return this.findOne(id);
  }

  /**
   * Explicit, manuell förtida uppsägning (krav #5/#20) - den ENDA vägen
   * `status` sätts direkt av en människa. Kan inte ångras via update() (som
   * inte tar emot `status`) för att undvika att statusen råkar bli
   * inkonsekvent med datumen - se agreement-status.ts.
   */
  async terminate(id: string, dto: TerminateAgreementDto) {
    const existing = await this.prisma.agreement.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException(`Avtal med id ${id} hittades inte.`);
    }
    const comment = dto.comment
      ? [existing.comment, `Avslutat i förtid: ${dto.comment}`]
          .filter(Boolean)
          .join('\n')
      : existing.comment;
    await this.prisma.agreement.update({
      where: { id },
      data: { status: 'TERMINATED', comment },
    });
    return this.findOne(id);
  }

  // ---------------------------------------------------------------------
  // Tjänster
  // ---------------------------------------------------------------------

  async createService(agreementId: string, dto: CreateAgreementServiceDto) {
    const agreement = await this.prisma.agreement.findUnique({
      where: { id: agreementId },
    });
    if (!agreement) {
      throw new NotFoundException(`Avtal med id ${agreementId} hittades inte.`);
    }
    if (dto.supplierId) {
      await this.assertSupplierExists(dto.supplierId);
    }
    if (dto.networkOwnerId) {
      await this.assertSupplierExists(dto.networkOwnerId);
    }
    if (dto.communicationsOperatorId) {
      await this.assertSupplierExists(dto.communicationsOperatorId);
    }

    await this.prisma.$transaction(async (tx) => {
      const validFrom = dto.validFrom
        ? new Date(dto.validFrom)
        : (agreement.startDate ?? new Date());
      const service = await tx.agreementService.create({
        data: {
          agreementId,
          serviceType: dto.serviceType,
          supplierId: dto.supplierId ?? null,
          validFrom,
          validTo: dto.validTo ? new Date(dto.validTo) : null,
          speedDownMbps: dto.speedDownMbps ?? null,
          speedUpMbps: dto.speedUpMbps ?? null,
          tvPackageName: dto.tvPackageName ?? null,
          tvBoxCount: dto.tvBoxCount ?? null,
          groupAgreement: dto.groupAgreement ?? null,
          includedInFee: dto.includedInFee ?? null,
          fiberToProperty: dto.fiberToProperty ?? null,
          openNetwork: dto.openNetwork ?? null,
          networkOwnerId: dto.networkOwnerId ?? null,
          communicationsOperatorId: dto.communicationsOperatorId ?? null,
          notes: dto.notes ?? null,
        },
      });

      const entries: ServiceFieldEntry[] = [];
      if (dto.supplierId)
        entries.push({
          fieldName: 'SUPPLIER_ID',
          valueSupplierId: dto.supplierId,
        });
      if (dto.speedDownMbps !== undefined)
        entries.push({ fieldName: 'SPEED_DOWN', valueInt: dto.speedDownMbps });
      if (dto.speedUpMbps !== undefined)
        entries.push({ fieldName: 'SPEED_UP', valueInt: dto.speedUpMbps });
      if (dto.tvPackageName !== undefined)
        entries.push({
          fieldName: 'TV_PACKAGE_NAME',
          valueText: dto.tvPackageName,
        });
      if (dto.tvBoxCount !== undefined)
        entries.push({ fieldName: 'TV_BOX_COUNT', valueInt: dto.tvBoxCount });
      if (dto.groupAgreement !== undefined)
        entries.push({
          fieldName: 'GROUP_AGREEMENT',
          valueBool: dto.groupAgreement,
        });
      if (dto.includedInFee !== undefined)
        entries.push({
          fieldName: 'INCLUDED_IN_FEE',
          valueBool: dto.includedInFee,
        });
      if (dto.fiberToProperty !== undefined)
        entries.push({
          fieldName: 'FIBER_TO_PROPERTY',
          valueBool: dto.fiberToProperty,
        });
      if (dto.openNetwork !== undefined)
        entries.push({
          fieldName: 'OPEN_NETWORK',
          valueBool: dto.openNetwork,
        });
      if (dto.networkOwnerId)
        entries.push({
          fieldName: 'NETWORK_OWNER_ID',
          valueSupplierId: dto.networkOwnerId,
        });
      if (dto.communicationsOperatorId)
        entries.push({
          fieldName: 'COMMUNICATIONS_OPERATOR_ID',
          valueSupplierId: dto.communicationsOperatorId,
        });
      await this.recordServiceFieldEvidence(
        tx,
        service.id,
        dto.source,
        entries,
      );

      if (dto.price) {
        await this.createPriceRecordInternal(
          tx,
          { agreementServiceId: service.id },
          dto.price,
        );
      }
    });

    return this.findOne(agreementId);
  }

  async updateService(serviceId: string, dto: UpdateAgreementServiceDto) {
    const existing = await this.prisma.agreementService.findUnique({
      where: { id: serviceId },
    });
    if (!existing) {
      throw new NotFoundException(`Tjänst med id ${serviceId} hittades inte.`);
    }
    if (dto.supplierId) {
      await this.assertSupplierExists(dto.supplierId);
    }
    if (dto.networkOwnerId) {
      await this.assertSupplierExists(dto.networkOwnerId);
    }
    if (dto.communicationsOperatorId) {
      await this.assertSupplierExists(dto.communicationsOperatorId);
    }

    await this.prisma.$transaction(async (tx) => {
      const data: Prisma.AgreementServiceUpdateInput = {};
      const entries: ServiceFieldEntry[] = [];

      if (dto.serviceType !== undefined) data.serviceType = dto.serviceType;
      if (dto.notes !== undefined) data.notes = dto.notes;
      if (dto.validFrom !== undefined) data.validFrom = new Date(dto.validFrom);
      if (dto.validTo !== undefined) data.validTo = new Date(dto.validTo);

      if (dto.supplierId !== undefined) {
        data.supplier = dto.supplierId
          ? { connect: { id: dto.supplierId } }
          : { disconnect: true };
        if (existing.supplierId !== dto.supplierId) {
          entries.push({
            fieldName: 'SUPPLIER_ID',
            valueSupplierId: dto.supplierId,
          });
        }
      }
      if (dto.speedDownMbps !== undefined) {
        data.speedDownMbps = dto.speedDownMbps;
        if (existing.speedDownMbps !== dto.speedDownMbps) {
          entries.push({
            fieldName: 'SPEED_DOWN',
            valueInt: dto.speedDownMbps,
          });
        }
      }
      if (dto.speedUpMbps !== undefined) {
        data.speedUpMbps = dto.speedUpMbps;
        if (existing.speedUpMbps !== dto.speedUpMbps) {
          entries.push({ fieldName: 'SPEED_UP', valueInt: dto.speedUpMbps });
        }
      }
      if (dto.tvPackageName !== undefined) {
        data.tvPackageName = dto.tvPackageName;
        if (existing.tvPackageName !== dto.tvPackageName) {
          entries.push({
            fieldName: 'TV_PACKAGE_NAME',
            valueText: dto.tvPackageName,
          });
        }
      }
      if (dto.tvBoxCount !== undefined) {
        data.tvBoxCount = dto.tvBoxCount;
        if (existing.tvBoxCount !== dto.tvBoxCount) {
          entries.push({ fieldName: 'TV_BOX_COUNT', valueInt: dto.tvBoxCount });
        }
      }
      if (dto.groupAgreement !== undefined) {
        data.groupAgreement = dto.groupAgreement;
        if (existing.groupAgreement !== dto.groupAgreement) {
          entries.push({
            fieldName: 'GROUP_AGREEMENT',
            valueBool: dto.groupAgreement,
          });
        }
      }
      if (dto.includedInFee !== undefined) {
        data.includedInFee = dto.includedInFee;
        if (existing.includedInFee !== dto.includedInFee) {
          entries.push({
            fieldName: 'INCLUDED_IN_FEE',
            valueBool: dto.includedInFee,
          });
        }
      }
      if (dto.fiberToProperty !== undefined) {
        data.fiberToProperty = dto.fiberToProperty;
        if (existing.fiberToProperty !== dto.fiberToProperty) {
          entries.push({
            fieldName: 'FIBER_TO_PROPERTY',
            valueBool: dto.fiberToProperty,
          });
        }
      }
      if (dto.openNetwork !== undefined) {
        data.openNetwork = dto.openNetwork;
        if (existing.openNetwork !== dto.openNetwork) {
          entries.push({
            fieldName: 'OPEN_NETWORK',
            valueBool: dto.openNetwork,
          });
        }
      }
      if (dto.networkOwnerId !== undefined) {
        data.networkOwner = dto.networkOwnerId
          ? { connect: { id: dto.networkOwnerId } }
          : { disconnect: true };
        if (existing.networkOwnerId !== dto.networkOwnerId) {
          entries.push({
            fieldName: 'NETWORK_OWNER_ID',
            valueSupplierId: dto.networkOwnerId,
          });
        }
      }
      if (dto.communicationsOperatorId !== undefined) {
        data.communicationsOperator = dto.communicationsOperatorId
          ? { connect: { id: dto.communicationsOperatorId } }
          : { disconnect: true };
        if (
          existing.communicationsOperatorId !== dto.communicationsOperatorId
        ) {
          entries.push({
            fieldName: 'COMMUNICATIONS_OPERATOR_ID',
            valueSupplierId: dto.communicationsOperatorId,
          });
        }
      }

      await tx.agreementService.update({ where: { id: serviceId }, data });
      await this.recordServiceFieldEvidence(tx, serviceId, dto.source, entries);
    });

    return this.findOne(existing.agreementId);
  }

  /**
   * BRF-025C DEL 12: skriver ENDAST en evidensrad - rör ALDRIG
   * huvudfältet. Används när en granskare bekräftar att ett redan känt
   * värde stämmer (samma värde, en NY källa som stödjer det) -
   * `updateService()` skulle INTE skapa någon evidens i det läget (den
   * skapar bara evidens när huvudvärdet FAKTISKT ändras, se
   * `recordServiceFieldEvidence` ovan) - men bekräftelsen förtjänar ändå
   * att bli en egen, synlig evidensrad (append-only, aldrig en ersättning
   * av den gamla).
   */
  async addCorroboratingServiceFieldEvidence(
    serviceId: string,
    entry: ServiceFieldEntry,
    source: SourceInputDto | undefined,
  ): Promise<void> {
    const existing = await this.prisma.agreementService.findUnique({
      where: { id: serviceId },
    });
    if (!existing) {
      throw new NotFoundException(`Tjänst med id ${serviceId} hittades inte.`);
    }
    await this.prisma.$transaction((tx) =>
      this.recordServiceFieldEvidence(tx, serviceId, source, [entry]),
    );
  }

  // ---------------------------------------------------------------------
  // Pris (append-only - se CLAUDE.md §14)
  // ---------------------------------------------------------------------

  async addPriceToAgreement(agreementId: string, dto: CreatePriceRecordDto) {
    const agreement = await this.prisma.agreement.findUnique({
      where: { id: agreementId },
    });
    if (!agreement) {
      throw new NotFoundException(`Avtal med id ${agreementId} hittades inte.`);
    }
    await this.prisma.$transaction((tx) =>
      this.createPriceRecordInternal(tx, { agreementId }, dto),
    );
    return this.findOne(agreementId);
  }

  async addPriceToService(serviceId: string, dto: CreatePriceRecordDto) {
    const service = await this.prisma.agreementService.findUnique({
      where: { id: serviceId },
    });
    if (!service) {
      throw new NotFoundException(`Tjänst med id ${serviceId} hittades inte.`);
    }
    await this.prisma.$transaction((tx) =>
      this.createPriceRecordInternal(
        tx,
        { agreementServiceId: serviceId },
        dto,
      ),
    );
    return this.findOne(service.agreementId);
  }

  private async createPriceRecordInternal(
    tx: Tx,
    target: { agreementId: string } | { agreementServiceId: string },
    dto: CreatePriceRecordDto,
  ): Promise<void> {
    const sourceReferenceId = await this.resolveSourceReferenceId(
      tx,
      dto.source,
    );
    await tx.priceRecord.create({
      data: {
        ...target,
        amount: dto.amount,
        unit: dto.unit,
        dataQuality: dto.dataQuality,
        vatIncluded: dto.vatIncluded ?? null,
        currency: dto.currency ?? 'SEK',
        validFrom: dto.validFrom ? new Date(dto.validFrom) : new Date(),
        validTo: dto.validTo ? new Date(dto.validTo) : null,
        sourceReferenceId,
      },
    });
  }

  // ---------------------------------------------------------------------
  // Provenance-hjälpare - återanvänder Source/SourceReference, inget
  // parallellt källsystem (BRF-006 krav #15-16).
  // ---------------------------------------------------------------------

  private async resolveSourceReferenceId(
    tx: Tx,
    input: SourceInputDto | undefined,
  ): Promise<string | null> {
    if (!input) return null;
    const source = await tx.source.create({
      data: {
        type: input.documentId ? SourceType.DOCUMENT : SourceType.MANUAL_ENTRY,
        documentId: input.documentId ?? null,
        capturedAt: new Date(),
        reliability: input.documentId ? 'HIGH' : 'MEDIUM',
      },
    });
    const reference = await tx.sourceReference.create({
      data: {
        sourceId: source.id,
        pageNumber: input.pageNumber ?? null,
        excerpt: input.excerpt ?? null,
      },
    });
    return reference.id;
  }

  private async recordAgreementFieldEvidence(
    tx: Tx,
    agreementId: string,
    source: SourceInputDto | undefined,
    entries: AgreementFieldEntry[],
  ): Promise<void> {
    if (entries.length === 0) return;
    const sourceReferenceId = await this.resolveSourceReferenceId(tx, source);
    // Inget sourceReferenceId (ingen källa angiven) => sparar inte evidens
    // för denna ändring - huvudfältet uppdateras ändå, men utan spårbarhet
    // för just den här skrivningen. sourceReferenceId är obligatoriskt på
    // AgreementFieldEvidence, så det finns inget "källlöst" alternativ.
    if (!sourceReferenceId) return;
    const dataQuality = source?.dataQuality ?? DataQuality.VERIFIED;
    await tx.agreementFieldEvidence.createMany({
      data: entries.map((e) => ({
        agreementId,
        sourceReferenceId,
        dataQuality,
        fieldName: e.fieldName,
        valueDate: e.valueDate ?? null,
        valueInt: e.valueInt ?? null,
        valueBool: e.valueBool ?? null,
      })),
    });
  }

  private async recordServiceFieldEvidence(
    tx: Tx,
    agreementServiceId: string,
    source: SourceInputDto | undefined,
    entries: ServiceFieldEntry[],
  ): Promise<void> {
    if (entries.length === 0) return;
    const sourceReferenceId = await this.resolveSourceReferenceId(tx, source);
    if (!sourceReferenceId) return;
    const dataQuality = source?.dataQuality ?? DataQuality.VERIFIED;
    await tx.agreementServiceFieldEvidence.createMany({
      data: entries.map((e) => ({
        agreementServiceId,
        sourceReferenceId,
        dataQuality,
        fieldName: e.fieldName,
        valueSupplierId: e.valueSupplierId ?? null,
        valueInt: e.valueInt ?? null,
        valueText: e.valueText ?? null,
        valueBool: e.valueBool ?? null,
      })),
    });
  }

  private async assertSupplierExists(supplierId: string): Promise<void> {
    const supplier = await this.prisma.supplier.findUnique({
      where: { id: supplierId },
    });
    if (!supplier) {
      throw new NotFoundException(
        `Leverantör med id ${supplierId} hittades inte.`,
      );
    }
  }
}
