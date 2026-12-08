import test from "node:test";
import assert from "node:assert/strict";
import {
  chunkMulaw,
  extractWavData,
  mediaMessage,
  mulawToPcm16,
  pcm16ToMulaw,
  pcm16le24kToMulaw8k,
} from "../src/audio.js";
import { limitSpeech, speakableContent, splitSpeech } from "../src/speech.js";
import { createTranscriptAssembler } from "../src/transcript.js";

test("µ-law silence and round trip", () => {
  assert.equal(pcm16ToMulaw(0), 0xff);
  assert.equal(mulawToPcm16(0xff), 0);
  for (const sample of [0, 50, -50, 400, -400, 2000, -8000, 16000]) {
    const decoded = mulawToPcm16(pcm16ToMulaw(sample));
    const tolerance = Math.max(80, Math.abs(sample) * 0.08);
    assert.ok(Math.abs(decoded - sample) <= tolerance, `${sample} decoded to ${decoded}`);
    if (sample !== 0) assert.equal(Math.sign(decoded), Math.sign(sample));
  }
});

test("frames are 20 ms and the short tail is padded with silence", () => {
  const raw = Buffer.alloc(161, 0x10);
  const frames = chunkMulaw(raw);
  assert.equal(frames.length, 2);
  assert.equal(frames[0].length, 160);
  assert.equal(frames[1].length, 160);
  assert.equal(frames[1][0], 0x10);
  assert.equal(frames[1][1], 0xff);
  const message = JSON.parse(mediaMessage("MZ1", frames[0]));
  assert.equal(message.event, "media");
  assert.equal(message.streamSid, "MZ1");
  assert.equal(Buffer.from(message.media.payload, "base64").length, 160);
  assert.deepEqual(Object.keys(message).sort(), ["event", "media", "streamSid"]);
});

test("WAV data chunk is extracted past a fact chunk", () => {
  const payload = Buffer.from([1, 2, 3, 4, 5]);
  const fmtBody = Buffer.alloc(16);
  fmtBody.writeUInt16LE(7, 0);
  fmtBody.writeUInt16LE(1, 2);
  fmtBody.writeUInt32LE(8000, 4);
  fmtBody.writeUInt32LE(8000, 8);
  fmtBody.writeUInt16LE(1, 12);
  fmtBody.writeUInt16LE(8, 14);
  const factBody = Buffer.alloc(4);
  factBody.writeUInt32LE(payload.length, 0);
  const body = Buffer.concat([wavChunk("fmt ", fmtBody), wavChunk("fact", factBody), wavChunk("data", payload)]);
  const header = Buffer.alloc(12);
  header.write("RIFF", 0);
  header.writeUInt32LE(4 + body.length, 4);
  header.write("WAVE", 8);
  const extracted = extractWavData(Buffer.concat([header, body]));
  assert.deepEqual([...extracted], [...payload]);
  const raw = Buffer.from([9, 9, 9]);
  assert.deepEqual([...extractWavData(raw)], [9, 9, 9]);
});

test("24 kHz PCM averages down to 8 kHz µ-law", () => {
  const pcm = Buffer.alloc(48);
  for (let i = 0; i < 24; i += 1) pcm.writeInt16LE(i * 100, i * 2);
  const mulaw = pcm16le24kToMulaw8k(pcm);
  assert.equal(mulaw.length, 8);
});

test("speech helpers strip markup and keep sentences short", () => {
  assert.equal(speakableContent([{ type: "text", text: "**Hello**" }]), "Hello");
  const limited = limitSpeech(`${"a".repeat(80)}. ${"b".repeat(500)}`, 100);
  assert.ok(limited.endsWith("."));
  assert.ok(limited.length < 100);
  assert.deepEqual(splitSpeech("One. Two? Three!"), ["One.", "Two?", "Three!"]);
});

test("Deepgram finals flush once", () => {
  const finals = [];
  const assembler = createTranscriptAssembler({
    onFinal: (text) => finals.push(text),
    onSpeechStarted: () => finals.push("speech"),
  });
  assembler.push({ type: "SpeechStarted" });
  assembler.push({
    type: "Results",
    is_final: true,
    speech_final: false,
    channel: { alternatives: [{ transcript: "What is" }] },
  });
  assembler.push({
    type: "Results",
    is_final: true,
    speech_final: true,
    channel: { alternatives: [{ transcript: "on this evening?" }] },
  });
  assembler.push({ type: "UtteranceEnd" });
  assert.deepEqual(finals, ["speech", "What is on this evening?"]);
});

function wavChunk(id, data) {
  const header = Buffer.alloc(8);
  header.write(id, 0);
  header.writeUInt32LE(data.length, 4);
  const pad = data.length % 2 === 1 ? Buffer.from([0]) : Buffer.alloc(0);
  return Buffer.concat([header, data, pad]);
}
