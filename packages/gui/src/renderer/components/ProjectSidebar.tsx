import type { SessionMetadata } from "@herta/app-server";
import { useEffect, useRef, useState } from "react";
import type {
  NavigationMutation,
  NavigationProject,
  ProjectNavigationView,
} from "../../shared/workbench-ipc.js";
import "./project-sidebar.css";
import { playEntrance, useAppendEntrance } from "../lib/gsap-motion.js";
import { Icon } from "./Icon.js";
import { Tooltip } from "./Tooltip/Tooltip.js";

/** R161: while a task runs, a removal stays reachable (focusable, hoverable)
 *  and says why it waits, instead of a standing note under the list. */
function Waits({ reason, children }: { reason: string | null; children: JSX.Element }) {
  return reason ? <Tooltip label={reason} portal>{children}</Tooltip> : children;
}

export interface ProjectSidebarProps {
  view: ProjectNavigationView;
  sessions: readonly SessionMetadata[];
  activeSessionId: string | null;
  busy: boolean;
  visible?: boolean;
  onOpen: (sessionId: string) => void;
  onCreate: (project: { projectId: string; path: string | null }) => void;
  onRenameTask: (sessionId: string, title: string) => Promise<unknown>;
  onUpdate: (input: NavigationMutation) => Promise<unknown>;
  onRelocateProject?: (projectId: string) => Promise<unknown>;
}
type Edit =
  | { kind: "project" | "task"; id: string; name: string }
  | { kind: "remove"; id: string; name: string; count: number };
export function ProjectSidebar({
  view,
  sessions,
  activeSessionId,
  busy,
  visible = true,
  onOpen,
  onCreate,
  onRenameTask,
  onUpdate,
  onRelocateProject,
}: ProjectSidebarProps) {
  const navigation = useRef<HTMLElement>(null);
  // Row menus are native <details>; play their entrance as each one opens
  // (toggle does not bubble, so listen in the capture phase) (R46).
  useEffect(() => {
    const root = navigation.current;
    if (!root || !visible) return;
    // The running entrance ends when another menu opens or the sidebar
    // unmounts, so no tween outlives its menu (R54, as R51 did for messages).
    let entrance: ReturnType<typeof playEntrance> = null;
    let activeMenu: HTMLDetailsElement | null = null;
    const opened = (event: Event) => {
      const menu = event.target;
      if (
        menu instanceof HTMLDetailsElement &&
        menu.classList.contains("herta-nav-actions")
      ) {
        if (!menu.open) {
          if (menu === activeMenu) {
            entrance?.revert();
            entrance = null;
            activeMenu = null;
          }
          return;
        }
        const panel = menu.querySelector<HTMLElement>(".herta-nav-menu");
        entrance?.revert();
        activeMenu = menu;
        entrance = panel ? playEntrance(panel, "popover-down") : null;
      }
    };
    root.addEventListener("toggle", opened, true);
    return () => {
      root.removeEventListener("toggle", opened, true);
      entrance?.revert();
    };
  }, [visible]);
  useEffect(() => {
    const root = navigation.current;
    if (!root) return;
    const close = (except?: Element | null) => {
      for (const menu of root.querySelectorAll<HTMLDetailsElement>(
        ".herta-nav-actions[open]",
      )) {
        if (menu !== except) menu.open = false;
      }
    };
    if (!visible) {
      close();
      return;
    }
    const outside = (event: Event) => {
      const target = event.target;
      close(
        target instanceof Element ? target.closest(".herta-nav-actions") : null,
      );
    };
    const blur = () => close();
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
      const menu = root.querySelector<HTMLDetailsElement>(
        ".herta-nav-actions[open]",
      );
      if (!menu) return;
      event.preventDefault();
      close();
      menu
        .querySelector<HTMLElement>("summary")
        ?.focus({ preventScroll: true });
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    document.addEventListener("keydown", dismissOnEscape);
    window.addEventListener("blur", blur);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      document.removeEventListener("keydown", dismissOnEscape);
      window.removeEventListener("blur", blur);
    };
  }, [visible]);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [name, setName] = useState("");
  const [recycle, setRecycle] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const locked = busy || pending;
  const run = async (action: () => Promise<unknown>) => {
    setPending(true);
    setError(false);
    try {
      await action();
      setEdit(null);
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  };
  const update = (input: NavigationMutation) => {
    void run(() => onUpdate(input));
  };
  const beginRename = (kind: "project" | "task", id: string, value: string) => {
    setEdit({ kind, id, name: value });
    setName(value);
    setError(false);
  };
  const taskName = (sessionId: string) => {
    const session = sessions.find((s) => s.sessionId === sessionId);
    return session?.title || session?.lastUserText || "未命名任务";
  };
  const projects = [...view.projects].sort(
    (a, b) => Number(b.pinned) - Number(a.pinned) || a.pinOrder - b.pinOrder,
  );
  const taskList = (project: NavigationProject) =>
    [...view.tasks]
      .filter((t) => t.projectId === project.projectId && !t.recycled)
      .sort(
        (a, b) =>
          Number(b.pinned) - Number(a.pinned) || a.pinOrder - b.pinOrder,
      );
  // A project opened or a task created while the list is shown slides in, as
  // a new chat does in the chat list (R74). Keys cover collapsed projects'
  // tasks too, so expanding a project never replays its rows, and pinning
  // only moves them; the list shown on load never animates.
  useAppendEntrance(
    navigation,
    [
      ...view.projects
        .filter((p) => !p.removed)
        .map((p) => `project:${p.projectId}`),
      ...view.tasks
        .filter((t) => !t.recycled)
        .map((t) => `task:${t.sessionId}`),
    ],
    "navigation",
    "row",
    visible,
  );
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: delegated cleanup handles clicks from native keyboard-accessible buttons and summaries.
    <nav
      className="herta-project-sidebar"
      aria-label="项目与任务"
      ref={navigation}
      onContextMenu={(event) => {
        const row = (event.target as Element).closest(
          ".herta-nav-project-row, .herta-nav-task",
        );
        const menu =
          row?.querySelector<HTMLDetailsElement>(".herta-nav-actions");
        if (!menu) return;
        event.preventDefault();
        for (const other of navigation.current?.querySelectorAll<HTMLDetailsElement>(
          ".herta-nav-actions[open]",
        ) ?? []) {
          if (other !== menu) other.open = false;
        }
        menu.open = true;
        menu
          .querySelector<HTMLElement>("summary")
          ?.focus({ preventScroll: true });
      }}
      onClick={(event) => {
        const trigger = (event.target as Element).closest(
          ".herta-nav-actions > summary",
        );
        if (trigger) {
          for (const other of navigation.current?.querySelectorAll<HTMLDetailsElement>(
            ".herta-nav-actions[open]",
          ) ?? []) {
            if (other !== trigger.parentElement) other.open = false;
          }
        }
        const action = (event.target as Element).closest(
          ".herta-nav-menu button",
        );
        const menu = action?.closest<HTMLDetailsElement>(".herta-nav-actions");
        if (
          menu &&
          !(action as HTMLButtonElement).disabled &&
          action?.getAttribute("aria-disabled") !== "true"
        )
          menu.open = false;
      }}
    >
      {[true, false].map((pinned) => {
        const group = projects.filter((p) => !p.removed && p.pinned === pinned);
        if (group.length === 0) return null;
        return (
          <section
            className="herta-nav-group"
            key={String(pinned)}
            aria-label={pinned ? "置顶项目" : "项目"}
          >
            <h2 className="herta-nav-group-label">
              {pinned ? "置顶" : "项目"}
            </h2>
            {group.map((project) => (
              <section
                key={project.projectId}
                className="herta-nav-project"
                data-entrance={`project:${project.projectId}`}
              >
                <div className="herta-nav-project-row">
                  <button
                    type="button"
                    className="herta-nav-project-title"
                    aria-expanded={project.expanded}
                    title={project.path || "临时工作区"}
                    onClick={() =>
                      update({
                        kind: "expand-project",
                        projectId: project.projectId,
                        expanded: !project.expanded,
                      })
                    }
                    disabled={pending}
                  >
                    <Icon name="folder" className="herta-nav-folder" />
                    <span className="herta-nav-label">
                      {project.alias || project.name}
                    </span>
                    <Icon name="chevronRight" className="herta-nav-chevron" />
                    {project.pinned && (
                      <span
                        className="herta-nav-pin"
                        role="img"
                        aria-label="已置顶"
                      >
                        <Icon name="spark" className="herta-pin-mark" />
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    className="herta-nav-new"
                    aria-label={`在${project.alias || project.name}中新建任务`}
                    onClick={() =>
                      onCreate({
                        projectId: project.projectId,
                        path: project.path,
                      })
                    }
                    disabled={locked}
                  >
                    <Icon name="plus" />
                  </button>
                  <details className="herta-nav-actions">
                    <summary
                      aria-label={`${project.alias || project.name}项目菜单`}
                    >
                      <Icon name="more" />
                    </summary>
                    <div className="herta-nav-menu">
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() =>
                          update({
                            kind: "pin-project",
                            projectId: project.projectId,
                            pinned: !project.pinned,
                          })
                        }
                      >
                        {project.pinned ? "取消项目置顶" : "置顶项目"}
                      </button>
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() =>
                          beginRename(
                            "project",
                            project.projectId,
                            project.alias || project.name,
                          )
                        }
                      >
                        重命名项目
                      </button>
                      <details className="herta-nav-path herta-fold">
                        <summary>
                          <Icon
                            name="chevronRight"
                            className="herta-fold-mark"
                          />
                          <span className="herta-fold-text">项目位置</span>
                        </summary>
                        <span>{project.path || "临时工作区 · 无项目目录"}</span>
                        {project.path !== null && onRelocateProject && (
                          <>
                            <p className="herta-nav-hint">
                              重新定位仅更新导航和新任务目录，已有任务仍使用原目录。
                            </p>
                            <button
                              type="button"
                              disabled={locked}
                              onClick={() =>
                                void run(() =>
                                  onRelocateProject(project.projectId),
                                )
                              }
                            >
                              重新定位文件夹
                            </button>
                          </>
                        )}
                      </details>
                      <Waits reason={busy ? "先停止当前任务，再移除项目" : null}>
                        <button
                          type="button"
                          disabled={pending}
                          aria-disabled={busy || undefined}
                          onClick={() => {
                            if (busy) return;
                            setEdit({
                              kind: "remove",
                              id: project.projectId,
                              name: project.alias || project.name,
                              count: taskList(project).length,
                            });
                            setRecycle(false);
                            setError(false);
                          }}
                        >
                          移除项目
                        </button>
                      </Waits>
                    </div>
                  </details>
                </div>
                {project.expanded && (
                  <div className="herta-nav-tasks">
                    {taskList(project).map((task) => (
                      <div
                        className={`herta-nav-task${activeSessionId === task.sessionId ? " is-active" : ""}`}
                        data-entrance={`task:${task.sessionId}`}
                        key={task.sessionId}
                      >
                        <button
                          type="button"
                          className="herta-nav-task-title"
                          aria-current={
                            activeSessionId === task.sessionId
                              ? "page"
                              : undefined
                          }
                          title={taskName(task.sessionId)}
                          onClick={() => onOpen(task.sessionId)}
                          disabled={pending}
                        >
                          {task.pinned && (
                            <span
                              className="herta-nav-pin"
                              role="img"
                              aria-label="已置顶"
                            >
                              <Icon name="spark" className="herta-pin-mark" />
                            </span>
                          )}
                          <span>{taskName(task.sessionId)}</span>
                        </button>
                        <details className="herta-nav-actions">
                          <summary
                            aria-label={`${taskName(task.sessionId)}任务菜单`}
                          >
                            <Icon name="more" />
                          </summary>
                          <div className="herta-nav-menu">
                            <button
                              type="button"
                              disabled={pending}
                              onClick={() =>
                                update({
                                  kind: "pin-task",
                                  sessionId: task.sessionId,
                                  pinned: !task.pinned,
                                })
                              }
                            >
                              {task.pinned ? "取消任务置顶" : "置顶任务"}
                            </button>
                            <button
                              type="button"
                              disabled={pending}
                              onClick={() =>
                                beginRename(
                                  "task",
                                  task.sessionId,
                                  taskName(task.sessionId),
                                )
                              }
                            >
                              重命名任务
                            </button>
                            <Waits
                              reason={
                                busy ? "先停止当前任务，再移除任务" : null
                              }
                            >
                              <button
                                type="button"
                                disabled={pending}
                                aria-disabled={busy || undefined}
                                onClick={() => {
                                  if (busy) return;
                                  update({
                                    kind: "recycle-task",
                                    sessionId: task.sessionId,
                                  });
                                }}
                              >
                                移除任务
                              </button>
                            </Waits>
                          </div>
                        </details>
                      </div>
                    ))}
                    {taskList(project).length === 0 && (
                      <p className="herta-nav-empty">暂无任务</p>
                    )}
                  </div>
                )}
              </section>
            ))}
          </section>
        );
      })}
      {projects.filter((p) => !p.removed).length === 0 && (
        <p className="herta-nav-empty">打开项目或创建新任务以开始。</p>
      )}
      {edit && (
        <form
          className="herta-nav-edit"
          aria-label={edit.kind === "remove" ? "确认移除项目" : "重命名"}
          onSubmit={(event) => {
            event.preventDefault();
            if (edit.kind === "remove") {
              if (!locked)
                update({
                  kind: "remove-project",
                  projectId: edit.id,
                  recycleTasks: recycle,
                });
            } else if (name.trim()) {
              if (edit.kind === "project")
                update({
                  kind: "rename-project",
                  projectId: edit.id,
                  name: name.trim(),
                });
              else void run(() => onRenameTask(edit.id, name.trim()));
            }
          }}
        >
          {edit.kind === "remove" ? (
            <>
              <p>从导航中移除「{edit.name}」？磁盘上的项目文件不会删除。</p>
              <label className="herta-nav-checkbox">
                <input
                  type="checkbox"
                  checked={recycle}
                  onChange={(e) => setRecycle(e.target.checked)}
                  disabled={locked}
                />
                <span>同时移除 {edit.count} 个任务</span>
              </label>
            </>
          ) : (
            <label>
              新名称
              <input
                type="text"
                value={name}
                maxLength={120}
                onChange={(e) => setName(e.target.value)}
                disabled={pending}
              />
            </label>
          )}
          <div className="herta-nav-edit-actions">
            <button
              type="submit"
              disabled={
                edit.kind === "remove" ? locked : pending || !name.trim()
              }
            >
              {edit.kind === "remove" ? "确认移除" : "保存名称"}
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={() => setEdit(null)}
            >
              取消
            </button>
          </div>
        </form>
      )}
      {error && <p role="alert">操作未完成，记录已保留，请重试。</p>}
    </nav>
  );
}
