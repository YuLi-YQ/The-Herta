/** Fixed upstream voice pack management. Renderer requests contain no URLs, paths or model IDs. */
export type ChatVoiceModelRequest = { readonly type: "state" | "download" | "import" | "cancel" | "remove" };
export type ChatVoiceModelFailure = "network" | "http" | "size" | "hash" | "archive" | "verify" | "disk" | "cancelled";
export interface ChatVoiceModelSnapshot {
  /** Monotonic per main-process service; old replies cannot overwrite newer progress. */
  readonly revision: number;
  readonly phase: "absent" | "downloading" | "ready" | "failed";
  readonly operation?: "download" | "import" | "remove";
  readonly receivedBytes: number;
  readonly totalBytes: number;
  readonly unpackedBytes: number;
  readonly error?: ChatVoiceModelFailure;
  readonly source: "user" | "built-in" | "none";
  readonly userInstalled: boolean;
  readonly builtInInstalled: boolean;
  readonly runtimeAvailable: boolean;
}
export type ChatVoiceModelReply =
  | { readonly ok: true; readonly snapshot: ChatVoiceModelSnapshot; readonly pickerCancelled?: true }
  | { readonly ok: false; readonly message: string; readonly snapshot: ChatVoiceModelSnapshot };
