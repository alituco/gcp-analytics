import { spawn } from "node:child_process";
import {
  randomBytes,
  randomUUID,
  createCipheriv,
  createDecipheriv,
} from "node:crypto";
import { mkdir, readFile, writeFile, rename, unlink } from "node:fs/promises";
import path from "node:path";
import { parse } from "dotenv";
import { portalEnabled } from "../config/runtime";
import { diagnostic } from "../diagnostics";
import {
  accountStorage,
  getPortalAccount,
  legacyStorageRoot,
} from "../config/accounts";
import {
  browserLoginStep,
  closeLoginBrowser,
  loginOwner,
} from "./browserLogin.service";

type State = {
  status?: string;
  checkedAt?: number;
  lastStart?: number;
  challenge?: { created: number };
  loginJob?: {
    id: string;
    phase: "http" | "browser";
    created: number;
    owner?: string;
  };
  pendingVerification?: { code: string; remember: boolean };
  loginError?: string;
  [key: string]: unknown;
};
export type Result = {
  status: string;
  message?: string;
  error?: string;
  [key: string]: unknown;
};
const locks = new Set<string>();
// Legacy helper retained for offline maintenance; new work requires accountStorage.
export const storage = legacyStorageRoot;
export function enabled() {
  return portalEnabled();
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
async function key(accountKey: string) {
  const directory = accountStorage(accountKey);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const filename = path.join(directory, "encryption.key");
  try {
    await writeFile(filename, randomBytes(32), { flag: "wx", mode: 0o600 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  return readFile(filename);
}
function filename(accountKey: string) {
  return path.join(accountStorage(accountKey), "portal.enc");
}

async function pinnedIdentity(accountKey: string): Promise<string | undefined> {
  try {
    const value = JSON.parse(
      await readFile(
        path.join(accountStorage(accountKey), "identity.json"),
        "utf8",
      ),
    );
    if (
      typeof value.portalAccountId !== "string" ||
      !/^\d{1,20}$/.test(value.portalAccountId)
    )
      throw new Error("Invalid saved portal account identity.");
    return value.portalAccountId;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function bindIdentity(accountKey: string, state: State) {
  if (!state.portalAccountId) return;
  if (
    typeof state.portalAccountId !== "string" ||
    !/^\d{1,20}$/.test(state.portalAccountId)
  )
    throw new Error("Invalid portal account identity.");
  const file = path.join(accountStorage(accountKey), "identity.json");
  try {
    await writeFile(
      file,
      JSON.stringify({ portalAccountId: state.portalAccountId }),
      { flag: "wx", mode: 0o600 },
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  if ((await pinnedIdentity(accountKey)) !== state.portalAccountId)
    throw new Error("Saved session has an unexpected ezCater portal identity.");
}

export function validateAccountState(accountKey: string, state: State) {
  const account = getPortalAccount(accountKey);
  if (state.accountKey && state.accountKey !== accountKey)
    throw new Error("Saved session belongs to another ezCater account.");
  if (
    state.portalAccountId &&
    account.expectedPortalAccountId &&
    state.portalAccountId !== account.expectedPortalAccountId
  )
    throw new Error("Saved session has an unexpected ezCater portal identity.");
}

// Explicit upgrade. Preserve the old file and never replace a scoped session.
// Run once while the API and worker are stopped during migration.
async function adoptRustySession(source: string) {
  if (!enabled()) throw new Error("Staging connector is disabled.");
  const accountKey = "rusty_taco";
  try {
    const state = decrypt(
      await readFile(source),
      await readFile(path.join(legacyStorageRoot(), "encryption.key")),
    );
    validateAccountState(accountKey, state);
    state.accountKey = accountKey;
    const data = encrypt(state, await key(accountKey));
    await writeFile(filename(accountKey), data, { flag: "wx", mode: 0o600 });
    return true;
  } catch (error) {
    if (
      ["ENOENT", "EEXIST"].includes(
        String((error as NodeJS.ErrnoException).code),
      )
    )
      return false;
    throw error;
  }
}
export async function adoptSharedRustySession() {
  return adoptRustySession(path.join(legacyStorageRoot(), "portal.enc"));
}
export async function adoptLegacySession(id: number) {
  if (!Number.isSafeInteger(id) || id < 1) throw new Error("Invalid user.");
  return adoptRustySession(path.join(legacyStorageRoot(), `admin-${id}.enc`));
}
async function read(accountKey: string): Promise<State> {
  const k = await key(accountKey);
  try {
    const state = decrypt(await readFile(filename(accountKey)), k);
    validateAccountState(accountKey, state);
    const pinned = await pinnedIdentity(accountKey);
    if (pinned && state.portalAccountId && pinned !== state.portalAccountId)
      throw new Error(
        "Saved session has an unexpected ezCater portal identity.",
      );
    return state;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw e;
  }
}
async function save(accountKey: string, state: State) {
  validateAccountState(accountKey, state);
  await key(accountKey);
  await bindIdentity(accountKey, state);
  const temp = filename(accountKey) + ".tmp";
  await writeFile(
    temp,
    encrypt({ ...state, accountKey }, await key(accountKey)),
    { mode: 0o600 },
  );
  await rename(temp, filename(accountKey));
}
export function accountCredentials(
  accountKey: string,
  credentials: Record<string, string>,
) {
  const account = getPortalAccount(accountKey);
  const email = credentials[`${account.credentialPrefix}_email`];
  const password = credentials[`${account.credentialPrefix}_password`];
  if (!email || !password)
    throw new Error(
      "Save email and password for the selected account in the backend credentials file first.",
    );
  return { email, password };
}
export function publicStatus(state: State): Result {
  const expired =
    state.challenge && Date.now() / 1000 - state.challenge.created > 600;
  return {
    status: expired ? "reconnect_required" : state.status || "disconnected",
    portalAccountId:
      typeof state.portalAccountId === "string" ? state.portalAccountId : null,
    checkedAt: state.checkedAt
      ? new Date(state.checkedAt * 1000).toISOString()
      : null,
    ...(state.loginError ? { message: state.loginError } : {}),
    ...(state.challenge
      ? {
          verificationRequestedAt: new Date(
            state.challenge.created * 1000,
          ).toISOString(),
        }
      : {}),
  };
}
export async function runPortalHttpCommand(
  payload: Record<string, unknown>,
): Promise<{ state: State; result: Result }> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.env.EZCATER_PORTAL_PYTHON || "python3",
      [path.resolve(__dirname, "../scraping/portal_http_worker.py")],
      {
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    let output = "";
    let settled = false;
    const fail = (code = "REQUEST_FAILED") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill();
      diagnostic(
        {
          accountKey: String(payload.accountKey || ""),
          paymentId: String(payload.paymentId || ""),
          stage: String(payload.action || "http"),
        },
        code,
      );
      reject(
        new Error(
          "Portal request stopped or timed out. Check connection before retrying.",
        ),
      );
    };
    const timer = setTimeout(
      () => fail("TIMEOUT"),
      payload.action === "scrape" ? 600_000 : 110_000,
    );
    child.on("error", () => fail("CONFIGURATION_FAILED"));
    child.stdin.on("error", () => fail());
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

async function credentialsFor(accountKey: string) {
  return accountCredentials(
    accountKey,
    parse(
      await readFile(
        path.resolve(
          process.env.EZCATER_PORTAL_CREDENTIALS_FILE ||
            "../scratch/ezcater_cred.env",
        ),
        "utf8",
      ),
    ),
  );
}

/** Each step runs on the worker, under the same account lock as scraping. */
async function advanceLogin(accountKey: string, state: State): Promise<Result> {
  const job = state.loginJob;
  if (!job) {
    closeLoginBrowser(accountKey);
    return publicStatus(state);
  }
  const fail = async (message: string) => {
    closeLoginBrowser(accountKey);
    delete state.loginJob;
    delete state.pendingVerification;
    delete state.challenge;
    state.status = "reconnect_required";
    state.loginError = message;
    await save(accountKey, state);
    return publicStatus(state);
  };
  if (Date.now() - job.created > 15 * 60_000)
    return fail("Login expired. Connect again.");
  try {
    const expectedPortalAccountId =
      getPortalAccount(accountKey).expectedPortalAccountId ||
      (await pinnedIdentity(accountKey));
    if (!expectedPortalAccountId)
      return fail("Configure the portal account identity before connecting.");
    if (job.phase === "http") {
      if (
        state.challenge &&
        publicStatus(state).status === "reconnect_required"
      )
        return fail("Verification expired. Connect again.");
      if (
        state.status === "verification_required" &&
        !state.pendingVerification
      )
        return publicStatus(state);
      const verification = state.pendingVerification;
      delete state.pendingVerification;
      // Consume codes before external I/O, so a restarted worker cannot replay one.
      await save(accountKey, state);
      const response = await runPortalHttpCommand({
        action: verification ? "verify" : "start",
        accountKey,
        expectedPortalAccountId,
        state,
        ...(verification || (await credentialsFor(accountKey))),
      });
      if (response.result.status === "connected" && !response.result.error) {
        delete response.state.loginJob;
        delete response.state.pendingVerification;
        delete response.state.loginError;
        await save(accountKey, response.state);
        return publicStatus(response.state);
      }
      if (
        response.result.status === "verification_required" &&
        !response.result.error
      ) {
        await save(accountKey, { ...response.state, loginJob: job });
        return publicStatus(response.state);
      }
      const fallback =
        response.result.errorKind === "browser_required" ||
        response.result.errorKind === "auth_required" ||
        /HTTP 400/.test(String(response.result.error || "")) ||
        (!response.result.error &&
          response.result.status === "reconnect_required");
      if (!fallback)
        return fail("Login failed. Check credentials or try again later.");
      job.phase = "browser";
      state.status = "connecting";
      delete state.challenge;
      await save(accountKey, state);
      return publicStatus(state);
    }
    if (job.owner && job.owner !== loginOwner)
      return fail("Login worker restarted. Connect again.");
    const starting = !job.owner;
    job.owner = loginOwner;
    const verification = state.pendingVerification;
    delete state.pendingVerification;
    await save(accountKey, state);
    const result = await browserLoginStep(accountKey, job.id, {
      action: starting ? "start" : verification ? "verify" : "status",
      expectedPortalAccountId,
      ...(starting ? await credentialsFor(accountKey) : {}),
      ...verification,
    });
    if (result.status === "connected" && result.state && !result.error) {
      // Browser response was verified via HTTP; enforce durable account pin too.
      await save(accountKey, { ...result.state, lastStart: state.lastStart });
      closeLoginBrowser(accountKey);
      return publicStatus(result.state);
    }
    if (result.status === "reconnect_required" || result.error)
      return fail(result.error || "Login ended. Connect again.");
    if (
      ![
        "connecting",
        "verifying",
        "verification_required",
        "browser_attention_required",
      ].includes(result.status)
    )
      return fail("Unexpected login step. Connect again.");
    state.status = result.status;
    if (result.status === "verification_required" && !state.challenge)
      state.challenge = { created: Date.now() / 1000 };
    await save(accountKey, state);
    return publicStatus(state);
  } catch {
    return fail(
      "Login could not finish. Check browser setup and connect again.",
    );
  }
}

export async function connectionAction(
  accountKey: string,
  id: number,
  action: string,
  input: Record<string, unknown> = {},
): Promise<Result> {
  if (!enabled())
    throw new Error("ezCater connection is disabled outside the staging test.");
  const account = getPortalAccount(accountKey);
  if (!Number.isSafeInteger(id) || id < 1) throw new Error("Invalid user.");
  if (action === "status") {
    try {
      return publicStatus(await read(accountKey));
    } catch {
      return {
        status: "reconnect_required",
        checkedAt: null,
        message: "Clear this account's local session and reconnect.",
      };
    }
  }
  if (locks.has(accountKey))
    throw new Error("A connection request is already running.");
  locks.add(accountKey);
  try {
    if (action === "disconnect") {
      await key(accountKey);
      await writeFile(
        path.join(accountStorage(accountKey), "login-disabled"),
        "manual",
        { mode: 0o600 },
      );
      await unlink(filename(accountKey)).catch((e) => {
        if (e.code !== "ENOENT") throw e;
      });
      return {
        status: "disconnected",
        message:
          "Disconnected. Existing data was retained. Connect to enable scraping again.",
      };
    }
    const state = await read(accountKey);
    if (action === "login_tick") return advanceLogin(accountKey, state);
    if (action === "start" || action === "recover") {
      if (state.loginJob) return publicStatus(state);
      if (action === "recover") {
        try {
          await readFile(
            path.join(accountStorage(accountKey), "login-disabled"),
          );
          return publicStatus(state);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        // One automatic recovery per incident. Explicit Connect resets the job.
        if (state.loginError || Date.now() - (state.lastStart || 0) < 60_000)
          return publicStatus(state);
      } else if (Date.now() - (state.lastStart || 0) < 60_000) {
        throw new Error(
          "Please wait one minute before starting another login.",
        );
      }
      await credentialsFor(accountKey);
      await unlink(
        path.join(accountStorage(accountKey), "login-disabled"),
      ).catch((e) => {
        if (e.code !== "ENOENT") throw e;
      });
      const next: State = {
        accountKey,
        portalAccountId: state.portalAccountId,
        status: "connecting",
        lastStart: Date.now(),
        loginJob: { id: randomUUID(), phase: "http", created: Date.now() },
      };
      await save(accountKey, next);
      return {
        ...publicStatus(next),
        message: "Connecting. Progress will update automatically.",
      };
    }
    if (action === "verify" && state.loginJob) {
      if (state.status !== "verification_required" || state.pendingVerification)
        throw new Error("Choose a connection waiting for an email code.");
      if (publicStatus(state).status !== "verification_required")
        throw new Error(
          "Enter the code after reconnecting; this challenge expired.",
        );
      if (typeof input.code !== "string" || !/^\d{4,10}$/.test(input.code))
        throw new Error("Enter the numeric code from your email.");
      state.pendingVerification = {
        code: input.code,
        remember: input.remember !== false,
      };
      state.status = "verifying";
      await save(accountKey, state);
      return { ...publicStatus(state), message: "Verifying code…" };
    }
    const payload: Record<string, unknown> = {
      state,
      action,
      accountKey,
      expectedPortalAccountId:
        account.expectedPortalAccountId ||
        (await pinnedIdentity(accountKey)) ||
        state.portalAccountId,
    };
    if (action === "verify") {
      if (typeof input.code !== "string" || !/^\d{4,10}$/.test(input.code))
        throw new Error("Enter the numeric code from your email.");
      payload.code = input.code;
      payload.remember = input.remember !== false;
    } else if (action === "inspect" || action === "inventory") {
      // Read-only commissioning diagnostic; not exposed as a public route.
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
      const output = path.join(accountStorage(accountKey), "payments");
      await mkdir(output, { recursive: true, mode: 0o700 });
      payload.output = output;
    } else throw new Error("Unknown action.");
    const response = await runPortalHttpCommand(payload);
    if (response.result.error)
      diagnostic(
        { accountKey, paymentId: String(input.paymentId || ""), stage: action },
        String(response.result.errorKind || "EXTRACTION_FAILED"),
      );
    await save(accountKey, response.state);
    // Only return the worker's explicitly public result, never state/cookies/forms.
    const safe = { ...response.result };
    delete safe.diagnostic;
    return safe as Result;
  } finally {
    locks.delete(accountKey);
  }
}

// Local manual-browser commissioning only; deliberately not an HTTP action.
// Stop both API and worker before using this helper so no other process writes
// the session. This is a local commissioning tool, not an in-app login endpoint.
export async function importBrowserSession(accountKey: string, state: State) {
  if (!enabled()) throw new Error("Staging connector is disabled.");
  const account = getPortalAccount(accountKey);
  validateAccountState(accountKey, state);
  const previous = await read(accountKey);
  const response = await runPortalHttpCommand({
    action: "identity",
    accountKey,
    expectedPortalAccountId:
      account.expectedPortalAccountId ||
      (await pinnedIdentity(accountKey)) ||
      previous.portalAccountId,
    state: { ...state, accountKey, status: "connected" },
  });
  if (response.result.error)
    throw new Error(
      "Browser session identity could not be verified for this account.",
    );
  await save(accountKey, response.state);
  return publicStatus(response.state);
}
