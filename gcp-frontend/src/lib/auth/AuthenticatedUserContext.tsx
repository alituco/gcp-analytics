import { createContext, useContext } from "react";
import type { AuthUser } from "./useRequireAuth";

/** The current page guard's freshly validated account, scoped to this mount. */
export const AuthenticatedUserContext = createContext<AuthUser | null>(null);
export function useAuthenticatedUser() {
  return useContext(AuthenticatedUserContext);
}
