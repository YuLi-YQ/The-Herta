/** Black Tower speech. Main selects authoritative completed prose, never executor output. */
export type ChatSpeechScope = "chat" | "workbench";
export interface ChatSpeechSettings {
  readonly enabled: boolean;
  readonly voiceId: string;
  readonly rate: number;
  readonly volume: number;
  /** Post-synthesis treatment. Files saved before R155 have no field and read as "none". */
  readonly effect: ChatSpeechEffect;
}
/** `none` is the dry voice (the user's default, 2026-11-04); `terminal_textured` the upstream station-terminal sound. */
export type ChatSpeechEffect = "none" | "terminal_textured";
export const CHAT_SPEECH_EFFECTS: readonly { readonly id: ChatSpeechEffect; readonly label: string }[] = Object.freeze([
  Object.freeze({ id: "none" as const, label: "原声" }),
  Object.freeze({ id: "terminal_textured" as const, label: "通信质感" }),
]);
/** `rate` 1.2 is the user's pick from the R156 speed auditions; a saved rate is never changed. */
export const DEFAULT_CHAT_SPEECH_SETTINGS: ChatSpeechSettings = Object.freeze({ enabled: true, voiceId: "herta-e72", rate: 1.2, volume: 0.8, effect: "none" });
export const CHAT_SPEECH_LIMITS = Object.freeze({ rawText: 64000, text: 6000, units: 32, pcmUnitBytes: 2 * 1024 * 1024, pcmTotalBytes: 16 * 1024 * 1024, jobTimeoutMs: 120000 });
/** `available: false`: this voice cannot read now. `installed` distinguishes a missing model
 *  from an installed model whose runtime or worker is unavailable (R183). `remote` (R194): reading
 *  sends the text to a service the user set up; such a voice never stands in for another, nor the reverse. */
export interface ChatSpeechVoice { readonly id: string; readonly label: string; readonly language?: string; readonly available?: boolean; readonly installed?: boolean; readonly remote?: boolean }
export interface ChatSpeechAvailability { readonly available: boolean; readonly message?: string }
export interface ChatSpeechSettingsRecord { readonly revision: number; readonly value: ChatSpeechSettings; readonly error?: string }
export interface ChatSpeechJob {
  readonly jobId: string;
  readonly kind: "message" | "preview";
  /** Absent in older clients/events means independent chat. */
  readonly scope?: ChatSpeechScope;
  readonly chatId: string | null;
  readonly messageId: string | null;
  readonly sourceRevision: number | null;
  readonly status: "preparing" | "synthesizing" | "synthesized" | "stopped" | "failed";
  /** Units planned so far; final once `synthesized` (a reply still arriving grows it). */
  readonly units: number;
  readonly completedUnits: number;
  /** For a message: nothing before this offset of its text is still to be spoken (it was read, or it is
   *  code and the like), so the text may be shown that far once the audio received so far has played. */
  readonly textSettled?: number;
  readonly message?: string;
}
export interface ChatSpeechSnapshot {
  readonly settingsRevision: number;
  readonly settings: ChatSpeechSettings;
  readonly settingsError?: string;
  readonly voices: readonly ChatSpeechVoice[];
  /** R180: set only while the saved voice cannot read: the voice that reads in its place. The saved choice is not rewritten. */
  readonly fallbackVoiceId?: string;
  readonly availability: ChatSpeechAvailability;
  /** Synthesized means audio was handed off, never that playback finished. */
  readonly job: ChatSpeechJob | null;
}
export type ChatSpeechRequest =
  | { readonly type: "state" }
  /** `live` (R172): the chat reply is still arriving; main reads each finished sentence as it comes. */
  | { readonly type: "speak"; readonly scope?: ChatSpeechScope; readonly live?: true; readonly chatId: string; readonly messageId: string; readonly revision: number; readonly jobId: string }
  | { readonly type: "preview"; readonly jobId: string }
  | { readonly type: "stop"; readonly jobId: string }
  | { readonly type: "settings"; readonly expectedRevision: number; readonly value: ChatSpeechSettings };
export type ChatSpeechReply =
  | { readonly ok: true; readonly snapshot: ChatSpeechSnapshot }
  | { readonly ok: false; readonly code: "invalid" | "stale" | "disabled" | "unavailable" | "text" | "conflict" | "storage" | "disposed"; readonly message: string; readonly snapshot: ChatSpeechSnapshot };
export type ChatSpeechEvent =
  | { readonly type: "state"; readonly snapshot: ChatSpeechSnapshot }
  /** `textStart`/`textEnd`: the span of the message's own text this unit stands for (UTF-16, end exclusive). */
  | { readonly type: "audio"; readonly scope?: ChatSpeechScope; readonly textStart?: number; readonly textEnd?: number; readonly kind: "message" | "preview"; readonly chatId: string | null; readonly messageId: string | null; readonly sourceRevision: number | null; readonly jobId: string; readonly seq: number; readonly samples: Int16Array; readonly sampleRate: number; readonly volume: number };
