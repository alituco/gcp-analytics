import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import {
  mkdir,
  readFile,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform, type Readable } from "node:stream";

import {
  GetObjectCommand,
  ListObjectsV2Command,
  S3Client,
  type _Object,
} from "@aws-sdk/client-s3";
import { defaultProvider } from "@aws-sdk/credential-provider-node";

const DEFAULT_BUCKET = "gcp-lake-dev";
const DEFAULT_REGION = "us-west-1";
const DEFAULT_PROFILE = "dev";
const DEFAULT_OUTPUT_DIRECTORY = path.resolve(
  __dirname,
  "../../../scratch/dunn_historical_checks/raw",
);
const SOURCE_PREFIXES = [
  "raw/historical_data/dunn_brothers/checks/",
  "raw/historical_data/dunn_brothers/items_raw/",
] as const;

type DownloadOptions = {
  bucket: string;
  region: string;
  profile: string;
  outputDirectory: string;
  contains: string | null;
  listOnly: boolean;
};

type ManifestObject = {
  key: string;
  etag: string | null;
  versionId: string | null;
  sourceBytes: number;
  lastModified: string | null;
  localFile: string;
  sha256: string;
  lineCount: number;
  downloadedAt: string;
};

type DownloadManifest = {
  schemaVersion: 1;
  bucket: string;
  prefixes: readonly string[];
  generatedAt: string;
  objects: ManifestObject[];
};

function valueAfter(argv: string[], index: number, label: string): string {
  const value = argv[index + 1]?.trim();
  if (!value || value.startsWith("--")) {
    throw new Error(`${label} requires a value`);
  }
  return value;
}

export function parseDownloadOptions(argv: string[]): DownloadOptions {
  const options: DownloadOptions = {
    bucket: DEFAULT_BUCKET,
    region: DEFAULT_REGION,
    profile: DEFAULT_PROFILE,
    outputDirectory: DEFAULT_OUTPUT_DIRECTORY,
    contains: null,
    listOnly: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--bucket") {
      options.bucket = valueAfter(argv, index, arg);
      index += 1;
    } else if (arg === "--region") {
      options.region = valueAfter(argv, index, arg);
      index += 1;
    } else if (arg === "--profile") {
      options.profile = valueAfter(argv, index, arg);
      index += 1;
    } else if (arg === "--output") {
      options.outputDirectory = path.resolve(valueAfter(argv, index, arg));
      index += 1;
    } else if (arg === "--contains") {
      options.contains = valueAfter(argv, index, arg);
      index += 1;
    } else if (arg === "--list-only") {
      options.listOnly = true;
    } else if (arg === "--help") {
      printUsage();
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(options.bucket)) {
    throw new Error("--bucket is not a valid S3 bucket name");
  }
  if (!options.region.trim()) throw new Error("--region cannot be blank");
  if (!options.profile.trim()) throw new Error("--profile cannot be blank");
  return options;
}

function printUsage(): void {
  console.log(`
Download Dunn historical check source objects directly from S3 (no Athena).

Usage:
  npm run dunn:historical-checks:download -- [options]

Options:
  --profile <name>     AWS shared profile (default: dev)
  --bucket <name>      Source bucket (default: gcp-lake-dev)
  --region <region>    AWS region (default: us-west-1)
  --output <path>      Ignored local output directory
  --contains <text>    Only keys containing text, useful for a month pilot
  --list-only          List selected objects without downloading
  --help               Show this help
`);
}

function safeRelativeObjectPath(key: string): string {
  const normalized = path.posix.normalize(key);
  if (
    path.posix.isAbsolute(normalized) ||
    normalized === ".." ||
    normalized.startsWith("../")
  ) {
    throw new Error(`Unsafe S3 object key: ${key}`);
  }
  return normalized;
}

async function listPrefix(
  client: S3Client,
  bucket: string,
  prefix: string,
): Promise<_Object[]> {
  const objects: _Object[] = [];
  let continuationToken: string | undefined;
  do {
    const response = await client.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: prefix,
        ContinuationToken: continuationToken,
      }),
    );
    objects.push(
      ...(response.Contents ?? []).filter(
        (object) => Boolean(object.Key) && Number(object.Size ?? 0) > 0,
      ),
    );
    continuationToken = response.IsTruncated
      ? response.NextContinuationToken
      : undefined;
  } while (continuationToken);
  return objects;
}

async function sha256File(filePath: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest("hex");
}

async function loadManifest(
  manifestPath: string,
  bucket: string,
): Promise<DownloadManifest | null> {
  try {
    const parsed = JSON.parse(
      await readFile(manifestPath, "utf8"),
    ) as Partial<DownloadManifest>;
    if (
      parsed.schemaVersion !== 1 ||
      parsed.bucket !== bucket ||
      !Array.isArray(parsed.objects)
    ) {
      return null;
    }
    return parsed as DownloadManifest;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return null;
    throw error;
  }
}

async function existingObjectIsCurrent(
  outputDirectory: string,
  object: _Object,
  existing: ManifestObject | undefined,
): Promise<boolean> {
  if (!object.Key || !existing || existing.key !== object.Key) return false;
  if ((object.ETag ?? null) !== existing.etag) return false;
  if (Number(object.Size ?? 0) !== existing.sourceBytes) return false;
  const localPath = path.resolve(outputDirectory, existing.localFile);
  if (!localPath.startsWith(`${path.resolve(outputDirectory)}${path.sep}`)) {
    return false;
  }
  try {
    const local = await stat(localPath);
    return local.isFile() && local.size === existing.sourceBytes;
  } catch {
    return false;
  }
}

async function downloadObject(
  client: S3Client,
  options: DownloadOptions,
  object: _Object,
): Promise<ManifestObject> {
  const key = object.Key;
  if (!key) throw new Error("S3 returned an object without a key");
  const relativePath = safeRelativeObjectPath(key);
  const destination = path.resolve(options.outputDirectory, relativePath);
  const outputRoot = path.resolve(options.outputDirectory);
  if (!destination.startsWith(`${outputRoot}${path.sep}`)) {
    throw new Error(`Object key escapes output directory: ${key}`);
  }
  await mkdir(path.dirname(destination), { recursive: true });

  const temporary = `${destination}.partial`;
  const response = await client.send(
    new GetObjectCommand({ Bucket: options.bucket, Key: key }),
  );
  if (!response.Body) throw new Error(`S3 object has no body: ${key}`);

  const hash = createHash("sha256");
  let bytes = 0;
  let newlineCount = 0;
  let finalByte: number | null = null;
  const digest = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      hash.update(chunk);
      bytes += chunk.length;
      let position = -1;
      while ((position = chunk.indexOf(0x0a, position + 1)) !== -1) {
        newlineCount += 1;
      }
      if (chunk.length > 0) finalByte = chunk[chunk.length - 1];
      callback(null, chunk);
    },
  });

  try {
    await pipeline(
      response.Body as Readable,
      digest,
      createWriteStream(temporary),
    );
    if (bytes !== Number(object.Size ?? bytes)) {
      throw new Error(
        `Downloaded size mismatch for ${key}: expected ${object.Size}, got ${bytes}`,
      );
    }
    await rename(temporary, destination);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }

  return {
    key,
    etag: object.ETag ?? null,
    versionId: response.VersionId ?? null,
    sourceBytes: bytes,
    lastModified: object.LastModified?.toISOString() ?? null,
    localFile: path.relative(options.outputDirectory, destination),
    sha256: hash.digest("hex"),
    lineCount: bytes === 0 ? 0 : newlineCount + (finalByte === 0x0a ? 0 : 1),
    downloadedAt: new Date().toISOString(),
  };
}

async function writeManifest(
  manifestPath: string,
  manifest: DownloadManifest,
): Promise<void> {
  const temporary = `${manifestPath}.partial`;
  await writeFile(temporary, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  await rename(temporary, manifestPath);
}

async function main(): Promise<void> {
  const options = parseDownloadOptions(process.argv.slice(2));
  const client = new S3Client({
    region: options.region,
    credentials: defaultProvider({ profile: options.profile }),
  });

  const listed = (
    await Promise.all(
      SOURCE_PREFIXES.map((prefix) =>
        listPrefix(client, options.bucket, prefix),
      ),
    )
  )
    .flat()
    .filter((object) =>
      options.contains ? object.Key?.includes(options.contains) : true,
    )
    .sort((left, right) => String(left.Key).localeCompare(String(right.Key)));

  const totalBytes = listed.reduce(
    (sum, object) => sum + Number(object.Size ?? 0),
    0,
  );
  console.log(
    `Selected ${listed.length.toLocaleString()} objects (${(
      totalBytes /
      1024 /
      1024
    ).toFixed(1)} MiB) from s3://${options.bucket}.`,
  );
  for (const object of listed.slice(0, 200)) {
    console.log(`${String(object.Key)} (${Number(object.Size ?? 0)} bytes)`);
  }
  if (listed.length > 200) {
    console.log(`... ${listed.length - 200} additional object keys omitted`);
  }
  if (options.listOnly) return;
  if (listed.length === 0) throw new Error("No source objects matched");

  await mkdir(options.outputDirectory, { recursive: true });
  const manifestPath = path.join(options.outputDirectory, "s3-manifest.json");
  const previousManifest = await loadManifest(manifestPath, options.bucket);
  const previousByKey = new Map(
    (previousManifest?.objects ?? []).map((entry) => [entry.key, entry]),
  );
  const completedByKey = new Map(previousByKey);

  for (let index = 0; index < listed.length; index += 1) {
    const object = listed[index];
    const key = String(object.Key);
    const existing = previousByKey.get(key);
    if (
      await existingObjectIsCurrent(options.outputDirectory, object, existing)
    ) {
      // Re-hash so a same-sized locally modified file is never trusted.
      const localPath = path.resolve(
        options.outputDirectory,
        existing!.localFile,
      );
      if ((await sha256File(localPath)) === existing!.sha256) {
        console.log(`[${index + 1}/${listed.length}] current: ${key}`);
        continue;
      }
    }

    console.log(`[${index + 1}/${listed.length}] downloading: ${key}`);
    const downloaded = await downloadObject(client, options, object);
    completedByKey.set(key, downloaded);
    await writeManifest(manifestPath, {
      schemaVersion: 1,
      bucket: options.bucket,
      prefixes: SOURCE_PREFIXES,
      generatedAt: new Date().toISOString(),
      objects: [...completedByKey.values()].sort((left, right) =>
        left.key.localeCompare(right.key),
      ),
    });
  }

  console.log(`Direct S3 download complete: ${options.outputDirectory}`);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
