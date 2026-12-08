/**
 * Fold Deepgram listen messages into interim text and one final string per utterance.
 * speech_final flushes immediately. UtteranceEnd flushes anything still buffered.
 */
export function createTranscriptAssembler({ onFinal, onSpeechStarted, onInterim }) {
  let buffered = "";

  function flush() {
    const text = buffered.trim();
    buffered = "";
    if (text) onFinal?.(text);
  }

  return {
    push(message) {
      if (!message || typeof message !== "object") return;
      if (message.type === "SpeechStarted") {
        onSpeechStarted?.();
        return;
      }
      if (message.type === "UtteranceEnd") {
        flush();
        return;
      }
      if (message.type !== "Results") return;
      const transcript = message.channel?.alternatives?.[0]?.transcript?.trim() || "";
      if (!message.is_final) {
        if (transcript) onInterim?.(`${buffered} ${transcript}`.trim());
        return;
      }
      if (transcript) buffered = `${buffered} ${transcript}`.trim();
      if (message.speech_final) flush();
    },
  };
}
