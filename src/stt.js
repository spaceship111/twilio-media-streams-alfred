import WebSocket from "ws";
import { createTranscriptAssembler } from "./transcript.js";

export function buildListenUrl(config) {
  const url = new URL(config.deepgramListenUrl || "wss://api.deepgram.com/v1/listen");
  url.searchParams.set("encoding", "mulaw");
  url.searchParams.set("sample_rate", "8000");
  url.searchParams.set("channels", "1");
  url.searchParams.set("model", config.deepgramSttModel || "nova-3");
  url.searchParams.set("language", config.deepgramLanguage || "en");
  url.searchParams.set("punctuate", "true");
  url.searchParams.set("smart_format", "true");
  url.searchParams.set("interim_results", "true");
  url.searchParams.set("vad_events", "true");
  url.searchParams.set("endpointing", String(config.deepgramEndpointingMs ?? 400));
  url.searchParams.set("utterance_end_ms", "1000");
  return url.toString();
}

/**
 * Open one Deepgram live transcription socket per call.
 * Audio is raw µ-law 8 kHz, the same bytes Twilio puts in media.payload.
 */
export function createDeepgramStt(config) {
  return function start(handlers) {
    if (!config.deepgramApiKey) {
      handlers.onError?.(new Error("DEEPGRAM_API_KEY is not set"));
      return { sendAudio() {}, close() {} };
    }

    let closedByUs = false;
    let attempts = 0;
    let socket = null;
    let reconnectTimer = null;
    const pending = [];
    const assembler = createTranscriptAssembler({
      onFinal: handlers.onFinal,
      onSpeechStarted: handlers.onSpeechStarted,
    });

    const connect = () => {
      const ws = new WebSocket(buildListenUrl(config), {
        headers: { Authorization: `Token ${config.deepgramApiKey}` },
      });
      socket = ws;
      ws.on("open", () => {
        attempts = 0;
        while (pending.length && ws.readyState === WebSocket.OPEN) {
          ws.send(pending.shift());
        }
      });
      ws.on("message", (data, isBinary) => {
        if (isBinary) return;
        let message;
        try {
          message = JSON.parse(data.toString());
        } catch {
          return;
        }
        if (message.type === "Error") {
          handlers.onError?.(new Error(message.description || message.message || "Deepgram STT error"));
          return;
        }
        assembler.push(message);
      });
      ws.on("close", () => {
        if (closedByUs) return;
        if (attempts < 2) {
          attempts += 1;
          reconnectTimer = setTimeout(connect, 250);
          reconnectTimer.unref?.();
        } else {
          handlers.onError?.(new Error("Deepgram STT connection closed"));
        }
      });
      ws.on("error", (error) => {
        handlers.onError?.(error);
      });
    };

    connect();
    const keepAlive = setInterval(() => {
      if (socket && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: "KeepAlive" }));
      }
    }, 5000);
    keepAlive.unref?.();

    return {
      sendAudio(buffer) {
        const chunk = Buffer.from(buffer);
        if (socket && socket.readyState === WebSocket.OPEN) socket.send(chunk);
        else if (pending.length < 50) pending.push(chunk);
      },
      close() {
        closedByUs = true;
        clearInterval(keepAlive);
        if (reconnectTimer) clearTimeout(reconnectTimer);
        try {
          if (socket && socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ type: "CloseStream" }));
          }
        } catch {
          // The socket is already going away.
        }
        try {
          socket?.close();
        } catch {
          // Ignore a second close.
        }
      },
    };
  };
}
