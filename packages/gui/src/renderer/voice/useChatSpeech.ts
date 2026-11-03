import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useHertaBridge } from "../context/HertaBridgeContext.js";
import { chatSpeechClient } from "./chat-speech-client.js";

export function useChatSpeech() {
  const { bridge } = useHertaBridge();
  const client = useMemo(() => chatSpeechClient(bridge), [bridge]);
  const view = useSyncExternalStore(client.subscribe, client.getSnapshot, client.getSnapshot);
  useEffect(() => client.connect(), [client]);
  return { client, view };
}
