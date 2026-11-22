import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { CHAT_SPEECH_EFFECTS, DEFAULT_CHAT_SPEECH_SETTINGS, type ChatSpeechSettings as Preferences } from "../../../shared/chat-speech.js";
import { useChatSpeech } from "../../voice/useChatSpeech.js";
import { chatSpeechNoticeText } from "../ChatSpeechNotice.js";
import { type ChatSpeechServiceControl, ChatSpeechServiceSettings } from "./ChatSpeechServiceSettings.js";
import { ChatVoiceModelSettings } from "./ChatVoiceModelSettings.js";
import type { ProviderEditorControl } from "./ProviderSettings.js";
import { SettingRow } from "./SettingRow.js";
import { Toggle } from "./Toggle.js";
import "./chat-speech-settings.css";

/** Local Herta replies share one playback lane; executor results remain silent. */
export function ChatSpeechSettings({ active = true, onControl }: {
  readonly active?: boolean;
  readonly onControl?: (control: ProviderEditorControl) => void;
}) {
  const { client, view } = useChatSpeech(), snapshot = view.snapshot;
  const [base, setBase] = useState<{ revision: number; value: Preferences } | null>(null);
  const [draft, setDraft] = useState<Preferences>({ ...DEFAULT_CHAT_SPEECH_SETTINGS });
  const [saving, setSaving] = useState(false), [notice, setNotice] = useState(""), [error, setError] = useState("");
  const [service, setService] = useState<ChatSpeechServiceControl>({ dirty: false, busy: false, save: async () => true });
  const mounted = useRef(true);
  const dirty = !!base && JSON.stringify(draft) !== JSON.stringify(base.value);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useLayoutEffect(() => { client.setPreviewActive(active); return () => client.setPreviewActive(false); }, [client, active]);
  useEffect(() => {
    if (snapshot && (!base || !dirty) && snapshot.settingsRevision !== base?.revision) {
      setBase({ revision: snapshot.settingsRevision, value: snapshot.settings }); setDraft(snapshot.settings);
    }
  }, [snapshot, base, dirty]);
  const save = useCallback(async () => {
    if (!base || saving) return false;
    setSaving(true); setError(""); setNotice("");
    try {
      const reply = await client.saveSettings(base.revision, draft);
      if (!mounted.current) return false;
      if (!reply.ok) { setError(reply.message); return false; }
      setBase({ revision: reply.snapshot.settingsRevision, value: reply.snapshot.settings }); setDraft(reply.snapshot.settings);
      setNotice("已保存"); return true;
    } catch { if (mounted.current) setError("语音设置未保存，请重试。"); return false; }
    finally { if (mounted.current) setSaving(false); }
  }, [base, saving, client, draft]);
  // R194: the service form below is part of this page: leaving guards and saves both, the service
  // first, since a voice choice may name the service being saved.
  const saveAll = useCallback(async () => (!service.dirty || await service.save()) && (!dirty || await save()), [service, dirty, save]);
  useEffect(() => { onControl?.({ dirty: dirty || service.dirty, busy: saving || service.busy, save: saveAll }); }, [onControl, dirty, saving, service, saveAll]);
  useEffect(() => () => onControl?.({ dirty: false, busy: false, save: async () => true }), [onControl]);
  const edit = (change: Partial<Preferences>) => { setDraft(current => ({ ...current, ...change })); setNotice(""); setError(""); };
  const reload = async () => {
    try {
      const reply = await client.refresh(); if (!mounted.current) return;
      setBase({ revision: reply.snapshot.settingsRevision, value: reply.snapshot.settings }); setDraft(reply.snapshot.settings);
      setError(reply.ok ? "" : reply.message); setNotice(reply.ok ? "已重新读取设置" : "");
    } catch { if (mounted.current) setError("语音状态暂不可用，请重试。"); }
  };
  const preview = view.owner?.kind === "preview", playing = preview && (view.phase === "preparing" || view.phase === "playing");
  const speechNotice = chatSpeechNoticeText(view.notice);
  const unavailable = !client.supported ? "" : !snapshot ? "正在读取语音状态…" : snapshot.settingsError
    ?? (!snapshot.availability.available ? snapshot.availability.message ?? "语音模型尚未就绪。" : "");
  const voices = snapshot?.voices ?? [];
  const knownVoice = voices.some(voice => voice.id === draft.voiceId);
  // R180: the saved voice's model is not here, so another voice reads; the saved choice stays.
  const standIn = snapshot?.settings.enabled ? voices.find(voice => voice.id === snapshot.fallbackVoiceId) : undefined;
  const savedVoice = voices.find(voice => voice.id === snapshot?.settings.voiceId);
  const standInNote = standIn ? `${savedVoice ? `“${savedVoice.label}”音色${savedVoice.installed === true ? "暂不可用" : "尚未安装"}` : "已保存的音色不可用"}，暂时用“${standIn.label}”朗读；已保存的选择不变。` : "";
  // R194: a service voice is only ever the user's own pick, never a default or a stand-in.
  const chosenRemote = voices.find(voice => voice.id === draft.voiceId && voice.remote);
  const firstLocal = (voices.find(voice => voice.available !== false && !voice.remote) ?? voices.find(voice => !voice.remote))?.id ?? "";
  const disabled = !base || saving || !client.supported;
  const canPreview = !!snapshot?.settings.enabled && snapshot.settings.volume > 0 && snapshot.availability.available && !snapshot.settingsError && !dirty && !saving;
  return (<>
    <form className="chat-speech-settings" onSubmit={event => { event.preventDefault(); void save(); }}>
      {/* R164: one card of rows; the intro moved to the switch's "?". Why
          the voice cannot play yet stays above the rows, in words. */}
      {unavailable && <p className="settings-note" role="status">{unavailable}</p>}
      {!client.supported && <p role="status">当前应用尚未提供聊天朗读，请更新后再试。</p>}
      <SettingRow title="朗读黑塔回复" description="新回复自动朗读，文字跟随语音逐步显示。"
        hint="默认开启。工作台与聊天中的黑塔正文会朗读；执行器、差分协助处理器、思考和代码不朗读。旧回复可手动重听，停止朗读会显示完整正文。"
        control={<Toggle ariaLabel="朗读黑塔回复" checked={draft.enabled} disabled={disabled || !voices.length}
          onChange={enabled => edit({ enabled, voiceId: draft.voiceId || firstLocal })} />} />
      <SettingRow title="音色" controlId="chat-speech-voice" control={
        <select id="chat-speech-voice" value={knownVoice ? draft.voiceId : ""} disabled={disabled || !voices.length}
          onChange={event => edit({ voiceId: event.target.value })}>
          <option value="" disabled>{voices.length ? "选择音色" : "暂无可用音色"}</option>
          {voices.map(voice => <option key={voice.id} value={voice.id} disabled={voice.available === false}>{voice.label}{voice.language ? ` · ${voice.language}` : ""}{voice.available === false ? voice.installed === true ? "（不可用）" : "（未安装）" : ""}</option>)}
        </select>} />
      {standInNote && <p className="settings-note" role="status">{standInNote}</p>}
      {chosenRemote && <p className="settings-note">选用“{chosenRemote.label}”时，要朗读的黑塔正文会逐句发送到这个服务；它出错时不会改用本机音色。</p>}
      <ChatVoiceModelSettings />
      <SettingRow title="音效" controlId="chat-speech-effect" control={
        <select id="chat-speech-effect" value={draft.effect} disabled={disabled}
          onChange={event => edit({ effect: CHAT_SPEECH_EFFECTS.find(effect => effect.id === event.target.value)?.id ?? "none" })}>
          {CHAT_SPEECH_EFFECTS.map(effect => <option key={effect.id} value={effect.id}>{effect.label}</option>)}
        </select>} />
      <SettingRow title="语速" controlId="chat-speech-rate" control={
        <span className="chat-speech-range">
          <input id="chat-speech-rate" type="range" min="0.6" max="1.5" step="0.05" value={draft.rate} disabled={disabled}
            onChange={event => edit({ rate: Number(event.target.value) })} />
          <output htmlFor="chat-speech-rate">{draft.rate.toFixed(2)} 倍</output>
        </span>} />
      <SettingRow title="音量" controlId="chat-speech-volume" control={
        <span className="chat-speech-range">
          <input id="chat-speech-volume" type="range" min="0" max="1" step="0.05" value={draft.volume} disabled={disabled}
            onChange={event => edit({ volume: Number(event.target.value) })} />
          <output htmlFor="chat-speech-volume">{Math.round(draft.volume * 100)}%</output>
        </span>} />
      <p className="settings-note">保存后用于下一次朗读。试听使用固定文字与已保存设置，不读取聊天内容。</p>
      <div className="chat-speech-buttons">
        <button type="submit" disabled={disabled || !dirty || (draft.enabled && !knownVoice)}>{saving ? "正在保存…" : "保存设置"}</button>
        <button type="button" disabled={!playing && !canPreview} onClick={() => { if (playing) client.stop("preview"); else void client.preview(); }}>
          {playing ? "停止试听" : "试听"}
        </button>
      </div>
      {dirty && <p className="settings-note">有未保存修改；保存后可试听。</p>}
      {preview && speechNotice && <p role={view.phase === "failed" ? "alert" : "status"}>{speechNotice}</p>}
      {notice && <p role="status">{notice}</p>}
      {error && <div role="alert"><p>{error}</p><button type="button" disabled={saving} onClick={() => void reload()}>重新读取并放弃本次修改</button></div>}
      {!snapshot && speechNotice && <div role="alert"><p>{speechNotice}</p><button type="button" onClick={() => void reload()}>重新读取</button></div>}
    </form>
    {/* Its own form: Enter in its fields saves the service, not the page above. */}
    <ChatSpeechServiceSettings onControl={setService} />
  </>);
}
