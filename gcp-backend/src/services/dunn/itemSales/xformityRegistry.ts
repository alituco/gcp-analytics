import { products } from "./xformityProducts.v1";

export const XFORMITY_REGISTRY_VERSION = "2026-12-08.v1";

export type XformityRule = {
  code: string;
  name: string;
  evidence: string;
  mode:
    | "id_all"
    | "explicit"
    | "package"
    | "explicit_default_croissant"
    | "default"
    | "portion"
    | "withheld";
  pairs: [string, string][];
  allId?: string;
  defaults: string[];
  parentIds: string[];
  portions: { id: string; base: string; defaults: boolean }[];
  portionButtons: { id: string; name: string; weight: number; shot: boolean }[];
  withheldReason?: string;
};
type Lists = "parentIds" | "pairs" | "defaults" | "portions" | "portionButtons";
export type StoredXformityRule = Omit<XformityRule, Lists> &
  Partial<Pick<XformityRule, Lists>>;
const byCode = new Map<string, XformityRule>();
for (const row of products) {
  if (byCode.has(row.code))
    throw new Error(`Duplicate xFormity code ${row.code}`);
  byCode.set(row.code, {
    pairs: [],
    defaults: [],
    parentIds: [],
    portions: [],
    portionButtons: [],
    ...row,
  });
}

export type XformityRegistry = ReadonlyMap<string, XformityRule>;
export const bundledXformityRules: XformityRegistry = byCode;

export function getXformityRule(
  code: string,
  rules = bundledXformityRules,
): XformityRule | undefined {
  return rules.get(code.replace(/^xf:/, ""));
}

export function findXformityRules(
  search = "",
  ids: readonly string[] = [],
  rules = bundledXformityRules,
): XformityRule[] {
  if (ids.length) {
    const found = ids
      .map((id) => getXformityRule(id, rules))
      .filter((r): r is XformityRule => r !== undefined);
    return [...new Set(found)];
  }
  const term = search.trim().toLowerCase();
  if (/^(?:xf:)?[0-9]+$/.test(term)) {
    const rule = getXformityRule(term, rules);
    return rule ? [rule] : [];
  }
  const normalized = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
  const key = normalized(term);
  if (term && !key) return [];
  const words = term.match(/[a-z0-9]+/g) ?? [];
  return [...rules.values()]
    .filter((r) => {
      const name = normalized(r.name);
      return (
        name.includes(key) ||
        (words.length > 1 && words.every((word) => name.includes(word))) ||
        r.pairs.some(([, button]) => normalized(button).includes(key))
      );
    })
    .sort(
      (a, b) =>
        Number(normalized(b.name) === key) -
          Number(normalized(a.name) === key) ||
        a.name.localeCompare(b.name) ||
        a.code.localeCompare(b.code),
    );
}

export function xformityMappingStatus(
  rule: XformityRule,
): "mapped" | "candidate" | "unmapped" {
  if (rule.mode === "withheld") return "unmapped";
  if (
    rule.evidence === "Candidate needs review" ||
    rule.evidence.startsWith("Additional exact ID links")
  )
    return "candidate";
  return "mapped";
}
