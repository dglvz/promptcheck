import pLimit from "p-limit";
import { cacheKey } from "../cache/key.js";
import type { ResponseCache } from "../cache/store.js";
import type { Trial } from "../planner/plan.js";
import type { Provider } from "../providers/provider.js";
import type { TrialEstimate } from "../stats/estimate.js";
import { DEFAULT_CONCURRENCY } from "./run.js";

/**
 * Cuenta los tokens de entrada de cada trial para `--dry-run`, sin generar respuestas.
 *
 * - Los trials que solo cambian en el número de repetición mandan la misma petición: se
 *   cuenta una sola vez.
 * - Los que ya tienen respuesta en la caché de respuestas no se cuentan (no costarían nada).
 * - Un error del proveedor (credenciales, modelo inexistente…) se propaga: la estimación no
 *   tiene sentido a medias.
 */
export async function countTrialTokens(
  trials: readonly Trial[],
  options: { provider: Provider; cache?: ResponseCache; concurrency?: number },
): Promise<TrialEstimate[]> {
  const limit = pLimit(options.concurrency ?? DEFAULT_CONCURRENCY);
  const counts = new Map<string, Promise<number>>();

  const countOnce = (trial: Trial): Promise<number> => {
    const r = trial.request;
    const key = JSON.stringify([
      r.model,
      r.system ?? null,
      r.user,
      r.effort ?? null,
      r.cacheSystem,
    ]);
    let count = counts.get(key);
    if (count === undefined) {
      count = limit(() => options.provider.countTokens(r));
      counts.set(key, count);
    }
    return count;
  };

  return Promise.all(
    trials.map(async (trial): Promise<TrialEstimate> => {
      const hit =
        options.cache === undefined ? undefined : await options.cache.get(cacheKey(trial));
      if (hit !== undefined) return { trial, cached: true, inputTokens: null };
      return { trial, cached: false, inputTokens: await countOnce(trial) };
    }),
  );
}
