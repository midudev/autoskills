---
description: Ejecuta lint, formato, build, tests y registry
---

Ejecuta una validación completa del proyecto.

Argumentos recibidos: `$ARGUMENTS`

Pasos:

1. Ejecuta el lint del repo:
   `bun run lint`
2. Comprueba el formato:
   `bun run fmt:check`
3. Compila `packages/autoskills`:
   `bun run --cwd packages/autoskills build`
4. Ejecuta todos los tests de `packages/autoskills`:
   `bun run --cwd packages/autoskills test`
5. Valida el registry de skills:
   `bun run --cwd packages/autoskills validate:registry`

Si `$ARGUMENTS` incluye una pista como `quick`, `tests`, `lint`, `format`, `build` o `registry`, prioriza solo esos checks y explica qué has omitido.

Al terminar, resume el resultado separando los fallos por lint, formato, build, tests o registry.
