import "../styles/icons.css";

/**
 * The app's own line icons (R75). One 24-unit grid, a 1.7 stroke with round
 * ends and joins, drawn in the text colour and sized by font-size (1em), so an
 * icon sits exactly where a glyph sat (☰ ＋ ··· ↑ ■ ◷ ◎ ×) without changing
 * the button around it. Always decorative: the control keeps its own label.
 * `spark` is the brand mark — the app icon's star with drawn-in sides —
 * and the only filled shape.
 */
const SHAPES = {
  sidebar: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="3" />
      <path d="M9.5 4.5v15" />
    </>
  ),
  plus: <path d="M12 5.5v13M5.5 12h13" />,
  more: (
    <>
      <circle cx="6" cy="12" r="1.25" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.25" fill="currentColor" stroke="none" />
      <circle cx="18" cy="12" r="1.25" fill="currentColor" stroke="none" />
    </>
  ),
  send: <path d="M12 19V5.5M6.5 11 12 5.5l5.5 5.5" />,
  stop: <rect x="7" y="7" width="10" height="10" rx="2.5" fill="currentColor" stroke="none" />,
  attach: (
    <path d="m19.5 11.2-7.6 7.6a4.6 4.6 0 0 1-6.5-6.5l8-8a3.1 3.1 0 0 1 4.4 4.4l-8 8a1.5 1.5 0 0 1-2.2-2.2l7.3-7.3" />
  ),
  globe: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M3.5 12h17M12 3.5c2.4 2.3 3.6 5.1 3.6 8.5s-1.2 6.2-3.6 8.5c-2.4-2.3-3.6-5.1-3.6-8.5s1.2-6.2 3.6-8.5Z" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  close: <path d="m6.5 6.5 11 11m0-11-11 11" />,
  check: <path d="m5.5 12 4.5 4.5L19 7" />,
  /** An attached file that is not a picture (R78). */
  file: (
    <>
      <path d="M7 3.5h6.5L18 8v11.5a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1Z" />
      <path d="M13.5 3.5V8H18M9 12.5h6M9 16h4" />
    </>
  ),
  spark: (
    <path
      d="M12 2.5c.7 6 3.5 8.8 9.5 9.5-6 .7-8.8 3.5-9.5 9.5-.7-6-3.5-8.8-9.5-9.5 6-.7 8.8-3.5 9.5-9.5Z"
      fill="currentColor"
      stroke="none"
    />
  ),
  /* R160: the message and code-block actions, and the shell's next rounds. */
  copy: (
    <>
      <rect x="8.5" y="8.5" width="11" height="11" rx="2.5" />
      <path d="M15.5 8.5V6A1.5 1.5 0 0 0 14 4.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5" />
    </>
  ),
  speaker: (
    <>
      <path d="M4.5 9.5h3l4.5-4v13l-4.5-4h-3a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1Z" />
      <path d="M15.5 9.2a4 4 0 0 1 0 5.6M18.2 6.6a7.6 7.6 0 0 1 0 10.8" />
    </>
  ),
  save: (
    <path d="M12 4.5V15m-4.5-4.5L12 15l4.5-4.5M5 15.5V18a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 18v-2.5" />
  ),
  chevronDown: <path d="m6.5 9.5 5.5 5.5 5.5-5.5" />,
  chevronUp: <path d="m6.5 14.5 5.5-5.5 5.5 5.5" />,
  chevronRight: <path d="m9.5 6.5 5.5 5.5-5.5 5.5" />,
  arrowDown: <path d="M12 5v14m-5.5-5.5L12 19l5.5-5.5" />,
  folder: (
    <path d="M3.5 7A1.5 1.5 0 0 1 5 5.5h4.2l2 2.5H19a1.5 1.5 0 0 1 1.5 1.5V18a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 18Z" />
  ),
  alert: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5v5.2M12 16.3v.2" />
    </>
  ),
  /* R161: the shell's top bar and sidebar foot. */
  settings: (
    <>
      <path d="M4.5 8h8.5M17.5 8h2M4.5 16h2.5M11.5 16h8" />
      <circle cx="15.2" cy="8" r="2.2" />
      <circle cx="9.2" cy="16" r="2.2" />
    </>
  ),
  /** Herta's memory: a bound notebook with its ribbon (the page edge at the
   *  foot keeps it apart from `file` at 16px). */
  memory: (
    <>
      <path d="M5.5 18V6a2 2 0 0 1 2-2h11v13.5h-11a2 2 0 0 0 0 4h11" />
      <path d="M10 4v6l2-1.5 2 1.5V4" />
    </>
  ),
  /** The workbench's workspace review: a changed file. */
  review: (
    <>
      <path d="M7 3.5h6.5L18 8v11.5a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1Z" />
      <path d="M13.5 3.5V8H18M9.5 12.5h5M12 10v5M9.5 17.5h5" />
    </>
  ),
  /* R162: the composer's tool row and a sent picture's switch. */
  /** Quick actions: a bolt. */
  bolt: <path d="M13.5 3.5 6 13.5h5.5l-1 7 7.5-10H12.5l1-7Z" />,
  /** What the next chat reply reads: stacked layers of the conversation. */
  layers: (
    <>
      <path d="m12 4.5 8 4-8 4-8-4 8-4Z" />
      <path d="m4 12.5 8 4 8-4M4 16.5l8 4 8-4" />
    </>
  ),
  /** The workbench's usage figures, when no context share is known. */
  gauge: (
    <>
      <path d="M4.5 16.5a7.5 7.5 0 1 1 15 0" />
      <path d="m12 16.5 3.6-4.2" />
    </>
  ),
  /** A sent picture the model sees with the conversation, and one it does not. */
  eye: (
    <>
      <path d="M2.8 12S6.2 5.8 12 5.8 21.2 12 21.2 12 17.8 18.2 12 18.2 2.8 12 2.8 12Z" />
      <circle cx="12" cy="12" r="2.8" />
    </>
  ),
  eyeOff: (
    <>
      <path d="M9.6 6.2A9.6 9.6 0 0 1 12 5.8c5.8 0 9.2 6.2 9.2 6.2a16 16 0 0 1-2.4 3.1M6.4 7.8A15.6 15.6 0 0 0 2.8 12s3.4 6.2 9.2 6.2a9 9 0 0 0 4.4-1.1" />
      <path d="m4 4 16 16" />
    </>
  ),
  /** The workbench task's details (ID and working directory), in the top bar (R163). */
  info: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 11v5.2M12 7.9v.1" />
    </>
  ),
  /** A settings row's "?" explanation (R164). */
  help: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M9.7 9.7a2.4 2.4 0 1 1 3.3 2.2c-.6.3-1 .8-1 1.5v.3M12 16.4v.1" />
    </>
  ),
} as const;

export type IconName = keyof typeof SHAPES;

export function Icon({
  name,
  className,
}: {
  name: IconName;
  className?: string;
}): JSX.Element {
  return (
    <svg
      className={className ? `herta-icon ${className}` : "herta-icon"}
      data-icon={name}
      width="1em"
      height="1em"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {SHAPES[name]}
    </svg>
  );
}
