/**
 * R193: a sealed voice pack — one file that carries a voice model's directory
 * encrypted, so a public installer can ship the default voice without its
 * weights lying on disk in the clear (R191).
 *
 * Layout (integers little-endian):
 *
 *   0       8 bytes  magic "HVPACK01"
 *   8       4 bytes  header length N (2 .. 1 MiB)
 *   12      N bytes  header, UTF-8 JSON (`SealedPackHeader`)
 *   12+N   64 bytes  Ed25519 signature over SIGNING_CONTEXT || bytes [0, 12+N)
 *   then every file's ciphertext back to back, in header order; the file
 *   ends exactly after the last one.
 *
 * Each file is AES-256-GCM under a random per-pack content key, with its own
 * 12-byte IV and the pack id plus the file's path as additional data. The
 * header records the IV, the tag, the ciphertext's SHA-256 and the plaintext's
 * size and SHA-256. The content key is itself sealed with AES-256-GCM under a
 * wrap key the application carries (`key.id` names it). The signature covers
 * the header and the header covers every ciphertext byte through its hash, so
 * a reader that has checked the signature can trust the rest of the file in
 * one streaming pass.
 *
 * What this protects: the files at rest in the installer and the install
 * directory, and where a pack came from — only the build machine holds the
 * signing key. What it cannot protect: the application holds the wrap key, so
 * whoever takes the application apart can decrypt the pack. Describe it as
 * "encrypted in the installer, no separate model download" (R191), never as
 * copy protection.
 *
 * Only `node:` imports: `scripts/seal-voice-pack.mjs` loads this file as is
 * (Node strips the types).
 */
import type { KeyObject } from "node:crypto";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign,
  verify,
} from "node:crypto";
import { closeSync, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { lstat, mkdir, open, readdir, rename, rm } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

export const SEALED_PACK_EXTENSION = ".hvpack";
export const SEALED_PACK_MAGIC = Buffer.from("HVPACK01", "latin1");
export const SEALED_PACK_SIGNING_CONTEXT = Buffer.from(
  "herta-voice-pack/1\0",
  "latin1",
);
export const SEALED_PACK_KEYS_FORMAT = "herta-voice-pack-keys/1";
export const SEALED_PACK_LIMITS = Object.freeze({
  headerBytes: 1024 * 1024,
  files: 4096,
  totalBytes: 4 * 1024 ** 3,
  pathChars: 240,
  depth: 8,
});
const PREFIX_BYTES = 12;
const SIGNATURE_BYTES = 64;
const CHUNK_BYTES = 1024 * 1024;

export interface SealedPackFile {
  /** Relative, "/"-separated; see `validPackPath`. */
  readonly path: string;
  /** Plaintext bytes (GCM keeps the ciphertext the same length). */
  readonly size: number;
  readonly sha256: string;
  readonly cipherSha256: string;
  readonly iv: string;
  readonly tag: string;
}

export interface SealedPackHeader {
  readonly format: 1;
  readonly pack: string;
  /** The model layout the pack holds ("kokoro", "vits-zh", …); the reader names the one it expects. */
  readonly kind: string;
  /** Which public key verifies the signature. */
  readonly signer: string;
  /** The content key, sealed under the wrap key `id`. */
  readonly key: {
    readonly id: string;
    readonly iv: string;
    readonly tag: string;
    readonly sealed: string;
  };
  readonly files: readonly SealedPackFile[];
}

/** What a reader needs: wrap keys (AES-256) and Ed25519 public keys, by id. */
export interface SealedPackKeys {
  readonly wrapKeys: ReadonlyMap<string, Buffer>;
  readonly publicKeys: ReadonlyMap<string, KeyObject>;
}

/** The build machine's set: the same plus the signing keys. */
export interface SealedPackSigningKeys extends SealedPackKeys {
  readonly signingKeys: ReadonlyMap<string, KeyObject>;
}

export interface SealedPackExpectation {
  readonly pack: string;
  readonly kind: string;
  /** Paths the pack must hold: the layout the worker loads. */
  readonly files?: readonly string[];
  /** Directories the pack must hold at least one file under. */
  readonly dirs?: readonly string[];
}

export interface SealedPackInfo {
  readonly header: SealedPackHeader;
  /** Where the first file's ciphertext starts. */
  readonly dataOffset: number;
  /** The whole file's size. */
  readonly bytes: number;
}

function fail(reason: string): never {
  throw new Error(`sealed voice pack: ${reason}`);
}

const KEY_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
const PACK_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const KIND = /^[a-z][a-z0-9-]{0,31}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
/**
 * ASCII only, no backslash or colon, no leading dot (so never "." or ".."), and
 * no space or dot at either end, which Windows would drop. A space inside a
 * name is allowed: espeak-ng-data ships `voices/!v/Mr serious`.
 */
const SEGMENT = /^[A-Za-z0-9!_+-](?:[A-Za-z0-9!_+. -]{0,126}[A-Za-z0-9!_+-])?$/;
/** Names Windows reserves for devices, with or without an extension. */
const RESERVED = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i;

/** A path a pack may hold: relative, "/"-separated, at most `depth` plain segments. */
export function validPackPath(path: unknown): path is string {
  if (
    typeof path !== "string" ||
    path.length === 0 ||
    path.length > SEALED_PACK_LIMITS.pathChars
  ) {
    return false;
  }
  const parts = path.split("/");
  return (
    parts.length <= SEALED_PACK_LIMITS.depth &&
    parts.every(
      (part) =>
        SEGMENT.test(part) && !part.endsWith(".") && !RESERVED.test(part),
    )
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
  what: string,
): void {
  const own = Object.keys(value);
  if (own.length !== keys.length || own.some((key) => !keys.includes(key))) {
    fail(`unexpected fields in the ${what}`);
  }
}

/** Canonical base64 of exactly `length` bytes. */
function bytesOf(value: unknown, length: number, what: string): Buffer {
  if (typeof value !== "string" || !BASE64.test(value)) fail(`bad ${what}`);
  const bytes = Buffer.from(value, "base64");
  if (bytes.length !== length || bytes.toString("base64") !== value) {
    fail(`bad ${what}`);
  }
  return bytes;
}

/** The reader's rules for a header; the writer holds itself to the same ones. */
function validateHeader(value: unknown): SealedPackHeader {
  if (!isRecord(value)) fail("bad header");
  exactKeys(
    value,
    ["format", "pack", "kind", "signer", "key", "files"],
    "header",
  );
  if (value.format !== 1) fail("unsupported format");
  if (typeof value.pack !== "string" || !PACK_ID.test(value.pack)) {
    fail("bad pack id");
  }
  if (typeof value.kind !== "string" || !KIND.test(value.kind)) {
    fail("bad model kind");
  }
  if (typeof value.signer !== "string" || !KEY_ID.test(value.signer)) {
    fail("bad signer id");
  }
  const key = value.key;
  if (!isRecord(key)) fail("bad key block");
  exactKeys(key, ["id", "iv", "tag", "sealed"], "key block");
  if (typeof key.id !== "string" || !KEY_ID.test(key.id)) fail("bad key id");
  bytesOf(key.iv, 12, "key iv");
  bytesOf(key.tag, 16, "key tag");
  bytesOf(key.sealed, 32, "sealed key");
  const files = value.files;
  if (
    !Array.isArray(files) ||
    files.length === 0 ||
    files.length > SEALED_PACK_LIMITS.files
  ) {
    fail("bad file list");
  }
  // Paths compare case-insensitively: they land on a Windows file system.
  const seen = new Set<string>();
  const dirs = new Set<string>();
  let total = 0;
  for (const file of files) {
    if (!isRecord(file)) fail("bad file entry");
    exactKeys(
      file,
      ["path", "size", "sha256", "cipherSha256", "iv", "tag"],
      "file entry",
    );
    if (!validPackPath(file.path)) fail("bad file path");
    if (
      typeof file.size !== "number" ||
      !Number.isSafeInteger(file.size) ||
      file.size < 0
    ) {
      fail("bad file size");
    }
    if (
      typeof file.sha256 !== "string" ||
      !HEX64.test(file.sha256) ||
      typeof file.cipherSha256 !== "string" ||
      !HEX64.test(file.cipherSha256)
    ) {
      fail("bad file hash");
    }
    bytesOf(file.iv, 12, "file iv");
    bytesOf(file.tag, 16, "file tag");
    const folded = file.path.toLowerCase();
    if (seen.has(folded)) fail("duplicate file path");
    seen.add(folded);
    const parts = folded.split("/");
    for (let i = 1; i < parts.length; i += 1) {
      dirs.add(parts.slice(0, i).join("/"));
    }
    total += file.size;
    if (total > SEALED_PACK_LIMITS.totalBytes) fail("pack too large");
  }
  for (const dir of dirs) {
    if (seen.has(dir)) fail("a file path is also a directory");
  }
  return value as unknown as SealedPackHeader;
}

function keyAad(pack: string): Buffer {
  return Buffer.concat([SEALED_PACK_MAGIC, Buffer.from(pack, "utf8")]);
}

function fileAad(pack: string, path: string): Buffer {
  return Buffer.concat([
    SEALED_PACK_MAGIC,
    Buffer.from(pack, "utf8"),
    Buffer.from([0]),
    Buffer.from(path, "utf8"),
  ]);
}

function readAt(fd: number, position: number, length: number): Buffer {
  const out = Buffer.alloc(length);
  for (let done = 0; done < length; ) {
    const n = readSync(fd, out, done, length - done, position + done);
    if (n === 0) fail("truncated");
    done += n;
  }
  return out;
}

function inspectOpen(
  fd: number,
  keys: SealedPackKeys,
  expect: SealedPackExpectation,
): SealedPackInfo {
  const stat = fstatSync(fd);
  if (!stat.isFile()) fail("not a plain file");
  const bytes = stat.size;
  if (bytes < PREFIX_BYTES + 2 + SIGNATURE_BYTES) fail("truncated");
  const prefix = readAt(fd, 0, PREFIX_BYTES);
  if (!prefix.subarray(0, 8).equals(SEALED_PACK_MAGIC)) {
    fail("not a sealed voice pack");
  }
  const headerBytes = prefix.readUInt32LE(8);
  if (headerBytes < 2 || headerBytes > SEALED_PACK_LIMITS.headerBytes) {
    fail("bad header length");
  }
  const dataOffset = PREFIX_BYTES + headerBytes + SIGNATURE_BYTES;
  if (dataOffset > bytes) fail("truncated");
  const head = readAt(fd, PREFIX_BYTES, headerBytes);
  const signature = readAt(fd, PREFIX_BYTES + headerBytes, SIGNATURE_BYTES);
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(head));
  } catch {
    fail("bad header");
  }
  // The header names its signer, so that one field is read before the
  // signature is checked; nothing else in it is used until the signature holds.
  const signer =
    isRecord(parsed) && typeof parsed.signer === "string"
      ? keys.publicKeys.get(parsed.signer)
      : undefined;
  if (signer === undefined) fail("unknown signer");
  if (
    !verify(
      null,
      Buffer.concat([SEALED_PACK_SIGNING_CONTEXT, prefix, head]),
      signer,
      signature,
    )
  ) {
    fail("the signature does not match");
  }
  const header = validateHeader(parsed);
  if (header.pack !== expect.pack) fail("a different pack");
  if (header.kind !== expect.kind) fail("a different model kind");
  if (!keys.wrapKeys.has(header.key.id)) fail("unknown wrap key");
  const paths = new Set(header.files.map((file) => file.path));
  for (const required of expect.files ?? []) {
    if (!paths.has(required)) fail(`no ${required} in the pack`);
  }
  for (const dir of expect.dirs ?? []) {
    if (!header.files.some((file) => file.path.startsWith(`${dir}/`))) {
      fail(`no ${dir}/ in the pack`);
    }
  }
  const total = header.files.reduce((sum, file) => sum + file.size, 0);
  if (dataOffset + total > bytes) fail("truncated");
  if (dataOffset + total < bytes) fail("trailing bytes");
  return { header, dataOffset, bytes };
}

/**
 * Check a pack without decrypting it: a plain file, this build's signer, the
 * expected pack, kind and layout, and a length that matches the header. Cheap
 * (one header read), so it serves the synthesizer's bundle probes; the bytes
 * of each file are checked when the pack is materialized.
 */
export function inspectSealedPack(
  file: string,
  keys: SealedPackKeys,
  expect: SealedPackExpectation,
): SealedPackInfo {
  const stat = lstatSync(file);
  if (stat.isSymbolicLink() || !stat.isFile()) fail("not a plain file");
  const fd = openSync(file, "r");
  try {
    return inspectOpen(fd, keys, expect);
  } finally {
    closeSync(fd);
  }
}

function unwrapContentKey(
  header: SealedPackHeader,
  keys: SealedPackKeys,
): Buffer {
  const wrap = keys.wrapKeys.get(header.key.id);
  if (wrap === undefined) fail("unknown wrap key");
  const decipher = createDecipheriv(
    "aes-256-gcm",
    wrap,
    Buffer.from(header.key.iv, "base64"),
  );
  decipher.setAAD(keyAad(header.pack));
  decipher.setAuthTag(Buffer.from(header.key.tag, "base64"));
  try {
    return Buffer.concat([
      decipher.update(Buffer.from(header.key.sealed, "base64")),
      decipher.final(),
    ]);
  } catch {
    fail("the content key does not open with this build's key");
  }
}

async function writeAll(out: FileHandle, data: Buffer): Promise<void> {
  for (let done = 0; done < data.length; ) {
    const { bytesWritten } = await out.write(data, done, data.length - done);
    done += bytesWritten;
  }
}

async function decryptInto(
  source: FileHandle,
  offset: number,
  entry: SealedPackFile,
  key: Buffer,
  pack: string,
  target: string,
  signal: AbortSignal | undefined,
): Promise<void> {
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(entry.iv, "base64"),
  );
  decipher.setAAD(fileAad(pack, entry.path));
  decipher.setAuthTag(Buffer.from(entry.tag, "base64"));
  const cipherHash = createHash("sha256");
  const plainHash = createHash("sha256");
  const out = await open(target, "wx");
  try {
    const chunk = Buffer.allocUnsafe(
      Math.max(1, Math.min(CHUNK_BYTES, entry.size)),
    );
    for (let done = 0; done < entry.size; ) {
      signal?.throwIfAborted();
      const { bytesRead } = await source.read(
        chunk,
        0,
        Math.min(chunk.length, entry.size - done),
        offset + done,
      );
      if (bytesRead === 0) fail("truncated");
      const piece = chunk.subarray(0, bytesRead);
      cipherHash.update(piece);
      const plain = decipher.update(piece);
      plainHash.update(plain);
      await writeAll(out, plain);
      done += bytesRead;
    }
    if (cipherHash.digest("hex") !== entry.cipherSha256) {
      fail(`${entry.path} changed after signing`);
    }
    let last: Buffer;
    try {
      last = decipher.final();
    } catch {
      fail(`${entry.path} does not decrypt`);
    }
    plainHash.update(last);
    await writeAll(out, last);
    if (plainHash.digest("hex") !== entry.sha256) {
      fail(`${entry.path} does not match its hash`);
    }
  } finally {
    await out.close();
  }
}

/**
 * Decrypt a pack into `dest` — an existing, empty, plain directory the caller
 * owns and removes again when this throws (plaintext of a file that failed its
 * checks may already be on disk). The header is read and checked again here,
 * on the same open file the bytes are then streamed from; every file is
 * checked against the signed ciphertext hash, its GCM tag and its plaintext
 * hash. `signal` stops it between chunks.
 */
export async function materializeSealedPack(
  file: string,
  keys: SealedPackKeys,
  expect: SealedPackExpectation,
  dest: string,
  signal?: AbortSignal,
): Promise<SealedPackInfo> {
  signal?.throwIfAborted();
  const link = await lstat(file);
  if (link.isSymbolicLink() || !link.isFile()) fail("not a plain file");
  const target = await lstat(dest);
  if (target.isSymbolicLink() || !target.isDirectory()) {
    fail("the destination is not a plain directory");
  }
  if ((await readdir(dest)).length > 0) fail("the destination is not empty");
  const base = resolve(dest);
  const handle = await open(file, "r");
  try {
    const info = inspectOpen(handle.fd, keys, expect);
    const key = unwrapContentKey(info.header, keys);
    try {
      let offset = info.dataOffset;
      for (const entry of info.header.files) {
        signal?.throwIfAborted();
        const path = resolve(base, ...entry.path.split("/"));
        const rel = relative(base, path);
        if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) {
          fail("bad file path");
        }
        await mkdir(dirname(path), { recursive: true });
        await decryptInto(
          handle,
          offset,
          entry,
          key,
          info.header.pack,
          path,
          signal,
        );
        offset += entry.size;
      }
    } finally {
      key.fill(0);
    }
    return info;
  } finally {
    await handle.close();
  }
}

/** Every plain file under `root`, sorted, as pack paths; a link or a device fails. */
async function listModelFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (rel: string): Promise<void> => {
    const at = rel === "" ? root : join(root, ...rel.split("/"));
    const entries = await readdir(at, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const path = rel === "" ? entry.name : `${rel}/${entry.name}`;
      if (entry.isSymbolicLink()) fail(`${path} is a link`);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) out.push(path);
      else fail(`${path} is not a plain file`);
    }
  };
  await walk("");
  return out;
}

function onlyId(
  map: ReadonlyMap<string, unknown>,
  chosen: string | undefined,
  what: string,
): string {
  if (chosen !== undefined) {
    if (!map.has(chosen)) fail(`no ${what} ${chosen}`);
    return chosen;
  }
  if (map.size !== 1) fail(`name the ${what} to use`);
  return [...map.keys()][0] as string;
}

/**
 * Build side: seal every file under `dir` into `out` (which must not exist
 * yet, nor lie inside `dir`). Files are streamed, never held whole; the
 * ciphertext goes to `<out>.data.part` first, then the signed header and the
 * data are assembled in `<out>.part`, which is renamed into place.
 */
export async function sealVoicePack(options: {
  readonly dir: string;
  readonly out: string;
  readonly pack: string;
  readonly kind: string;
  readonly keys: SealedPackSigningKeys;
  readonly wrapKeyId?: string;
  readonly signerId?: string;
}): Promise<{
  readonly bytes: number;
  readonly sha256: string;
  readonly files: number;
}> {
  const { dir, out, pack, kind, keys } = options;
  if (!PACK_ID.test(pack)) fail("bad pack id");
  if (!KIND.test(kind)) fail("bad model kind");
  const wrapKeyId = onlyId(keys.wrapKeys, options.wrapKeyId, "wrap key");
  const signerId = onlyId(keys.signingKeys, options.signerId, "signing key");
  const wrapKey = keys.wrapKeys.get(wrapKeyId) as Buffer;
  const signingKey = keys.signingKeys.get(signerId) as KeyObject;
  const source = await lstat(dir);
  if (source.isSymbolicLink() || !source.isDirectory()) {
    fail("the model directory is not a plain directory");
  }
  const inside = relative(resolve(dir), resolve(out));
  if (!inside.startsWith("..") && !isAbsolute(inside)) {
    fail("the output lies inside the model directory");
  }
  const exists = await lstat(out).then(
    () => true,
    () => false,
  );
  if (exists) fail("the output already exists");
  const paths = await listModelFiles(dir);
  for (const path of paths) {
    if (!validPackPath(path)) fail(`${path} cannot be packed (name)`);
  }
  const dataPart = `${out}.data.part`;
  const part = `${out}.part`;
  const contentKey = randomBytes(32);
  try {
    const entries: SealedPackFile[] = [];
    const data = await open(dataPart, "wx");
    try {
      const chunk = Buffer.allocUnsafe(CHUNK_BYTES);
      for (const path of paths) {
        const iv = randomBytes(12);
        const cipher = createCipheriv("aes-256-gcm", contentKey, iv);
        cipher.setAAD(fileAad(pack, path));
        const plainHash = createHash("sha256");
        const cipherHash = createHash("sha256");
        const input = await open(join(dir, ...path.split("/")), "r");
        let size = 0;
        try {
          for (;;) {
            const { bytesRead } = await input.read(
              chunk,
              0,
              chunk.length,
              null,
            );
            if (bytesRead === 0) break;
            const piece = chunk.subarray(0, bytesRead);
            plainHash.update(piece);
            const sealed = cipher.update(piece);
            cipherHash.update(sealed);
            await writeAll(data, sealed);
            size += bytesRead;
          }
        } finally {
          await input.close();
        }
        const tail = cipher.final();
        if (tail.length > 0) {
          cipherHash.update(tail);
          await writeAll(data, tail);
        }
        entries.push({
          path,
          size,
          sha256: plainHash.digest("hex"),
          cipherSha256: cipherHash.digest("hex"),
          iv: iv.toString("base64"),
          tag: cipher.getAuthTag().toString("base64"),
        });
      }
    } finally {
      await data.close();
    }
    const wrapIv = randomBytes(12);
    const wrapper = createCipheriv("aes-256-gcm", wrapKey, wrapIv);
    wrapper.setAAD(keyAad(pack));
    const sealedKey = Buffer.concat([
      wrapper.update(contentKey),
      wrapper.final(),
    ]);
    const header = validateHeader({
      format: 1,
      pack,
      kind,
      signer: signerId,
      key: {
        id: wrapKeyId,
        iv: wrapIv.toString("base64"),
        tag: wrapper.getAuthTag().toString("base64"),
        sealed: sealedKey.toString("base64"),
      },
      files: entries,
    });
    const head = Buffer.from(JSON.stringify(header), "utf8");
    if (head.length > SEALED_PACK_LIMITS.headerBytes) fail("header too large");
    const prefix = Buffer.alloc(PREFIX_BYTES);
    SEALED_PACK_MAGIC.copy(prefix, 0);
    prefix.writeUInt32LE(head.length, 8);
    const signature = sign(
      null,
      Buffer.concat([SEALED_PACK_SIGNING_CONTEXT, prefix, head]),
      signingKey,
    );
    const whole = createHash("sha256");
    let bytes = 0;
    const target = await open(part, "wx");
    try {
      for (const piece of [prefix, head, signature]) {
        whole.update(piece);
        await writeAll(target, piece);
        bytes += piece.length;
      }
      const sealedData = await open(dataPart, "r");
      try {
        const chunk = Buffer.allocUnsafe(CHUNK_BYTES);
        for (;;) {
          const { bytesRead } = await sealedData.read(
            chunk,
            0,
            chunk.length,
            null,
          );
          if (bytesRead === 0) break;
          const piece = chunk.subarray(0, bytesRead);
          whole.update(piece);
          await writeAll(target, piece);
          bytes += bytesRead;
        }
      } finally {
        await sealedData.close();
      }
      await target.sync();
    } finally {
      await target.close();
    }
    await rename(part, out);
    return { bytes, sha256: whole.digest("hex"), files: entries.length };
  } catch (error) {
    await rm(part, { force: true });
    throw error;
  } finally {
    contentKey.fill(0);
    await rm(dataPart, { force: true });
  }
}

function entriesOf(value: unknown, what: string): [string, unknown][] {
  if (!isRecord(value)) fail(`bad ${what}`);
  const list = Object.entries(value);
  if (
    list.length === 0 ||
    list.length > 8 ||
    list.some(([id]) => !KEY_ID.test(id))
  ) {
    fail(`bad ${what}`);
  }
  return list;
}

function parseKeyFile(value: unknown, signing: boolean): SealedPackSigningKeys {
  if (!isRecord(value) || value.format !== SEALED_PACK_KEYS_FORMAT) {
    fail("not a voice pack key file");
  }
  exactKeys(
    value,
    signing
      ? ["format", "wrapKeys", "publicKeys", "signingKeys"]
      : ["format", "wrapKeys", "publicKeys"],
    signing ? "build key file" : "application key file",
  );
  const wrapKeys = new Map<string, Buffer>();
  for (const [id, raw] of entriesOf(value.wrapKeys, "wrap keys")) {
    wrapKeys.set(id, bytesOf(raw, 32, "wrap key"));
  }
  const publicKeys = new Map<string, KeyObject>();
  const xs = new Map<string, string>();
  for (const [id, raw] of entriesOf(value.publicKeys, "public keys")) {
    const x = bytesOf(raw, 32, "public key").toString("base64url");
    xs.set(id, x);
    publicKeys.set(
      id,
      createPublicKey({
        key: { kty: "OKP", crv: "Ed25519", x },
        format: "jwk",
      }),
    );
  }
  const signingKeys = new Map<string, KeyObject>();
  if (signing) {
    for (const [id, raw] of entriesOf(value.signingKeys, "signing keys")) {
      const x = xs.get(id);
      if (x === undefined) fail(`signing key ${id} has no public key`);
      const d = bytesOf(raw, 32, "signing key").toString("base64url");
      const key = createPrivateKey({
        key: { kty: "OKP", crv: "Ed25519", x, d },
        format: "jwk",
      });
      // The public half must be the one readers verify with.
      if (createPublicKey(key).export({ format: "jwk" }).x !== x) {
        fail(`signing key ${id} does not match its public key`);
      }
      signingKeys.set(id, key);
    }
  }
  return { wrapKeys, publicKeys, signingKeys };
}

/** The application's key file: wrap keys and public keys, and nothing else. */
export function parseSealedPackKeys(value: unknown): SealedPackKeys {
  const { wrapKeys, publicKeys } = parseKeyFile(value, false);
  return { wrapKeys, publicKeys };
}

/** The build machine's key file: the application's keys plus the signing keys. */
export function parseSealedPackSigningKeys(
  value: unknown,
): SealedPackSigningKeys {
  return parseKeyFile(value, true);
}

/**
 * A fresh key set: `app` is what a build embeds (HERTA_VOICE_PACK_KEYS names
 * it), `build` adds the signing key and stays on the build machine.
 */
export function generateSealedPackKeys(
  ids: { readonly wrap?: string; readonly signer?: string } = {},
): {
  readonly app: Record<string, unknown>;
  readonly build: Record<string, unknown>;
} {
  const wrapId = ids.wrap ?? "w1";
  const signerId = ids.signer ?? "s1";
  if (!KEY_ID.test(wrapId) || !KEY_ID.test(signerId)) fail("bad key id");
  const { privateKey } = generateKeyPairSync("ed25519");
  const jwk = privateKey.export({ format: "jwk" });
  const app = {
    format: SEALED_PACK_KEYS_FORMAT,
    wrapKeys: { [wrapId]: randomBytes(32).toString("base64") },
    publicKeys: {
      [signerId]: Buffer.from(String(jwk.x), "base64url").toString("base64"),
    },
  };
  return {
    app,
    build: {
      ...app,
      signingKeys: {
        [signerId]: Buffer.from(String(jwk.d), "base64url").toString("base64"),
      },
    },
  };
}
