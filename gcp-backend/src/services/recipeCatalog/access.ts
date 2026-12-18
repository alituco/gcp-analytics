import { isRecipePlatformAdmin } from "../../repositories/recipeCatalogAccess.repo";
import {
  authorizeModuleOperation,
  hasPlatformAccess,
} from "../accessV2/policy";
import type { RequestAuthContext } from "../auth/authorization.service";

/** Use the effective identity, including the selected context during View as. */
export async function mooyahRecipeAccess(
  auth: RequestAuthContext,
): Promise<"platform" | "corporate" | null> {
  if (auth.accessProfile !== "standard") return null;
  const context = auth.accessV2?.context;
  if (!auth.accessV2 || hasPlatformAccess(context))
    return (await isRecipePlatformAdmin(auth.user.id)) ? "platform" : null;
  if (!context) return null;
  const permission = authorizeModuleOperation(context, {
    brandKey: "mooyah",
    moduleId: "reciprofity-recipes",
    action: "recipes.manage",
  });
  return permission.ok ? "corporate" : null;
}
