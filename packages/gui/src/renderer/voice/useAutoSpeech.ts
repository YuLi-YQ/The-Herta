import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ChatSpeechScope } from "../../shared/chat-speech.js";
import type { createChatSpeechClient, ChatSpeechView } from "./chat-speech-client.js";

export interface SpeechMessage { id: string; text: string; complete: boolean }
/** Characters shown ahead of the voice. */
const LEAD = 16;
/** Hidden text with no movement in the voice for this long is shown; the reply is never held back by a stuck engine. */
const STALL_MS = 15000;
/** Only new replies are read. History, reloads and mode switches never replay audio.
 * In the chat a reply is read while it arrives (R172): main speaks each finished
 * sentence, so the voice starts with the first one rather than after the last.
 * The workbench reads a reply once it is final. The text follows the voice by the
 * span each spoken unit stands for; inside a unit that is an estimate from actual
 * audio playback, not a word-alignment claim. */
export function useAutoSpeech({ client, view, scope, sourceId, revision, active, messages, historyEnd }: {
  client: ReturnType<typeof createChatSpeechClient>; view: ChatSpeechView;
  scope: ChatSpeechScope; sourceId: string | null; revision: number;
  active: boolean; messages: readonly SpeechMessage[];
  /** Absolute exclusive record end, including system/tool rows, for history paging. */
  historyEnd?: number;
}) {
  const [, redraw] = useState(0);
  const track = useRef({ sourceId, seen: new Set<string>(), pending: new Set<string>(),
    /** Waiting for a voice that is busy elsewhere: read later, but shown in full meanwhile. */
    shown: new Set<string>(),
    started: null as string | null, startedOwnerSeen: false,
    highWater: -1, enabled: false, initialized: false });
  const config = view.snapshot;
  const enabled = active && client.supported && !!config?.settings.enabled && config.settings.volume > 0
    && config.availability.available && !config.settingsError;
  useLayoutEffect(() => {
    const state = track.current;
    if (!state.initialized || state.sourceId !== sourceId || state.enabled !== enabled) {
      state.sourceId = sourceId; state.seen = new Set(messages.map(m => m.id));
      state.pending.clear(); state.shown.clear(); state.started = null; state.startedOwnerSeen = false;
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
  // The first new reply that can be read now: any in the chat, a finished one in the workbench.
  const next = messages.find(m => track.current.pending.has(m.id) && (m.complete || scope === "chat"));
  const nextId = next?.id, nextLive = !!next && !next.complete;
  useEffect(() => {
    const state = track.current;
    if (!enabled || !sourceId) return;
    if (state.started && own && owner?.messageId === state.started) state.startedOwnerSeen = true;
    // A manual replay can take the lane from an automatic reading. Release the
    // interrupted reply immediately; never let its stall timer stop the replay.
    // Wait until our own request has appeared first, so an old completed owner
    // cannot be mistaken for a takeover while that request is awaiting its ack.
    if (state.started && state.startedOwnerSeen && owner && (!own || owner.messageId !== state.started)) {
      state.pending.delete(state.started); state.started = null; state.startedOwnerSeen = false;
      redraw(n => n + 1);
    }
    // Other replies in this same source can arrive while its first reply is
    // playing too. Release their text before the active-reading early return.
    if (view.phase === "preparing" || view.phase === "playing") {
      let released = false;
      for (const id of state.pending) {
        if (id !== state.started && !state.shown.has(id)) { state.shown.add(id); released = true; }
      }
      if (released) redraw(n => n + 1);
    }
    if (state.started) {
      if (view.phase === "preparing" || view.phase === "playing") return;
      if (!own && view.phase !== "stopped" && view.phase !== "failed") return;
      if (own && owner?.messageId !== state.started) return;
      state.pending.delete(state.started); state.started = null; redraw(n => n + 1);
    }
    // Never interrupt a manual replay, preview, or the other area's audio. That may last
    // minutes, so a reply waiting behind it is not held back: its text shows now.
    if (view.phase === "preparing" || view.phase === "playing") {
      return;
    }
    if (nextId === undefined || !state.pending.has(nextId)) return;
    state.started = nextId;
    state.startedOwnerSeen = false;
    redraw(n => n + 1);
    const release = () => {
      if (track.current === state && state.sourceId === sourceId && state.started === nextId) {
        state.pending.delete(nextId); state.started = null; redraw(n => n + 1);
      }
    };
    void client.startMessage(sourceId, nextId, revision, scope, nextLive).catch(release);
    // `revision` is read when a reading starts; a later revision alone must not start anything.
    // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  }, [client, sourceId, enabled, nextId, nextLive, own, owner, view.phase, scope, messages]);
  const shownEnd = (id: string, text: string): number => {
    const state = track.current;
    if (!enabled || state.sourceId !== sourceId || !state.pending.has(id) || state.shown.has(id)) return text.length;
    const reading = own && owner.messageId === id;
    if (reading && ["failed", "stopped", "completed"].includes(view.phase)) return text.length;
    let end = Math.min(text.length, Math.ceil(reading ? view.position ?? 0 : 0) + LEAD);
    if (end && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end--;
    return end;
  };
  // A broken/stalled engine must never keep the reply hidden. The host's longer
  // synthesis budget can continue for manual replay, but auto playback is stopped.
  // Only hidden text counts: while the model is thinking, or the voice has caught
  // up with a reply that is still arriving, there is nothing held back.
  const startedId = track.current.started;
  const startedText = startedId === null ? undefined : messages.find(m => m.id === startedId)?.text;
  const lagging = startedId !== null && startedText !== undefined && shownEnd(startedId, startedText) < startedText.length;
  useEffect(() => {
    const state = track.current;
    if (startedId === null || !lagging) return;
    const timer = window.setTimeout(() => {
      if (state.started !== startedId) return;
      if (own) client.stop("message");
      state.pending.delete(startedId); state.started = null; redraw(n => n + 1);
    }, STALL_MS);
    return () => window.clearTimeout(timer);
    // biome-ignore lint/correctness/useExhaustiveDependencies: phase and position are the movement being watched
  }, [client, own, lagging, view.phase, view.position, owner?.messageId, startedId]);
  return (id: string, text: string): string => text.slice(0, shownEnd(id, text));
}
