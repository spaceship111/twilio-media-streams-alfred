import test from "node:test";
import assert from "node:assert/strict";
import twilio from "twilio";
import WebSocket from "ws";
import { silentLog } from "../src/log.js";
import { createBridge } from "../src/server.js";
import { signatureIsValid } from "../src/signature.js";

const TOKEN = "unit-test-auth-token";

function noopDeps() {
  return {
    sttStart() {
      return { sendAudio() {}, close() {} };
    },
    async synthesize() {
      return Buffer.alloc(160, 0xff);
    },
    async complete() {
      return "Yes, sir.";
    },
  };
}

async function listen(config, dial) {
  const bridge = createBridge({
    config,
    log: silentLog,
    dial,
    ...noopDeps(),
  });
  await bridge.listen(0);
  return bridge;
}

test("webhook signature accepts the Twilio SDK signature and rejects a bad one", async () => {
  const bridge = await listen({
    authToken: TOKEN,
    publicHttpBase: "https://bridge.example",
    publicWssUrl: "wss://bridge.example/media",
    allowLiveDial: false,
  });
  try {
    const params = { CallSid: "CA123", From: "+85260000001", To: "+15550001111" };
    const url = "https://bridge.example/voice/inbound";
    const signature = twilio.getExpectedTwilioSignature(TOKEN, url, params);
    const good = await fetch(`${bridge.httpUrl()}/voice/inbound`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "X-Twilio-Signature": signature,
      },
      body: new URLSearchParams(params),
    });
    const xml = await good.text();
    assert.equal(good.status, 200);
    assert.match(xml, /<Connect[\s>]/);
    assert.match(xml, /<Stream /);
    assert.equal(xml.includes("<Start"), false);
    assert.match(xml, /wss:\/\/bridge\.example\/media/);
    assert.match(xml, /name="direction" value="inbound"/);

    const bad = await fetch(`${bridge.httpUrl()}/voice/inbound`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "X-Twilio-Signature": "not-a-signature",
      },
      body: new URLSearchParams(params),
    });
    assert.equal(bad.status, 403);
  } finally {
    await bridge.close();
  }
});

test("media websocket requires a valid signature when the auth token is set", async () => {
  const bridge = await listen({
    authToken: TOKEN,
    publicWssUrl: "wss://bridge.example/media",
  });
  try {
    const wsUrl = `${bridge.httpUrl().replace("http", "ws")}/media`;
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      ws.on("open", () => {
        ws.close();
        reject(new Error("unsigned socket was accepted"));
      });
      ws.on("unexpected-response", (_req, res) => {
        assert.equal(res.statusCode, 403);
        res.resume();
        resolve();
      });
      ws.on("error", () => {});
    });

    const signature = twilio.getExpectedTwilioSignature(TOKEN, "wss://bridge.example/media", {});
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl, { headers: { "X-Twilio-Signature": signature } });
      ws.on("open", () => {
        ws.close();
        resolve();
      });
      ws.on("unexpected-response", (_req, res) => {
        res.resume();
        reject(new Error(`signed socket rejected with ${res.statusCode}`));
      });
      ws.on("error", reject);
    });

    const httpsSig = twilio.getExpectedTwilioSignature(TOKEN, "https://bridge.example/media", {});
    assert.equal(
      signatureIsValid({
        authToken: TOKEN,
        signature: httpsSig,
        url: "wss://bridge.example/media",
        params: {},
      }),
      true,
    );
  } finally {
    await bridge.close();
  }
});

test("live dial stays off unless explicitly enabled", async () => {
  let dials = 0;
  const blocked = await listen({ allowLiveDial: false, fromNumber: "+15550001111", dialToken: "secret" }, async () => {
    dials += 1;
    return { sid: "CA_SHOULD_NOT" };
  });
  try {
    const response = await fetch(`${blocked.httpUrl()}/calls`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer secret" },
      body: JSON.stringify({ to: "+85260000001" }),
    });
    assert.equal(response.status, 403);
    assert.equal(dials, 0);
  } finally {
    await blocked.close();
  }

  const open = await listen(
    {
      allowLiveDial: true,
      fromNumber: "+15550001111",
      dialToken: "secret",
      publicHttpBase: "https://bridge.example",
    },
    async ({ to, from, url }) => {
      dials += 1;
      assert.equal(to, "+85260000001");
      assert.equal(from, "+15550001111");
      assert.equal(url, "https://bridge.example/voice/outbound");
      return { sid: "CA_TEST" };
    },
  );
  try {
    const denied = await fetch(`${open.httpUrl()}/calls`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer wrong" },
      body: JSON.stringify({ to: "+85260000001" }),
    });
    assert.equal(denied.status, 403);
    const accepted = await fetch(`${open.httpUrl()}/calls`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer secret" },
      body: JSON.stringify({ to: "+85260000001" }),
    });
    assert.equal(accepted.status, 201);
    assert.deepEqual(await accepted.json(), { callSid: "CA_TEST" });
    assert.equal(dials, 1);
  } finally {
    await open.close();
  }
});
