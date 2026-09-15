import { spawn } from "node:child_process";
import { randomBytes, createCipheriv, createDecipheriv } from "node:crypto";
import {
  mkdir,
  readFile,
  writeFile,
  rename,
  unlink,
  copyFile,
  constants,
} from "node:fs/promises";
import path from "node:path";
import { parse } from "dotenv";

type State = {
  status?: string;
  checkedAt?: number;
  lastStart?: number;
  challenge?: { created: number };
  [key: string]: unknown;
};
export type Result = {
  status: string;
  message?: string;
  error?: string;
  [key: string]: unknown;
};
const locks = new Set<number>();
export const storage = () =>
  path.resolve(
    process.env.EZCATER_PORTAL_STATE_DIR || "../scratch/ezcater-portal-private",
  );
export function enabled() {
  return (
    process.env.APP_ENV === "staging" &&
    process.env.EZCATER_PORTAL_ENABLED === "true"
  );
}
export function encrypt(value: unknown, key: Buffer): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(value)),
    cipher.final(),
  ]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
}
export function decrypt(data: Buffer, key: Buffer): State {
  const decipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
  decipher.setAuthTag(data.subarray(12, 28));
  return JSON.parse(
    Buffer.concat([
      decipher.update(data.subarray(28)),
      decipher.final(),
    ]).toString(),
  );
}
async function key() {
  await mkdir(storage(), { recursive: true, mode: 0o700 });
  const filename = path.join(storage(), "encryption.key");
  try {
    await writeFile(filename, randomBytes(32), { flag: "wx", mode: 0o600 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  return readFile(filename);
}
function filename(id: number) {
  if (!Number.isSafeInteger(id) || id < 1) throw new Error("Invalid user.");
  return path.join(storage(), "portal.enc");
}
// Explicit local upgrade only; never overwrite an existing shared connector.
export async function adoptLegacySession(id: number) {
  if (!enabled()) throw new Error("Staging connector is disabled.");
  filename(id);
  try {
    await copyFile(
      path.join(storage(), `admin-${id}.enc`),
      filename(id),
      constants.COPYFILE_EXCL,
    );
  } catch (error) {
    if (
      !["EEXIST", "ENOENT"].includes(
        String((error as NodeJS.ErrnoException).code),
      )
    )
      throw error;
  }
}
async function read(id: number): Promise<State> {
  const k = await key();
  try {
    return decrypt(await readFile(filename(id)), k);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw e;
  }
}
async function save(id: number, state: State) {
  const temp = filename(id) + ".tmp";
  await writeFile(temp, encrypt(state, await key()), { mode: 0o600 });
  await rename(temp, filename(id));
}
export function publicStatus(state: State): Result {
  const expired =
    state.challenge && Date.now() / 1000 - state.challenge.created > 600;
  return {
    status: expired ? "reconnect_required" : state.status || "disconnected",
    checkedAt: state.checkedAt
      ? new Date(state.checkedAt * 1000).toISOString()
      : null,
    ...(state.challenge
      ? {
          verificationRequestedAt: new Date(
            state.challenge.created * 1000,
          ).toISOString(),
        }
      : {}),
  };
}
export async function worker(
  payload: Record<string, unknown>,
): Promise<{ state: State; result: Result }> {
  return new Promise((resolve, reject) => {
    const child = spawn("python3", [path.resolve(__dirname, "worker.py")], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    let output = "";
    let settled = false;
    const fail = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill();
      reject(
        new Error(
          "Portal request stopped or timed out. Check connection before retrying.",
        ),
      );
    };
    const timer = setTimeout(
      fail,
      payload.action === "scrape" ? 600_000 : 110_000,
    );
    child.on("error", fail);
    child.stdin.on("error", fail);
    child.stderr.resume(); // Never print remote errors or sensitive tracebacks.
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk;
      if (output.length > 2_000_000) fail();
    });
    child.on("close", (code) => {
      if (settled) return;
      if (code !== 0) return fail();
      try {
        const parsed = JSON.parse(output);
        settled = true;
        clearTimeout(timer);
        resolve(parsed);
      } catch {
        fail();
      }
    });
    child.stdin.end(JSON.stringify(payload));
  });
}
export async function connectionAction(
  id: number,
  action: string,
  input: Record<string, unknown> = {},
): Promise<Result> {
  if (!enabled())
    throw new Error("ezCater connection is disabled outside the staging test.");
  if (action === "status") return publicStatus(await read(id));
  if (locks.has(1)) throw new Error("A connection request is already running.");
  locks.add(1);
  try {
    const state = await read(id);
    if (action === "status") return publicStatus(state);
    if (action === "disconnect") {
      await unlink(filename(id)).catch((e) => {
        if (e.code !== "ENOENT") throw e;
      });
      return {
        status: "disconnected",
        message:
          "Local session removed. This does not revoke sessions at ezCater.",
      };
    }
    const payload: Record<string, unknown> = { state, action };
    if (action === "start") {
      if (Date.now() - (state.lastStart || 0) < 60_000)
        throw new Error(
          "Please wait one minute before starting another login.",
        );
      const creds = parse(
        await readFile(
          path.resolve(
            process.env.EZCATER_PORTAL_CREDENTIALS_FILE ||
              "../scratch/ezcater_cred.env",
          ),
        ),
      );
      if (!creds.email || !creds.password)
        throw new Error(
          "Save email and password in the backend credentials file first.",
        );
      payload.email = creds.email;
      payload.password = creds.password;
      // An unfinished, expired login has no authenticated session to preserve.
      // Old Auth0 transaction cookies can otherwise produce an HTTP 400 on restart.
      if (!state.checkedAt) {
        delete state.cookies;
        delete state.challenge;
        state.status = "disconnected";
      }
      state.lastStart = Date.now();
      await save(id, state);
    } else if (action === "verify") {
      if (typeof input.code !== "string" || !/^\d{4,10}$/.test(input.code))
        throw new Error("Enter the numeric code from your email.");
      payload.code = input.code;
      payload.remember = input.remember !== false;
    } else if (action === "test" || action === "payments") {
      const date = String(input.date || "");
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        !Number.isFinite(Date.parse(date)) ||
        new Date(date).toISOString().slice(0, 10) !== date
      )
        throw new Error("Choose a valid payment sent date.");
      payload.date = date;
    } else if (action === "scrape") {
      const paymentId = String(input.paymentId || "");
      if (!/^\d{1,20}$/.test(paymentId))
        throw new Error("Choose a valid payment.");
      payload.paymentId = paymentId;
      // Server-owned path, never supplied by the browser.
      const output = path.join(storage(), "payments");
      await mkdir(output, { recursive: true, mode: 0o700 });
      payload.output = output;
    } else throw new Error("Unknown action.");
    const response = await worker(payload);
    await save(id, response.state);
    // Only return the worker's explicitly public result, never state/cookies/forms.
    const safe = { ...response.result };
    delete safe.diagnostic;
    return safe as Result;
  } finally {
    locks.delete(1);
  }
}
