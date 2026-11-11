/**
 * Where a reply may be cut into pieces for speech (R172). Offsets are UTF-16
 * positions in the message's own Markdown, so every spoken unit also says which
 * span of the shown text it covers; the reader's view follows those spans
 * rather than a share of the whole reply, and code blocks no longer skew it.
 *
 * A piece is one Markdown block: text up to a blank line, or a whole fenced
 * block. Block ends are already unit ends for the speech segmenter (a newline
 * closes a unit), so reading block by block says the same sentences as reading
 * the finished reply in one pass. While a reply is still arriving and nothing
 * is waiting to be played (`eager`), a piece may also end after a finished
 * sentence, so the first words can be spoken before the paragraph is complete.
 */
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const CLOSERS = new Set(["”", "’", "」", "』", "）", ")", "]", "］", "》", '"', "'", "*", "_", "~"]);
/** Whether the text from `from` (0 or an earlier cut) begins inside a fenced block: all of it is shown, none spoken. */
export function startsInFence(raw: string, from: number): boolean {
  if (from > 0 && raw[from - 1] !== "\n") return false;
  const rest = raw.slice(from).replace(/^(?:[ \t]*\n)+/, "");
  return FENCE_OPEN.test(rest);
}
/** A sentence cut never leaves a piece shorter than this; short openers wait for what follows. */
export const MIN_SENTENCE_PIECE = 10;

/**
 * The end of the next piece that starts at `from`, or null when more text is
 * needed first. `from` is 0 or an earlier result. With `finished`, the rest of
 * the text is always returned in the end.
 */
export function nextSpeechCut(raw: string, from: number, finished: boolean, eager: boolean): number | null {
  const n = raw.length;
  if (from >= n) return null;
  let line = from, lineStart = from === 0 || raw[from - 1] === "\n";
  let fence: string | null = null, content = false, sentence = -1, inlineTicks = 0;
  while (line < n) {
    const newline = raw.indexOf("\n", line), whole = newline >= 0;
    const end = whole ? newline : n, next = whole ? newline + 1 : n, text = raw.slice(line, end);
    if (fence !== null) {
      const close = whole || finished ? FENCE_CLOSE.exec(text) : null;
      if (close && close[1]![0] === fence[0] && close[1]!.length >= fence.length) return next;
    } else if (lineStart && FENCE_OPEN.test(text)) {
      // Prose in front of a fence is its own piece; the fence then starts one.
      if (content) return line;
      fence = FENCE_OPEN.exec(text)![1]!;
    } else if (text.trim() === "") {
      if (whole && content) {
        let after = next;
        for (;;) {
          const stop = raw.indexOf("\n", after);
          if (stop < 0 || raw.slice(after, stop).trim() !== "") break;
          after = stop + 1;
        }
        // The first character after the blank lines decides: an indented line
        // continues a list item and must stay with it.
        if (after < n && raw.slice(after).trim() !== "") {
          if (raw[after] !== " " && raw[after] !== "\t") return after;
        } else if (!finished) break;
      }
    } else {
      content = true;
      // A cut in indented code would remove its indentation from the remaining
      // piece, allowing the next piece to be parsed (and spoken) as prose.
      if (eager && !text.trimStart().startsWith("|") && !/^(?: {4}|\t)/.test(text)) {
        for (let at = line; at < end; at++) {
          const ch = raw[at]!;
          if (ch === "`") {
            let after = at + 1;
            while (after < end && raw[after] === "`") after++;
            const count = after - at;
            let slashes = 0;
            for (let before = at - 1; before >= line && raw[before] === "\\"; before--) slashes++;
            // Markdown spans close with the same run length, even over a soft
            // newline. Backslash escapes only apply outside a code span.
            if (inlineTicks === count) inlineTicks = 0;
            else if (!inlineTicks && slashes % 2 === 0) inlineTicks = count;
            at = after - 1;
            continue;
          }
          if (inlineTicks) continue;
          const cjk = ch === "。" || ch === "！" || ch === "？";
          if (!cjk && ch !== "." && ch !== "!" && ch !== "?") continue;
          // `2.` at the start of a line is a list number, not a sentence.
          if (ch === "." && /^\s*\d+$/.test(raw.slice(line, at))) continue;
          let stop = at + 1;
          while (stop < n && CLOSERS.has(raw[stop]!)) stop++;
          // What follows must be known: a closer or the rest of `3.5` may still arrive.
          if (stop >= n) break;
          if (!cjk && !/\s/.test(raw[stop]!)) continue;
          while (stop < n && (raw[stop] === " " || raw[stop] === "\t")) stop++;
          if (raw.slice(from, stop).trim().length >= MIN_SENTENCE_PIECE) sentence = stop;
        }
      }
    }
    line = next; lineStart = true;
  }
  if (finished) return n;
  return sentence > from ? sentence : null;
}
