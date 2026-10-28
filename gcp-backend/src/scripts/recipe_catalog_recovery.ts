import { createHash } from "node:crypto";
import { once } from "node:events";
import { createReadStream, createWriteStream } from "node:fs";
import {
  chmod,
  copyFile,
  mkdir,
  readFile,
  readdir,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { finished } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";
import { Client, type PoolClient } from "pg";

const schema = "recipe_catalog";
const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;
type Table = {
  name: string;
  columns: string[];
  primaryKey: string[];
  count: number;
  file: string;
  sha256: string;
  compressedSha256: string;
  bytes: number;
  compressedBytes: number;
};
export type RecoveryManifest = {
  format: "recipe-catalog-jsonl-v1";
  createdAt: string;
  serverVersion: string;
  transactionSnapshot: string;
  schema: string;
  tables: Table[];
  migrations: { file: string; sha256: string }[];
  auxiliary: { file: string; sha256: string }[];
  restoreOrder: string[];
  totalRows: number;
  totalCompressedBytes: number;
  exclusions: string[];
};
type Queryable = {
  query(
    sql: string,
    values?: unknown[],
  ): Promise<{ rows: Record<string, unknown>[] }>;
};
type Manifest = RecoveryManifest;

async function secureDirectory(directory: string) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700);
}
async function saveJson(file: string, value: unknown) {
  await writeFile(file, JSON.stringify(value, null, 2) + "\n", {
    mode: 0o600,
    flag: "wx",
  });
}
async function hashFile(file: string) {
  const hash = createHash("sha256");
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  return hash.digest("hex");
}
async function exportTable(
  client: PoolClient,
  directory: string,
  name: string,
  columns: string[],
  primaryKey: string[],
): Promise<Table> {
  const file = `tables/${name}.jsonl.gz`;
  const output = createWriteStream(path.join(directory, file), {
    mode: 0o600,
    flags: "wx",
  });
  const gzip = createGzip({ level: 9 });
  gzip.pipe(output);
  const hash = createHash("sha256");
  let count = 0,
    bytes = 0;
  const order = primaryKey.length
    ? primaryKey.map(quote).join(",")
    : 'to_jsonb(source)::text COLLATE "C"';
  await client.query(
    `DECLARE recovery_rows NO SCROLL CURSOR FOR SELECT to_jsonb(source)::text AS json FROM ${quote(schema)}.${quote(name)} source ORDER BY ${order}`,
  );
  try {
    for (;;) {
      const result = await client.query<{ json: string }>(
        "FETCH FORWARD 2000 FROM recovery_rows",
      );
      if (!result.rows.length) break;
      for (const row of result.rows) {
        const line = row.json + "\n";
        hash.update(line);
        bytes += Buffer.byteLength(line);
        count++;
        if (!gzip.write(line)) await once(gzip, "drain");
      }
    }
  } finally {
    await client.query("CLOSE recovery_rows");
  }
  gzip.end();
  await finished(output);
  return {
    name,
    columns,
    primaryKey,
    count,
    file,
    sha256: hash.digest("hex"),
    compressedSha256: await hashFile(path.join(directory, file)),
    bytes,
    compressedBytes: (await stat(path.join(directory, file))).size,
  };
}

/** Complete repeatable-read snapshot. No public auth rows or connection settings are exported. */
export async function exportRecovery(
  directory: string,
  decisionsDirectory?: string,
) {
  if (process.env.APP_ENV !== "staging")
    throw new Error("Export requires explicit APP_ENV=staging");
  const { pool } = await import("../config/db");
  await secureDirectory(directory);
  await secureDirectory(path.join(directory, "tables"));
  await secureDirectory(path.join(directory, "migrations"));
  const client = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await client.query("SET LOCAL TIME ZONE 'UTC'");
    await client.query("SET LOCAL DateStyle = 'ISO, YMD'");
    const info = (
      await client.query(
        "SELECT current_setting('server_version') AS version, txid_current_snapshot()::text AS snapshot",
      )
    ).rows[0];
    const tableNames = (
      await client.query<{ name: string }>(
        "SELECT tablename AS name FROM pg_tables WHERE schemaname=$1 ORDER BY tablename",
        [schema],
      )
    ).rows.map((row) => row.name);
    if (!tableNames.length)
      throw new Error("Recipe catalog schema has no tables");
    const metadata = (
      await client.query(
        `SELECT c.relname AS table_name,a.attname AS column_name,format_type(a.atttypid,a.atttypmod) AS type,a.attnotnull AS not_null,pg_get_expr(d.adbin,d.adrelid) AS default_expression,col_description(c.oid,a.attnum) AS comment FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum WHERE n.nspname=$1 AND c.relkind='r' AND a.attnum>0 AND NOT a.attisdropped ORDER BY c.relname,a.attnum`,
        [schema],
      )
    ).rows;
    const constraints = (
      await client.query(
        `SELECT c.relname AS table_name,k.conname,k.contype,pg_get_constraintdef(k.oid,true) AS definition,fn.nspname AS foreign_schema,fc.relname AS foreign_table FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace LEFT JOIN pg_class fc ON fc.oid=k.confrelid LEFT JOIN pg_namespace fn ON fn.oid=fc.relnamespace WHERE n.nspname=$1 ORDER BY c.relname,k.conname`,
        [schema],
      )
    ).rows;
    const primaryKeys = (
      await client.query(
        `SELECT c.relname AS table_name,array_agg(a.attname::text ORDER BY key.ordinality) AS columns FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace CROSS JOIN LATERAL unnest(k.conkey) WITH ORDINALITY key(attnum,ordinality) JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum=key.attnum WHERE n.nspname=$1 AND k.contype='p' GROUP BY c.relname`,
        [schema],
      )
    ).rows;
    const indexes = (
      await client.query(
        "SELECT tablename,indexname,indexdef FROM pg_indexes WHERE schemaname=$1 ORDER BY tablename,indexname",
        [schema],
      )
    ).rows;
    const functions = (
      await client.query(
        "SELECT p.proname,pg_get_functiondef(p.oid) AS definition FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=$1 ORDER BY p.proname",
        [schema],
      )
    ).rows;
    const triggers = (
      await client.query(
        "SELECT c.relname AS table_name,t.tgname,pg_get_triggerdef(t.oid,true) AS definition FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND NOT t.tgisinternal ORDER BY c.relname,t.tgname",
        [schema],
      )
    ).rows;
    const sequences = (
      await client.query(
        "SELECT sequencename,start_value,min_value,max_value,increment_by,cycle,cache_size,last_value FROM pg_sequences WHERE schemaname=$1 ORDER BY sequencename",
        [schema],
      )
    ).rows;
    const actors = (
      await client.query(
        `SELECT DISTINCT account.id::text AS source_user_id,account.email,account.role,account.is_active,account.franchisee_id::text FROM public.users account WHERE account.id IN (SELECT user_id FROM recipe_catalog.access_grants UNION SELECT granted_by FROM recipe_catalog.access_grants UNION SELECT reviewed_by FROM recipe_catalog.product_match_reviews UNION SELECT reviewed_by FROM recipe_catalog.product_match_review_history UNION SELECT reviewed_by FROM recipe_catalog.pos_recipe_mappings UNION SELECT reviewed_by FROM recipe_catalog.pos_recipe_mapping_history) ORDER BY source_user_id`,
      )
    ).rows;
    const brands = (
      await client.query(
        `SELECT brand_key FROM public.brands WHERE brand_key IN (SELECT brand_key FROM recipe_catalog.imports UNION SELECT brand_key FROM recipe_catalog.access_grants) ORDER BY brand_key`,
      )
    ).rows;
    const restoreOrder: string[] = [];
    while (restoreOrder.length < tableNames.length) {
      const next = tableNames.find(
        (name) =>
          !restoreOrder.includes(name) &&
          constraints
            .filter(
              (c) =>
                c.table_name === name &&
                c.contype === "f" &&
                c.foreign_schema === schema &&
                c.foreign_table !== name,
            )
            .every((c) => restoreOrder.includes(c.foreign_table)),
      );
      if (!next)
        throw new Error(
          "Cyclic table foreign keys require a revised restore strategy",
        );
      restoreOrder.push(next);
    }
    const auxiliary: Manifest["auxiliary"] = [];
    for (const [file, data] of Object.entries({
      "schema-metadata.json": {
        columns: metadata,
        constraints,
        indexes,
        functions,
        triggers,
        sequences,
      },
      "actors.json": actors,
      "brands.json": brands,
    })) {
      await saveJson(path.join(directory, file), data);
      auxiliary.push({
        file,
        sha256: await hashFile(path.join(directory, file)),
      });
    }
    const migrations: Manifest["migrations"] = [];
    const migrationsRoot = path.resolve(__dirname, "../migrations");
    for (const name of (await readdir(migrationsRoot))
      .filter((name) => /^00(?:5[7-9]|6[0-4])_.*\.sql$/.test(name))
      .sort()) {
      const file = `migrations/${name}`;
      await copyFile(
        path.join(migrationsRoot, name),
        path.join(directory, file),
      );
      await chmod(path.join(directory, file), 0o600);
      migrations.push({
        file,
        sha256: await hashFile(path.join(directory, file)),
      });
    }
    if (migrations.length !== 8)
      throw new Error("Expected all eight catalog migrations 0057–0064");
    const tables: Table[] = [];
    for (const name of tableNames) {
      const table = await exportTable(
        client,
        directory,
        name,
        metadata
          .filter((column) => column.table_name === name)
          .map((column) => column.column_name),
        primaryKeys.find((key) => key.table_name === name)?.columns ?? [],
      );
      tables.push(table);
      console.log(
        `${name}: ${table.count} rows, ${table.compressedBytes} compressed bytes`,
      );
    }
    await client.query("COMMIT");
    const manifest: Manifest = {
      format: "recipe-catalog-jsonl-v1",
      createdAt: new Date().toISOString(),
      serverVersion: info.version,
      transactionSnapshot: info.snapshot,
      schema,
      tables,
      migrations,
      auxiliary,
      restoreOrder,
      totalRows: tables.reduce((sum, table) => sum + table.count, 0),
      totalCompressedBytes: tables.reduce(
        (sum, table) => sum + table.compressedBytes,
        0,
      ),
      exclusions: [
        "public.users passwords/hashes/tokens and other auth rows",
        "database connection settings and credentials",
        "unrelated public schemas and unrelated business data",
        "original external source files; imported snapshots/raw rows ARE included",
      ],
    };
    await saveJson(path.join(directory, "manifest.json"), manifest);
    await writeFile(
      path.join(directory, "manifest.sha256"),
      `${await hashFile(path.join(directory, "manifest.json"))}  manifest.json\n`,
      { mode: 0o600, flag: "wx" },
    );
    if (decisionsDirectory) {
      await mkdir(decisionsDirectory, { recursive: true });
      await copyFile(
        path.join(directory, "manifest.json"),
        path.join(decisionsDirectory, "manifest.json"),
      );
      for (const name of [
        "product_match_reviews",
        "product_match_review_history",
        "pos_recipe_mappings",
        "pos_recipe_mapping_history",
        "access_grants",
      ]) {
        const table = tables.find((table) => table.name === name)!;
        if (table.bytes > 5 * 1024 * 1024)
          throw new Error(`Decision export too large for Git: ${name}`);
        const output = createWriteStream(
          path.join(decisionsDirectory, `${name}.jsonl`),
          { flags: "wx", mode: 0o600 },
        );
        for await (const line of jsonLines(path.join(directory, table.file)))
          if (!output.write(line + "\n")) await once(output, "drain");
        output.end();
        await finished(output);
      }
      await copyFile(
        path.join(directory, "actors.json"),
        path.join(decisionsDirectory, "actors.json"),
      );
    }
    return manifest;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

async function* jsonLines(file: string) {
  const source = createReadStream(file).pipe(createGunzip());
  const lines = createInterface({ input: source, crlfDelay: Infinity });
  for await (const line of lines) if (line) yield line;
}
export async function verifyRecovery(directory: string): Promise<Manifest> {
  const manifest = JSON.parse(
    await readFile(path.join(directory, "manifest.json"), "utf8"),
  ) as Manifest;
  if (
    manifest.format !== "recipe-catalog-jsonl-v1" ||
    manifest.schema !== schema
  )
    throw new Error("Unsupported recovery format");
  const manifestHash = (
    await readFile(path.join(directory, "manifest.sha256"), "utf8")
  ).split(/\s+/)[0];
  if (manifestHash !== (await hashFile(path.join(directory, "manifest.json"))))
    throw new Error("Manifest checksum mismatch");
  for (const file of [...manifest.migrations, ...manifest.auxiliary])
    if ((await hashFile(path.join(directory, file.file))) !== file.sha256)
      throw new Error(`Checksum mismatch: ${file.file}`);
  for (const table of manifest.tables) {
    if (
      (await hashFile(path.join(directory, table.file))) !==
      table.compressedSha256
    )
      throw new Error(`Compressed checksum mismatch: ${table.name}`);
    const hash = createHash("sha256");
    let count = 0,
      bytes = 0;
    for await (const line of jsonLines(path.join(directory, table.file))) {
      JSON.parse(line);
      hash.update(line + "\n");
      bytes += Buffer.byteLength(line + "\n");
      count++;
    }
    if (
      count !== table.count ||
      bytes !== table.bytes ||
      hash.digest("hex") !== table.sha256
    )
      throw new Error(`Row checksum/count mismatch: ${table.name}`);
  }
  return manifest;
}

/** Restores only into a fresh target with public brands/users already mapped. */
export async function restoreRecovery(
  directory: string,
  target: Queryable,
  exec: (sql: string) => Promise<unknown>,
) {
  const manifest = await verifyRecovery(directory);
  if (
    (
      await target.query("SELECT 1 FROM pg_namespace WHERE nspname=$1", [
        schema,
      ])
    ).rows.length
  )
    throw new Error("Restore refuses an existing recipe_catalog schema");
  const actors = JSON.parse(
    await readFile(path.join(directory, "actors.json"), "utf8"),
  ) as { source_user_id: string; email: string }[];
  for (const actor of actors) {
    const match = (
      await target.query("SELECT email FROM public.users WHERE id=$1", [
        actor.source_user_id,
      ])
    ).rows[0];
    if (match?.email !== actor.email)
      throw new Error(
        `Actor ID/email mapping is missing or differs for source user ${actor.source_user_id}; provision disabled identities with no usable passwords or create an explicit reviewed mapping first`,
      );
  }
  for (const migration of manifest.migrations)
    await exec(await readFile(path.join(directory, migration.file), "utf8"));
  await exec("BEGIN");
  try {
    await exec("SET LOCAL TIME ZONE 'UTC'; SET LOCAL DateStyle = 'ISO, YMD'");
    for (const name of manifest.restoreOrder) {
      const table = manifest.tables.find((table) => table.name === name)!;
      let batch: string[] = [];
      const flush = async () => {
        if (!batch.length) return;
        await target.query(
          `INSERT INTO ${quote(schema)}.${quote(name)} (${table.columns.map(quote).join(",")}) SELECT ${table.columns.map(quote).join(",")} FROM jsonb_populate_recordset(NULL::${quote(schema)}.${quote(name)},$1::jsonb)`,
          [`[${batch.join(",")}]`],
        );
        batch = [];
      };
      for await (const line of jsonLines(path.join(directory, table.file))) {
        batch.push(line);
        if (batch.length >= 250) await flush();
      }
      await flush();
      const count = (
        await target.query(
          `SELECT count(*)::text AS count FROM ${quote(schema)}.${quote(name)}`,
        )
      ).rows[0]?.count;
      if (String(count) !== String(table.count))
        throw new Error(`Restored count mismatch: ${name}`);
    }
    const metadata = JSON.parse(
      await readFile(path.join(directory, "schema-metadata.json"), "utf8"),
    );
    for (const sequence of metadata.sequences)
      if (sequence.last_value !== null)
        await target.query("SELECT setval($1::regclass,$2::bigint,true)", [
          `${schema}.${sequence.sequencename}`,
          String(sequence.last_value),
        ]);
    await exec("COMMIT");
  } catch (error) {
    await exec("ROLLBACK");
    throw error;
  }
  return manifest;
}

/** Compare every restored row, in primary-key order, with its lossless source hash. */
export async function verifyRestoredRecovery(
  directory: string,
  target: Queryable,
  exec: (sql: string) => Promise<unknown>,
) {
  const manifest = await verifyRecovery(directory);
  await exec("BEGIN READ ONLY");
  try {
    await exec("SET LOCAL TIME ZONE 'UTC'; SET LOCAL DateStyle = 'ISO, YMD'");
    const results = [];
    for (const table of manifest.tables) {
      const order = table.primaryKey.length
        ? table.primaryKey.map(quote).join(",")
        : 'to_jsonb(source)::text COLLATE "C"';
      await target.query(
        `DECLARE restored_rows NO SCROLL CURSOR FOR SELECT to_jsonb(source)::text AS json FROM ${quote(schema)}.${quote(table.name)} source ORDER BY ${order}`,
      );
      const hash = createHash("sha256");
      let count = 0;
      try {
        for (;;) {
          const result = await target.query(
            "FETCH FORWARD 250 FROM restored_rows",
          );
          if (!result.rows.length) break;
          for (const row of result.rows) {
            hash.update(String(row.json) + "\n");
            count++;
          }
        }
      } finally {
        await target.query("CLOSE restored_rows");
      }
      const sha256 = hash.digest("hex");
      if (count !== table.count || sha256 !== table.sha256)
        throw new Error(`Restored row checksum mismatch: ${table.name}`);
      results.push({ name: table.name, count, sha256 });
    }
    await exec("COMMIT");
    return {
      verifiedAt: new Date().toISOString(),
      tables: results,
      totalRows: manifest.totalRows,
    };
  } catch (error) {
    await exec("ROLLBACK");
    throw error;
  }
}

export function assertLocalRecoveryConnectionString(
  connectionString: string,
): void {
  const url = new URL(connectionString);
  if (!["postgres:", "postgresql:"].includes(url.protocol))
    throw new Error("Local recovery requires a PostgreSQL connection URL");
  if (url.search)
    throw new Error("Local recovery URLs must not contain query parameters");
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    throw new Error(
      "Restore is restricted to localhost; never target staging or production",
    );
}

async function main() {
  const [command, directoryArg, decisionsArg] = process.argv.slice(2);
  if (
    !directoryArg ||
    !["export", "verify", "restore-local"].includes(command ?? "")
  )
    throw new Error(
      "Usage: recipe_catalog_recovery.ts export|verify|restore-local BACKUP_DIR [DECISIONS_DIR]",
    );
  const directory = path.resolve(directoryArg);
  if (command === "export")
    return exportRecovery(
      directory,
      decisionsArg ? path.resolve(decisionsArg) : undefined,
    );
  if (command === "verify") {
    const manifest = await verifyRecovery(directory);
    console.log(
      `Verified ${manifest.tables.length} tables, ${manifest.totalRows} rows`,
    );
    return;
  }
  const connectionString = process.env.RECIPE_RECOVERY_LOCAL_DATABASE_URL;
  if (!connectionString)
    throw new Error(
      "Set RECIPE_RECOVERY_LOCAL_DATABASE_URL for an empty, isolated local recovery database",
    );
  assertLocalRecoveryConnectionString(connectionString);
  const client = new Client({ connectionString });
  await client.connect();
  try {
    await restoreRecovery(directory, client, (sql) => client.query(sql));
    await verifyRestoredRecovery(directory, client, (sql) => client.query(sql));
    console.log(
      "Local restore completed; all row counts and source hashes match",
    );
  } finally {
    await client.end();
  }
}
if (require.main === module)
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : "Recovery failed");
    process.exitCode = 1;
  });
