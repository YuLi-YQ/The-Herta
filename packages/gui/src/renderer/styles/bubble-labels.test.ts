import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/** A stylesheet read off disk, comments removed (cwd-relative; see app-frame-clip.test.ts for why). */
function css(name: string): string {
  const rel = `src/renderer/styles/${name}`;
  for (const base of [".", "packages/gui"]) {
    const p = resolve(process.cwd(), base, rel);
    if (existsSync(p))
      return readFileSync(p, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  }
  throw new Error(`${name} not found from cwd`);
}
/** The declarations of the first rule whose selector is exactly `selector`. */
function rule(sheet: string, selector: string): string {
  const at = sheet.indexOf(`${selector} {`);
  if (at < 0) return "";
  return sheet.slice(at, sheet.indexOf("}", at));
}

// The user's bubble shows no 你 in either surface; its side says who wrote
// it. The label stays readable to screen readers in both (R73). Since R160
// Herta's replies drop the visible 黑塔 too; a workbench system row keeps its
// label (差分协处理器 and the like carry meaning). One rule in messages.css.
describe("message name labels (R73, R160)", () => {
  const NAMES =
    ':root[data-appearance="observatory"] :is(.herta-transcript > article:is(.herta-user, .herta-reply), .herta-chat-message) > strong';

  it("hides 你 and 黑塔 from sight only, in both conversation hosts", () => {
    const sheet = css("messages.css");
    const at = sheet.indexOf(`${NAMES},`);
    expect(at, "name rule").toBeGreaterThanOrEqual(0);
    const body = sheet.slice(sheet.indexOf("{", at), sheet.indexOf("}", at));
    expect(body).toContain("clip-path: inset(50%)");
    expect(body).not.toMatch(/display:\s*none|visibility:\s*hidden/);
    // System rows are not in the hidden set.
    expect(NAMES).not.toContain("herta-system");
  });

  it("leaves no older copy of the name rules in the layers it replaced", () => {
    expect(css("herta-chat.css")).not.toContain(
      ".herta-chat-message.is-user > strong",
    );
    expect(css("round-ten.css")).not.toContain("article.herta-user > strong");
    expect(css("conversation.css")).not.toMatch(/> strong\s*\{/);
  });

  it("shares the user's bubble treatment across both conversation hosts", () => {
    const body = rule(
      css("messages.css"),
      ':root[data-appearance="observatory"] :is(.herta-transcript > article.herta-user, .herta-chat-message.is-user)',
    );
    expect(body).toContain(
      "border-radius: 16px 16px 4px 16px",
    );
    expect(body).toContain("background: var(--herta-panel)");
  });
});
