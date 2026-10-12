import type { ChannelAccount } from "./channelMapping";
import type { BusinessChannel } from "./types";

export const COMPANY_CHANNELS = [
  "ecomm",
  "wholesale",
  "fh_roasted",
  "cpg",
] as const satisfies readonly BusinessChannel[];

export function companyName(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

export function sameCompanyName(left: string, right: string): boolean {
  return companyName(left).toLowerCase() === companyName(right).toLowerCase();
}

/** Only use a confirmed account decision as the customer-link destination. */
export function createdCompany(
  decision: unknown,
  name: string,
  channel: BusinessChannel,
): ChannelAccount | null {
  if (!decision || typeof decision !== "object") return null;
  const value = decision as Record<string, unknown>;
  if (
    typeof value.id !== "string" ||
    !value.id.trim() ||
    typeof value.name !== "string" ||
    !sameCompanyName(value.name, name) ||
    value.channel !== channel ||
    value.requireReview !== false
  )
    return null;
  return {
    id: value.id,
    name: companyName(value.name),
    channel,
    requireReview: false,
    revision:
      typeof value.revision === "number" &&
      Number.isSafeInteger(value.revision) &&
      value.revision >= 0
        ? value.revision
        : 0,
    customerCount: 0,
  };
}
