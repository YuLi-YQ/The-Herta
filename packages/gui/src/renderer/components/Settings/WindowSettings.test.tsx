import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { HertaBridgeProvider } from "../../context/HertaBridgeContext.js";
import { renderWithLocale } from "../../i18n/test-util.js";
import { createMockHertaBridge } from "../../ipc/mock-bridge.js";
import { resetThemeForTest } from "../../lib/theme.js";
import { WindowSettings } from "./WindowSettings.js";

afterEach(() => {
  resetThemeForTest();
  localStorage.removeItem("the-herta.art-figure.v1");
  localStorage.removeItem("the-herta.art-backdrop.v1");
  delete document.documentElement.dataset.artFigure;
  delete document.documentElement.dataset.artBackdrop;
});

function setup(platform?: string) {
  const mock = createMockHertaBridge(
    platform !== undefined ? { platform } : {},
  );
  renderWithLocale(
    <HertaBridgeProvider bridge={mock.bridge}>
      <WindowSettings />
    </HertaBridgeProvider>,
  );
  return mock;
}

describe("WindowSettings appearance row (night-mode slice 2)", () => {
  it("keeps theme and motion controls without the retired interface selector", () => {
    setup();
    expect(screen.queryByLabelText("Appearance")).toBeNull();
    expect(screen.queryByLabelText("界面风格")).toBeNull();
    expect(screen.queryByLabelText("界面版本")).toBeNull();
    expect(screen.queryByText(/经典界面/)).toBeNull();
    expect(screen.getByLabelText("界面主题")).toBeInTheDocument();
    expect(screen.getByLabelText("界面动效")).toBeInTheDocument();
    expect(screen.getByLabelText("Close to tray")).toBeInTheDocument();
  });

  it("on a Mac the row says menu bar, and does not claim that turning it off quits (2026-09-23)", () => {
    setup("darwin");
    expect(screen.getByLabelText("Close to menu bar")).toBeInTheDocument();
    expect(screen.queryByText(/system tray/)).toBeNull();
    expect(screen.getByText(/stays in the Dock until you quit/)).toBeTruthy();
  });

  it("offers persistent light and dark themes while preserving tray persistence", async () => {
    const mock = setup();
    expect(screen.queryByLabelText("Appearance")).toBeNull();
    fireEvent.change(screen.getByLabelText("界面主题"), {target: {value: "light"}});
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe("light"));
    expect(mock.calls.setTheme).toEqual(["light"]);
    fireEvent.click(screen.getByLabelText("Close to tray"));
    expect(mock.calls.setCloseToTray).toHaveLength(1);
  });

  it("is one card of rows: no intro, each switch's sentence behind its '?' (R164)", () => {
    // The mock bridge has no attention settings, so the two attention rows stay out.
    setup();
    const pane = document.body;
    expect(pane.querySelector(".settings-intro, .herta-appearance-choice")).toBeNull();
    expect(Array.from(pane.querySelectorAll(".settings-row-title")).map((t) => t.childNodes[0]?.textContent)).toEqual([
      "界面主题", "界面动效", "人物插画", "背景装饰", "Close to tray",
    ]);
    // The theme and motion selects are named by their row titles.
    expect(screen.getByRole("combobox", { name: "界面主题" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "界面动效" })).toBeInTheDocument();
    // Only motion keeps a visible line: what the system setting does to it.
    expect(Array.from(pane.querySelectorAll(".settings-row-desc")).map((d) => d.textContent)).toEqual([
      "系统开启“减少动态效果”时自动关闭。",
    ]);
    expect(screen.getByRole("button", { name: "说明：Close to tray" })).toHaveAccessibleDescription(/system tray/);
    expect(screen.getAllByRole("button", { name: /^说明：/ }).map((b) => b.getAttribute("aria-label"))).toEqual([
      "说明：人物插画", "说明：背景装饰", "说明：Close to tray",
    ]);
  });

  it("hides the figure and softens or removes the backdrop at once, and keeps the choice (R195)", () => {
    setup();
    const figure = screen.getByRole("combobox", { name: "人物插画" });
    const backdrop = screen.getByRole("combobox", { name: "背景装饰" });
    expect(figure).toHaveValue("show");
    expect(backdrop).toHaveValue("full");
    fireEvent.change(figure, { target: { value: "hide" } });
    expect(document.documentElement.dataset.artFigure).toBe("hide");
    expect(figure).toHaveValue("hide");
    fireEvent.change(backdrop, { target: { value: "soft" } });
    expect(document.documentElement.dataset.artBackdrop).toBe("soft");
    fireEvent.change(backdrop, { target: { value: "off" } });
    expect(localStorage.getItem("the-herta.art-backdrop.v1")).toBe("off");
    expect(localStorage.getItem("the-herta.art-figure.v1")).toBe("hide");
    expect(screen.queryByText("Couldn't save")).toBeNull();
  });

  it("gives the attention switches the same '?' rows when the bridge has them (R164)", () => {
    renderWithLocale(
      <HertaBridgeProvider bridge={createMockHertaBridge({ attentionResult: { notifications: true, keepAwake: false } }).bridge}>
        <WindowSettings />
      </HertaBridgeProvider>,
    );
    expect(Array.from(document.querySelectorAll(".settings-row-title")).map((t) => t.childNodes[0]?.textContent)).toEqual([
      "界面主题", "界面动效", "人物插画", "背景装饰", "Close to tray", "Notifications", "Keep awake during runs",
    ]);
    expect(screen.getAllByRole("button", { name: /^说明：/ }).map((b) => b.getAttribute("aria-label"))).toEqual([
      "说明：人物插画", "说明：背景装饰", "说明：Close to tray", "说明：Notifications", "说明：Keep awake during runs",
    ]);
    expect(document.querySelectorAll(".settings-row-desc")).toHaveLength(1);
  });
});
