/**
 * Guard: no hardcoded ENGLISH chrome in renderer JSX text nodes.
 *
 * Symmetric to no-hardcoded-cjk.test.ts (audit 2026-07-10 §6): a guard
 * existed for Chinese chrome but not English, and that asymmetry is exactly
 * how un-localized English result rows shipped once. English can't be
 * whole-line-scanned like CJK (identifiers, props, and logic are
 * legitimately English), so the scope here is narrower: LITERAL JSX text
 * nodes — `>Some English<` — in .tsx files, the shape a hardcoded label
 * takes. Text that goes through t() renders as `{t("…")}` and never
 * matches.
 *
 * Scans all .tsx files under src/renderer, excluding i18n/messages/ and
 * *.test.tsx. Allow-listed tokens cover brand/technical strings that are
 * deliberately not localized.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// src/renderer directory (this file lives in src/renderer/i18n/)
const RENDERER_ROOT = join(import.meta.dirname, "..");

const ALLOW_TOKENS = [
  "PersonaCLI/Herta",
  "herta-best-e72",
  "HRT-001",
  "Herta",
  "DeepSeek",
  "window.herta",
  "platform.deepseek.com",
  "platform.minimaxi.com",
  "English",
  // R194: the external speech service names its protocol; "API Key" must precede "API".
  "API Key",
  "OpenAI",
  "/audio/speech",
  "WAV",
  "API",
  "tokens",
  "tok/s",
  "tok",
  "Enter",
  "DNS",
  "HTTP(S)",
  "CONNECT",
  "IP",
  "HTTPS",
  "HTTP",
  "DoH",
  "JSON",
];

const allowedToken = new RegExp(
  `(?<!\\w)(?:${ALLOW_TOKENS.map((token) =>
    token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
  ).join("|")})(?!\\w)`,
  "g",
);

function findEnglishText(file: string, source: string): string[] {
  const tree = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.TSX,
  );
  const violations: string[] = [];
  function visit(node: ts.Node): void {
    if (ts.isJsxText(node)) {
      const firstLine = tree.getLineAndCharacterOfPosition(node.pos).line + 1;
      node.text.split("\n").forEach((line, index) => {
        if (/[A-Za-z]{2,}/.test(line.replace(allowedToken, " "))) {
          violations.push(`${file}:${firstLine + index}: >${line.trim()}<`);
        }
      });
      return;
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return violations;
}

function collectTsxFiles(dir: string): string[] {
  const results: string[] = [];
  const entries = readdirSync(dir, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const name = entry.name;
    if (!/\.tsx$/.test(name)) continue;
    if (/\.test\.tsx$/.test(name)) continue;
    const fullPath = join(entry.parentPath, name);
    if (fullPath.includes(`i18n${sep}messages`)) continue;
    results.push(fullPath);
  }
  return results;
}

describe("no-hardcoded-english", { timeout: 30_000 }, () => {
  it("checks visible text beside expressions and technical names, including multiline text", () => {
    const source = [
      'const picker = <section data-name="English">',
      "  <p>候选 JSON · 网络 HTTP(S) CONNECT</p>",
      "  <p>JSON export failed</p>",
      "  <p>{name} (Retry)</p>",
      "  <p>",
      "    OpenJSON",
      "  </p>",
      "</section>;",
    ].join("\n");
    expect(findEnglishText("label.tsx", source)).toEqual([
      "label.tsx:3: >JSON export failed<",
      "label.tsx:4: >(Retry)<",
      "label.tsx:6: >OpenJSON<",
    ]);
  });

  it("ignores angle brackets in TypeScript expressions, source strings and comments", () => {
    const source = [
      'const fake = ">Sample<"; // >Comment<',
      "const items = new Map<string, Array<number>>();",
      "const result = <p>{left > lower && right < upper ? value : other}</p>;",
    ].join("\n");
    expect(findEnglishText("code.tsx", source)).toEqual([]);
  });

  it("renderer JSX text nodes carry no hardcoded English outside the allow-list", () => {
    const files = collectTsxFiles(RENDERER_ROOT);
    const violations: string[] = [];

    // R2 intentionally ships fixed Chinese chrome in these exact new/revised surfaces.
    // Existing bilingual legacy surfaces retain this guard; catalog migration is deferred.
    const ROUND_TWO_CHINESE_ONLY = new Set([
      "components/RoundTwoWorkbench.tsx",
      "components/RoundThreeWorkbench.tsx",
      "components/RecoveryFacts.tsx",
      "components/EvidenceDetail.tsx",
      "components/Settings/ProviderSettings.tsx",
      "components/Settings/SettingsModal.tsx",
      "components/Settings/WindowSettings.tsx",
    ]);
    for (const filePath of files) {
      if (
        ROUND_TWO_CHINESE_ONLY.has(
          relative(RENDERER_ROOT, filePath).replace(/\\/g, "/"),
        )
      )
        continue;
      const raw = readFileSync(filePath, "utf-8");
      const relPath = relative(RENDERER_ROOT, filePath).replace(/\\/g, "/");
      violations.push(...findEnglishText(relPath, raw));
    }

    expect(violations).toEqual([]);
  });
});
