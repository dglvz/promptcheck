import { join, relative, resolve } from "node:path";
import { VERSION } from "../../version.js";
import { EXIT } from "../exit-codes.js";
import type { ExitCode } from "../exit-codes.js";
import {
  EXAMPLE_SUITE,
  GITIGNORE_BLOCK,
  GITIGNORE_ENTRY,
  workflowTemplate,
} from "../init/templates.js";
import type { RunDeps } from "./run.js";

type Deps = Pick<RunDeps, "cwd" | "stdout" | "readFile" | "writeFile">;

const readIfExists = (path: string, deps: Deps): Promise<string | undefined> =>
  deps.readFile(path).then(
    (content) => content,
    () => undefined,
  );

/** `.promptcheck/` ya ignorado, con o sin barra final o barra inicial. */
const ignoresPromptcheck = (gitignore: string): boolean =>
  gitignore
    .split(/\r?\n/)
    .map((l) => l.trim())
    .some((l) => /^\/?\.promptcheck\/?$/.test(l));

/**
 * `promptcheck init [carpeta]`: crea una suite de ejemplo, ignora `.promptcheck/` en git y
 * agrega un workflow de GitHub Actions. Nunca sobrescribe un archivo existente.
 */
export async function initCommand(dir: string | undefined, deps: Deps): Promise<ExitCode> {
  const root = resolve(deps.cwd, dir ?? ".");
  const shown = (path: string) => relative(deps.cwd, path) || path;

  const files: [string, string][] = [
    [join(root, "evals", "ejemplo.yaml"), EXAMPLE_SUITE],
    [join(root, ".github", "workflows", "promptcheck.yml"), workflowTemplate(VERSION)],
  ];
  for (const [path, content] of files) {
    if ((await readIfExists(path, deps)) !== undefined) {
      deps.stdout(`· ${shown(path)} ya existe: no se modificó.`);
      continue;
    }
    await deps.writeFile(path, content);
    deps.stdout(`✔ Creé ${shown(path)}`);
  }

  const gitignore = join(root, ".gitignore");
  const current = await readIfExists(gitignore, deps);
  if (current !== undefined && ignoresPromptcheck(current)) {
    deps.stdout(`· ${shown(gitignore)} ya ignora ${GITIGNORE_ENTRY}`);
  } else {
    const separator =
      current === undefined || current === "" ? "" : current.endsWith("\n") ? "\n" : "\n\n";
    await deps.writeFile(gitignore, `${current ?? ""}${separator}${GITIGNORE_BLOCK}`);
    deps.stdout(
      current === undefined
        ? `✔ Creé ${shown(gitignore)} con ${GITIGNORE_ENTRY}`
        : `✔ Agregué ${GITIGNORE_ENTRY} a ${shown(gitignore)}`,
    );
  }

  const steps = [
    "Define la variable de entorno ANTHROPIC_API_KEY con tu API key (promptcheck solo la lee de ahí)",
    "npx promptcheck run --dry-run    # estima el costo sin generar respuestas",
    "npx promptcheck run              # corre las suites de evals/",
    "npx promptcheck baseline save    # referencia contra la que compara el CI",
    "Agrega el secreto ANTHROPIC_API_KEY al repo para el workflow de GitHub Actions.",
  ];
  if (root !== resolve(deps.cwd)) steps.unshift(`cd ${shown(root)}`);
  deps.stdout(
    ["", "Siguientes pasos:", ...steps.map((s, i) => `  ${String(i + 1)}. ${s}`)].join("\n"),
  );
  return EXIT.OK;
}
