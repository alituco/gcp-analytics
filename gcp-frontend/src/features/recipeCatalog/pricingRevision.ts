import { ApiError, apiGet } from "@/src/lib/api/client";

const channelName = "mooyah-recipe-pricing";

function openChannel() {
  try {
    return typeof window !== "undefined" && window.BroadcastChannel
      ? new window.BroadcastChannel(channelName)
      : null;
  } catch {
    // A browser can block cross-tab messages. Focus checks still work.
    return null;
  }
}

// Other tabs must recheck the current user's revision. Never broadcast prices,
// account information, or even an unverified revision from a different tab.
export function notifyPricingChange() {
  const channel = openChannel();
  try {
    channel?.postMessage("changed");
  } catch {
    // Messaging must never make a committed change look like a failed save.
  } finally {
    channel?.close();
  }
}

export async function getPricingRevision(signal: AbortSignal) {
  const result = await apiGet<{ revision: string | null }>(
    "/api/recipe-catalog/mooyah/pricing-revision",
    signal,
  );
  return typeof result?.revision === "string" && result.revision
    ? result.revision
    : null;
}

// One subscription per authorized viewer. Keep the baseline across cancelled
// edits, but ignore late responses after editing starts or the user changes.
export function watchPricingRevision(
  previous: { current: string | null },
  refresh: () => void,
  read = getPricingRevision,
) {
  const controller = new AbortController();
  const channel = openChannel();
  let denied = false;
  let missingBaseline = false;
  let pending = false;
  let changedDuringRead = false;

  async function check() {
    if (controller.signal.aborted || pending) return;
    pending = true;
    try {
      const revision = await read(controller.signal);
      if (controller.signal.aborted) return;
      if (revision === null) {
        missingBaseline = previous.current === null;
        return;
      }
      const changed =
        denied ||
        missingBaseline ||
        (previous.current !== null && previous.current !== revision);
      if (changed && document.hidden) return;
      denied = false;
      missingBaseline = false;
      previous.current = revision;
      if (changed) refresh();
    } catch (error) {
      // The queue may have loaded before an import while the baseline was
      // unavailable. Revalidate once when a revision is available again.
      missingBaseline = previous.current === null;
      // Let the protected data requests clear revoked access. A transient
      // failure or unavailable revision alone should not wipe the page.
      if (
        !controller.signal.aborted &&
        !denied &&
        error instanceof ApiError &&
        [401, 403].includes(error.status)
      ) {
        denied = true;
        refresh();
      }
    } finally {
      pending = false;
      if (changedDuringRead) {
        changedDuringRead = false;
        onFocus();
      }
    }
  }
  function onFocus() {
    if (!document.hidden) void check();
  }
  function onChange() {
    if (pending) changedDuringRead = true;
    else onFocus();
  }
  if (channel) channel.onmessage = onChange;
  window.addEventListener("focus", onFocus);
  document.addEventListener("visibilitychange", onChange);
  void check();
  return () => {
    controller.abort();
    window.removeEventListener("focus", onFocus);
    document.removeEventListener("visibilitychange", onChange);
    channel?.close();
  };
}
