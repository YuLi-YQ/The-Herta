// @vitest-environment node
import { randomBytes, sign } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  generateSealedPackKeys,
  inspectSealedPack,
  materializeSealedPack,
  parseSealedPackKeys,
  parseSealedPackSigningKeys,
  SEALED_PACK_MAGIC,
  SEALED_PACK_SIGNING_CONTEXT,
  sealVoicePack,
  validPackPath,
} from "./sealed-voice-pack.js";

const dirs: string[] = [];
function tmp(): string {
  const dir = mkdtempSync(join(tmpdir(), "herta-sealed-pack-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

const EXPECT = { pack: "test-voice", kind: "kokoro" } as const;

/** A small model: nested frontend, a "!v" directory as in espeak-ng-data, an empty file, and a
 *  model over the 1 MiB streaming chunk. */
function modelDir(): { root: string; files: Map<string, Buffer> } {
  const root = tmp();
  const files = new Map<string, Buffer>([
    ["model.onnx", randomBytes(3 * 1024 * 1024 + 17)],
    ["voices.bin", randomBytes(4096)],
    ["frontend/tokens.txt", Buffer.from("a 1\nb 2\n")],
    ["frontend/empty.txt", Buffer.alloc(0)],
    ["frontend/espeak-ng-data/voices/!v/adam", Buffer.from("variant")],
  ]);
  for (const [path, bytes] of files) {
    const at = join(root, ...path.split("/"));
    mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, bytes);
  }
  return { root, files };
}

function keySet() {
  const { app, build } = generateSealedPackKeys();
  return {
    app,
    build,
    keys: parseSealedPackKeys(app),
    signing: parseSealedPackSigningKeys(build),
  };
}

async function sealedPack() {
  const set = keySet();
  const model = modelDir();
  const out = join(tmp(), "test.hvpack");
  const result = await sealVoicePack({
    dir: model.root,
    out,
    pack: "test-voice",
    kind: "kokoro",
    keys: set.signing,
  });
  return { ...set, model, out, result };
}

/** Rewrite a pack's header (re-signed with `signing`), keeping a data area of the new length. */
function resign(
  file: string,
  edit: (header: Record<string, unknown>) => void,
  signing: ReturnType<typeof keySet>["signing"],
): string {
  const bytes = readFileSync(file);
  const length = bytes.readUInt32LE(8);
  const header = JSON.parse(bytes.subarray(12, 12 + length).toString("utf8"));
  edit(header);
  const head = Buffer.from(JSON.stringify(header), "utf8");
  const prefix = Buffer.alloc(12);
  SEALED_PACK_MAGIC.copy(prefix, 0);
  prefix.writeUInt32LE(head.length, 8);
  const signature = sign(
    null,
    Buffer.concat([SEALED_PACK_SIGNING_CONTEXT, prefix, head]),
    signing.signingKeys.get("s1")!,
  );
  const files = Array.isArray(header.files) ? header.files : [];
  const total = files.reduce(
    (sum: number, entry: { size?: unknown }) =>
      sum + (typeof entry.size === "number" && entry.size > 0 ? entry.size : 0),
    0,
  );
  const out = join(tmp(), "resigned.hvpack");
  writeFileSync(
    out,
    Buffer.concat([prefix, head, signature, Buffer.alloc(total)]),
  );
  return out;
}

function flipped(file: string, at: number): string {
  const bytes = Buffer.from(readFileSync(file));
  bytes[at] = (bytes[at] ?? 0) ^ 1;
  const out = join(tmp(), "flipped.hvpack");
  writeFileSync(out, bytes);
  return out;
}

describe("R193 sealed voice pack", () => {
  it("seals a model directory and materializes every file byte for byte", async () => {
    const { keys, model, out, result } = await sealedPack();
    expect(result.files).toBe(5);
    expect(result.bytes).toBe(readFileSync(out).length);
    const info = inspectSealedPack(out, keys, {
      ...EXPECT,
      files: ["model.onnx", "voices.bin", "frontend/tokens.txt"],
      dirs: ["frontend/espeak-ng-data"],
    });
    expect(info.header.files.map((file) => file.path)).toEqual([
      "frontend/empty.txt",
      "frontend/espeak-ng-data/voices/!v/adam",
      "frontend/tokens.txt",
      "model.onnx",
      "voices.bin",
    ]);
    // Nothing of the plaintext shows in the file.
    const sealed = readFileSync(out);
    expect(
      sealed.includes(model.files.get("model.onnx")!.subarray(0, 64)),
    ).toBe(false);
    expect(sealed.includes(Buffer.from("a 1\nb 2\n"))).toBe(false);
    const dest = tmp();
    await materializeSealedPack(out, keys, EXPECT, dest);
    for (const [path, bytes] of model.files) {
      expect(readFileSync(join(dest, ...path.split("/"))).equals(bytes)).toBe(
        true,
      );
    }
    expect(readdirSync(dest).sort()).toEqual([
      "frontend",
      "model.onnx",
      "voices.bin",
    ]);
  });

  it("checks the signer, the pack, the kind and the layout before a pack is used, and the wrap key before it opens", async () => {
    const { keys, out } = await sealedPack();
    const other = keySet();
    expect(() => inspectSealedPack(out, other.keys, EXPECT)).toThrow(
      "the signature does not match",
    );
    expect(() =>
      inspectSealedPack(out, keys, { ...EXPECT, pack: "other" }),
    ).toThrow("a different pack");
    expect(() =>
      inspectSealedPack(out, keys, { ...EXPECT, kind: "vits-zh" }),
    ).toThrow("a different model kind");
    expect(() =>
      inspectSealedPack(out, keys, {
        ...EXPECT,
        files: ["frontend/lexicon.txt"],
      }),
    ).toThrow("no frontend/lexicon.txt in the pack");
    expect(() =>
      inspectSealedPack(out, keys, { ...EXPECT, dirs: ["frontend/dict"] }),
    ).toThrow("no frontend/dict/ in the pack");
    // The right signer with another build's wrap key: the header holds, the content key does not open.
    const wrongWrap = {
      wrapKeys: other.keys.wrapKeys,
      publicKeys: keys.publicKeys,
    };
    expect(inspectSealedPack(out, wrongWrap, EXPECT).header.pack).toBe(
      "test-voice",
    );
    const dest = tmp();
    await expect(
      materializeSealedPack(out, wrongWrap, EXPECT, dest),
    ).rejects.toThrow("does not open with this build's key");
    expect(readdirSync(dest)).toEqual([]);
    expect(() =>
      inspectSealedPack(
        out,
        { wrapKeys: new Map(), publicKeys: keys.publicKeys },
        EXPECT,
      ),
    ).toThrow("unknown wrap key");
  });

  it("rejects a pack changed anywhere: magic, header, signature, a file's bytes, the length", async () => {
    const { keys, out, result } = await sealedPack();
    const bytes = readFileSync(out);
    const headerLength = bytes.readUInt32LE(8);
    const signatureAt = 12 + headerLength;
    const dataAt = signatureAt + 64;
    expect(() => inspectSealedPack(flipped(out, 0), keys, EXPECT)).toThrow(
      "not a sealed voice pack",
    );
    expect(() => inspectSealedPack(flipped(out, 40), keys, EXPECT)).toThrow(
      /sealed voice pack: (the signature does not match|bad header|unknown signer)/,
    );
    expect(() =>
      inspectSealedPack(flipped(out, signatureAt + 5), keys, EXPECT),
    ).toThrow("the signature does not match");
    // A data byte passes the header check and fails when that file is decrypted.
    for (const at of [dataAt, result.bytes - 1]) {
      const changed = flipped(out, at);
      expect(inspectSealedPack(changed, keys, EXPECT).bytes).toBe(result.bytes);
      await expect(
        materializeSealedPack(changed, keys, EXPECT, tmp()),
      ).rejects.toThrow("changed after signing");
    }
    const short = join(tmp(), "short.hvpack");
    writeFileSync(short, bytes.subarray(0, bytes.length - 1));
    expect(() => inspectSealedPack(short, keys, EXPECT)).toThrow("truncated");
    const long = join(tmp(), "long.hvpack");
    writeFileSync(long, Buffer.concat([bytes, Buffer.from([0])]));
    expect(() => inspectSealedPack(long, keys, EXPECT)).toThrow(
      "trailing bytes",
    );
    const tiny = join(tmp(), "tiny.hvpack");
    writeFileSync(tiny, bytes.subarray(0, 20));
    expect(() => inspectSealedPack(tiny, keys, EXPECT)).toThrow("truncated");
  });

  it("refuses a correctly signed header that names unsafe paths or inconsistent files", async () => {
    const { keys, signing, out } = await sealedPack();
    type Entry = Record<string, unknown>;
    const withPath = (path: string) => (header: Record<string, unknown>) => {
      (header.files as Entry[])[0]!.path = path;
    };
    const cases: [
      string,
      (header: Record<string, unknown>) => void,
      RegExp | string,
    ][] = [
      ["parent", withPath("../escape.txt"), "bad file path"],
      ["dot segment", withPath("frontend/./x"), "bad file path"],
      ["absolute", withPath("/etc/x"), "bad file path"],
      ["drive", withPath("C:/x"), "bad file path"],
      ["backslash", withPath("frontend\\x"), "bad file path"],
      ["empty segment", withPath("frontend//x"), "bad file path"],
      ["device name", withPath("frontend/con.txt"), "bad file path"],
      ["trailing dot", withPath("frontend/x."), "bad file path"],
      ["hidden", withPath(".hidden"), "bad file path"],
      ["too deep", withPath("a/b/c/d/e/f/g/h/i"), "bad file path"],
      ["too long", withPath(`a/${"b".repeat(240)}`), "bad file path"],
      [
        "duplicate by case",
        (header) => {
          (header.files as Entry[])[0]!.path = "VOICES.BIN";
        },
        "duplicate file path",
      ],
      [
        "file that is also a directory",
        (header) => {
          (header.files as Entry[])[3]!.path = "frontend";
        },
        "a file path is also a directory",
      ],
      [
        "negative size",
        (header) => {
          (header.files as Entry[])[1]!.size = -1;
        },
        "bad file size",
      ],
      [
        "extra field",
        (header) => {
          (header.files as Entry[])[1]!.mode = 0o755;
        },
        "unexpected fields",
      ],
      [
        "non-canonical base64",
        (header) => {
          (header.files as Entry[])[1]!.iv = "AAAAAAAAAAAAAAA=";
        },
        "bad file iv",
      ],
      [
        "newer format",
        (header) => {
          header.format = 2;
        },
        "unsupported format",
      ],
      [
        "no files",
        (header) => {
          header.files = [];
        },
        "bad file list",
      ],
    ];
    for (const [name, edit, error] of cases) {
      const file = resign(out, edit, signing);
      expect(() => inspectSealedPack(file, keys, EXPECT), name).toThrow(error);
    }
    // The unchanged header, re-signed the same way, still passes up to its (zeroed) data.
    const same = resign(out, () => {}, signing);
    expect(inspectSealedPack(same, keys, EXPECT).header.files).toHaveLength(5);
    await expect(
      materializeSealedPack(same, keys, EXPECT, tmp()),
    ).rejects.toThrow("changed after signing");
  });

  it("materializes only into an empty plain directory and stops between chunks when told", async () => {
    const { keys, out } = await sealedPack();
    const busy = tmp();
    writeFileSync(join(busy, "x"), "x");
    await expect(
      materializeSealedPack(out, keys, EXPECT, busy),
    ).rejects.toThrow("the destination is not empty");
    const file = join(tmp(), "file");
    writeFileSync(file, "x");
    await expect(
      materializeSealedPack(out, keys, EXPECT, file),
    ).rejects.toThrow("not a plain directory");
    const stopped = new AbortController();
    stopped.abort();
    await expect(
      materializeSealedPack(out, keys, EXPECT, tmp(), stopped.signal),
    ).rejects.toThrow();
    // Stop on the fourth check: the start, one per file (the first is empty), then the second
    // file's first chunk.
    let checks = 0;
    const counting = {
      throwIfAborted() {
        checks += 1;
        if (checks > 3) throw new DOMException("stopped", "AbortError");
      },
    } as unknown as AbortSignal;
    await expect(
      materializeSealedPack(out, keys, EXPECT, tmp(), counting),
    ).rejects.toThrow("stopped");
    expect(checks).toBe(4);
  });

  it("keeps the signing key out of the application key file and refuses a mismatched one", () => {
    const { app, build } = generateSealedPackKeys({
      wrap: "w2026",
      signer: "s2026",
    });
    expect(Object.keys(app).sort()).toEqual([
      "format",
      "publicKeys",
      "wrapKeys",
    ]);
    expect(parseSealedPackKeys(app).wrapKeys.get("w2026")).toHaveLength(32);
    expect(() => parseSealedPackKeys(build)).toThrow(
      "unexpected fields in the application key file",
    );
    expect(() => parseSealedPackSigningKeys(app)).toThrow(
      "unexpected fields in the build key file",
    );
    const other = generateSealedPackKeys({ wrap: "w2026", signer: "s2026" });
    const crossed = { ...build, publicKeys: other.app.publicKeys };
    expect(() => parseSealedPackSigningKeys(crossed)).toThrow(
      "does not match its public key",
    );
    for (const bad of [
      null,
      { ...app, format: "herta-voice-pack-keys/2" },
      { ...app, wrapKeys: {} },
      { ...app, wrapKeys: { W: Buffer.alloc(32).toString("base64") } },
      { ...app, wrapKeys: { w1: Buffer.alloc(16).toString("base64") } },
    ]) {
      expect(() => parseSealedPackKeys(bad)).toThrow("sealed voice pack");
    }
  });

  it("refuses to seal links, unpackable names, an output inside the model or an existing one", async () => {
    const { signing } = keySet();
    const seal = (dir: string, out: string) =>
      sealVoicePack({
        dir,
        out,
        pack: "test-voice",
        kind: "kokoro",
        keys: signing,
      });
    const outside = tmp();
    writeFileSync(join(outside, "secret.txt"), "outside");
    const linked = modelDir().root;
    symlinkSync(outside, join(linked, "frontend", "linked"), "junction");
    const outDir = tmp();
    await expect(seal(linked, join(outDir, "a.hvpack"))).rejects.toThrow(
      "frontend/linked is a link",
    );
    const odd = modelDir().root;
    writeFileSync(join(odd, "a;b.txt"), "x");
    await expect(seal(odd, join(outDir, "b.hvpack"))).rejects.toThrow(
      "a;b.txt cannot be packed",
    );
    const plain = modelDir().root;
    await expect(seal(plain, join(plain, "inside.hvpack"))).rejects.toThrow(
      "the output lies inside the model directory",
    );
    writeFileSync(join(outDir, "taken.hvpack"), "x");
    await expect(seal(plain, join(outDir, "taken.hvpack"))).rejects.toThrow(
      "already exists",
    );
    expect(readdirSync(outDir)).toEqual(["taken.hvpack"]);
    expect(existsSync(join(outside, "secret.txt"))).toBe(true);
    await expect(
      sealVoicePack({
        dir: plain,
        out: join(outDir, "c.hvpack"),
        pack: "Bad Id",
        kind: "kokoro",
        keys: signing,
      }),
    ).rejects.toThrow("bad pack id");
  });

  it("names the paths a pack may hold", () => {
    for (const ok of [
      "model.onnx",
      "frontend/espeak-ng-data/voices/!v/adam",
      "frontend/espeak-ng-data/voices/!v/Mr serious",
      "a+b_c-d.e",
      "x",
    ]) {
      expect(validPackPath(ok), ok).toBe(true);
    }
    for (const bad of [
      "",
      ".",
      "..",
      "a/../b",
      "a\\b",
      "/a",
      "a/",
      "nul",
      "LPT1.txt",
      "a.",
      " a",
      "a ",
      "a;b",
      "C:x",
      "\u00e9",
      7,
    ]) {
      expect(validPackPath(bad), String(bad)).toBe(false);
    }
  });
});
