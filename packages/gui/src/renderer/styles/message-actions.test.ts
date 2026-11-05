import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/** A stylesheet read off disk, comments removed (cwd-relative; see app-frame-clip.test.ts for why). */
function css(name: string): string {
  const rel = `src/renderer/${name}`;
  for (const base of [".", "packages/gui"]) {
    const p = resolve(process.cwd(), base, rel);
    if (existsSync(p))
      return readFileSync(p, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  }
  throw new Error(`${name} not found from cwd`);
}
/** Every rule as [selector list, declarations], at-rule wrappers kept as context. */
function rules(
  sheet: string,
): { selector: string; body: string; media: string }[] {
  const out: { selector: string; body: string; media: string }[] = [];
  const walk = (text: string, media: string): void => {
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
      if (head.startsWith("@media")) walk(inner, head);
      else out.push({ selector: head, body: inner, media });
      i = j;
    }
  };
  walk(sheet, "");
  return out;
}

/** Split a selector list on its top-level commas. */
function splitTop(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < list.length; i += 1) {
    const ch = list[i];
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    else if (ch === "," && depth === 0) {
      parts.push(list.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(list.slice(start).trim());
  return parts.filter(Boolean);
}
/** Selectors Level 4 specificity [ids, classes, types] for the forms used
 *  here: :is/:not/:has take their heaviest argument, :where weighs nothing. */
function specificity(selector: string): [number, number, number] {
  const total: [number, number, number] = [0, 0, 0];
  const ident = (at: number): number => {
    let j = at;
    while (j < selector.length && /[\w-]/.test(selector[j] ?? "")) j += 1;
    return j;
  };
  let i = 0;
  while (i < selector.length) {
    const ch = selector[i] ?? "";
    if (ch === "#") {
      total[0] += 1;
      i = ident(i + 1);
    } else if (ch === ".") {
      total[1] += 1;
      i = ident(i + 1);
    } else if (ch === "[") {
      total[1] += 1;
      i = selector.indexOf("]", i) + 1;
    } else if (ch === ":" && selector[i + 1] === ":") {
      total[2] += 1;
      i = ident(i + 2);
    } else if (ch === ":") {
      const end = ident(i + 1);
      const name = selector.slice(i + 1, end);
      if (selector[end] === "(") {
        let depth = 1;
        let close = end + 1;
        while (depth > 0 && close < selector.length) {
          if (selector[close] === "(") depth += 1;
          else if (selector[close] === ")") depth -= 1;
          close += 1;
        }
        const inner = selector.slice(end + 1, close - 1);
        if (name === "is" || name === "not" || name === "has") {
          const heaviest = splitTop(inner)
            .map(specificity)
            .reduce((a, b) => (compare(a, b) >= 0 ? a : b), [0, 0, 0]);
          total[0] += heaviest[0];
          total[1] += heaviest[1];
          total[2] += heaviest[2];
        } else if (name !== "where") total[1] += 1;
        i = close;
      } else {
        total[1] += 1;
        i = end;
      }
    } else if (/[a-zA-Z]/.test(ch)) {
      total[2] += 1;
      i = ident(i);
    } else i += 1;
  }
  return total;
}
function compare(a: readonly number[], b: readonly number[]): number {
  for (let k = 0; k < 3; k += 1)
    if ((a[k] ?? 0) !== (b[k] ?? 0)) return (a[k] ?? 0) - (b[k] ?? 0);
  return 0;
}

const MESSAGES = css("styles/messages.css");
const ALL = rules(MESSAGES);
const ROW = ".message-content__actions";

// R160: read aloud, copy and time sit in a row under each message that is
// hidden at rest. Hidden must never mean unreachable: hover, keyboard focus,
// touch screens and feedback each bring it back, and the motion switches
// drop its fade (user 2026-11-05, plan section 6).
describe("the action row under a message (R160)", () => {
  const inConversation = ALL.filter(
    (r) =>
      r.media === "" &&
      r.selector.includes(ROW) &&
      r.selector.includes(".herta-transcript > article") &&
      /opacity:\s*0;/.test(r.body),
  );

  it("hangs in the gap below its message without taking height", () => {
    expect(inConversation).toHaveLength(1);
    const body = inConversation[0]?.body ?? "";
    expect(body).toMatch(/position:\s*absolute/);
    expect(body).toMatch(/top:\s*100%/);
    expect(body).toMatch(/pointer-events:\s*none/);
    const host = ALL.find(
      (r) =>
        r.media === "" &&
        r.selector ===
          ':root[data-appearance="observatory"] :is(.herta-transcript > article, .herta-chat-message)',
    );
    expect(host?.body).toMatch(/position:\s*relative/);
  });

  it("shows on hover, on keyboard focus and while it carries feedback", () => {
    const reveal = ALL.find(
      (r) =>
        r.media === "" &&
        r.selector.includes("[data-pinned]") &&
        r.selector.includes(ROW),
    );
    expect(reveal, "reveal rule").toBeDefined();
    const selector = reveal?.selector ?? "";
    expect(selector).toMatch(
      /\.herta-chat-message\):hover \.message-content__actions/,
    );
    expect(selector).toContain(`${ROW}:has(:focus-visible)`);
    expect(selector).toContain(`${ROW}[data-pinned]`);
    expect(reveal?.body).toMatch(/opacity:\s*1/);
    expect(reveal?.body).toMatch(/pointer-events:\s*auto/);
  });

  // The first R160 build hid the row with (0,4,1) and revealed focus with
  // (0,4,0): hover worked, keyboard focus stayed invisible. Every way back
  // must outrank the rule that hides.
  it("outranks the hiding rule with every reveal", () => {
    const hide = specificity(inConversation[0]?.selector ?? "");
    const reveal = ALL.find(
      (r) => r.media === "" && r.selector.includes(`${ROW}[data-pinned]`),
    );
    for (const one of splitTop(reveal?.selector ?? ""))
      expect(compare(specificity(one), hide), one).toBeGreaterThan(0);
    const touch = ALL.find(
      (r) => r.media === "@media (hover: none)" && r.selector.includes(ROW),
    );
    // Equal weight is enough for the touch rule: it comes later.
    expect(compare(specificity(touch?.selector ?? ""), hide)).toBeGreaterThanOrEqual(0);
    expect(MESSAGES.indexOf("@media (hover: none)")).toBeGreaterThan(
      MESSAGES.indexOf(inConversation[0]?.selector ?? "@"),
    );
  });

  it("is always shown where nothing can hover", () => {
    const touch = ALL.find(
      (r) => r.media === "@media (hover: none)" && r.selector.includes(ROW),
    );
    expect(touch?.body).toMatch(/opacity:\s*1/);
    expect(touch?.body).toMatch(/pointer-events:\s*auto/);
  });

  it("fades only when neither motion switch asks for stillness", () => {
    const fades = ALL.filter((r) => /transition/.test(r.body));
    expect(fades.length).toBeGreaterThan(0);
    for (const fade of fades) {
      expect(fade.media).toBe("@media (prefers-reduced-motion: no-preference)");
      expect(fade.selector).toContain(':not([data-motion="off"])');
    }
  });

  it("leaves room for the row before the next message", () => {
    const gap = /--herta-message-gap:\s*(\d+)px/.exec(MESSAGES)?.[1];
    // 4px from the message plus a 28px icon button.
    expect(Number(gap)).toBeGreaterThanOrEqual(32);
    expect(MESSAGES).toMatch(/--herta-icon-button\)/);
    expect(css("styles/tokens.css")).toMatch(/--herta-icon-button:\s*28px/);
  });

  it("never clips the row with content-visibility on a message", () => {
    // Upstream recorded content-visibility cutting the hanging row off.
    for (const name of [
      "styles/messages.css",
      "styles/conversation.css",
      "styles/herta-chat.css",
      "styles/round-ten.css",
    ])
      expect(css(name), name).not.toMatch(/content-visibility/);
  });

  it("has one home: the older layers no longer style the row", () => {
    for (const name of [
      "styles/interaction.css",
      "styles/conversation.css",
      "styles/round-ten.css",
      "components/message-content.css",
    ])
      expect(css(name), name).not.toContain(ROW);
  });
});

describe("code block tools (R160)", () => {
  it("hide only where hover exists, and come back on hover, focus or feedback", () => {
    const hide = ALL.find(
      (r) =>
        r.selector.includes(".message-code__tools") &&
        /opacity:\s*0;/.test(r.body),
    );
    expect(hide?.media).toBe("@media (hover: hover)");
    expect(hide?.selector).toContain(":not([data-pinned])");
    expect(hide?.selector).toContain(":not(:hover)");
    expect(hide?.selector).toContain(":not(:has(:focus-visible))");
  });
});
