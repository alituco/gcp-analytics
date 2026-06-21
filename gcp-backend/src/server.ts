import { createApp } from "./app";
import { env } from "./config/env";
import { startRustyPlumScheduler } from "./services/rusty/rustyPlumManualSend.service";
import { startPlumIngestionScheduler } from "./services/rusty/plumIngestionScheduler.service";
import { getMomosRatingsMap } from "./services/momos/momos.service";

const app = createApp();

app.listen(env.PORT, () => {
  console.log(`Backend listening on http://localhost:${env.PORT}`);
  startRustyPlumScheduler();
  startPlumIngestionScheduler();
  // Warm the 24-hour Momos cache before a scoped Daily Sales view needs it.
  void getMomosRatingsMap();
});
