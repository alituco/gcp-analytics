/** Operator-only reviewed rollout. Does not load app env or use its global pool. */
import { readFile, mkdir, open, stat } from "node:fs/promises";
import path from "node:path";
import {
  applyBackfill,
  createBackfillPool,
  inspectBackfill,
  previewBackfill,
} from "../services/accessV2/backfill";
import {
  BackfillError,
  parseBackfillTarget,
} from "../services/accessV2/backfillInput";

export function parseBackfillArguments(args: string[]) {
  const values: Record<string, string> = {};
  const flags = new Set<string>();
  const names = [
    "--manifest",
    "--out",
    "--expected-host",
    "--expected-database",
    "--expected-user",
    "--expected-port",
    "--expected-pool-id",
    "--expected-issuer",
    "--apply",
  ];
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (key === "--inspect") {
      if (flags.has(key)) throw new BackfillError("DUPLICATE_ARGUMENT");
      flags.add(key);
      continue;
    }
    if (
      !names.includes(key) ||
      key in values ||
      !args[i + 1] ||
      args[i + 1].startsWith("--")
    )
      throw new BackfillError("INVALID_ARGUMENTS");
    values[key] = args[++i];
  }
  if (
    !values["--manifest"] ||
    !values["--out"] ||
    names.filter((k) => k.startsWith("--expected-")).some((k) => !values[k]) ||
    (flags.has("--inspect") && values["--apply"])
  )
    throw new BackfillError("EXPLICIT_TARGET_AND_OUTPUT_REQUIRED");
  return { values, inspect: flags.has("--inspect") };
}
async function reservePrivateOutput(filename: string) {
  const destination = path.resolve(filename);
  const dir = path.dirname(destination);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const info = await stat(dir);
  if (!info.isDirectory() || (info.mode & 0o077) !== 0)
    throw new BackfillError("PRIVATE_OUTPUT_DIRECTORY_REQUIRED");
  return open(destination, "wx", 0o600);
}
export async function runBackfillCli(args: string[]) {
  const { values, inspect } = parseBackfillArguments(args);
  const raw = JSON.parse(await readFile(values["--manifest"], "utf8"));
  const target = parseBackfillTarget(raw?.target);
  if (
    target.host !== values["--expected-host"] ||
    target.database !== values["--expected-database"] ||
    target.user !== values["--expected-user"] ||
    target.port !== Number(values["--expected-port"]) ||
    target.cognitoPoolId !== values["--expected-pool-id"] ||
    target.cognitoIssuer !== values["--expected-issuer"]
  )
    throw new BackfillError("EXPLICIT_TARGET_MISMATCH");
  const url = process.env.ACCESS_BACKFILL_DATABASE_URL;
  if (!url) throw new BackfillError("EXPLICIT_DATABASE_URL_REQUIRED");
  const db = createBackfillPool(url, target);
  let output: Awaited<ReturnType<typeof reservePrivateOutput>> | undefined;
  try {
    output = await reservePrivateOutput(values["--out"]);
    const result = inspect
      ? await inspectBackfill(db, target)
      : values["--apply"]
        ? await applyBackfill(db, raw, target, values["--apply"])
        : await previewBackfill(db, raw, target);
    try {
      await output.writeFile(JSON.stringify(result, null, 2) + "\n");
      await output.sync();
    } catch {
      if (
        "status" in result &&
        (result.status === "applied" || result.status === "already_applied")
      ) {
        process.stdout.write(
          JSON.stringify({ ...result, receiptWriteFailed: true }) + "\n",
        );
        throw new BackfillError("APPLY_COMMITTED_RECEIPT_WRITE_FAILED");
      }
      throw new BackfillError("RECEIPT_WRITE_FAILED");
    }
    return {
      status: "status" in result ? result.status : "inspected",
      ...("reviewHash" in result ? { reviewHash: result.reviewHash } : {}),
      output: path.resolve(values["--out"]),
    };
  } finally {
    await output?.close();
    await db.end();
  }
}
if (require.main === module) {
  runBackfillCli(process.argv.slice(2))
    .then((result) => {
      process.stdout.write(JSON.stringify(result) + "\n");
    })
    .catch((error) => {
      process.stderr.write(
        JSON.stringify({
          error:
            error instanceof BackfillError ? error.code : "BACKFILL_FAILED",
        }) + "\n",
      );
      process.exitCode = 1;
    });
}
