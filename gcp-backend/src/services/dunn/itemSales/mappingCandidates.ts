import { containsControlCharacters } from "./validation";
import type { XformityRule } from "./xformityRegistry";

export type PMixProduct = {
  code: string;
  name: string;
  quantity: number;
  netSales: number;
};

export type Candidate = { itemId: string; buttonName: string };
export type CandidateEvidence = Candidate & {
  quantity: number | null;
  netSalesCents: number | null;
};

export type PublishedPair = {
  code: string;
  plum_item_id: string;
  plum_button_name: string;
};
export const pairKey = (c: Candidate) =>
  JSON.stringify([c.itemId, c.buttonName]);

// TNS is the PMix category prefix in product names such as "TNS Biscuit".
// Keep sizes, modifiers, and all remaining letters and digits significant.
const nameKey = (value: string) =>
  value
    .toLowerCase()
    .replace(/^tns[\s-]+/, "")
    .replace(/[^a-z0-9]/g, "");

export function ruleSelectors(rules: XformityRule[]) {
  const wholeIds = new Set<string>();
  const pairs: Candidate[] = [];
  for (const rule of rules) {
    if (rule.allId) wholeIds.add(rule.allId);
    for (const id of rule.defaults) wholeIds.add(id);
    for (const [itemId, buttonName] of rule.pairs)
      pairs.push({ itemId, buttonName });
    for (const b of rule.portionButtons)
      pairs.push({ itemId: b.id, buttonName: b.name });
  }
  return { wholeIds, pairs };
}

export function selectorOwners(
  rules: XformityRule[],
  published: PublishedPair[],
) {
  const { wholeIds, pairs } = ruleSelectors(rules);
  const exactPairs = new Set(pairs.map(pairKey));
  for (const p of published)
    exactPairs.add(
      pairKey({ itemId: p.plum_item_id, buttonName: p.plum_button_name }),
    );
  return (c: Candidate) => wholeIds.has(c.itemId) || exactPairs.has(pairKey(c));
}

export function proposeMappings(
  products: PMixProduct[],
  receipts: Candidate[],
  known: (pair: Candidate) => boolean,
  knownCodes: Set<string>,
) {
  const desired = products.filter((p) => !knownCodes.has(p.code));
  const names = new Map<string, number>();
  for (const p of products)
    names.set(nameKey(p.name), (names.get(nameKey(p.name)) ?? 0) + 1);
  return desired.map((product) => {
    const key = nameKey(product.name);
    const all = receipts.filter(
      (c) =>
        c.itemId === product.code || (key && nameKey(c.buttonName) === key),
    );
    const candidates = all.filter((c) => !known(c));
    const only = all.length === 1 ? candidates[0] : undefined;
    const sharedName = (names.get(key) ?? 0) > 1;
    const verify =
      !sharedName &&
      only &&
      only.itemId === product.code &&
      key &&
      nameKey(only.buttonName) === key &&
      product.quantity > 0
        ? only
        : undefined;
    return { product, candidates, verify, sharedName };
  });
}

export function totalsConfirm(
  product: PMixProduct,
  evidence: CandidateEvidence | undefined,
) {
  return (
    evidence?.quantity != null &&
    Math.abs(evidence.quantity - product.quantity) < 0.000001 &&
    evidence.netSalesCents === Math.round(product.netSales * 100)
  );
}

export function validateReport(rows: PMixProduct[]): void {
  const codes = new Set<string>();
  for (const p of rows) {
    if (
      !p ||
      typeof p.code !== "string" ||
      !/^\d{1,60}$/.test(p.code) ||
      typeof p.name !== "string" ||
      !p.name.trim() ||
      p.name.length > 200 ||
      containsControlCharacters(p.name) ||
      !Number.isFinite(p.quantity) ||
      !Number.isFinite(p.netSales) ||
      !Number.isSafeInteger(Math.round(p.netSales * 100)) ||
      codes.has(p.code)
    ) {
      throw new Error(
        "The xFormity product report contains an invalid or duplicate product.",
      );
    }
    codes.add(p.code);
  }
}
