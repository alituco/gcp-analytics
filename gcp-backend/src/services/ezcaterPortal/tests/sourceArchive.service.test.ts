import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import type { Pool } from "pg";
import { getPortalAccount } from "../config/accounts";
import {
  PORTAL_RECIPIENTS,
  type VerifiedRecipient,
} from "../config/recipientStoreMappings";
import {
  archiveSourceSnapshot as archiveSourceSnapshotImpl,
  isSourceArchiveEnabled,
  prepareSourceSnapshot as prepareSourceSnapshotImpl,
  safeUploadError,
  sourceArchiveConfig,
  SOURCE_FILES,
} from "../financials/sourceArchive.service";

const PAYMENT_ID = "17167301";
const SNAPSHOT_ID = "20260914T190000Z-abcdef12";
const RECIPIENT_ID = "264784";
const STORE_KEY = "3769";
const hex = (buffer: Buffer) =>
  createHash("sha256").update(buffer).digest("hex");

// These fixtures exercise archival, not the financial parser; tests below also
// exercise validator failure and the default financial validator explicitly.
function archiveSourceSnapshot(
  directory: string,
  options: Omit<
    Parameters<typeof archiveSourceSnapshotImpl>[1],
    "accountKey"
  > & { accountKey?: string },
) {
  return archiveSourceSnapshotImpl(directory, {
    accountKey: "rusty_taco",
    validate: async () => undefined,
    ...options,
  });
}

const prepareSourceSnapshot = (
  directory: string,
  paymentId: string,
  accountKey = "rusty_taco",
) => prepareSourceSnapshotImpl(directory, paymentId, accountKey);

async function scopedSnapshot(
  f: Awaited<ReturnType<typeof fixture>>,
  accountKey: string,
) {
  const directory = path.join(
    f.root,
    "accounts",
    accountKey,
    "payments",
    PAYMENT_ID,
    SNAPSHOT_ID,
  );
  await mkdir(directory, { recursive: true });
  for (const [filename, original] of f.buffers) {
    let bytes = original;
    if (filename === "manifest.json")
      bytes = Buffer.from(
        JSON.stringify({
          ...f.manifest,
          schemaVersion: 2,
          accountKey,
          portalAccountId: getPortalAccount(accountKey).expectedPortalAccountId,
        }),
      );
    if (filename === "orders.ndjson")
      bytes = Buffer.from(
        JSON.stringify({ ...f.order, schemaVersion: 2, accountKey }) + "\n",
      );
    await writeFile(path.join(directory, filename), bytes);
  }
  return directory;
}

type FileReceipt = {
  filename: string;
  key: string;
  sha256: string;
  size: number;
  uploaded?: boolean;
  etag?: string;
  versionId?: string;
};
type SnapshotRow = {
  account_key: string;
  id: string;
  payment_id: string;
  snapshot_id: string;
  brand_key: string;
  store_id: number | null;
  s3_bucket: string;
  s3_prefix: string;
  source_path: string;
  manifest_sha256: string;
  files: FileReceipt[];
  validation_status: string;
  upload_status: string;
  attempts: number;
  last_error: string | null;
  lease_token: string | null;
};

/** Durable receipts and lease ownership without a database or AWS connection. */
class FakeDatabase {
  snapshot: SnapshotRow | null = null;
  snapshots = new Map<string, SnapshotRow>();
  expectedBrandKey = "rusty_taco";
  expectedStoreKey = STORE_KEY;
  storeAvailable = true;
  denyLease = false;
  loseLeaseOnCheckpoint = false;
  expireLease = false;
  queries: { sql: string; params: unknown[] }[] = [];
  checkpoints = 0;
  pool = {
    query: (sql: string, params?: unknown[]) => this.query(sql, params),
  } as unknown as Pool;

  async query(sql: string, params: unknown[] = []) {
    const normalized = sql.replace(/\s+/g, " ").trim();
    this.queries.push({ sql: normalized, params: structuredClone(params) });
    if (normalized.startsWith("SELECT id FROM public.stores")) {
      assert.match(normalized, /brand_key=\$2/);
      assert.equal(params[1], this.expectedBrandKey);
      assert.equal(params[0], this.expectedStoreKey);
      return {
        rows: this.storeAvailable ? [{ id: 42 }] : [],
        rowCount: this.storeAvailable ? 1 : 0,
      };
    }
    if (
      normalized.startsWith(
        "INSERT INTO public.ezcater_portal_source_snapshots",
      )
    ) {
      const identity = `${params[11]}:${params[1]}:${params[2]}`;
      this.snapshot = this.snapshots.get(identity) ?? null;
      if (!this.snapshot) {
        this.snapshot = {
          account_key: String(params[11]),
          id: String(params[0]),
          payment_id: String(params[1]),
          snapshot_id: String(params[2]),
          brand_key: String(params[3]),
          store_id: params[4] as number | null,
          s3_bucket: String(params[5]),
          s3_prefix: String(params[6]),
          source_path: String(params[7]),
          manifest_sha256: String(params[8]),
          files: JSON.parse(String(params[9])) as FileReceipt[],
          validation_status: String(params[10]),
          upload_status: "pending",
          attempts: 0,
          last_error: null,
          lease_token: null,
        };
        this.snapshots.set(identity, this.snapshot);
      }
      return { rows: [], rowCount: 1 };
    }
    assert.ok(
      this.snapshot,
      "snapshot must be registered before state changes",
    );
    if (
      normalized.startsWith(
        "SELECT * FROM public.ezcater_portal_source_snapshots",
      )
    ) {
      assert.equal(params[0], this.snapshot.payment_id);
      assert.equal(params[1], this.snapshot.snapshot_id);
      assert.equal(params[2], this.snapshot.account_key);
      assert.match(normalized, /account_key=\$3/);
      // A database read returns detached JSON: failed receipts cannot persist by reference.
      return { rows: [structuredClone(this.snapshot)], rowCount: 1 };
    }
    assert.equal(params[0], this.snapshot.id);
    assert.equal(params.at(-1), this.snapshot.account_key);
    assert.match(normalized, /account_key=\$[34]/);
    if (normalized.includes("SET upload_status='uploading'")) {
      assert.match(normalized, /lease_expires_at<now\(\)/);
      if (
        this.denyLease ||
        this.snapshot.upload_status === "uploaded" ||
        (this.snapshot.upload_status === "uploading" && !this.expireLease)
      )
        return { rows: [], rowCount: 0 };
      this.snapshot.upload_status = "uploading";
      this.snapshot.attempts++;
      this.snapshot.last_error = null;
      this.snapshot.lease_token = String(params[1]);
      this.expireLease = false;
      return { rows: [{ id: this.snapshot.id }], rowCount: 1 };
    }
    if (normalized.includes("SET files=$3::jsonb")) {
      assert.match(normalized, /lease_token=\$2/);
      assert.match(normalized, /upload_status='uploading'/);
      if (this.loseLeaseOnCheckpoint) this.snapshot.lease_token = "new-owner";
      if (
        this.snapshot.lease_token !== params[1] ||
        this.snapshot.upload_status !== "uploading"
      )
        return { rows: [], rowCount: 0 };
      this.snapshot.files = JSON.parse(String(params[2])) as FileReceipt[];
      this.checkpoints++;
      return { rows: [], rowCount: 1 };
    }
    assert.match(normalized, /lease_token=\$2/);
    if (this.snapshot.lease_token !== params[1])
      return { rows: [], rowCount: 0 };
    if (normalized.includes("SET upload_status='uploaded'")) {
      this.snapshot.upload_status = "uploaded";
      this.snapshot.lease_token = null;
      this.snapshot.last_error = null;
      return { rows: [{ id: this.snapshot.id }], rowCount: 1 };
    }
    if (normalized.includes("SET upload_status='failed'")) {
      this.snapshot.upload_status = "failed";
      this.snapshot.lease_token = null;
      this.snapshot.last_error = String(params[2]);
      return { rows: [], rowCount: 1 };
    }
    throw new Error(`Unexpected test query: ${normalized}`);
  }
}

function environment(
  t: TestContext,
  values: Record<string, string | undefined>,
) {
  const previous = new Map<string, string | undefined>();
  for (const [name, value] of Object.entries(values)) {
    previous.set(name, process.env[name]);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  t.after(() => {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
}

async function fixture(t: TestContext) {
  const temporary = await mkdtemp(path.join(tmpdir(), "ezcater-source-tests-"));
  const root = path.join(temporary, "private");
  const directory = path.join(root, "payments", PAYMENT_ID, SNAPSHOT_ID);
  await mkdir(directory, { recursive: true });
  t.after(() => rm(temporary, { recursive: true, force: true }));
  environment(t, {
    APP_ENV: "staging",
    EZCATER_PORTAL_ENABLED: "true",
    EZCATER_PORTAL_STATE_DIR: root,
    EZCATER_FINANCIALS_UPLOAD_ENABLED: "true",
    EZCATER_FINANCIALS_UPLOADER_AWS_ACCESS_KEY_ID: "test-dedicated-access",
    EZCATER_FINANCIALS_UPLOADER_AWS_SECRET_ACCESS_KEY: "test-dedicated-secret",
    EZCATER_FINANCIALS_UPLOADER_S3_BUCKET: undefined,
    EZCATER_FINANCIALS_UPLOADER_AWS_REGION: undefined,
  });
  const order = {
    paymentId: PAYMENT_ID,
    order: { caterer: { id: RECIPIENT_ID, storeNumber: STORE_KEY } },
    financials: { "Store Number": `00${STORE_KEY}` },
  };
  const manifest = {
    schemaVersion: 1,
    paymentId: PAYMENT_ID,
    runId: SNAPSHOT_ID,
    status: "complete",
    reconciliationStatus: "matched",
  };
  const buffers = new Map<string, Buffer>([
    [
      "payment.json",
      Buffer.from(
        JSON.stringify({ id: PAYMENT_ID, recipientId: RECIPIENT_ID }),
      ),
    ],
    ["payment.xlsx", Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff])],
    ["workbook.json", Buffer.from(JSON.stringify({ sheets: ["Order Data"] }))],
    ["orders.ndjson", Buffer.from(`${JSON.stringify(order)}\n`)],
    ["reconciliation.json", Buffer.from(JSON.stringify({ status: "matched" }))],
    ["manifest.json", Buffer.from(JSON.stringify(manifest))],
  ]);
  await Promise.all(
    [...buffers].map(([name, buffer]) =>
      writeFile(path.join(directory, name), buffer),
    ),
  );
  const db = new FakeDatabase();
  const puts: PutObjectCommand[] = [];
  const put = async (command: PutObjectCommand) => {
    assert.ok(
      command instanceof PutObjectCommand,
      "S3 access must only use PutObject",
    );
    puts.push(command);
    return {
      ChecksumSHA256: command.input.ChecksumSHA256,
      ETag: "test-etag",
      VersionId: "test-version",
    };
  };
  const archive = () =>
    archiveSourceSnapshot(directory, {
      paymentId: PAYMENT_ID,
      pool: db.pool,
      put,
    });
  return {
    temporary,
    root,
    directory,
    buffers,
    order,
    manifest,
    db,
    puts,
    put,
    archive,
  };
}

test("uploads only the six financial artifacts with exact byte sizes, checksums and durable receipts", async (t) => {
  const f = await fixture(t);
  await writeFile(
    path.join(f.directory, "portal.enc"),
    "synthetic session must stay local",
  );
  await writeFile(
    path.join(f.directory, "encryption.key"),
    "synthetic secret must stay local",
  );
  const result = await f.archive();
  assert.equal(result.uploadStatus, "uploaded");
  assert.equal(result.validationStatus, "matched");
  assert.equal(f.puts.length, 6);
  assert.deepEqual(
    f.puts.map((command) => path.basename(command.input.Key!)),
    [...SOURCE_FILES],
  );
  const expectedPrefix = `raw/landing/ezcater/rusty_taco/financials/payment_id=${PAYMENT_ID}/snapshot_id=${SNAPSHOT_ID}/`;
  for (const command of f.puts) {
    const name = path.basename(command.input.Key!);
    const expected = f.buffers.get(name)!;
    assert.equal(command.input.Bucket, "gcp-lake-dev");
    assert.equal(command.input.Key, expectedPrefix + name);
    assert.deepEqual(command.input.Body, expected);
    assert.equal(command.input.ContentLength, expected.length);
    assert.equal(
      command.input.ChecksumSHA256,
      Buffer.from(hex(expected), "hex").toString("base64"),
    );
    assert.equal(command.input.ExpectedBucketOwner, "377790490017");
    assert.equal(command.input.ACL, undefined);
    assert.equal(command.input.Tagging, undefined);
    assert.equal(
      command.input.ContentType,
      name.endsWith(".xlsx")
        ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        : name.endsWith(".ndjson")
          ? "application/x-ndjson"
          : "application/json",
    );
  }
  assert.equal(f.db.snapshot!.store_id, 42);
  assert.equal(
    f.db.snapshot!.manifest_sha256,
    hex(f.buffers.get("manifest.json")!),
  );
  assert.equal(f.db.snapshot!.attempts, 1);
  assert.equal(f.db.snapshot!.lease_token, null);
  assert.equal(f.db.checkpoints, 6);
  for (const file of f.db.snapshot!.files) {
    assert.equal(file.sha256, hex(f.buffers.get(file.filename)!));
    assert.equal(file.size, f.buffers.get(file.filename)!.length);
    assert.equal(file.uploaded, true);
    assert.equal(file.etag, "test-etag");
    assert.equal(file.versionId, "test-version");
  }
  assert.equal(
    f.db.queries.some(({ sql }) => /^(BEGIN|COMMIT)/.test(sql)),
    false,
  );
});

test("uses only dedicated uploader credentials and enforces the staging bucket", async (t) => {
  await fixture(t);
  environment(t, {
    AWS_ACCESS_KEY_ID: "unrelated-default-access",
    AWS_SECRET_ACCESS_KEY: "unrelated-default-secret",
    ATHENA_AWS_ACCESS_KEY_ID: "unrelated-athena-access",
    ATHENA_AWS_SECRET_ACCESS_KEY: "unrelated-athena-secret",
  });
  assert.deepEqual(sourceArchiveConfig(), {
    bucket: "gcp-lake-dev",
    region: "us-west-1",
    credentials: {
      accessKeyId: "test-dedicated-access",
      secretAccessKey: "test-dedicated-secret",
    },
  });
  process.env.EZCATER_FINANCIALS_UPLOADER_AWS_REGION = "us-west-2";
  assert.equal(sourceArchiveConfig().region, "us-west-2");
  process.env.EZCATER_FINANCIALS_UPLOADER_AWS_ACCESS_KEY_ID = " ";
  assert.throws(
    sourceArchiveConfig,
    /Dedicated ezCater uploader credentials are missing/,
  );
  process.env.EZCATER_FINANCIALS_UPLOADER_AWS_ACCESS_KEY_ID = "test-access";
  delete process.env.EZCATER_FINANCIALS_UPLOADER_AWS_SECRET_ACCESS_KEY;
  assert.throws(
    sourceArchiveConfig,
    /Dedicated ezCater uploader credentials are missing/,
  );
  process.env.EZCATER_FINANCIALS_UPLOADER_AWS_SECRET_ACCESS_KEY = "test-secret";
  process.env.EZCATER_FINANCIALS_UPLOADER_S3_BUCKET = "unexpected-bucket";
  assert.throws(sourceArchiveConfig, /Unexpected ezCater source bucket/);
});

test("requires a supported environment and explicit opt-in before database or S3 access", async (t) => {
  const f = await fixture(t);
  for (const [appEnv, enabled] of [
    ["development", "true"],
    ["staging", "false"],
    ["staging", "TRUE"],
    ["staging", ""],
  ]) {
    process.env.APP_ENV = appEnv;
    process.env.EZCATER_FINANCIALS_UPLOAD_ENABLED = enabled;
    assert.equal(isSourceArchiveEnabled(), enabled === "true");
    await assert.rejects(
      f.archive,
      /require an enabled ezCater feature and explicit upload opt-in/,
    );
  }
  assert.equal(f.db.queries.length, 0);
  assert.equal(f.puts.length, 0);
});

test("rejects files outside the private root, directory traversal, and escaping directory symlinks", async (t) => {
  const f = await fixture(t);
  const outside = path.join(f.temporary, "outside", PAYMENT_ID, SNAPSHOT_ID);
  await mkdir(outside, { recursive: true });
  await symlink(path.join(f.temporary, "outside"), path.join(f.root, "escape"));
  for (const directory of [
    outside,
    path.join(f.root, "..", "outside", PAYMENT_ID, SNAPSHOT_ID),
    path.join(f.root, "escape", PAYMENT_ID, SNAPSHOT_ID),
    f.root,
  ]) {
    await assert.rejects(
      () => prepareSourceSnapshot(directory, PAYMENT_ID),
      /outside the selected account's private artifact directory/,
    );
  }
  assert.equal(f.db.queries.length, 0);
});

test("rejects symlinked source files even when their target is within the private root", async (t) => {
  const f = await fixture(t);
  const original = path.join(f.directory, "payment.xlsx");
  const target = path.join(f.root, "secret-file");
  await writeFile(target, "not source evidence");
  await rm(original);
  await symlink(target, original);
  await assert.rejects(f.archive, /file is missing or unsafe/);
  assert.equal(f.puts.length, 0);
  assert.equal(f.db.queries.length, 0);
});

test("rejects invalid payment IDs, snapshot directory identities, and mismatched manifests", async (t) => {
  const f = await fixture(t);
  await assert.rejects(
    () => prepareSourceSnapshot(f.directory, "../17167301"),
    /Invalid source payment ID/,
  );
  await assert.rejects(
    () => prepareSourceSnapshot(f.directory, "17167302"),
    /Invalid source snapshot directory/,
  );
  const invalidDirectory = path.join(
    f.root,
    "payments",
    PAYMENT_ID,
    "not-a-snapshot",
  );
  await mkdir(invalidDirectory);
  await assert.rejects(
    () => prepareSourceSnapshot(invalidDirectory, PAYMENT_ID),
    /Invalid source snapshot directory/,
  );
  await writeFile(
    path.join(f.directory, "manifest.json"),
    JSON.stringify({ ...f.manifest, paymentId: "999" }),
  );
  await assert.rejects(f.archive, /identity mismatch/);
  await writeFile(
    path.join(f.directory, "manifest.json"),
    JSON.stringify({ ...f.manifest, runId: "wrong-capture" }),
  );
  await assert.rejects(f.archive, /identity mismatch/);
  await writeFile(
    path.join(f.directory, "manifest.json"),
    JSON.stringify(f.manifest),
  );
  await writeFile(
    path.join(f.directory, "payment.json"),
    JSON.stringify({ id: "999", recipientId: RECIPIENT_ID }),
  );
  await assert.rejects(f.archive, /identity mismatch/);
  assert.equal(f.db.queries.length, 0);
});

test("requires all six files for a complete snapshot and a manifest for every snapshot", async (t) => {
  const f = await fixture(t);
  await rm(path.join(f.directory, "payment.xlsx"));
  await assert.rejects(
    f.archive,
    /Complete source snapshot is missing an expected file/,
  );
  await writeFile(
    path.join(f.directory, "manifest.json"),
    JSON.stringify({ ...f.manifest, status: "incomplete" }),
  );
  await rm(path.join(f.directory, "manifest.json"));
  await assert.rejects(f.archive, /file is missing or unsafe/);
  assert.equal(f.puts.length, 0);
  assert.equal(f.db.queries.length, 0);
});

test("rejects invalid JSON, nonregular files, and oversized artifacts before uploading", async (t) => {
  const f = await fixture(t);
  await writeFile(path.join(f.directory, "manifest.json"), "{invalid");
  await assert.rejects(f.archive, /JSON is invalid/);
  await writeFile(
    path.join(f.directory, "manifest.json"),
    f.buffers.get("manifest.json")!,
  );
  await rm(path.join(f.directory, "payment.xlsx"));
  await mkdir(path.join(f.directory, "payment.xlsx"));
  await assert.rejects(f.archive, /allowed file limits/);
  await rm(path.join(f.directory, "payment.xlsx"), { recursive: true });
  await writeFile(path.join(f.directory, "payment.xlsx"), "");
  await truncate(path.join(f.directory, "payment.xlsx"), 100 * 1024 * 1024 + 1);
  await assert.rejects(f.archive, /allowed file limits/);
  assert.equal(f.puts.length, 0);
  assert.equal(f.db.queries.length, 0);
});

test("retains incomplete and unreconciled evidence with validation separate from upload status", async (t) => {
  for (const state of ["incomplete", "needs_review"] as const) {
    await t.test(state, async (subtest) => {
      const f = await fixture(subtest);
      await writeFile(
        path.join(f.directory, "manifest.json"),
        JSON.stringify({
          ...f.manifest,
          status: state === "incomplete" ? "incomplete" : "complete",
          reconciliationStatus: "mismatched",
        }),
      );
      if (state === "incomplete")
        await rm(path.join(f.directory, "payment.xlsx"));
      const result = await f.archive();
      assert.equal(result.uploadStatus, "uploaded");
      assert.equal(result.validationStatus, state);
      assert.equal(f.db.snapshot!.validation_status, state);
      assert.equal(f.puts.length, state === "incomplete" ? 5 : 6);
    });
  }
});

test("independently validates a source-reported match before marking the archive matched", async (t) => {
  const f = await fixture(t);
  let validations = 0;
  const result = await archiveSourceSnapshot(f.directory, {
    paymentId: PAYMENT_ID,
    pool: f.db.pool,
    put: f.put,
    validate: async (directory) => {
      validations++;
      assert.equal(directory, await realpath(f.directory));
      assert.equal(f.puts.length, 0, "independent validation precedes uploads");
      assert.equal(
        f.db.queries.length,
        0,
        "validation does not open a database transaction",
      );
    },
  });
  assert.equal(validations, 1);
  assert.equal(result.validationStatus, "matched");
  assert.equal(f.db.snapshot!.validation_status, "matched");
});

test("failed independent validation retains all source files as uploaded needs_review", async (t) => {
  const f = await fixture(t);
  let validations = 0;
  const result = await archiveSourceSnapshot(f.directory, {
    paymentId: PAYMENT_ID,
    pool: f.db.pool,
    put: f.put,
    validate: async () => {
      validations++;
      throw new Error("private invalid financial detail");
    },
  });
  assert.equal(validations, 1);
  assert.equal(result.uploadStatus, "uploaded");
  assert.equal(result.validationStatus, "needs_review");
  assert.equal(f.db.snapshot!.validation_status, "needs_review");
  assert.equal(f.db.snapshot!.upload_status, "uploaded");
  assert.equal(f.puts.length, 6);
  assert.equal(f.db.snapshot!.last_error, null);
  assert.equal(
    f.db.queries.some(({ sql }) =>
      /(?:INSERT INTO|UPDATE|DELETE FROM) public\.ezcater_portal_(?:payments|payment_orders|payment_ad_spend)\b/.test(
        sql,
      ),
    ),
    false,
  );
  assert.deepEqual(
    await readFile(path.join(f.directory, "manifest.json")),
    f.buffers.get("manifest.json"),
  );
});

test("the default financial validator does not trust a matched manifest by itself", async (t) => {
  const f = await fixture(t);
  // The minimal archive fixture claims a match but omits the required financial
  // schema and reconciliation detail; the real validate-only importer rejects it.
  const result = await archiveSourceSnapshotImpl(f.directory, {
    accountKey: "rusty_taco",
    paymentId: PAYMENT_ID,
    pool: f.db.pool,
    put: f.put,
  });
  assert.equal(result.uploadStatus, "uploaded");
  assert.equal(result.validationStatus, "needs_review");
  assert.equal(f.db.snapshot!.validation_status, "needs_review");
  assert.equal(f.puts.length, 6);
  assert.equal(
    f.db.queries.some(({ sql }) => /^(BEGIN|COMMIT)/.test(sql)),
    false,
  );
});

test("incomplete and source-reported unmatched snapshots preserve their status without financial validation", async (t) => {
  for (const status of ["incomplete", "needs_review"] as const) {
    await t.test(status, async (subtest) => {
      const f = await fixture(subtest);
      await writeFile(
        path.join(f.directory, "manifest.json"),
        JSON.stringify({
          ...f.manifest,
          status: status === "incomplete" ? "incomplete" : "complete",
          reconciliationStatus: "mismatched",
        }),
      );
      const result = await archiveSourceSnapshot(f.directory, {
        paymentId: PAYMENT_ID,
        pool: f.db.pool,
        put: f.put,
        validate: async () =>
          assert.fail(
            "unmatched evidence does not need validation to be preserved",
          ),
      });
      assert.equal(result.uploadStatus, "uploaded");
      assert.equal(result.validationStatus, status);
    });
  }
});

test("unknown recipients preserve evidence under unmapped rather than assuming a brand", async (t) => {
  const f = await fixture(t);
  await writeFile(
    path.join(f.directory, "payment.json"),
    JSON.stringify({ id: PAYMENT_ID, recipientId: "unknown" }),
  );
  await f.archive();
  assert.equal(f.db.snapshot!.brand_key, "unmapped");
  assert.equal(f.db.snapshot!.store_id, null);
  assert.ok(
    f.puts.every((command) =>
      command.input.Key!.startsWith("raw/landing/ezcater/unmapped/financials/"),
    ),
  );
  assert.equal(
    f.db.queries.some(({ sql }) => sql.includes("FROM public.stores")),
    false,
  );
});

test("conflicting order identities or workbook store numbers are kept unmapped", async (t) => {
  const conflicts = [
    {
      paymentId: "999",
      order: { caterer: { id: RECIPIENT_ID, storeNumber: STORE_KEY } },
    },
    {
      paymentId: PAYMENT_ID,
      order: { caterer: { id: "wrong-recipient", storeNumber: STORE_KEY } },
    },
    {
      paymentId: PAYMENT_ID,
      order: { caterer: { id: RECIPIENT_ID, storeNumber: "999" } },
    },
    {
      paymentId: PAYMENT_ID,
      order: { caterer: { id: RECIPIENT_ID, storeNumber: STORE_KEY } },
      financials: { "Store Number": "999" },
    },
  ];
  for (const [index, row] of conflicts.entries()) {
    await t.test(`conflict ${index + 1}`, async (subtest) => {
      const f = await fixture(subtest);
      await writeFile(
        path.join(f.directory, "orders.ndjson"),
        `${JSON.stringify(f.order)}\n${JSON.stringify(row)}\n${JSON.stringify(f.order)}\n`,
      );
      await f.archive();
      assert.equal(f.db.snapshot!.brand_key, "unmapped");
      assert.equal(f.db.snapshot!.store_id, null);
    });
  }
});

test("malformed order detail and absent application store mappings remain unmapped", async (t) => {
  const f = await fixture(t);
  await writeFile(path.join(f.directory, "orders.ndjson"), "{invalid order\n");
  assert.equal(
    (await prepareSourceSnapshot(f.directory, PAYMENT_ID)).storeKey,
    null,
  );
  await writeFile(
    path.join(f.directory, "orders.ndjson"),
    f.buffers.get("orders.ndjson")!,
  );
  f.db.storeAvailable = false;
  await f.archive();
  assert.equal(f.db.snapshot!.brand_key, "unmapped");
  assert.equal(f.db.snapshot!.store_id, null);
});

test("checkpoints successful files and resumes only remaining objects after an S3 failure", async (t) => {
  const f = await fixture(t);
  let calls = 0;
  await assert.rejects(
    () =>
      archiveSourceSnapshot(f.directory, {
        paymentId: PAYMENT_ID,
        pool: f.db.pool,
        put: async (command) => {
          calls++;
          if (calls === 3)
            throw Object.assign(new Error("private AWS request details"), {
              name: "AccessDenied",
            });
          return f.put(command);
        },
      }),
    /S3 upload denied/,
  );
  assert.equal(f.db.snapshot!.upload_status, "failed");
  assert.equal(f.db.snapshot!.attempts, 1);
  assert.equal(f.db.snapshot!.files.filter((file) => file.uploaded).length, 2);
  assert.doesNotMatch(
    f.db.snapshot!.last_error!,
    /private AWS request details/,
  );
  const prefix = f.db.snapshot!.s3_prefix;
  f.puts.length = 0;
  await f.archive();
  assert.deepEqual(
    f.puts.map((command) => path.basename(command.input.Key!)),
    [...SOURCE_FILES].slice(2),
  );
  assert.equal(f.db.snapshot!.attempts, 2);
  assert.equal(f.db.snapshot!.upload_status, "uploaded");
  assert.equal(f.db.snapshot!.last_error, null);
  assert.equal(f.db.snapshot!.s3_prefix, prefix);
  assert.equal(f.db.snapshot!.files.filter((file) => file.uploaded).length, 6);
});

test("missing or mismatched S3 checksums fail without recording an upload receipt", async (t) => {
  for (const checksum of [undefined, "wrong-checksum"]) {
    await t.test(String(checksum), async (subtest) => {
      const f = await fixture(subtest);
      await assert.rejects(
        () =>
          archiveSourceSnapshot(f.directory, {
            paymentId: PAYMENT_ID,
            pool: f.db.pool,
            put: async () => ({ ChecksumSHA256: checksum }),
          }),
        /S3 source upload failed/,
      );
      assert.equal(f.db.snapshot!.upload_status, "failed");
      assert.equal(
        f.db.snapshot!.files.some((file) => file.uploaded),
        false,
      );
      assert.equal(f.db.checkpoints, 0);
    });
  }
});

test("an already uploaded identical snapshot is a no-op, but changed XLSX evidence is rejected", async (t) => {
  const f = await fixture(t);
  const original = await f.archive();
  f.puts.length = 0;
  const same = await f.archive();
  assert.deepEqual(same, original);
  assert.equal(f.puts.length, 0);
  assert.equal(f.db.snapshot!.attempts, 1);
  await writeFile(
    path.join(f.directory, "payment.xlsx"),
    Buffer.from("different source bytes"),
  );
  await assert.rejects(f.archive, /different evidence or routing/);
  assert.equal(f.puts.length, 0);
  assert.equal(f.db.snapshot!.upload_status, "uploaded");
  assert.equal(
    f.db.snapshot!.files.find((file) => file.filename === "payment.xlsx")!
      .sha256,
    hex(f.buffers.get("payment.xlsx")!),
  );
});

test("changed manifests and destination mapping cannot overwrite a captured snapshot", async (t) => {
  const f = await fixture(t);
  await f.archive();
  f.puts.length = 0;
  await writeFile(
    path.join(f.directory, "manifest.json"),
    JSON.stringify({ ...f.manifest, note: "changed capture" }),
  );
  await assert.rejects(f.archive, /different evidence or routing/);
  await writeFile(
    path.join(f.directory, "manifest.json"),
    f.buffers.get("manifest.json")!,
  );
  f.db.storeAvailable = false;
  await assert.rejects(f.archive, /different evidence or routing/);
  assert.equal(f.puts.length, 0);
  assert.equal(f.db.snapshot!.brand_key, "rusty_taco");
});

test("a live upload lease prevents a second S3 uploader", async (t) => {
  const f = await fixture(t);
  f.db.denyLease = true;
  await assert.rejects(f.archive, /upload is already running/);
  assert.equal(f.puts.length, 0);
  assert.equal(f.db.snapshot!.attempts, 0);
  assert.equal(f.db.snapshot!.upload_status, "pending");
});

test("loss of lease ownership stops uploads without replacing the new owner's state", async (t) => {
  const f = await fixture(t);
  f.db.loseLeaseOnCheckpoint = true;
  await assert.rejects(f.archive, /S3 source upload failed/);
  assert.equal(f.puts.length, 1);
  assert.equal(
    f.db.snapshot!.files.some((file) => file.uploaded),
    false,
  );
  assert.equal(f.db.snapshot!.upload_status, "uploading");
  assert.equal(f.db.snapshot!.lease_token, "new-owner");
  assert.equal(f.db.snapshot!.last_error, null);
});

test("an expired upload lease can resume after interruption", async (t) => {
  const f = await fixture(t);
  f.db.loseLeaseOnCheckpoint = true;
  await assert.rejects(f.archive, /S3 source upload failed/);
  f.db.loseLeaseOnCheckpoint = false;
  f.db.expireLease = true;
  f.puts.length = 0;
  await f.archive();
  assert.equal(f.db.snapshot!.attempts, 2);
  assert.equal(f.db.snapshot!.upload_status, "uploaded");
  assert.equal(f.puts.length, 6);
  assert.deepEqual(
    await readFile(path.join(f.directory, "payment.xlsx")),
    f.buffers.get("payment.xlsx"),
  );
});

test("public upload errors never include provider exception details", () => {
  const sensitive =
    "Bearer private-token https://signed.example/?secret=private";
  for (const error of [
    new Error(sensitive),
    { name: "AccessDenied", message: sensitive },
    { name: "Forbidden", message: sensitive },
    sensitive,
    null,
  ]) {
    assert.doesNotMatch(safeUploadError(error), /private|Bearer|https:/);
  }
});

test("source identities and receipts coexist across accounts with identical portal and snapshot IDs", async (t) => {
  const f = await fixture(t);
  const rustyDirectory = await scopedSnapshot(f, "rusty_taco");
  const dunnDirectory = await scopedSnapshot(f, "dunn_brothers");
  const rusty = await archiveSourceSnapshot(rustyDirectory, {
    accountKey: "rusty_taco",
    paymentId: PAYMENT_ID,
    pool: f.db.pool,
    put: f.put,
  });
  const rustyRecord = structuredClone(f.db.snapshot);
  const dunn = await archiveSourceSnapshot(dunnDirectory, {
    accountKey: "dunn_brothers",
    paymentId: PAYMENT_ID,
    pool: f.db.pool,
    put: f.put,
  });
  assert.notEqual(rusty.id, dunn.id);
  assert.equal(f.db.snapshots.size, 2);
  assert.equal(
    f.db.snapshot!.brand_key,
    "unmapped",
    "a Rusty recipient must never be reused in the Dunn login",
  );
  assert.match(
    f.db.snapshot!.s3_prefix,
    /unmapped\/financials\/account_key=dunn_brothers\//,
  );
  const puts = f.puts.length;
  await archiveSourceSnapshot(rustyDirectory, {
    accountKey: "rusty_taco",
    paymentId: PAYMENT_ID,
    pool: f.db.pool,
    put: f.put,
  });
  assert.equal(f.puts.length, puts);
  assert.deepEqual(f.db.snapshot, rustyRecord);
});

test("a verified Dunn recipient routes to the Dunn prefix using normalized order and workbook stores", async (t) => {
  const f = await fixture(t);
  // Synthetic evidence only: production Dunn registry deliberately remains empty.
  const registry = PORTAL_RECIPIENTS.dunn_brothers as Record<
    string,
    VerifiedRecipient
  >;
  registry[RECIPIENT_ID] = { brandKey: "dunn_brothers", storeKey: "6" };
  t.after(() => {
    delete registry[RECIPIENT_ID];
  });
  f.db.expectedBrandKey = "dunn_brothers";
  f.db.expectedStoreKey = "6";
  const directory = await scopedSnapshot(f, "dunn_brothers");
  await writeFile(
    path.join(directory, "orders.ndjson"),
    JSON.stringify({
      ...f.order,
      accountKey: "dunn_brothers",
      order: { caterer: { id: RECIPIENT_ID, storeNumber: "006" } },
      financials: { "Store Number": "6" },
    }) + "\n",
  );
  await writeFile(
    path.join(directory, "workbook.json"),
    JSON.stringify({ "Order Data": [{ "Store Number": "006" }] }),
  );
  const prepared = await prepareSourceSnapshot(
    directory,
    PAYMENT_ID,
    "dunn_brothers",
  );
  assert.equal(prepared.storeKey, "6");
  assert.equal(prepared.brandKey, "dunn_brothers");
  await archiveSourceSnapshot(directory, {
    accountKey: "dunn_brothers",
    paymentId: PAYMENT_ID,
    pool: f.db.pool,
    put: f.put,
  });
  assert.equal(f.db.snapshot!.brand_key, "dunn_brothers");
  assert.equal(
    f.db.snapshot!.s3_prefix,
    `raw/landing/ezcater/dunn_brothers/financials/payment_id=${PAYMENT_ID}/snapshot_id=${SNAPSHOT_ID}/`,
  );
});

test("verified Mooyah evidence archives all six files under the Mooyah prefix", async (t) => {
  const f = await fixture(t);
  f.db.expectedBrandKey = "mooyah";
  f.db.expectedStoreKey = "360";
  const directory = await scopedSnapshot(f, "mooyah");
  await writeFile(
    path.join(directory, "payment.json"),
    JSON.stringify({ id: PAYMENT_ID, recipientId: "382481" }),
  );
  await writeFile(
    path.join(directory, "orders.ndjson"),
    JSON.stringify({
      ...f.order,
      accountKey: "mooyah",
      order: { caterer: { id: "382481", storeNumber: "360" } },
      financials: { "Store Number": "360" },
    }) + "\n",
  );
  await writeFile(
    path.join(directory, "workbook.json"),
    JSON.stringify({ "Order Data": [{ "Store Number": "360" }] }),
  );
  const prepared = await prepareSourceSnapshot(directory, PAYMENT_ID, "mooyah");
  assert.equal(prepared.brandKey, "mooyah");
  assert.equal(prepared.storeKey, "360");
  await archiveSourceSnapshot(directory, {
    accountKey: "mooyah",
    paymentId: PAYMENT_ID,
    pool: f.db.pool,
    put: f.put,
  });
  assert.equal(f.db.snapshot!.brand_key, "mooyah");
  assert.equal(
    f.db.snapshot!.s3_prefix,
    `raw/landing/ezcater/mooyah/financials/payment_id=${PAYMENT_ID}/snapshot_id=${SNAPSHOT_ID}/`,
  );
});

test("source preparation rejects cross-account paths and mismatched manifest or order provenance", async (t) => {
  const f = await fixture(t);
  const dunn = await scopedSnapshot(f, "dunn_brothers");
  await assert.rejects(
    prepareSourceSnapshot(f.directory, PAYMENT_ID, "dunn_brothers"),
    /outside the selected account/,
  );
  await assert.rejects(
    prepareSourceSnapshot(dunn, PAYMENT_ID, "rusty_taco"),
    /outside the selected account/,
  );
  await writeFile(
    path.join(dunn, "manifest.json"),
    JSON.stringify({
      ...f.manifest,
      schemaVersion: 2,
      accountKey: "rusty_taco",
    }),
  );
  await assert.rejects(
    prepareSourceSnapshot(dunn, PAYMENT_ID, "dunn_brothers"),
    /account provenance/,
  );
  await writeFile(
    path.join(dunn, "manifest.json"),
    JSON.stringify({
      ...f.manifest,
      schemaVersion: 2,
      accountKey: "dunn_brothers",
      portalAccountId:
        getPortalAccount("dunn_brothers").expectedPortalAccountId,
    }),
  );
  await writeFile(
    path.join(dunn, "orders.ndjson"),
    JSON.stringify({ ...f.order, accountKey: "rusty_taco" }) + "\n",
  );
  await assert.rejects(
    prepareSourceSnapshot(dunn, PAYMENT_ID, "dunn_brothers"),
    /account provenance/,
  );
  await writeFile(
    path.join(f.directory, "manifest.json"),
    JSON.stringify({ ...f.manifest, schemaVersion: 2 }),
  );
  await writeFile(path.join(f.directory, "orders.ndjson"), "");
  await assert.rejects(
    prepareSourceSnapshot(f.directory, PAYMENT_ID),
    /account provenance/,
  );
  assert.equal(f.db.queries.length, 0);
  assert.equal(f.puts.length, 0);
});

test("legacy Rusty unmapped archive keys and upload receipts survive account migration", async (t) => {
  const f = await fixture(t);
  f.db.storeAvailable = false;
  await f.archive();
  const legacyPrefix = `raw/landing/ezcater/unmapped/financials/payment_id=${PAYMENT_ID}/snapshot_id=${SNAPSHOT_ID}/`;
  f.db.snapshot!.s3_prefix = legacyPrefix;
  for (const file of f.db.snapshot!.files)
    file.key = legacyPrefix + file.filename;
  const before = structuredClone(f.db.snapshot);
  const puts = f.puts.length;
  await f.archive();
  assert.deepEqual(f.db.snapshot, before);
  assert.equal(f.puts.length, puts);
});

test("schema v2 archive rejects absent, malformed or wrong-login portal identities before registering or uploading", async (t) => {
  const f = await fixture(t);
  const directory = await scopedSnapshot(f, "dunn_brothers");
  for (const portalAccountId of [
    undefined,
    null,
    "",
    945312,
    "not-an-id",
    "943610",
  ]) {
    await writeFile(
      path.join(directory, "manifest.json"),
      JSON.stringify({
        ...f.manifest,
        schemaVersion: 2,
        accountKey: "dunn_brothers",
        portalAccountId,
      }),
    );
    await assert.rejects(
      archiveSourceSnapshot(directory, {
        accountKey: "dunn_brothers",
        paymentId: PAYMENT_ID,
        pool: f.db.pool,
        put: f.put,
      }),
      /portal account provenance/,
    );
  }
  assert.equal(f.db.queries.length, 0);
  assert.equal(f.puts.length, 0);
});
