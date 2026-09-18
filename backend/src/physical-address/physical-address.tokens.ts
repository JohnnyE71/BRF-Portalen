export { type LantmaterietAddressLookup } from './lantmateriet-address-lookup';
export { type LantmaterietPropertyLookup } from './lantmateriet-property-lookup';

/** DI-token för Lantmäteriet-porten (Noop i produktion tills prenumerationen finns). */
export const LANTMATERIET_ADDRESS_LOOKUP = 'LANTMATERIET_ADDRESS_LOOKUP';
/** BRF-117B: DI-token för fastighets-/byggnadskedjan (Noop tills Byggnad/Fastighetsindelning är prenumererade). */
export const LANTMATERIET_PROPERTY_LOOKUP = 'LANTMATERIET_PROPERTY_LOOKUP';
