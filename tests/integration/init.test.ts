import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { MemoryCache } from "../../src/cache/store.js";
import { defaultDeps, runCli } from "../../src/cli/program.js";
import type { CliDeps } from "../../src/cli/program.js";
import { EXAMPLE_SUITE, workflowTemplate } from "../../src/cli/init/templates.js";
import { parseSuite } from "../../src/config/load.js";
import { FakeProvider } from "../../src/providers/fake.js";
import { VERSION } from "../../src/version.js";

/**
 * `init` escribe archivos de verdad, así que estas pruebas usan una carpeta temporal (nunca la
 * red: el proveedor es un FakeProvider).
 */
let dir: string;
let out: string[];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "promptcheck-init-"));
  out = [];
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const deps = (fake = new FakeProvider()): CliDeps => {
  const base = defaultDeps();
  const { progress: _progress, githubStepSummary: _summary, ...rest } = base;
  return {
    ...rest,
    cwd: dir,
    createProvider: () => fake,
    createCache: () => new MemoryCache(),
    stdout: (s) => out.push(s),
    stderr: (s) => out.push(s),
    color: false,
  };
};

/** Respuestas correctas para la suite de ejemplo. */
const answers = () =>
  new FakeProvider()
    .when({ user: "contraseña" }, '{"categoria": "cuenta", "urgente": false}')
    .when({ user: "dos veces" }, '```json\n{"categoria": "pagos", "urgente": true}\n```')
    .when({ user: "se cierra" }, '{"categoria": "bug", "urgente": true}');

describe("promptcheck init", () => {
  it("en una carpeta vacía, init y luego run funcionan", async () => {
    expect(await runCli(["init"], deps())).toBe(0);
    const text = out.join("\n");
    expect(text).toContain(`✔ Creé ${join("evals", "ejemplo.yaml")}`);
    expect(text).toContain(`✔ Creé ${join(".github", "workflows", "promptcheck.yml")}`);
    expect(text).toContain("✔ Creé .gitignore con .promptcheck/");
    expect(text).toContain("Siguientes pasos:");
    expect(await readFile(join(dir, ".gitignore"), "utf8")).toContain("\n.promptcheck/\n");

    out = [];
    expect(await runCli(["run", "--no-cache"], deps(answers()))).toBe(0);
    expect(out.join("\n")).toContain("✔ Suite aprobada");
  });

  it("no sobrescribe nada y agrega .promptcheck/ a un .gitignore existente", async () => {
    await runCli(["init"], deps());
    await writeFile(join(dir, "evals", "ejemplo.yaml"), "mía");
    await writeFile(join(dir, ".gitignore"), "node_modules/");

    out = [];
    expect(await runCli(["init"], deps())).toBe(0);
    const text = out.join("\n");
    expect(text).toContain(`· ${join("evals", "ejemplo.yaml")} ya existe: no se modificó.`);
    expect(text).toContain("✔ Agregué .promptcheck/ a .gitignore");
    expect(await readFile(join(dir, "evals", "ejemplo.yaml"), "utf8")).toBe("mía");
    expect(await readFile(join(dir, ".gitignore"), "utf8")).toMatch(
      /^node_modules\/\n\n# promptcheck.*\n\.promptcheck\/\n$/,
    );

    out = [];
    await runCli(["init"], deps());
    expect(out.join("\n")).toContain("· .gitignore ya ignora .promptcheck/");
  });

  it("acepta una carpeta y dice cómo entrar a ella", async () => {
    expect(await runCli(["init", "proyecto"], deps())).toBe(0);
    expect(await readFile(join(dir, "proyecto", "evals", "ejemplo.yaml"), "utf8")).toBe(
      EXAMPLE_SUITE,
    );
    expect(out.join("\n")).toContain("  1. cd proyecto");
  });
});

describe("plantillas", () => {
  it("la suite de ejemplo es válida y barata (un modelo Haiku, sin juez)", async () => {
    const suite = await parseSuite(EXAMPLE_SUITE, join(dir, "evals", "ejemplo.yaml"));
    expect(suite.models).toEqual([{ id: "claude-haiku-5-5", effort: "low" }]);
    expect(suite.judge).toBeUndefined();
    expect(suite.defaults.trials).toBe(2);
    expect(suite.cases).toHaveLength(3);
  });

  it("el workflow fija la versión, lee la key de los secretos y salta los forks", () => {
    const workflow = parse(workflowTemplate("1.2.3")) as {
      jobs: { evals: { if: string; steps: { run?: string; env?: Record<string, string> }[] } };
    };
    const run = workflow.jobs.evals.steps.find((s) => s.run !== undefined);
    expect(run?.run).toBe("npx --yes promptcheck@1.2.3 run evals --ci --max-cost 1");
    expect(run?.env).toEqual({ ANTHROPIC_API_KEY: "${{ secrets.ANTHROPIC_API_KEY }}" });
    expect(workflow.jobs.evals.if).toContain("head.repo.full_name == github.repository");
  });
});

describe("action/action.yml", () => {
  const ACTION = fileURLToPath(new URL("../../action/action.yml", import.meta.url));
  interface Step {
    run?: string;
    env?: Record<string, string>;
  }
  const load = async () =>
    parse(await readFile(ACTION, "utf8")) as {
      inputs: Record<string, { default?: string; required?: boolean }>;
      runs: { using: string; steps: Step[] };
    };

  it("usa por defecto la versión actual del paquete", async () => {
    const action = await load();
    expect(action.runs.using).toBe("composite");
    expect(action.inputs.version?.default).toBe(VERSION);
    expect(action.inputs["anthropic-api-key"]?.required).toBe(true);
  });

  it("no interpola inputs dentro de run: (evita inyección de comandos)", async () => {
    const steps = (await load()).runs.steps.filter((s) => s.run !== undefined);
    expect(steps.length).toBeGreaterThan(0);
    for (const step of steps) expect(step.run).not.toContain("${{");
    expect(steps[0]?.env?.ANTHROPIC_API_KEY).toBe("${{ inputs.anthropic-api-key }}");
  });
});
