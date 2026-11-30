import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CACHE_FORMAT_VERSION } from "../../../src/cache/key.js";
import { FileCache, MemoryCache, parseCacheEntry } from "../../../src/cache/store.js";
import type { CompletionResult } from "../../../src/providers/provider.js";

const KEY = "ab".repeat(32);

const completion: CompletionResult = {
  text: '{"categoria":"cuenta"}',
  stopReason: "end_turn",
  model: "claude-haiku-5-5",
  latencyMs: 812,
  usage: { input: 120, output: 30, cacheRead: 900, cacheWrite: 0 },
};

describe("FileCache", () => {
  let dir: string;
  let cache: FileCache;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "promptcheck-cache-"));
    cache = new FileCache(dir, () => new Date("2026-11-30T12:00:00Z"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("guarda y devuelve la misma respuesta", async () => {
    await cache.set(KEY, completion);
    expect(await cache.get(KEY)).toEqual(completion);
  });

  it("guarda un archivo por clave, en una subcarpeta con sus dos primeros caracteres", async () => {
    await cache.set(KEY, completion);
    expect(cache.pathFor(KEY)).toBe(join(dir, "ab", `${KEY}.json`));
    const saved: unknown = JSON.parse(await readFile(cache.pathFor(KEY), "utf8"));
    expect(saved).toEqual({
      formatVersion: CACHE_FORMAT_VERSION,
      key: KEY,
      savedAt: "2026-11-30T12:00:00.000Z",
      completion,
    });
    // Sin archivos temporales colgados.
    expect(await readdir(join(dir, "ab"))).toEqual([`${KEY}.json`]);
  });

  it("conserva la categoría de un rechazo y descarta la salida estructurada", async () => {
    const refused: CompletionResult = {
      ...completion,
      stopReason: "refusal",
      refusalCategory: "cyber",
      structured: { ok: true, value: 1 },
    };
    await cache.set(KEY, refused);
    const { structured: _s, ...expected } = refused;
    expect(await cache.get(KEY)).toEqual(expected);
  });

  it("una clave sin archivo es un fallo de caché", async () => {
    expect(await cache.get(KEY)).toBeUndefined();
  });

  it("un archivo corrupto es un fallo de caché y se sobrescribe al guardar", async () => {
    await mkdir(dirname(cache.pathFor(KEY)), { recursive: true });
    await writeFile(cache.pathFor(KEY), "{ no es json");
    expect(await cache.get(KEY)).toBeUndefined();
    await cache.set(KEY, completion);
    expect(await cache.get(KEY)).toEqual(completion);
  });
});

describe("parseCacheEntry", () => {
  const entry = (over: Record<string, unknown> = {}) =>
    JSON.stringify({
      formatVersion: CACHE_FORMAT_VERSION,
      key: KEY,
      savedAt: "2026-11-30T12:00:00.000Z",
      completion,
      ...over,
    });

  it("acepta una entrada válida", () => {
    expect(parseCacheEntry(entry(), KEY)).toEqual(completion);
  });

  it.each([
    ["JSON inválido", "{"],
    ["otra versión del formato", entry({ formatVersion: CACHE_FORMAT_VERSION + 1 })],
    ["otra clave", entry({ key: "cd".repeat(32) })],
    ["sin completion", entry({ completion: undefined })],
    [
      "tokens negativos",
      entry({ completion: { ...completion, usage: { ...completion.usage, input: -1 } } }),
    ],
  ])("rechaza %s", (_name, raw) => {
    expect(parseCacheEntry(raw, KEY)).toBeUndefined();
  });
});

describe("MemoryCache", () => {
  it("guarda copias: cambiar el original no cambia lo guardado", async () => {
    const cache = new MemoryCache();
    const original = structuredClone(completion);
    await cache.set(KEY, original);
    original.text = "cambiado";
    const hit = await cache.get(KEY);
    expect(hit?.text).toBe(completion.text);
    if (hit) hit.text = "otro";
    expect((await cache.get(KEY))?.text).toBe(completion.text);
  });
});
