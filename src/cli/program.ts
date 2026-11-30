import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Command, CommanderError, InvalidArgumentError } from "commander";
import pc from "picocolors";
import { FileCache } from "../cache/store.js";
import { AnthropicProvider } from "../providers/anthropic.js";
import { VERSION } from "../version.js";
import { DEFAULT_SAMPLE_SIZE } from "../stats/calibration.js";
import { baselineSaveCommand } from "./commands/baseline.js";
import {
  DEFAULT_CALIBRATION_FILE,
  calibrateCompareCommand,
  calibrateExportCommand,
} from "./commands/calibrate.js";
import type { CalibrateExportFlags } from "./commands/calibrate.js";
import { initCommand } from "./commands/init.js";
import { reportCommand } from "./commands/report.js";
import type { ReportFlags } from "./commands/report.js";
import { runCommand } from "./commands/run.js";
import type { RunDeps, RunFlags } from "./commands/run.js";
import { EXIT } from "./exit-codes.js";
import { CACHE_DIR, DEFAULT_OUT_DIR } from "./paths.js";

/** Dependencias de la CLI; en las pruebas se reemplazan (proveedor falso, salida capturada). */
export type CliDeps = RunDeps;

export function defaultDeps(): CliDeps {
  const progress = process.stderr.isTTY
    ? (done: number, total: number) => {
        process.stderr.write(`\r  ${done}/${total} trials`);
        if (done === total) process.stderr.write("\r\x1b[K");
      }
    : undefined;
  const cwd = process.cwd();
  const summary = process.env.GITHUB_STEP_SUMMARY;
  return {
    createProvider: () => new AnthropicProvider(),
    createCache: () => new FileCache(join(cwd, CACHE_DIR)),
    cwd,
    stdout: (text) => process.stdout.write(`${text}\n`),
    stderr: (text) => process.stderr.write(`${text}\n`),
    color: pc.isColorSupported,
    ...(progress === undefined ? {} : { progress }),
    writeFile: async (path, content) => {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, content, "utf8");
    },
    readFile: (path) => readFile(path, "utf8"),
    appendFile: (path, content) => appendFile(path, content, "utf8"),
    now: () => new Date(),
    ...(summary === undefined || summary === "" ? {} : { githubStepSummary: summary }),
  };
}

const positiveNumber = (name: string) => (value: string) => {
  const n = Number(value);
  if (value.trim() === "" || !Number.isFinite(n) || n <= 0) {
    throw new InvalidArgumentError(
      `${name} debe ser un número mayor que 0 (en USD, por ejemplo 0.50)`,
    );
  }
  return n;
};

const positiveInt = (name: string) => (value: string) => {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) {
    throw new InvalidArgumentError(`${name} debe ser un entero mayor que 0`);
  }
  return n;
};

/** Acepta `--model a --model b` y `--model a,b`. */
const collect = (value: string, previous: string[] | undefined): string[] => [
  ...(previous ?? []),
  ...value
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean),
];

interface RunOptions extends RunFlags {
  color: boolean;
}

/** Construye el programa. `setExit` recibe el código de salida de cada comando. */
export function createProgram(
  deps: CliDeps = defaultDeps(),
  setExit: (code: number) => void = () => undefined,
): Command {
  const program = new Command()
    .name("promptcheck")
    .description("Evalúa prompts de Claude como si fueran pruebas unitarias.")
    .version(VERSION, "-v, --version", "muestra la versión")
    .helpOption("-h, --help", "muestra la ayuda")
    .helpCommand("help [comando]", "muestra la ayuda de un comando")
    .configureOutput({
      writeOut: (s) => {
        deps.stdout(s.replace(/\n$/, ""));
      },
      writeErr: (s) => {
        deps.stderr(s.replace(/\n$/, ""));
      },
    })
    .exitOverride();

  program
    .command("init")
    .description(
      "crea evals/ con una suite de ejemplo, ignora .promptcheck/ en git y agrega un workflow de GitHub Actions",
    )
    .argument("[carpeta]", "carpeta del proyecto (por defecto, la actual)")
    .action(async (dir: string | undefined) => {
      setExit(await initCommand(dir, deps));
    });

  program
    .command("run")
    .description("corre las suites (archivos o carpetas; por defecto, evals/)")
    .argument("[rutas...]", "archivos .yaml o carpetas con suites", ["evals"])
    .option(
      "-m, --model <ids>",
      "solo estos modelos, por id o id@effort (repetible o separados por comas)",
      collect,
    )
    .option("-c, --case <ids>", "solo estos casos (repetible o separados por comas)", collect)
    .option("-t, --trials <n>", "repeticiones por caso y modelo", positiveInt("--trials"))
    .option(
      "--concurrency <n>",
      "llamadas simultáneas (por defecto 4)",
      positiveInt("--concurrency"),
    )
    .option(
      "--max-cost <usd>",
      "deja de llamar a la API al llegar a este gasto en USD (código de salida 3)",
      positiveNumber("--max-cost"),
    )
    .option("--dry-run", "estima el costo contando tokens, sin generar respuestas")
    .option(
      "--out <carpeta>",
      `dónde escribir run.json y report.html (por defecto ${DEFAULT_OUT_DIR})`,
    )
    .option(
      "--ci",
      "modo CI: sin colores, compara con el baseline, escribe el resumen de GitHub y sale con 1 si hay regresión",
    )
    .option("--no-cache", "no usa la caché de respuestas (ni lee ni guarda)")
    .option("--no-color", "salida sin colores")
    .action(async (paths: string[], opts: RunOptions) => {
      const { color, ...flags } = opts;
      const useColor = deps.color && color && flags.ci !== true;
      setExit(await runCommand(paths, flags, { ...deps, color: useColor }));
    });

  program
    .command("baseline")
    .description("administra el baseline contra el que compara `run --ci`")
    .command("save")
    .description(
      "guarda las tasas de la última corrida como baseline (.baseline/<suite>.json junto a cada suite)",
    )
    .argument("[run.json]", `reporte de la corrida (por defecto ${DEFAULT_OUT_DIR}/run.json)`)
    .action(async (input: string | undefined) => {
      setExit(await baselineSaveCommand(input, deps));
    });

  const calibrate = program
    .command("calibrate")
    .description("mide cuánto coincide el juez LLM con etiquetas puestas a mano");
  calibrate
    .command("export")
    .description(
      "exporta una muestra de calificaciones del juez a un YAML para etiquetarlas (human: pass|fail)",
    )
    .argument("[run.json]", `reporte de la corrida (por defecto ${DEFAULT_OUT_DIR}/run.json)`)
    .option(
      "-s, --suite <nombre>",
      "suite a calibrar, por nombre o archivo (si hay varias con juez)",
    )
    .option(
      "-n, --size <n>",
      `cuántas respuestas exportar (por defecto ${String(DEFAULT_SAMPLE_SIZE)})`,
      positiveInt("--size"),
    )
    .option(
      "-o, --output <archivo>",
      `archivo de calibración (por defecto ${DEFAULT_CALIBRATION_FILE})`,
    )
    .option("--force", "reemplaza el archivo si ya existe (se pierden sus etiquetas)")
    .action(async (input: string | undefined, opts: CalibrateExportFlags) => {
      setExit(await calibrateExportCommand(input, opts, deps));
    });
  calibrate
    .command("compare")
    .description(
      "compara las etiquetas con el juez: concordancia, falsos positivos y negativos, kappa",
    )
    .argument("[archivo]", `archivo de calibración (por defecto ${DEFAULT_CALIBRATION_FILE})`)
    .option("--no-color", "salida sin colores")
    .action(async (input: string | undefined, opts: { color: boolean }) => {
      setExit(await calibrateCompareCommand(input, { ...deps, color: deps.color && opts.color }));
    });

  program
    .command("report")
    .description("regenera el reporte HTML desde un run.json, sin llamar a la API")
    .argument("<run.json>", "reporte JSON de una corrida")
    .option(
      "-o, --output <archivo>",
      "archivo HTML de salida (por defecto, report.html junto al JSON)",
    )
    .action(async (input: string, opts: ReportFlags) => {
      setExit(await reportCommand(input, opts, deps));
    });

  return program;
}

/** Ejecuta la CLI y devuelve el código de salida (sin llamar a process.exit). */
export async function runCli(
  argv: readonly string[],
  deps: CliDeps = defaultDeps(),
): Promise<number> {
  let code: number = EXIT.OK;
  const program = createProgram(deps, (c) => (code = c));
  try {
    await program.parseAsync([...argv], { from: "user" });
  } catch (err) {
    if (err instanceof CommanderError) {
      // --help y --version terminan con código 0; un flag o argumento inválido, con 2.
      return err.exitCode === 0 ? EXIT.OK : EXIT.CONFIG;
    }
    throw err;
  }
  return code;
}
