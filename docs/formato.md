# Formato de las suites

Una suite es un archivo YAML con los modelos a probar, el prompt y los casos. `promptcheck run`
acepta archivos o carpetas: en una carpeta busca todos los `.yaml` y `.yml`, recursivamente, sin
entrar en carpetas ocultas (como `.baseline/` o `.promptcheck/`).

Todos los objetos son estrictos: una llave mal escrita (`expcet`) es un error, no algo que se
ignora. Cada error indica archivo, línea, columna y campo, y se informan todos juntos antes de
llamar a la API.

## Ejemplo completo

```yaml
name: Clasificación de tickets # obligatorio
description: Opcional, solo informativo.
models:
  - claude-haiku-5-5 # solo el id
  - { id: claude-opus-5-5, effort: low } # con esfuerzo
defaults:
  trials: 3 # repeticiones por caso y modelo (por defecto 1)
  max_tokens: 1024 # tope de salida, incluido el razonamiento (por defecto 1024)
  cache_system: true # system prompt cacheable (por defecto false)
prompt:
  system: file://prompts/clasificador.md # opcional
  user: "Ticket:\n{{texto}}" # obligatorio
judge: # solo si algún caso usa llm_judge
  model: claude-sonnet-5-5
  effort: low
cases:
  - id: correo-reset # letras, números, - y _; único en la suite
    description: Opcional.
    vars: { texto: "No me llega el correo" }
    expect:
      - type: json_path_equals
        path: categoria
        value: cuenta
thresholds:
  pass_rate: 0.9 # por defecto 1
  max_regression: 0.05 # por defecto 0.05
```

## Campos

### `models`

Lista de al menos un modelo. Cada uno es un id (`claude-haiku-5-5`) o un objeto `{ id, effort }`.

- `effort` es `low`, `medium`, `high`, `xhigh` o `max` y se envía como `output_config.effort`.
  Sin él, el modelo usa su esfuerzo por defecto, que cambia entre modelos: conviene fijarlo.
- Un modelo con `effort` se identifica como `id@effort` en los trials, el reporte y el
  baseline. Así se puede comparar el mismo modelo con distintos esfuerzos.
- El mismo `id@effort` no puede repetirse.

### `defaults`

| Campo          | Por defecto | Qué hace                                                                                      |
| -------------- | ----------- | --------------------------------------------------------------------------------------------- |
| `trials`       | `1`         | Repeticiones de cada caso con cada modelo. `--trials` lo reemplaza.                           |
| `max_tokens`   | `1024`      | Tope de tokens de salida. Los modelos 5.5 razonan siempre y ese razonamiento cuenta aquí.     |
| `cache_system` | `false`     | Envía el system con `cache_control: { type: "ephemeral" }` (ver el README, _Prompt caching_). |

No hay `temperature`, `top_p` ni `top_k`: los modelos actuales los rechazan. La variabilidad se
mide con `trials`.

### `prompt`

- `user` (obligatorio) y `system` (opcional) son texto con `{{variables}}`.
- Cualquiera de los dos puede ser `file://ruta`, relativa a la carpeta de la suite (también
  `file:///ruta/absoluta`). El archivo se lee como texto.
- No hay prefill del asistente: el único mensaje es el del usuario.

### Variables

`{{nombre}}` (o `{{ nombre }}`) se reemplaza por `vars.nombre` del caso. El nombre usa letras,
números y `_`. Los valores pueden ser texto, números o booleanos. Una variable que falta en
algún caso es un error de configuración que indica el caso y la variable. No hay escapes ni
expresiones.

### `judge`

Modelo (`model`) y esfuerzo opcional (`effort`) del juez de las aserciones `llm_judge`. Es
obligatorio si algún caso usa `llm_judge`. Ver [calificadores.md](calificadores.md#llm_judge).

### `cases`

Lista de al menos un caso:

- `id`: identificador estable (aparece en el reporte, el baseline y la calibración).
- `description`: opcional.
- `vars`: variables para el prompt.
- `expect`: al menos una aserción. Ver [calificadores.md](calificadores.md).

### `thresholds`

- `pass_rate`: la suite aprueba si **cada modelo** llega a esta tasa (ver el README, _Cómo se
  calcula la aprobación_).
- `max_regression`: caída máxima permitida contra el baseline en `run --ci`, en proporción
  (`0.05` = 5 puntos). Ver [ci.md](ci.md).

### `fallbacks`

Reservado: `fallbacks: default` se acepta pero todavía no tiene efecto. promptcheck no usa
modelos de respaldo, porque mezclar modelos en una comparación la distorsiona (ver
[diseño.md](diseño.md)).
