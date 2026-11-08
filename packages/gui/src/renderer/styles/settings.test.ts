import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/** R164 guards: the Settings rows, the "?" bubble, the shortcuts table, the
 *  select color-scheme and the retired 工作区 page's sentence. */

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
/** Every stylesheet under the renderer, at any depth. */
function allSheets(): { name: string; text: string }[] {
  const out: { name: string; text: string }[] = [];
  const walk = (dir: string): void => {
    for (const f of readdirSync(dir)) {
      const p = join(dir, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (f.endsWith(".css")) {
        const name = relative(root(), p).replace(/\\/g, "/");
        out.push({ name, text: read(name) });
      }
    }
  };
  walk(root());
  return out;
}
/** Selectors Level 4 specificity [ids, classes, types] for the simple forms
 *  these rules use (no :is/:not arguments needed here). */
function specificity(selector: string): [number, number, number] {
  const s = selector.replace(/::[\w-]+/g, " ");
  const ids = (s.match(/#[\w-]+/g) ?? []).length;
  const classes = (s.match(/\.[\w-]+|\[[^\]]+\]|:(?!not\b)[\w-]+/g) ?? [])
    .length;
  const types = (
    s.replace(/\[[^\]]+\]/g, " ").match(/(^|[\s>+~])[a-z][\w-]*/gi) ?? []
  ).length;
  return [ids, classes, types];
}
const beats = (
  a: [number, number, number],
  b: [number, number, number],
): boolean =>
  a[0] !== b[0] ? a[0] > b[0] : a[1] !== b[1] ? a[1] > b[1] : a[2] > b[2];
const settings = () => rules(read("styles/settings.css"));
const find = (selector: string) =>
  settings().find((r) => r.selector === selector);

describe("Settings pages (R164)", () => {
  it("lets a select inherit the theme's color-scheme: dark is declared only for the dark theme", () => {
    const offenders: string[] = [];
    for (const { name, text } of allSheets())
      for (const r of rules(text)) {
        const scheme = decl(r.body, "color-scheme");
        if (scheme === undefined) continue;
        const scoped = r.selector
          .split(",")
          .every((s) => s.includes(`[data-theme="${scheme}"]`));
        if (!scoped)
          offenders.push(`${name}: ${r.selector} { color-scheme: ${scheme} }`);
      }
    expect(offenders).toEqual([]);
  });

  it("uses the theme's accent for the switches and focus rings, in Settings and outside (R164, R165)", () => {
    const tokens = rules(read("styles/tokens.css"));
    const leds = tokens.filter((r) => /--banzhuan-led\s*:/.test(r.body));
    expect(leds.map((r) => r.selector)).toEqual([":root"]);
    expect(decl(leds[0]!.body, "--banzhuan-led")).toBe("var(--herta-accent)");
    expect(find(".settings-card")?.body ?? "").not.toMatch(/--banzhuan-led/);
  });

  it("keeps a closed bubble hidden: no rule gives it a display without [hidden] winning", () => {
    expect(
      decl(
        find(".settings-card .settings-hint-bubble[hidden]")?.body ?? "",
        "display",
      ),
    ).toBe("none");
    const shown = settings().filter(
      (r) =>
        r.selector.includes(".settings-hint-bubble") &&
        !r.selector.includes("[hidden]") &&
        decl(r.body, "display") !== undefined,
    );
    expect(shown).toEqual([]);
    const bubble = find(".settings-card .settings-hint-bubble");
    expect(decl(bubble?.body ?? "", "position")).toBe("absolute");
    expect(decl(bubble?.body ?? "", "white-space")).toBe("normal");
  });

  it("keeps the '?' a 20px borderless icon button over the shell's generic 36px button (R45)", () => {
    const hint = find(".settings-card .settings-hint");
    expect(hint).toBeDefined();
    expect(
      beats(
        specificity(".settings-card .settings-hint"),
        specificity(".herta-shell button"),
      ),
    ).toBe(true);
    for (const [prop, value] of [
      ["min-height", "20px"],
      ["height", "20px"],
      ["border", "0"],
      ["padding", "0"],
      ["background", "transparent"],
    ] as const)
      expect(decl(hint?.body ?? "", prop)).toBe(value);
    // The speech page styles every button of its form; the "?" is left out.
    expect(read("components/Settings/chat-speech-settings.css")).toContain(
      ".chat-speech-settings button:not(.settings-toggle):not(.settings-hint) {",
    );
  });

  it("draws rows as one card and the shortcuts as a bordered two-column table", () => {
    const row = find(".settings-card .settings-row");
    expect(decl(row?.body ?? "", "align-items")).toBe("center");
    // Adjacent rows fuse into one card. The first R164 build rounded every
    // row: its radius tied the old layer's fusing rules and came later.
    const lower = find(".settings-card .settings-row + .settings-row");
    const upper = find(".settings-card .settings-row:has(+ .settings-row)");
    for (const [rule, props] of [
      [
        lower,
        [
          "border-top",
          "border-top-left-radius",
          "border-top-right-radius",
          "margin-top",
        ],
      ],
      [upper, ["border-bottom-left-radius", "border-bottom-right-radius"]],
    ] as const)
      for (const prop of props) expect(decl(rule?.body ?? "", prop)).toBe("0");
    expect(decl(lower?.body ?? "", "box-shadow")).toBe(
      "inset 0 1px 0 var(--herta-border)",
    );
    for (const fused of [
      ".settings-card .settings-row + .settings-row",
      ".settings-card .settings-row:has(+ .settings-row)",
    ])
      expect(
        beats(specificity(fused), specificity(".settings-card .settings-row")),
      ).toBe(true);
    expect(
      decl(find(".settings-card .settings-keys")?.body ?? "", "border"),
    ).toBe("1px solid var(--herta-border)");
    expect(
      decl(
        find(".settings-card .settings-keys kbd")?.body ?? "",
        "font-family",
      ),
    ).toBe("var(--herta-mono)");
  });

  it("is loaded by the Settings modal", () => {
    expect(read("components/Settings/SettingsModal.tsx")).toContain(
      'import "../../styles/settings.css";',
    );
  });

  it("moves the retired 工作区 page's permission sentence to the permission popover, not away", () => {
    const modal = read("components/Settings/SettingsModal.tsx");
    expect(modal).not.toMatch(/key: "workspace"/);
    const workbench = read("components/RoundThreeWorkbench.tsx");
    expect(workbench).toContain('<small className="herta-permission-note">');
    expect(workbench).toContain(
      "打开项目不会授予执行权限；写入与执行按权限档位处理，需要审批时逐项询问。",
    );
    const note = rules(read("styles/composer.css")).find((r) =>
      r.selector.endsWith(".herta-permission-note"),
    );
    expect(decl(note?.body ?? "", "display")).toBe("block");
  });
});

describe("the plugin page (R166)", () => {
  it("wraps a plugin row so its fold and confirmations take a line of their own", () => {
    const row = find(".settings-card .plugin-row");
    expect(decl(row?.body ?? "", "flex-wrap")).toBe("wrap");
    const wide = find(
      ".settings-card .plugin-row > :not(.settings-row-text, .settings-row-control)",
    );
    expect(decl(wide?.body ?? "", "flex")).toBe("1 1 100%");
    // The name and description take what the switch leaves, so a long
    // description wraps beside the switch instead of pushing it down.
    expect(
      decl(
        find(".settings-card .plugin-row > .settings-row-text")?.body ?? "",
        "flex",
      ),
    ).toBe("1 1 0");
  });

  it("reads a plugin's name like every other row title, over the old bold h4 rule", () => {
    const title = ".settings-card .plugin-row h4.settings-row-title";
    expect(decl(find(title)?.body ?? "", "font-weight")).toBe("400");
    // executable-plugins.css: .executable-plugin-settings :is(h4, h5) is
    // [0, 1, 1] (:is takes its most specific argument).
    expect(beats(specificity(title), [0, 1, 1])).toBe(true);
    // 插件联网's fold label reads as a row title too. The first R166 build
    // tied cards.css's fold label, which loaded later and kept it bold.
    const network =
      ".settings-card .plugin-row.plugin-network-settings .herta-fold-label";
    expect(decl(find(network)?.body ?? "", "font-weight")).toBe("400");
    expect(
      beats(
        specificity(network),
        specificity(":root[data-theme] .herta-fold-label"),
      ),
    ).toBe(true);
  });

  it("draws previews and confirmations as one inset box, and drops the old dividers and cards", () => {
    const panel = find(
      ".settings-card :is(.plugin-panel, .executable-plugin-preview, .executable-plugin-confirm)",
    );
    expect(decl(panel?.body ?? "", "border")).toBe(
      "1px solid var(--herta-border)",
    );
    const executable = rules(read("styles/executable-plugins.css"));
    const prompt = rules(read("styles/prompt-plugins.css"));
    const gone = [...executable, ...prompt].filter((r) =>
      /\.executable-plugin-row|\.plugin-storage-summary|\.prompt-plugin-card|h4 > \.executable-plugin-meta|\.prompt-plugin-settings > h3/.test(
        r.selector,
      ),
    );
    expect(gone.map((r) => r.selector)).toEqual([]);
    const dividers = executable.filter(
      (r) =>
        /^\.(executable-plugin-settings|plugin-network-settings|plugin-maintenance)$/.test(
          r.selector,
        ) &&
        (decl(r.body, "border-top") ?? decl(r.body, "margin")) !== undefined,
    );
    expect(dividers.map((r) => r.selector)).toEqual([]);
  });
});
