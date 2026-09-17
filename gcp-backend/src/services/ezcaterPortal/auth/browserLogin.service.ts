import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { accountStorage } from "../config/accounts";
import {
  browserHostConfigured,
  browserHostStep,
} from "./browserHostClient.service";

export const loginOwner = randomUUID();
type Reply = {
  status: string;
  error?: string;
  state?: Record<string, unknown>;
};
type Browser = {
  id: string;
  child: ChildProcessWithoutNullStreams;
  pending?: { resolve: (reply: Reply) => void; reject: (error: Error) => void };
};
const browsers = new Map<string, Browser>();
const hostBrowsers = new Map<string, string>();

export function closeLoginBrowser(accountKey: string) {
  const hostId = hostBrowsers.get(accountKey);
  if (hostId) {
    hostBrowsers.delete(accountKey);
    // Host also has a 15-minute lifetime if shutdown/network loss prevents close.
    void browserHostStep(accountKey, hostId, { action: "close" }).catch(
      () => {},
    );
  }
  const browser = browsers.get(accountKey);
  if (!browser) return;
  browsers.delete(accountKey);
  browser.pending?.reject(new Error("Browser login stopped. Connect again."));
  browser.pending = undefined;
  browser.child.stdin.end();
  // Python exits its SB context on EOF; hard-stop the isolated process group
  // if Chrome hangs during cleanup.
  const timer = setTimeout(() => {
    try {
      if (browser.child.pid) process.kill(-browser.child.pid, "SIGKILL");
    } catch {
      /* already closed */
    }
  }, 5000);
  timer.unref();
}
export function closeLoginBrowsers() {
  for (const key of new Set([...browsers.keys(), ...hostBrowsers.keys()]))
    closeLoginBrowser(key);
}

export async function browserLoginStep(
  accountKey: string,
  id: string,
  input: Record<string, unknown>,
): Promise<Reply> {
  if (browserHostConfigured()) {
    hostBrowsers.set(accountKey, id);
    return browserHostStep(accountKey, id, input);
  }
  if (process.env.NODE_ENV === "production")
    throw new Error(
      "Configure EZCATER_BROWSER_HOST_URL for the existing VPS browser service.",
    );
  let browser = browsers.get(accountKey);
  if (browser && browser.id !== id) {
    closeLoginBrowser(accountKey);
    throw new Error("Previous browser is closing. Connect again shortly.");
  }
  if (!browser) {
    if (input.action !== "start")
      throw new Error("Browser session ended. Connect again.");
    const child = spawn(
      process.env.EZCATER_PORTAL_PYTHON || "python3",
      ["-u", path.join(__dirname, "../scraping/browser_login.py")],
      { stdio: ["pipe", "pipe", "pipe"], detached: true },
    );
    browser = { id, child };
    browsers.set(accountKey, browser);
    const owned = browser;
    child.stderr.resume();
    createInterface({ input: child.stdout }).on("line", (line) => {
      if (!owned.pending) return;
      const pending = owned.pending;
      owned.pending = undefined;
      try {
        if (line.length > 2_000_000) throw new Error();
        pending.resolve(JSON.parse(line));
      } catch {
        pending.reject(
          new Error("Browser login response failed. Connect again."),
        );
      }
    });
    const ended = () => {
      if (browsers.get(accountKey) === owned) browsers.delete(accountKey);
      owned.pending?.reject(new Error("Browser session ended. Connect again."));
      owned.pending = undefined;
    };
    child.on("error", ended);
    child.on("close", ended);
    child.stdin.on("error", ended);
  }
  if (browser.pending) throw new Error("Browser login is already working.");
  const owned = browser;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      closeLoginBrowser(accountKey);
      reject(new Error("Browser login timed out. Connect again."));
    }, 90000);
    owned.pending = {
      resolve: (reply) => {
        clearTimeout(timer);
        resolve(reply);
      },
      reject: (error) => {
        clearTimeout(timer);
        reject(error);
      },
    };
    owned.child.stdin.write(
      JSON.stringify({
        ...input,
        accountKey,
        profile: path.join(
          accountStorage(accountKey),
          "automated-browser-profile",
        ),
      }) + "\n",
    );
  });
}
