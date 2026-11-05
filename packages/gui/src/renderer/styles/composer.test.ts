import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/** The renderer folder from either cwd (see app-frame-clip.test.ts for why). */
function root(): string {
  for (const base of [".", "packages/gui"]) {
    const p = resolve(process.cwd(), base, "src/renderer");
    if (existsSync(p)) return p;
  }
  throw new Error("src/renderer not found from cwd");
}
/** A file read off disk; stylesheets lose their comments. */
function read(name: string): string {
  const text = readFileSync(resolve(root(), name), "utf8");
  return name.endsWith(".css") ? text.replace(/\/\*[\s\S]*?\*\//g, "") : text;
}
/** Every rule as [selector list, declarations], at-rule wrappers walked into. */
function rules(sheet: string): { selector: string; body: string }[] {
  const out: { selector: string; body: string }[] = [];
  const walk = (text: string): void => {
    let i = 0;
    while (i < text.length) {
      const open = text.indexOf("{", i);
      if (open < 0) break;
      const head = text.slice(i, open).trim();
      let depth = 1;
      let j = open + 1;
      while (j < text.length && depth > 0) {
        if (text[j] === "{") depth += 1;
        else if (text[j] === "}") depth -= 1;
        j += 1;
      }
      const inner = text.slice(open + 1, j - 1);
      if (head.startsWith("@")) walk(inner);
      else out.push({ selector: head.replace(/\s+/g, " "), body: inner });
      i = j;
    }
  };
  walk(sheet);
  return out;
}
const decl = (body: string, prop: string): string | undefined =>
  body
    .split(";")
    .map((d) => d.trim())
    .find((d) => d.startsWith(`${prop}:`))
    ?.slice(prop.length + 1)
    .trim();
/** Every stylesheet the renderer ships. */
function allSheets(): { name: string; text: string }[] {
  const out: { name: string; text: string }[] = [];
  for (const dir of ["styles", "components", "components/Tooltip"])
    for (const f of readdirSync(resolve(root(), dir)))
      if (f.endsWith(".css")) out.push({ name: `${dir}/${f}`, text: read(`${dir}/${f}`) });
  return out;
}

/** R162 (F12): the composer is one box in both areas, with nothing under it. */
describe("the composer (R162)", () => {
  const sheet = rules(read("styles/composer.css"));
  const find = (part: string) => sheet.filter((r) => r.selector.includes(part));

  it("loads after the shell layer, so its rules are the last word", () => {
    const rtw = read("components/RoundThreeWorkbench.tsx");
    const shell = rtw.indexOf('import "../styles/shell.css"');
    const composer = rtw.indexOf('import "../styles/composer.css"');
    expect(shell).toBeGreaterThan(0);
    expect(composer).toBeGreaterThan(shell);
  });

  it("draws every icon tool of the row the same: 32px, no border, a ground on hover, pressed when on, faded when off, a keyboard ring", () => {
    const base = sheet.find(
      (r) => r.selector.endsWith(".herta-composer-tool") && decl(r.body, "width"),
    );
    expect(base, "base rule").toBeDefined();
    expect(decl(base!.body, "width")).toBe("32px");
    expect(decl(base!.body, "height")).toBe("32px");
    expect(decl(base!.body, "border")).toBe("1px solid transparent");
    expect(decl(base!.body, "background")).toBe("transparent");
    const hover = find(".herta-composer-tool:hover");
    expect(hover.length).toBe(1);
    expect(decl(hover[0]!.body, "background")).toBe("var(--herta-hover)");
    // An open popover's trigger looks hovered too.
    expect(hover[0]!.selector).toContain("details[open] > .herta-composer-tool");
    const pressed = find('.herta-composer-tool[aria-pressed="true"]');
    expect(pressed.length).toBe(1);
    expect(decl(pressed[0]!.body, "color")).toBe("var(--herta-accent)");
    const off = find(".herta-composer-tool:is(:disabled, :has(input:disabled))");
    expect(off.length).toBe(1);
    expect(decl(off[0]!.body, "opacity")).toBe("0.45");
    const ring = find(".herta-composer-tool:is(:focus-visible, :has(input:focus-visible))");
    expect(ring.length).toBe(1);
    expect(decl(ring[0]!.body, "outline")).toContain("var(--herta-focus)");
    // The chat's file input stays focusable but takes no room.
    const input = find('.herta-composer-tool > input[type="file"]');
    expect(input.length).toBe(1);
    expect(decl(input[0]!.body, "opacity")).toBe("0");
  });

  it("opens 续聊范围 and 用量 above the box, anchored to the box, not to their trigger", () => {
    const anchor = sheet.find((r) => r.selector.includes(".tooltip-wrap:has(> :is(.herta-usage, .herta-chat-context))"));
    expect(anchor).toBeDefined();
    expect(decl(anchor!.body, "position")).toBe("static");
    const popover = sheet.find((r) => r.selector.endsWith(":is(.herta-usage, .herta-chat-context)[open] > div"));
    expect(popover).toBeDefined();
    expect(decl(popover!.body, "position")).toBe("absolute");
    expect(decl(popover!.body, "bottom")).toBe("calc(100% + 8px)");
    expect(decl(popover!.body, "width")).toBe("min(360px, calc(100% - 24px))");
    // Both boxes are the positioned ancestor the popover meets first.
    const box = rules(read("styles/conversation.css")).find((r) =>
      r.selector.includes(":is(.herta-composer-box, .herta-chat-composer)") && decl(r.body, "position"),
    );
    expect(decl(box!.body, "position")).toBe("relative");
  });

  it("leaves no rule for a row under the box, nor the old send help, nor undefined or fixed colours", () => {
    for (const { name, text } of allSheets()) {
      expect(text, name).not.toMatch(/\.herta-chat-meta\b/);
      expect(text, name).not.toMatch(/\.herta-send-help\b/);
      expect(text, name).not.toMatch(/\.herta-chat-status\b/);
      expect(text, name).not.toContain("--text-muted");
      expect(text, name).not.toMatch(/#60526f/i);
    }
    const notice = find(".herta-chat-image-notice");
    expect(notice.length).toBe(1);
    expect(decl(notice[0]!.body, "color")).toBe("var(--herta-warning)");
  });

  it("keeps the row in DOM order: the old layers no longer reorder or restyle its tools", () => {
    for (const r of rules(read("styles/round-ten.css")))
      if (/herta-permission-control|herta-composer-options|\.herta-attach\b/.test(r.selector))
        expect(decl(r.body, "order"), r.selector).toBeUndefined();
    const conversation = read("styles/conversation.css");
    expect(conversation).not.toContain("> :is(button, .herta-chat-upload)");
    expect(conversation).not.toContain(".prompt-action-picker > button");
    const chat = rules(read("styles/herta-chat.css"));
    expect(chat.filter((r) => r.selector.includes(".herta-chat-upload"))).toEqual([]);
    expect(read("styles/round-two.css")).not.toMatch(/\.herta-search-toggle\b/);
    // A narrow window keeps the row on one line when it fits: nothing in it is
    // stretched to a full line any more.
    for (const r of rules(read("styles/round-three.css")))
      if (r.selector.includes(".herta-composer-controls"))
        expect(decl(r.body, "flex"), r.selector).not.toBe("1 1 100%");
  });

  it("collapses a reply's web sources to one line, with the theme's border", () => {
    const two = rules(read("styles/round-two.css"));
    const line = two.find((r) => r.selector === ".herta-search-results > summary");
    expect(line).toBeDefined();
    expect(decl(line!.body, "border")).toBe("1px solid var(--herta-border)");
    const failed = two.find((r) => r.selector === ".herta-search-results.has-failure > summary");
    expect(decl(failed!.body, "color")).toBe("var(--herta-warning)");
  });

  it("keeps a sent picture's switch on its thumbnail, always shown", () => {
    const sheetA = rules(read("styles/attachments.css"));
    const place = sheetA.find((r) => r.selector === ".herta-attachment.has-model-use > .tooltip-wrap");
    expect(decl(place!.body, "position")).toBe("absolute");
    for (const r of sheetA.filter((x) => x.selector.includes("herta-attachment-use")))
      expect(decl(r.body, "opacity") ?? "1", r.selector).not.toBe("0");
    // Its status stays readable to screen readers only; the old visible line is gone.
    expect(sheetA.some((r) => r.selector === ".herta-attachment-status")).toBe(false);
  });

  it("keeps a 16px gap under the box in both areas now that no row sits there", () => {
    const gap = sheet.find((r) => r.selector.includes(":is(.herta-composer, .herta-chat-conversation > footer)"));
    expect(decl(gap!.body, "margin-bottom")).toBe("var(--herta-space-4)");
  });

  it("lets a hint's explanation wrap inside the pill", () => {
    const sub = rules(read("components/Tooltip/tooltip.css")).find((r) => r.selector === ".tooltip-sub");
    expect(decl(sub!.body, "white-space")).toBe("normal");
  });

  it("gives the one waiting line a quiet colour of its own", () => {
    const line = rules(read("styles/messages.css")).find((r) => r.selector === ".herta-waiting-line");
    expect(line).toBeDefined();
    expect(decl(line!.body, "color")).toBe("var(--herta-secondary)");
  });
});
