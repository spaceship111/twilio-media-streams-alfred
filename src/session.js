import {
  chunkMulaw,
  clearMessage,
  delay,
  markMessage,
  mediaMessage,
  MULAW_FRAME_BYTES,
} from "./audio.js";
import { limitSpeech, splitSpeech } from "./speech.js";

const APOLOGY = "I am sorry, sir. I could not complete that just now.";

export class MediaSession {
  constructor({ send, deps, config, log }) {
    this.send = send;
    this.deps = deps;
    this.config = config;
    this.log = log;
    this.turn = 0;
    this.streamSid = null;
    this.callSid = null;
    this.direction = "inbound";
    this.history = [];
    this.active = false;
    this.playing = false;
    this.abort = null;
    this.stt = null;
    this.stopped = false;
    this.pending = [];
  }

  handle(message) {
    if (!message || typeof message !== "object") return;
    switch (message.event) {
      case "connected":
        this.log.info("twilio connected", { protocol: message.protocol, version: message.version });
        return;
      case "start":
        this.onStart(message);
        return;
      case "media":
        this.onMedia(message);
        return;
      case "stop":
        this.log.info("twilio stop", { streamSid: message.streamSid, callSid: message.stop?.callSid });
        this.stop();
        return;
      case "dtmf":
        this.log.info("dtmf", { digit: message.dtmf?.digit });
        return;
      case "mark":
        this.log.debug("twilio mark", { name: message.mark?.name });
        return;
      default:
        this.log.debug("ignored twilio event", { event: message.event });
    }
  }

  onStart(message) {
    const start = message.start || {};
    this.streamSid = message.streamSid || start.streamSid || null;
    this.callSid = start.callSid || null;
    this.direction = start.customParameters?.direction === "outbound" ? "outbound" : "inbound";
    const format = start.mediaFormat || {};
    if (format.encoding && format.encoding !== "audio/x-mulaw") {
      this.log.warn("unexpected encoding", format);
    }
    if (format.sampleRate && Number(format.sampleRate) !== 8000) {
      this.log.warn("unexpected sample rate", format);
    }
    this.log.info("stream start", {
      streamSid: this.streamSid,
      callSid: this.callSid,
      direction: this.direction,
    });
    try {
      this.stt = this.deps.sttStart({
        onFinal: (text) => {
          this.onFinal(text).catch((error) => this.log.error("utterance failed", error));
        },
        onSpeechStarted: () => this.onSpeechStarted(),
        onError: (error) => this.log.error("stt", error),
      });
    } catch (error) {
      this.log.error("stt start failed", error);
    }
    const greeting = this.direction === "outbound" ? this.config.greetingOutbound : this.config.greetingInbound;
    if (greeting && greeting.trim()) {
      this.speakGreeting(greeting.trim()).catch((error) => this.log.error("greeting failed", error));
    }
  }

  onMedia(message) {
    if (!this.streamSid || (message.streamSid && message.streamSid !== this.streamSid)) return;
    const track = message.media?.track;
    if (track && track !== "inbound") return;
    const payload = message.media?.payload;
    if (!payload) return;
    const mulaw = Buffer.from(payload, "base64");
    if (mulaw.length === 0) return;
    this.stt?.sendAudio(mulaw);
  }

  onSpeechStarted() {
    if (this.config.bargeIn === false) return;
    if (!this.active && !this.playing) return;
    this.cancel("barge-in");
  }

  cancel(reason) {
    if (!this.active && !this.playing) return;
    this.turn += 1;
    this.active = false;
    this.playing = false;
    const abort = this.abort;
    this.abort = null;
    abort?.abort();
    if (this.config.bargeIn !== false && this.streamSid) {
      this.send(clearMessage(this.streamSid));
      this.log.info("sent clear", { reason, streamSid: this.streamSid });
    }
  }

  async onFinal(text) {
    const cleaned = String(text || "").replace(/\s+/g, " ").trim();
    if (cleaned.length < 2 || this.stopped) return;
    if (this.active && this.config.bargeIn === false) {
      this.pending.push(cleaned);
      if (this.pending.length > 2) this.pending.shift();
      return;
    }
    if (this.active && this.config.bargeIn !== false) this.cancel("new-utterance");
    await this.respond(cleaned);
  }

  async drain() {
    if (this.config.bargeIn !== false) return;
    while (this.pending.length && !this.stopped && !this.active) {
      const next = this.pending.shift();
      await this.respond(next);
    }
  }

  async speakGreeting(greeting) {
    const my = ++this.turn;
    this.active = true;
    this.abort = new AbortController();
    this.history.push({ role: "assistant", content: greeting });
    this.trimHistory();
    try {
      await this.playText(greeting, my);
    } finally {
      await this.finish(my);
    }
  }

  async respond(text) {
    if (this.stopped) return;
    const my = ++this.turn;
    this.active = true;
    const abort = new AbortController();
    this.abort = abort;
    try {
      this.history.push({ role: "user", content: text });
      this.trimHistory();
      this.log.info("caller", { callSid: this.callSid, text });
      let reply;
      try {
        reply = await this.deps.complete(this.history.slice(), abort.signal);
      } catch (error) {
        if (my !== this.turn || abort.signal.aborted || error?.name === "AbortError" || this.stopped) return;
        this.log.error("llm failed", error);
        reply = APOLOGY;
      }
      if (my !== this.turn || this.stopped) return;
      reply = limitSpeech(reply, this.config.maxSpeechChars || 500);
      if (!reply) return;
      this.history.push({ role: "assistant", content: reply });
      this.trimHistory();
      this.log.info("alfred", { callSid: this.callSid, text: reply });
      await this.playText(reply, my);
    } finally {
      await this.finish(my);
    }
  }

  async finish(my) {
    if (this.turn !== my) return;
    this.active = false;
    this.playing = false;
    await this.drain();
  }

  async playText(text, my) {
    const sentences = splitSpeech(limitSpeech(text, this.config.maxSpeechChars || 500));
    for (const sentence of sentences) {
      if (my !== this.turn || this.stopped) return;
      let audio;
      try {
        audio = await this.deps.synthesize(sentence, this.abort?.signal);
      } catch (error) {
        if (my !== this.turn || this.abort?.signal.aborted || this.stopped) return;
        this.log.error("tts failed", error);
        return;
      }
      if (my !== this.turn || this.stopped) return;
      await this.playBuffer(audio, my);
    }
  }

  async playBuffer(audio, my) {
    const frames = chunkMulaw(audio, MULAW_FRAME_BYTES);
    if (frames.length === 0 || !this.streamSid) return;
    this.playing = true;
    const paceMs = Number.isFinite(this.config.paceMs) ? this.config.paceMs : 20;
    try {
      for (let i = 0; i < frames.length; i += 1) {
        if (my !== this.turn || this.stopped) return;
        this.send(mediaMessage(this.streamSid, frames[i]));
        if (paceMs > 0 && i < frames.length - 1) await delay(paceMs);
      }
      if (my === this.turn && !this.stopped) {
        this.send(markMessage(this.streamSid, `utt-${my}`));
      }
    } finally {
      if (this.turn === my) this.playing = false;
    }
  }

  trimHistory() {
    const max = this.config.maxHistory || 12;
    if (this.history.length > max) this.history.splice(0, this.history.length - max);
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    this.turn += 1;
    this.active = false;
    this.playing = false;
    this.abort?.abort();
    this.abort = null;
    try {
      this.stt?.close();
    } catch {
      // Closing STT is best-effort.
    }
    this.stt = null;
  }
}
