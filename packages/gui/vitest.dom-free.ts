/**
 * GUI test files that need no DOM (2026-08-27).
 *
 * Measured: constructing a jsdom per file, plus the jest-dom setup file, is
 * roughly two thirds of the whole suite's work — 992s of aggregate worker
 * time against 440s actually executing tests. Most of that is paid by files
 * that never touch a DOM: `step-display.test.ts` runs its 41 pure-string
 * assertions in 164ms and spends 51s building an environment for them.
 *
 * These files run in the `gui-node` project instead: node environment, no
 * setup file. The A/B on three of them took `environment` from 19.46s to 6ms.
 *
 * **The default is jsdom, and opting out is explicit.** A new test file is
 * picked up by the `gui` project automatically — correct, just slower — and
 * only joins this list by someone's deliberate act. The reverse default (fast
 * unless listed) would make a forgotten entry fail at runtime in a way that
 * looks like a broken test rather than a misfiled one.
 *
 * ONE source of truth: the root `vitest.config.ts` includes these, and
 * `packages/gui/vitest.config.ts` excludes exactly the same array. Keeping
 * two hand-written lists in sync is how a file ends up running twice — or,
 * worse, in neither project and silently never at all. `vitest-dom-free.test.ts`
 * guards both hazards.
 *
 * Paths are relative to `packages/gui/`.
 */
export const DOM_FREE_TESTS = [
  "src/main/chat-speech-controller.test.ts",
  "src/main/chat-speech-service.test.ts",
  "src/main/plugins/plugin-network-egress.test.ts",
  "src/main/plugins/plugin-network-settings-store.test.ts",
  "src/main/plugins/plugin-workshop-controller.test.ts",
  "src/main/plugins/plugin-generator.test.ts",
  "src/main/plugins/plugin-trial-service.test.ts",
  "src/main/plugins/plugin-workshop-store.test.ts",
  "src/main/plugins/plugin-storage-coordinator.test.ts",
  "src/main/plugins/plugin-network-service.test.ts",
  // Main process — no DOM by construction (window-state.test.ts is the one
  // exception: it asserts on bounds objects shaped like a browser's).
  "src/main/app-global-settings.test.ts",
  "src/main/app-menu.test.ts",
  "src/main/app-settings.test.ts",
  "src/main/attachment-protocol.test.ts",
  "src/main/attention.test.ts",
  "src/main/csp.test.ts",
  "src/main/hide-to-tray.test.ts",
  "src/main/key-store.test.ts",
  "src/main/login-path.test.ts",
  "src/main/quit-policy.test.ts",
  "src/main/read-workspace-file.test.ts",
  "src/main/renderer-recovery.test.ts",
  "src/main/session-activation.test.ts",
  "src/main/session-export.test.ts",
  "src/main/session-service.test.ts",
  "src/main/settings-ipc.test.ts",
  "src/main/tray-menu.test.ts",
  "src/main/tray.test.ts",
  "src/main/tts/sealed-voice-pack.test.ts",
  "src/main/tts/speech-service.test.ts",
  "src/main/tts/tar-extract.sync.test.ts",
  "src/main/tts/voice-model.disk.test.ts",
  "src/main/tts/voice-pack-runtime.test.ts",
  "src/main/update-service.test.ts",
  "src/main/voice-path.test.ts",
  "src/main/win-path.test.ts",
  "src/main/workspace-files.test.ts",
  // Shared between main and renderer — pure functions.
  "src/shared/agent-event-wire.test.ts",
  "src/shared/dead-transcoder.test.ts",
  "src/shared/executable-plugins.test.ts",
  "src/shared/plugin-runtime.test.ts",
  "src/shared/plugin-view.test.ts",
  "src/main/plugins/capability-broker.test.ts",
  "src/main/plugins/plugin-runtime-service.test.ts",
  "src/main/plugins/quickjs-runtime.test.ts",
  "src/main/plugins/executable-plugin-store.test.ts",
  "src/main/plugins/executable-plugin-controller.test.ts",
  "src/main/plugins/plugin-host-services.test.ts",
  "src/main/plugins/plugin-artifact-store.test.ts",
  "src/main/plugins/plugin-artifact-save.test.ts",
  "src/main/plugins/plugin-patch-service.test.ts",
  "src/main/plugins/plugin-deliverable-controller.test.ts",
  "src/shared/links.test.ts",
  // The live views' fold and the partial-JSON scanner under it (ADR 0073).
  "src/shared/live-tool-feed.test.ts",
  "src/shared/partial-json.test.ts",
  // Renderer — pure logic behind the components: parsers, projections,
  // formatters, stores, and the engines that compute geometry without ever
  // reading one.
  "src/renderer/lib/risk-label.test.ts",
  "src/renderer/lib/session-markdown.test.ts",
  "src/renderer/lib/group-record.test.ts",
  "src/renderer/lib/marker-summary.test.ts",
  "src/renderer/lib/step-display.test.ts",
  "src/renderer/focus-prevent-scroll.test.ts",
  "src/renderer/i18n/no-hardcoded-cjk.test.ts",
  "src/renderer/ipc/bridge-types.test.ts",
  "src/renderer/ipc/mock-bridge.test.ts",
  "src/renderer/lib/banzhuan-mention.test.ts",
  // NOT now-tick.test.ts: the test's own text mentions no DOM, but the module
  // it exercises calls `window.setInterval`. Need comes from the import
  // graph, not the test file — which is why membership here is proven by
  // running, never by reading.
  "src/renderer/lib/overlay-stack.test.ts",
  "src/renderer/mocks/derive-title.test.ts",
  "src/renderer/mocks/index.test.ts",
  "src/renderer/store/session-list-store.test.ts",
  "src/renderer/store/session-store.repo.test.ts",
  "src/renderer/store/session-store.test.ts",
] as const;
