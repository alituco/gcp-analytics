import { startRecipePriceRefresh } from "./repositories/recipePriceSnapshots.repo";
import { createApp } from "./app";
import { env } from "./config/env";
import { startRustyPlumScheduler } from "./services/rusty/rustyPlumManualSend.service";
import { startPlumIngestionScheduler } from "./services/rusty/plumIngestionScheduler.service";
import { startFranchiseeInvoiceScheduler } from "./services/franchiseeInvoices/franchiseeInvoiceRun.service";
import { startCogsSalesSyncScheduler } from "./services/cogs/cogsSalesSyncScheduler.service";
import { getMomosRatingsMap } from "./services/momos/momos.service";
import { startDunnDailyReportScheduler } from "./services/dunn/dunnDailyReportScheduler.service";
import { startPortalWorkerMonitor } from "./services/ezcaterPortal/jobs/workerMonitor.service";
import { startDunnHotColdScheduler } from "./services/dunn/hotCold/scheduler.service";

const app = createApp();
startPortalWorkerMonitor();

app.listen(env.PORT, () => {
  console.log(`Backend listening on http://localhost:${env.PORT}`);
  if (env.IS_PRODUCTION) startRecipePriceRefresh();
  startRustyPlumScheduler();
  startDunnDailyReportScheduler();
  startPlumIngestionScheduler();
  startFranchiseeInvoiceScheduler();
  startCogsSalesSyncScheduler();
  startDunnHotColdScheduler();
  // Warm the 24-hour Momos cache before a scoped Daily Sales view needs it.
  void getMomosRatingsMap();
});
