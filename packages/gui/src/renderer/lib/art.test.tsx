import { act, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  artBackdrop,
  artFigure,
  initializeArt,
  setArtPreference,
  useArtBackdrop,
  useArtFigure,
} from "./art.js";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  delete document.documentElement.dataset.artFigure;
  delete document.documentElement.dataset.artBackdrop;
});

it("starts with the figure shown and the full backdrop, and stamps both on <html>", () => {
  initializeArt();
  expect(artFigure()).toBe("show");
  expect(artBackdrop()).toBe("full");
  expect(document.documentElement.dataset.artFigure).toBe("show");
  expect(document.documentElement.dataset.artBackdrop).toBe("full");
});

it("persists each choice on its own key and applies it at once", () => {
  setArtPreference({ figure: "hide" });
  expect(document.documentElement.dataset.artFigure).toBe("hide");
  expect(document.documentElement.dataset.artBackdrop).toBe("full");
  setArtPreference({ backdrop: "soft" });
  expect(document.documentElement.dataset.artBackdrop).toBe("soft");
  delete document.documentElement.dataset.artFigure;
  initializeArt();
  expect(document.documentElement.dataset.artFigure).toBe("hide");
  setArtPreference({ backdrop: "off" });
  expect(artBackdrop()).toBe("off");
});

it("ignores values it does not know, stored or passed", () => {
  localStorage.setItem("the-herta.art-figure.v1", "maybe");
  localStorage.setItem("the-herta.art-backdrop.v1", "loud");
  expect(artFigure()).toBe("show");
  expect(artBackdrop()).toBe("full");
  setArtPreference({ backdrop: "soft" });
  const told = vi.fn();
  window.addEventListener("herta-art-change", told);
  setArtPreference({ backdrop: "loud" as never });
  setArtPreference({ figure: "maybe" as never });
  window.removeEventListener("herta-art-change", told);
  expect(localStorage.getItem("the-herta.art-backdrop.v1")).toBe("soft");
  expect(localStorage.getItem("the-herta.art-figure.v1")).toBe("maybe");
  expect(document.documentElement.dataset.artBackdrop).toBe("soft");
  expect(told).not.toHaveBeenCalled();
});

it("keeps the current look when storage refuses the write, and the shipped look when it cannot be read", () => {
  setArtPreference({ figure: "hide" });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("unavailable");
  });
  expect(() => setArtPreference({ figure: "show" })).toThrow();
  expect(document.documentElement.dataset.artFigure).toBe("hide");
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("unavailable");
  });
  initializeArt();
  expect(document.documentElement.dataset.artFigure).toBe("show");
  expect(document.documentElement.dataset.artBackdrop).toBe("full");
});

it("tells subscribers about a change", () => {
  function Harness() {
    return (
      <output>
        {useArtFigure()}/{useArtBackdrop()}
      </output>
    );
  }
  render(<Harness />);
  expect(screen.getByText("show/full")).toBeInTheDocument();
  act(() => setArtPreference({ backdrop: "soft" }));
  expect(screen.getByText("show/soft")).toBeInTheDocument();
  act(() => setArtPreference({ figure: "hide" }));
  expect(screen.getByText("hide/soft")).toBeInTheDocument();
});
