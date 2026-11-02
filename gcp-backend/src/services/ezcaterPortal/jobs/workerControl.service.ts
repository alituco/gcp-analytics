import { randomUUID } from "node:crypto";
import fs from "node:fs";
import {
  chmod,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  unlink,
} from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { getPortalAccount, legacyStorageRoot } from "../config/accounts";

export const IDLE_RECONCILE_MS = 6 * 60 * 60 * 1000;
const HEARTBEAT_MS = 30_000;
const STALE_MS = 180_000;
const SCAN_MS = 1_000;
const UUID =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

export type WakeRequest = { id: string; accountKey: string };
export type WorkerStatus = {
  online: boolean;
  heartbeatAt: string | null;
  state: "starting" | "working" | "idle" | "offline";
  nextWakeAt: string | null;
  activeRunId: string | null;
};
type ActiveStatus = Omit<WorkerStatus, "online" | "state"> & {
  instanceId: string;
  state: "starting" | "working" | "idle";
};
export type WorkerControl = {
  update(status: {
    state: ActiveStatus["state"];
    activeRunId?: string | null;
    nextWakeAt?: string | null;
  }): Promise<void>;
  waitUntil(deadline: number): Promise<void>;
  wake(): void;
  close(): Promise<void>;
};

export function idleWorkerEnabled(): boolean {
  return process.env.EZCATER_PORTAL_IDLE_SCHEDULER_ENABLED === "true";
}

function controlRoot() {
  return path.join(legacyStorageRoot(), "worker-control");
}
function requestsRoot() {
  return path.join(controlRoot(), "wake");
}
function socketAddress(filename: string): string {
  // Unix socket limits apply to the supplied address, not the resolved path.
  // A checkout can have a long absolute prefix even with a short ../scratch
  // path. Both spellings still address the same socket on the shared volume.
  const relative = path.relative(process.cwd(), filename);
  const address =
    Buffer.byteLength(relative) < Buffer.byteLength(filename)
      ? relative
      : filename;
  // Leave room for the terminator on macOS as well as Linux.
  if (Buffer.byteLength(address) > 103)
    throw new Error(
      "ezCater worker socket path is too long. Set EZCATER_PORTAL_STATE_DIR to a shorter shared path.",
    );
  return address;
}
async function ensureDirectory(directory: string) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700);
}

async function syncDirectory(directory: string) {
  const handle = await open(directory, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

// A published request survives a process crash. Readers never see partial JSON.
async function atomicJson(filename: string, value: unknown) {
  const temporary = `${filename}.${randomUUID()}.tmp`;
  const handle = await open(temporary, "wx", 0o600);
  try {
    try {
      await handle.writeFile(JSON.stringify(value));
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, filename);
    await syncDirectory(path.dirname(filename));
  } finally {
    await unlink(temporary).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
  }
}

export async function writeWakeRequest(accountKey: string): Promise<void> {
  getPortalAccount(accountKey);
  await ensureDirectory(controlRoot());
  await ensureDirectory(requestsRoot());
  const request = { id: randomUUID(), accountKey };
  await atomicJson(path.join(requestsRoot(), `${request.id}.json`), request);
}

async function entries(directory: string): Promise<string[]> {
  return readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
}

export async function listWakeRequests(): Promise<WakeRequest[]> {
  const requests: WakeRequest[] = [];
  for (const name of await entries(requestsRoot())) {
    const id = name.endsWith(".json") ? name.slice(0, -5) : "";
    if (!UUID.test(id)) continue;
    try {
      const value = JSON.parse(
        await readFile(path.join(requestsRoot(), name), "utf8"),
      );
      if (value.id !== id || typeof value.accountKey !== "string") continue;
      getPortalAccount(value.accountKey);
      requests.push({ id, accountKey: value.accountKey });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      // Unrecognized local files are never commands or paths.
      if (
        error instanceof SyntaxError ||
        (error instanceof Error && !("code" in error))
      )
        continue;
      throw error;
    }
  }
  return requests.sort((a, b) => a.id.localeCompare(b.id));
}

export async function acknowledgeWakeRequests(
  requests: WakeRequest[],
): Promise<void> {
  for (const request of requests) {
    if (!UUID.test(request.id)) throw new Error("Invalid worker wake request.");
    getPortalAccount(request.accountKey);
  }
  for (const { id } of requests) {
    await unlink(path.join(requestsRoot(), `${id}.json`)).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      },
    );
  }
  if (requests.length) await syncDirectory(requestsRoot());
}

function offline(): WorkerStatus {
  return {
    online: false,
    state: "offline",
    heartbeatAt: null,
    nextWakeAt: null,
    activeRunId: null,
  };
}

function parseStatus(value: unknown, id: string): ActiveStatus | null {
  if (!value || typeof value !== "object") return null;
  const status = value as ActiveStatus;
  if (
    status.instanceId !== id ||
    !["starting", "working", "idle"].includes(status.state)
  )
    return null;
  if (typeof status.heartbeatAt !== "string") return null;
  const age = Date.now() - Date.parse(status.heartbeatAt);
  if (!Number.isFinite(age) || age < -30_000 || age >= STALE_MS) return null;
  if (
    status.nextWakeAt !== null &&
    (typeof status.nextWakeAt !== "string" ||
      !Number.isFinite(Date.parse(status.nextWakeAt)))
  )
    return null;
  if (status.activeRunId !== null && typeof status.activeRunId !== "string")
    return null;
  return status;
}

// The socket proves the writer is still alive; a fresh leftover file cannot
// masquerade as a healthy worker after a crash. Each instance owns only its files.
function probeInstance(root: string, id: string): Promise<ActiveStatus | null> {
  return new Promise((resolve) => {
    const socket = net.createConnection(
      socketAddress(path.join(root, `${id}.sock`)),
    );
    let data = "";
    let done = false;
    const finish = (status: ActiveStatus | null) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(status);
    };
    socket.setTimeout(1_000, () => finish(null));
    socket.on("error", () => finish(null));
    socket.on("data", (chunk: Buffer) => {
      data += chunk.toString("utf8");
      if (data.length > 4096) finish(null);
    });
    socket.on("end", () => {
      try {
        finish(parseStatus(JSON.parse(data), id));
      } catch {
        finish(null);
      }
    });
  });
}

// Health can be stale or unresponsive while a process still owns its browser
// sessions. A listening socket remains owned even when that process is paused.
// Only a definitely absent/dead socket permits replacement; uncertain failures
// fail closed rather than admitting another daemon.
async function otherOwnerExists(root: string, ownId: string): Promise<boolean> {
  const candidates = (await entries(root)).filter(
    (name) =>
      name.endsWith(".sock") &&
      UUID.test(name.slice(0, -5)) &&
      name.slice(0, -5) !== ownId,
  );
  const owners = await Promise.all(
    candidates.map(
      (name) =>
        new Promise<boolean>((resolve, reject) => {
          const socket = net.createConnection(
            socketAddress(path.join(root, name)),
          );
          let finished = false;
          const finish = (owned?: boolean) => {
            if (finished) return;
            finished = true;
            socket.destroy();
            if (owned === undefined)
              reject(
                new Error("Cannot safely verify ezCater worker ownership."),
              );
            else resolve(owned);
          };
          socket.once("connect", () => finish(true));
          socket.on("error", (error: NodeJS.ErrnoException) => {
            finish(
              error.code === "ENOENT" || error.code === "ECONNREFUSED"
                ? false
                : undefined,
            );
          });
          socket.setTimeout(1_000, () => finish());
        }),
    ),
  );
  return owners.some(Boolean);
}

async function liveInstances(root: string): Promise<ActiveStatus[]> {
  const candidates = (await entries(root)).filter(
    (name) => name.endsWith(".json") && UUID.test(name.slice(0, -5)),
  );
  const statuses = await Promise.all(
    candidates.map(async (name) => {
      const id = name.slice(0, -5);
      try {
        if (
          !parseStatus(
            JSON.parse(await readFile(path.join(root, name), "utf8")),
            id,
          )
        )
          return null;
        return probeInstance(root, id);
      } catch (error) {
        if (
          error instanceof SyntaxError ||
          (error as NodeJS.ErrnoException).code === "ENOENT"
        )
          return null;
        throw error;
      }
    }),
  );
  return statuses.filter((status): status is ActiveStatus => status !== null);
}

export async function readWorkerStatus(): Promise<WorkerStatus> {
  const statuses = await liveInstances(controlRoot());
  const current = statuses.sort((a, b) =>
    b.heartbeatAt!.localeCompare(a.heartbeatAt!),
  )[0];
  if (!current) return offline();
  return {
    online: true,
    state: current.state,
    heartbeatAt: current.heartbeatAt,
    activeRunId: current.activeRunId,
    nextWakeAt: current.nextWakeAt,
  };
}

export async function createWorkerControl(): Promise<WorkerControl> {
  const root = controlRoot();
  const requests = requestsRoot();
  await ensureDirectory(root);
  await ensureDirectory(requests);
  const id = randomUUID();
  const statusPath = path.join(root, `${id}.json`);
  const socketPath = path.join(root, `${id}.sock`);
  const address = socketAddress(socketPath);
  let status: ActiveStatus = {
    instanceId: id,
    state: "starting",
    heartbeatAt: null,
    activeRunId: null,
    nextWakeAt: null,
  };
  let closed = false;
  let writes = Promise.resolve();
  const waiters = new Set<() => void>();
  const wake = () => {
    for (const resolve of [...waiters]) resolve();
  };
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    // A healthcheck may exit while the response is being written. Install its
    // error handler before writing so a disconnected probe cannot stop work.
    socket.on("error", () => {
      sockets.delete(socket);
      socket.destroy();
    });
    socket.on("close", () => sockets.delete(socket));
    socket.setTimeout(1_000, () => socket.destroy());
    socket.end(JSON.stringify(status));
  });
  const writeStatus = (nextStatus?: Parameters<WorkerControl["update"]>[0]) => {
    const next = writes
      .catch(() => undefined)
      .then(async () => {
        if (closed) return;
        if (nextStatus)
          status = {
            ...status,
            state: nextStatus.state,
            activeRunId: nextStatus.activeRunId ?? null,
            nextWakeAt: nextStatus.nextWakeAt ?? null,
          };
        const snapshot = { ...status, heartbeatAt: new Date().toISOString() };
        await atomicJson(statusPath, snapshot);
        status = snapshot;
      });
    writes = next;
    return next;
  };
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(address, () => {
      server.off("error", reject);
      resolve();
    });
  });
  let watcher: fs.FSWatcher | undefined;
  let heartbeat: NodeJS.Timeout | undefined;
  let scanner: NodeJS.Timeout | undefined;
  const close = async () => {
    if (closed) return;
    closed = true;
    wake();
    if (heartbeat) clearInterval(heartbeat);
    if (scanner) clearInterval(scanner);
    watcher?.close();
    await writes.catch(() => undefined);
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await unlink(statusPath).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    await unlink(socketPath).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
  };
  try {
    await chmod(socketPath, 0o600);
    await writeStatus();
    if (await otherOwnerExists(root, id)) {
      throw new Error("Another ezCater worker is already running.");
    }
    let scanning = false;
    const scan = () => {
      if (scanning || closed) return;
      scanning = true;
      void listWakeRequests()
        .then((items) => {
          if (items.length) wake();
        })
        .catch(wake)
        .finally(() => {
          scanning = false;
        });
    };
    try {
      watcher = fs.watch(requests, scan);
      watcher.on("error", () => {
        watcher?.close();
        watcher = undefined;
      });
    } catch {
      /* The local scan below also handles unavailable/lost watch events. */
    }
    heartbeat = setInterval(() => {
      void writeStatus().catch(wake);
    }, HEARTBEAT_MS);
    scanner = setInterval(scan, SCAN_MS);
    heartbeat.unref();
    scanner.unref();
    return {
      async update(next) {
        if (closed) return;
        await writeStatus(next);
      },
      waitUntil(deadline) {
        if (closed || deadline <= Date.now()) return Promise.resolve();
        return new Promise<void>((resolve) => {
          const finish = () => {
            clearTimeout(timer);
            waiters.delete(finish);
            resolve();
          };
          const timer = setTimeout(
            finish,
            Math.min(deadline - Date.now(), 2_147_483_647),
          );
          waiters.add(finish);
          // Register before inspecting the directory so publication cannot fall
          // into a gap between the initial read and installing a wake listener.
          void listWakeRequests()
            .then((items) => {
              if (items.length || closed) finish();
            })
            .catch(finish);
        });
      },
      wake,
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
