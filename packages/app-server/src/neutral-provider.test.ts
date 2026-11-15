import type { BackendPromptFrame, ToolCallRequest } from "@herta/core";
import { estimateImagePromptTokens, estimatePromptTokens, fitMessagesToBudget } from "@herta/core";
import type {
  ModelRequest,
  NativeContext,
  ProtocolAdapter,
  ProviderConfig,
  ProviderProtocol,
} from "@herta/providers";
import { describe, expect, it } from "vitest";
import { NeutralBackendProvider } from "./neutral-provider.js";

const HUMAN_DECISION_STOP =
  "If a required human decision is missing, stop execution and report the exact missing information to The Herta persona. Do not guess it or proceed with side effects; the persona will request structured user input.";

function config(protocol: ProviderProtocol): ProviderConfig {
  return {
    id: "executor",
    name: "Executor",
    protocol,
    baseURL: "https://example.invalid/prefix/v1",
    authentication: "none",
    credentialRef: null,
    allowRemoteHTTP: false,
    revision: 1,
    models: [],
    defaults: { model: "executor-model", timeoutMs: 1000 },
  };
}
async function consume(
  provider: NeutralBackendProvider,
  frame: BackendPromptFrame,
) {
  for await (const _event of provider.streamChat(
    frame,
    new AbortController().signal,
  )) {
    /* drain finished context */
  }
}
describe("NeutralBackendProvider real frame/protocol boundary", () => {
  for (const protocol of [
    "openai-responses",
    "openai-chat-completions",
    "anthropic-messages",
  ] as const) {
    it(`${protocol}: empty initial frame has a nonempty user anchor; assistant-first continuation keeps the exact anchor and private ownership`, async () => {
      const connection = config(protocol);
      const requests: ModelRequest[] = [];
      const native: NativeContext = {
        providerId: connection.id,
        providerRevision: connection.revision,
        protocol,
        modelId: "executor-model",
        opaque: { private: "same-role-continuation" },
      };
      const adapter: ProtocolAdapter = {
        protocol,
        listModels: async () => ({ models: [], nextCursor: null }),
        async *stream(request) {
          requests.push(request);
          yield { type: "finished", reason: "stop", nativeContext: native };
        },
      };
      const provider = new NeutralBackendProvider(() => adapter);
      provider.turn = {
        snapshot: {
          sessionId: "actual-session",
          turnId: "actual-turn",
          bindings: {
            persona: { providerId: "persona", modelId: "persona-model" },
            executor: { providerId: connection.id, modelId: "executor-model" },
          },
          persona: connection,
          executor: connection,
        },
        personaKey: null,
        executorKey: null,
      };
      const first: BackendPromptFrame = {
        backendSystem:
          "Current actual user task and execution contract are quoted here.",
        scopedRepoInstructions: "",
        scopedMemory: "",
        messages: [],
        toolSchemas: [],
      };
      await consume(provider, first);
      expect(requests[0]?.messages).toHaveLength(1);
      expect(requests[0]?.messages[0]).toMatchObject({ role: "user" });
      expect(
        requests[0]?.messages[0]?.role === "user" &&
          requests[0].messages[0].text.trim().length > 0,
      ).toBe(true);
      // The executor's system is the frame plus the standing stop rule: a
      // missing human decision halts execution instead of being guessed (R51).
      expect(requests[0]?.system).toBe(
        `${first.backendSystem}\n${HUMAN_DECISION_STOP}`,
      );
      const call: ToolCallRequest = {
        id: "read-actual",
        tool: "read_file",
        input: { path: "package.json" },
      };
      const continuation: BackendPromptFrame = {
        ...first,
        trailingState: "One tool result is available.",
        messages: [
          {
            role: "assistant",
            text: "Inspecting the requested project",
            toolCalls: [call],
            ts: "2026-10-04T00:00:00Z",
          },
          {
            role: "tool",
            toolCallId: call.id,
            result: { ok: true, summary: "Recorded file content" },
            ts: "2026-10-04T00:00:01Z",
          },
        ],
      };
      await consume(provider, continuation);
      expect(requests[1]?.messages[0]).toEqual(requests[0]?.messages[0]);
      expect(requests[1]?.messages.slice(1)).toEqual([
        {
          role: "assistant",
          text: "Inspecting the requested project",
          toolCalls: [call],
        },
        {
          role: "tool",
          toolCallId: call.id,
          result: { ok: true, summary: "Recorded file content" },
        },
      ]);
      expect(requests[1]?.nativeContext).toBe(native);
      expect(requests[1]?.system).toBe(
        `${first.backendSystem}\n\nOne tool result is available.\n${HUMAN_DECISION_STOP}`,
      );
      expect(first.messages).toHaveLength(0);
      expect(continuation.messages).toHaveLength(2);
      provider.turn = {
        ...provider.turn,
        snapshot: { ...provider.turn.snapshot, turnId: "following-turn" },
      };
      await consume(provider, first);
      expect(requests[2]?.nativeContext).toBeUndefined();
      expect(requests[2]?.messages[0]).toEqual(requests[0]?.messages[0]);
      expect(requests[2]?.system).toBe(requests[0]?.system);
    });
  }
});

describe("R184 executor picture prefix budget", () => {
  function fixture() {
    const connection = config("openai-chat-completions"), requests: ModelRequest[] = [];
    const adapter: ProtocolAdapter = { protocol: connection.protocol, listModels: async () => ({ models: [], nextCursor: null }),
      async *stream(request) { requests.push(request); yield { type: "finished", reason: "stop" }; } };
    const provider = new NeutralBackendProvider(() => adapter);
    provider.turn = { snapshot: { sessionId: "owned-session", turnId: "owned-turn", bindings: {
      persona: { providerId: connection.id, modelId: "persona" }, executor: { providerId: connection.id, modelId: "executor" },
    }, persona: connection, executor: connection }, personaKey: null, executorKey: null };
    const frame: BackendPromptFrame = { backendSystem: "execution contract", scopedRepoInstructions: "", scopedMemory: "", messages: [], toolSchemas: [] };
    return { provider, requests, frame };
  }

  it("charges the same current-owned pictures and labels actually injected into the request", async () => {
    const { provider, requests, frame } = fixture();
    const image = { mimeType: "image/png" as const, data: "not-decoded-by-this-boundary" };
    provider.pictures = { turnId: "owned-turn", messages: [
      { role: "user", text: "first picture", images: [image] },
      { role: "user", text: "second and third pictures", images: [image, image] },
      { role: "user", text: "one historical picture was stopped and not sent" },
    ] };
    const extra = provider.estimateExtraPromptTokens();
    await consume(provider, frame);
    const prefix = requests[0]!.messages;
    expect(prefix.reduce((count, message) => count + (message.role === "user" ? message.images?.length ?? 0 : 0), 0)).toBe(3);
    const prefixText = prefix.reduce((sum, message) => sum + (message.role === "user" ? estimatePromptTokens(message.text) + 4 : 0), 0);
    expect(extra).toBe(estimateImagePromptTokens(3) + prefixText);
    // Fixed images live outside the trim-able core transcript, so even an empty text tail
    // must fail honestly when its picture prefix alone exhausts the working-set ceiling.
    expect(fitMessagesToBudget({ messages: [], baseTokens: extra, budget: { budgetTokens: 1000, keepRecentToolPayloads: 0 }, lang: "zh" }).overBudget).toBe(true);
  });

  it("does not charge stale, stopped-only or unsupported image rows or carry estimates into a later turn", () => {
    const { provider } = fixture();
    expect(provider.estimateExtraPromptTokens()).toBe(0);
    provider.pictures = { turnId: "owned-turn", messages: [{ role: "user", text: "Pictures were stopped; no image blocks were sent." }] };
    expect(provider.estimateExtraPromptTokens()).toBe(0);
    provider.pictures = { turnId: "old-turn", messages: [{ role: "user", text: "stale", images: [{ mimeType: "image/png", data: "stale" }] }] };
    expect(provider.estimateExtraPromptTokens()).toBe(0);
    provider.pictures = { ...provider.pictures, turnId: "owned-turn" };
    expect(provider.estimateExtraPromptTokens()).toBeGreaterThan(0);
    provider.turn = { ...provider.turn!, snapshot: { ...provider.turn!.snapshot, turnId: "new-turn" } };
    expect(provider.estimateExtraPromptTokens()).toBe(0);
    provider.turn = null;
    expect(provider.estimateExtraPromptTokens()).toBe(0);
  });

  it("does not read base64 payloads and observes the active image snapshot rather than a stale count cache", () => {
    const { provider } = fixture();
    const image = { mimeType: "image/png" as const, get data(): string { throw new Error("base64 must not be scanned to estimate vision tokens"); } };
    provider.pictures = { turnId: "owned-turn", messages: [{ role: "user", text: "same label", images: [image] }] };
    const one = provider.estimateExtraPromptTokens();
    provider.pictures = { turnId: "owned-turn", messages: [{ role: "user", text: "same label", images: [image, image] }] };
    expect(provider.estimateExtraPromptTokens() - one).toBe(estimateImagePromptTokens(1));
  });
});
