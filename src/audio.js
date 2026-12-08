const BIAS = 0x84;
const CLIP = 32635;

export const MULAW_FRAME_BYTES = 160;
export const MULAW_SILENCE = 0xff;

/** G.711 µ-law encode of one 16-bit PCM sample. Silence encodes to 0xFF. */
export function pcm16ToMulaw(sample) {
  const negative = sample < 0;
  let magnitude = negative ? -sample : sample;
  if (magnitude > CLIP) magnitude = CLIP;
  magnitude += BIAS;
  let exponent = 7;
  for (let mask = 0x4000; (magnitude & mask) === 0 && exponent > 0; exponent -= 1, mask >>= 1) {
    // Walk down until the exponent bit is set.
  }
  const mantissa = (magnitude >> (exponent + 3)) & 0x0f;
  const sign = negative ? 0x80 : 0;
  return (~(sign | (exponent << 4) | mantissa)) & 0xff;
}

/** G.711 µ-law decode to a 16-bit PCM sample. */
export function mulawToPcm16(mulawByte) {
  const mulaw = (~mulawByte) & 0xff;
  const sign = mulaw & 0x80;
  const exponent = (mulaw >> 4) & 0x07;
  const mantissa = mulaw & 0x0f;
  let sample = ((mantissa << 3) + BIAS) << exponent;
  sample -= BIAS;
  return sign ? -sample : sample;
}

/**
 * Downsample 24 kHz signed little-endian PCM to 8 kHz µ-law.
 * OpenAI-compatible /audio/speech with response_format=pcm is 24 kHz mono.
 */
export function pcm16le24kToMulaw8k(pcm) {
  const samples = Math.floor(pcm.length / 2);
  const outSamples = Math.floor(samples / 3);
  const out = Buffer.alloc(outSamples);
  for (let i = 0; i < outSamples; i += 1) {
    const base = i * 3;
    let sum = 0;
    for (let j = 0; j < 3; j += 1) sum += pcm.readInt16LE((base + j) * 2);
    out[i] = pcm16ToMulaw(Math.round(sum / 3));
  }
  return out;
}

/**
 * Pull the data chunk out of a WAV container.
 * Deepgram mulaw responses are WAV (format 7). Twilio must not receive the header.
 * A buffer that is not a RIFF/WAVE file is returned unchanged (already raw µ-law).
 */
export function extractWavData(buf) {
  if (buf.length < 12 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
    return buf;
  }
  let format = null;
  let data = null;
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const id = buf.toString("ascii", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (start + size > buf.length) break;
    if (id === "fmt " && size >= 2) format = buf.readUInt16LE(start);
    if (id === "data") data = Buffer.from(buf.subarray(start, start + size));
    offset = start + size + (size % 2);
  }
  if (!data) throw new Error("WAV data chunk not found");
  if (format !== null && format !== 7) {
    throw new Error(`Expected µ-law WAV (format 7), received format ${format}`);
  }
  return data;
}

/** Split raw µ-law into 20 ms frames (160 bytes at 8 kHz). The last frame is padded with silence. */
export function chunkMulaw(buffer, frameBytes = MULAW_FRAME_BYTES) {
  if (!buffer || buffer.length === 0) return [];
  const frames = [];
  for (let offset = 0; offset < buffer.length; offset += frameBytes) {
    const slice = buffer.subarray(offset, Math.min(offset + frameBytes, buffer.length));
    if (slice.length === frameBytes) {
      frames.push(Buffer.from(slice));
    } else {
      const padded = Buffer.alloc(frameBytes, MULAW_SILENCE);
      slice.copy(padded);
      frames.push(padded);
    }
  }
  return frames;
}

export function mediaMessage(streamSid, frame) {
  return JSON.stringify({
    event: "media",
    streamSid,
    media: { payload: Buffer.from(frame).toString("base64") },
  });
}

export function clearMessage(streamSid) {
  return JSON.stringify({ event: "clear", streamSid });
}

export function markMessage(streamSid, name) {
  return JSON.stringify({
    event: "mark",
    streamSid,
    mark: { name },
  });
}

export function delay(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}
