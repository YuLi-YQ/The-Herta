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
      if (f.endsWith(".css"))
        out.push({ name: `${dir}/${f}`, text: read(`${dir}/${f}`) });
  return out;
}
const P = ':root[data-appearance="observatory"]';
const cards = () => rules(read("styles/cards.css"));
const rule = (selector: string) => {
  const found = cards().find((r) => r.selector === selector);
  expect(found, selector).toBeDefined();
  return found!.body;
};

/** R163 (F12): a workbench turn reads as lines that fold, and cards that decide. */
describe("the workbench turn and its cards (R163)", () => {
  it("loads after composer.css, so its rules are the last word", () => {
    const rtw = read("components/RoundThreeWorkbench.tsx");
    const composer = rtw.indexOf('import "../styles/composer.css"');
    const own = rtw.indexOf('import "../styles/cards.css"');
    expect(composer).toBeGreaterThan(0);
    expect(own).toBeGreaterThan(composer);
  });

  it("draws every fold as one 28px line with a turning chevron and no old arrow", () => {
    const line = rule(`${P} .herta-fold > summary`);
    expect(decl(line, "display")).toBe("flex");
    expect(decl(line, "min-height")).toBe("28px");
    expect(decl(line, "list-style")).toBe("none");
    expect(
      decl(
        rule(`${P} .herta-fold > summary::-webkit-details-marker`),
        "display",
      ),
    ).toBe("none");
    expect(
      decl(
        rule(
          `${P} .herta-fold > summary::before, ${P} .herta-fold > summary::after`,
        ),
        "content",
      ),
    ).toBe("none");
    expect(decl(rule(`${P} .herta-fold > summary:hover`), "background")).toBe(
      "var(--herta-hover)",
    );
    expect(
      decl(rule(`${P} .herta-fold > summary:focus-visible`), "outline"),
    ).toMatch(/2px solid var\(--herta-focus\)/);
    expect(
      decl(
        rule(`${P} .herta-fold[open] > summary > .herta-fold-mark`),
        "transform",
      ),
    ).toBe("rotate(90deg)");
    // The chevron's turn is a transition the motion switches already stop.
    expect(decl(rule(`${P} .herta-fold-mark`), "transition")).toMatch(
      /transform/,
    );
    const motion = read("styles/motion.css");
    expect(motion).toMatch(
      /:root\[data-motion="off"\] :is\(\.herta-shell[^)]*\) \*/,
    );
    expect(motion).toMatch(
      /prefers-reduced-motion: reduce[\s\S]*transition-duration: 0s !important/,
    );
  });

  it("drops the second list of tools, the 查看过程 hint, the task-details row and the old arrows from every layer", () => {
    for (const { name, text } of allSheets()) {
      expect(text, name).not.toMatch(/\.round-task-card\b/);
      expect(text, name).not.toMatch(/\.round-process-hint\b/);
      expect(text, name).not.toMatch(/\.herta-session-details\b/);
      for (const r of rules(text))
        if (
          /\.round-(process|tool)\b[^,]*summary::(before|after)/.test(
            r.selector,
          )
        )
          expect(decl(r.body, "content"), `${name} ${r.selector}`).not.toBe(
            '"›"',
          );
    }
    const results = read("components/RoundResults.tsx");
    expect(results).not.toContain("本轮任务结果");
    expect(results).not.toContain("查看过程");
    expect(read("components/RoundThreeWorkbench.tsx")).not.toContain(
      "herta-session-details",
    );
  });

  it("styles the resume's facts in one place, inside their fold", () => {
    const owners = allSheets()
      .filter(({ text }) => /\.herta-recovery-facts\b/.test(text))
      .map(({ name }) => name);
    expect(owners).toEqual(["styles/cards.css"]);
    expect(
      decl(
        rule(`${P} .herta-transcript > .herta-recovery-facts[role="alert"]`),
        "border-left",
      ),
    ).toMatch(/var\(--herta-warning\)/);
  });

  it("keeps the approval's command and directory together and its cancel quiet, the actions outside the scroll", () => {
    expect(decl(rule(`${P} .herta-approval-command`), "overflow")).toBe(
      "hidden",
    );
    expect(
      decl(
        rule(`${P} .herta-approval-command > pre + .herta-path`),
        "border-top",
      ),
    ).toMatch(/1px solid/);
    const cancel = rule(`${P} .herta-approval .herta-approval-cancel`);
    expect(decl(cancel, "margin-left")).toBe("auto");
    expect(decl(cancel, "background")).toBe("transparent");
    // The scrolling body and the fixed actions are still the round-three layout.
    const three = rules(read("styles/round-three.css"));
    expect(
      decl(
        three.find((r) => r.selector === ".herta-r3 .herta-approval-body")!
          .body,
        "overflow",
      ),
    ).toBe("auto");
    expect(
      decl(
        three.find(
          (r) => r.selector === ".herta-r3 .herta-approval .herta-actions",
        )!.body,
        "flex-shrink",
      ),
    ).toBe("0");
  });

  it("opens the task details from the top bar without dragging the window", () => {
    expect(
      decl(rule(`${P} .herta-task-details > summary`), "-webkit-app-region"),
    ).toBe("no-drag");
    const panel = rule(`${P} .herta-task-details-panel`);
    expect(decl(panel, "-webkit-app-region")).toBe("no-drag");
    expect(decl(panel, "position")).toBe("absolute");
    expect(decl(panel, "right")).toBe("0");
    expect(decl(panel, "user-select")).toBe("text");
    expect(decl(rule(`${P} .herta-task-details`), "position")).toBe("relative");
  });

  it("puts the interrupted run's action beside its conclusion, and the explanation under it", () => {
    const note = rule(`${P} .herta-resume-note`);
    expect(decl(note, "display")).toBe("flex");
    expect(decl(rule(`${P} .herta-resume-note > p > span`), "display")).toBe(
      "block",
    );
    expect(decl(rule(`${P} .herta-resume-note > button`), "flex")).toBe("none");
  });

  it("reads 只读 once in the pinned reader and closes it with the standard icon button", () => {
    const reader = read("components/RoundReader.tsx");
    expect(reader).toContain("source={false}");
    expect(reader).not.toContain("历史记录 · 只读");
    expect(reader).toMatch(
      /className="herta-topbar-icon"\s+aria-label="关闭文件阅读"/,
    );
    for (const r of rules(read("components/round-results.css")))
      expect(r.selector, "the reader's oversized close glyph").not.toBe(
        ".round-reader-header > button",
      );
  });
});
