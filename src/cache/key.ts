import { createHash } from "node:crypto";
import type { Trial } from "../planner/plan.js";

/**
 * Clave de la caché de respuestas (sección 12): SHA-256 de todo lo que define la respuesta de
 * un trial. Función pura.
 *
 * - Modelo, system, user, `max_tokens` y esfuerzo: cambiar cualquiera pide una respuesta nueva.
 * - Número de trial: con N repeticiones se guardan N respuestas, no la misma N veces.
 * - Versión del formato: subirla invalida toda la caché vieja de una vez.
 * - No entra `cacheSystem`: el prompt caching cambia el costo de la llamada, no la respuesta.
 */

export const CACHE_FORMAT_VERSION = 1;

export function cacheKey(trial: Pick<Trial, "request" | "trial">): string {
  const r = trial.request;
  const parts = [
    CACHE_FORMAT_VERSION,
    r.model,
    r.system ?? null,
    r.user,
    r.maxTokens,
    r.effort ?? null,
    trial.trial,
  ];
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}
