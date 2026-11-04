/**
 * Personal Windows build WITH manual chat reading (R155).
 *
 *   node scripts/dist-voice.mjs [--archive <herta-best-e72.tar.gz>]
 *
 * electron-vite with HERTA_CHAT_VOICE=1 (emits the speech worker), the
 * pinned sherpa runtime (stage-tts --win), the pinned and manifest-verified
 * upstream bundle (stage-chat-voice), this build's own third-party notices
 * (with the speech runtime's sections), the payload gate in
 * voice mode, electron-builder with electron-builder.voice.yml, and the gate
 * again over the unpacked result. The default `dist` is unchanged.
 */
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const GUI = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(GUI, "package.json"));
const archive = process.argv.indexOf("--archive");
const archiveArgs = archive === -1 ? [] : ["--archive", resolve(process.argv[archive + 1] ?? "")];
const env = { ...process.env, HERTA_CHAT_VOICE: "1" };
const node = (script, args = []) => {
  console.log(`[dist-voice] ${script} ${args.join(" ")}`);
  execFileSync(process.execPath, [script, ...args], { cwd: GUI, env, stdio: "inherit" });
};
node(join(dirname(require.resolve("electron-vite/package.json")), "bin", "electron-vite.js"), ["build"]);
node("scripts/stage-tts.mjs", ["--win"]);
node("scripts/stage-chat-voice.mjs", archiveArgs);
// This build's own notices: the committed file is the default build's, which
// has no speech runtime. Generated from this bundle, then re-checked.
node("scripts/third-party-notices.mjs", ["--output", "chat-voice/THIRD-PARTY-NOTICES.md"]);
node("scripts/third-party-notices.mjs", ["--check", "--output", "chat-voice/THIRD-PARTY-NOTICES.md"]);
node("scripts/check-personal-payload.mjs", ["--voice"]);
node(join(dirname(require.resolve("electron-builder/package.json")), "cli.js"),
  ["--config", "electron-builder.voice.yml", "--win", "--x64", "--publish", "never"]);
node("scripts/check-personal-payload.mjs", ["--voice", "--unpacked", join(GUI, "release-voice", "win-unpacked")]);
console.log("[dist-voice] done: release-voice");
