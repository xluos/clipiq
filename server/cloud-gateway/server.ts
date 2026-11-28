import path from "node:path";
import { createGatewayApp } from "./app";

const DEFAULT_PORT = 8787;
const DEFAULT_HOST = "127.0.0.1";

async function main(): Promise<void> {
  const port = Number(process.env.CLIPIQ_GATEWAY_PORT) || DEFAULT_PORT;
  const host = (process.env.CLIPIQ_GATEWAY_HOST || "").trim() || DEFAULT_HOST;
  const dataPath =
    (process.env.CLIPIQ_GATEWAY_DATA_PATH || "").trim() ||
    path.resolve(process.cwd(), ".data", "cloud-gateway-ledger.json");

  const app = createGatewayApp({
    dataPath,
    configPath: (process.env.CLIPIQ_GATEWAY_CONFIG || "").trim() || null,
  });

  const bound = await app.listen(port, host);
  const providers = app.routingStore.getConfiguredProviderSummary();
  console.log(
    `[clipiq-cloud-gateway] listening on ${bound.url} | ledger=${dataPath} | dashscope=${providers.dashscope ? "configured" : "unset"} | openai_relay=${providers.openaiRelay ? "configured" : "unset"}`,
  );

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[clipiq-cloud-gateway] received ${signal}, shutting down...`);
    try {
      await app.close();
      process.exit(0);
    } catch (err) {
      console.error("[clipiq-cloud-gateway] shutdown error:", err);
      process.exit(1);
    }
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

void main().catch((err) => {
  console.error("[clipiq-cloud-gateway] failed to start:", err);
  process.exit(1);
});
