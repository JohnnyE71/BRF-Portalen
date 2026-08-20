import { SourceConnector } from './source-connector.interface';
import { allabrfConnector } from './allabrf-connector';

/** Registrerade connectors, i prioritetsordning (första matchande vinner). */
export const SOURCE_CONNECTORS: SourceConnector[] = [allabrfConnector];

export function findConnectorForUrl(url: string): SourceConnector | null {
  return SOURCE_CONNECTORS.find((c) => c.matches(url)) ?? null;
}
