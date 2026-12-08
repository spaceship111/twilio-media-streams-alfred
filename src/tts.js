import { extractWavData, pcm16le24kToMulaw8k } from "./audio.js";

export function buildSpeakUrl({ speakUrl, model }) {
  const url = new URL(speakUrl || "https://api.deepgram.com/v1/speak");
  url.searchParams.set("model", model);
  url.searchParams.set("encoding", "mulaw");
  url.searchParams.set("sample_rate", "8000");
  url.searchParams.set("container", "wav");
  return url.toString();
}

export function speechUrl(baseUrl) {
  const trimmed = String(baseUrl || "").replace(/\/+$/, "");
  if (!trimmed) throw new Error("TTS base URL is not set");
  if (trimmed.endsWith("/audio/speech")) return trimmed;
  return `${trimmed}/audio/speech`;
}

/** Deepgram Aura returns µ-law inside a WAV. The WAV header is stripped before Twilio. */
export async function synthesizeDeepgram({ apiKey, model, text, signal, speakUrl, fetchImpl = fetch }) {
  if (!apiKey) throw new Error("DEEPGRAM_API_KEY is not set");
  const response = await fetchImpl(buildSpeakUrl({ speakUrl, model }), {
    method: "POST",
    headers: {
      Authorization: `Token ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ text }),
    signal,
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300);
    throw new Error(`Deepgram TTS failed (${response.status}): ${detail}`);
  }
  const audio = Buffer.from(await response.arrayBuffer());
  return extractWavData(audio);
}

/**
 * OpenAI-compatible /audio/speech with response_format=pcm (24 kHz s16le).
 * Resampled to µ-law 8 kHz. Prefer Deepgram, which emits µ-law directly.
 */
export async function synthesizeOpenAi({ baseUrl, apiKey, model, voice, text, signal, fetchImpl = fetch }) {
  if (!apiKey) throw new Error("TTS API key is not set");
  const response = await fetchImpl(speechUrl(baseUrl), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      voice,
      input: text,
      response_format: "pcm",
    }),
    signal,
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300);
    throw new Error(`TTS failed (${response.status}): ${detail}`);
  }
  const pcm = Buffer.from(await response.arrayBuffer());
  if (pcm.length >= 4 && pcm.toString("ascii", 0, 4) === "RIFF") {
    throw new Error("TTS endpoint returned a WAV container. This bridge expects raw PCM (response_format=pcm).");
  }
  return pcm16le24kToMulaw8k(pcm);
}

export function createSynthesizer(config) {
  if (config.ttsProvider === "openai") {
    return (text, signal) =>
      synthesizeOpenAi({
        baseUrl: config.ttsBaseUrl || config.llmBaseUrl,
        apiKey: config.ttsApiKey || config.llmApiKey,
        model: config.ttsModel,
        voice: config.ttsVoice,
        text,
        signal,
      });
  }
  return (text, signal) =>
    synthesizeDeepgram({
      apiKey: config.deepgramApiKey,
      model: config.deepgramTtsModel,
      text,
      signal,
      speakUrl: config.deepgramSpeakUrl,
    });
}
