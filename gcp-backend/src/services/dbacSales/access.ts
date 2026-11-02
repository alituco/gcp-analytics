import type { RequestAuthContext } from "../auth/authorization.service";

type DbacAccess = Pick<RequestAuthContext, "hasCapability">;

export function canReadDbacSales(auth: DbacAccess): boolean {
  return auth.hasCapability("dbac.sales.read") || canManageDbacSales(auth);
}

export function canManageDbacSales(auth: DbacAccess): boolean {
  return auth.hasCapability("dbac.sales.manage");
}
