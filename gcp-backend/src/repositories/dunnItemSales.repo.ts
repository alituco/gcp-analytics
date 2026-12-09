import { loadSelectionRegistry } from "../services/dunn/itemSales/publishedXformityRules";
import type { PoolClient } from "pg";
import { pool } from "../config/db";
import {
  getXformityRule,
  type XformityRegistry,
} from "../services/dunn/itemSales/xformityRegistry";
import { listDunnDailyReportStores } from "./dunnDailyReport.repo";
import { getReportDeliveryConfig } from "./reportDelivery.repo";
import {
  DUNN_BRAND_KEY,
  DUNN_DAILY_REPORT_KEY,
} from "../services/dunn/dunnDailyReportSettings.service";

export type DunnItemSelection = {
  itemId: string;
  itemName: string;
  buttonNames: string[];
};

export type DunnItemSalesGroup = {
  id: number;
  name: string;
  version: number;
  items: DunnItemSelection[];
  defaultStoreIds: number[];
  createdAt: string;
  updatedAt: string;
  createdByEmail: string;
  updatedByEmail: string;
  archivedAt: string | null;
};

export type DunnItemSalesGroupInput = {
  name: string;
  items: DunnItemSelection[];
  defaultStoreIds: number[];
};

export type DunnItemSalesActor = { id: number; email: string };

export type DunnItemSalesAuditEntry = {
  id: number;
  groupId: number;
  version: number;
  action: "created" | "updated" | "archived";
  actorEmail: string;
  createdAt: string;
  changes: string[];
  before: DunnItemSalesGroup | null;
  after: DunnItemSalesGroup;
};

export class DunnItemSalesRepositoryError extends Error {
  constructor(
    readonly code: "bad_request" | "not_found" | "conflict" | "name_conflict",
    message: string,
  ) {
    super(message);
    this.name = "DunnItemSalesRepositoryError";
  }
}

type Row = Record<string, unknown>;
const GROUP_COLUMNS = `id, name, version, items, default_store_ids,
  created_at, updated_at, created_by_email, updated_by_email, archived_at`;

function badRequest(message: string): never {
  throw new DunnItemSalesRepositoryError("bad_request", message);
}

function text(value: unknown, label: string, max: number, trim = true): string {
  if (typeof value !== "string") badRequest(`${label} must be text.`);
  const result = trim ? value.trim() : value;
  if (
    result.trim().length === 0 ||
    result.length > max ||
    Array.from(result).some(
      (c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127,
    )
  ) {
    badRequest(
      `${label} must contain 1–${max} characters without control characters.`,
    );
  }
  return result;
}

export function normalizeDunnItemSelections(
  value: unknown,
  rules?: XformityRegistry,
): DunnItemSelection[] {
  if (!Array.isArray(value) || value.length > 250) {
    badRequest("Select no more than 250 items.");
  }
  const pairs = new Set<string>();
  const pending = new Set<string>();
  const observedIds = new Set<string>();
  return value.map((raw) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      badRequest(
        "Each selected item must have an ID, name and exact POS names.",
      );
    }
    const itemId = text(raw.itemId, "Item ID", 64);
    const isXformity = /^xf:[0-9]+$/.test(itemId);
    if (!isXformity && !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(itemId)) {
      badRequest(
        "Item IDs can contain letters, numbers, periods, underscores and hyphens.",
      );
    }
    const itemName = text(raw.itemName, "Item name", 200);
    if (!Array.isArray(raw.buttonNames) || raw.buttonNames.length > 100) {
      badRequest("An item can have at most 100 exact POS names.");
    }
    const buttonNames = [
      ...new Set<string>(
        raw.buttonNames.map((name: unknown) =>
          text(name, "POS item name", 300, false),
        ),
      ),
    ].sort();
    const rule = isXformity ? getXformityRule(itemId, rules) : undefined;
    if (
      isXformity &&
      buttonNames.length &&
      (!rule ||
        rule.mode === "withheld" ||
        buttonNames.length !== 1 ||
        buttonNames[0] !== rule.name)
    ) {
      badRequest("Choose the matching xFormity product from the item catalog.");
    }
    if (buttonNames.length === 0) {
      if (pending.has(itemId) || observedIds.has(itemId)) {
        badRequest(`Item ${itemId} has overlapping selections.`);
      }
      pending.add(itemId);
    } else {
      if (pending.has(itemId))
        badRequest(`Item ${itemId} has overlapping selections.`);
      observedIds.add(itemId);
      for (const name of buttonNames) {
        const key = JSON.stringify([itemId, name]);
        if (pairs.has(key))
          badRequest(`Item ${itemId} is selected more than once.`);
        pairs.add(key);
      }
    }
    return { itemId, itemName: rule?.name ?? itemName, buttonNames };
  });
}

export function normalizeDunnItemSalesGroupInput(
  value: unknown,
  rules?: XformityRegistry,
): DunnItemSalesGroupInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    badRequest("A group name, items and default stores are required.");
  }
  const raw = value as Row;
  const name = text(raw.name, "Group name", 100);
  const items = normalizeDunnItemSelections(raw.items, rules);
  if (!Array.isArray(raw.defaultStoreIds) || raw.defaultStoreIds.length > 500) {
    badRequest(
      "Default stores must be a list of no more than 500 store numbers.",
    );
  }
  const defaultStoreIds = [
    ...new Set<number>(
      raw.defaultStoreIds.map((id: unknown) => {
        if (
          typeof id !== "number" ||
          !Number.isSafeInteger(id) ||
          id <= 0 ||
          id > 2147483647
        ) {
          badRequest("Store numbers must be positive integers.");
        }
        return id;
      }),
    ),
  ].sort((a, b) => a - b);
  return { name, items, defaultStoreIds };
}

async function normalizeGroupForSave(input: unknown) {
  const rules = await loadSelectionRegistry((input as Row | null)?.items);
  return normalizeDunnItemSalesGroupInput(input, rules);
}

function iso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function groupFromRow(row: Row): DunnItemSalesGroup {
  return {
    id: Number(row.id),
    name: String(row.name),
    version: Number(row.version),
    items: row.items as DunnItemSelection[],
    defaultStoreIds: (row.default_store_ids as number[]).map(Number),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    createdByEmail: String(row.created_by_email),
    updatedByEmail: String(row.updated_by_email),
    archivedAt: row.archived_at ? iso(row.archived_at) : null,
  };
}

function itemKey(item: DunnItemSelection): string {
  return JSON.stringify([item.itemId, item.buttonNames]);
}

function describeChanges(
  before: DunnItemSalesGroup | null,
  after: DunnItemSalesGroup,
): string[] {
  if (!before)
    return [`Created “${after.name}” with ${after.items.length} items.`];
  if (after.archivedAt && !before.archivedAt)
    return [`Archived “${before.name}”.`];
  const changes: string[] = [];
  if (before.name !== after.name)
    changes.push(`Renamed “${before.name}” to “${after.name}”.`);
  const oldItems = new Map(before.items.map((item) => [itemKey(item), item]));
  const newItems = new Map(after.items.map((item) => [itemKey(item), item]));
  for (const [key, item] of oldItems) {
    if (!newItems.has(key))
      changes.push(`Removed ${item.itemName} (#${item.itemId}).`);
  }
  for (const [key, item] of newItems) {
    const previous = oldItems.get(key);
    if (!previous) changes.push(`Added ${item.itemName} (#${item.itemId}).`);
    else if (previous.itemName !== item.itemName) {
      changes.push(
        `Changed item #${item.itemId} label from “${previous.itemName}” to “${item.itemName}”.`,
      );
    }
  }
  if (
    before.items.length === after.items.length &&
    [...oldItems.keys()].every((key) => newItems.has(key)) &&
    JSON.stringify(before.items.map(itemKey)) !==
      JSON.stringify(after.items.map(itemKey))
  )
    changes.push("Reordered the selected items.");
  if (
    JSON.stringify(before.defaultStoreIds) !==
    JSON.stringify(after.defaultStoreIds)
  ) {
    const label = (ids: number[]) =>
      ids.length ? ids.map((id) => `#${id}`).join(", ") : "none";
    changes.push(
      `Changed default stores from ${label(before.defaultStoreIds)} to ${label(after.defaultStoreIds)}.`,
    );
  }
  return changes;
}

function validateActor(actor: DunnItemSalesActor): void {
  if (
    !Number.isSafeInteger(actor.id) ||
    actor.id <= 0 ||
    !actor.email?.trim()
  ) {
    badRequest("An authenticated user is required to save a group.");
  }
}

async function validateStoreDefaults(
  client: PoolClient,
  ids: number[],
): Promise<void> {
  if (!ids.length) return;
  const { rows } = await client.query(
    `SELECT DISTINCT ltrim(store_key, '0') AS store_number
       FROM public.stores WHERE brand_key = 'dunn_brothers'
       AND ltrim(store_key, '0') = ANY($1::text[])`,
    [ids.map(String)],
  );
  const valid = new Set(rows.map((row) => String(row.store_number)));
  if (ids.some((id) => !valid.has(String(id)))) {
    badRequest("One or more default stores are not Dunn Brothers stores.");
  }
}

async function writeAudit(
  client: PoolClient,
  action: DunnItemSalesAuditEntry["action"],
  actor: DunnItemSalesActor,
  before: DunnItemSalesGroup | null,
  after: DunnItemSalesGroup,
): Promise<void> {
  await client.query(
    `INSERT INTO public.dunn_item_sales_group_audit
      (group_id, version, action, actor_user_id, actor_email, changes,
       before_snapshot, after_snapshot)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb)`,
    [
      after.id,
      after.version,
      action,
      actor.id,
      actor.email,
      JSON.stringify(describeChanges(before, after)),
      before ? JSON.stringify(before) : null,
      JSON.stringify(after),
    ],
  );
}

function databaseError(error: unknown): never {
  if ((error as { code?: string })?.code === "23505") {
    throw new DunnItemSalesRepositoryError(
      "name_conflict",
      "A shared group already uses that name. Choose another name.",
    );
  }
  throw error;
}

// Filter before pagination so historical groups cannot displace the visible audit entries.
function mappedItemsSql(
  items: "items" | "after_snapshot->'items'" | "before_snapshot->'items'",
) {
  return `(jsonb_array_length(${items}) > 0 AND NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(${items}) AS entry
    WHERE COALESCE(entry->>'itemId', '') !~ '^xf:[0-9]+$'))`;
}

export async function listDunnItemSalesGroups(
  xformityOnly = false,
): Promise<DunnItemSalesGroup[]> {
  const { rows } = await pool.query(
    `SELECT ${GROUP_COLUMNS} FROM public.dunn_item_sales_groups
     WHERE brand_key = 'dunn_brothers' AND archived_at IS NULL
     ${xformityOnly ? `AND ${mappedItemsSql("items")}` : ""}
     ORDER BY lower(name), id`,
  );
  return rows.map(groupFromRow);
}

export async function getDunnItemSalesGroup(
  id: number,
): Promise<DunnItemSalesGroup> {
  const { rows } = await pool.query(
    `SELECT ${GROUP_COLUMNS} FROM public.dunn_item_sales_groups
     WHERE id = $1 AND brand_key = 'dunn_brothers'`,
    [id],
  );
  if (!rows[0])
    throw new DunnItemSalesRepositoryError("not_found", "Group not found.");
  return groupFromRow(rows[0]);
}

export async function createDunnItemSalesGroup(
  input: unknown,
  actor: DunnItemSalesActor,
): Promise<DunnItemSalesGroup> {
  const group = await normalizeGroupForSave(input);
  validateActor(actor);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await validateStoreDefaults(client, group.defaultStoreIds);
    const { rows } = await client.query(
      `INSERT INTO public.dunn_item_sales_groups
        (name, items, default_store_ids, created_by_user_id, created_by_email,
         updated_by_user_id, updated_by_email)
       VALUES ($1, $2::jsonb, $3::integer[], $4, $5, $4, $5)
       RETURNING ${GROUP_COLUMNS}`,
      [
        group.name,
        JSON.stringify(group.items),
        group.defaultStoreIds,
        actor.id,
        actor.email,
      ],
    );
    const after = groupFromRow(rows[0]);
    await writeAudit(client, "created", actor, null, after);
    await client.query("COMMIT");
    return after;
  } catch (error) {
    await client.query("ROLLBACK");
    databaseError(error);
  } finally {
    client.release();
  }
}

export async function updateDunnItemSalesGroup(
  id: number,
  expectedVersion: number,
  input: unknown,
  actor: DunnItemSalesActor,
): Promise<DunnItemSalesGroup> {
  return mutateGroup(
    id,
    expectedVersion,
    await normalizeGroupForSave(input),
    actor,
  );
}

export async function archiveDunnItemSalesGroup(
  id: number,
  expectedVersion: number,
  actor: DunnItemSalesActor,
): Promise<DunnItemSalesGroup> {
  return mutateGroup(id, expectedVersion, null, actor);
}

async function mutateGroup(
  id: number,
  expectedVersion: number,
  input: DunnItemSalesGroupInput | null,
  actor: DunnItemSalesActor,
): Promise<DunnItemSalesGroup> {
  validateActor(actor);
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion <= 0)
    badRequest("The current group version is required.");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const existing = await client.query(
      `SELECT ${GROUP_COLUMNS} FROM public.dunn_item_sales_groups
       WHERE id = $1 AND brand_key = 'dunn_brothers' FOR UPDATE`,
      [id],
    );
    if (!existing.rows[0])
      throw new DunnItemSalesRepositoryError("not_found", "Group not found.");
    const before = groupFromRow(existing.rows[0]);
    if (before.archivedAt || before.version !== expectedVersion) {
      throw new DunnItemSalesRepositoryError(
        "conflict",
        "This group changed since you opened it. Reload the group before saving.",
      );
    }
    if (input) {
      await validateStoreDefaults(
        client,
        input.defaultStoreIds.filter(
          (id) => !before.defaultStoreIds.includes(id),
        ),
      );
      if (describeChanges(before, { ...before, ...input }).length === 0) {
        await client.query("COMMIT");
        return before;
      }
    }
    const result = input
      ? await client.query(
          `UPDATE public.dunn_item_sales_groups SET name = $2, items = $3::jsonb,
          default_store_ids = $4::integer[], version = version + 1,
          updated_by_user_id = $5, updated_by_email = $6, updated_at = now()
         WHERE id = $1 RETURNING ${GROUP_COLUMNS}`,
          [
            id,
            input.name,
            JSON.stringify(input.items),
            input.defaultStoreIds,
            actor.id,
            actor.email,
          ],
        )
      : await client.query(
          `UPDATE public.dunn_item_sales_groups SET archived_at = now(),
          version = version + 1, updated_by_user_id = $2, updated_by_email = $3,
          updated_at = now() WHERE id = $1 RETURNING ${GROUP_COLUMNS}`,
          [id, actor.id, actor.email],
        );
    const after = groupFromRow(result.rows[0]);
    await writeAudit(
      client,
      input ? "updated" : "archived",
      actor,
      before,
      after,
    );
    await client.query("COMMIT");
    return after;
  } catch (error) {
    await client.query("ROLLBACK");
    databaseError(error);
  } finally {
    client.release();
  }
}

export async function listDunnItemSalesAudit(
  groupId: number | null,
  options: { beforeId?: number; limit?: number; xformityOnly?: boolean } = {},
): Promise<{ entries: DunnItemSalesAuditEntry[]; nextCursor: number | null }> {
  if (groupId !== null) await getDunnItemSalesGroup(groupId);
  const limit = Math.min(Math.max(options.limit ?? 25, 1), 100);
  const { rows } = await pool.query(
    `SELECT id, group_id, version, action, actor_email, created_at, changes,
       before_snapshot, after_snapshot FROM public.dunn_item_sales_group_audit
     WHERE ($1::bigint IS NULL OR group_id = $1) AND ($2::bigint IS NULL OR id < $2)
     ${
       options.xformityOnly
         ? `AND ${mappedItemsSql("after_snapshot->'items'")}
       AND (before_snapshot IS NULL OR before_snapshot='null'::jsonb OR ${mappedItemsSql("before_snapshot->'items'")})`
         : ""
     }
     ORDER BY id DESC LIMIT $3`,
    [groupId, options.beforeId ?? null, limit + 1],
  );
  const entries = rows.slice(0, limit).map(
    (row): DunnItemSalesAuditEntry => ({
      id: Number(row.id),
      groupId: Number(row.group_id),
      version: Number(row.version),
      action: row.action,
      actorEmail: row.actor_email,
      createdAt: iso(row.created_at),
      changes: row.changes,
      before: row.before_snapshot,
      after: row.after_snapshot,
    }),
  );
  return {
    entries,
    nextCursor: rows.length > limit ? entries.at(-1)!.id : null,
  };
}

export async function listDunnItemSalesStores(
  storeIds: number[],
): Promise<Array<{ id: number; name: string }>> {
  if (!storeIds.length) return [];
  // Match the scheduled DSR's checklist and active-store rule, then apply
  // the caller's store permissions. Never fall back to the full roster.
  const [configured, activeStores] = await Promise.all([
    getReportDeliveryConfig(DUNN_BRAND_KEY, DUNN_DAILY_REPORT_KEY),
    listDunnDailyReportStores(),
  ]);
  const selected = new Set(configured?.selectedStoreIds ?? []);
  const permitted = new Set(storeIds);
  return activeStores
    .filter(
      (store) =>
        selected.has(store.storeIdNum) && permitted.has(store.storeIdNum),
    )
    .map((store) => ({ id: store.storeIdNum, name: store.displayName }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export const dunnItemSalesRepositoryTestUtils = { describeChanges };
