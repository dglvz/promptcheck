import type { Usage } from "../providers/provider.js";
import { PRICES } from "./prices.js";
import type { ModelPrice, Rates } from "./prices.js";

/** Cálculo de costo (sección 9). Funciones puras. */

const PER_MTOK = 1_000_000;

/** Precio de un modelo por su id exacto; `undefined` si no está en la tabla. */
export function priceFor(
  model: string,
  table: Readonly<Record<string, ModelPrice>> = PRICES,
): ModelPrice | undefined {
  return Object.hasOwn(table, model) ? table[model] : undefined;
}

/** Tokens de entrada que cuentan para el largo del prompt: sin caché, leídos y escritos. */
export const promptTokens = (u: Usage): number => u.input + u.cacheRead + u.cacheWrite;

/** Tarifas que corresponden a una petición (el tramo de prompt largo se decide por petición). */
export function ratesFor(price: ModelPrice, usage: Usage): Rates {
  const long = price.longPrompt;
  return long !== undefined && promptTokens(usage) > long.overTokens ? long.rates : price;
}

/**
 * Costo en USD de una petición. `null` si el modelo no tiene precio conocido: un costo
 * desconocido nunca se reporta como 0.
 */
export function costOf(
  model: string,
  usage: Usage,
  table: Readonly<Record<string, ModelPrice>> = PRICES,
): number | null {
  const price = priceFor(model, table);
  if (price === undefined) return null;
  const r = ratesFor(price, usage);
  return (
    (usage.input * r.input +
      usage.output * r.output +
      usage.cacheWrite * r.cacheWrite +
      usage.cacheRead * r.cacheRead) /
    PER_MTOK
  );
}

/** Suma costos; si alguno es desconocido, el total también lo es. */
export function sumCosts(costs: readonly (number | null)[]): number | null {
  let total = 0;
  for (const c of costs) {
    if (c === null) return null;
    total += c;
  }
  return total;
}
