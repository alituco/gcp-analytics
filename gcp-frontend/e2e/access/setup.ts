import {
  frontendPort,
  backendPort,
  frontendOrigin,
  backendOrigin,
} from "./ports";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { open, stat } from "node:fs/promises";
import path from "node:path";
import { prepareAccessPreview } from "../../../gcp-backend/src/scripts/prepare_access_preview";

const frontend = path.resolve(__dirname, "../..");
const backend = path.resolve(frontend, "../gcp-backend");
const children: ChildProcess[] = [];

async function waitFor(url: string, preview = false): Promise<void> {
  for (let attempt = 0; attempt < 120; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1_000) });
      if (
        response.ok &&
        (!preview ||
          response.headers.get("x-access-preview") ===
            "synthetic-local-preview")
      )
        return;
    } catch {
      /* Starting the isolated process. */
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("Guarded local preview did not become ready");
}

async function stopChildren(): Promise<void> {
  for (const child of children.reverse()) {
    if (child.exitCode !== null) continue;
    child.kill("SIGTERM");
    await Promise.race([
      new Promise<void>((resolve) => child.once("exit", () => resolve())),
      new Promise<void>((resolve) =>
        setTimeout(() => {
          if (child.exitCode === null) child.kill("SIGKILL");
          resolve();
        }, 5_000),
      ),
    ]);
  }
}

export default async function setup() {
  assert.equal(process.env.ACCESS_BROWSER_ALLOW_RUN, "synthetic-local-preview");
  if (process.env.ACCESS_BROWSER_MANAGE_SERVERS !== "true") {
    await waitFor(`${frontendOrigin}/api/auth/config`, true);
    return;
  }
  // Never share a running app or load real frontend env files in managed mode.
  for (const name of [
    ".env",
    ".env.local",
    ".env.development",
    ".env.development.local",
  ])
    await assert.rejects(stat(path.join(frontend, name)), { code: "ENOENT" });
  for (const port of [frontendPort, backendPort]) {
    await assert.rejects(
      fetch(`http://127.0.0.1:${port}`, { signal: AbortSignal.timeout(500) }),
    );
  }
  process.env.ACCESS_PREVIEW_ALLOW_SETUP = "synthetic-local-preview";
  const preview = await prepareAccessPreview({ frontendPort, backendPort });
  process.env.ACCESS_BROWSER_RUNTIME = preview.filename;
  const log = await open(
    path.join(path.dirname(preview.filename), "browser-servers.log"),
    "a",
    0o600,
  );
  const cleanEnv = Object.fromEntries(
    ["PATH", "HOME", "TMPDIR", "LANG"].flatMap((key) =>
      process.env[key] ? [[key, process.env[key]!]] : [],
    ),
  );
  try {
    children.push(
      spawn(
        process.execPath,
        [
          "--import",
          "tsx",
          "src/scripts/serve_access_preview.ts",
          preview.filename,
        ],
        {
          cwd: backend,
          env: {
            ...cleanEnv,
            NODE_ENV: "development",
            ACCESS_PREVIEW_ALLOW_SERVE: "synthetic-local-preview",
          },
          stdio: ["ignore", log.fd, log.fd],
        },
      ),
    );
    await waitFor(`${backendOrigin}/api/auth/config`, true);
    children.push(
      spawn(
        process.execPath,
        [
          "node_modules/next/dist/bin/next",
          "dev",
          "--hostname",
          "127.0.0.1",
          "--port",
          String(frontendPort),
        ],
        {
          cwd: frontend,
          env: {
            ...cleanEnv,
            NODE_ENV: "development",
            NEXT_TELEMETRY_DISABLED: "1",
            NEXT_PUBLIC_BACKEND_ORIGIN: backendOrigin,
          },
          stdio: ["ignore", log.fd, log.fd],
        },
      ),
    );
    await waitFor(`${frontendOrigin}/api/auth/config`, true);
  } catch (error) {
    await stopChildren();
    await log.close();
    await preview.cleanup();
    throw error;
  }
  return async () => {
    await stopChildren();
    await log.close();
    await preview.cleanup();
  };
}
