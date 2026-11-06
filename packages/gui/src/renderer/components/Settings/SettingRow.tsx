import type { ReactNode } from "react";
import { SettingHint } from "./SettingHint.js";

export interface SettingRowProps {
  readonly title: string;
  /** One short line under the title (R164: optional). Plain text, or text
   *  with an emphasized span (a host name, say). */
  readonly description?: ReactNode;
  /** The longer explanation, behind a "?" next to the title (R164). */
  readonly hint?: ReactNode;
  /** The control (e.g. a Toggle) shown at the row's trailing edge. */
  readonly control: ReactNode;
  /** The control's id: the title becomes its <label>. */
  readonly controlId?: string;
}

/** One setting: a title (with an optional "?") and an optional one-line
 *  description on the left, a control on the right. Adjacent rows join into
 *  one card. Shared layout for every Settings section. */
export function SettingRow({
  title,
  description,
  hint,
  control,
  controlId,
}: SettingRowProps): JSX.Element {
  return (
    <div className="settings-row">
      <div className="settings-row-text">
        <p className="settings-row-title">
          {controlId ? <label htmlFor={controlId}>{title}</label> : title}
          {hint !== undefined && (
            <SettingHint title={title}>{hint}</SettingHint>
          )}
        </p>
        {description !== undefined && (
          <p className="settings-row-desc">{description}</p>
        )}
      </div>
      <div className="settings-row-control">{control}</div>
    </div>
  );
}
