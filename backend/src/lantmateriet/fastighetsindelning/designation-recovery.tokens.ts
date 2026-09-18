import { FastighetsindelningFeatureCollection } from './fastighetsindelning.dto';
import { LantmaterietJsonResult } from '../http/lantmateriet-http-client';

/**
 * BRF-125 — DI-port mot Fastighetsindelning Direkts beteckning-baserade
 * uppslag (`getParcelByDesignation()`). Samma BRF-103A-princip som
 * `LANTMATERIET_PROPERTY_LOOKUP`/`LANTMATERIET_ADDRESS_LOOKUP`: en Noop tills
 * `LANTMATERIET_PHYSICAL_ADDRESS_LOOKUP_ENABLED=true` OCH en komplett
 * Lantmäteriet-konfiguration finns.
 */
export interface FastighetsindelningDesignationLookup {
  readonly enabled: boolean;
  getParcelByDesignation(
    kommunnamn: string,
    trakt: string,
    enhet: number,
    block: string | null,
  ): Promise<LantmaterietJsonResult<FastighetsindelningFeatureCollection>>;
}

export const FASTIGHETSINDELNING_DESIGNATION_LOOKUP =
  'FASTIGHETSINDELNING_DESIGNATION_LOOKUP';
