import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  formatFullTime,
  formatMessageTime,
  MessageTime,
} from "./MessageTime.js";

const at = (iso: string): number => Date.parse(iso);

// R159 user choice: relative while fresh, then the 24-hour clock.
describe("formatMessageTime (R160)", () => {
  const now = at("2026-11-05T12:20:00Z");
  const label = (iso: string): string => formatMessageTime(at(iso), now, "UTC");

  it("reads 刚刚 under a minute, including a clock slightly ahead", () => {
    expect(label("2026-11-05T12:20:00Z")).toBe("刚刚");
    expect(label("2026-11-05T12:19:01Z")).toBe("刚刚");
    expect(label("2026-11-05T12:20:50Z")).toBe("刚刚");
  });

  it("counts minutes up to 59, then shows today's 24-hour time", () => {
    expect(label("2026-11-05T12:19:00Z")).toBe("1 分钟前");
    expect(label("2026-11-05T11:21:00Z")).toBe("59 分钟前");
    expect(label("2026-11-05T11:20:00Z")).toBe("11:20");
    expect(label("2026-11-05T00:05:00Z")).toBe("00:05");
  });

  it("names yesterday, then the date, and the year only when it differs", () => {
    expect(label("2026-11-04T23:59:00Z")).toBe("昨天 23:59");
    expect(label("2026-11-04T00:00:00Z")).toBe("昨天 00:00");
    expect(label("2026-11-03T15:20:00Z")).toBe("11月3日 15:20");
    expect(label("2026-01-01T08:00:00Z")).toBe("1月1日 08:00");
    expect(label("2025-11-03T15:20:00Z")).toBe("2025年11月3日 15:20");
  });

  it("dates a stamp well ahead of the clock instead of calling it fresh", () => {
    expect(label("2026-11-06T09:00:00Z")).toBe("11月6日 09:00");
  });

  it("finds yesterday by calendar day across a daylight-saving change", () => {
    // New York lost an hour on 2026-03-08; 23h20m earlier is still yesterday.
    const ny = at("2026-03-09T04:30:00Z"); // 00:30 EDT
    expect(
      formatMessageTime(at("2026-03-08T05:10:00Z"), ny, "America/New_York"),
    ).toBe("昨天 00:10");
  });

  it("spells the full local time for the hint and screen readers", () => {
    expect(formatFullTime(at("2026-11-05T12:20:31Z"), "UTC")).toBe(
      "2026年11月5日星期四 12:20:31",
    );
  });
});

describe("MessageTime (R160)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("renders a dated <time> whose label follows the shared clock", () => {
    vi.useFakeTimers();
    vi.setSystemTime(at("2026-11-05T12:20:00Z"));
    const iso = "2026-11-05T12:19:40Z";
    const { container } = render(<MessageTime at={iso} />);
    const time = container.querySelector("time");
    expect(time).toHaveAttribute("datetime", new Date(iso).toISOString());
    const shown = time?.querySelector('[aria-hidden="true"]');
    expect(shown).toHaveTextContent(/^刚刚$/);
    expect(time?.querySelector(".herta-sr-only")?.textContent).toBe(
      formatFullTime(at(iso)),
    );
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(shown).toHaveTextContent(/^1 分钟前$/);
  });

  it("shows nothing for a legacy message without a saved time", () => {
    const { container, rerender } = render(<MessageTime />);
    expect(container.firstChild).toBeNull();
    rerender(<MessageTime at="not a date" />);
    expect(container.firstChild).toBeNull();
  });
});
