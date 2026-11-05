import { useSyncExternalStore } from "react";
import { getNowMs, subscribeNow } from "../lib/now-tick.js";
import { Tooltip } from "./Tooltip/Tooltip.js";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/** One formatter per shape and zone: Intl constructors are costly, and every
 *  shared-clock tick re-derives each mounted label. */
const formats = new Map<string, Intl.DateTimeFormat>();
function formatter(
  key: string,
  options: Intl.DateTimeFormatOptions,
  timeZone: string | undefined,
): Intl.DateTimeFormat {
  const id = `${key}|${timeZone ?? ""}`;
  let format = formats.get(id);
  if (format === undefined) {
    format = new Intl.DateTimeFormat("zh-CN", { ...options, timeZone });
    formats.set(id, format);
  }
  return format;
}

/** YYYY-MM-DD in `timeZone`: en-CA orders the parts, so equal keys are the
 *  same calendar day. */
function dayKey(ms: number, timeZone?: string): string {
  const id = `day|${timeZone ?? ""}`;
  let format = formats.get(id);
  if (format === undefined) {
    format = new Intl.DateTimeFormat("en-CA", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      timeZone,
    });
    formats.set(id, format);
  }
  return format.format(ms);
}

/** The calendar day before a YYYY-MM-DD key, by date arithmetic rather than
 *  24 hours back, so a daylight-saving change cannot skip or repeat a day. */
function previousDay(key: string): string {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, (day ?? 1) - 1))
    .toISOString()
    .slice(0, 10);
}

/**
 * A message's time as the user chose it (R159): relative while fresh, then the
 * 24-hour clock with as much date as it needs.
 *   under a minute (or slightly ahead) → 刚刚
 *   1–59 minutes                       → 12 分钟前
 *   earlier today                      → 15:20
 *   yesterday                          → 昨天 15:20
 *   earlier this year                  → 11月3日 15:20
 *   another year                       → 2025年11月3日 15:20
 * `nowMs` and `timeZone` are injected so tests are deterministic.
 */
export function formatMessageTime(
  ms: number,
  nowMs: number,
  timeZone?: string,
): string {
  // Comparisons face one way: the English-text guard reads `>…<` as JSX.
  const delta = nowMs - ms;
  if (Math.abs(delta) < MINUTE_MS) return "刚刚";
  if (0 < delta && delta < HOUR_MS)
    return `${Math.floor(delta / MINUTE_MS)} 分钟前`;
  const clock = formatter(
    "clock",
    { hour: "2-digit", minute: "2-digit", hourCycle: "h23" },
    timeZone,
  ).format(ms);
  const day = dayKey(ms, timeZone);
  const today = dayKey(nowMs, timeZone);
  if (day === today) return clock;
  if (day === previousDay(today)) return `昨天 ${clock}`;
  const sameYear = day.slice(0, 4) === today.slice(0, 4);
  const date = formatter(
    sameYear ? "date" : "date-year",
    // zh-CN spells a long month as 11月 and appends 日; numeric reads 11/3.
    sameYear
      ? { month: "long", day: "numeric" }
      : { year: "numeric", month: "long", day: "numeric" },
    timeZone,
  ).format(ms);
  return `${date} ${clock}`;
}

/** The full local date and time, for the hint and screen readers. */
export function formatFullTime(ms: number, timeZone?: string): string {
  return formatter(
    "full",
    {
      year: "numeric",
      month: "long",
      day: "numeric",
      weekday: "long",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    },
    timeZone,
  ).format(ms);
}

const noClock = (): (() => void) => () => {};

/**
 * Only persisted times are shown; legacy messages without one stay undated.
 * The label follows the shared 30-second clock (lib/now-tick), and a tick
 * re-renders only the labels whose text changed.
 */
export function MessageTime({ at }: { at?: string }) {
  const ms = at ? Date.parse(at) : Number.NaN;
  const valid = Number.isFinite(ms);
  const label = useSyncExternalStore(valid ? subscribeNow : noClock, () =>
    valid ? formatMessageTime(ms, getNowMs()) : "",
  );
  if (!valid) return null;
  const full = formatFullTime(ms);
  // Sighted readers get the short label and the full date on hover; screen
  // readers get the full date in its place, since a hover hint never reaches them.
  return (
    <Tooltip label={full} portal>
      <time
        className="herta-message-time"
        dateTime={new Date(ms).toISOString()}
      >
        <span aria-hidden="true">{label}</span>
        <span className="herta-sr-only">{full}</span>
      </time>
    </Tooltip>
  );
}
