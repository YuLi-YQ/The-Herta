import { type KeyboardEvent, type ReactNode, useId, useState } from "react";
import { Icon } from "../Icon.js";

/**
 * A settings row's "?" (R164): the long explanation leaves the row and opens
 * in a small wrapping bubble on hover or focus. The text stays in the DOM as
 * the button's description, so a screen reader hears it without opening it.
 * Escape closes an open bubble without closing Settings.
 */
export function SettingHint({
  title,
  children,
}: {
  /** The row title; the button is named "说明：<title>". */
  readonly title: string;
  readonly children: ReactNode;
}): JSX.Element {
  const id = useId();
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const open = (hover || focus) && !dismissed;
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (event.key !== "Escape" || !open) return;
    // Settings closes on Escape from a document listener; the bubble goes first.
    event.stopPropagation();
    setDismissed(true);
  };
  return (
    <span
      className="settings-hint-wrap"
      onPointerEnter={() => {
        setDismissed(false);
        setHover(true);
      }}
      onPointerLeave={() => setHover(false)}
    >
      <button
        type="button"
        className="settings-hint"
        aria-label={`说明：${title}`}
        aria-describedby={id}
        aria-expanded={open}
        onFocus={() => {
          setDismissed(false);
          setFocus(true);
        }}
        onBlur={() => setFocus(false)}
        onKeyDown={onKeyDown}
      >
        <Icon name="help" />
      </button>
      <span
        id={id}
        role="tooltip"
        className="settings-hint-bubble"
        hidden={!open}
      >
        {children}
      </span>
    </span>
  );
}
