import { createApp } from "./app";
import { env } from "./config/env";
import { startRustyPlumScheduler } from "./services/rusty/rustyPlumManualSend.service";

const app = createApp();

app.listen(env.PORT, () => {
  console.log(`Backend listening on http://localhost:${env.PORT}`);
  startRustyPlumScheduler();
});
