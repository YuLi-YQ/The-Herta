import { expect, it } from "vitest";
import { segmentSpeechUnits } from "@herta/app-server/speech-text";
import { chatSpeechText } from "./chat-speech-controller.js";

const spoken = (markdown: string) => segmentSpeechUnits([...chatSpeechText(markdown)], true, "zh", { allowLatin: true })
  .map(unit => unit.speak).filter(Boolean);

it("R171 keeps provider soft wraps inside a Chinese sentence rather than synthesizing clipped lines", () => {
  const wrapped = "我可以考虑把你的消息从干扰项临时上\n调成变量。";
  expect(chatSpeechText(wrapped)).toBe("我可以考虑把你的消息从干扰项临时上调成变量。");
  expect(spoken(wrapped)).toEqual(spoken("我可以考虑把你的消息从干扰项临时上调成变量。"));
  expect(spoken(wrapped)).toHaveLength(1);
});

it("R171 retains word boundaries in mixed-language soft wraps and keeps punctuation", () => {
  expect(chatSpeechText("先检查 The\nHerta，\n然后告诉我结果。"))
    .toBe("先检查 The Herta， 然后告诉我结果。");
  expect(spoken("先检查 The\nHerta，\n然后告诉我结果。")).toHaveLength(1);
});

it("R171 preserves deliberate hard breaks, paragraphs and list boundaries", () => {
  expect(spoken("第一条说明需要分开读。  \n第二条说明也要完整读。"))
    .toEqual(["第一条说明需要分开读。", "第二条说明也要完整读。"]);
  expect(chatSpeechText("先听我说  \n再看结果")).toBe("先听我说\n再看结果");
  expect(chatSpeechText("第一段\n\n第二段")).toBe("第一段\n\n第二段");
  expect(chatSpeechText("- 第一项\n- 第二项")).toBe("第一项\n第二项");
});

it("R171 still omits code, image sources and raw HTML around wrapped prose", () => {
  const text = chatSpeechText("正文\n继续。\n\n```js\nPRIVATE_CODE\n```\n\n![PRIVATE_IMAGE](https://private.invalid)\n\n<div>PRIVATE_HTML</div>");
  expect(text).toContain("正文继续。");
  expect(text).not.toMatch(/PRIVATE_|https:/);
});
