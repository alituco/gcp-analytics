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
     ${unknown ? "WHERE code = ANY($1::text[])" : ""}`,
    unknown ? [unknown] : [],
  );
  if (!rows.length) return bundledXformityRules;
  const rules = new Map(bundledXformityRules);
  for (const row of rows) {
    if (rules.has(row.code)) continue;
    rules.set(row.code, {
      code: row.code,
      name: row.name,
      mode: "explicit",
      evidence: "Published Plum item mapping",
      pairs: [[row.plum_item_id, row.plum_button_name]],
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
