import { useMotionPreference, setMotionPreference, type MotionPreference } from "../../lib/motion.js";
import { applyThemePref, themePref } from "../../lib/theme.js";
import { setArtPreference, useArtBackdrop, useArtFigure, type ArtBackdrop, type ArtFigure } from "../../lib/art.js";
import type { ThemePref } from "../../ipc/bridge-types.js";
import { useEffect, useState } from "react";
import { useHertaBridge } from "../../context/HertaBridgeContext.js";
import { useT } from "../../i18n/LocaleProvider.js";
import type { AttentionSettings } from "../../ipc/bridge-types.js";
import { SettingRow } from "./SettingRow.js";
import { useRememberedSetting } from "./settings-snapshot.js";
import { Toggle } from "./Toggle.js";

/**
 * Settings → Window: appearance (night-mode slice 2) + the close-to-tray
 * toggle (user request 2026-07-06 — the always-on tray behavior becomes a
 * choice) + the attention rows (ADR 0072 §1: notifications while the window
 * is not attended, keep the machine awake while 板砖 runs). LIVE apply on both: the theme stamps <html data-theme> before
 * the persist settles; main updates its close handler the moment the write
 * lands. Mirrors DreamSettings' optimistic-flip/snap-back shape.
 */
export function WindowSettings(): JSX.Element {
  const t = useT();
  const motion = useMotionPreference();
  const artFigure = useArtFigure();
  const artBackdrop = useArtBackdrop();
  const changeArt = (change: { figure?: ArtFigure; backdrop?: ArtBackdrop }) => {
    try { setArtPreference(change); setFailed(false); } catch { setFailed(true); }
  };
  const { bridge } = useHertaBridge();
  // The last-known value on the first frame (settings-snapshot.ts); the
  // platform's default only when nothing has been read yet — ON, except on
  // Linux, where main defaults it OFF (app-global-settings.ts,
  // defaultCloseToTray: stock GNOME shows no tray icon).
  const [enabled, setEnabled] = useRememberedSetting(
    bridge,
    "window.closeToTray",
    bridge.platform !== "linux",
  );
  // A Mac has a menu bar, not a system tray, and stays in the Dock when its
  // window closes — "quit on close" is not what happens there (2026-09-23).
  const isMac = bridge.platform === "darwin";
  const [theme, setTheme] = useState<ThemePref>(themePref());
  const [themeBusy, setThemeBusy] = useState(false);
  const changeTheme = async (next: ThemePref) => {
    if (themeBusy || !bridge.setTheme) return;
    const before = theme; setThemeBusy(true); setFailed(false); setTheme(next); applyThemePref(next);
    try { await bridge.setTheme(next); } catch { setTheme(before); applyThemePref(before); setFailed(true); } finally { setThemeBusy(false); }
  };
  const [failed, setFailed] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  // Seed from the controller (already booted by App) — no async flash.
  // Attention (ADR 0072 §1): the rows exist when the bridge can read them
  // (the website demo's cannot); both default on, like main's reading.
  const hasAttention = bridge.getAttention !== undefined;
  const [attention, setAttention] = useRememberedSetting(
    bridge,
    "window.attention",
    { notifications: true, keepAwake: true },
  );

  useEffect(() => {
    if (bridge.getAttention === undefined) return;
    let alive = true;
    bridge.getAttention().then(
      (v) => {
        if (alive) setAttention(v);
      },
      () => {
        if (alive) setLoadFailed(true);
      },
    );
    return () => {
      alive = false;
    };
  }, [bridge, setAttention]);

  const onAttention = (change: Partial<AttentionSettings>): void => {
    // Optimistic, like close-to-tray: flip now, snap back on a failed write.
    const before = attention;
    setAttention({ ...attention, ...change });
    setFailed(false);
    void bridge.setAttention?.(change).catch(() => {
      setAttention(before);
      setFailed(true);
    });
  };

  useEffect(() => {
    let alive = true;
    bridge.getCloseToTray().then(
      (v) => {
        if (alive) setEnabled(v);
      },
      () => {
        if (alive) setLoadFailed(true);
      },
    );
    return () => {
      alive = false;
    };
  }, [bridge, setEnabled]);

  const onChange = (next: boolean): void => {
    // Optimistic: flip now, persist async. On a failed write, snap back so
    // the toggle never claims a state that didn't reach disk.
    setEnabled(next);
    setFailed(false);
    void bridge.setCloseToTray(next).catch(() => {
      setEnabled(!next);
      setFailed(true);
    });
  };

  return (
    <>
      {/* R164: one card of rows; the page title already says what this is,
          so the intro sentence went, and each switch's sentence moved to its "?". */}
      <SettingRow
        title="界面主题"
        controlId="settings-theme"
        control={
          <select id="settings-theme" value={theme} disabled={themeBusy || !bridge.setTheme} onChange={e => void changeTheme(e.target.value as ThemePref)}>
            <option value="dark">深紫 · 星间书房</option><option value="light">浅色 · 白昼书房</option><option value="system">跟随系统</option>
          </select>
        }
      />
      <SettingRow
        title="界面动效"
        description="系统开启“减少动态效果”时自动关闭。"
        controlId="settings-motion"
        control={
          <select id="settings-motion" value={motion} onChange={e => { try { setMotionPreference(e.target.value as MotionPreference); setFailed(false); } catch { setFailed(true); } }}>
            <option value="system">跟随系统 · 轻量动效</option>
            <option value="off">关闭动效</option>
          </select>
        }
      />
      {/* R195: the art's two switches; applied on <html> at once, kept like motion. */}
      <SettingRow
        title="人物插画"
        hint="工作台欢迎页和空白聊天里的黑塔插画。隐藏后，背景装饰仍按下一项显示。"
        controlId="settings-art-figure"
        control={
          <select id="settings-art-figure" value={artFigure} onChange={e => changeArt({ figure: e.target.value as ArtFigure })}>
            <option value="show">显示</option>
            <option value="hide">隐藏</option>
          </select>
        }
      />
      <SettingRow
        title="背景装饰"
        hint="插画背后的星空、星图和金色光点，以及插件页、侧栏空白处和设置栏的小星盘。"
        controlId="settings-art-backdrop"
        control={
          <select id="settings-art-backdrop" value={artBackdrop} onChange={e => changeArt({ backdrop: e.target.value as ArtBackdrop })}>
            <option value="full">标准</option>
            <option value="soft">淡化</option>
            <option value="off">关闭</option>
          </select>
        }
      />
      <SettingRow
        title={t(isMac ? "window.closeToTrayMac" : "window.closeToTray")}
        hint={t(
          isMac ? "window.closeToTrayDescMac" : "window.closeToTrayDesc",
        )}
        control={
          <Toggle
            checked={enabled}
            ariaLabel={t(
              isMac ? "window.closeToTrayMac" : "window.closeToTray",
            )}
            onChange={onChange}
          />
        }
      />
      {hasAttention && (
        <>
          <SettingRow
            title={t("window.notifications")}
            hint={t("window.notificationsDesc")}
            control={
              <Toggle
                checked={attention.notifications}
                ariaLabel={t("window.notifications")}
                onChange={(next) => onAttention({ notifications: next })}
              />
            }
          />
          <SettingRow
            title={t("window.keepAwake")}
            hint={t("window.keepAwakeDesc")}
            control={
              <Toggle
                checked={attention.keepAwake}
                ariaLabel={t("window.keepAwake")}
                onChange={(next) => onAttention({ keepAwake: next })}
              />
            }
          />
        </>
      )}
      {failed ? (
        <p className="settings-note">{t("common.couldntSave")}</p>
      ) : (
        loadFailed && (
          <p className="settings-note">{t("settings.loadFailed")}</p>
        )
      )}
    </>
  );
}
