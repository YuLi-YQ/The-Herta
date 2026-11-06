import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SettingRow } from "./SettingRow.js";

describe("SettingRow (R164)", () => {
  it("leaves out the description line when there is none", () => {
    const { container } = render(
      <SettingRow title="界面主题" control={<span>x</span>} />,
    );
    expect(container.querySelector(".settings-row-desc")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("labels its control with the title when given the control's id", () => {
    render(
      <SettingRow
        title="音效"
        controlId="effect"
        control={
          <select id="effect">
            <option>原声</option>
          </select>
        }
      />,
    );
    expect(screen.getByRole("combobox", { name: "音效" })).toBeInTheDocument();
  });

  it("puts the long explanation behind a named '?' that describes itself", () => {
    render(
      <SettingRow
        title="系统通知"
        hint="窗口不在前台时会发出通知。"
        control={<span />}
      />,
    );
    const hint = screen.getByRole("button", { name: "说明：系统通知" });
    expect(hint).toHaveAccessibleDescription("窗口不在前台时会发出通知。");
    expect(hint).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("tooltip", { hidden: true })).not.toBeVisible();
  });

  it("opens on hover and on focus, and closes when either ends", () => {
    render(<SettingRow title="系统通知" hint="说明文字" control={<span />} />);
    const hint = screen.getByRole("button", { name: "说明：系统通知" });
    const wrap = hint.parentElement as HTMLElement;
    fireEvent.pointerEnter(wrap);
    expect(hint).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("tooltip")).toBeVisible();
    fireEvent.pointerLeave(wrap);
    expect(hint).toHaveAttribute("aria-expanded", "false");
    fireEvent.focus(hint);
    expect(screen.getByRole("tooltip")).toBeVisible();
    fireEvent.blur(hint);
    expect(screen.getByRole("tooltip", { hidden: true })).not.toBeVisible();
  });

  it("closes on Escape without letting the key reach Settings", () => {
    const settingsEscape = vi.fn();
    document.addEventListener("keydown", settingsEscape);
    render(<SettingRow title="系统通知" hint="说明文字" control={<span />} />);
    const hint = screen.getByRole("button", { name: "说明：系统通知" });
    fireEvent.focus(hint);
    fireEvent.keyDown(hint, { key: "Escape" });
    expect(hint).toHaveAttribute("aria-expanded", "false");
    expect(settingsEscape).not.toHaveBeenCalled();
    // Closed, Escape is Settings' again.
    fireEvent.keyDown(hint, { key: "Escape" });
    expect(settingsEscape).toHaveBeenCalledOnce();
    document.removeEventListener("keydown", settingsEscape);
  });
});
