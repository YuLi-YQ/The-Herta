import { expect, it } from "vitest";
import { segmentSpeechUnits } from "@herta/app-server/speech-text";
import { chatSpeechParts, chatSpeechText } from "./chat-speech-controller.js";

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

it("R177 grouping within a block preserves all spoken words and ordered source spans", () => {
  for (const reply of [
    "嗯。我知道。\n\n先说结论：这批观测数据可以用，但要先做两处修正。第一处是时间戳，记录仪的时钟比标准时间慢了大约四秒，所有条目都要整体平移。第二处是亮度标定，十一月三日那晚换过滤镜，前后两段不能直接比较。",
    "要做的事有三件：\n\n1. 把时间戳整体平移四秒；\n2. 把换滤镜前后的两段分别标定；\n3. 原始文件另存一份，不要覆盖。\n\n**做完之后**发我，我再看一遍。",
    "# 标题一行\n正文紧跟标题，\n软换行还在同一句里。\n\n> 引用的一句话。\n\n- 第一项  \n  硬换行之后的话。\n- 第二项\n\n| 列 | 值 |\n| --- | --- |\n| 甲 | 一 |\n\n最后看 `parser.ts` 和 [说明](https://example.invalid/a.b)。",
    "前文。\n```js\nconst a = 1;\n\nconst b = 2;\n```\n后文紧跟代码块，没有空行。\n\n1. 第一步\n\n    缩进的补充说明。\n\n2. 第二步",
  ]) {
    const parts = chatSpeechParts(reply);
    expect(parts.map(part => part.text).join("").replace(/\s/gu, ""))
      .toBe(spoken(reply).join("").replace(/\s/gu, ""));
    // Spans stay inside the reply, in order, and never overlap.
    let end = 0;
    for (const part of parts) { expect(part.start).toBeGreaterThanOrEqual(end); expect(part.end).toBeGreaterThanOrEqual(part.start); end = part.end; }
    expect(end).toBeLessThanOrEqual(reply.length);
  }
});

it("R177 applies the preferred R176 complete-context groups without changing their words", () => {
  for (const text of [
    "你来得正好。帮我评评理：列车停在我的月台上被撞了，我替它索赔，保险员居然嫌我算上了精神损失费？你的事最好比这个讲理。",
    "先把观测记录按时间整理好，再把换滤镜前后的数据分别标定，最后把你认为最不合理的三条记录挑出来给我，别急着替它们找解释。",
  ]) {
    const baseline = spoken(text);
    expect(baseline.length).toBeGreaterThan(1);
    expect(chatSpeechParts(text).map(part => part.text)).toEqual([baseline.join("")]);
    expect(chatSpeechParts(text)).toEqual([{ text: baseline.join(""), start: 0, end: text.length }]);
  }
});

it("R177 keeps long groups bounded and never crosses block, code, list or deliberate break boundaries", () => {
  const long = "先整理观测记录，再把它们逐一核对，不要急着给结论。".repeat(8);
  const parts = chatSpeechParts(long);
  expect(parts.length).toBeGreaterThan(1);
  expect(parts.every(part => [...part.text].length <= 80)).toBe(true);
  expect(parts.map(part => part.text).join("")).toBe(spoken(long).join(""));
  for (let index = 1; index < parts.length; index++) expect(parts[index]!.start).toBe(parts[index - 1]!.end);
  for (const text of ["第一段正文。\n\n第二段正文。", "第一段正文。  \n第二段正文。", "- 第一段正文。\n- 第二段正文。",
    "第一段正文。\n```js\nconst privateCode = 1;\n```\n第二段正文。"])
    expect(chatSpeechParts(text).map(part => part.text)).toEqual(["第一段正文。", "第二段正文。"]);
  expect(chatSpeechParts("- 第一条说明已经完整结束。还有一句补充说明。\n- 第二条说明已经完整结束。").map(part => part.text))
    .toEqual(["第一条说明已经完整结束。还有一句补充说明。", "第二条说明已经完整结束。"]);
});

it("R177 preserves English word separators when joining already available sentences", () => {
  const text = "The first observation is ready. The second observation is ready.";
  const parts = chatSpeechParts(text);
  expect(parts).toHaveLength(1);
  expect(parts[0]!.text).toBe(text);
  expect(parts[0]!.text).not.toContain("ready.The");
});

it("R171 still omits code, image sources and raw HTML around wrapped prose", () => {
  const text = chatSpeechText("正文\n继续。\n\n```js\nPRIVATE_CODE\n```\n\n![PRIVATE_IMAGE](https://private.invalid)\n\n<div>PRIVATE_HTML</div>");
  expect(text).toContain("正文继续。");
  expect(text).not.toMatch(/PRIVATE_|https:/);
});
