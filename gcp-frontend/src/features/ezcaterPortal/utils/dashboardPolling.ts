import type { Dashboard } from "../api/types";

export const DASHBOARD_POLL_MS = 5000;
export const STARTING_POLL_WINDOW_MS = 120000;

export function workerAvailable(worker: Dashboard["worker"]): boolean {
  return worker.state ? worker.state !== "offline" : worker.online;
}

export function workerLabel(worker: Dashboard["worker"]): string {
  return worker.state
    ? worker.state.charAt(0).toUpperCase() + worker.state.slice(1)
    : worker.online
      ? "Online"
      : "Offline";
}

function hasActiveWork(dashboard: Dashboard, now: number): boolean {
  return (
    dashboard.worker.state === "working" ||
    dashboard.runs.some(
      (run) =>
        run.status === "running" ||
        (run.status === "queued" &&
          (!run.notBefore || Date.parse(run.notBefore) <= now)),
    ) ||
    [
      "connecting",
      "verifying",
      "verification_required",
      "browser_attention_required",
    ].includes(dashboard.connection.status) ||
    (dashboard.notifications.enabled &&
      dashboard.notifications.transportReady &&
      dashboard.emailHistory.some(
        (email) =>
          email.status === "pending" &&
          email.attempts < 3 &&
          dashboard.alerts.some(
            (alert) => alert.id === email.id && !alert.resolvedAt,
          ),
      ))
  );
}

type PollingOptions = {
  // A superseded read returns null; it must not replace the displayed account.
  load: () => Promise<Dashboard | null>;
  onDashboard: (dashboard: Dashboard) => void;
  onError: (error: unknown) => void;
  isPaused: () => boolean;
  isVisible: () => boolean;
  now: () => number;
  setTimer: (callback: () => void, delay: number) => number;
  clearTimer: (id: number) => void;
};

/** Only active work polls. Idle authenticated requests would still wake the DB. */
export function createDashboardPolling(options: PollingOptions) {
  let dashboard: Dashboard | null = null;
  let timer: number | null = null;
  let disposed = false;
  let pending = false;
  let refreshAfterPending = false;
  let graceUntil = 0;
  let startingUntil = 0;
  let offlineUntil = 0;
  let errorUntil = 0;
  let observedWakeAt: string | null = null;

  function clearTimer() {
    if (timer !== null) options.clearTimer(timer);
    timer = null;
  }

  function schedule() {
    clearTimer();
    if (disposed) return;
    const now = options.now();
    let delay: number | null = null;
    if (!dashboard) {
      // Before the first response, the backend mode is unknown. Failed initial
      // requests get the same finite recovery window as known idle-mode reads.
      if (options.isVisible() && (!errorUntil || now < errorUntil))
        delay = DASHBOARD_POLL_MS;
    } else if (!dashboard.worker.state) {
      // Keep the old five-second behavior when the backend flag is disabled.
      delay = DASHBOARD_POLL_MS;
    } else if (options.isVisible()) {
      if (errorUntil) {
        // A stale successful snapshot must not poll a failed API forever.
        if (now < errorUntil) delay = DASHBOARD_POLL_MS;
      } else if (dashboard.worker.state === "offline") {
        // Queued jobs and old login challenges do not prove a worker is alive.
        // Once recovery expires, even cached deadlines wait for user refresh.
        if (
          now < offlineUntil &&
          (hasActiveWork(dashboard, now) || now < graceUntil)
        )
          delay = DASHBOARD_POLL_MS;
      } else if (dashboard.worker.state === "starting") {
        // Pending jobs or old login state cannot extend a stalled startup.
        if (now < startingUntil) delay = DASHBOARD_POLL_MS;
      } else if (hasActiveWork(dashboard, now) || now < graceUntil) {
        delay = DASHBOARD_POLL_MS;
      } else {
        const nextWakeAt = dashboard.worker.nextWakeAt;
        if (nextWakeAt && nextWakeAt !== observedWakeAt) {
          const wakeAt = Date.parse(nextWakeAt);
          if (Number.isFinite(wakeAt)) delay = Math.max(0, wakeAt - now);
        }
        // Future queued jobs alone do not keep polling while they wait.
        for (const run of dashboard.runs) {
          const due = run.notBefore ? Date.parse(run.notBefore) : NaN;
          if (run.status === "queued" && due > now)
            delay = Math.min(delay ?? Infinity, due - now);
        }
      }
    }
    if (delay === null) return;
    // Browsers clamp larger timeouts to 1ms. Re-evaluate long deadlines locally.
    const boundedDelay = Math.min(delay, 2147483647);
    timer = options.setTimer(() => {
      timer = null;
      if (delay! > boundedDelay) {
        schedule();
        return;
      }
      const nextWakeAt = dashboard?.worker.nextWakeAt;
      if (
        nextWakeAt &&
        nextWakeAt !== observedWakeAt &&
        Date.parse(nextWakeAt) <= options.now()
      ) {
        observedWakeAt = nextWakeAt;
        graceUntil = options.now() + STARTING_POLL_WINDOW_MS;
      }
      void read();
    }, boundedDelay);
  }

  async function read() {
    if (disposed) return;
    clearTimer();
    if (!options.isVisible() && (!dashboard || dashboard.worker.state)) return;
    if (pending || options.isPaused()) {
      refreshAfterPending = true;
      if (!pending) schedule();
      return;
    }
    refreshAfterPending = false;
    pending = true;
    try {
      const next = await options.load();
      if (disposed || !next) return;
      errorUntil = 0;
      if (next.worker.state === "offline") {
        if (dashboard?.worker.state !== "offline")
          offlineUntil = options.now() + STARTING_POLL_WINDOW_MS;
      } else {
        offlineUntil = 0;
      }
      if (next.worker.state === "starting") {
        if (dashboard?.worker.state !== "starting")
          startingUntil = options.now() + STARTING_POLL_WINDOW_MS;
      } else {
        startingUntil = 0;
      }
      dashboard = next;
      if (hasActiveWork(next, options.now())) graceUntil = 0;
      options.onDashboard(next);
    } catch (error) {
      if (!disposed) {
        if (!errorUntil) errorUntil = options.now() + STARTING_POLL_WINDOW_MS;
        options.onError(error);
      }
    } finally {
      pending = false;
      if (refreshAfterPending && !disposed) {
        refreshAfterPending = false;
        void read();
      } else {
        schedule();
      }
    }
  }

  function refresh(afterAction = false) {
    // Only an explicit refresh/focus/action opens a new recovery window.
    // Automatic reads, including a deferred read, cannot extend it.
    const until = options.now() + STARTING_POLL_WINDOW_MS;
    if (afterAction) graceUntil = until;
    if (dashboard?.worker.state === "offline") offlineUntil = until;
    if (dashboard?.worker.state === "starting") startingUntil = until;
    if (errorUntil) errorUntil = until;
    return read();
  }

  return {
    refresh,
    visibilityChanged() {
      if (options.isVisible()) void refresh();
      else if (!dashboard || dashboard.worker.state) clearTimer();
    },
    dispose() {
      disposed = true;
      clearTimer();
    },
  };
}
