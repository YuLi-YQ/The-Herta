#!/usr/bin/env node
/**
 * R193: build-side tool for sealed voice packs. The format and its checks live
 * in src/main/tts/sealed-voice-pack.ts, which this script loads directly
 * (Node 22.18 or newer strips the types).
 *
 *   node scripts/seal-voice-pack.mjs keygen <dir>
 *     Writes voice-pack-keys.app.json (what a build embeds: point
 *     HERTA_VOICE_PACK_KEYS at it when building) and voice-pack-keys.build.json
 *     (adds the signing key; it never leaves the build machine) into <dir>,
 *     which must lie outside the repository. Never overwrites a key file.
 *
 *   node scripts/seal-voice-pack.mjs seal <model-dir> <out.hvpack>
 *       --keys <voice-pack-keys.build.json> --pack <id> --kind <kokoro|vits-zh>
 *     Seals every file under <model-dir>. <out> must not exist yet.
 *
 *   node scripts/seal-voice-pack.mjs check <file.hvpack>
 *       --keys <voice-pack-keys.app.json> --pack <id> --kind <kind> [--decrypt]
 *     The header check the application runs. --decrypt also decrypts every
 *     file into a temporary directory (removed again) and checks each one.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  generateSealedPackKeys,
  inspectSealedPack,
  materializeSealedPack,
  parseSealedPackKeys,
  parseSealedPackSigningKeys,
  sealVoicePack,
} from "../src/main/tts/sealed-voice-pack.ts";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const USAGE = `usage:
  node scripts/seal-voice-pack.mjs keygen <dir outside the repository>
  node scripts/seal-voice-pack.mjs seal <model-dir> <out.hvpack> --keys <build key file> --pack <id> --kind <kind>
  node scripts/seal-voice-pack.mjs check <file.hvpack> --keys <app key file> --pack <id> --kind <kind> [--decrypt]`;

function usage(message) {
  if (message) console.error(message);
  console.error(USAGE);
  process.exit(2);
}

/** `--name value` pairs and bare `--flag`s; everything else is positional. */
function parseArgs(args, valued, flags) {
  const named = {};
  const positional = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg.startsWith("--")) {
      const name = arg.slice(2);
      if (flags.includes(name)) named[name] = true;
      else if (valued.includes(name) && i + 1 < args.length)
        named[name] = args[++i];
      else usage(`unknown or incomplete option ${arg}`);
    } else positional.push(arg);
  }
  return { named, positional };
}

function insideRepo(path) {
  const rel = relative(repo, resolve(path));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function required(named, names) {
  for (const name of names)
    if (typeof named[name] !== "string") usage(`--${name} is required`);
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (command === "keygen") {
    const { positional } = parseArgs(rest, [], []);
    if (positional.length !== 1) usage();
    const dir = resolve(positional[0]);
    if (insideRepo(dir))
      throw new Error("keep the key files outside the repository");
    const appFile = join(dir, "voice-pack-keys.app.json");
    const buildFile = join(dir, "voice-pack-keys.build.json");
    if (existsSync(appFile) || existsSync(buildFile))
      throw new Error(`key files already exist in ${dir}`);
    mkdirSync(dir, { recursive: true });
    const { app, build } = generateSealedPackKeys();
    writeFileSync(buildFile, `${JSON.stringify(build, null, 2)}\n`, {
      flag: "wx",
    });
    writeFileSync(appFile, `${JSON.stringify(app, null, 2)}\n`, { flag: "wx" });
    console.log(`build key file (signing key; stays here): ${buildFile}`);
    console.log(
      `application key file (set HERTA_VOICE_PACK_KEYS to it when building): ${appFile}`,
    );
    return;
  }
  if (command === "seal") {
    const { named, positional } = parseArgs(rest, ["keys", "pack", "kind"], []);
    if (positional.length !== 2) usage();
    required(named, ["keys", "pack", "kind"]);
    const keys = parseSealedPackSigningKeys(readJson(named.keys));
    const [dir, out] = positional;
    const result = await sealVoicePack({
      dir,
      out,
      pack: named.pack,
      kind: named.kind,
      keys,
    });
    console.log(
      JSON.stringify(
        { out: resolve(out), pack: named.pack, kind: named.kind, ...result },
        null,
        2,
      ),
    );
    return;
  }
  if (command === "check") {
    const { named, positional } = parseArgs(
      rest,
      ["keys", "pack", "kind"],
      ["decrypt"],
    );
    if (positional.length !== 1) usage();
    required(named, ["keys", "pack", "kind"]);
    const keys = parseSealedPackKeys(readJson(named.keys));
    const file = positional[0];
    const expect = { pack: named.pack, kind: named.kind };
    const info = inspectSealedPack(file, keys, expect);
    const summary = {
      file: resolve(file),
      pack: info.header.pack,
      kind: info.header.kind,
      files: info.header.files.length,
      plaintextBytes: info.header.files.reduce(
        (sum, entry) => sum + entry.size,
        0,
      ),
      bytes: info.bytes,
      decrypted: false,
    };
    if (named.decrypt === true) {
      const dest = mkdtempSync(join(tmpdir(), "herta-voice-pack-check-"));
      try {
        await materializeSealedPack(file, keys, expect, dest);
        summary.decrypted = true;
      } finally {
        rmSync(dest, { recursive: true, force: true });
      }
    }
    console.log(JSON.stringify(summary, null, 2));
    return;
  }
  usage(command === undefined ? undefined : `unknown command ${command}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
