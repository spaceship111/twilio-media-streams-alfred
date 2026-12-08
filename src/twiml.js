import twilio from "twilio";
import { firstHeader } from "./signature.js";

const { VoiceResponse } = twilio.twiml;

/** wss URL placed on `<Connect><Stream>`. An explicit PUBLIC_WSS_URL wins. */
export function resolveStreamUrl(req, config) {
  if (config.publicWssUrl) {
    const url = new URL(config.publicWssUrl);
    if (url.pathname === "/" || url.pathname === "") url.pathname = "/media";
    return url.toString();
  }
  const host = firstHeader(req.headers["x-forwarded-host"]) || req.headers.host;
  const proto = firstHeader(req.headers["x-forwarded-proto"]) || req.protocol || "http";
  const wsProto = proto === "https" ? "wss" : "ws";
  return `${wsProto}://${host}/media`;
}

/**
 * Bidirectional Media Stream. `<Connect><Stream>` is required so this server can
 * send audio back. `<Start><Stream>` is unidirectional and cannot play TTS.
 */
export function streamTwiml({ wssUrl, direction, statusCallback }) {
  const response = new VoiceResponse();
  const connect = response.connect({ action: "/voice/stream-ended", method: "POST" });
  const streamOptions = { url: wssUrl };
  if (statusCallback) {
    streamOptions.statusCallback = statusCallback;
    streamOptions.statusCallbackMethod = "POST";
  }
  const stream = connect.stream(streamOptions);
  stream.parameter({ name: "direction", value: direction });
  return response.toString();
}
