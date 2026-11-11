import { expect, it } from "vitest";
import { nextSpeechCut, startsInFence } from "./chat-speech-plan.js";

/** Every piece of a finished text, as the controller walks it. */
function pieces(raw: string): string[] {
  const out: string[] = [];
  for (let from = 0, cut: number | null; (cut = nextSpeechCut(raw, from, true, false)) !== null; from = cut) out.push(raw.slice(from, cut));
  return out;
}

it("R172 cuts a finished reply into blocks and keeps a fenced block whole", () => {
  const raw = "第一段。\n\n第二段，\n还在第二段。\n```js\nconst a = 1;\n\nconst b = 2;\n```\n第三段。\n\n\n第四段。";
  expect(pieces(raw)).toEqual(["第一段。\n\n", "第二段，\n还在第二段。\n", "```js\nconst a = 1;\n\nconst b = 2;\n```\n", "第三段。\n\n\n", "第四段。"]);
  expect(pieces(raw).join("")).toBe(raw);
  // A fence closes only on its own marker; an unclosed one runs to the end.
  expect(pieces("~~~\n```\n~~~\n后文。")).toEqual(["~~~\n```\n~~~\n", "后文。"]);
  expect(pieces("前文。\n\n```\n没有结束")).toEqual(["前文。\n\n", "```\n没有结束"]);
});

it("R172 keeps an indented continuation with its list item", () => {
  const raw = "1. 第一步\n\n    接着说明这一步。\n\n2. 第二步\n\n结语。";
  expect(pieces(raw)).toEqual(["1. 第一步\n\n    接着说明这一步。\n\n", "2. 第二步\n\n", "结语。"]);
});

it("R172 waits while the next block is unknown and never cuts inside an open fence", () => {
  expect(nextSpeechCut("第一段已经写完了。", 0, false, false)).toBeNull();
  // The blank line is there, but an indented line could still follow.
  expect(nextSpeechCut("第一段已经写完了。\n\n", 0, false, false)).toBeNull();
  expect(nextSpeechCut("第一段已经写完了。\n\n第", 0, false, false)).toBe(11);
  expect(nextSpeechCut("```js\nconst a = 1;\n\nconst b", 0, false, true)).toBeNull();
  expect(nextSpeechCut("```js\nconst a = 1;\n```", 0, false, true)).toBeNull();
  expect(nextSpeechCut("```js\nconst a = 1;\n```\n", 0, false, true)).toBe(23);
  expect(nextSpeechCut("", 0, true, true)).toBeNull();
});

it("R172 an eager cut ends after a finished sentence once what follows is known", () => {
  const raw = "先说结论：这批数据可以用。但要先做两处修正";
  expect(nextSpeechCut(raw, 0, false, false)).toBeNull();
  expect(nextSpeechCut(raw, 0, false, true)).toBe(13);
  // The ender is the last character: a closing quote may still arrive.
  expect(nextSpeechCut("先说结论：这批数据可以用。", 0, false, true)).toBeNull();
  expect(nextSpeechCut("她说：“这批数据可以用。”然后", 0, false, true)).toBe(13);
  expect(nextSpeechCut("**这批数据确实可以用。**然后", 0, false, true)).toBe(14);
  // The last finished sentence wins, so later pieces keep whole runs of sentences.
  expect(nextSpeechCut("第一句已经说完了。第二句也说完了。第三句还", 0, false, true)).toBe(17);
  // Too short to stand alone: wait for the next sentence.
  expect(nextSpeechCut("嗯。那么我们", 0, false, true)).toBeNull();
  expect(nextSpeechCut("嗯。那么我们现在开始吧。好", 0, false, true)).toBe(12);
});

it("R172 an eager cut respects English sentence ends, numbers, list numbers, code spans and table rows", () => {
  expect(nextSpeechCut("Version 3.5 is fine. Next", 0, false, true)).toBe(21);
  expect(nextSpeechCut("Version 3.5 is fine.Next", 0, false, true)).toBeNull();
  expect(nextSpeechCut("1. 把时间戳整体平移四秒\n2. 把", 0, false, true)).toBeNull();
  expect(nextSpeechCut("这里用 `a ?? b。c` 来兜底", 0, false, true)).toBeNull();
  expect(nextSpeechCut("| 名称。很长的单元格 | 数值 |\n| 另", 0, false, true)).toBeNull();
});

it("R172 knows when the unread rest starts inside a fenced block", () => {
  const raw = "前文。\n\n```js\nconst a";
  expect(startsInFence(raw, 5)).toBe(true);
  expect(startsInFence(raw, 0)).toBe(false);
  expect(startsInFence("前文。```", 3)).toBe(false);
  expect(startsInFence("\n\n~~~\n", 0)).toBe(true);
});

it("R174 never cuts an eager piece inside multi-backtick or multiline code spans", () => {
  const cases = [
    "这里说明下面这个变量表达式 ``alpha。beta`` 后续说明",
    "这里说明下面这个变量表达式 `alpha\nbeta。gamma` 后续说明",
    "这里说明下面这个变量表达式 ``alpha`。beta`` 后续说明",
  ];
  for (const raw of cases) {
    expect(nextSpeechCut(raw, 0, false, true)).toBeNull();
    const withSentence = `${raw}。接着`;
    expect(nextSpeechCut(withSentence, 0, false, true)).toBe(raw.length + 1);
  }
});

it("R174 does not split indented code and expose its unindented tail as prose", () => {
  for (const indent of ["    ", "\t"]) {
    const raw = `${indent}alphaVeryLongName。betaUnsafeName。gamma`;
    expect(nextSpeechCut(raw, 0, false, true)).toBeNull();
    expect(nextSpeechCut(raw, 0, true, false)).toBe(raw.length);
  }
});
