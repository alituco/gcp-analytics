// A shared notice keeps existing page guards closed during a temporary outage,
// without turning an unavailable authentication service into a logged-out user.
const unavailableChecks = new Set<symbol>();
const listeners = new Set<() => void>();

export function setAuthUnavailable(key: symbol, unavailable: boolean): void {
  if (unavailable) unavailableChecks.add(key);
  else unavailableChecks.delete(key);
  for (const listener of listeners) listener();
}

export function subscribeAuthAvailability(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const isAuthUnavailable = () => unavailableChecks.size > 0;
