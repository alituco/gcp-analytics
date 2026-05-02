const COGS_DISABLED_BRAND_MESSAGES: Record<string, string> = {
  dunn_brothers: "item mapping pending",
};

export function isCogsBrandEnabled(brandKey: string): boolean {
  return !COGS_DISABLED_BRAND_MESSAGES[brandKey];
}

export function getCogsBrandDisabledMessage(brandKey: string): string | null {
  return COGS_DISABLED_BRAND_MESSAGES[brandKey] ?? null;
}
