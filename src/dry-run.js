import WebSocket from "ws";
import { silentLog } from "./log.js";
import { createBridge } from "./server.js";

const STREAM_SID = "MZDRYRUN0000000000000000000000";
const CALL_SID = "CADRYRUN000000000000000000000000";

function waitFor(predicate, timeoutMs, label) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const timer = setInterval(() => {
      if (predicate()) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`timeout waiting for ${label}`));
      }
    }, 10);
  });
}

function scriptedStt() {
  let handlers = null;
  const audio = [];
  return {
    start(next) {
      handlers = next;
      return {
        sendAudio(buffer) {
          audio.push(Buffer.from(buffer));
        },
        close() {},
      };
    },
    ready() {
      return handlers !== null;
    },
    emitFinal(text) {
      if (!handlers) throw new Error("STT is not attached");
      handlers.onFinal?.(text);
    },
    emitSpeechStarted() {
      if (!handlers) throw new Error("STT is not attached");
      handlers.onSpeechStarted?.();
    },
    audio,
  };
}

function openSocket(url) {
  const ws = new WebSocket(url);
  const received = [];
  ws.on("message", (data) => {
    received.push(JSON.parse(data.toString()));
  });
  return new Promise((resolve, reject) => {
    ws.once("open", () => resolve({ ws, received }));
    ws.once("error", reject);
  });
}

function startMessage(direction = "inbound") {
  return {
    event: "start",
    streamSid: STREAM_SID,
    start: {
      streamSid: STREAM_SID,
      accountSid: "ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
      callSid: CALL_SID,
      tracks: ["inbound"],
      mediaFormat: { encoding: "audio/x-mulaw", sampleRate: 8000, channels: 1 },
      customParameters: { direction },
    },
  };
}

function mediaFrame(payload) {
  return {
    event: "media",
    streamSid: STREAM_SID,
    media: { track: "inbound", chunk: "1", timestamp: "0", payload: payload.toString("base64") },
  };
}

async function withBridge(config, deps, run) {
  const bridge = createBridge({
    config,
    log: silentLog,
    dial: async () => {
      throw new Error("dry-run must not dial");
    },
    ...deps,
  });
  await bridge.listen(0);
  try {
    return await run(bridge);
  } finally {
    await bridge.close();
  }
}

function assertFrames(messages) {
  const frames = messages.filter((message) => message.event === "media");
  for (const frame of frames) {
    if (frame.streamSid !== STREAM_SID) throw new Error("media event missing the saved streamSid");
    const raw = Buffer.from(frame.media?.payload || "", "base64");
    if (raw.length !== 160) throw new Error(`media frame is ${raw.length} bytes, expected 160`);
    if (!frame.media?.payload || Object.keys(frame).some((key) => !["event", "streamSid", "media"].includes(key))) {
      throw new Error("media event has unexpected fields");
    }
  }
  return frames;
}

/**
 * Local mocked call. No Twilio, Deepgram, or LLM network calls.
 * Covers TwiML, µ-law frames, barge-in clear, and discarding a stale reply.
 */
export async function runDryRun() {
  const inbound = Buffer.from(Array.from({ length: 160 }, (_, i) => (i * 3) & 0xff));
  const stt = scriptedStt();
  let reply = "";

  const barge = await withBridge(
    {
      authToken: "",
      bargeIn: true,
      paceMs: 5,
      greetingInbound:
        "Good evening Alfred is still speaking so you can interrupt this greeting before it finishes on the call.",
      greetingOutbound: "",
      maxSpeechChars: 500,
      publicWssUrl: "wss://bridge.example/media",
      publicHttpBase: "https://bridge.example",
    },
    {
      sttStart: stt.start,
      synthesize: async (text) => {
        const bytes = text.length > 80 ? 160 * 30 : 160 * 3;
        return Buffer.alloc(bytes, text.length > 80 ? 0x33 : 0x22);
      },
      complete: async (history) => {
        const user = [...history].reverse().find((message) => message.role === "user")?.content || "";
        reply = `The evening is clear, sir. You asked: ${user}`;
        return reply;
      },
    },
    async (bridge) => {
      const twimlResponse = await fetch(`${bridge.httpUrl()}/voice/inbound`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ CallSid: CALL_SID, From: "+85260000001", To: "+15550001111" }),
      });
      const twiml = await twimlResponse.text();
      if (twimlResponse.status !== 200) throw new Error(`TwiML status ${twimlResponse.status}`);
      if (!twiml.includes("<Connect") || !twiml.includes("<Stream")) {
        throw new Error("TwiML is not a bidirectional Connect/Stream");
      }
      if (twiml.includes("<Start")) throw new Error("TwiML must not use unidirectional Start/Stream");
      if (!twiml.includes('url="wss://bridge.example/media"')) {
        throw new Error(`TwiML stream URL missing: ${twiml}`);
      }

      const { ws, received } = await openSocket(`${bridge.httpUrl().replace("http", "ws")}/media`);
      ws.send(JSON.stringify({ event: "connected", protocol: "Call", version: "1.0.0" }));
      ws.send(JSON.stringify(startMessage("inbound")));
      await waitFor(() => received.some((message) => message.event === "media"), 2000, "greeting audio");
      ws.send(JSON.stringify(mediaFrame(inbound)));
      stt.emitSpeechStarted();
      await waitFor(() => received.some((message) => message.event === "clear"), 2000, "clear");
      stt.emitFinal("What is on this evening?");
      await waitFor(() => {
        const clearAt = received.findIndex((message) => message.event === "clear");
        return received.slice(clearAt + 1).some((message) => message.event === "mark");
      }, 2000, "reply mark");
      ws.send(
        JSON.stringify({
          event: "stop",
          streamSid: STREAM_SID,
          stop: { accountSid: "ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx", callSid: CALL_SID },
        }),
      );
      ws.close();
      const frames = assertFrames(received);
      const clearAt = received.findIndex((message) => message.event === "clear");
      const afterClear = received.slice(clearAt + 1).filter((message) => message.event === "media");
      if (afterClear.length < 1) throw new Error("no TTS frames after clear");
      const forwarded = Buffer.concat(stt.audio);
      if (!forwarded.equals(inbound)) throw new Error("inbound µ-law was not forwarded to STT");
      return {
        twiml,
        clearEvents: received.filter((message) => message.event === "clear").length,
        mediaFrames: frames.length,
        replyFrames: afterClear.length,
      };
    },
  );

  const staleReport = await runStaleScenario();

  return {
    ok: true,
    twimlUsesConnect: barge.twiml.includes("<Connect"),
    twimlUsesStart: barge.twiml.includes("<Start"),
    streamUrl: "wss://bridge.example/media",
    streamSid: STREAM_SID,
    clearEvents: barge.clearEvents,
    mediaFrames: barge.mediaFrames,
    replyFrames: barge.replyFrames,
    frameBytes: 160,
    user: "What is on this evening?",
    reply,
    staleFrames: staleReport.staleFrames,
    freshFrames: staleReport.freshFrames,
  };
}

async function runStaleScenario() {
  const stt = scriptedStt();
  let sawFirst = false;
  return withBridge(
    {
      authToken: "",
      bargeIn: true,
      paceMs: 0,
      greetingInbound: "",
      greetingOutbound: "",
    },
    {
      sttStart: stt.start,
      synthesize: async (text) => Buffer.alloc(160, text.includes("STALE") ? 0x11 : 0x22),
      complete: (history, signal) => {
        const user = [...history].reverse().find((message) => message.role === "user")?.content || "";
        if (user === "first utterance") {
          sawFirst = true;
          return new Promise((resolve, reject) => {
            const onAbort = () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
            if (signal?.aborted) {
              onAbort();
              return;
            }
            signal?.addEventListener("abort", onAbort, { once: true });
            setTimeout(() => resolve("STALE should not play"), 2500).unref?.();
          });
        }
        return Promise.resolve("The evening is clear, sir.");
      },
    },
    async (bridge) => {
      const { ws, received } = await openSocket(`${bridge.httpUrl().replace("http", "ws")}/media`);
      ws.send(JSON.stringify({ event: "connected", protocol: "Call", version: "1.0.0" }));
      ws.send(JSON.stringify(startMessage()));
      await waitFor(() => stt.ready(), 1000, "stt start");
      stt.emitFinal("first utterance");
      await waitFor(() => sawFirst, 1000, "first llm call");
      stt.emitSpeechStarted();
      await waitFor(() => received.some((message) => message.event === "clear"), 1000, "stale clear");
      await new Promise((resolve) => setTimeout(resolve, 30));
      stt.emitFinal("second utterance");
      await waitFor(() => received.some((message) => message.event === "mark"), 1000, "fresh mark");
      await new Promise((resolve) => setTimeout(resolve, 50));
      ws.close();
      const frames = assertFrames(received);
      const staleFrames = frames.filter((frame) => Buffer.from(frame.media.payload, "base64")[0] === 0x11).length;
      const freshFrames = frames.filter((frame) => Buffer.from(frame.media.payload, "base64")[0] === 0x22).length;
      if (staleFrames !== 0) throw new Error("stale TTS audio was sent to Twilio");
      if (freshFrames < 1) throw new Error("fresh TTS audio was not sent");
      return { staleFrames, freshFrames };
    },
  );
}
