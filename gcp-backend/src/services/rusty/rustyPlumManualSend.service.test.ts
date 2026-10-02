import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const testRequire = createRequire(__filename);

function installModuleStub(modulePath: string, exports: object): void {
  const filename = testRequire.resolve(modulePath);
  testRequire.cache[filename] = {
    id: filename,
    filename,
    path: filename,
    exports,
    loaded: true,
    children: [],
    paths: [],
  } as unknown as NodeModule;
}

const reportCalls = {
  sales: [] as unknown[][],
  traffic: [] as unknown[][],
};
const emailCalls: unknown[] = [];

installModuleStub("../../repositories/reportDelivery.repo", {
  getReportDeliveryConfig: async () => ({
    config: { id: 2, manual_send_enabled: true },
    selectedStoreIds: [536, 3848],
    recipients: ["reports@example.com"],
  }),
  createReportDeliveryRun: async () => 123,
  updateReportDeliveryRunStatus: async () => undefined,
});
installModuleStub("./rustyPlumSettings.service", {
  DEFAULT_RUSTY_PLUM_EMAIL_BODY: "Daily report for {asOf}",
  DEFAULT_RUSTY_PLUM_EMAIL_SUBJECT: "Rusty daily report",
});
installModuleStub("../reports/rustyPlumDailyFlashHybrid.service", {
  buildRustyPlumHybridDailyFlashData: async (...args: unknown[]) => {
    reportCalls.sales.push(args);
    return { metric: "sales" };
  },
  buildRustyPlumHybridDailyTrafficFlashData: async (...args: unknown[]) => {
    reportCalls.traffic.push(args);
    return { metric: "traffic" };
  },
});
installModuleStub("../reports/dailyFlash.template", {
  generateDailyFlashPdf: async () => Buffer.from("stub PDF"),
});
installModuleStub("../email/sesSmtp.service", {
  sendSesSmtpEmail: async (input: unknown) => {
    emailCalls.push(input);
    return "stub-message-id";
  },
});
installModuleStub("./rustyOpsAlert.service", {
  sendRustyFailureAlert: async () => undefined,
});

const { sendRustyPlumManualReportEmail, sendRustyPlumScheduledReportEmail } =
  testRequire(
    "./rustyPlumManualSend.service",
  ) as typeof import("./rustyPlumManualSend.service");

function clearCalls(): void {
  reportCalls.sales.length = 0;
  reportCalls.traffic.length = 0;
  emailCalls.length = 0;
}

test("scheduled PDFs retain checklist details without restricting System totals", async () => {
  clearCalls();
  const result = await sendRustyPlumScheduledReportEmail({
    asOf: "2026-10-01",
  });

  assert.deepEqual(reportCalls.sales, [["2026-10-01", [536, 3848], undefined]]);
  assert.deepEqual(reportCalls.traffic, reportCalls.sales);
  assert.deepEqual(result.storeIds, [536, 3848]);
  assert.equal(result.filenames.length, 2);
  assert.equal(emailCalls.length, 1);
});

test("manual PDFs preserve the authorized System scope separately from checklist details", async () => {
  clearCalls();
  const result = await sendRustyPlumManualReportEmail({
    asOf: "2026-10-01",
    requestedByUserId: 7,
    storeIds: [536, 3848],
    systemStoreIds: [536, 3848, 3856, 3972],
  });

  assert.deepEqual(reportCalls.sales, [
    ["2026-10-01", [536, 3848], [536, 3848, 3856, 3972]],
  ]);
  assert.deepEqual(reportCalls.traffic, reportCalls.sales);
  assert.deepEqual(result.storeIds, [536, 3848]);
});

test("manual PDFs retain an explicitly narrowed System scope", async () => {
  clearCalls();
  await sendRustyPlumManualReportEmail({
    asOf: "2026-10-01",
    requestedByUserId: 7,
    storeIds: [3848],
    systemStoreIds: [3848],
  });

  assert.deepEqual(reportCalls.sales, [["2026-10-01", [3848], [3848]]]);
  assert.deepEqual(reportCalls.traffic, reportCalls.sales);
});
