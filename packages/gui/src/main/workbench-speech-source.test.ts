import { expect, it } from "vitest";
import type { TerminalRecordBlock } from "@herta/core";
import { workbenchSpeechSource } from "./workbench-speech-source.js";

it("only admits finalized Herta speech with absolute record identities", () => {
  const record: TerminalRecordBlock[] = [
    { kind: "user", text: "Do this" },
    { kind: "herta", surface: "thought", text: "PRIVATE_THOUGHT" },
    { kind: "system", label: "差分协处理器", body: "PRIVATE_EXECUTOR" },
    { kind: "herta", surface: "speech", text: "这是黑塔正文。" },
  ];
  expect(workbenchSpeechSource({ sessionId: "task", record })).toEqual({
    activeId: "task", revision: 0,
    messages: [{ id: "3", role: "assistant", status: "complete", text: "这是黑塔正文。" }],
  });
  record.push({ kind: "system", label: "差分协处理器", body: "more tool output" });
  expect(workbenchSpeechSource({ sessionId: "task", record }).messages).toHaveLength(1);
  expect(workbenchSpeechSource(null)).toEqual({ activeId: null, revision: 0, messages: [] });
});
