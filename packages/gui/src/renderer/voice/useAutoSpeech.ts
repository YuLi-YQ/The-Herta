import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ChatSpeechScope } from "../../shared/chat-speech.js";
import type { createChatSpeechClient, ChatSpeechView } from "./chat-speech-client.js";

export interface SpeechMessage { id: string; text: string; complete: boolean }
const LEAD = 16;
/** Only new replies are read. History, reloads and mode switches never replay audio.
 * Synthesis uses completed host-owned messages; until then a small prose lead is shown.
 * Progress is an estimate from actual audio playback, not a word-alignment claim. */
export function useAutoSpeech({ client, view, scope, sourceId, revision, active, messages, historyEnd }: {
  client: ReturnType<typeof createChatSpeechClient>; view: ChatSpeechView;
  scope: ChatSpeechScope; sourceId: string | null; revision: number;
  active: boolean; messages: readonly SpeechMessage[];
  /** Absolute exclusive record end, including system/tool rows, for history paging. */
  historyEnd?: number;
}) {
  const [, redraw] = useState(0);
  const track = useRef({ sourceId, seen: new Set<string>(), pending: new Set<string>(),
    started: null as string | null, highWater: -1, enabled: false, initialized: false });
  const config = view.snapshot;
  const enabled = active && client.supported && !!config?.settings.enabled && config.settings.volume > 0
    && config.availability.available && !config.settingsError;
  useLayoutEffect(() => {
    const state = track.current;
    if (!state.initialized || state.sourceId !== sourceId || state.enabled !== enabled) {
      state.sourceId = sourceId; state.seen = new Set(messages.map(m => m.id));
      state.pending.clear(); state.started = null;
      state.highWater = Math.max((historyEnd ?? 0) - 1, ...messages.map(m => Number(m.id)).filter(Number.isFinite));
      state.enabled = enabled; state.initialized = true;
      // A reply already streaming on first mount is history too; do not take it over.
      redraw(n => n + 1);
      return;
    }
    if (!enabled) return;
    let changed = false;
    for (const message of messages) {
      if (state.seen.has(message.id)) continue;
      state.seen.add(message.id);
      // Loading older workbench records must not enqueue them as new replies.
      if (scope !== "workbench" || Number(message.id) > state.highWater) {
        state.pending.add(message.id); changed = true;
      }
      if (scope === "workbench") state.highWater = Math.max(state.highWater, Number(message.id));
    }
    for (const id of state.pending) {
      if (!messages.some(m => m.id === id)) { state.pending.delete(id); changed = true; }
    }
    if (scope === "workbench" && historyEnd !== undefined) state.highWater = Math.max(state.highWater, historyEnd - 1);
    if (changed) redraw(n => n + 1);
  }, [sourceId, enabled, messages, scope, historyEnd]);
  const owner = view.owner;
  const own = owner?.kind === "message" && (owner.scope ?? "chat") === scope && owner.chatId === sourceId;
  useEffect(() => {
    const state = track.current;
    if (!enabled || !sourceId) return;
    if (state.started) {
      if (view.phase === "preparing" || view.phase === "playing") return;
      if (!own && view.phase !== "stopped" && view.phase !== "failed") return;
      if (own && owner?.messageId !== state.started) return;
      state.pending.delete(state.started); state.started = null; redraw(n => n + 1);
    }
    // Never interrupt a manual replay, preview, or the other area's audio.
    if (view.phase === "preparing" || view.phase === "playing") return;
    const next = messages.find(m => state.pending.has(m.id) && m.complete);
    if (!next) return;
    state.started = next.id;
    redraw(n => n + 1);
    const release = () => {
      if (track.current === state && state.sourceId === sourceId && state.started === next.id) {
        state.pending.delete(next.id); state.started = null; redraw(n => n + 1);
      }
    };
    void client.startMessage(sourceId, next.id, revision, scope).catch(release);
  }, [client, sourceId, revision, enabled, messages, own, owner, view.phase, scope]);
  // A broken/stalled engine must never keep the reply hidden. The host's longer
  // synthesis budget can continue for manual replay, but auto playback is stopped.
  useEffect(() => {
    const state = track.current, id = state.started;
    if (!id) return;
    const timer = window.setTimeout(() => {
      if (state.started !== id) return;
      if (own) client.stop("message");
      state.pending.delete(id); state.started = null; redraw(n => n + 1);
    }, 15000);
    return () => window.clearTimeout(timer);
  }, [client, own, view.phase, view.progress, owner?.messageId, track.current.started]);
  return (id: string, text: string): string => {
    const state = track.current;
    if (!enabled || state.sourceId !== sourceId || !state.pending.has(id)) return text;
    if (own && owner.messageId === id && ["failed", "stopped", "completed"].includes(view.phase)) return text;
    const progress = own && owner.messageId === id ? view.progress ?? 0 : 0;
    let end = Math.min(text.length, Math.max(LEAD, Math.ceil(text.length * progress) + LEAD));
    if (end && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end--;
    return text.slice(0, end);
  };
}
