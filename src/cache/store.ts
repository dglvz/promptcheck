import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { CompletionResult } from "../providers/provider.js";
import { CACHE_FORMAT_VERSION } from "./key.js";

/**
 * Dónde se guardan las respuestas de la caché (sección 12). Es E/S: vive en el borde, y el
 * runner solo ve la interfaz `ResponseCache`.
 */

export interface ResponseCache {
  /** La respuesta guardada para esa clave, o `undefined` si no hay (o no se pudo leer). */
  get(key: string): Promise<CompletionResult | undefined>;
  set(key: string, completion: CompletionResult): Promise<void>;
}

const nonNegative = z.number().nonnegative();

/** Lo que se lee del disco es dato externo: se valida antes de usarlo. */
const CachedCompletion = z.object({
  text: z.string(),
  stopReason: z.string(),
  model: z.string(),
  latencyMs: nonNegative,
  usage: z.object({
    input: nonNegative,
    output: nonNegative,
    cacheRead: nonNegative,
    cacheWrite: nonNegative,
  }),
  refusalCategory: z.string().optional(),
});

const CacheEntry = z.object({
  formatVersion: z.literal(CACHE_FORMAT_VERSION),
  key: z.string(),
  savedAt: z.string(),
  completion: CachedCompletion,
});

/** Interpreta un archivo de caché; `undefined` si no es una entrada válida para esa clave. */
export function parseCacheEntry(raw: string, key: string): CompletionResult | undefined {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return undefined;
  }
  const parsed = CacheEntry.safeParse(data);
  if (!parsed.success || parsed.data.key !== key) return undefined;
  const { refusalCategory, ...rest } = parsed.data.completion;
  return { ...rest, ...(refusalCategory === undefined ? {} : { refusalCategory }) };
}

/** Solo lo que la caché necesita: sin `structured`, que los trials no usan. */
function toEntry(key: string, c: CompletionResult, now: Date) {
  return {
    formatVersion: CACHE_FORMAT_VERSION,
    key,
    savedAt: now.toISOString(),
    completion: {
      text: c.text,
      stopReason: c.stopReason,
      model: c.model,
      latencyMs: c.latencyMs,
      usage: c.usage,
      ...(c.refusalCategory === undefined ? {} : { refusalCategory: c.refusalCategory }),
    },
  };
}

/**
 * Un archivo JSON por respuesta: `<dir>/<2 primeros caracteres>/<clave>.json`.
 *
 * - Un archivo que falta, está corrupto o es de otra versión cuenta como fallo de caché: se
 *   vuelve a pedir la respuesta y se sobrescribe. La caché nunca rompe una corrida.
 * - La escritura es atómica (archivo temporal + rename), para no dejar archivos a medias si
 *   el proceso se corta.
 */
export class FileCache implements ResponseCache {
  constructor(
    readonly dir: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  pathFor(key: string): string {
    return join(this.dir, key.slice(0, 2), `${key}.json`);
  }

  async get(key: string): Promise<CompletionResult | undefined> {
    let raw: string;
    try {
      raw = await readFile(this.pathFor(key), "utf8");
    } catch {
      return undefined;
    }
    return parseCacheEntry(raw, key);
  }

  async set(key: string, completion: CompletionResult): Promise<void> {
    const path = this.pathFor(key);
    await mkdir(dirname(path), { recursive: true });
    const tmp = `${path}.${randomUUID()}.tmp`;
    await writeFile(tmp, `${JSON.stringify(toEntry(key, completion, this.now()), null, 2)}\n`);
    await rename(tmp, path);
  }
}

/** Caché en memoria, para las pruebas. Guarda una copia de cada respuesta. */
export class MemoryCache implements ResponseCache {
  readonly entries = new Map<string, CompletionResult>();

  get(key: string): Promise<CompletionResult | undefined> {
    const hit = this.entries.get(key);
    return Promise.resolve(hit === undefined ? undefined : structuredClone(hit));
  }

  set(key: string, completion: CompletionResult): Promise<void> {
    this.entries.set(key, structuredClone(completion));
    return Promise.resolve();
  }
}
