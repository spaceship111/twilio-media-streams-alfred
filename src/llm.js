import { speakableContent } from "./speech.js";

export function chatCompletionsUrl(baseUrl) {
  const trimmed = String(baseUrl || "").replace(/\/+$/, "");
  if (!trimmed) throw new Error("LLM_BASE_URL is not set");
  if (trimmed.endsWith("/chat/completions")) return trimmed;
  return `${trimmed}/chat/completions`;
}

export function createLlm({
  baseUrl,
  apiKey,
  model,
  systemPrompt,
  maxTokens = 120,
  temperature = null,
  fetchImpl = fetch,
}) {
  return {
    async complete(history, signal) {
      if (!apiKey) throw new Error("LLM_API_KEY is not set");
      const body = {
        model,
        messages: [{ role: "system", content: systemPrompt }, ...history],
        max_tokens: maxTokens,
      };
      if (typeof temperature === "number" && Number.isFinite(temperature)) {
        body.temperature = temperature;
      }
      const response = await fetchImpl(chatCompletionsUrl(baseUrl), {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal,
      });
      if (!response.ok) {
        const detail = (await response.text()).slice(0, 300);
        throw new Error(`LLM failed (${response.status}): ${detail}`);
      }
      const json = await response.json();
      const text = speakableContent(json?.choices?.[0]?.message?.content);
      if (!text) throw new Error("LLM returned empty content");
      return text;
    },
  };
}
