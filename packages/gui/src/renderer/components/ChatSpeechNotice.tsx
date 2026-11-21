import type { ChatSpeechNotice, ChatSpeechNoticeCode } from "../voice/chat-speech-client.js";

const messages: Record<ChatSpeechNoticeCode, string> = {
  "audio-output-failed": "语音无法播放，请检查音频输出后重试。",
  completed: "朗读完成",
  playing: "正在朗读",
  incomplete: "朗读未完成，请重试。",
  "missing-segments": "语音片段不完整，已停止朗读。",
  "invalid-segment": "语音片段无效，已停止朗读。",
  "invalid-sequence": "语音片段顺序或大小异常，已停止朗读。",
  "invalid-progress": "语音片段进度异常，已停止朗读。",
  "playback-failed": "语音无法播放，请重试。",
  "enable-speech": "请先在设置的语音页启用手动朗读。",
  preparing: "正在准备语音",
  "request-failed": "朗读请求未完成，请重试。",
  "state-unavailable": "语音状态暂不可用。",
};

export function chatSpeechNoticeText(notice: ChatSpeechNotice): string {
  if (!notice) return "";
  return notice.type === "host" ? notice.message : messages[notice.code];
}
