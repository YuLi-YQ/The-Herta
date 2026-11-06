import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/** R165 (F12): the style layers after the rebuild. */
const RENDERER = resolve(import.meta.dirname, "..");
const read = (name: string): string =>
  readFileSync(resolve(RENDERER, name), "utf8").replace(/\r\n/g, "\n");
const uncomment = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, "");
function files(dir: string, ext: RegExp): string[] {
  const out: string[] = [];
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) out.push(...files(p, ext));
    else if (ext.test(f)) out.push(relative(RENDERER, p).replace(/\\/g, "/"));
  }
  return out;
}
const SHEETS = files(RENDERER, /\.css$/);
/** Top-level rules (and rules one at-rule deep) as [selector, body]. */
function rules(css: string): { selector: string; body: string }[] {
  const out: { selector: string; body: string }[] = [];
  const text = uncomment(css);
  const re = /([^{}@]+|@[^{}]+)\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/g;
  for (const m of text.matchAll(re)) {
    const head = m[1]!.trim();
    if (head.startsWith("@")) {
      for (const inner of m[2]!.matchAll(/([^{}]+)\{([^{}]*)\}/g))
        out.push({ selector: inner[1]!.trim(), body: inner[2]! });
    } else out.push({ selector: head, body: m[2]! });
  }
  return out;
}

describe("style layers (R165)", () => {
  it("has folded observatory, atelier-baseline and interaction into the sheets that own their rules", () => {
    for (const gone of [
      "styles/observatory.css",
      "styles/atelier-baseline.css",
      "styles/interaction.css",
      "lib/appearance.ts",
    ])
      expect(existsSync(resolve(RENDERER, gone)), gone).toBe(false);
    const main = read("main.tsx");
    const imports = [
      ...main.matchAll(/import "\.\/styles\/([\w-]+\.css)";/g),
    ].map((m) => m[1]);
    expect(imports).toEqual([
      "tokens.css",
      "reference-ux.css",
      "round-two.css",
      "conversation.css",
      "messages.css",
      "display-font.css",
      "motion.css",
    ]);
  });

  it("keeps no trace of the single appearance: no data-appearance in any sheet or source", () => {
    const offenders = [
      ...SHEETS,
      ...files(RENDERER, /\.tsx?$/).filter(
        (f) => !f.endsWith(".test.ts") && !f.endsWith(".test.tsx"),
      ),
    ].filter((f) => read(f).includes("data-appearance"));
    expect(offenders).toEqual([]);
  });

  it("declares root tokens and color-scheme only in tokens.css", () => {
    const ROOT = /^:root(\[data-theme(="(dark|light)")?\])?$/;
    const offenders: string[] = [];
    for (const sheet of SHEETS) {
      if (sheet === "styles/tokens.css") continue;
      for (const r of rules(read(sheet)))
        for (const sel of r.selector.split(","))
          if (
            ROOT.test(sel.trim()) &&
            /(^|;)\s*(--[\w-]+|color-scheme)\s*:/.test(r.body)
          )
            offenders.push(`${sheet}: ${r.selector}`);
    }
    expect(offenders).toEqual([]);
    const tokens = rules(read("styles/tokens.css")).map((r) => r.selector);
    expect(tokens).toContain(":root");
    expect(tokens).toContain(':root[data-theme="dark"]');
    expect(tokens).toContain(':root[data-theme="light"]');
  });

  it("gives every theme its full palette: each colour token the dark theme sets, light sets too", () => {
    const blocks = rules(read("styles/tokens.css"));
    const props = (selector: string) =>
      new Set(
        blocks
          .filter((r) => r.selector === selector)
          .flatMap((r) =>
            [...r.body.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]!),
          ),
      );
    const dark = props(':root[data-theme="dark"]');
    const light = props(':root[data-theme="light"]');
    expect(dark.size).toBeGreaterThan(20);
    expect([...dark].filter((p) => !light.has(p))).toEqual([]);
    expect([...light].filter((p) => !dark.has(p))).toEqual([]);
  });
});
