import { useSyncExternalStore } from "react";

/**
 * Settings → 外观 (R195): whether the two empty states show the Great Herta
 * figure, and how strongly the painted sky, the chart and the small marks
 * are drawn. Kept like the motion switch: one localStorage key each, stamped
 * on <html> as data-art-figure / data-art-backdrop so CSS alone applies them.
 * A read that fails falls back to the defaults (figure shown, full backdrop):
 * the art is decoration, so the safe side is the look the app ships with.
 */
export type ArtFigure = "show" | "hide";
export type ArtBackdrop = "full" | "soft" | "off";
export interface ArtPreference {
  figure: ArtFigure;
  backdrop: ArtBackdrop;
}

const FIGURE_KEY = "the-herta.art-figure.v1";
const BACKDROP_KEY = "the-herta.art-backdrop.v1";
const EVENT = "herta-art-change";
const DEFAULT: ArtPreference = { figure: "show", backdrop: "full" };

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function artFigure(): ArtFigure {
  return read(FIGURE_KEY) === "hide" ? "hide" : "show";
}

export function artBackdrop(): ArtBackdrop {
  const value = read(BACKDROP_KEY);
  return value === "soft" || value === "off" ? value : "full";
}

export function initializeArt(): void {
  const root = document.documentElement;
  root.dataset.artFigure = artFigure();
  root.dataset.artBackdrop = artBackdrop();
}

/** Throws when storage refuses the write; the page keeps its current look. */
export function setArtPreference(change: Partial<ArtPreference>): void {
  const { figure, backdrop } = change;
  if (figure !== undefined && figure !== "show" && figure !== "hide") return;
  if (
    backdrop !== undefined &&
    backdrop !== "full" &&
    backdrop !== "soft" &&
    backdrop !== "off"
  )
    return;
  if (figure !== undefined) localStorage.setItem(FIGURE_KEY, figure);
  if (backdrop !== undefined) localStorage.setItem(BACKDROP_KEY, backdrop);
  initializeArt();
  window.dispatchEvent(new Event(EVENT));
}

function subscribe(change: () => void) {
  window.addEventListener(EVENT, change);
  return () => window.removeEventListener(EVENT, change);
}

// useSyncExternalStore compares snapshots by identity, so each reads one string.
export const useArtFigure = () =>
  useSyncExternalStore(subscribe, artFigure, () => DEFAULT.figure);
export const useArtBackdrop = () =>
  useSyncExternalStore(subscribe, artBackdrop, () => DEFAULT.backdrop);
