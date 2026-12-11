import { AsyncLocalStorage } from "node:async_hooks";
import type { AccessOperation } from "./operations";
import type { LoadedAccess } from "./repository";
import type { AuthorizedStoreScope, ResolvedAccessContext } from "./types";

export type AccessExecution = Readonly<{
  loaded: LoadedAccess;
  /** Account mode retains separate grant contexts; scopes below are the
   * normalized union for this exact operation, never a global store roster. */
  context: ResolvedAccessContext | null;
  operation: AccessOperation;
  scopes: Readonly<Record<string, AuthorizedStoreScope>>;
}>;

const execution = new AsyncLocalStorage<AccessExecution>();

/** Bind scope to this request's async call chain, never a process-wide variable. */
export function runWithAccessExecution<T>(
  value: AccessExecution,
  work: () => T,
): T {
  return execution.run(value, work);
}

export function getAccessExecution(): AccessExecution | undefined {
  return execution.getStore();
}

/** Undefined means legacy execution only. A missing v2 scope always fails closed. */
export function getAccessScope(
  brandKey: string,
): AuthorizedStoreScope | undefined {
  const current = execution.getStore();
  if (!current) return undefined;
  const scope = current.scopes[brandKey];
  if (!scope) throw new Error("No authorized data scope for this request");
  return scope;
}
