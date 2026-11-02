import assert from "node:assert/strict";
import test from "node:test";

import { pool } from "../../config/db";
import {
  currentInvoiceBusinessDate,
  getWeeklyFranchiseeInvoiceTestEmailStatus,
  previousWeekForAsOf,
  sendWeeklyFranchiseeInvoiceTestEmail,
} from "./franchiseeInvoiceRun.service";
import {
  buildAccountingInvoicePreviewDrafts,
  buildInvoiceRunSummaryEmail,
  buildTestInvoiceEmail,
  summarizeInvoicePreviews,
  type InvoiceEmailPreview,
} from "./franchiseeInvoiceTestEmail";

function preview(
  overrides: Partial<InvoiceEmailPreview> = {},
): InvoiceEmailPreview {
  return {
    invoiceNumber: "TEST-ONLY-RT-3770-20260809-D12",
    issueDate: "2026-08-09",
    store: {
      storeId: 101,
      storeKey: "3770",
      displayName: "Denton",
    },
    netSalesBasis: 10_000,
    royaltyAmount: 500,
    adFundAmount: 200,
    totalAmount: 715,
    adjustmentRows: [
      { feeType: "royalty", adjustmentAmount: 25 },
      { feeType: "ad_fund", adjustmentAmount: -10 },
    ],
    recipients: [
      {
        email: "franchisee@example.com",
        recipientType: "to",
      },
      {
        email: "accounting@example.com",
        recipientType: "cc",
      },
    ],
    subject: "Rusty Taco invoice",
    html: "<!doctype html><html><body><h1>Invoice</h1></body></html>",
    text: "Invoice body",
    ...overrides,
  };
}

test("derives the current invoice date in Los Angeles at UTC boundaries", () => {
  assert.equal(
    currentInvoiceBusinessDate(new Date("2026-08-10T06:59:59.000Z")),
    "2026-08-09",
  );
  assert.equal(
    currentInvoiceBusinessDate(new Date("2026-08-10T07:00:00.000Z")),
    "2026-08-10",
  );
  assert.deepEqual(previousWeekForAsOf("2026-08-11"), {
    start: "2026-08-03",
    end: "2026-08-09",
  });
  assert.deepEqual(previousWeekForAsOf("2026-08-09"), {
    start: "2026-07-27",
    end: "2026-08-02",
  });
  assert.deepEqual(previousWeekForAsOf("2026-08-10"), {
    start: "2026-08-03",
    end: "2026-08-09",
  });
});

test("summarizes preview invoices and assigns adjustments to the correct CSV fund", () => {
  const second = preview({
    invoiceNumber: "TEST-ONLY-RT-536-20260809-D12",
    store: {
      storeId: 102,
      storeKey: "536",
      displayName: "Las Colinas",
    },
    netSalesBasis: 2_000,
    royaltyAmount: 100,
    adFundAmount: 40,
    totalAmount: 135,
    adjustmentRows: [
      { feeType: "royalty", adjustmentAmount: -7 },
      { feeType: "ad_fund", adjustmentAmount: 2 },
    ],
  });
  const invoices = [preview(), second];

  assert.deepEqual(summarizeInvoicePreviews(invoices), {
    totals: {
      invoiceCount: 2,
      storeCount: 2,
      currentNetSales: 12_000,
      currentRoyaltyAmount: 600,
      currentAdFundAmount: 240,
      currentChargesAmount: 840,
      priorRoyaltyAdditionalAmount: 25,
      priorAdFundAdditionalAmount: 2,
      priorRoyaltyCreditAmount: 7,
      priorAdFundCreditAmount: 10,
      priorAdditionalAmount: 27,
      priorCreditAmount: 17,
      netPriorAdjustmentAmount: 10,
      totalBilledAmount: 850,
    },
    stores: [
      { storeKey: "536", displayName: "Las Colinas" },
      { storeKey: "3770", displayName: "Denton" },
    ],
  });
  assert.deepEqual(buildAccountingInvoicePreviewDrafts(invoices), [
    {
      invoiceNumber: "TEST-ONLY-RT-3770-20260809-D12",
      issueDate: "2026-08-09",
      storeId: 101,
      storeKey: "3770",
      storeName: "Denton",
      royaltyAmount: 525,
      adFundAmount: 190,
    },
    {
      invoiceNumber: "TEST-ONLY-RT-536-20260809-D12",
      issueDate: "2026-08-09",
      storeId: 102,
      storeKey: "536",
      storeName: "Las Colinas",
      royaltyAmount: 93,
      adFundAmount: 42,
    },
  ]);
});

test("redirects a test invoice exclusively to the chosen address", () => {
  const email = buildTestInvoiceEmail({
    invoice: preview(),
    recipientEmail: "qa+$&@dashboard360.cloud",
  });

  assert.deepEqual(email.recipients, ["qa+$&@dashboard360.cloud"]);
  assert.match(email.subject, /^\[TEST — DO NOT PAY\]/);
  assert.match(email.html, /TEST PREVIEW — DO NOT PAY/);
  assert.match(email.html, /qa\+\$&amp;@dashboard360\.cloud/);
  assert.match(email.html, /franchisee@example\.com/);
  assert.match(email.text, /Production recipient lists were not used/);
  assert.equal(email.recipients.includes("franchisee@example.com"), false);
  assert.equal(email.recipients.includes("accounting@example.com"), false);
});

test("uses one renderer for production and test master summaries", () => {
  const { totals, stores } = summarizeInvoicePreviews([preview()]);
  const base = {
    brandName: "Rusty Taco",
    subjectLabel: "Internal",
    periodStart: "2026-08-03",
    periodEnd: "2026-08-09",
    runCreatedAtDisplay: "Aug 11, 2026 at 9:30 AM PDT",
    totals,
    stores,
    accountingNote: "Attached accounting CSV: example.csv (2 rows).",
  };
  const production = buildInvoiceRunSummaryEmail(base);
  const testEmail = buildInvoiceRunSummaryEmail({
    ...base,
    test: {
      recipientEmail: "qa@dashboard360.cloud",
      invoiceEmailsPrepared: 1,
      invoiceEmailsSent: 1,
      blockedStores: [
        {
          storeKey: "9999",
          displayName: "Example",
          reason: "failed",
          detail: "password=secret internal provider failure",
        },
      ],
    },
  });

  assert.match(production.subject, /^\[Internal\] Rusty Taco/);
  assert.doesNotMatch(production.subject, /DO NOT PAY/);
  assert.match(testEmail.subject, /^\[TEST — DO NOT PAY\]/);
  assert.match(
    testEmail.html,
    /Configured invoice and summary recipient lists were not used/,
  );
  assert.match(
    testEmail.text,
    /This snapshot does not approve, pause, or freeze/,
  );
  assert.match(testEmail.html, /Aug 11, 2026 at 9:30 AM PDT/);
  assert.match(testEmail.html, /invoices prepared for production/);
  assert.doesNotMatch(testEmail.html, /password=secret/);
  assert.doesNotMatch(testEmail.text, /password=secret/);
});

test("defaults test destinations to internal company domains", async () => {
  const previous = process.env.FRANCHISEE_INVOICE_TEST_EMAIL_ALLOWLIST;
  delete process.env.FRANCHISEE_INVOICE_TEST_EMAIL_ALLOWLIST;
  try {
    await assert.rejects(
      sendWeeklyFranchiseeInvoiceTestEmail({
        asOf: currentInvoiceBusinessDate(),
        recipientEmail: "external@example.com",
        idempotencyKey: "123e4567-e89b-42d3-a456-426614174999",
        requestedByUserId: 7,
      }),
      /FRANCHISEE_INVOICE_TEST_EMAIL_ALLOWLIST/,
    );
  } finally {
    if (previous === undefined) {
      delete process.env.FRANCHISEE_INVOICE_TEST_EMAIL_ALLOWLIST;
    } else {
      process.env.FRANCHISEE_INVOICE_TEST_EMAIL_ALLOWLIST = previous;
    }
  }
});

test("status polling reconciles stale test runs and leaves fresh runs active", async () => {
  type FakeQueryResult = { rows: unknown[]; rowCount?: number };
  type FakeQuery = (
    sql: string,
    values?: unknown[],
  ) => Promise<FakeQueryResult>;
  type StatusRow = {
    id: number;
    status: "running" | "failed" | "partial";
    invoice_period_start: string;
    invoice_period_end: string;
    requested_by_user_id: number;
    error_text: string | null;
    metadata: Record<string, unknown>;
    created_at: string;
  };
  const mutablePool = pool as unknown as { query: FakeQuery };
  const originalPoolQuery = mutablePool.query;

  const cases: Array<{
    name: string;
    stale: boolean;
    attempted: boolean;
    expectedStatus: StatusRow["status"];
    expectedError?: RegExp;
  }> = [
    {
      name: "stale before delivery",
      stale: true,
      attempted: false,
      expectedStatus: "failed",
      expectedError: /stopped before delivery began.*No test email was sent/i,
    },
    {
      name: "stale after a delivery attempt",
      stale: true,
      attempted: true,
      expectedStatus: "partial",
      expectedError:
        /stopped responding after delivery began.*avoid duplicate emails/i,
    },
    {
      name: "fresh run",
      stale: false,
      attempted: false,
      expectedStatus: "running",
    },
  ];

  try {
    for (const [index, scenario] of cases.entries()) {
      const testRunId = 700 + index;
      const deliveryEvents = scenario.attempted
        ? [
            {
              key: "invoice:101",
              event: "attempted",
              at: "2026-08-11T16:30:00.000Z",
              contentSha256: "abc123",
            },
          ]
        : [];
      const row: StatusRow = {
        id: testRunId,
        status: "running",
        invoice_period_start: "2026-08-03",
        invoice_period_end: "2026-08-09",
        requested_by_user_id: 7,
        error_text: null,
        metadata: {
          kind: "invoice_test_email",
          idempotencyKey: `123e4567-e89b-42d3-a456-4266141747${index}0`,
          testRecipient: "qa@dashboard360.cloud",
          asOf: "2026-08-11",
          deliveryEvents,
        },
        created_at: "2026-08-11T16:30:00.000Z",
      };
      let reconciliationQueries = 0;

      mutablePool.query = async (sql, values = []) => {
        if (
          sql.includes(
            "status polling found an expired heartbeat; delivery was not resumed",
          )
        ) {
          reconciliationQueries += 1;
          assert.deepEqual(values, [testRunId, "rusty_taco", 7, 25]);
          assert.match(sql, /THEN 'partial'[\s\S]*ELSE 'failed'/);
          assert.match(sql, /r\.status IN \('queued', 'running'\)/);
          assert.match(
            sql,
            /r\.updated_at < now\(\) - \(\$4::int \* interval '1 minute'\)/,
          );
          if (scenario.stale) {
            row.status = scenario.attempted ? "partial" : "failed";
            row.error_text = scenario.attempted
              ? "Test email run stopped responding after delivery began. It was not resumed to avoid duplicate emails."
              : "Test email run stopped before delivery began. No test email was sent.";
            row.metadata.staleRecoveryReason =
              "status polling found an expired heartbeat; delivery was not resumed";
            return { rows: [], rowCount: 1 };
          }
          return { rows: [], rowCount: 0 };
        }
        if (
          sql.includes("FROM public.franchisee_billing_runs") &&
          sql.includes("requested_by_user_id = $3")
        ) {
          assert.deepEqual(values, [testRunId, "rusty_taco", 7]);
          return { rows: [row], rowCount: 1 };
        }
        throw new Error(`unexpected status query for ${scenario.name}: ${sql}`);
      };

      if (scenario.expectedError) {
        await assert.rejects(
          getWeeklyFranchiseeInvoiceTestEmailStatus({
            testRunId,
            requestedByUserId: 7,
          }),
          (error: unknown) => {
            assert.equal(
              (error as { statusCode?: number }).statusCode,
              409,
              scenario.name,
            );
            assert.match(
              error instanceof Error ? error.message : String(error),
              scenario.expectedError as RegExp,
            );
            return true;
          },
        );
      } else {
        const result = await getWeeklyFranchiseeInvoiceTestEmailStatus({
          testRunId,
          requestedByUserId: 7,
        });
        assert.ok("status" in result);
        assert.equal(result.status, "running");
        assert.equal(result.testRunId, testRunId);
        assert.equal(result.recipientEmail, "qa@dashboard360.cloud");
      }

      assert.equal(reconciliationQueries, 1, scenario.name);
      assert.equal(row.status, scenario.expectedStatus, scenario.name);
    }
  } finally {
    mutablePool.query = originalPoolQuery;
  }
});

test("keeps prepared financials when invoice test delivery fails and never replays", async () => {
  type FakeQueryResult = { rows: unknown[]; rowCount?: number };
  type FakeQuery = (
    sql: string,
    values?: unknown[],
  ) => Promise<FakeQueryResult>;
  const mutablePool = pool as unknown as {
    query: FakeQuery;
    connect: () => Promise<{
      query: FakeQuery;
      release: () => void;
    }>;
  };
  const originalPoolQuery = mutablePool.query;
  const originalPoolConnect = mutablePool.connect;
  const observedSql: string[] = [];
  const smtpInputs: Array<{
    from?: string;
    replyTo?: string;
    recipients: string[];
    subject: string;
    text: string;
    html: string;
    attachments?: Array<{
      filename: string;
      content: Buffer;
    }>;
  }> = [];
  const auditState: {
    status: "running" | "partial";
    metadata: Record<string, unknown>;
  } = { status: "running", metadata: {} };
  let connectCount = 0;
  const asOf = currentInvoiceBusinessDate();
  const period = previousWeekForAsOf(asOf);

  const auditQuery: FakeQuery = async (sql, values = []) => {
    observedSql.push(sql);
    if (
      sql === "BEGIN" ||
      sql === "COMMIT" ||
      sql === "ROLLBACK" ||
      sql.includes("pg_advisory_xact_lock")
    ) {
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes("Interrupted test email run was not resumed")) {
      return { rows: [], rowCount: 0 };
    }
    if (
      sql.includes("metadata->>'idempotencyKey'") &&
      sql.includes("SELECT id, status")
    ) {
      return connectCount >= 3
        ? {
            rows: [
              {
                id: 55,
                status: auditState.status,
                metadata: auditState.metadata,
                created_at: "2026-08-11T16:30:00.000Z",
              },
            ],
          }
        : { rows: [] };
    }
    if (
      sql.includes("status = 'running'") ||
      sql.includes("interval '5 minutes'")
    ) {
      return { rows: [] };
    }
    if (sql.includes("INSERT INTO public.franchisee_billing_runs")) {
      auditState.metadata = JSON.parse(String(values[5])) as Record<
        string,
        unknown
      >;
      return {
        rows: [{ id: 55, created_at: "2026-08-11T16:30:00.000Z" }],
        rowCount: 1,
      };
    }
    throw new Error(`unexpected audit query: ${sql}`);
  };

  const snapshotQuery: FakeQuery = async (sql, values = []) => {
    observedSql.push(sql);
    if (
      sql.startsWith("BEGIN ISOLATION LEVEL") ||
      sql.startsWith("SET LOCAL statement_timeout") ||
      sql.startsWith("SAVEPOINT ") ||
      sql.startsWith("RELEASE SAVEPOINT ") ||
      sql.startsWith("ROLLBACK TO SAVEPOINT ") ||
      sql === "COMMIT" ||
      sql === "ROLLBACK"
    ) {
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes("FROM public.franchisee_invoice_run_settings")) {
      assert.deepEqual(values, ["rusty_taco"]);
      return {
        rows: [
          {
            brand_key: "rusty_taco",
            schedule_enabled: true,
            schedule_frequency: "weekly",
            schedule_day_of_week: 2,
            schedule_time_local: "08:00",
            schedule_timezone: "America/Los_Angeles",
            recipient_override_email: null,
            summary_recipient_emails: ["summary@example.com"],
            subject_label: "Internal",
            missing_sales_threshold: "100",
            updated_at: null,
          },
        ],
      };
    }
    if (sql.includes("FROM public.franchisee_invoice_store_settings cfg")) {
      assert.deepEqual(values, ["rusty_taco"]);
      return {
        rows: [
          {
            store_id: 101,
            store_key: "3770",
            display_name: "Denton",
            franchisee_id: 201,
            franchisee_name: "Test Franchisee",
            invoice_email_enabled: true,
            missing_sales_threshold: "100",
            recipients: [
              {
                email: "franchisee@example.com",
                recipient_name: "Franchisee",
                recipient_type: "to",
              },
            ],
          },
        ],
      };
    }
    if (sql.includes("WITH eligible_lines AS")) {
      assert.equal(values[0], "rusty_taco");
      assert.equal(values[1], 101);
      assert.equal(values[3], period.start);
      return { rows: [] };
    }
    if (sql.includes("FROM public.plum_daily_store_sales p")) {
      assert.deepEqual(values, ["rusty_taco", 101, period.start, period.end]);
      return {
        rows: [
          {
            source_sales_id: 501,
            business_date: period.start,
            trans_count: 100,
            net_sales: "1000.00",
            gross_sales: "1100.00",
            tax: "100.00",
            no_data: false,
            source: "plum",
            scraped_at: "2026-08-11T14:00:00.000Z",
            updated_at: "2026-08-11T14:00:00.000Z",
            royalty_rate_bps: "500",
            royalty_rate_start: "2026-01-01",
            royalty_rate_end: null,
            ad_fund_rate_bps: "200",
            ad_fund_rate_start: "2026-01-01",
            ad_fund_rate_end: null,
          },
        ],
      };
    }
    if (sql.includes("franchisee_invoice_accounting_export_settings")) {
      assert.deepEqual(values, ["rusty_taco"]);
      return {
        rows: [
          {
            brand_key: "rusty_taco",
            tran_id_template: "{customer}-{period}-{invoiceNumber}",
            account: "12100",
            subsidiary: "32",
            updated_at: null,
          },
        ],
      };
    }
    if (sql.includes("FROM public.fiscal_periods")) {
      assert.deepEqual(values, ["rusty_taco", period.end]);
      return { rows: [{ period_number: 7, week_number: 4 }] };
    }
    if (
      sql.includes("FROM public.stores s") &&
      sql.includes("franchisee_invoice_accounting_customers")
    ) {
      assert.deepEqual(values, ["rusty_taco"]);
      return {
        rows: [
          {
            store_id: 101,
            store_key: "3770",
            store_name: "Denton",
            customer_name: "Test Franchisee LLC",
            include_in_export: true,
          },
        ],
      };
    }
    throw new Error(`unexpected snapshot query: ${sql}`);
  };

  mutablePool.connect = async () => {
    connectCount += 1;
    return {
      query: connectCount === 2 ? snapshotQuery : auditQuery,
      release: () => undefined,
    };
  };
  mutablePool.query = async (sql, values = []) => {
    observedSql.push(sql);
    if (sql.includes("'{deliveryEvents}'")) {
      const events = JSON.parse(String(values[1])) as unknown[];
      const existing = Array.isArray(auditState.metadata.deliveryEvents)
        ? auditState.metadata.deliveryEvents
        : [];
      auditState.metadata.deliveryEvents = [...existing, ...events];
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes("jsonb_build_object('stage', $2::text)")) {
      assert.equal(values[0], 55);
      assert.ok(values[1] === "preparing" || values[1] === "delivering");
      assert.equal(values[2], "rusty_taco");
      auditState.metadata.stage = values[1];
      return { rows: [], rowCount: 1 };
    }
    if (
      sql.includes("invoices_created = 0") &&
      sql.includes("trigger_type = 'dry_run'")
    ) {
      auditState.status = String(values[1]) as "partial";
      Object.assign(
        auditState.metadata,
        JSON.parse(String(values[4])) as Record<string, unknown>,
      );
      return { rows: [], rowCount: 1 };
    }
    throw new Error(`unexpected pool query: ${sql}`);
  };
  const sendEmail = async (input: unknown) => {
    smtpInputs.push(
      input as {
        from?: string;
        replyTo?: string;
        recipients: string[];
        subject: string;
        text: string;
        html: string;
        attachments?: Array<{
          filename: string;
          content: Buffer;
        }>;
      },
    );
    if (smtpInputs.length === 1) {
      throw new Error("simulated invoice SMTP failure");
    }
    return "provider-summary-message";
  };

  try {
    const request = {
      asOf,
      recipientEmail: "qa@dashboard360.cloud",
      idempotencyKey: "123e4567-e89b-42d3-a456-426614174000",
      requestedByUserId: 7,
    };
    const first = await sendWeeklyFranchiseeInvoiceTestEmail(request, {
      sendEmail,
    });
    const replay = await sendWeeklyFranchiseeInvoiceTestEmail(request, {
      sendEmail,
    });

    assert.equal(first.testRunId, 55);
    assert.equal(first.summaryEmailSent, true);
    assert.deepEqual(first.counts, {
      storesExamined: 1,
      invoiceEmailsPrepared: 1,
      invoiceEmailsSent: 0,
      missingData: 0,
      missingEmail: 0,
      failed: 1,
      missingRateWarnings: 0,
    });
    assert.deepEqual(first.accountingExports, {
      royalty: {
        status: "attached",
        filename: `TEST_ONLY_RT_Royalty_Fund_P7W4_${period.end}.csv`,
        rowCount: 1,
      },
      adFund: {
        status: "attached",
        filename: `TEST_ONLY_RT_Advertising_Fund_P7W4_${period.end}.csv`,
        rowCount: 1,
      },
    });
    assert.match(
      first.failures[0]?.detail ?? "",
      /simulated invoice SMTP failure/,
    );
    assert.equal(replay.idempotentReplay, true);
    assert.equal(smtpInputs.length, 2);
    assert.equal(
      smtpInputs[0]?.from,
      "Dashboard360 Royalties <royalty@dashboard360.cloud>",
    );
    assert.equal(smtpInputs[1]?.from, undefined);
    assert.equal(smtpInputs[0]?.replyTo, "aaltaraif@galacapitalpartners.com");
    assert.equal(smtpInputs[1]?.replyTo, undefined);
    for (const smtpInput of smtpInputs) {
      assert.deepEqual(smtpInput.recipients, ["qa@dashboard360.cloud"]);
      assert.equal(
        smtpInput.recipients.includes("franchisee@example.com"),
        false,
      );
      assert.match(smtpInput.subject, /^\[TEST — DO NOT PAY\]/);
    }

    const summaryInput = smtpInputs[1];
    assert.ok(summaryInput);
    assert.match(summaryInput.text, /Invoice test emails delivered: 0 of 1/);
    assert.match(summaryInput.text, /Last week net sales: \$1,000\.00/);
    assert.match(summaryInput.text, /Last week royalty: \$50\.00/);
    assert.match(summaryInput.text, /Last week ad fund: \$20\.00/);
    assert.match(summaryInput.text, /Total billed: \$70\.00/);
    assert.equal(summaryInput.attachments?.length, 2);
    const royaltyAttachment = summaryInput.attachments?.find((attachment) =>
      attachment.filename.includes("Royalty_Fund"),
    );
    const adFundAttachment = summaryInput.attachments?.find((attachment) =>
      attachment.filename.includes("Advertising_Fund"),
    );
    assert.ok(royaltyAttachment);
    assert.ok(adFundAttachment);
    assert.match(royaltyAttachment.filename, /^TEST_ONLY_/);
    assert.match(adFundAttachment.filename, /^TEST_ONLY_/);
    const royaltyCsv = royaltyAttachment.content.toString("utf8");
    const adFundCsv = adFundAttachment.content.toString("utf8");
    assert.match(royaltyCsv, /TEST ONLY - DO NOT IMPORT/);
    assert.match(royaltyCsv, /,Royalty,32,50\.00,United States/);
    assert.doesNotMatch(royaltyCsv, /,Advertising Fund,/);
    assert.match(adFundCsv, /TEST ONLY - DO NOT IMPORT/);
    assert.match(adFundCsv, /,Advertising Fund,32,20\.00,United States/);
    assert.doesNotMatch(adFundCsv, /,Royalty,/);

    assert.equal(auditState.status, "partial");
    assert.deepEqual(
      (auditState.metadata.result as { counts?: unknown })?.counts,
      first.counts,
    );

    const mutatingSql = observedSql.filter((sql) =>
      /\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\b/i.test(sql),
    );
    assert.ok(mutatingSql.length > 0);
    for (const sql of mutatingSql) {
      assert.match(sql, /public\.franchisee_billing_runs/);
      assert.doesNotMatch(
        sql,
        /franchisee_(?:invoices|invoice_lines|invoice_documents|invoice_deliveries|account_ledger_entries)/,
      );
    }
  } finally {
    mutablePool.query = originalPoolQuery;
    mutablePool.connect = originalPoolConnect;
  }
});
