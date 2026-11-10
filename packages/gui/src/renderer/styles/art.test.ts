import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/** R169: the art surfaces (the workbench welcome and the empty chat). */
function gui(): string {
  for (const base of [".", "packages/gui"]) {
    const p = resolve(process.cwd(), base, "src/renderer");
    if (existsSync(p)) return resolve(process.cwd(), base);
  }
  throw new Error("packages/gui not found from cwd");
}
const read = (name: string): string =>
  readFileSync(resolve(gui(), "src/renderer", name), "utf8").replace(
    /\r\n/g,
    "\n",
  );
const CSS = read("styles/art.css").replace(/\/\*[\s\S]*?\*\//g, "");
/** Bodies of every rule whose selector list is exactly `selector`. */
function bodies(css: string, selector: string): string[] {
  const out: string[] = [];
  for (const m of css.matchAll(/([^{}@]+)\{([^{}]*)\}/g))
    if (m[1]!.trim().replace(/\s+/g, " ") === selector) out.push(m[2]!);
  return out;
}
/** The text inside the first `@media <query> { ... }` block. */
function media(query: string): string {
  const start = CSS.indexOf(`@media ${query} {`);
  expect(start, query).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = CSS.indexOf("{", start); i < CSS.length; i++) {
    if (CSS[i] === "{") depth++;
    else if (CSS[i] === "}" && --depth === 0)
      return CSS.slice(CSS.indexOf("{", start) + 1, i);
  }
  throw new Error(`unclosed @media ${query}`);
}
const P = ":root[data-theme]";
const BOTH = ":is(.herta-welcome-art, .herta-chat-empty-art)";

describe("the art is decoration", () => {
  it("takes no pointer input and no selection", () => {
    const [body] = bodies(CSS, `${P} ${BOTH}`);
    expect(body).toContain("pointer-events: none");
    expect(body).toContain("user-select: none");
  });

  it("is hidden from assistive technology where it is drawn", () => {
    for (const [file, wrapper] of [
      ["components/RoundThreeWorkbench.tsx", "herta-welcome-art"],
      ["components/HertaChat.tsx", "herta-chat-empty-art"],
    ] as const) {
      const source = read(file);
      const at = source.indexOf(`className="${wrapper}"`);
      expect(at, wrapper).toBeGreaterThan(-1);
      const tag = source.slice(at, source.indexOf("</div>", at));
      expect(tag, wrapper).toContain('aria-hidden="true"');
      expect(tag, wrapper).toContain('alt=""');
      expect(tag, wrapper).toContain("draggable={false}");
    }
  });

  it("moves only behind the motion switches: the sheet itself has no animation or transition", () => {
    expect(CSS).not.toMatch(/\b(animation|transition)\b/);
  });

  it("paints the chart with the theme's gold and sets no colour of its own", () => {
    const [chart] = bodies(CSS, `${P} ${BOTH}::after`);
    expect(chart).toContain("background: var(--herta-gold)");
    expect(chart).toMatch(
      /mask:\s*url\("\.\.\/assets\/herta-astral-chart\.webp"\)/,
    );
    // #000 is a mask stop, not a colour on screen.
    expect(CSS.replace(/#000\b/g, "")).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
  });

  it("gives each theme its own sky", () => {
    const sky = (theme: string) =>
      bodies(CSS, `:root[data-theme="${theme}"] ${BOTH}::before`).join("");
    expect(sky("dark")).toContain("herta-astral-night.webp");
    expect(sky("light")).toContain("herta-astral-mist.webp");
  });
});

describe("the art never costs the words their room", () => {
  it("drops the workbench figure in a narrow or short window", () => {
    const small = media("(max-width: 1100px), (max-height: 720px)");
    expect(bodies(small, `${P} .herta-welcome-art`).join("")).toContain(
      "display: none",
    );
    expect(bodies(small, `${P} .herta-welcome-illustrated`).join("")).toContain(
      "grid-template-columns: minmax(0, 1fr)",
    );
  });

  it("shows the chat figure only in a window that can hold it, and swaps it for the star", () => {
    expect(bodies(CSS, `${P} .herta-chat-empty-art`).join("")).toContain(
      "display: none",
    );
    const roomy = media("(min-width: 641px) and (min-height: 721px)");
    expect(bodies(roomy, `${P} .herta-chat-empty-art`).join("")).toContain(
      "display: block",
    );
    expect(
      bodies(roomy, `${P} .herta-chat-empty-art + span`).join(""),
    ).toContain("display: none");
  });

  it("keeps a backdrop wider than its figure from scrolling the page sideways", () => {
    for (const holder of [
      `${P} .herta-content:has(> .herta-welcome-illustrated)`,
      `${P} .herta-chat-messages:has(> .herta-chat-empty)`,
    ]) {
      const [body] = bodies(CSS, holder);
      expect(body, holder).toContain("overflow-x: hidden");
      // `safe` keeps a block taller than the room reachable by scrolling.
      expect(body, holder).toContain("align-content: safe center");
    }
  });
});

describe("every picture the renderer ships is on the asset list", () => {
  it("lists each file under assets/ with its size and hash", () => {
    const manifest = readFileSync(
      resolve(gui(), "../../assets/ASSET_MANIFEST.md"),
      "utf8",
    );
    const dir = resolve(gui(), "src/renderer/assets");
    const pictures = readdirSync(dir).filter((f) =>
      /\.(png|jpe?g|webp|gif|svg)$/i.test(f),
    );
    expect(pictures.sort()).toEqual([
      "great-herta-parlor-v1.png",
      "great-herta-welcome-v1.png",
      "herta-astral-chart.webp",
      "herta-astral-mist.webp",
      "herta-astral-night.webp",
    ]);
    for (const name of pictures) {
      const bytes = readFileSync(resolve(dir, name));
      const row = manifest
        .split("\n")
        .find((line) =>
          line.includes(`packages/gui/src/renderer/assets/${name}]`),
        );
      expect(row, name).toBeDefined();
      expect(row, name).toContain(`| ${bytes.length} |`);
      expect(row, name).toContain(
        createHash("sha256").update(bytes).digest("hex"),
      );
    }
  });
});
