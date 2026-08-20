import { BrfFieldName } from '../../../generated/prisma/client';
import { BolagsverketOrganisation } from '../dto/bolagsverket-organisation.dto';

/**
 * Den EXPLICITA allowlistan för apply (krav: "Backend ska validera att
 * samtliga angivna fält tillhör en explicit allowlist"). Nycklarna matchar
 * exakt de fältnamn `FieldComparison.field` redan använder (se
 * `diff/brf-comparison.service.ts`) - samma namn frontend redan visar och
 * skickar tillbaka, ENDAST som namn, aldrig värden (säkerhetsprincipen: "Vid
 * apply ska backend hämta aktuell information från Bolagsverket på nytt").
 *
 * `municipality` är MEDVETET UTELÄMNAT - Bolagsverket returnerar aldrig ett
 * värde för det fältet (bekräftat, se organisation-mapper.ts), så det finns
 * inget legitimt att applicera. Att ändå tillåta det skulle bara öppna för
 * en väg att av misstag skriva null/tomt över ett lokalt värde - se
 * fältregeln "LOCAL_ONLY ska aldrig raderas".
 */
export interface ApplicableFieldDef {
  brfFieldName: BrfFieldName;
  valueType: 'text' | 'date';
  extractRemoteValue: (org: BolagsverketOrganisation) => string | null;
}

export const APPLICABLE_FIELDS = {
  name: {
    brfFieldName: BrfFieldName.NAME,
    valueType: 'text',
    extractRemoteValue: (o) => o.name,
  },
  correspondenceCareOf: {
    brfFieldName: BrfFieldName.CORRESPONDENCE_CARE_OF,
    valueType: 'text',
    extractRemoteValue: (o) => o.careOf,
  },
  correspondenceStreet: {
    brfFieldName: BrfFieldName.CORRESPONDENCE_STREET,
    valueType: 'text',
    extractRemoteValue: (o) => o.street,
  },
  correspondencePostalCode: {
    brfFieldName: BrfFieldName.CORRESPONDENCE_POSTAL_CODE,
    valueType: 'text',
    extractRemoteValue: (o) => o.postalCode,
  },
  correspondencePostalCity: {
    brfFieldName: BrfFieldName.CORRESPONDENCE_POSTAL_CITY,
    valueType: 'text',
    extractRemoteValue: (o) => o.postalCity,
  },
  registeredAt: {
    brfFieldName: BrfFieldName.REGISTERED_AT,
    valueType: 'date',
    extractRemoteValue: (o) => o.registrationDate,
  },
  organisationForm: {
    brfFieldName: BrfFieldName.ORGANISATION_FORM,
    valueType: 'text',
    extractRemoteValue: (o) => o.organisationForm,
  },
  status: {
    brfFieldName: BrfFieldName.STATUS,
    valueType: 'text',
    extractRemoteValue: (o) => o.status,
  },
  businessDescription: {
    brfFieldName: BrfFieldName.BUSINESS_DESCRIPTION,
    valueType: 'text',
    extractRemoteValue: (o) => o.businessDescription,
  },
} satisfies Record<string, ApplicableFieldDef>;

export type ApplicableFieldKey = keyof typeof APPLICABLE_FIELDS;

export function isApplicableField(field: string): field is ApplicableFieldKey {
  return Object.hasOwn(APPLICABLE_FIELDS, field);
}
