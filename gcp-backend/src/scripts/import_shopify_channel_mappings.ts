/** Import account/customer mappings only. Never imports invoice amounts or order overrides. */
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import ExcelJS from "exceljs";
import { pool } from "../config/db";
import { SHOP_DOMAIN } from "../services/dbacSales/filters";
import type { Channel } from "../services/shopifyChannels/classifier";
export function predominant(counts: Map<Channel, number>): Channel {
  const entries = [...counts].sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  );
  return !entries.length ||
    (entries.length > 1 && entries[0][1] === entries[1][1])
    ? "unclassified"
    : entries[0][0];
}
function value(cell: ExcelJS.Cell) {
  const v = cell.value;
  return v &&
    typeof v === "object" &&
    ("formula" in v || "sharedFormula" in v || "result" in v)
    ? ((v as { result?: unknown }).result ?? "")
    : v;
}
export async function importMappings(path: string, apply = false) {
  if (apply && process.env.APP_ENV !== "staging")
    throw new Error("Apply is restricted to APP_ENV=staging.");
  const bytes = await readFile(path);
  const hash = createHash("sha256").update(bytes).digest("hex");
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes as never);
  const sheet = wb.getWorksheet("Orders");
  if (!sheet) throw new Error("Workbook is missing Orders sheet.");
  const rows: { name: string; order: string; channel: Channel }[] = [];
  const channelNames: Record<string, Channel> = {
    Wholesale: "wholesale",
    CPG: "cpg",
    "FH Roasted": "fh_roasted",
  };
  sheet.eachRow((r, n) => {
    if (n <= 1) return;
    const name = String(value(r.getCell("L")) ?? "").trim(),
      order = String(value(r.getCell("D")) ?? "")
        .trim()
        .replace(/^#/, "");
    const channel = channelNames[String(value(r.getCell("M")) ?? "").trim()];
    if (!name && !order && !value(r.getCell("M"))) return;
    if (!name || !/^\d+$/.test(order) || !channel)
      throw new Error(
        `Invalid account mapping at Orders row ${n}. Correct it before importing.`,
      );
    rows.push({ name, order, channel });
  });
  if (!rows.length) throw new Error("No account mappings found in workbook.");
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.order))
      throw new Error(
        `Duplicate reference order ${row.order}; resolve it before importing.`,
      );
    seen.add(row.order);
  }
  const c = await pool.connect();
  try {
    await c.query(apply ? "BEGIN" : "BEGIN READ ONLY");
    await c.query("SET LOCAL statement_timeout='30s'");
    if (apply)
      await c.query(
        "SELECT revision FROM app_shopify_channels.revisions WHERE shop_domain=$1 FOR UPDATE",
        [SHOP_DOMAIN],
      );
    const found = await c.query(
      "SELECT ltrim(payload->>'name','#') AS number,entity_id,customer_id FROM shopify_identity.order_contacts WHERE shop_domain=$1 AND ltrim(payload->>'name','#')=ANY($2::text[])",
      [SHOP_DOMAIN, rows.map((r) => r.order)],
    );
    const customers = new Map<string, Set<string>>();
    const orderIds = new Map<string, Set<string>>();
    for (const r of found.rows) {
      const orders = orderIds.get(r.number) ?? new Set<string>();
      orders.add(r.entity_id);
      orderIds.set(r.number, orders);
      if (r.customer_id) {
        const s = customers.get(r.number) ?? new Set();
        s.add(r.customer_id);
        customers.set(r.number, s);
      }
    }
    const byAccount = new Map<string, Map<Channel, number>>(),
      byCustomer = new Map<
        string,
        { accounts: Set<string>; channels: Map<Channel, number> }
      >();
    let unmatched = 0;
    for (const r of rows) {
      const ids = customers.get(r.order);
      if (ids?.size !== 1 || orderIds.get(r.order)?.size !== 1) {
        unmatched++;
        continue;
      }
      const id = [...ids][0];
      const a = byAccount.get(r.name) ?? new Map();
      a.set(r.channel, (a.get(r.channel) ?? 0) + 1);
      byAccount.set(r.name, a);
      const customer = byCustomer.get(id) ?? {
        accounts: new Set(),
        channels: new Map(),
      };
      customer.accounts.add(r.name);
      customer.channels.set(
        r.channel,
        (customer.channels.get(r.channel) ?? 0) + 1,
      );
      byCustomer.set(id, customer);
    }
    if (apply && unmatched)
      throw new Error(
        `${unmatched} reference orders lack a unique captured customer; repair before applying.`,
      );
    let insertedAccounts = 0,
      insertedCustomers = 0;
    const accountIds = new Map<string, string>();
    const accountChannels = new Map<string, Channel>();
    const existing = await c.query(
      "SELECT id,name,channel FROM app_shopify_channels.accounts WHERE shop_domain=$1",
      [SHOP_DOMAIN],
    );
    for (const a of existing.rows) {
      accountIds.set(a.name, a.id);
      accountChannels.set(a.name, a.channel);
    }
    const oldLinks = await c.query(
      "SELECT customer_id FROM app_shopify_channels.customer_links WHERE shop_domain=$1",
      [SHOP_DOMAIN],
    );
    const linked = new Set(oldLinks.rows.map((l) => l.customer_id));
    for (const [name, counts] of byAccount) {
      if (accountIds.has(name)) continue;
      const id = randomUUID();
      accountIds.set(name, id);
      accountChannels.set(name, predominant(counts));
      insertedAccounts++;
      if (apply)
        await c.query(
          `INSERT INTO app_shopify_channels.accounts(shop_domain,id,name,channel,require_review,source) VALUES($1,$2,$3,$4,$5,$6)`,
          [
            SHOP_DOMAIN,
            id,
            name,
            predominant(counts),
            [...byCustomer.values()].some(
              (c) => c.accounts.has(name) && c.channels.size > 1,
            ),
            `workbook:${hash}`,
          ],
        );
    }
    const ambiguous: string[] = [];
    for (const [customerId, info] of byCustomer) {
      if (info.accounts.size !== 1) {
        ambiguous.push(customerId);
        continue;
      }
      if (linked.has(customerId)) continue;
      insertedCustomers++;
      if (apply)
        await c.query(
          `INSERT INTO app_shopify_channels.customer_links(shop_domain,customer_id,account_id,channel,require_review,source) VALUES($1,$2,$3,$4,$5,$6)`,
          [
            SHOP_DOMAIN,
            customerId,
            accountIds.get([...info.accounts][0]),
            predominant(info.channels) ===
            accountChannels.get([...info.accounts][0])
              ? null
              : predominant(info.channels),
            info.channels.size > 1,
            `workbook:${hash}`,
          ],
        );
    }
    const summary = {
      referenceOrders: rows.length,
      accounts: byAccount.size,
      customerIds: byCustomer.size,
      unmatchedOrders: unmatched,
      ambiguousCustomers: ambiguous.length,
      mixedChannelCustomers: [...byCustomer.values()].filter(
        (c) => c.channels.size > 1,
      ).length,
      newAccounts: insertedAccounts,
      newCustomerLinks: insertedCustomers,
      applied: apply,
    };
    if (apply && (insertedAccounts || insertedCustomers)) {
      const revision = await c.query(
        "UPDATE app_shopify_channels.revisions SET revision=revision+1 WHERE shop_domain=$1 RETURNING revision",
        [SHOP_DOMAIN],
      );
      await c.query(
        "INSERT INTO app_shopify_channels.audit(shop_domain,revision,actor,action,reason,after_value) VALUES($1,$2,$3,$4,$5,$6)",
        [
          SHOP_DOMAIN,
          revision.rows[0].revision,
          "workbook-import",
          "seed",
          "Initial account mappings from approved workbook; existing assignments preserved.",
          JSON.stringify({ hash, ...summary }),
        ],
      );
    }
    await c.query("COMMIT");
    return summary;
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}
if (require.main === module) {
  const args = process.argv.slice(2);
  const p = args.indexOf("--source");
  if (p < 0 || !args[p + 1]) {
    console.error(
      "Usage: APP_ENV=staging tsx src/scripts/import_shopify_channel_mappings.ts --source workbook.xlsx [--apply]",
    );
    process.exitCode = 1;
    void pool.end();
  } else
    importMappings(args[p + 1], args.includes("--apply"))
      .then((r) => console.log(JSON.stringify(r, null, 2)))
      .catch((e) => {
        console.error(e.code || e.message);
        process.exitCode = 1;
      })
      .finally(() => pool.end());
}
