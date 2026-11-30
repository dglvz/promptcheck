import pLimit from "p-limit";
import { cacheKey } from "../cache/key.js";
import type { ResponseCache } from "../cache/store.js";
import type { Budget } from "./budget.js";
import type { Trial } from "../planner/plan.js";
import { ProviderError, cachePrefixKey } from "../providers/provider.js";
import type { CompletionResult, Provider, ProviderErrorKind } from "../providers/provider.js";
import { mapWithWarmup } from "./warmup.js";

/**
 * Ejecuta los trials contra un proveedor con concurrencia limitada (sección 5).
 *
 * - Respeta `concurrency` (por defecto 4) para no chocar con los rate limits.
 * - Devuelve un resultado por trial, en el mismo orden del plan, sin importar en qué orden
 *   terminen.
 * - Un error no fatal (rate limit, sobrecarga, 5xx…) queda registrado en su trial y la corrida
 *   sigue. Un error fatal (credenciales, petición inválida, facturación…) deja de lanzar trials
 *   nuevos: los que ya estaban en curso terminan y el resto se marca como omitido.
 * - Con prompt caching, el primer trial de cada prefijo corre antes que el resto de ese
 *   prefijo (ver warmup.ts); sin eso, los trials en paralelo pagarían todos la escritura.
 *
 * - Con caché de respuestas, un trial que ya tiene respuesta guardada no llama al proveedor.
 *   Solo se guardan respuestas completas: un error del proveedor nunca queda en la caché.
 *
 * - Con tope de gasto (`--max-cost`), al alcanzarlo no se lanzan trials nuevos: quedan omitidos.
 *   Las respuestas de la caché se siguen usando porque no cuestan nada.
 */

export const DEFAULT_CONCURRENCY = 4;

/** Error serializable (va a los reportes JSON tal cual). */
export interface TrialError {
  kind: ProviderErrorKind;
  message: string;
  fatal: boolean;
  status?: number;
}

export type TrialOutcome =
  | {
      status: "completed";
      completion: CompletionResult;
      /** La respuesta vino de la caché de respuestas: no se llamó a la API en esta corrida. */
      cached: boolean;
    }
  | { status: "error"; error: TrialError }
  | {
      status: "skipped";
      /** `aborted`: la corrida se detuvo por un error fatal; `budget`: se alcanzó `--max-cost`. */
      reason: "aborted" | "budget";
    };

export type TrialRun = TrialOutcome & { trial: Trial };

export interface RunOptions {
  provider: Provider;
  concurrency?: number;
  /** Caché de respuestas; sin ella (`--no-cache`), todos los trials llaman al proveedor. */
  cache?: ResponseCache;
  /** Tope de gasto compartido (`--max-cost`). */
  budget?: Budget;
  /** Se llama al terminar cada trial (completado o con error), en orden de llegada. */
  onTrialDone?: (run: TrialRun, done: number, total: number) => void;
}

export interface RunResult {
  runs: TrialRun[];
  /** Presente si la corrida se cortó por un error fatal. */
  aborted?: TrialError;
  /** Primer fallo al guardar en la caché (la corrida sigue; solo se avisa). */
  cacheWriteError?: string;
}

export function toTrialError(err: unknown): TrialError {
  if (err instanceof ProviderError) {
    return {
      kind: err.kind,
      message: err.message,
      fatal: err.fatal,
      ...(err.status === undefined ? {} : { status: err.status }),
    };
  }
  // Un fallo que no viene del proveedor es un bug de promptcheck o de la prueba:
  // se registra en el trial sin cortar la corrida, con el mensaje original.
  return {
    kind: "unknown",
    message: err instanceof Error ? err.message : String(err),
    fatal: false,
  };
}

export async function runTrials(trials: readonly Trial[], options: RunOptions): Promise<RunResult> {
  const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new RangeError(`concurrency debe ser un entero mayor que 0 (se recibió ${concurrency})`);
  }

  const limit = pLimit(concurrency);
  let aborted: TrialError | undefined;
  let cacheWriteError: string | undefined;
  let done = 0;
  const { cache, budget } = options;

  const finish = (run: TrialRun): TrialRun => {
    done++;
    options.onTrialDone?.(run, done, trials.length);
    return run;
  };

  const runOne = async (trial: Trial): Promise<TrialRun> => {
    if (aborted !== undefined) return { trial, status: "skipped", reason: "aborted" };

    const key = cache === undefined ? undefined : cacheKey(trial);
    const hit = key === undefined ? undefined : await cache?.get(key);
    if (hit !== undefined)
      return finish({ trial, status: "completed", completion: hit, cached: true });
    if (budget !== undefined && !budget.allow()) {
      return { trial, status: "skipped", reason: "budget" };
    }

    let run: TrialRun;
    try {
      const completion = await options.provider.complete(trial.request);
      // Se cobra por el id del modelo pedido, que es el de la tabla de precios.
      budget?.charge(trial.model.id, completion);
      run = { trial, status: "completed", completion, cached: false };
      if (key !== undefined) {
        // Ya se pagó la respuesta: un fallo al guardarla no debe perderla ni cortar la corrida.
        await cache?.set(key, completion).catch((err: unknown) => {
          cacheWriteError ??= err instanceof Error ? err.message : String(err);
        });
      }
    } catch (err) {
      const error = toTrialError(err);
      if (error.fatal) aborted ??= error;
      run = { trial, status: "error", error };
    }
    return finish(run);
  };

  // El primer trial de cada prefijo cacheable corre solo, para que los demás lean la caché.
  const runs = await mapWithWarmup(trials, limit, (t) => cachePrefixKey(t.request), runOne);

  return {
    runs,
    ...(aborted === undefined ? {} : { aborted }),
    ...(cacheWriteError === undefined ? {} : { cacheWriteError }),
  };
}
