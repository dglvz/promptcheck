import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { runCli } from "../../src/cli/program.js";
import type { CliDeps } from "../../src/cli/program.js";
import { MemoryCache } from "../../src/cache/store.js";
import type { ResponseCache } from "../../src/cache/store.js";
import { FakeProvider, failure, refusal } from "../../src/providers/fake.js";
import { AnthropicProvider, MISSING_API_KEY } from "../../src/providers/anthropic.js";
import { ProviderError } from "../../src/providers/provider.js";
import { parseRunReport } from "../../src/report/json.js";

const FIXTURES = fileURLToPath(new URL("../fixtures/", import.meta.url));

/**
 * CLI con salida capturada, un FakeProvider, caché en memoria y archivos en memoria: nunca toca
 * la red ni el disco.
 */
function cli(
  fake: FakeProvider,
  cache: ResponseCache = new MemoryCache(),
  files = new Map<string, string>(),
  overrides: Partial<CliDeps> = {},
) {
  const out: string[] = [];
  const err: string[] = [];
  let providerCreated = false;
  const deps: CliDeps = {
    createProvider: () => {
      providerCreated = true;
      return fake;
    },
    createCache: () => cache,
    writeFile: (path, content) => {
      files.set(path, content);
      return Promise.resolve();
    },
    readFile: (path) => {
      const content = files.get(path);
      return content === undefined
        ? Promise.reject(new Error(`ENOENT: ${path}`))
        : Promise.resolve(content);
    },
    appendFile: (path, content) => {
      files.set(path, (files.get(path) ?? "") + content);
      return Promise.resolve();
    },
    now: () => new Date("2026-12-01T10:00:00Z"),
    cwd: FIXTURES,
    stdout: (s) => out.push(s),
    stderr: (s) => err.push(s),
    color: false,
    ...overrides,
  };
  return {
    run: (...args: string[]) => runCli(args, deps),
    stdout: () => out.join("\n"),
    stderr: () => err.join("\n"),
    providerCreated: () => providerCreated,
    files,
  };
}

const echo = () => new FakeProvider().when({}, (req) => `Hola ${req.user.split(" ").at(-1) ?? ""}`);

describe("promptcheck run", () => {
  it("corre todas las suites de una carpeta (recursiva, sin ocultas) y sale con 0", async () => {
    const c = cli(echo());
    expect(await c.run("run", "cli/ok")).toBe(0);
    expect(c.stdout()).toContain("Saludo");
    expect(c.stdout()).toContain("Despedida");
    expect(c.stdout()).not.toContain("carpeta oculta");
    expect(c.stdout()).toContain("2/2 suites aprobadas.");
    expect(c.stderr()).toBe("");
  });

  it("sale con 1 si una suite queda bajo el umbral", async () => {
    const fake = new FakeProvider({ default: "Hola Ana" }).when(
      { user: "Luis" },
      "Hola Ana",
      "Hola Luis",
    );
    const c = cli(fake);
    expect(await c.run("run", "cli/ok/saludo.yaml")).toBe(1);
    expect(c.stdout()).toContain("✘ luis · claude-haiku-5-5 (1/2 aprobados) inestable");
    expect(c.stdout()).toContain('trial 1: no contiene "Luis"');
    expect(c.stdout()).toContain("✘ Suite no aprobada: bajo el umbral en claude-haiku-5-5");
  });

  it("compara el mismo modelo con distintos esfuerzos y filtra por etiqueta", async () => {
    const fake = () =>
      new FakeProvider({ default: "Hola Ana" }).when(
        (req) => req.effort === "low",
        "Hola Ana",
        "Hola",
      );
    const c = cli(fake());
    expect(await c.run("run", "cli/matrix/esfuerzos.yaml")).toBe(1);
    expect(c.stdout()).toMatch(/│ ana +│ 1\/2 ~ +│ 2\/2 ✔ +│/);
    expect(c.stdout()).toContain("bajo el umbral en claude-haiku-5-5@low");

    const high = cli(fake());
    expect(await high.run("run", "cli/matrix/esfuerzos.yaml", "-m", "claude-haiku-5-5@high")).toBe(
      0,
    );
    expect(high.stdout()).not.toContain("@low");
  });

  it("calcula el costo con la tabla de precios; sin precio, cost_below no se puede evaluar", async () => {
    // Haiku 5.5: 2.000 × $0,10 + 1.000 × $0,50 por MTok = US$0,0007.
    const fake = new FakeProvider({
      default: { text: "Hola Ana", usage: { input: 2_000, output: 1_000 } },
    });
    const c = cli(fake);
    expect(await c.run("run", "cli/costo/costo.yaml")).toBe(1);
    const out = c.stdout();
    expect(out).toMatch(/│ claude-haiku-5-5 +│ 100 % ✔ .*│ US\$0,0007 +│/);
    expect(out).toMatch(/│ claude-futuro-9 +│ 0 % ✘ .*│ desconocido +│/);
    expect(out).toContain("(no evaluable) costo desconocido");
    expect(out).toContain("⚠ Sin precio registrado para claude-futuro-9");
  });

  it("la segunda corrida usa la caché de respuestas; --no-cache la salta", async () => {
    const cache = new MemoryCache();
    const first = echo();
    expect(await cli(first, cache).run("run", "cli/ok/saludo.yaml")).toBe(0);
    expect(first.calls).toHaveLength(4);
    expect(cache.entries.size).toBe(4);

    const second = echo();
    const again = cli(second, cache);
    expect(await again.run("run", "cli/ok/saludo.yaml")).toBe(0);
    expect(second.calls).toHaveLength(0);
    expect(again.stdout()).toContain("4 trial(s) con respuesta de la caché de respuestas");
    expect(again.stdout()).toContain("Costo: US$0,00 ");

    const fresh = echo();
    const noCache = cli(fresh, cache);
    expect(await noCache.run("run", "cli/ok/saludo.yaml", "--no-cache")).toBe(0);
    expect(fresh.calls).toHaveLength(4);
    expect(noCache.stdout()).not.toContain("caché de respuestas");
  });

  describe("--max-cost", () => {
    // Haiku 5.5: 100.000 tokens de entrada = US$0,01 por trial.
    const pricey = () =>
      new FakeProvider().when({}, (req) => ({
        text: `Hola ${req.user.split(" ").at(-1) ?? ""}`,
        usage: { input: 100_000, output: 0 },
      }));

    it("al llegar al tope deja de llamar a la API, sale con 3 y no corre más suites", async () => {
      const fake = pricey();
      const c = cli(fake);
      expect(await c.run("run", "cli/ok", "--max-cost", "0.015", "--concurrency", "1")).toBe(3);
      expect(fake.calls).toHaveLength(2);
      expect(c.stdout()).toContain("✘ Tope de gasto alcanzado: US$0,02 gastados de US$0,015");
      expect(c.stdout()).toContain("2 trial(s) no se ejecutaron.");
      expect(c.stderr()).toContain("No se corrieron 1 suite(s) restante(s).");
    });

    it("con un tope holgado la corrida termina normalmente", async () => {
      expect(await cli(pricey()).run("run", "cli/ok/saludo.yaml", "--max-cost", "5")).toBe(0);
    });

    it("sin precio para algún modelo no se puede respetar el tope: código 2 antes de gastar", async () => {
      const c = cli(echo());
      expect(await c.run("run", "cli/costo/costo.yaml", "--max-cost", "1")).toBe(2);
      expect(c.providerCreated()).toBe(false);
      expect(c.stderr()).toContain(
        "--max-cost necesita el precio de cada modelo; sin precio: claude-futuro-9",
      );
    });

    it.each(["0", "-1", "abc", ""])("rechaza --max-cost %j", async (value) => {
      const c = cli(echo());
      expect(await c.run("run", "cli/ok", "--max-cost", value)).toBe(2);
      expect(c.stderr()).toContain("--max-cost debe ser un número mayor que 0");
    });
  });

  describe("--dry-run", () => {
    it("cuenta tokens sin generar respuestas y muestra el costo estimado", async () => {
      const fake = echo();
      const c = cli(fake);
      expect(await c.run("run", "cli/ok/saludo.yaml", "--dry-run")).toBe(0);
      expect(fake.calls).toHaveLength(0);
      expect(fake.counted).toHaveLength(2);
      const out = c.stdout();
      expect(out).toMatch(/^Saludo {2}cli.ok.saludo\.yaml {2}\(estimación, sin llamar al modelo\)/);
      expect(out).toMatch(/│ claude-haiku-5-5 │ 4 +│ 0 +│ 14 +│ US\$0,0000014 – US\$0,00205 │/);
      expect(out).toContain("Total: US$0,0000014 – US$0,00205");
    });

    it("descuenta lo que ya está en la caché de respuestas", async () => {
      const cache = new MemoryCache();
      await cli(echo(), cache).run("run", "cli/ok/saludo.yaml");
      const c = cli(echo(), cache);
      expect(await c.run("run", "cli/ok/saludo.yaml", "--dry-run")).toBe(0);
      expect(c.stdout()).toMatch(/│ claude-haiku-5-5 │ 4 +│ 4 +│ 0 +│ US\$0,00 – US\$0,00 │/);
    });

    it("cuenta las llamadas al juez sin estimarlas", async () => {
      const c = cli(echo());
      expect(await c.run("run", "cli/judge/juez.yaml", "--dry-run")).toBe(0);
      expect(c.stdout()).toContain("+ 2 llamada(s) al juez, no incluidas");
    });

    it("avisa si el máximo estimado supera --max-cost", async () => {
      const c = cli(echo());
      expect(await c.run("run", "cli/ok/saludo.yaml", "--dry-run", "--max-cost", "0.001")).toBe(0);
      expect(c.stdout()).toContain(
        "⚠ El máximo estimado (US$0,00205) supera --max-cost (US$0,001): la corrida podría detenerse antes de terminar.",
      );
    });

    it("un error al contar tokens sale con 4", async () => {
      const fake = echo();
      fake.countTokens = () =>
        Promise.reject(new ProviderError("authentication", "sin credenciales"));
      const c = cli(fake);
      expect(await c.run("run", "cli/ok/saludo.yaml", "--dry-run")).toBe(4);
      expect(c.stderr()).toContain("Error al contar tokens: [authentication] sin credenciales");
    });
  });

  it("un rechazo hace fallar el trial aunque sus aserciones pasen", async () => {
    const fake = new FakeProvider().when({}, refusal("cyber", "Hola Ana Hola Luis"));
    const c = cli(fake);
    expect(await c.run("run", "cli/ok/saludo.yaml", "--trials", "1")).toBe(1);
    expect(c.stdout()).toContain("el modelo rechazó la petición (cyber)");
  });

  it("sale con 2 ante una suite inválida, sin crear el proveedor", async () => {
    const c = cli(echo());
    expect(await c.run("run", "cli/bad")).toBe(2);
    expect(c.stderr()).toMatch(/1 error de configuración:/);
    expect(c.stderr()).toMatch(
      /mala\.yaml:8:15 {2}cases\[0\]\.expect\[0\]\.type: tipo de aserción desconocido/,
    );
    expect(c.providerCreated()).toBe(false);
  });

  it("no corre nada si alguna de las suites es inválida", async () => {
    const fake = echo();
    const c = cli(fake);
    expect(await c.run("run", "cli/ok", "cli/bad")).toBe(2);
    expect(fake.calls).toHaveLength(0);
  });

  it.each([
    [["run", "no-existe"], "no existe la ruta: no-existe"],
    [["run", "cli/ok", "--model", "claude-opus"], "modelo desconocido: claude-opus"],
    [["run", "cli/ok/saludo.yaml", "--case", "pepe"], "caso desconocido: pepe"],
    [["run", "--trials", "0"], "--trials debe ser un entero mayor que 0"],
    [["run", "--concurrency", "x"], "--concurrency debe ser un entero mayor que 0"],
    [["run", "--opcion-inexistente"], "unknown option"],
  ])("sale con 2: %j", async (args, message) => {
    const c = cli(echo());
    expect(await c.run(...args)).toBe(2);
    expect(c.stderr()).toContain(message);
  });

  it("sale con 4 ante un error fatal del proveedor y no corre las suites restantes", async () => {
    const fake = new FakeProvider().when(
      {},
      failure("authentication", "credenciales inválidas", 401),
    );
    const c = cli(fake);
    expect(await c.run("run", "cli/ok")).toBe(4);
    expect(c.stdout()).toContain("✘ Corrida detenida: [authentication] credenciales inválidas");
    expect(c.stderr()).toContain("No se corrieron 1 suite(s) restante(s).");
  });

  it("sale con 4 si el modelo del juez no existe", async () => {
    const fake = new FakeProvider()
      .when({ model: "claude-opus-typo" }, failure("not_found", "modelo no encontrado", 404))
      .when({}, "Hola Ana");
    const c = cli(fake);
    expect(await c.run("run", "cli/judge")).toBe(4);
    expect(c.stdout()).toContain(
      "✘ Corrida detenida: [not_found] juez (claude-opus-typo): modelo no encontrado",
    );
  });

  it("aplica --model, --case, --trials y --concurrency", async () => {
    const fake = echo();
    const c = cli(fake);
    const code = await c.run(
      "run",
      "cli/ok/saludo.yaml",
      "--model",
      "claude-haiku-5-5",
      "--case",
      "ana,luis",
      "--trials",
      "3",
      "--concurrency",
      "1",
    );
    expect(code).toBe(0);
    expect(fake.calls).toHaveLength(6);
    expect(fake.maxInFlight).toBe(1);
  });

  it("--help y --version salen con 0", async () => {
    const c = cli(echo());
    expect(await c.run("--version")).toBe(0);
    expect(await c.run("run", "--help")).toBe(0);
    expect(c.stdout()).toContain("Usage: promptcheck run");
  });
});

describe("reportes JSON y HTML", () => {
  const OUT = join(FIXTURES, ".promptcheck", "last-run");

  it("run escribe run.json y report.html en .promptcheck/last-run/", async () => {
    const c = cli(echo());
    expect(await c.run("run", "cli/ok")).toBe(0);
    expect([...c.files.keys()].sort()).toEqual([join(OUT, "report.html"), join(OUT, "run.json")]);
    const report = parseRunReport(c.files.get(join(OUT, "run.json")) ?? "", "run.json");
    expect(report).toMatchObject({
      formatVersion: 1,
      exitCode: 0,
      startedAt: "2026-12-01T10:00:00.000Z",
      options: { cache: true },
    });
    expect(report.suites.map((s) => s.name)).toEqual(["Saludo", "Despedida"]);
    expect(report.suites[0]?.results[0]?.completion?.text).toBe("Hola Ana");
    expect(c.files.get(join(OUT, "report.html"))).toContain("<!doctype html>");
    expect(c.stdout()).toMatch(/Reporte: \.promptcheck.last-run.report\.html/);
  });

  it("guarda el código de salida y las opciones aunque la corrida falle", async () => {
    const fake = new FakeProvider({ default: "Hola Ana" });
    const c = cli(fake);
    const code = await c.run("run", "cli/ok/saludo.yaml", "-t", "1", "--no-cache", "-c", "luis");
    expect(code).toBe(1);
    const report = parseRunReport(c.files.get(join(OUT, "run.json")) ?? "", "run.json");
    expect(report.exitCode).toBe(1);
    expect(report.options).toEqual({ cases: ["luis"], trials: 1, cache: false });
  });

  it("--out elige otra carpeta", async () => {
    const c = cli(echo());
    await c.run("run", "cli/ok/saludo.yaml", "--out", "salida/corrida-1");
    expect([...c.files.keys()]).toContain(join(FIXTURES, "salida", "corrida-1", "run.json"));
  });

  it("--dry-run y los errores de configuración no escriben reportes", async () => {
    const c = cli(echo());
    await c.run("run", "cli/ok/saludo.yaml", "--dry-run");
    await c.run("run", "cli/bad/mala.yaml");
    expect(c.files.size).toBe(0);
  });

  it("si no se puede escribir el reporte, avisa sin cambiar el código de salida", async () => {
    const c = cli(echo());
    c.files.set = () => {
      throw new Error("EACCES");
    };
    expect(await c.run("run", "cli/ok/saludo.yaml")).toBe(0);
    expect(c.stderr()).toContain("No se pudo escribir el reporte en");
    expect(c.stderr()).toContain("EACCES");
  });

  it("promptcheck report regenera el HTML desde un run.json", async () => {
    const files = new Map<string, string>();
    await cli(echo(), new MemoryCache(), files).run("run", "cli/ok/saludo.yaml");
    files.delete(join(OUT, "report.html"));

    const c = cli(echo(), new MemoryCache(), files);
    expect(await c.run("report", ".promptcheck/last-run/run.json")).toBe(0);
    expect(c.providerCreated()).toBe(false);
    expect(files.get(join(OUT, "report.html"))).toContain("Saludo");

    expect(await c.run("report", ".promptcheck/last-run/run.json", "-o", "otro.html")).toBe(0);
    expect(files.has(join(FIXTURES, "otro.html"))).toBe(true);
  });

  it.each([
    ["que no existe", "nada.json", undefined, "Error: no se pudo leer nada.json"],
    [
      "que no es un reporte",
      "malo.json",
      '{"formatVersion": 99}',
      "formatVersion 99 no es compatible",
    ],
  ])("report con un archivo %s sale con 2", async (_name, file, content, message) => {
    const files = new Map<string, string>();
    if (content !== undefined) files.set(join(FIXTURES, file), content);
    const c = cli(echo(), new MemoryCache(), files);
    expect(await c.run("report", file)).toBe(2);
    expect(c.stderr()).toContain(message);
  });
});

describe("baseline y --ci", () => {
  const BASELINE = join(FIXTURES, "cli", "ok", ".baseline", "saludo.json");
  const SUMMARY = join(FIXTURES, "summary.md");
  const failsLuis = () =>
    new FakeProvider().when({}, (req) => (req.user.includes("Luis") ? "Hola" : "Hola Ana"));

  /** Corre la suite de saludo y guarda su baseline; devuelve los archivos en memoria. */
  async function withBaseline(): Promise<Map<string, string>> {
    const files = new Map<string, string>();
    expect(await cli(echo(), new MemoryCache(), files).run("run", "cli/ok/saludo.yaml")).toBe(0);
    const c = cli(echo(), new MemoryCache(), files);
    expect(await c.run("baseline", "save")).toBe(0);
    expect(c.stdout()).toMatch(/Baseline de "Saludo": cli.ok.\.baseline.saludo\.json/);
    return files;
  }

  it("baseline save guarda solo tasas, junto a la suite", async () => {
    const files = await withBaseline();
    const saved = JSON.parse(files.get(BASELINE) ?? "{}") as Record<string, unknown>;
    expect(saved).toMatchObject({
      formatVersion: 1,
      suite: "Saludo",
      savedAt: "2026-12-01T10:00:00.000Z",
      models: [{ model: "claude-haiku-5-5", passRate: 1, executed: 4, passed: 4 }],
    });
    expect(files.get(BASELINE)).not.toContain("Hola");
  });

  it("--ci sin regresión sale con 0 y escribe el resumen de GitHub", async () => {
    const files = await withBaseline();
    const c = cli(echo(), new MemoryCache(), files, { githubStepSummary: SUMMARY, color: true });
    expect(await c.run("run", "cli/ok/saludo.yaml", "--ci", "--no-cache")).toBe(0);
    expect(c.stdout()).toContain("✔ Sin regresiones contra el baseline");
    expect(c.stdout()).not.toContain("\u001b[");
    expect(files.get(SUMMARY)).toContain("## promptcheck: ✔ todo aprobado");
    expect(files.get(SUMMARY)).toContain("| claude-haiku-5-5 | 100 % ✔ | 100 % | 0 pts |");
  });

  it("--ci con regresión sale con 1 aunque la suite pase el umbral", async () => {
    // Umbral del 50 %: sin Luis la suite sigue aprobando, pero el caso se rompió.
    const files = new Map<string, string>();
    await cli(echo(), new MemoryCache(), files).run("run", "cli/ci/umbral-bajo.yaml");
    await cli(echo(), new MemoryCache(), files).run("baseline", "save");
    const c = cli(failsLuis(), new MemoryCache(), files, { githubStepSummary: SUMMARY });
    expect(await c.run("run", "cli/ci/umbral-bajo.yaml", "--ci", "--no-cache")).toBe(1);
    const out = c.stdout();
    expect(out).toContain("✔ Suite aprobada");
    expect(out).toContain("│ claude-haiku-5-5 │ 100 %    │ 50 %  │ −50 pts ✘  │");
    expect(out).toContain("✘ luis · claude-haiku-5-5 (2/2 → 0/2)");
    expect(out).toContain("✘ Regresión contra el baseline");
    expect(files.get(SUMMARY)).toContain("## promptcheck: ✘ falló");
    expect(files.get(SUMMARY)).toContain("✔ Suite aprobada · ✘ regresión contra el baseline");
  });

  it("sin baseline avisa y no falla por eso", async () => {
    const c = cli(echo());
    expect(await c.run("run", "cli/ok/saludo.yaml", "--ci")).toBe(0);
    expect(c.stdout()).toMatch(/⚠ Sin baseline \(cli.ok.\.baseline.saludo\.json\): no se compara/);
  });

  it("sin --ci no compara", async () => {
    const files = await withBaseline();
    const c = cli(failsLuis(), new MemoryCache(), files, { githubStepSummary: SUMMARY });
    expect(await c.run("run", "cli/ok/saludo.yaml", "--no-cache")).toBe(1);
    expect(c.stdout()).not.toContain("baseline");
    expect(files.has(SUMMARY)).toBe(false);
  });

  it("un baseline inválido es error de configuración antes de gastar", async () => {
    const files = new Map([[BASELINE, '{"formatVersion": 1, "suite": 3}']]);
    const c = cli(echo(), new MemoryCache(), files);
    expect(await c.run("run", "cli/ok/saludo.yaml", "--ci")).toBe(2);
    expect(c.providerCreated()).toBe(false);
    expect(c.stderr()).toMatch(/no es un baseline válido en suite/);
  });

  it("baseline save rechaza una corrida incompleta o inexistente", async () => {
    const files = new Map<string, string>();
    const fake = new FakeProvider().when({}, failure("authentication"));
    expect(await cli(fake, new MemoryCache(), files).run("run", "cli/ok/saludo.yaml")).toBe(4);
    const c = cli(echo(), new MemoryCache(), files);
    expect(await c.run("baseline", "save")).toBe(2);
    expect(c.stderr()).toContain("la corrida está incompleta (Saludo se detuvo antes de terminar)");
    expect(files.has(BASELINE)).toBe(false);

    const empty = cli(echo());
    expect(await empty.run("baseline", "save")).toBe(2);
    expect(empty.stderr()).toContain("Corre primero `promptcheck run`");
  });

  it("avisa si la corrida estaba filtrada", async () => {
    const files = new Map<string, string>();
    await cli(echo(), new MemoryCache(), files).run("run", "cli/ok/saludo.yaml", "-c", "ana");
    const c = cli(echo(), new MemoryCache(), files);
    expect(await c.run("baseline", "save")).toBe(0);
    expect(c.stdout()).toContain("el baseline solo tendrá esos modelos y casos");
  });
});

describe("promptcheck calibrate", () => {
  const SUITE = "cli/calibrate/juez.yaml";
  const CALIBRATION = join(FIXTURES, "calibration.yaml");
  const verdict = (pass: boolean) =>
    JSON.stringify({
      reasoning: pass ? "saluda" : "falta el nombre",
      score: pass ? 0.9 : 0.1,
      pass,
    });

  /** Haiku olvida el nombre de Luis en el segundo trial; el juez lo detecta. */
  const fake = () =>
    new FakeProvider()
      .when({ model: "claude-opus-5-5" }, (req) => verdict(/Hola (Ana|Luis)/.test(req.user)))
      .when({ user: "Luis" }, "Hola Luis", "Hola", "Hola Luis")
      .when({}, "Hola Ana");

  async function exported(...args: string[]) {
    const files = new Map<string, string>();
    expect(await cli(fake(), new MemoryCache(), files).run("run", SUITE)).toBe(1);
    const c = cli(fake(), new MemoryCache(), files);
    const code = await c.run("calibrate", "export", ...args);
    return { c, code, files };
  }

  const label = (text: string, labels: string[]) =>
    labels.reduce((t, l) => t.replace("human: # pass o fail", `human: ${l}`), text);

  it("export escribe calibration.yaml con las calificaciones del juez, sin veredictos en los ítems", async () => {
    const { c, code, files } = await exported();
    expect(code).toBe(0);
    expect(c.stdout()).toContain(
      'Exporté 6 de 6 calificaciones del juez de "Saludos con juez" a calibration.yaml ' +
        "(5 aprobadas y 1 reprobadas por el juez).",
    );
    expect(c.stdout()).toContain("con menos de 20 respuestas");
    const text = files.get(CALIBRATION) ?? "";
    expect(text.match(/human: # pass o fail/g)).toHaveLength(6);
    expect(text).toContain("id: ana/claude-haiku-5-5/1#2");
    expect(text).toMatch(/source: .promptcheck.last-run.run.json/);
  });

  it("export respeta --size y no pisa un archivo existente sin --force", async () => {
    const { files } = await exported("-n", "2");
    expect(files.get(CALIBRATION)?.match(/^ +human:/gm)).toHaveLength(2);

    const again = cli(fake(), new MemoryCache(), files);
    expect(await again.run("calibrate", "export")).toBe(2);
    expect(again.stderr()).toContain("calibration.yaml ya existe y puede tener etiquetas");
    expect(await again.run("calibrate", "export", "--force")).toBe(0);
    expect(files.get(CALIBRATION)?.match(/^ +human:/gm)).toHaveLength(6);
  });

  it("compare sale con 0 si el juez coincide y con 1 si no", async () => {
    const { files } = await exported();
    const text = files.get(CALIBRATION) ?? "";
    // Orden: ana 1-3 (pass), luis 1 (pass), luis 2 (fail), luis 3 (pass).
    files.set(CALIBRATION, label(text, ["pass", "pass", "pass", "pass", "fail", "pass"]));
    const ok = cli(fake(), new MemoryCache(), files);
    expect(await ok.run("calibrate", "compare")).toBe(0);
    expect(ok.stdout()).toContain("Concordancia: 100 % ✔");

    files.set(CALIBRATION, label(text, ["fail", "fail", "pass", "pass", "fail"]));
    const bad = cli(fake(), new MemoryCache(), files);
    expect(await bad.run("calibrate", "compare", "calibration.yaml")).toBe(1);
    expect(bad.stdout()).toContain("Etiquetas: 5 (1 sin etiquetar, no se cuentan)");
    expect(bad.stdout()).toContain("Concordancia: 60 % ✘");
    expect(bad.stdout()).toContain("✘ ana/claude-haiku-5-5/1#2: persona fail, juez pass (0,90)");
  });

  it.each([
    [[], "no tiene etiquetas"],
    [["quizás"], "(items.0.human): debe ser pass o fail"],
  ])("compare sale con 2 con un archivo sin etiquetas o inválido: %j", async (labels, message) => {
    const { files } = await exported();
    files.set(CALIBRATION, label(files.get(CALIBRATION) ?? "", labels));
    const c = cli(fake(), new MemoryCache(), files);
    expect(await c.run("calibrate", "compare")).toBe(2);
    expect(c.stderr()).toContain(message);
  });

  it("export y compare fallan con código 2 si falta el archivo o no hay juez", async () => {
    const none = cli(echo());
    expect(await none.run("calibrate", "export")).toBe(2);
    expect(none.stderr()).toContain("Corre primero `promptcheck run`");
    expect(await none.run("calibrate", "compare")).toBe(2);
    expect(none.stderr()).toContain("Créalo con `promptcheck calibrate export`");

    const files = new Map<string, string>();
    await cli(echo(), new MemoryCache(), files).run("run", "cli/ok/saludo.yaml");
    const noJudge = cli(echo(), new MemoryCache(), files);
    expect(await noJudge.run("calibrate", "export")).toBe(2);
    expect(noJudge.stderr()).toContain("ninguna suite de .promptcheck");
  });

  it("export pide --suite si hay varias suites con juez", async () => {
    const files = new Map<string, string>();
    const run = cli(fake(), new MemoryCache(), files);
    await run.run("run", SUITE, "cli/calibrate/juez.yaml");
    const c = cli(fake(), new MemoryCache(), files);
    expect(await c.run("calibrate", "export", "--suite", "otra")).toBe(2);
    expect(c.stderr()).toContain('no hay una suite con juez llamada "otra"');
    expect(await c.run("calibrate", "export", "--suite", SUITE)).toBe(0);
  });
});

describe("sin ANTHROPIC_API_KEY", () => {
  // Proveedor real con un entorno vacío: falla antes de llamar, así que no toca la red.
  const noKey = () =>
    cli(echo(), new MemoryCache(), new Map(), {
      createProvider: () => new AnthropicProvider({ env: {} }),
    });

  it.each([
    [["run", "cli/ok/saludo.yaml", "--no-cache"]],
    [["run", "cli/ok/saludo.yaml", "--dry-run", "--no-cache"]],
  ])("%j se detiene con 4 y dice cómo definir la key", async (args) => {
    const c = noKey();
    expect(await c.run(...args)).toBe(4);
    expect(`${c.stdout()}\n${c.stderr()}`).toContain(MISSING_API_KEY);
    expect(`${c.stdout()}\n${c.stderr()}`).not.toContain("[unknown]");
  });
});
