import http from "node:http";
import test from "node:test";
import assert from "node:assert/strict";
import { WebSocketServer } from "ws";
import { chatCompletionsUrl, createLlm } from "../src/llm.js";
import { buildListenUrl, createDeepgramStt } from "../src/stt.js";
import { buildSpeakUrl, speechUrl, synthesizeDeepgram, synthesizeOpenAi } from "../src/tts.js";

test("chat completions URL joins an OpenAI-compatible base", () => {
  assert.equal(chatCompletionsUrl("http://127.0.0.1:8787/v1"), "http://127.0.0.1:8787/v1/chat/completions");
  assert.equal(
    chatCompletionsUrl("http://127.0.0.1:8787/v1/chat/completions/"),
    "http://127.0.0.1:8787/v1/chat/completions",
  );
  assert.equal(speechUrl("https://api.openai.com/v1"), "https://api.openai.com/v1/audio/speech");
});

test("Deepgram URLs request µ-law 8 kHz", () => {
  const listen = new URL(
    buildListenUrl({
      deepgramListenUrl: "wss://api.deepgram.com/v1/listen",
      deepgramSttModel: "nova-3",
      deepgramLanguage: "en",
      deepgramEndpointingMs: 400,
    }),
  );
  assert.equal(listen.searchParams.get("encoding"), "mulaw");
  assert.equal(listen.searchParams.get("sample_rate"), "8000");
  assert.equal(listen.searchParams.get("channels"), "1");
  assert.equal(listen.searchParams.get("vad_events"), "true");
  const speak = new URL(buildSpeakUrl({ speakUrl: "https://api.deepgram.com/v1/speak", model: "aura-2-draco-en" }));
  assert.equal(speak.searchParams.get("encoding"), "mulaw");
  assert.equal(speak.searchParams.get("sample_rate"), "8000");
  assert.equal(speak.searchParams.get("container"), "wav");
  assert.equal(speak.searchParams.get("model"), "aura-2-draco-en");
});

test("LLM client posts the Alfred system prompt and reads message content", async () => {
  const seen = {};
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      seen.authorization = req.headers.authorization;
      seen.body = JSON.parse(body);
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ choices: [{ message: { content: [{ type: "text", text: "Nothing is scheduled." }] } }] }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const llm = createLlm({
      baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
      apiKey: "test-llm-key",
      model: "alfred-test",
      systemPrompt: "You are Alfred.",
      maxTokens: 40,
      temperature: null,
    });
    const text = await llm.complete([{ role: "user", content: "What is on?" }], undefined);
    assert.equal(text, "Nothing is scheduled.");
    assert.equal(seen.authorization, "Bearer test-llm-key");
    assert.equal(seen.body.model, "alfred-test");
    assert.equal(seen.body.messages[0].role, "system");
    assert.equal(seen.body.messages[0].content, "You are Alfred.");
    assert.equal(seen.body.temperature, undefined);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("Deepgram TTS strips the WAV header and STT forwards µ-law", async () => {
  const payload = Buffer.from([0x11, 0x22, 0x33, 0x44]);
  const wav = mulawWav(payload);
  const httpServer = http.createServer((req, res) => {
    assert.equal(req.headers.authorization, "Token dg-test");
    assert.equal(new URL(req.url, "http://127.0.0.1").searchParams.get("encoding"), "mulaw");
    res.end(wav);
  });
  await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  let receivedAudio = null;
  const wss = new WebSocketServer({ port: 0 });
  wss.on("connection", (socket, req) => {
    assert.equal(req.headers.authorization, "Token dg-test");
    assert.equal(new URL(req.url, "ws://127.0.0.1").searchParams.get("sample_rate"), "8000");
    socket.on("message", (data, isBinary) => {
      if (!isBinary) return;
      receivedAudio = Buffer.from(data);
      socket.send(
        JSON.stringify({
          type: "Results",
          is_final: true,
          speech_final: true,
          channel: { alternatives: [{ transcript: "Call the car." }] },
        }),
      );
    });
  });
  await new Promise((resolve) => {
    if (wss.address()) resolve();
    else wss.once("listening", resolve);
  });
  try {
    const mulaw = await synthesizeDeepgram({
      apiKey: "dg-test",
      model: "aura-2-draco-en",
      text: "Good evening.",
      speakUrl: `http://127.0.0.1:${httpServer.address().port}/v1/speak`,
    });
    assert.deepEqual([...mulaw], [...payload]);

    const finals = [];
    const stt = createDeepgramStt({
      deepgramApiKey: "dg-test",
      deepgramListenUrl: `ws://127.0.0.1:${wss.address().port}/v1/listen`,
      deepgramSttModel: "nova-3",
      deepgramLanguage: "en",
      deepgramEndpointingMs: 400,
    })({
      onFinal: (text) => finals.push(text),
    });
    await waitFor(() => receivedAudio !== null, async () => stt.sendAudio(Buffer.from([0xff, 0x7f])));
    assert.deepEqual([...receivedAudio], [0xff, 0x7f]);
    await waitFor(
      () => finals.length === 1,
      () => {},
    );
    assert.deepEqual(finals, ["Call the car."]);
    stt.close();
  } finally {
    await new Promise((resolve) => wss.close(resolve));
    await new Promise((resolve) => httpServer.close(resolve));
  }
});

test("OpenAI PCM TTS downsamples to µ-law", async () => {
  const pcm = Buffer.alloc(48);
  pcm.writeInt16LE(3000, 0);
  pcm.writeInt16LE(3000, 2);
  pcm.writeInt16LE(3000, 4);
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      const json = JSON.parse(body);
      assert.equal(json.response_format, "pcm");
      assert.equal(json.input, "Good evening.");
      res.end(pcm);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const audio = await synthesizeOpenAi({
      baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
      apiKey: "tts-test",
      model: "tts-1",
      voice: "onyx",
      text: "Good evening.",
    });
    assert.equal(audio.length, 8);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

function mulawWav(payload) {
  const fmt = Buffer.alloc(16);
  fmt.writeUInt16LE(7, 0);
  fmt.writeUInt16LE(1, 2);
  fmt.writeUInt32LE(8000, 4);
  fmt.writeUInt32LE(8000, 8);
  fmt.writeUInt16LE(1, 12);
  fmt.writeUInt16LE(8, 14);
  const chunks = Buffer.concat([chunk("fmt ", fmt), chunk("data", payload)]);
  const header = Buffer.alloc(12);
  header.write("RIFF", 0);
  header.writeUInt32LE(4 + chunks.length, 4);
  header.write("WAVE", 8);
  return Buffer.concat([header, chunks]);
}

function chunk(id, data) {
  const header = Buffer.alloc(8);
  header.write(id, 0);
  header.writeUInt32LE(data.length, 4);
  return Buffer.concat([header, data]);
}

function waitFor(predicate, kick) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (predicate()) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - started > 2000) {
        clearInterval(timer);
        reject(new Error("timeout"));
      }
    }, 10);
    kick();
  });
}
