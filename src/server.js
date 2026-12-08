import { timingSafeEqual } from "node:crypto";
import http from "node:http";
import express from "express";
import { WebSocketServer, WebSocket } from "ws";
import { MediaSession } from "./session.js";
import { publicHttpUrl, publicWsUrl, signatureIsValid } from "./signature.js";
import { resolveStreamUrl, streamTwiml } from "./twiml.js";

function bearerMatches(header, token) {
  if (!header || !token) return false;
  const actual = Buffer.from(String(header));
  const expected = Buffer.from(`Bearer ${token}`);
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

export function createBridge({ config, log, sttStart, synthesize, complete, dial }) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", true);
  app.use(express.urlencoded({ extended: false }));
  app.use(express.json({ limit: "32kb" }));

  const sessions = new Set();
  let warnedUnsigned = false;
  const warnUnsigned = () => {
    if (warnedUnsigned || config.authToken) return;
    warnedUnsigned = true;
    log.warn("TWILIO_AUTH_TOKEN is unset; Twilio signature checks are off");
  };

  function requireSignature(req, res, next) {
    if (!config.authToken) {
      warnUnsigned();
      next();
      return;
    }
    const url = publicHttpUrl(req, config);
    const ok = signatureIsValid({
      authToken: config.authToken,
      signature: req.get("x-twilio-signature") || "",
      url,
      params: req.body || {},
    });
    if (!ok) {
      log.warn("rejected webhook signature", { url });
      res.status(403).type("text/plain").send("Forbidden");
      return;
    }
    next();
  }

  function sendStream(req, res, direction) {
    const wssUrl = resolveStreamUrl(req, config);
    const statusCallback = config.publicHttpBase ? `${config.publicHttpBase}/voice/stream-status` : "";
    const xml = streamTwiml({
      wssUrl,
      direction,
      statusCallback: statusCallback || undefined,
    });
    res.status(200).type("text/xml; charset=utf-8").send(xml);
  }

  app.get("/health", (_req, res) => {
    res.json({
      ok: true,
      streamPath: "/media",
      stt: config.sttProvider || "deepgram",
      tts: config.ttsProvider || "injected",
      llmConfigured: Boolean(config.llmApiKey && config.llmBaseUrl),
      deepgramConfigured: Boolean(config.deepgramApiKey),
      signatureRequired: Boolean(config.authToken),
      liveDial: config.allowLiveDial === true,
      activeStreams: sessions.size,
    });
  });

  app.get("/", (_req, res) => {
    res
      .type("text/plain")
      .send("Twilio Media Streams Alfred bridge. GET /health, POST /voice/inbound, WebSocket /media\n");
  });

  app.post("/voice/inbound", requireSignature, (req, res) => sendStream(req, res, "inbound"));
  app.post("/voice/outbound", requireSignature, (req, res) => sendStream(req, res, "outbound"));
  app.post("/voice/stream-ended", requireSignature, (_req, res) => {
    res.status(200).type("text/xml; charset=utf-8").send('<?xml version="1.0" encoding="UTF-8"?><Response/>');
  });
  app.post("/voice/status", requireSignature, (req, res) => {
    log.info("call status", { callSid: req.body?.CallSid, status: req.body?.CallStatus });
    res.sendStatus(204);
  });
  app.post("/voice/stream-status", requireSignature, (req, res) => {
    log.info("stream status", {
      callSid: req.body?.CallSid,
      streamSid: req.body?.StreamSid,
      event: req.body?.StreamEvent,
      error: req.body?.StreamError,
    });
    res.sendStatus(204);
  });

  app.post("/calls", async (req, res) => {
    if (config.allowLiveDial !== true) {
      res.status(403).json({
        error:
          "Live dialing is disabled. Set ALLOW_LIVE_DIAL=true only after the Twilio account is upgraded to pay-as-you-go and TWILIO_FROM_NUMBER is a number you own.",
      });
      return;
    }
    if (!bearerMatches(req.get("authorization"), config.dialToken)) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    const to = String(req.body?.to || "");
    if (!/^\+[1-9]\d{7,14}$/.test(to)) {
      res.status(400).json({ error: "to must be E.164, for example +85260000000" });
      return;
    }
    if (!config.fromNumber) {
      res.status(400).json({ error: "TWILIO_FROM_NUMBER is not set" });
      return;
    }
    const base = config.publicHttpBase || `http://127.0.0.1:${server.address()?.port || config.port}`;
    const voiceUrl = new URL("/voice/outbound", `${base}/`).toString();
    try {
      const call = await dial({ to, from: config.fromNumber, url: voiceUrl });
      res.status(201).json({ callSid: call.sid });
    } catch (error) {
      log.error("dial failed", error);
      res.status(502).json({ error: "Dial failed", detail: String(error?.message || error).slice(0, 300) });
    }
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({
    server,
    path: "/media",
    verifyClient: (info, callback) => {
      if (!config.authToken) {
        warnUnsigned();
        callback(true);
        return;
      }
      const url = publicWsUrl(info.req, config);
      const ok = signatureIsValid({
        authToken: config.authToken,
        signature: info.req.headers["x-twilio-signature"] || "",
        url,
        params: {},
      });
      if (!ok) {
        log.warn("rejected media signature", { url });
        callback(false, 403, "Forbidden");
        return;
      }
      callback(true);
    },
  });

  wss.on("connection", (socket) => {
    const session = new MediaSession({
      send: (payload) => {
        if (socket.readyState === WebSocket.OPEN) socket.send(payload);
      },
      deps: { sttStart, synthesize, complete },
      config,
      log,
    });
    sessions.add(session);
    socket.on("message", (data, isBinary) => {
      if (isBinary) {
        log.warn("ignored binary websocket frame");
        return;
      }
      let message;
      try {
        message = JSON.parse(data.toString());
      } catch {
        log.warn("ignored non-json websocket frame");
        return;
      }
      session.handle(message);
    });
    socket.on("close", () => {
      session.stop();
      sessions.delete(session);
    });
    socket.on("error", (error) => {
      log.error("media socket", error);
    });
  });

  return {
    app,
    server,
    wss,
    port() {
      return server.address()?.port;
    },
    httpUrl() {
      return `http://127.0.0.1:${server.address().port}`;
    },
    async listen(port = 0) {
      await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
    },
    async close() {
      for (const client of wss.clients) client.terminate();
      await new Promise((resolve) => wss.close(() => resolve()));
      if (server.listening) {
        await new Promise((resolve) => server.close(() => resolve()));
      }
    },
  };
}
