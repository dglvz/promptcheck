import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { MemoryCache } from "../../src/cache/store.js";
import { runCli } from "../../src/cli/program.js";
import type { CliDeps } from "../../src/cli/program.js";
import { FakeProvider } from "../../src/providers/fake.js";
import type { CompletionRequest } from "../../src/providers/provider.js";

/**
 * Las suites de `examples/` se cargan como las cargaría un usuario (con `file://`), pero corren
 * contra un FakeProvider: se comprueba que son válidas, que aprueban con respuestas correctas y
 * que sus aserciones detectan una respuesta incorrecta. Nunca llaman a la API.
 */
const ROOT = fileURLToPath(new URL("../../", import.meta.url));

function cli(fake: FakeProvider) {
  const out: string[] = [];
  const deps: CliDeps = {
    createProvider: () => fake,
    createCache: () => new MemoryCache(),
    writeFile: () => Promise.resolve(),
    readFile: (path) => Promise.reject(new Error(`ENOENT: ${path}`)),
    appendFile: () => Promise.resolve(),
    now: () => new Date("2026-12-01T10:00:00Z"),
    cwd: ROOT,
    stdout: (s) => out.push(s),
    stderr: (s) => out.push(s),
    color: false,
  };
  return { run: (...args: string[]) => runCli(args, deps), output: () => out.join("\n") };
}

/** Responde según un fragmento del mensaje del usuario; falla si ninguno coincide. */
const byUser =
  (answers: Record<string, string>) =>
  (req: CompletionRequest): string => {
    const match = Object.entries(answers).find(([fragment]) => req.user.includes(fragment));
    if (match === undefined) throw new Error(`sin respuesta para: ${req.user}`);
    return match[1];
  };

const ticket = (categoria: string, urgente: boolean) =>
  JSON.stringify({ categoria, urgente, resumen: "Resumen breve del problema." });

const TICKETS: Record<string, string> = {
  "código por SMS": ticket("cuenta", true),
  "cambiar el correo": ticket("cuenta", false),
  "dos veces": ticket("pagos", true),
  "nunca usé": ticket("fraude", true),
  WhatsApp: ticket("fraude", true),
  "SE CIERRA": ticket("bug", false),
  "botón de compartir": ticket("pagos", true),
  "me encanta": ticket("otro", false),
};

const FACTURAS: Record<string, string> = {
  "El Tornillo": JSON.stringify({
    proveedor: "Ferretería El Tornillo",
    fecha: "2026-03-14",
    moneda: "USD",
    total: 29,
    items: [
      { descripcion: "Martillo", cantidad: 2, precio_unitario: 12.5 },
      { descripcion: "Caja de clavos", cantidad: 1, precio_unitario: 4 },
    ],
  }),
  Cervantes: JSON.stringify({
    proveedor: "Librería Cervantes",
    fecha: "2026-11-05",
    moneda: "ARS",
    total: 18500,
    items: [{ descripcion: "Diccionario español-inglés", cantidad: 1, precio_unitario: 18500 }],
  }),
  "Estudio Norte": `\`\`\`json\n${JSON.stringify({
    proveedor: "Estudio Norte S.L.",
    fecha: "2026-12-02",
    moneda: "EUR",
    total: 1149.5,
    items: [{ descripcion: "Consultoría de diseño", cantidad: 10, precio_unitario: 95 }],
  })}\n\`\`\``,
  "Taxis Rápidos": JSON.stringify({
    proveedor: "Taxis Rápidos SpA",
    fecha: "2026-10-20",
    moneda: "CLP",
    total: 32000,
    items: [],
  }),
};

const RESUMENES: Record<string, string> = {
  "suministro de agua":
    "El jueves 10 de diciembre se corta el agua de 9:00 a 15:00; conviene juntar agua la noche anterior.",
  "sucursal Centro":
    "Desde el 4 de enero, la sucursal Centro abre de lunes a viernes de 8:00 a 14:00 y cierra los sábados; las renovaciones también se hacen en la app.",
  "plan Familiar":
    "Desde febrero el plan Familiar pasa de $24.000 a $27.600; puedes cambiar de plan sin costo hasta el 31 de enero.",
  mantenimiento:
    "Hubo mantenimiento el domingo de madrugada y el servicio funcionó con normalidad.",
  antigripal:
    "La vacuna antigripal es gratuita y sin turno para grupos de riesgo, en el Centro de Salud Norte, de lunes a viernes de 8:00 a 12:00, hasta el 30 de junio.",
};

const verdict = (pass: boolean) =>
  JSON.stringify({
    reasoning: pass ? "cumple la rúbrica" : "falta un dato",
    score: pass ? 0.9 : 0.2,
    pass,
  });

/** El juez recibe la respuesta en su mensaje y pide salida estructurada. */
const summaries = (answers: Record<string, string>, judgePass: (user: string) => boolean) =>
  new FakeProvider().when({}, (req) =>
    req.outputSchema === undefined ? byUser(answers)(req) : verdict(judgePass(req.user)),
  );

describe("examples/", () => {
  it.each([
    ["examples/clasificar-tickets", TICKETS, "Clasificación de tickets", 3],
    ["examples/extraer-datos", FACTURAS, "Extracción de facturas", 2],
  ])("%s aprueba con respuestas correctas", async (path, answers, name, models) => {
    const fake = new FakeProvider().when({}, byUser(answers));
    const c = cli(fake);
    expect(await c.run("run", path)).toBe(0);
    expect(c.output()).toContain(name);
    expect(c.output()).toContain("✔ Suite aprobada");
    const labels = new Set(fake.calls.map((r) => `${r.model}@${r.effort ?? ""}`));
    expect(labels.size).toBe(models);
    for (const r of fake.calls) expect(r.effort).toBe("low");
  });

  it("clasificar-tickets manda el system prompt como cacheable", async () => {
    const fake = new FakeProvider().when({}, byUser(TICKETS));
    await cli(fake).run("run", "examples/clasificar-tickets", "-m", "claude-haiku-5-5", "-t", "1");
    expect(fake.calls[0]?.cacheSystem).toBe(true);
    expect(fake.calls[0]?.system).toContain("Billetera");
  });

  it.each([
    [
      "examples/clasificar-tickets",
      TICKETS,
      "nunca usé",
      ticket("pagos", true),
      "pago-no-reconocido",
    ],
    [
      "examples/extraer-datos",
      FACTURAS,
      "Estudio Norte",
      FACTURAS["Estudio Norte"]?.replace("1149.5", '"1.149,50"') ?? "",
      "separadores-europeos",
    ],
  ])("%s detecta una respuesta incorrecta", async (path, answers, fragment, wrong, caseId) => {
    const c = cli(new FakeProvider().when({}, byUser({ ...answers, [fragment]: wrong })));
    expect(await c.run("run", path)).toBe(1);
    expect(c.output()).toContain(`✘ ${caseId} ·`);
  });

  it("resumir usa el juez en cada caso y aprueba cuando el juez aprueba", async () => {
    const fake = summaries(RESUMENES, () => true);
    const c = cli(fake);
    expect(await c.run("run", "examples/resumir")).toBe(0);
    const judged = fake.calls.filter((r) => r.outputSchema !== undefined);
    // 5 casos × 2 modelos × 3 trials: suficiente para calibrar (20 a 30).
    expect(judged).toHaveLength(30);
    expect(judged.every((r) => r.model === "claude-sonnet-5-5" && r.effort === "low")).toBe(true);
  });

  it("resumir reprueba un resumen largo sin consultar al juez por eso", async () => {
    const long = Array.from({ length: 45 }, () => "palabra").join(" ");
    const c = cli(summaries({ ...RESUMENES, mantenimiento: long }, () => true));
    await c.run("run", "examples/resumir");
    expect(c.output()).toContain("✘ aviso-sin-accion ·");
    expect(c.output()).toMatch(/45 palabras/);
  });
});
