# Twilio Media Streams bridge for Alfred

A small Node server for a live two-way phone call: a Hong Kong mobile on one side, and an Alfred-style assistant on the other. Twilio carries the call. This process owns the speech.

Twilio opens a **bidirectional** Media Stream with `<Connect><Stream>`. Caller audio arrives as base64 µ-law (8 kHz, mono). The server streams those bytes to Deepgram for speech-to-text. When an utterance is final, it calls an OpenAI-compatible chat completions API with an Alfred system prompt, synthesizes the reply as µ-law 8 kHz, and sends it back to Twilio in 20 ms frames (160 bytes). If the caller talks over the reply, the server sends a `clear` event so Twilio drops the audio it has not played yet.

Conversation Relay is not used. Twilio does not transcribe or speak for the assistant.

```
HK mobile  →  Twilio Voice  →  wss://…/media
                 ↑                    │
                 │                    ├─ µ-law 8 kHz → Deepgram STT
                 │                    ├─ final text → chat completions (Alfred)
                 │                    └─ Deepgram TTS → 160-byte media events
                 └──────── playback ──┘
```

## Run locally

Node.js 20 or newer.

```bash
npm install
npm test
npm run dry-run
npm start
```

`npm test` and `npm run dry-run` use a mocked media path. They do not call Twilio, Deepgram, or an LLM, and they do not need a `.env` file.

`npm start` listens on `PORT` (default **8080**) and reads `.env` from the working directory when that file exists. Copy the example and fill it in before a live call:

```bash
cp .env.example .env
```

Check the process:

```bash
curl -s http://127.0.0.1:8080/health
```

With no `PUBLIC_WSS_URL`, a local POST shows the TwiML this host would serve. Twilio cannot use `ws://127.0.0.1`; set the public `wss://` URL before pointing a number here.

```bash
curl -s -X POST http://127.0.0.1:8080/voice/inbound \
  -H 'Content-Type: application/x-www-form-urlencoded' \
  --data 'CallSid=CA123&From=%2B85260000001'
```

The response is `<Connect><Stream url="…"></Stream></Connect>`. It is not `<Start><Stream>`, which cannot play audio back into the call.

### Dry-run

`npm run dry-run` opens the real WebSocket, sends Twilio's `connected` → `start` → `media` → `stop` sequence, and checks the result:

- inbound `media.payload` is decoded as raw µ-law and handed to STT
- a final utterance calls the (mock) LLM
- TTS comes back as `media` events whose payload is 160 bytes
- speech during playback produces a `clear` event
- a reply that loses the barge-in race is not played

A successful run prints JSON with `"ok": true`.

## Environment

| Variable | Purpose |
| --- | --- |
| `PORT` | Local HTTP and WebSocket port. Default `8080`. |
| `PUBLIC_HTTP_BASE` | `https://` origin Twilio uses for webhooks. Required for signature checks behind a tunnel. |
| `PUBLIC_WSS_URL` | `wss://…/media` on port **443**. This is the URL written into the TwiML. |
| `TWILIO_ACCOUNT_SID` | Account SID. Needed only to place an outbound call. |
| `TWILIO_AUTH_TOKEN` | When set, HTTP webhooks and the `/media` upgrade must carry a valid `X-Twilio-Signature`. |
| `TWILIO_FROM_NUMBER` | E.164 number you own. Used as `From` on outbound calls. |
| `ALLOW_LIVE_DIAL` | Default `false`. `true` allows `POST /calls` to place a real call. |
| `DIAL_TOKEN` | Bearer secret required by `POST /calls`. |
| `STT_PROVIDER` | `deepgram`. |
| `DEEPGRAM_API_KEY` | Deepgram key for live STT and the default TTS. |
| `DEEPGRAM_STT_MODEL` | Default `nova-3`. Use `nova-2` if the key does not have Nova-3. |
| `DEEPGRAM_LANGUAGE` | Default `en`. Nova-3 also accepts `multi`. |
| `DEEPGRAM_ENDPOINTING_MS` | Silence before Deepgram ends an utterance. Default `400`. |
| `TTS_PROVIDER` | `deepgram` (default) or `openai`. |
| `DEEPGRAM_TTS_MODEL` | Default `aura-2-draco-en` (British, baritone). |
| `LLM_BASE_URL` | OpenAI-compatible origin, including `/v1` if the server uses that prefix. |
| `LLM_API_KEY` | Bearer token for chat completions. |
| `LLM_MODEL` | Model name sent as `model`. |
| `LLM_MAX_TOKENS` | Default `120`, so replies stay short enough to speak. |
| `LLM_TEMPERATURE` | Sent only when set. Clear it if the model rejects `temperature`. |
| `ALFRED_SYSTEM_PROMPT` | Replaces the built-in Alfred prompt when set. |
| `GREETING_INBOUND` / `GREETING_OUTBOUND` | First thing Alfred says, via TTS, not Twilio `<Say>`. |
| `BARGE_IN` | Default `true`. Sends `clear` when the caller talks over Alfred. |
| `TTS_PACE_MS` | Gap between outbound frames. Default `20`. |
| `TTS_BASE_URL`, `TTS_API_KEY`, `TTS_MODEL`, `TTS_VOICE` | Used only when `TTS_PROVIDER=openai`. |

`.env.example` has placeholders only. Do not put a real token in it.

The chat client posts to `{LLM_BASE_URL}/chat/completions` (it does not double the path if you already included `/chat/completions`). The body is a normal `messages` array: the Alfred system prompt, then the call so far.

## Expose `wss` on port 443

Twilio will only connect the stream to `wss://` on **TCP 443**. Leave this server on 8080 and let a tunnel terminate TLS.

Set `PUBLIC_HTTP_BASE` and `PUBLIC_WSS_URL` to that public host, then restart `npm start`. With the auth token set, signature checks use those URLs, because they are the URLs Twilio signs.

### ngrok

```bash
ngrok http 8080
```

If ngrok prints `https://abcd.ngrok-free.app`:

```bash
PUBLIC_HTTP_BASE=https://abcd.ngrok-free.app
PUBLIC_WSS_URL=wss://abcd.ngrok-free.app/media
```

### Cloudflare Tunnel

Quick tunnel:

```bash
cloudflared tunnel --url http://127.0.0.1:8080
```

Use the printed `https://….trycloudflare.com` host the same way (`https://` for `PUBLIC_HTTP_BASE`, `wss://` plus `/media` for `PUBLIC_WSS_URL`).

A named tunnel that already routes a hostname to `http://127.0.0.1:8080` works the same, as long as it forwards the WebSocket upgrade.

If Twilio's debugger shows **31920** (stream WebSocket connection closed) with a Cloudflare quick tunnel, switch to ngrok or a named tunnel. The upgrade has to reach this process intact.

## Point a Twilio number at the bridge

In the Twilio Console: **Phone Numbers → Manage → Active numbers → (your number) → Voice configuration**.

| Setting | Value |
| --- | --- |
| A call comes in | Webhook, HTTP POST, `https://YOUR_HOST/voice/inbound` |
| Call status changes | `https://YOUR_HOST/voice/status` |

Save. Call that number from the mobile. The inbound webhook returns the `<Connect><Stream>` document, Twilio connects to `wss://YOUR_HOST/media`, and Alfred greets the caller.

Outbound, after the account can place real calls, from the machine running the server:

```bash
curl -sS -X POST http://127.0.0.1:8080/calls \
  -H "Authorization: Bearer $DIAL_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"to":"+852XXXXXXXX"}'
```

That request **places a paid call**. The server rejects it unless `ALLOW_LIVE_DIAL=true`, `DIAL_TOKEN` matches, and `TWILIO_FROM_NUMBER` is set. `to` is E.164 (`+852` and eight digits for a Hong Kong mobile). Dialing Hong Kong from a US number also needs Hong Kong enabled under **Voice → Settings → Geo permissions**. International voice rates apply.

## Trial accounts

A live stream needs an **upgraded pay-as-you-go account** and a **From number you own**. A trial account blocks Media Streams. Trial voice also plays a preamble, only reaches verified numbers, and uses a shared From number that is not kept after upgrade.

This repository does not upgrade an account, buy a number, charge a card, or place a call. `ALLOW_LIVE_DIAL` defaults to false.

If a call never opens `/media`, check the Console debugger. Trial-only features fail with error **10002**.

## After upgrade

1. Upgrade the trial to pay-as-you-go in the Console (Trial banner or **Upgrade your account**). Add the billing details there yourself.
2. Buy one **US local** number with Voice. Twilio's published price is about **$1.15 per month**. Use that number as `TWILIO_FROM_NUMBER`. Release the shared trial number; it does not stay with the account.
3. If Alfred should dial the Hong Kong mobile, enable Hong Kong under Voice geo permissions.
4. Create a Deepgram key and an OpenAI-compatible key. Put them in `.env` only.
5. Start the server, open a port-443 tunnel, and set the number's voice webhook to `https://YOUR_HOST/voice/inbound`.
6. Call the US number from the Hong Kong mobile. For the other direction, set `ALLOW_LIVE_DIAL=true` and `POST /calls` with `to` set to the `+852` number.
7. Watch stdout. Final caller text and Alfred's reply are logged. `/health` shows whether the keys are present. It does not show the keys.

## Alfred and the local shim

The live path is `LLM_BASE_URL` + `LLM_API_KEY` + `LLM_MODEL`. Alfred has no native phone or streaming-voice API, so the persona is the system prompt on that chat completions call.

A later local shim at `http://127.0.0.1:8787/v1` can be tried by setting `LLM_BASE_URL` to that origin **only if** it implements `POST /v1/chat/completions`. That shim is WAV and mailbox based. It does not stream, so it is a poor fit for barge-in. Keep the direct OpenAI-compatible endpoint as the path for real calls.

`TTS_PROVIDER=openai` is optional. It expects `POST /audio/speech` with raw PCM at 24 kHz (`response_format=pcm`) and resamples to µ-law 8 kHz. Deepgram Aura is the default because it returns µ-law 8 kHz directly. The WAV container is removed before anything is sent to Twilio (Twilio error **31950** if a header is included).

## What the server speaks

| Path | Role |
| --- | --- |
| `POST /voice/inbound` | TwiML for a call into your Twilio number. |
| `POST /voice/outbound` | Same stream, with `direction=outbound`, used as the call URL for `POST /calls`. |
| `POST /voice/stream-ended` | Empty TwiML after `<Connect>` ends, so the call does not fall through to Twilio `<Say>`. |
| `POST /voice/status`, `POST /voice/stream-status` | Logs and returns 204. |
| `GET /health` | Process status. No secrets. |
| WebSocket `/media` | Twilio Media Streams: `connected`, `start` (saves `streamSid`), `media`, `stop`. |
| `POST /calls` | Outbound dial. Off unless `ALLOW_LIVE_DIAL=true`. |

Outbound audio events are only `media`, `mark`, and `clear`, with the `streamSid` from `start`. Each `media.payload` is base64 µ-law with no audio-file header.

## Troubleshooting

- **403 on the voice webhook or the socket.** `TWILIO_AUTH_TOKEN` is set and the signature did not match. `PUBLIC_HTTP_BASE` must be the exact `https` URL configured on the number, and `PUBLIC_WSS_URL` must be the exact `wss` URL in the TwiML, including `/media`.
- **31920.** The tunnel closed the WebSocket. Confirm the public URL is `wss` on 443 and that the proxy forwards the upgrade.
- **31950.** Audio frames included a file header. This server strips WAV headers from Deepgram. A replacement TTS must emit raw µ-law.
- **31951.** A message back to Twilio had an unknown field or the wrong `streamSid`.
- **Caller hears silence.** `DEEPGRAM_API_KEY` or the LLM key is missing. `/health` reports `deepgramConfigured` and `llmConfigured`.
- **LLM 400.** Clear `LLM_TEMPERATURE`. Some models want a different token field than `max_tokens`; the request sends `max_tokens`.

## Layout

| File | Role |
| --- | --- |
| `src/index.js` | Loads `.env` and listens. |
| `src/server.js` | HTTP routes, signature checks, WebSocket. |
| `src/session.js` | One call: STT, Alfred, paced TTS, barge-in `clear`. |
| `src/twiml.js` | `<Connect><Stream>`. |
| `src/stt.js` | Deepgram live listen, µ-law 8 kHz. |
| `src/tts.js` | Deepgram speak, or OpenAI PCM resampled to µ-law. |
| `src/llm.js` | OpenAI-compatible chat completions. |
| `src/dry-run.js` | Mocked call used by `npm run dry-run`. |
