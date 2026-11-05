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
 *  here (same reading as message-actions.test.ts). */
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

const SHELL = rules(css("styles/shell.css"));
const rule = (selector: string, media = "") =>
  SHELL.find((r) => r.selector === selector && r.media === media);
/** The layers whose title-row, toolbar and sidebar rules shell.css replaced. */
const OLD_LAYERS = [
  "styles/round-two.css",
  "styles/round-three.css",
  "styles/round-ten.css",
  "styles/observatory.css",
  "styles/conversation.css",
  "styles/herta-chat.css",
  "components/project-sidebar.css",
];

// R161: the 64px title row and the two 54px area toolbars became one 48px
// bar; both sidebars share one frame (plan section 7).
describe("one top bar for both areas (R161)", () => {
  it("is 48px, the shell's first row, and the only bar left", () => {
    expect(rule(":root")?.body).toMatch(/--herta-topbar-height:\s*48px;/);
    expect(css("styles/round-two.css")).toMatch(
      /grid-template-rows:\s*var\(--herta-topbar-height\) minmax\(0, 1fr\);/,
    );
    for (const file of OLD_LAYERS) {
      const sheet = css(file);
      expect(sheet, file).not.toMatch(
        /\.herta-(title|toolbar|chat-toolbar|version|chat-header-actions)\b/,
      );
      expect(sheet, file).not.toMatch(/grid-template-rows:\s*(64|46)px/);
      expect(sheet, file).not.toContain("--herta-conversation-toolbar-height");
    }
  });

  it("hangs the reader drawer and the narrow sidebars from the bar", () => {
    expect(css("styles/round-ten.css")).not.toMatch(/top:\s*46px/);
    expect(css("styles/round-ten.css")).toContain(
      "top: var(--herta-topbar-height);",
    );
    expect(css("styles/conversation.css")).not.toMatch(/calc\(64px/);
    expect(css("styles/conversation.css")).toContain(
      "top: var(--herta-topbar-height);",
    );
  });

  it("drags the window by its empty parts only, and gives the window buttons its height", () => {
    const bar = rule(':root[data-appearance="observatory"] .herta-topbar');
    expect(bar?.body).toMatch(/-webkit-app-region:\s*drag;/);
    expect(bar?.body).toMatch(/grid-row:\s*1;/);
    expect(
      rule(
        ':root[data-appearance="observatory"] .herta-topbar :is(button, [role="tab"], a, input, select)',
      )?.body,
    ).toMatch(/-webkit-app-region:\s*no-drag;/);
    expect(rule(".window-controls, .window-controls__btn")?.body).toMatch(
      /height:\s*var\(--herta-topbar-height\);/,
    );
  });

  it("keeps the mode switch compact enough for the bar", () => {
    const tabs = css("styles/lucian-mode-tabs.css");
    expect(tabs).not.toContain("width:340px");
    expect(tabs).toMatch(
      /\.u039 \.u039-tab,\.u039 \.u039-tab:hover:not\(:disabled\)\{[^}]*height:26px;min-height:0;/,
    );
  });
});

describe("the two sidebars share one frame (R161)", () => {
  const HIDES = [
    ':root[data-appearance="observatory"] .herta-chat-row > .herta-chat-row-more',
    ':root[data-appearance="observatory"] :is(.herta-nav-task, .herta-nav-project-row) > :is(.herta-nav-actions, .herta-nav-new)',
  ];
  const reveals = (target: RegExp) =>
    SHELL.filter((r) => /opacity:\s*1;/.test(r.body)).flatMap((r) =>
      splitTop(r.selector)
        .filter((s) => target.test(s))
        .map((s) => ({ selector: s, media: r.media })),
    );

  it("hides each row's actions at rest", () => {
    for (const hide of HIDES)
      expect(rule(hide)?.body, hide).toMatch(/opacity:\s*0;/);
  });

  it("brings them back on hover, focus, an open menu and where nothing can hover", () => {
    const chat = reveals(/\.herta-chat-row-more/);
    expect(chat.map((r) => r.selector).join("\n")).toMatch(
      /:is\(:hover, :focus-within\)/,
    );
    expect(chat.map((r) => r.selector).join("\n")).toContain(
      '[aria-expanded="true"]',
    );
    expect(chat.some((r) => r.media === "@media (hover: none)")).toBe(true);
    const nav = reveals(/\.herta-nav-actions/);
    expect(nav.map((r) => r.selector).join("\n")).toMatch(
      /:is\(:hover, :focus-within\)/,
    );
    expect(nav.map((r) => r.selector).join("\n")).toContain(
      ".herta-nav-actions[open]",
    );
    expect(nav.some((r) => r.media === "@media (hover: none)")).toBe(true);
  });

  it("outranks the hiding rule with every reveal", () => {
    const [chatHide, navHide] = HIDES.map((s) => specificity(s));
    for (const r of reveals(/\.herta-chat-row-more/))
      expect(
        compare(specificity(r.selector), chatHide!),
        r.selector,
      ).toBeGreaterThan(0);
    for (const r of reveals(/\.herta-nav-(actions|new)/))
      expect(
        compare(specificity(r.selector), navHide!),
        r.selector,
      ).toBeGreaterThan(0);
  });

  it("fades only when neither motion switch asks for stillness", () => {
    const fades = SHELL.filter(
      (r) => /transition:/.test(r.body) && /opacity/.test(r.body),
    );
    expect(fades.length).toBeGreaterThan(0);
    for (const r of fades) {
      expect(r.media).toBe("@media (prefers-reduced-motion: no-preference)");
      expect(r.selector).toContain(':not([data-motion="off"])');
    }
  });

  it("fades long titles instead of cutting them with an ellipsis", () => {
    const fade = SHELL.find((r) => /mask-image:/.test(r.body));
    for (const target of [
      ".herta-topbar-title",
      ".herta-chat-row-title",
      ".herta-nav-label",
      ".herta-nav-task-title > span:last-child",
    ])
      expect(fade?.selector, target).toContain(target);
    const titles = [
      ...rules(css("styles/herta-chat.css")),
      ...rules(css("components/project-sidebar.css")),
    ].filter((r) =>
      /\.herta-chat-row-title|\.herta-nav-label|\.herta-nav-task-title > span/.test(
        r.selector,
      ),
    );
    expect(titles.length).toBeGreaterThan(0);
    for (const r of titles)
      expect(r.body, r.selector).not.toMatch(/text-overflow:\s*ellipsis/);
  });

  it("keeps Settings at the foot, with the chat's recycle bin just above it", () => {
    const foot =
      rule(':root[data-appearance="observatory"] .herta-sidebar-foot')?.body ??
      "";
    expect(foot).toMatch(/position:\s*sticky;/);
    expect(foot).toMatch(/bottom:\s*0;/);
    expect(foot).toMatch(/margin:\s*auto /);
    expect(
      rule(
        ':root[data-appearance="observatory"] .herta-chat-recycle + .herta-sidebar-foot',
      )?.body,
    ).toMatch(/margin-top:\s*0;/);
  });

  it("has one home: the old layers no longer style the row actions or the new buttons", () => {
    expect(css("styles/herta-chat.css")).not.toMatch(
      /\.herta-chat-row-more\s*[,{]/,
    );
    expect(css("components/project-sidebar.css")).not.toMatch(
      /opacity:\s*0\.45/,
    );
    const observatory = css("styles/observatory.css");
    expect(observatory).not.toContain(".herta-sidebar > button");
    expect(observatory).not.toContain(".herta-chat-history > .herta-chat-new");
    expect(css("styles/round-three.css")).not.toContain(
      ".herta-sidebar > button",
    );
  });
});
