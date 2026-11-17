import { useSyncExternalStore } from "react";
import {
  isAuthUnavailable,
  subscribeAuthAvailability,
} from "./authAvailability";

export function AuthAvailabilityNotice() {
  const unavailable = useSyncExternalStore(
    subscribeAuthAvailability,
    isAuthUnavailable,
    () => false,
  );
  if (!unavailable) return null;
  return (
    <div
      role="alert"
      className="alert alert-warning m-3 d-flex align-items-center justify-content-between gap-3"
      style={{ position: "fixed", top: 0, left: 0, right: 0, zIndex: 1100 }}
    >
      <span>
        We couldn&apos;t check your session. Please try again when the
        connection is available.
      </span>
      <button
        type="button"
        className="btn btn-warning flex-shrink-0"
        onClick={() => window.location.reload()}
      >
        Retry
      </button>
    </div>
  );
}
