import { Parser } from "xml2js";

/** The `<Flow>` element as xml2js objects, or undefined when the document is not a Flow. */
export type FlowXmlRoot = Record<string, unknown> | undefined;

/** One parse shared by the header and resource extractors. Malformed XML throws. */
export async function parseFlowXml(xml: string): Promise<FlowXmlRoot> {
  const parsed = (await new Parser({ explicitArray: false }).parseStringPromise(xml)) as {
    Flow?: Record<string, unknown>;
  };
  return parsed.Flow;
}
