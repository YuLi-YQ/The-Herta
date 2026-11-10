import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MessageActions, MessageContent } from "./MessageContent.js";
import { CODE_PAGE_SIZE, codePage, exactCode } from "./message-content.js";

const openExternal = vi.fn(async () => {});
vi.mock("../context/HertaBridgeContext.js", () => ({
  useHertaBridge: () => ({ bridge: { openExternal } }),
}));
afterEach(() => vi.clearAllMocks());
function clipboard() {
  const writeText = vi.fn(async (_text: string) => {});
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  return writeText;
}
describe("message reading", () => {
  it("R171 paces visible text while copying the complete source", async () => {
    const write = clipboard();
    render(<MessageContent text="开头以及尚未浮现的完整正文" displayText="开头" />);
    expect(screen.getByText("开头")).toBeTruthy();
    expect(screen.queryByText("开头以及尚未浮现的完整正文")).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "复制原文" })); });
    expect(write).toHaveBeenCalledWith("开头以及尚未浮现的完整正文");
  });
  it("R151 renders manual speech beside unchanged text and invokes only an explicit click", () => {
    const speak = vi.fn();
    const { container, rerender } = render(
      <MessageContent
        text="已完成的回复"
        speech={{
          label: "朗读",
          speaking: false,
          disabled: false,
          title: "朗读这条回复",
          notice: "",
          failed: false,
          onClick: speak,
        }}
      />,
    );
    expect(screen.getByText("已完成的回复")).toBeTruthy();
    expect(speak).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "朗读" }));
    expect(speak).toHaveBeenCalledTimes(1);
    rerender(
      <MessageContent
        text="已完成的回复"
        speech={{
          label: "停止朗读",
          speaking: true,
          disabled: false,
          title: "停止当前朗读",
          notice: "正在朗读",
          failed: false,
          onClick: speak,
        }}
      />,
    );
    expect(screen.getByRole("button", { name: "停止朗读" })).toBeTruthy();
    expect(screen.getByText("正在朗读")).toBeTruthy();
    // Reading progress keeps the hidden row in sight (R160).
    expect(
      container.querySelector(".message-content__actions"),
    ).toHaveAttribute("data-pinned");
    rerender(<MessageContent text="无朗读功能的回复" />);
    expect(screen.queryByRole("button", { name: "朗读" })).toBeNull();
    expect(screen.getByRole("button", { name: "复制原文" })).toBeTruthy();
    expect(
      container.querySelector(".message-content__actions"),
    ).not.toHaveAttribute("data-pinned");
  });
  it("R160 keeps an unavailable reading control reachable but inert, and shows a reading failure in the message", () => {
    const speak = vi.fn();
    const { container, rerender } = render(
      <MessageContent
        text="回复"
        speech={{
          label: "朗读",
          speaking: false,
          disabled: true,
          title: "语音模型尚未就绪。",
          notice: "",
          failed: false,
          onClick: speak,
        }}
      />,
    );
    const read = screen.getByRole("button", { name: "朗读" });
    // aria-disabled, not disabled: hover and focus can still show why.
    expect(read).toHaveAttribute("aria-disabled", "true");
    expect(read).not.toBeDisabled();
    fireEvent.click(read);
    expect(speak).not.toHaveBeenCalled();
    rerender(
      <MessageContent
        text="回复"
        speech={{
          label: "朗读",
          speaking: false,
          disabled: false,
          title: "朗读这条回复",
          notice: "语音无法播放，请重试。",
          failed: true,
          onClick: speak,
        }}
      />,
    );
    // The failure is in the message body, visible without hovering.
    const failure = screen.getByRole("alert");
    expect(failure).toHaveTextContent("语音无法播放，请重试。");
    expect(
      container.querySelector(".message-content__actions")?.contains(failure),
    ).toBe(false);
  });
  it("R160 clears copy feedback by itself and says when copying failed", async () => {
    vi.useFakeTimers();
    try {
      const write = clipboard();
      const { container } = render(<MessageContent text="原文" />);
      const row = container.querySelector(
        ".message-content__actions",
      ) as HTMLElement;
      const status = row.querySelector('[role="status"]') as HTMLElement;
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "复制原文" }));
      });
      expect(write).toHaveBeenCalledWith("原文");
      expect(status).toHaveTextContent("已复制原文");
      expect(row).toHaveAttribute("data-pinned");
      expect(row.querySelector('[data-icon="check"]')).not.toBeNull();
      act(() => {
        vi.advanceTimersByTime(1500);
      });
      expect(status).toBeEmptyDOMElement();
      expect(row).not.toHaveAttribute("data-pinned");
      expect(row.querySelector('[data-icon="copy"]')).not.toBeNull();
      write.mockRejectedValueOnce(new Error("denied"));
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "复制原文" }));
      });
      expect(status).toHaveTextContent("复制失败");
      expect(
        row.querySelector(".message-actions__note.is-failed"),
      ).toHaveTextContent("复制失败");
      act(() => {
        vi.advanceTimersByTime(4000);
      });
      expect(status).toBeEmptyDOMElement();
      expect(row.querySelector(".message-actions__note")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
  it("R160 puts the saved time in the action row and leaves legacy messages undated", () => {
    const at = new Date(Date.now() - 5 * 60_000).toISOString();
    const { container, rerender } = render(
      <MessageContent text="有时间" at={at} />,
    );
    const time = container.querySelector(".message-content__actions time");
    expect(time).toHaveAttribute("datetime", new Date(at).toISOString());
    expect(time?.querySelector('[aria-hidden="true"]')?.textContent).toMatch(
      /^\d+ 分钟前$/,
    );
    expect(time?.querySelector(".herta-sr-only")?.textContent).toMatch(
      /\d{4}年/,
    );
    rerender(<MessageContent text="旧消息" />);
    expect(container.querySelector("time")).toBeNull();
    expect(screen.getByRole("button", { name: "复制原文" })).toBeTruthy();
  });
  it("R160 gives a message without text a time-only row, and nothing when it has no time", () => {
    const { container, rerender } = render(
      <MessageActions at={new Date().toISOString()} />,
    );
    expect(
      container.querySelector('time [aria-hidden="true"]')?.textContent,
    ).toBe("刚刚");
    expect(screen.queryByRole("button")).toBeNull();
    rerender(<MessageActions at="not a time" />);
    expect(container.querySelector(".message-content__actions")).toBeNull();
  });
  it("renders markdown without executing HTML, images or dangerous URLs", () => {
    const { container } = render(
      <MessageContent
        text={
          '**bold**\n\n<script>alert(1)</script>\n\n<img src="https://bad.test/tracker">\n\n![remote](https://bad.test/image)\n\n[x](javascript:alert(1))\n\n[site](https://example.com/ok)'
        }
      />,
    );
    expect(container.querySelector("strong")?.textContent).toBe("bold");
    expect(container.querySelector("script,img,iframe")).toBeNull();
    expect(container.querySelectorAll("a")).toHaveLength(1);
    fireEvent.click(screen.getByText("site"));
    expect(openExternal).toHaveBeenCalledWith("https://example.com/ok");
  });
  it("copies each exact fenced body and the complete original", () => {
    const write = clipboard();
    const text =
      "说明\n\n```js\n  const x = '中文';\n\n```\n\n~~~txt\nsecond\n~~~";
    render(<MessageContent text={text} />);
    const buttons = screen.getAllByRole("button", { name: "复制代码" });
    fireEvent.click(buttons[0] as HTMLElement);
    fireEvent.click(buttons[1] as HTMLElement);
    fireEvent.click(screen.getByRole("button", { name: "复制原文" }));
    expect(write.mock.calls.map((call) => call[0])).toEqual([
      "  const x = '中文';\n\n",
      "second\n",
      text,
    ]);
  });
  it("keeps an unfinished fence as code across streaming updates without replacing its pre", () => {
    const { container, rerender } = render(
      <MessageContent streaming text={"```js\nconst x"} />,
    );
    const pre = container.querySelector("pre");
    expect(pre?.textContent).toBe("const x");
    rerender(<MessageContent streaming text={"```js\nconst x = 1;\n```"} />);
    expect(container.querySelector("pre")).toBe(pre);
    expect(pre?.textContent).toBe("const x = 1;\n");
  });
  it("bounds million-character code layout and preserves all page characters", () => {
    const code = "中😀\n".repeat(250000);
    const { container } = render(
      <MessageContent text={`\`\`\`txt\n${code}\`\`\``} />,
    );
    expect(
      container.querySelector("pre")?.textContent?.length,
    ).toBeLessThanOrEqual(1000);
    fireEvent.click(screen.getByRole("button", { name: "展开代码" }));
    expect(
      container.querySelector("pre")?.textContent?.length,
    ).toBeLessThanOrEqual(CODE_PAGE_SIZE);
    const stitched = Array.from(
      { length: Math.ceil(code.length / CODE_PAGE_SIZE) },
      (_, i) => codePage(code, i),
    ).join("");
    expect(stitched).toBe(code);
  });
  it("R160 shows code tools as labelled icons whose feedback clears by itself", async () => {
    vi.useFakeTimers();
    try {
      const write = clipboard();
      const long = "x\n".repeat(30);
      const { container } = render(
        <MessageContent text={`\`\`\`txt\n${long}\`\`\``} />,
      );
      const block = container.querySelector(".message-code") as HTMLElement;
      // At rest only the language is text; the tools are icons with names.
      expect(block.querySelector(".message-code__lang")).toHaveTextContent(
        "txt",
      );
      expect(block.querySelector(".message-code__note")).toHaveTextContent(
        "已折叠",
      );
      const copy = screen.getByRole("button", { name: "复制代码" });
      expect(copy.textContent).toBe("");
      expect(copy.querySelector('[data-icon="copy"]')).not.toBeNull();
      await act(async () => {
        fireEvent.click(copy);
      });
      expect(write).toHaveBeenCalledWith(long);
      expect(block).toHaveAttribute("data-pinned");
      expect(block.querySelector('[role="status"]')).toHaveTextContent(
        "已复制代码",
      );
      act(() => {
        vi.advanceTimersByTime(1500);
      });
      expect(block).not.toHaveAttribute("data-pinned");
      expect(block.querySelector('[role="status"]')).toBeEmptyDOMElement();
      const expand = screen.getByRole("button", { name: "展开代码" });
      expect(expand).toHaveAttribute("aria-expanded", "false");
      fireEvent.click(expand);
      expect(screen.getByRole("button", { name: "折叠代码" })).toHaveAttribute(
        "aria-expanded",
        "true",
      );
      expect(block.querySelector(".message-code__note")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
  it("fence extraction preserves CRLF, final blank lines and unclosed content", () => {
    expect(exactCode("```ts\r\n  x\r\n\r\n```\r\n", "wrong")).toBe(
      "  x\r\n\r\n",
    );
    expect(exactCode("~~~txt\nabc", "wrong")).toBe("abc");
  });
  it("copies original CRLF through marked's normalization", () => {
    const write = clipboard();
    render(
      <MessageContent text={"before\r\n\r\n```ts\r\n  x\r\n\r\n```\r\n"} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "复制代码" }));
    expect(write).toHaveBeenCalledWith("  x\r\n\r\n");
  });
  it("preserves code line endings inside quotes and lists without container markers", () => {
    const write = clipboard();
    render(
      <MessageContent
        text={
          "> ```js\r\n>   x\r\n> \r\n> ```\r\n\r\n- ```ts\r\n  y\r\n  ```\r\n"
        }
      />,
    );
    for (const button of screen.getAllByRole("button", { name: "复制代码" }))
      fireEvent.click(button);
    expect(write.mock.calls.map((call) => call[0])).toEqual([
      "  x\r\n\r\n",
      "y\r\n",
    ]);
  });
  it("highlights known-language keywords while copying exact original code", () => {
    const write = clipboard();
    const body = "const answer = 42;\nreturn '中文';\n";
    const { container } = render(
      <MessageContent text={`\`\`\`js\n${body}\`\`\``} />,
    );
    expect(container.querySelector(".hljs-keyword")?.textContent).toBe("const");
    expect(container.querySelector("code")?.textContent).toBe(body);
    fireEvent.click(screen.getByRole("button", { name: "复制代码" }));
    expect(write).toHaveBeenCalledWith(body);
  });
  it("keeps malicious code literal and unknown-language code plain", () => {
    const body =
      '</code><script>alert(1)</script><img src="https://bad.test">\n';
    const { container, rerender } = render(
      <MessageContent text={`\`\`\`html\n${body}\`\`\``} />,
    );
    expect(container.querySelector("script,img")).toBeNull();
    expect(container.querySelector("code")?.textContent).toBe(body);
    rerender(
      <MessageContent text={`\`\`\`herta-unknown\nconst x = 1;\n\`\`\``} />,
    );
    expect(container.querySelector("code span")).toBeNull();
    expect(container.querySelector("code")?.textContent).toBe("const x = 1;\n");
  });
  it("defers syntax retokenization until streaming ends, keeping pre and text node stable", () => {
    const { container, rerender } = render(
      <MessageContent streaming text={"```js\nconst"} />,
    );
    const pre = container.querySelector("pre");
    const textNode = container.querySelector("code")?.firstChild;
    expect(container.querySelector(".hljs-keyword")).toBeNull();
    rerender(<MessageContent streaming text={"```js\nconst answer = 42;"} />);
    expect(container.querySelector("pre")).toBe(pre);
    expect(container.querySelector("code")?.firstChild).toBe(textNode);
    rerender(<MessageContent text={"```js\nconst answer = 42;\n```"} />);
    expect(container.querySelector("pre")).toBe(pre);
    expect(container.querySelector(".hljs-keyword")?.textContent).toBe("const");
  });
});
