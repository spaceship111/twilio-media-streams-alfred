import twilio from "twilio";

function safeValidate(authToken, signature, url, params) {
  try {
    return twilio.validateRequest(authToken, signature, url, params);
  } catch {
    return false;
  }
}

/**
 * Validate an X-Twilio-Signature with the Twilio SDK.
 * WebSocket handshakes are signed against the public wss URL. If that check fails,
 * the same path on https is tried, because some proxies present the upgrade as https.
 */
export function signatureIsValid({ authToken, signature, url, params }) {
  if (!authToken || !signature || !url) return false;
  const body = params && typeof params === "object" ? params : {};
  if (safeValidate(authToken, signature, url, body)) return true;
  if (url.startsWith("wss://")) {
    const asHttps = `https://${url.slice("wss://".length)}`;
    if (safeValidate(authToken, signature, asHttps, body)) return true;
  }
  return false;
}

export function firstHeader(value) {
  if (!value) return "";
  return String(value).split(",")[0].trim();
}

export function publicHttpUrl(req, config) {
  const pathAndQuery = req.originalUrl || req.url || "/";
  if (config.publicHttpBase) {
    return new URL(pathAndQuery, `${config.publicHttpBase}/`).toString();
  }
  const proto = firstHeader(req.headers["x-forwarded-proto"]) || req.protocol || "https";
  const host = firstHeader(req.headers["x-forwarded-host"]) || req.headers.host;
  return `${proto}://${host}${pathAndQuery}`;
}

export function publicWsUrl(req, config) {
  const pathAndQuery = req.url || "/media";
  if (config.publicWssUrl) {
    const base = new URL(config.publicWssUrl);
    const incoming = new URL(pathAndQuery, "wss://placeholder.invalid");
    base.pathname = incoming.pathname || "/media";
    base.search = incoming.search;
    return base.toString();
  }
  const host = firstHeader(req.headers["x-forwarded-host"]) || req.headers.host;
  return `wss://${host}${pathAndQuery}`;
}
