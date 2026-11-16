import { Router } from "express";
import { accessManagementController as controller } from "../controllers/accessManagement.controller";
import { requireAuth } from "../middleware/requireAuth";
import {
  searchAccounts,
  startImpersonation,
  stopImpersonation,
} from "../controllers/impersonation.controller";
import {
  requireAuthOrigin,
  privateAuthResponse,
  authenticatedRateKey,
  createAuthRateLimit,
} from "../services/auth/authHttp";

export const accessManagementRoutes = Router();
const guards = [
  privateAuthResponse,
  requireAuthOrigin,
  requireAuth,
  createAuthRateLimit(120, 60_000, authenticatedRateKey),
];
accessManagementRoutes.get("/access/admin/accounts", ...guards, searchAccounts);
accessManagementRoutes.post(
  "/access/impersonation/start",
  ...guards,
  startImpersonation,
);
accessManagementRoutes.post(
  "/access/impersonation/stop",
  ...guards,
  stopImpersonation,
);
accessManagementRoutes.get(
  "/access/admin/overview",
  ...guards,
  controller.overview,
);
accessManagementRoutes.post(
  "/access/admin/invitations",
  ...guards,
  controller.mutate("invitation.staff.create"),
);
accessManagementRoutes.post(
  "/access/admin/organizations",
  ...guards,
  controller.mutate("organization.create"),
);
accessManagementRoutes.patch(
  "/access/admin/organizations/:organizationId",
  ...guards,
  controller.mutate("organization.update"),
);
accessManagementRoutes.patch(
  "/access/admin/users/:userId",
  ...guards,
  controller.mutate("user.update"),
);
accessManagementRoutes.put(
  "/access/admin/users/:userId/platform",
  ...guards,
  controller.mutate("platform.set"),
);
accessManagementRoutes.put(
  "/access/admin/users/:userId/staff",
  ...guards,
  controller.mutate("staff.set"),
);
accessManagementRoutes.put(
  "/access/admin/users/:userId/dbac",
  ...guards,
  controller.mutate("dbac.set"),
);
accessManagementRoutes.put(
  "/access/admin/organizations/:organizationId/modules",
  ...guards,
  controller.mutate("modules.set"),
);
accessManagementRoutes.put(
  "/access/admin/stores/:storeId/ownership",
  ...guards,
  controller.mutate("ownership.initialize"),
);
accessManagementRoutes.post(
  "/access/admin/stores/:storeId/transfer",
  ...guards,
  controller.mutate("ownership.transfer"),
);
accessManagementRoutes.post(
  "/access/admin/stores/:storeId/ownership-periods",
  ...guards,
  controller.mutate("ownership.history"),
);
accessManagementRoutes.get(
  "/access/organizations/:organizationId/team",
  ...guards,
  controller.team,
);
accessManagementRoutes.post(
  "/access/organizations/:organizationId/members",
  ...guards,
  controller.mutate("membership.create"),
);
accessManagementRoutes.put(
  "/access/organizations/:organizationId/members/:membershipId",
  ...guards,
  controller.mutate("membership.update"),
);
accessManagementRoutes.delete(
  "/access/organizations/:organizationId/members/:membershipId",
  ...guards,
  controller.mutate("membership.revoke"),
);
accessManagementRoutes.post(
  "/access/organizations/:organizationId/invitations",
  ...guards,
  controller.mutate("invitation.create"),
);
accessManagementRoutes.post(
  "/access/invitations/:invitationId/revoke",
  ...guards,
  controller.mutate("invitation.revoke"),
);
