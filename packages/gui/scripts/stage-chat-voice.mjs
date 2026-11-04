/**
 * Stage the upstream `herta-best-e72` voice bundle for the PERSONAL voice
 * build (R155; scripts/dist-voice.mjs). The default/public build does not run
 * this and carries no model.
 *
 *   node scripts/stage-chat-voice.mjs --archive <herta-best-e72.tar.gz>
 *   node scripts/stage-chat-voice.mjs          # cache, else the pinned download
 *
 * The archive must match the byte count and SHA-256 pinned in
 * src/main/tts/tts-release.ts BEFORE anything is extracted. It is unpacked by
 * the system tar into a fresh directory, and every file is then checked
 * against the bundle's own manifest (size + SHA-256): no link, no extra file,
 * nothing outside the bundle. Only then does the directory replace
 * `chat-voice/<bundle id>`. The bundle's bytes are never modified; the
 * app's pronunciation fixes live beside it (resources/tts).
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const GUI = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const STAGE_ROOT = join(GUI, "chat-voice");
const CACHE = join(GUI, "node_modules", ".tts-fetch");
const fail = (message) => { console.error(`[stage-chat-voice] ${message}`); process.exit(1); };

function pinned() {
  const release = readFileSync(join(GUI, "src/main/tts/tts-release.ts"), "utf8");
  const path = readFileSync(join(GUI, "src/main/tts/tts-path.ts"), "utf8");
  const id = /export const TTS_BUNDLE_ID = "([a-z0-9-]+)";/.exec(path)?.[1];
  const bytes = /export const TTS_ARCHIVE_BYTES = ([0-9_]+);/.exec(release)?.[1];
  const sha256 = /export const TTS_ARCHIVE_SHA256 =\s*"([0-9a-f]{64})";/.exec(release)?.[1];
  if (!id || !bytes || !sha256) fail("cannot read the pinned archive constants");
  return { id, bytes: Number(bytes.replaceAll("_", "")), sha256,
    url: `https://github.com/PersonaCLI/Herta/releases/download/voice-${id}/${id}.tar.gz` };
}
const hashFile = (file) => new Promise((done, reject) => {
  const hash = createHash("sha256");
  createReadStream(file).on("data", (chunk) => hash.update(chunk)).on("error", reject).on("end", () => done(hash.digest("hex")));
});
async function verifyArchive(file, pin) {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size !== pin.bytes) return `size ${stat.size}, expected ${pin.bytes}`;
  const digest = await hashFile(file);
  return digest === pin.sha256 ? null : `sha256 ${digest}, expected ${pin.sha256}`;
}
/** The staged directory, file by file, against the manifest it carries. */
export async function verifyBundleDir(root, expectedId) {
  const problems = [];
  const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));
  if (manifest.release !== expectedId || !Array.isArray(manifest.files) || manifest.files.length === 0) return ["manifest does not describe the pinned bundle"];
  const listed = new Map();
  for (const entry of manifest.files) {
    const parts = typeof entry?.path === "string" ? entry.path.split("/") : [];
    if (!parts.length || parts.some((part) => part === "" || part === "." || part === "..") || !Number.isSafeInteger(entry.bytes) || !/^[0-9a-f]{64}$/.test(entry.sha256 ?? ""))
      problems.push(`unsafe manifest entry ${JSON.stringify(entry?.path)}`);
    else listed.set(parts.join("/"), entry);
  }
  const seen = new Set();
  const walk = (dir) => {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, item.name), rel = relative(root, path).split("\\").join("/");
      if (item.isSymbolicLink() || lstatSync(path).isSymbolicLink()) problems.push(`link ${rel}`);
      else if (item.isDirectory()) walk(path);
      else if (rel !== "manifest.json") { seen.add(rel); if (!listed.has(rel)) problems.push(`unlisted ${rel}`); }
    }
  };
  walk(root);
  for (const [rel, entry] of listed) {
    if (!seen.has(rel)) { problems.push(`missing ${rel}`); continue; }
    const file = join(root, ...rel.split("/"));
    if (lstatSync(file).size !== entry.bytes) problems.push(`size ${rel}`);
    else if ((await hashFile(file)) !== entry.sha256) problems.push(`sha256 ${rel}`);
  }
  return problems.length ? problems : { files: listed.size, bytes: [...listed.values()].reduce((sum, entry) => sum + entry.bytes, 0) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const pin = pinned();
  const flag = process.argv.indexOf("--archive");
  let archive = flag === -1 ? join(CACHE, `${pin.id}.tar.gz`) : process.argv[flag + 1];
  if (!archive || archive.startsWith("--")) fail("--archive needs a file");
  archive = resolve(archive);
  if (!existsSync(archive)) {
    if (flag !== -1) fail(`archive not found: ${archive}`);
    console.log(`[stage-chat-voice] downloading ${pin.url}`);
    const response = await fetch(pin.url);
    if (!response.ok) fail(`download failed: HTTP ${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    mkdirSync(CACHE, { recursive: true });
    writeFileSync(`${archive}.part`, bytes);
    const problem = await verifyArchive(`${archive}.part`, pin);
    if (problem) { rmSync(`${archive}.part`, { force: true }); fail(`downloaded archive rejected: ${problem}`); }
    renameSync(`${archive}.part`, archive);
  }
  const problem = await verifyArchive(archive, pin);
  if (problem) fail(`archive rejected: ${problem}`);

  const target = join(STAGE_ROOT, pin.id), incoming = join(STAGE_ROOT, `.incoming-${process.pid}`);
  for (const path of [target, incoming]) {
    const rel = relative(GUI, path);
    if (!rel || isAbsolute(rel) || rel.startsWith("..") || !rel.startsWith("chat-voice")) fail(`refusing to touch ${path}`);
  }
  rmSync(incoming, { recursive: true, force: true });
  mkdirSync(incoming, { recursive: true });
  try {
    execFileSync(process.platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar",
      ["-xzf", archive, "-C", incoming], { stdio: ["ignore", "ignore", "inherit"] });
    const result = await verifyBundleDir(incoming, pin.id);
    if (Array.isArray(result)) fail(`extracted bundle rejected (${result.length}): ${result.slice(0, 5).join("; ")}`);
    rmSync(target, { recursive: true, force: true });
    renameSync(incoming, target);
    console.log(`[stage-chat-voice] staged ${pin.id}: ${result.files} files, ${result.bytes} bytes + manifest, archive ${pin.sha256.slice(0, 12)}… at ${relative(GUI, target)}`);
  } finally {
    rmSync(incoming, { recursive: true, force: true });
  }
}
