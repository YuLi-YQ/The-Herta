import type { TerminalRecordBlock } from "@herta/core";
import type { ChatSpeechSource } from "./chat-speech-controller.js";

/** Only finalized Black Tower speech records are eligible. Executor output and
 * reasoning remain outside this source even if they contain natural prose. */
export function workbenchSpeechSource(session: {
  readonly sessionId: string;
  readonly record: readonly TerminalRecordBlock[];
} | null): ChatSpeechSource {
  return {
    activeId: session?.sessionId ?? null,
    // Record offsets are immutable identities. Appending tool records must not
    // cancel a sentence already playing; controller checks its exact text again.
    revision: 0,
    messages: session?.record.flatMap((block, index) => block.kind === "herta" && block.surface === "speech"
      ? [{ id: String(index), role: "assistant" as const, status: "complete" as const, text: block.text }]
      : []) ?? [],
  };
}
