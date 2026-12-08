function parseBool(value, fallback) {
  if (value === undefined || value === "") return fallback;
  const normalized = String(value).trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return fallback;
}

function parseNumber(value, fallback) {
  if (value === undefined || value === "") return fallback;
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

export function loadConfig(env = process.env) {
  const ttsProvider = (env.TTS_PROVIDER || "deepgram").trim().toLowerCase();
  const sttProvider = (env.STT_PROVIDER || "deepgram").trim().toLowerCase();
  if (sttProvider !== "deepgram") {
    throw new Error("STT_PROVIDER must be deepgram. The dry-run path mocks STT without this setting.");
  }
  if (ttsProvider !== "deepgram" && ttsProvider !== "openai") {
    throw new Error("TTS_PROVIDER must be deepgram or openai");
  }
  const temperatureRaw = env.LLM_TEMPERATURE;
  let temperature = null;
  if (temperatureRaw !== undefined && temperatureRaw !== "") {
    const parsed = Number(temperatureRaw);
    temperature = Number.isFinite(parsed) ? parsed : null;
  }
  return {
    port: parseNumber(env.PORT, 8080),
    logLevel: env.LOG_LEVEL || "info",
    publicHttpBase: (env.PUBLIC_HTTP_BASE || "").replace(/\/+$/, ""),
    publicWssUrl: (env.PUBLIC_WSS_URL || "").trim(),
    accountSid: env.TWILIO_ACCOUNT_SID || "",
    authToken: env.TWILIO_AUTH_TOKEN || "",
    fromNumber: env.TWILIO_FROM_NUMBER || "",
    allowLiveDial: parseBool(env.ALLOW_LIVE_DIAL, false),
    dialToken: env.DIAL_TOKEN || "",
    sttProvider,
    deepgramApiKey: env.DEEPGRAM_API_KEY || "",
    deepgramListenUrl: env.DEEPGRAM_LISTEN_URL || "wss://api.deepgram.com/v1/listen",
    deepgramSpeakUrl: env.DEEPGRAM_SPEAK_URL || "https://api.deepgram.com/v1/speak",
    deepgramSttModel: env.DEEPGRAM_STT_MODEL || "nova-3",
    deepgramLanguage: env.DEEPGRAM_LANGUAGE || "en",
    deepgramEndpointingMs: parseNumber(env.DEEPGRAM_ENDPOINTING_MS, 400),
    ttsProvider,
    deepgramTtsModel: env.DEEPGRAM_TTS_MODEL || "aura-2-draco-en",
    ttsBaseUrl: (env.TTS_BASE_URL || "").replace(/\/+$/, ""),
    ttsApiKey: env.TTS_API_KEY || "",
    ttsModel: env.TTS_MODEL || "tts-1",
    ttsVoice: env.TTS_VOICE || "onyx",
    llmBaseUrl: (env.LLM_BASE_URL || "").replace(/\/+$/, ""),
    llmApiKey: env.LLM_API_KEY || "",
    llmModel: env.LLM_MODEL || "gpt-4o-mini",
    llmMaxTokens: parseNumber(env.LLM_MAX_TOKENS, 120),
    temperature,
    systemPrompt: env.ALFRED_SYSTEM_PROMPT || "",
    greetingInbound: env.GREETING_INBOUND ?? "Good evening. Alfred speaking. How may I help?",
    greetingOutbound: env.GREETING_OUTBOUND ?? "Good evening. This is Alfred. How may I help?",
    bargeIn: parseBool(env.BARGE_IN, true),
    paceMs: parseNumber(env.TTS_PACE_MS, 20),
    maxSpeechChars: parseNumber(env.MAX_SPEECH_CHARS, 500),
    maxHistory: parseNumber(env.MAX_HISTORY_MESSAGES, 12),
  };
}
