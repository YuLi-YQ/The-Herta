import { describe, expect, it } from "vitest";
import {
  hasLanguage,
  highlightToHtml,
  MAX_HIGHLIGHT_CHARS,
  REGISTERED_LANGUAGE_IDS,
} from "./highlight.js";

// R165: the file viewer's extension map (viewer-kind.ts) is gone with the
// viewer; this is the list it named, plus markdown, so the registry cannot
// shrink or grow unnoticed.
const LANGUAGE_IDS = [
  "bash",
  "c",
  "cpp",
  "csharp",
  "css",
  "dart",
  "diff",
  "dockerfile",
  "elixir",
  "go",
  "graphql",
  "ini",
  "java",
  "javascript",
  "json",
  "kotlin",
  "less",
  "lua",
  "makefile",
  "markdown",
  "perl",
  "php",
  "powershell",
  "python",
  "r",
  "ruby",
  "rust",
  "scala",
  "scss",
  "sql",
  "swift",
  "typescript",
  "xml",
  "yaml",
];

describe("viewer highlighter (ADR 0054 §4)", () => {
  it("registers exactly the code-block languages, plus markdown for the source view", () => {
    expect(REGISTERED_LANGUAGE_IDS).toEqual(LANGUAGE_IDS);
  });

  it("knows the common fence aliases through highlight.js's own alias table", () => {
    for (const alias of ["ts", "js", "py", "sh", "yml", "html", "zsh"])
      expect(hasLanguage(alias), alias).toBe(true);
    expect(hasLanguage("no-such-language")).toBe(false);
  });

  it("tokenizes into hljs spans and escapes the source", () => {
    const html = highlightToHtml('const a = "<b>";', "typescript");
    expect(html).toContain('class="hljs-keyword"');
    expect(html).toContain("&lt;b&gt;");
    expect(html).not.toContain("<b>");
  });

  it("answers null for an unknown language or an oversize file (plain text path)", () => {
    expect(highlightToHtml("x", "no-such-language")).toBeNull();
    expect(
      highlightToHtml("x".repeat(MAX_HIGHLIGHT_CHARS + 1), "json"),
    ).toBeNull();
  });
});
