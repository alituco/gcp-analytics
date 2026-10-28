import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import type { Pool } from "pg";
import {
  assertCatalogImportEnvironment,
  canonicalJson,
  catalogId,
} from "../imports/importCatalog";
import {
  normalizedPosName,
  posItemKey,
  type PosRole,
} from "./importPosMappings";

export type PosReceiptChoice = {
  journal: string;
  parentJournal: string;
  posId: string;
  name: string;
  role: "side" | "drink";
  contextKey: string;
  signedQuantity: string;
  sourceLineKey: string;
};
export type PosReceiptGroup = {
  businessDate: string;
  checkId: string;
  rootJournal: string;
  posId: string;
  name: string;
  role: Exclude<PosRole, "customization">;
  contextKey: "root";
  signedQuantity: string;
  netSalesCents: string;
  sourceLineKey: string;
  ignoredContextRows: number;
  choices: PosReceiptChoice[];
};
export type PosReceiptsArtifact = {
  schemaVersion: 1;
  brandKey: string;
  sourceSystem: string;
  storeId: string;
  storeName: string;
  sourceVersion: string;
  receiptVersion: string;
  posCatalogImportId: string;
  catalogSha256: string;
  dateStart: string;
  dateEnd: string;
  partialDates: string[];
  sourceFiles: { filename: string; sha256: string }[];
  nonfoodExclusions: { posId: string; name: string; reason: string }[];
  reconciliation: {
    eligiblePrimaryNetSalesCents: string;
    groupNetSalesCents: string;
    orphanNetSalesCents: string;
    orphanRowCount: number;
    foodBeverageNetSalesCents: string;
    groupFoodNetSalesCents: string;
    excludedGroupNetSalesCents: string;
    rootGroupCount: number;
    choiceCount: number;
  };
  groups: PosReceiptGroup[];
  generatedAt?: string;
};
export type InspectedPosReceipts = {
  artifact: PosReceiptsArtifact;
  artifactSha256: string;
  contentSha256: string;
  sourcesVerified: true;
};
const sha = (value: string | Buffer) =>
  createHash("sha256").update(value).digest("hex");
const object = (value: unknown, label: string): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(`${label} must be an object`);
  return value as Record<string, unknown>;
};
function fields(
  value: Record<string, unknown>,
  names: string[],
  label: string,
  optional: string[] = [],
) {
  if (
    names.some((k) => !(k in value)) ||
    Object.keys(value).some((k) => !names.includes(k) && !optional.includes(k))
  )
    throw new Error(`${label} has missing or unrecognized fields`);
}
function text(value: unknown, label: string) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > 1000 ||
    [...value].some((c) => c.charCodeAt(0) < 32)
  )
    throw new Error(
      `${label} must be nonempty text without control characters`,
    );
  return value;
}
function day(value: unknown, label: string) {
  const s = text(value, label),
    d = new Date(`${s}T00:00:00Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(s) ||
    Number.isNaN(d.getTime()) ||
    d.toISOString().slice(0, 10) !== s
  )
    throw new Error(`Invalid ${label}`);
  return s;
}
function cents(value: unknown, label: string) {
  if (typeof value !== "string" || !/^(?:0|-?[1-9]\d{0,17})$/.test(value))
    throw new Error(`${label} must be integer cents`);
  return BigInt(value);
}
function quantity(value: unknown) {
  if (
    typeof value !== "string" ||
    !/^-?(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/.test(value)
  )
    throw new Error("Receipt quantity must be a bounded decimal string");
}
function count(value: unknown, label: string) {
  if (!Number.isSafeInteger(value) || Number(value) < 0)
    throw new Error(`Invalid ${label}`);
  return Number(value);
}
const hash = (value: unknown, label: string) => {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value))
    throw new Error(`Invalid ${label}`);
};
export function posReceiptsContent(a: PosReceiptsArtifact) {
  const content = { ...a };
  delete content.generatedAt;
  return content;
}
export function posReceiptImportId(
  a: Pick<
    PosReceiptsArtifact,
    "brandKey" | "sourceSystem" | "storeId" | "receiptVersion"
  >,
) {
  return catalogId(
    a.brandKey,
    "pos_receipts",
    a.sourceSystem,
    a.storeId,
    a.receiptVersion,
  );
}

export function validatePosReceipts(input: unknown): PosReceiptsArtifact {
  const a = object(input, "Receipt artifact");
  fields(
    a,
    [
      "schemaVersion",
      "brandKey",
      "sourceSystem",
      "storeId",
      "storeName",
      "sourceVersion",
      "receiptVersion",
      "posCatalogImportId",
      "catalogSha256",
      "dateStart",
      "dateEnd",
      "partialDates",
      "sourceFiles",
      "nonfoodExclusions",
      "reconciliation",
      "groups",
    ],
    "Receipt artifact",
    ["generatedAt"],
  );
  if (
    a.schemaVersion !== 1 ||
    !/^[a-z][a-z0-9_]*$/.test(text(a.brandKey, "Brand"))
  )
    throw new Error("Invalid receipt schema or brand");
  for (const k of [
    "sourceSystem",
    "storeId",
    "storeName",
    "sourceVersion",
    "receiptVersion",
  ])
    text(a[k], k);
  const expectedCatalog = catalogId(
    String(a.brandKey),
    "pos_catalog",
    String(a.sourceSystem),
    String(a.storeId),
    String(a.sourceVersion),
  );
  if (a.posCatalogImportId !== expectedCatalog)
    throw new Error("Receipt parent catalog ID does not match its scope");
  hash(a.catalogSha256, "catalog SHA-256");
  const start = day(a.dateStart, "start date"),
    end = day(a.dateEnd, "end date");
  if (start > end) throw new Error("Receipt dates are reversed");
  if (
    !Array.isArray(a.partialDates) ||
    new Set(a.partialDates).size !== a.partialDates.length
  )
    throw new Error("Invalid partial dates");
  for (const d of a.partialDates) {
    const s = day(d, "partial date");
    if (s < start || s > end)
      throw new Error("Partial date is outside receipt range");
  }
  if (
    a.generatedAt !== undefined &&
    (typeof a.generatedAt !== "string" ||
      Number.isNaN(Date.parse(a.generatedAt)))
  )
    throw new Error("Invalid receipt generation time");
  if (!Array.isArray(a.sourceFiles) || !a.sourceFiles.length)
    throw new Error("Hashed receipt sources are required");
  const sourceNames = new Set<string>();
  for (const raw of a.sourceFiles) {
    const s = object(raw, "Receipt source");
    fields(s, ["filename", "sha256"], "Receipt source");
    const name = text(s.filename, "Source filename");
    if (
      path.isAbsolute(name) ||
      name.split(/[\\/]/).includes("..") ||
      sourceNames.has(name)
    )
      throw new Error("Unsafe or duplicate source filename");
    sourceNames.add(name);
    hash(s.sha256, "source SHA-256");
  }
  if (!Array.isArray(a.nonfoodExclusions))
    throw new Error("Non-food context is required");
  const excluded = new Set<string>();
  for (const raw of a.nonfoodExclusions) {
    const x = object(raw, "Non-food exclusion");
    fields(x, ["posId", "name", "reason"], "Non-food exclusion");
    for (const k of ["posId", "name", "reason"]) text(x[k], k);
    if (excluded.has(String(x.posId)))
      throw new Error("Duplicate non-food exclusion");
    excluded.add(String(x.posId));
  }
  if (!Array.isArray(a.groups) || !a.groups.length)
    throw new Error("Receipt root groups are required");
  const roots = new Set<string>(),
    journals = new Set<string>(),
    lineKeys = new Set<string>();
  let total = 0n,
    nonfood = 0n,
    choiceCount = 0;
  const claim = (check: string, journal: string, line: string) => {
    const key = canonicalJson([check, journal]);
    if (journals.has(key) || lineKeys.has(line))
      throw new Error("Duplicate physical receipt journal or source line");
    journals.add(key);
    lineKeys.add(line);
  };
  for (const raw of a.groups) {
    const g = object(raw, "Receipt group");
    fields(
      g,
      [
        "businessDate",
        "checkId",
        "rootJournal",
        "posId",
        "name",
        "role",
        "contextKey",
        "signedQuantity",
        "netSalesCents",
        "sourceLineKey",
        "ignoredContextRows",
        "choices",
      ],
      "Receipt group",
    );
    const d = day(g.businessDate, "business date");
    if (d < start || d > end)
      throw new Error("Receipt group outside import dates");
    for (const k of [
      "checkId",
      "rootJournal",
      "posId",
      "name",
      "sourceLineKey",
    ])
      text(g[k], k);
    if (
      g.contextKey !== "root" ||
      !["entree", "combo", "side", "drink", "other"].includes(String(g.role))
    )
      throw new Error("Invalid root receipt role/context");
    quantity(g.signedQuantity);
    count(g.ignoredContextRows, "ignored context row count");
    const net = cents(g.netSalesCents, "Root net sales");
    total += net;
    if (excluded.has(String(g.posId))) nonfood += net;
    const key = canonicalJson([g.checkId, g.rootJournal]);
    if (roots.has(key)) throw new Error("Duplicate receipt root");
    roots.add(key);
    claim(String(g.checkId), String(g.rootJournal), String(g.sourceLineKey));
    if (!Array.isArray(g.choices))
      throw new Error("Receipt choices must be an array");
    for (const rawChoice of g.choices) {
      const c = object(rawChoice, "Receipt choice");
      fields(
        c,
        [
          "journal",
          "parentJournal",
          "posId",
          "name",
          "role",
          "contextKey",
          "signedQuantity",
          "sourceLineKey",
        ],
        "Receipt choice",
      );
      for (const k of [
        "journal",
        "parentJournal",
        "posId",
        "name",
        "sourceLineKey",
      ])
        text(c[k], k);
      quantity(c.signedQuantity);
      if (
        !["side", "drink"].includes(String(c.role)) ||
        c.parentJournal !== g.rootJournal ||
        c.contextKey !== `parent:${g.posId}` ||
        ["side", "drink"].includes(String(g.role))
      )
        throw new Error("Invalid physical choice parent/role/context");
      claim(String(g.checkId), String(c.journal), String(c.sourceLineKey));
      choiceCount++;
    }
  }
  const r = object(a.reconciliation, "Receipt reconciliation");
  fields(
    r,
    [
      "eligiblePrimaryNetSalesCents",
      "groupNetSalesCents",
      "orphanNetSalesCents",
      "orphanRowCount",
      "foodBeverageNetSalesCents",
      "groupFoodNetSalesCents",
      "excludedGroupNetSalesCents",
      "rootGroupCount",
      "choiceCount",
    ],
    "Receipt reconciliation",
  );
  for (const k of [
    "eligiblePrimaryNetSalesCents",
    "groupNetSalesCents",
    "orphanNetSalesCents",
    "foodBeverageNetSalesCents",
    "groupFoodNetSalesCents",
    "excludedGroupNetSalesCents",
  ])
    cents(r[k], k);
  count(r.orphanRowCount, "orphan row count");
  count(r.rootGroupCount, "root group count");
  count(r.choiceCount, "choice count");
  if (
    r.rootGroupCount !== a.groups.length ||
    r.choiceCount !== choiceCount ||
    total !== BigInt(String(r.groupNetSalesCents)) ||
    nonfood !== BigInt(String(r.excludedGroupNetSalesCents)) ||
    total - nonfood !== BigInt(String(r.groupFoodNetSalesCents)) ||
    total + BigInt(String(r.orphanNetSalesCents)) !==
      BigInt(String(r.eligiblePrimaryNetSalesCents)) ||
    total - nonfood + BigInt(String(r.orphanNetSalesCents)) !==
      BigInt(String(r.foodBeverageNetSalesCents))
  )
    throw new Error("Receipt population does not reconcile");
  return a as unknown as PosReceiptsArtifact;
}

async function fileSha(filename: string) {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(filename)) h.update(chunk);
  return h.digest("hex");
}
export async function inspectPosReceiptsFile(
  filename: string,
  options: { sourceRoot: string },
): Promise<InspectedPosReceipts> {
  const bytes = await readFile(filename),
    artifact = validatePosReceipts(JSON.parse(bytes.toString("utf8"))),
    root = await realpath(options.sourceRoot);
  for (const source of artifact.sourceFiles) {
    const target = await realpath(path.resolve(root, source.filename));
    if (target !== root && !target.startsWith(root + path.sep))
      throw new Error("Receipt source escapes source root");
    if ((await fileSha(target)) !== source.sha256)
      throw new Error(`Receipt source hash changed: ${source.filename}`);
  }
  return {
    artifact,
    artifactSha256: sha(bytes),
    contentSha256: sha(canonicalJson(posReceiptsContent(artifact))),
    sourcesVerified: true,
  };
}

type CatalogIdentity = {
  id: string;
  pos_id: string;
  name: string;
  role: PosRole;
  context_key: string;
  parent_pos_id: string | null;
  observed_from: string | null;
  observed_through: string | null;
  observation_evidence: { observedNames?: Record<string, unknown> };
};
/** One staging transaction. Receipt facts are immutable; mapping decisions are not copied. */
export async function importPosReceipts(
  pool: Pick<Pool, "connect">,
  inspected: InspectedPosReceipts,
  options: { apply: boolean; environment?: NodeJS.ProcessEnv },
) {
  const a = validatePosReceipts(inspected.artifact),
    content = sha(canonicalJson(posReceiptsContent(a)));
  if (
    inspected.sourcesVerified !== true ||
    content !== inspected.contentSha256 ||
    !/^[0-9a-f]{64}$/.test(inspected.artifactSha256)
  )
    throw new Error("Receipt artifact/source integrity mismatch");
  if (options.apply)
    assertCatalogImportEnvironment(options.environment ?? process.env);
  const importId = posReceiptImportId(a),
    client = await pool.connect();
  try {
    await client.query(options.apply ? "BEGIN READ WRITE" : "BEGIN READ ONLY");
    if (options.apply)
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        `recipe_catalog:receipts:${a.brandKey}:${a.sourceSystem}:${a.storeId}`,
      ]);
    const parent = await client.query<{
      id: string;
      content_sha256: string;
      status: string;
    }>(
      `SELECT id,content_sha256,status FROM recipe_catalog.pos_catalog_imports WHERE id=$1 AND brand_key=$2 AND source_system=$3 AND store_id=$4 AND source_version=$5${options.apply ? " FOR SHARE" : ""}`,
      [
        a.posCatalogImportId,
        a.brandKey,
        a.sourceSystem,
        a.storeId,
        a.sourceVersion,
      ],
    );
    if (
      parent.rows.length !== 1 ||
      parent.rows[0]!.status !== "active" ||
      parent.rows[0]!.content_sha256 !== a.catalogSha256
    )
      throw new Error(
        "Receipt parent catalog scope/hash is missing, inactive or changed",
      );
    const previous = await client.query<{
      id: string;
      content_sha256: string;
      status: string;
      group_count: number;
      choice_count: number;
      actual_groups: string;
      actual_choices: string;
    }>(
      `SELECT i.id,i.content_sha256,i.status,i.group_count,i.choice_count,
      (SELECT count(*) FROM recipe_catalog.pos_receipt_groups g WHERE g.brand_key=i.brand_key AND g.import_id=i.id) AS actual_groups,
      (SELECT count(*) FROM recipe_catalog.pos_receipt_choices c WHERE c.brand_key=i.brand_key AND c.import_id=i.id) AS actual_choices
      FROM recipe_catalog.pos_receipt_imports i WHERE i.brand_key=$1 AND i.source_system=$2 AND i.store_id=$3 AND i.receipt_version=$4`,
      [a.brandKey, a.sourceSystem, a.storeId, a.receiptVersion],
    );
    const old = previous.rows[0];
    if (old) {
      if (
        old.content_sha256 !== content ||
        old.status !== "active" ||
        old.group_count !== a.groups.length ||
        old.choice_count !== a.reconciliation.choiceCount ||
        Number(old.actual_groups) !== old.group_count ||
        Number(old.actual_choices) !== old.choice_count
      )
        throw new Error(
          "Changed, superseded or incomplete receipt version cannot be reused",
        );
      await client.query("COMMIT");
      return {
        mode: options.apply ? "applied" : "dry_run",
        importId,
        unchanged: true,
        groups: a.groups.length,
        choices: a.reconciliation.choiceCount,
        contentSha256: content,
      };
    }
    const catalog = await client.query<CatalogIdentity>(
      `SELECT id,pos_id,name,role,context_key,parent_pos_id,to_char(observed_from,'YYYY-MM-DD') AS observed_from,to_char(observed_through,'YYYY-MM-DD') AS observed_through,observation_evidence FROM recipe_catalog.pos_catalog_items WHERE brand_key=$1 AND import_id=$2`,
      [a.brandKey, a.posCatalogImportId],
    );
    const identities = new Map(
      catalog.rows.map((item) => [
        posItemKey({
          posId: item.pos_id,
          role: item.role,
          contextKey: item.context_key,
        }),
        item,
      ]),
    );
    const resolve = (
      record: {
        posId: string;
        role: PosRole;
        contextKey: string;
        name: string;
      },
      day: string,
      parentId: string | null,
    ) => {
      const item = identities.get(posItemKey(record)),
        names = Object.keys(item?.observation_evidence.observedNames ?? {});
      if (
        !item ||
        item.parent_pos_id !== parentId ||
        !item.observed_from ||
        !item.observed_through ||
        day < item.observed_from ||
        day > item.observed_through ||
        !names.some(
          (name) => normalizedPosName(name) === normalizedPosName(record.name),
        )
      )
        throw new Error(
          `Receipt identity/date has no matching catalog evidence: ${posItemKey(record)}`,
        );
      return item.id;
    };
    const groups: Record<string, unknown>[] = [],
      choices: Record<string, unknown>[] = [];
    for (const g of a.groups) {
      const id = catalogId(
          a.brandKey,
          "pos_receipt_group",
          importId,
          g.checkId,
          g.rootJournal,
        ),
        itemId = resolve(g, g.businessDate, null);
      groups.push({
        id,
        catalog_item_id: itemId,
        business_date: g.businessDate,
        check_id: g.checkId,
        root_journal: g.rootJournal,
        root_pos_id: g.posId,
        root_name: g.name,
        root_role: g.role,
        root_context_key: g.contextKey,
        signed_quantity: g.signedQuantity,
        net_sales_cents: g.netSalesCents,
        source_line_key: g.sourceLineKey,
        ignored_context_rows: g.ignoredContextRows,
      });
      for (const c of g.choices)
        choices.push({
          id: catalogId(
            a.brandKey,
            "pos_receipt_choice",
            importId,
            g.checkId,
            c.journal,
          ),
          group_id: id,
          catalog_item_id: resolve(c, g.businessDate, g.posId),
          business_date: g.businessDate,
          check_id: g.checkId,
          journal: c.journal,
          parent_journal: c.parentJournal,
          pos_id: c.posId,
          name: c.name,
          role: c.role,
          context_key: c.contextKey,
          signed_quantity: c.signedQuantity,
          source_line_key: c.sourceLineKey,
        });
    }
    if (options.apply) {
      await client.query(
        "UPDATE recipe_catalog.pos_receipt_imports SET status='superseded' WHERE brand_key=$1 AND source_system=$2 AND store_id=$3 AND status='active'",
        [a.brandKey, a.sourceSystem, a.storeId],
      );
      await client.query(
        `INSERT INTO recipe_catalog.pos_receipt_imports (id,brand_key,source_system,store_id,store_name,source_version,receipt_version,pos_catalog_import_id,catalog_sha256,content_sha256,source_files,date_start,date_end,partial_dates,reconciliation,nonfood_exclusions,group_count,choice_count,status)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14::date[],$15::jsonb,$16::jsonb,$17,$18,'active')`,
        [
          importId,
          a.brandKey,
          a.sourceSystem,
          a.storeId,
          a.storeName,
          a.sourceVersion,
          a.receiptVersion,
          a.posCatalogImportId,
          a.catalogSha256,
          content,
          JSON.stringify(a.sourceFiles),
          a.dateStart,
          a.dateEnd,
          a.partialDates,
          JSON.stringify(a.reconciliation),
          JSON.stringify(a.nonfoodExclusions),
          groups.length,
          choices.length,
        ],
      );
      const insert = async (
        rows: Record<string, unknown>[],
        table: string,
        columns: string,
        definition: string,
      ) => {
        for (let i = 0; i < rows.length; i += 2500)
          await client.query(
            `INSERT INTO recipe_catalog.${table} (brand_key,import_id,pos_catalog_import_id,${columns}) SELECT $1,$2,$3,${columns} FROM jsonb_to_recordset($4::jsonb) AS x(${definition})`,
            [
              a.brandKey,
              importId,
              a.posCatalogImportId,
              JSON.stringify(rows.slice(i, i + 2500)),
            ],
          );
      };
      await insert(
        groups,
        "pos_receipt_groups",
        "id,catalog_item_id,business_date,check_id,root_journal,root_pos_id,root_name,root_role,root_context_key,signed_quantity,net_sales_cents,source_line_key,ignored_context_rows",
        "id uuid,catalog_item_id uuid,business_date date,check_id text,root_journal text,root_pos_id text,root_name text,root_role text,root_context_key text,signed_quantity numeric,net_sales_cents bigint,source_line_key text,ignored_context_rows integer",
      );
      await insert(
        choices,
        "pos_receipt_choices",
        "id,group_id,catalog_item_id,business_date,check_id,journal,parent_journal,pos_id,name,role,context_key,signed_quantity,source_line_key",
        "id uuid,group_id uuid,catalog_item_id uuid,business_date date,check_id text,journal text,parent_journal text,pos_id text,name text,role text,context_key text,signed_quantity numeric,source_line_key text",
      );
    }
    await client.query("COMMIT");
    return {
      mode: options.apply ? "applied" : "dry_run",
      importId,
      unchanged: false,
      groups: groups.length,
      choices: choices.length,
      contentSha256: content,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
