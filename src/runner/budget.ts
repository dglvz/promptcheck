import { costOf } from "../pricing/cost.js";
import { ProviderError } from "../providers/provider.js";
import type { CompletionRequest, CompletionResult, Provider } from "../providers/provider.js";

/**
 * Tope de gasto de `--max-cost` (sección 12).
 *
 * - Suma el costo real de cada llamada a la API (trials y juez) cuando termina.
 * - Una vez alcanzado el tope no se lanzan llamadas nuevas; las que ya estaban en curso
 *   terminan y se cobran igual, así que el gasto final puede pasarse un poco del tope.
 * - Un presupuesto se comparte entre todas las suites de una corrida.
 * - Requiere que todos los modelos tengan precio: la CLI lo verifica antes de empezar.
 */
export class Budget {
  private spent = 0;
  private stopped = false;

  constructor(readonly limitUsd: number) {
    if (!Number.isFinite(limitUsd) || limitUsd <= 0) {
      throw new RangeError(
        `el tope de gasto debe ser un número mayor que 0 (se recibió ${limitUsd})`,
      );
    }
  }

  get spentUsd(): number {
    return this.spent;
  }

  /** `true` si ya no se pueden lanzar llamadas nuevas. */
  get reached(): boolean {
    return this.spent >= this.limitUsd;
  }

  /** `true` si alguna llamada no se hizo por el tope (la corrida quedó incompleta). */
  get stoppedSomething(): boolean {
    return this.stopped;
  }

  /** Registra el costo de una llamada que terminó. Sin precio no hay tope que respetar. */
  charge(model: string, completion: CompletionResult): void {
    const cost = costOf(model, completion.usage);
    if (cost === null) {
      throw new Error(`sin precio para ${model}: --max-cost necesita el precio de cada modelo`);
    }
    this.spent += cost;
  }

  /** Decide si se puede lanzar una llamada; si no, deja registrado que algo quedó sin hacer. */
  allow(): boolean {
    if (this.reached) this.stopped = true;
    return !this.reached;
  }
}

/** Error del juez cuando el tope de gasto ya no deja hacer más llamadas. */
export const budgetError = (budget: Budget): ProviderError =>
  new ProviderError(
    "budget",
    `se alcanzó el tope de gasto (--max-cost US$${String(budget.limitUsd)}); no se llamó al juez`,
  );

/** Envuelve el proveedor del juez para que respete el tope y sume su gasto. */
export function withBudget(provider: Provider, budget: Budget): Provider {
  return {
    name: provider.name,
    async complete(req: CompletionRequest) {
      if (!budget.allow()) throw budgetError(budget);
      const completion = await provider.complete(req);
      budget.charge(req.model, completion);
      return completion;
    },
    countTokens: (req) => provider.countTokens(req),
  };
}
