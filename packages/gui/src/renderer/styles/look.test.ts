import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/** R196 guards: the look pass. Dialogs lift without a focus frame, the open
 *  list row is a chip, Markdown tables and code read as cards, the light
 *  bubble and composer stand off the white page, the notes above the chat box
 *  are quiet, and the top bar's mark is the settings rose. No new colours. */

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
const rule = (sheet: string, selector: string) => {
  const found = rules(read(sheet)).filter((r) => r.selector === selector);
  expect(
    found.map((r) => r.selector),
    `${sheet}: ${selector}`,
  ).toEqual([selector]);
  return found[0]!.body;
};
/** Every .tsx file under the renderer, at any depth, tests left out. */
function components(): { name: string; text: string }[] {
  const out: { name: string; text: string }[] = [];
  const walk = (dir: string): void => {
    for (const f of readdirSync(dir)) {
      const p = join(dir, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (f.endsWith(".tsx") && !f.includes(".test.")) {
        const name = relative(root(), p).replace(/\\/g, "/");
        out.push({ name, text: read(name) });
      }
    }
  };
  walk(root());
  return out;
}
const DIALOGS =
  "dialog:is(.herta-chat-memory, .herta-goal, .herta-plan, .herta-compact, .herta-feedback)";

describe("dialogs (R196)", () => {
  it("drop the shell's focus frame on the settings card, which takes focus only so keyboard users land in it", () => {
    // The shell's ring: .herta-shell :is(button, textarea, summary, [tabindex]):focus-visible,
    // specificity (0,3,0). The card's reset must outrank it: :root, [data-theme], the class and
    // the pseudo-class make (0,4,0).
    const ring = rule(
      "styles/round-two.css",
      ".herta-shell :is(button, textarea, summary, [tabindex]):focus-visible",
    );
    expect(decl(ring, "outline")).toBe("2px solid var(--herta-focus)");
    const reset = rule(
      "styles/settings.css",
      ":root[data-theme] .settings-card:is(:focus, :focus-visible)",
    );
    expect(decl(reset, "outline")).toBe("none");
    expect(read("components/Settings/SettingsModal.tsx")).toMatch(
      /className="settings-card"[\s\S]{0,120}tabIndex=\{-1\}/,
    );
  });

  it("lift with the dialog shadow, and every modal dialog shares the settings scrim", () => {
    // The card's selector also opens its narrow-window rule; the head rule is the one with a shadow.
    const shadows = rules(read("styles/settings.css"))
      .filter((r) => r.selector === ":root[data-theme] .settings-card")
      .map((r) => decl(r.body, "box-shadow"))
      .filter(Boolean);
    expect(shadows).toEqual(["var(--herta-dialog-shadow)"]);
    expect(
      decl(
        rule("styles/settings.css", `:root[data-theme] ${DIALOGS}`),
        "box-shadow",
      ),
    ).toBe("var(--herta-dialog-shadow)");
    // Both scrims are written the settings way: one for any theme, then the light one.
    for (const theme of ["", '="light"']) {
      const scrim = decl(
        rule(
          "styles/settings.css",
          `:root[data-theme${theme}] .settings-backdrop`,
        ),
        "background",
      );
      expect(scrim).toMatch(/^rgb\(/);
      expect(
        decl(
          rule(
            "styles/settings.css",
            `:root[data-theme${theme}] ${DIALOGS}::backdrop`,
          ),
          "background",
        ),
      ).toBe(scrim);
    }
  });

  it("names every modal dialog the renderer opens", () => {
    const named = new Set(
      /\(([^)]*)\)/
        .exec(DIALOGS)![1]!
        .split(",")
        .map((c) => c.trim().slice(1)),
    );
    const found = new Set<string>();
    for (const { name, text } of components())
      for (const m of text.matchAll(/<dialog\b[^>]*?className="([^"]+)"/g)) {
        const cls = m[1]!.split(/\s+/)[0]!;
        expect(named.has(cls), `${name}: <dialog className="${m[1]}">`).toBe(
          true,
        );
        found.add(cls);
      }
    expect([...found].sort()).toEqual([...named].sort());
  });

  it("define both shadows in both themes from black or the theme's ink only", () => {
    const tokens = rules(read("styles/tokens.css"));
    for (const theme of ["dark", "light"]) {
      const body = tokens.find(
        (r) => r.selector === `:root[data-theme="${theme}"]`,
      )!.body;
      for (const name of ["--herta-ui-shadow", "--herta-dialog-shadow"]) {
        const value = decl(body, name);
        expect(value, `${theme} ${name}`).toBeTruthy();
        const colours = value!.match(/#[0-9a-f]{3,8}\b/gi) ?? [];
        expect(colours.length, `${theme} ${name}`).toBeGreaterThan(0);
        for (const c of colours)
          expect(c, `${theme} ${name}`).toMatch(
            theme === "dark" ? /^#000/ : /^#21182e/,
          );
      }
    }
  });

  it("name the settings page above the headings inside it", () => {
    const px = (v: string | undefined) =>
      Number(/^(\d+)px$/.exec(v ?? "")?.[1]);
    const title = rule(
      "styles/settings.css",
      ".settings-card .settings-section-title",
    );
    expect(decl(title, "font-weight")).toBe("600");
    const inner = rule(
      "components/Settings/provider-settings.css",
      ".provider-settings h3",
    );
    expect(px(decl(title, "font-size"))).toBeGreaterThan(
      px(decl(inner, "font-size")),
    );
    expect(read("components/Settings/SettingsModal.tsx")).toMatch(
      /<h1 className="settings-section-title">/,
    );
  });
});

describe("the open list row (R196)", () => {
  const sheet = "styles/shell.css";
  it("is a chip, not a 2px bar that bends round the corner", () => {
    for (const row of [".herta-nav-task", ".herta-chat-row"]) {
      const body = rule(sheet, `:root[data-theme] ${row}.is-active`);
      expect(decl(body, "box-shadow")).toBe(
        "inset 0 0 0 1px var(--herta-border)",
      );
    }
    expect(read(sheet)).not.toMatch(/inset 2px 0/);
  });

  it("is the page colour with a hairline in the light theme, after the rule it overrides", () => {
    const light =
      ':root[data-theme="light"] :is(.herta-nav-task, .herta-chat-row).is-active';
    const body = rule(sheet, light);
    expect(decl(body, "background")).toBe("var(--herta-bg)");
    expect(decl(body, "box-shadow")).toMatch(
      /^0 0 0 1px var\(--herta-border\)/,
    );
    const order = rules(read(sheet)).map((r) => r.selector);
    expect(order.indexOf(light)).toBeGreaterThan(
      order.indexOf(":root[data-theme] .herta-chat-row.is-active"),
    );
    expect(order.indexOf(light)).toBeGreaterThan(
      order.indexOf(":root[data-theme] .herta-nav-task.is-active"),
    );
  });
});

describe("Markdown in messages (R196)", () => {
  const sheet = "components/message-content.css";
  it("draws a table as one rounded box with lines between rows and a tinted header", () => {
    const table = rule(sheet, ".message-content table");
    expect(decl(table, "border-collapse")).toBe("separate");
    expect(decl(table, "border-spacing")).toBe("0");
    expect(decl(table, "border-radius")).toBe("var(--herta-radius-sm)");
    expect(decl(table, "overflow")).toBe("hidden");
    const cell = rule(
      sheet,
      ".message-content th,\n.message-content td".replace(/\s+/g, " "),
    );
    expect(decl(cell, "border")).toBe("0");
    expect(decl(cell, "border-top")).toBe("1px solid var(--herta-border)");
    const head = rule(sheet, ".message-content thead th");
    expect(decl(head, "border-top")).toBe("0");
    expect(decl(head, "background")).toBe("var(--herta-elevated)");
    // The header row is always rendered, so the first body row keeps its line.
    expect(read("components/MessageContent.tsx")).toMatch(/<table>\s*<thead>/);
  });

  it("gives a code block a header line and its radius from the scale", () => {
    expect(decl(rule(sheet, ".message-code"), "border-radius")).toBe(
      "var(--herta-radius-sm)",
    );
    const bar = rule(
      "styles/messages.css",
      ":root[data-theme] .message-code > .message-code__toolbar",
    );
    expect(decl(bar, "border-bottom")).toBe("1px solid var(--herta-border)");
    expect(read("components/MessageContent.tsx")).toMatch(
      /className="message-code"[\s\S]{0,160}<div className="message-code__toolbar">/,
    );
  });

  it("sets inline code a step smaller and the quote bar in the accent", () => {
    expect(
      decl(rule(sheet, ".message-content__body :not(pre) > code"), "font-size"),
    ).toBe("0.9em");
    expect(
      decl(rule(sheet, ".message-content__body blockquote"), "border-left"),
    ).toBe(
      "3px solid color-mix(in srgb, var(--herta-accent) 45%, transparent)",
    );
  });
});

describe("the page's own surfaces (R196)", () => {
  it("lets the light theme's user bubble stand off the white page", () => {
    const body = rule(
      "styles/messages.css",
      ':root[data-theme="light"] :is(.herta-transcript > article.herta-user, .herta-chat-message.is-user)',
    );
    expect(decl(body, "background")).toBe("var(--herta-elevated)");
  });

  it("rings the composer in the accent on focus, and keeps the light lift under the ring", () => {
    const sheet = "styles/conversation.css";
    const box = ":is(.herta-composer-box, .herta-chat-composer)";
    const lift = decl(
      rule(sheet, `:root[data-theme="light"] ${box}`),
      "box-shadow",
    )!;
    expect(lift).toBeTruthy();
    const focus = rule(sheet, `:root[data-theme] ${box}:focus-within`);
    expect(decl(focus, "border-color")).toMatch(/var\(--herta-accent\)/);
    const ring = decl(focus, "box-shadow")!;
    expect(ring).toMatch(
      /^0 0 0 3px color-mix\(in srgb, var\(--herta-accent\)/,
    );
    expect(
      decl(
        rule(sheet, `:root[data-theme="light"] ${box}:focus-within`),
        "box-shadow",
      ),
    ).toBe(`${ring}, ${lift}`);
  });

  it("keeps the notes above the chat box quiet, and leaves the picture notice its own colour", () => {
    const sheet = "styles/conversation.css";
    const note =
      ":root[data-theme] .herta-chat-conversation > footer > p:not(.herta-chat-image-notice)";
    expect(decl(rule(sheet, note), "color")).toBe("var(--herta-secondary)");
    expect(
      decl(
        rule(
          sheet,
          ':root[data-theme] .herta-chat-conversation > footer > p[role="alert"]:not(.herta-chat-image-notice)',
        ),
        "color",
      ),
    ).toBe("var(--herta-error)");
    expect(decl(rule(sheet, `${note} > button`), "min-height")).toBe("28px");
    expect(
      decl(
        rule(
          "styles/composer.css",
          ":root .herta-shell .herta-chat-image-notice",
        ),
        "color",
      ),
    ).toBe("var(--herta-warning)");
  });
});

describe("the top bar's mark (R196)", () => {
  it("is the settings rose in gold, and the spark again when 背景装饰 is off", () => {
    const scope =
      ':root[data-theme]:not([data-art-backdrop="off"]) .herta-topbar > .herta-star';
    const mark = rule("styles/art.css", `${scope}::before`);
    expect(decl(mark, "content")).toBe('""');
    expect(decl(mark, "background")).toBe("var(--herta-gold)");
    expect(decl(mark, "mask")).toMatch(
      /^url\("\.\.\/assets\/herta-sigil\.svg"\)/,
    );
    expect(
      decl(rule("styles/art.css", `${scope} > .herta-icon`), "display"),
    ).toBe("none");
    // Nothing else hides the spark, so it returns with the switch.
    const hides = rules(read("styles/art.css")).filter(
      (r) =>
        r.selector.includes(".herta-star") &&
        decl(r.body, "display") === "none",
    );
    expect(hides.map((r) => r.selector)).toEqual([`${scope} > .herta-icon`]);
    expect(read("components/RoundThreeWorkbench.tsx")).toMatch(
      /<header className="herta-topbar">\s*<span className="herta-star" aria-hidden="true">\s*<Icon name="spark" \/>/,
    );
  });
});
