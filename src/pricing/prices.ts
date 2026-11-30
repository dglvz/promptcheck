/**
 * Tabla de precios de la API de Claude (sección 9). Es el único lugar del código con precios.
 *
 * Fuente: https://platform.claude.com/docs/en/about-claude/pricing (API first-party, inferencia
 * global, sin fast mode ni Batches). Al actualizarla, cambiar también `PRICES_UPDATED`.
 *
 * - Valores en USD por millón de tokens (MTok), copiados tal cual de la página.
 * - `cacheWrite` es la escritura de 5 minutos: `cache_control: { type: "ephemeral" }` sin `ttl`,
 *   que es lo que usa promptcheck.
 * - `cacheRead` no siempre es 0.1× la entrada: en Opus 5.5 y Sonnet 5.5 es 0.05×, y en Fable
 *   5.1/5.2 es 0.025×. Por eso se guarda cada valor en vez de derivarlo con un multiplicador.
 * - Un modelo que no está aquí tiene costo "desconocido", nunca 0.
 */

export const PRICES_UPDATED = "2026-11-30";

export interface Rates {
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
}

export interface ModelPrice extends Rates {
  /**
   * Precios para prompts largos (hoy solo Claude Haiku 5.5). El largo del prompt cuenta todos
   * los tokens de entrada de la petición, incluidas las lecturas y escrituras de caché.
   */
  longPrompt?: { overTokens: number; rates: Rates };
}

const rates = (input: number, cacheWrite: number, cacheRead: number, output: number): Rates => ({
  input,
  cacheWrite,
  cacheRead,
  output,
});

// Columnas en el orden de la página: entrada, escritura 5m, lectura (hit), salida.
export const PRICES: Readonly<Record<string, ModelPrice>> = {
  "claude-fable-5-2": rates(8, 10, 0.2, 40),
  "claude-mythos-5-2": rates(8, 10, 0.2, 40),
  "claude-fable-5-1": rates(10, 12.5, 0.25, 50),
  "claude-mythos-5-1": rates(10, 12.5, 0.25, 50),
  "claude-fable-5": rates(10, 12.5, 1, 50),
  "claude-mythos-5": rates(10, 12.5, 1, 50),
  "claude-opus-5-5": rates(4, 5, 0.2, 20),
  "claude-opus-5": rates(5, 6.25, 0.5, 25),
  "claude-opus-4-8": rates(5, 6.25, 0.5, 25),
  "claude-opus-4-7": rates(5, 6.25, 0.5, 25),
  "claude-opus-4-6": rates(5, 6.25, 0.5, 25),
  "claude-opus-4-5": rates(5, 6.25, 0.5, 25),
  "claude-sonnet-5-5": rates(2, 2.5, 0.1, 10),
  "claude-sonnet-5": rates(2, 2.5, 0.2, 10),
  "claude-sonnet-4-6": rates(3, 3.75, 0.3, 15),
  "claude-sonnet-4-5": rates(3, 3.75, 0.3, 15),
  "claude-haiku-5-5": {
    ...rates(0.1, 0.125, 0.01, 0.5),
    longPrompt: { overTokens: 100_000, rates: rates(0.5, 0.625, 0.05, 2.5) },
  },
  "claude-haiku-4-5": rates(1, 1.25, 0.1, 5),
};
