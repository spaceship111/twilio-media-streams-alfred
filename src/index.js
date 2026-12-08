import { loadConfig } from "./config.js";
import { createLiveDialer } from "./dial.js";
import { loadEnvFile } from "./env.js";
import { createLlm } from "./llm.js";
import { createLogger } from "./log.js";
import { DEFAULT_ALFRED_PROMPT } from "./persona.js";
import { createBridge } from "./server.js";
import { createDeepgramStt } from "./stt.js";
import { createSynthesizer } from "./tts.js";

loadEnvFile();
const config = loadConfig(process.env);
const log = createLogger(config.logLevel);
const llm = createLlm({
  baseUrl: config.llmBaseUrl,
  apiKey: config.llmApiKey,
  model: config.llmModel,
  systemPrompt: config.systemPrompt || DEFAULT_ALFRED_PROMPT,
  maxTokens: config.llmMaxTokens,
  temperature: config.temperature,
});

const bridge = createBridge({
  config,
  log,
  sttStart: createDeepgramStt(config),
  synthesize: createSynthesizer(config),
  complete: (history, signal) => llm.complete(history, signal),
  dial: createLiveDialer(config),
});

await bridge.listen(config.port);
log.info("listening", {
  port: bridge.port(),
  streamPath: "/media",
  signatureRequired: Boolean(config.authToken),
  liveDial: config.allowLiveDial === true,
  stt: config.sttProvider,
  tts: config.ttsProvider,
  llm: config.llmBaseUrl || "(unset)",
});

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  log.info("shutting down");
  await bridge.close();
  process.exit(0);
}
process.on("SIGINT", () => {
  shutdown().catch((error) => {
    log.error("shutdown", error);
    process.exit(1);
  });
});
process.on("SIGTERM", () => {
  shutdown().catch((error) => {
    log.error("shutdown", error);
    process.exit(1);
  });
});
