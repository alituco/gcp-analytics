// Payment read/import facade: validate source evidence, then delegate SQL to the repository.
import { getPortalAccount } from "../config/accounts";
import { requirePortalEnabled } from "../config/runtime";
import {
  validateFinancialSnapshot,
  type StorageOptions,
  type FinancialImportResult,
} from "./snapshotValidation.service";
import * as repo from "../../../repositories/ezcaterFinancials.repo";
export * from "./snapshotValidation.service";

async function storagePool(options: Pick<StorageOptions, "pool">) {
  if (options.pool) return options.pool;
  requirePortalEnabled();
  return (await import("../../../config/db")).pool;
}
export async function importFinancialSnapshot(
  directory: string,
  options: StorageOptions,
): Promise<FinancialImportResult> {
  const validated = await validateFinancialSnapshot(directory, options);
  if (options.validateOnly) return validated.result;
  return repo.persistFinancialSnapshot(
    await storagePool(options),
    validated,
    options,
  );
}
export async function listFinancialPayments(
  accountKey: string,
  limit = 100,
  options: Pick<StorageOptions, "pool"> = {},
) {
  getPortalAccount(accountKey);
  return repo.listFinancialPayments(
    accountKey,
    limit,
    await storagePool(options),
  );
}
export async function financialPaymentDetail(
  accountKey: string,
  paymentId: string,
  options: Pick<StorageOptions, "pool"> = {},
) {
  getPortalAccount(accountKey);
  return repo.financialPaymentDetail(
    accountKey,
    paymentId,
    await storagePool(options),
  );
}
