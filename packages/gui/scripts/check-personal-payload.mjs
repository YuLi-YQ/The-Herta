/**
 * Personal build gate. Run after electron-vite + the notices check.
 * Optional --unpacked <win-unpacked> inspects the actual archive/resources.
 * --voice checks the personal VOICE build (electron-builder.voice.yml, R155)
 * instead: exactly the chat-reading files are admitted, each hash-checked.
 * This is payload validation; it does not claim a desktop or installer passed.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyBundleDir } from "./stage-chat-voice.mjs";

const GUI = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = resolve(GUI, "../..");
const failures = [];
const VOICE = process.argv.includes("--voice");
const VOICE_BUNDLE = "herta-best-e72";
const VOICE_WORKER_FILES = ["tts-worker.cjs", "comm-channel-effect.cjs", "sherpa-punctuation.cjs"];
/** The only otherwise-forbidden paths the voice build may carry. */
const voicePayload =
  /^(?:out\/main\/(?:tts-worker|comm-channel-effect|sherpa-punctuation)\.cjs|resources\/tts-runtime\/.+|resources\/tts\/herta-best-e72\/.+|resources\/tts\/herta-lexicon-overrides\.txt)$/;
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const posix = (name) => name.replaceAll("\\", "/");
const mapleHashes = new Set([
  "e7080ef37fa8b3a38f71446e53e546634c27ce2cfe97673478cafc029d6344ee",
  "6ee68f909d35b832b804649c8ddf2baadac0c00a035294b2b0eeef95990641ef",
]);
const mapleLicenseHash =
  "eb2d28d2e565a0757e3d64e34ebb452e75a0cad87c0ab3faF4e08ba7596de902".toLowerCase();
function checkMapleLicense(path) {
  if (requireFile(path) && sha256(readFileSync(path)) !== mapleLicenseHash)
    failures.push(`Maple Mono license hash mismatch: ${relative(ROOT, path)}`);
}
function requireMapleFonts(hashes, scope) {
  for (const hash of mapleHashes)
    if (!hashes.has(hash))
      failures.push(`fixed Maple Mono font missing: ${scope}`);
  if (displayFont && !hashes.has(displayFont.sha256))
    failures.push(`fixed display font missing: ${scope}`);
}
// The display face (R76): a Noto Serif SC subset whose bytes, characters and
// licence hash are recorded beside it by scripts/fetch-display-font.mjs.
const displayManifest = join(GUI, "src/renderer/assets/fonts/herta-display.json");
const displayFont = existsSync(displayManifest)
  ? JSON.parse(readFileSync(displayManifest, "utf8"))
  : null;
function checkDisplayFont(fontPath, licencePath) {
  if (!displayFont) {
    failures.push("display font manifest missing");
    return;
  }
  if (fontPath && requireFile(fontPath) && sha256(readFileSync(fontPath)) !== displayFont.sha256)
    failures.push(`display font hash mismatch: ${relative(ROOT, fontPath)}`);
  if (requireFile(licencePath) && sha256(readFileSync(licencePath)) !== displayFont.licenceSha256)
    failures.push(`display font licence hash mismatch: ${relative(ROOT, licencePath)}`);
}

// Unapproved upstream artwork at fixed commit 8fb8099. Catch renamed copies
// as well as emitted names. Personal geometry has separate provenance.
const upstreamArtwork = new Set([
  "d20901f82c2863a3513b7b1b8c41dd8c0b6135b8b32d44ba2dafe24c2b9dec51",
  "12c04e1878b8424bba257c7937d80af46ee369f036781ab680b95f4e5cd165d4",
  "d146028b4f0238fc1c2cf52e73b4f8534479cf52d75c065bbaf2c1aac26539e5",
  "f0b79c08cfcc8159873cd9e188971fda747d795d4407fd69231746220c992d58",
  "fca7821e503d876a574c6d660d450231e0def176279b5d605f0527909b98daa2",
  "7a391d072b8af23b10dc43b944511a70ea9303980beb9d48c73f6b654d2a23cc",
  "d108b577961f68935af8eebea0c641fabd19d48b206d294ca287ef52f18b2499",
  "46b7da34853b4d5091a364bde205443c087acf12e8ef3d8d8e3cb4701267b6aa",
  "b9038d8bb064884f14559167cc848860934320e0de4cc4701504ad7b4a2292b9",
  "a12b6f010d35bc953aa3e69697fa03ce95f8393a123f6d5de2ee82dde94ef1e5",
  "0a2bb237484dcd9c615d2352d99f67e014c731f546d64fc143da0865577cb661",
  "7183b166415df304856c4bb5223444617e596c8238e696bcf8d64a96bc093780",
  "2ddb06d6bb37eba3e1fbe561ee33c3febae3132ee8a0660050d9e46fa389d50d",
  "58fd53a0f25fb2e356972545bbf006d39a350e418843ef82d98f419268874a17",
  "649f5f1e4dfa190b65085e214aff8d37938da1a12911c564f07e651d6d9514ae",
]);
const forbiddenName =
  /(?:^|\/)(?:device-scene|upstream-assets|voice|voice-clone|tts-runtime)(?:\/|$)|(?:tts-worker|comm-channel-effect|sherpa-punctuation)\.cjs$|(?:default-herta|default-trailblazer|agent_|earth-icon|herta-station-icon|UX_v5|OpeningAscii|opening-)[^/]*$|\.(?:opus|wav|mp3|glb|gltf|ktx2|onnx)$/i;
const raster = /\.(?:png|jpe?g|webp|gif|ico)$/i;

function requireFile(path) {
  if (
    !existsSync(path) ||
    !statSync(path).isFile() ||
    statSync(path).size === 0
  ) {
    failures.push(`required file missing or empty: ${relative(ROOT, path)}`);
    return false;
  }
  return true;
}

function walk(dir, visit) {
  if (!existsSync(dir)) return;
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, item.name);
    if (item.isSymbolicLink()) {
      failures.push(`symlink in payload: ${relative(ROOT, path)}`);
    } else if (item.isDirectory()) {
      walk(path, visit);
    } else {
      visit(path);
    }
  }
}

function checkEntry(name, bytes) {
  const normalized = posix(name);
  if (forbiddenName.test(normalized) && !(VOICE && voicePayload.test(normalized)))
    failures.push(`optional/unapproved payload: ${normalized}`);
  if (
    /(?:^|\/)(?:\.env(?:\..*)?|(?:keys|settings|app-settings|provider-settings|global-settings|provider-migration)\.json|sessions?\.jsonl)$/.test(
      normalized,
    )
  ) {
    failures.push(
      `local configuration or transcript in payload: ${normalized}`,
    );
  }
  if (
    /(?:^|\/)(?:\.herta|\.verification|transcripts|test-profile|credentials)(?:\/|$)/i.test(
      normalized,
    )
  ) {
    failures.push(`verification or personal data in payload: ${normalized}`);
  }
  if (/\.(?:[cm]?js|json|html|css|txt|md)$/i.test(normalized)) {
    // Report paths only; never echo a matching credential value.
    if (/\bsk-[A-Za-z0-9_-]{24,}\b/.test(bytes().toString("utf8"))) {
      failures.push(
        `possible plaintext API credential in payload: ${normalized}`,
      );
    }
  }
  if (raster.test(normalized) && upstreamArtwork.has(sha256(bytes()))) {
    failures.push(`unapproved upstream image hash: ${normalized}`);
  }
}

for (const name of [
  "LICENSE",
  "THIRD-PARTY-NOTICES.md",
  "assets/ASSET_MANIFEST.md",
  "docs/ASSET_AUDIT.md",
])
  requireFile(join(ROOT, name));
for (const name of [
  "out/main/index.js",
  "out/main/chat-storage-worker.js",
  "out/preload/index.cjs",
  "out/renderer/index.html",
  "out/bundle-manifest.json",
  "resources/herta-icon.png",
  "build/icon.png",
  "build/icon.ico",
  "resources/licenses/atelier-geometric-LICENSE.txt",
])
  requireFile(join(GUI, name));

const configPath = join(GUI, VOICE ? "electron-builder.voice.yml" : "electron-builder.personal.yml");
if (requireFile(configPath)) {
  const config = readFileSync(configPath, "utf8");
  if (
    !/^appId: personal\.herta\.atelier$/m.test(config) ||
    !/^productName: The Herta$/m.test(config)
  ) {
    failures.push(
      "personal appId/productName do not match the frozen product profile",
    );
  }
  if (
    !/^publish: null$/m.test(config) ||
    /^\s*(?:provider: github|owner: PersonaCLI|repo: Herta)$/m.test(config)
  ) {
    failures.push(
      "personal configuration must not carry an upstream publication/update feed",
    );
  }
  if (VOICE) {
    if (/^\s*- from:.*(?:data\/voice|voice-clone)/m.test(config))
      failures.push("voice clips in the voice build");
    for (const line of [
      "- from: tts-runtime\n    to: tts-runtime",
      `- from: chat-voice/${VOICE_BUNDLE}\n    to: tts/${VOICE_BUNDLE}`,
      "- from: resources/tts/herta-lexicon-overrides.txt\n    to: tts/herta-lexicon-overrides.txt",
      "- from: resources/licenses/chat-voice-NOTICE.txt\n    to: licenses/chat-voice-NOTICE.txt",
      "- from: chat-voice/THIRD-PARTY-NOTICES.md\n    to: THIRD-PARTY-NOTICES.md",
    ])
      if (!config.replaceAll("\r\n", "\n").includes(line))
        failures.push(`voice build lacks ${line.split("\n")[0]}`);
  } else if (/^\s*- from:.*(?:data\/voice|tts-runtime|chat-voice)/m.test(config))
    failures.push("voice/TTS extraResources enabled");
}

/** Every file under `dir`, relative and slash-separated. */
function listFiles(dir) {
  const files = [];
  walk(dir, (path) => files.push(posix(relative(dir, path))));
  return files.sort();
}
async function checkVoiceBundle(dir, scope) {
  if (!existsSync(join(dir, "manifest.json"))) {
    failures.push(`voice bundle missing: ${scope}`);
    return;
  }
  const result = await verifyBundleDir(dir, VOICE_BUNDLE);
  if (Array.isArray(result))
    for (const problem of result.slice(0, 10))
      failures.push(`voice bundle ${scope}: ${problem}`);
}
const runtimeStage = join(GUI, "tts-runtime");
if (VOICE) {
  const pin = JSON.parse(readFileSync(join(GUI, "package.json"), "utf8"))
    .dependencies?.["sherpa-onnx-node"];
  for (const name of VOICE_WORKER_FILES) {
    const built = join(GUI, "out/main", name);
    if (
      requireFile(built) &&
      sha256(readFileSync(built)) !==
        sha256(readFileSync(join(GUI, "src/main/tts", name)))
    )
      failures.push(`built worker differs from source: ${name}`);
  }
  for (const name of ["sherpa-onnx-node", "sherpa-onnx-win-x64"]) {
    const manifest = join(runtimeStage, name, "package.json");
    if (requireFile(manifest) && JSON.parse(readFileSync(manifest, "utf8")).version !== pin)
      failures.push(`staged ${name} is not the pinned ${pin}`);
  }
  requireFile(join(runtimeStage, "sherpa-onnx-node", "sherpa-onnx.js"));
  requireFile(join(runtimeStage, "sherpa-onnx-win-x64", "sherpa-onnx.node"));
  await checkVoiceBundle(join(GUI, "chat-voice", VOICE_BUNDLE), "staged");
  requireFile(join(GUI, "resources/tts/herta-lexicon-overrides.txt"));
  requireFile(join(GUI, "resources/licenses/chat-voice-NOTICE.txt"));
  // This build ships its own generated notices (scripts/dist-voice.mjs).
  const notices = join(GUI, "chat-voice/THIRD-PARTY-NOTICES.md");
  if (requireFile(notices))
    for (const entry of [
      "sherpa-onnx (neural-voice runtime)",
      "onnxruntime (bundled by sherpa-onnx)",
      "espeak-ng (linked into the neural-voice runtime)",
    ])
      if (!readFileSync(notices, "utf8").includes(entry))
        failures.push(`voice notices lack ${entry}`);
}

walk(join(GUI, "out"), (path) =>
  checkEntry(relative(GUI, path), () => readFileSync(path)),
);
checkMapleLicense(join(GUI, "resources/licenses/MapleMono-OFL.txt"));
checkDisplayFont(
  join(GUI, "src/renderer/assets/fonts/herta-display.woff2"),
  join(GUI, "resources/licenses/NotoSerifSC-OFL.txt"),
);
const builtFonts = new Set();
walk(join(GUI, "out/renderer"), (path) => {
  if (path.endsWith(".woff2")) builtFonts.add(sha256(readFileSync(path)));
});
requireMapleFonts(builtFonts, "renderer output");
for (const name of [
  "resources/herta-icon.png",
  "build/icon.png",
  "build/icon.ico",
]) {
  const path = join(GUI, name);
  if (existsSync(path)) checkEntry(name, () => readFileSync(path));
}

const unpackedFlag = process.argv.indexOf("--unpacked");
if (unpackedFlag !== -1) {
  const argument = process.argv[unpackedFlag + 1];
  if (!argument || argument.startsWith("--")) {
    failures.push("--unpacked requires the win-unpacked directory");
  } else {
    const unpacked = resolve(argument);
    const resources = join(unpacked, "resources");
    checkMapleLicense(join(resources, "licenses/MapleMono-OFL.txt"));
    checkDisplayFont(null, join(resources, "licenses/NotoSerifSC-OFL.txt"));
    requireFile(join(unpacked, "The Herta.exe"));
    requireFile(join(unpacked, "LICENSE.electron.txt"));
    requireFile(join(unpacked, "LICENSES.chromium.html"));
    for (const name of [
      "LICENSE",
      "THIRD-PARTY-NOTICES.md",
      "ASSET_MANIFEST.md",
      "ASSET_AUDIT.md",
      "licenses/atelier-geometric-LICENSE.txt",
    ]) {
      requireFile(join(resources, name));
    }
    if (existsSync(join(resources, "app-update.yml")))
      failures.push("packaged app contains an automatic-update feed");
    if (VOICE) {
      requireFile(join(resources, "licenses/chat-voice-NOTICE.txt"));
      const packedNotices = join(resources, "THIRD-PARTY-NOTICES.md");
      if (
        requireFile(packedNotices) &&
        sha256(readFileSync(packedNotices)) !==
          sha256(readFileSync(join(GUI, "chat-voice/THIRD-PARTY-NOTICES.md")))
      )
        failures.push("packaged notices are not this build's generated notices");
      await checkVoiceBundle(join(resources, "tts", VOICE_BUNDLE), "packaged");
      const override = join(resources, "tts/herta-lexicon-overrides.txt");
      if (
        requireFile(override) &&
        sha256(readFileSync(override)) !==
          sha256(readFileSync(join(GUI, "resources/tts/herta-lexicon-overrides.txt")))
      )
        failures.push("packaged lexicon override differs from source");
      const extra = listFiles(join(resources, "tts")).filter(
        (name) => name !== "herta-lexicon-overrides.txt" && !name.startsWith(`${VOICE_BUNDLE}/`),
      );
      if (extra.length > 0)
        failures.push(`unexpected files under resources/tts: ${extra.slice(0, 5).join(", ")}`);
      const staged = listFiles(runtimeStage);
      const packed = listFiles(join(resources, "tts-runtime"));
      if (staged.length === 0 || staged.join("\n") !== packed.join("\n"))
        failures.push("packaged speech runtime file list differs from the staged runtime");
      else
        for (const name of staged)
          if (
            sha256(readFileSync(join(runtimeStage, name))) !==
            sha256(readFileSync(join(resources, "tts-runtime", name)))
          )
            failures.push(`packaged speech runtime differs: ${name}`);
    } else if (existsSync(join(resources, "tts")) || existsSync(join(resources, "tts-runtime")))
      failures.push("speech resources in the default personal build");
    walk(resources, (path) => {
      if (!path.endsWith("app.asar"))
        checkEntry(relative(unpacked, path), () => readFileSync(path));
    });
    const archive = join(resources, "app.asar");
    if (requireFile(archive)) {
      try {
        // Resolve an already locked electron-builder dependency through its
        // owner; no extra package installation or lockfile change is needed.
        const require = createRequire(import.meta.url);
        const builderRequire = createRequire(
          require.resolve("electron-builder/package.json"),
        );
        const appBuilderRequire = createRequire(
          builderRequire.resolve("app-builder-lib/package.json"),
        );
        const asar = appBuilderRequire("@electron/asar");
        const entries = asar.listPackage(archive);
        if (!entries.some(name => posix(name).replace(/^\//, "") === "out/main/chat-storage-worker.js")) failures.push("Storage scan worker missing from app.asar");
        const packedFonts = new Set();
        for (const name of entries) {
          const nativeFile = name.replace(/^[\\/]/, "");
          const file = posix(name).replace(/^\//, "");
          if (asar.statFile(archive, nativeFile).files) continue;
          checkEntry(file, () => asar.extractFile(archive, nativeFile));
          if (file.endsWith(".woff2"))
            packedFonts.add(sha256(asar.extractFile(archive, nativeFile)));
        }
        requireMapleFonts(packedFonts, "app.asar");
        if (VOICE)
          for (const name of VOICE_WORKER_FILES) {
            if (!entries.some((entry) => posix(entry).replace(/^\//, "") === `out/main/${name}`))
              failures.push(`voice worker missing from app.asar: ${name}`);
            else if (
              sha256(asar.extractFile(archive, join("out", "main", name))) !==
              sha256(readFileSync(join(GUI, "src/main/tts", name)))
            )
              failures.push(`packaged voice worker differs from source: ${name}`);
          }
        console.log(
          `[personal-payload] inspected ${entries.length} archive entries at ${unpacked}`,
        );
      } catch (error) {
        failures.push(
          `archive inspection failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }
}

if (failures.length > 0) {
  console.error(
    `[personal-payload] FAILED (${failures.length})\n${failures.map((line) => `  ${line}`).join("\n")}`,
  );
  process.exit(1);
}
console.log(
  VOICE
    ? "[personal-payload] PASS (voice build): personal identity, notices, geometry provenance, hash-checked chat-reading runtime/model/override only, and absence of voice clips/3D/upstream artwork payload"
    : "[personal-payload] PASS: personal identity, notices, geometry provenance, and absence of voice/TTS/3D/upstream artwork payload",
);
