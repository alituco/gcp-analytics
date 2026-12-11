import { pool } from "../../../config/db";
import {
  bundledXformityRules,
  type XformityRegistry,
} from "./xformityRegistry";
import { ITEM_SALES_MAX_ITEMS } from "./validation";

type PublishedMapping = {
  code: string;
  name: string;
  plum_item_id: string;
  plum_button_name: string;
};

// Read once per request so all parts of an export use the same published rules.
export async function loadXformityRegistry(
  codes?: readonly string[],
): Promise<XformityRegistry> {
  const unknown =
    codes &&
    [...new Set(codes.map((code) => code.replace(/^xf:/, "")))].filter(
      (code) => !bundledXformityRules.has(code),
    );
  if (unknown && !unknown.length) return bundledXformityRules;
  const { rows } = await pool.query<PublishedMapping>(
    `SELECT code, name, plum_item_id, plum_button_name FROM serving.dunn_xformity_item_mappings
     JOIN serving.dunn_xformity_item_mapping_pairs USING (code)
     ${unknown ? "WHERE code = ANY($1::text[])" : ""}
     ORDER BY code, plum_item_id, plum_button_name`,
    unknown ? [unknown] : [],
  );
  if (!rows.length) return bundledXformityRules;
  const rules = new Map(bundledXformityRules);
  for (const row of rows) {
    if (bundledXformityRules.has(row.code)) continue;
    const pair: [string, string] = [row.plum_item_id, row.plum_button_name];
    const rule = rules.get(row.code);
    if (rule) {
      rule.pairs.push(pair);
      continue;
    }
    rules.set(row.code, {
      code: row.code,
      name: row.name,
      mode: "explicit",
      evidence: "Published Plum item mapping",
      pairs: [pair],
      defaults: [],
      parentIds: [],
      portions: [],
      portionButtons: [],
    });
  }
  return rules;
}

export function loadSelectionRegistry(items: unknown) {
  const codes =
    Array.isArray(items) && items.length <= ITEM_SALES_MAX_ITEMS
      ? items
          .map((item) =>
            typeof item?.itemId === "string" ? item.itemId.trim() : "",
          )
          .filter((id) => /^xf:[0-9]{1,61}$/.test(id))
      : [];
  return loadXformityRegistry(codes);
}
