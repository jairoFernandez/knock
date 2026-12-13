// Spanish strings for the trainer. Key: the English text as written in t("…").

export const TRAIN: Record<string, string> = {
  // Rail and shell
  Train: "Entrenar",
  Practice: "Practicar",
  Learn: "Teoría",
  Dashboard: "Panel",
  "Filter problems…": "Filtrar problemas…",
  "Filter lessons…": "Filtrar lecciones…",
  "Nothing matches.": "Nada coincide.",
  Other: "Otros",

  // Start picker
  Language: "Lenguaje",
  Mode: "Modo",
  Start: "Empezar",
  "Typing target": "Transcripción",
  Blind: "A ciegas",
  Assisted: "Asistido",
  "The solution as ghost text; only the correct character advances.":
    "La solución en texto fantasma; solo avanza el carácter correcto.",
  "No statement, no ghost text. Pure recall.":
    "Sin enunciado ni texto fantasma. Memoria pura.",
  "The model offers the next line after a pause. Tab takes it, and it costs a hint.":
    "El modelo ofrece la línea siguiente tras una pausa. Tab la acepta y cuenta como pista.",
  "Failing tests first, then the implementation. Needs the test runner.":
    "Primero los tests que fallan, luego la implementación. Necesita el runner.",

  // Practice surface
  "typing target": "transcripción",
  blind: "a ciegas",
  assisted: "asistido",
  wpm: "ppm",
  accuracy: "precisión",
  elapsed: "tiempo",
  characters: "caracteres",
  Hint: "Pista",
  Finish: "Terminar",
  Discard: "Descartar",
  "Reveal solution": "Ver la solución",
  "Hide solution": "Ocultar la solución",
  "Type the solution": "Escribe la solución",
  "Write the implementation…": "Escribe la implementación…",
  "Words per minute over the time you were actually typing":
    "Palabras por minuto sobre el tiempo que realmente estuviste escribiendo",
  "Correct keystrokes over total keystrokes":
    "Pulsaciones correctas sobre pulsaciones totales",
  "Costs a point on the record for this session":
    "Cuesta un punto en el registro de esta sesión",
  "Blind mode: the statement is hidden on purpose. Write it from memory.":
    "Modo a ciegas: el enunciado está oculto a propósito. Escríbelo de memoria.",
  "Only the next character of the solution goes through. Backspace corrects.":
    "Solo pasa el siguiente carácter de la solución. Retroceso corrige.",
  "Nothing is checked as you type. Paste is blocked.":
    "No se comprueba nada mientras escribes. Pegar está bloqueado.",
  "Paste is disabled during practice — type it out.":
    "Pegar está desactivado durante la práctica: escríbelo.",
  "Expected {char}": "Se esperaba {char}",
  paste: "pegar",
  "Transcribed — finish to record the session.":
    "Transcrito: termina para registrar la sesión.",
  "Did you solve it?": "¿Lo resolviste?",
  Yes: "Sí",
  "Not yet": "Todavía no",

  // Dashboard
  "Your practice": "Tu práctica",
  Refresh: "Actualizar",
  "day streak": "días seguidos",
  "best {count}": "mejor {count}",
  "{count} days practised": "{count} días practicados",
  "avg wpm": "ppm media",
  "{percent} solved": "{percent} resueltos",
  sessions: "sesiones",
  practised: "practicados",
  Today: "Hoy",
  problems: "problemas",
  minutes: "minutos",
  "goal met": "meta cumplida",
  "Last 30 days": "Últimos 30 días",
  "Where you keep slipping": "Donde sigues fallando",
  Topic: "Tema",
  Attempts: "Intentos",
  Solved: "Resueltos",
  Accuracy: "Precisión",
  "Pick a problem on the left to start. Nothing is sent anywhere: the catalogue ships with the app and your history stays on this machine.":
    "Elige un problema de la izquierda para empezar. Nada sale de aquí: el catálogo viene con la app y tu historial se queda en esta máquina.",

  // Session summary
  "{count} mistyped": "{count} mal tecleados",
  "Recorded as solved.": "Registrado como resuelto.",
  "Recorded as an attempt.": "Registrado como intento.",
  "{count} hints used": "{count} pistas usadas",
  "Practise it again": "Practicarlo otra vez",
  "Back to the dashboard": "Volver al panel",
  "Show the reference solution": "Ver la solución de referencia",

  // Tests
  TDD: "TDD",
  "The failing tests are the statement; you write the implementation.":
    "Los tests que fallan son el enunciado; tú escribes la implementación.",
  "Run tests": "Correr los tests",
  "running tests…": "corriendo los tests…",
  "Run the exercise's tests (Cmd/Ctrl+Enter)":
    "Corre los tests del ejercicio (Cmd/Ctrl+Enter)",
  "Run the tests as often as you like: Cmd/Ctrl+Enter.":
    "Corre los tests cuantas veces quieras: Cmd/Ctrl+Enter.",
  "Test-first: the tests below are the specification. Make them pass.":
    "Primero los tests: los de abajo son la especificación. Haz que pasen.",
  "Show the tests": "Ver los tests",
  "Hide the tests": "Ocultar los tests",
  "tests passed": "tests en verde",
  "tests failed": "tests en rojo",
  "tests timed out": "los tests no terminaron",
  close: "cerrar",
  "The tests cannot run here": "Los tests no pueden correr aquí",
  "The TypeScript exercises run with `bun test`. Install Bun from bun.sh.":
    "Los ejercicios de TypeScript corren con `bun test`. Instala Bun desde bun.sh.",
  "The JavaScript exercises run with `bun test`. Install Bun from bun.sh.":
    "Los ejercicios de JavaScript corren con `bun test`. Instala Bun desde bun.sh.",
  "The Python exercises run with pytest. Install it with `python3 -m pip install pytest`.":
    "Los ejercicios de Python corren con pytest. Instálalo con `python3 -m pip install pytest`.",
  "{count} test runs": "{count} corridas de tests",

  // Goal and history
  edit: "editar",
  open: "abrir",
  Save: "Guardar",
  "Either half satisfies the day.": "Con cualquiera de las dos se cumple el día.",
  "Stored in": "Guardado en",
  "Clear history": "Borrar el historial",
  "Clear practice history": "Borrar el historial de práctica",
  "Every recorded session goes, with the streak and the stats. The problems and lessons stay.":
    "Se van todas las sesiones registradas, con la racha y las estadísticas. Los problemas y las lecciones se quedan.",
  "Clear it": "Borrarlo",

  // Studio: the model, generation, lessons
  Studio: "Taller",
  "Check the model": "Comprobar el modelo",
  "checking…": "comprobando…",
  "not reachable": "sin conexión",
  "no model": "sin modelo",
  "model settings": "ajustes del modelo",
  "hide settings": "ocultar ajustes",
  Provider: "Proveedor",
  "OpenAI-compatible": "Compatible con OpenAI",
  Endpoint: "Endpoint",
  Model: "Modelo",
  "whatever is installed": "lo que esté instalado",
  "API key": "Clave de API",
  "a key is stored": "hay una clave guardada",
  "remove it": "quitarla",
  "The key is written to a file of its own, readable only by you, and never read back out to this window.":
    "La clave se guarda en un archivo aparte, legible solo por ti, y nunca vuelve a esta ventana.",
  "saving…": "guardando…",
  "Generate problems": "Generar problemas",
  "Every problem's tests are run before it is kept: they must pass against the reference solution and fail against the starter. A model that writes a plausible but wrong exercise is turned away rather than saved.":
    "Los tests de cada problema se ejecutan antes de guardarlo: tienen que pasar con la solución de referencia y fallar con el esqueleto. Un ejercicio que parece correcto pero no lo es se descarta en vez de guardarse.",
  Pattern: "Patrón",
  Difficulty: "Dificultad",
  easy: "fácil",
  medium: "media",
  hard: "difícil",
  Languages: "Lenguajes",
  "How many": "Cuántos",
  "Or a statement of your own": "O un enunciado tuyo",
  "Leave this empty to let the model invent the problem.":
    "Déjalo vacío para que el modelo invente el problema.",
  Generate: "Generar",
  "generating…": "generando…",
  "Pick at least one language.": "Elige al menos un lenguaje.",
  "No model is reachable yet.": "Todavía no hay ningún modelo accesible.",
  "Write a lesson": "Escribir una lección",
  "Prose and a reference implementation per language, added to the Learn list.":
    "Explicación y una implementación de referencia por lenguaje, añadidas a Teoría.",
  "e.g. Kadane's algorithm, Floyd's cycle detection, KMP":
    "p. ej. algoritmo de Kadane, detección de ciclos de Floyd, KMP",
  Category: "Categoría",
  "Write it": "Escribirla",
  "writing…": "escribiendo…",
  'Open "{title}"': 'Abrir "{title}"',
  "What happened": "Qué pasó",
  "asking the model": "preguntando al modelo",
  "fixing what came back": "corrigiendo lo que devolvió",
  "running the tests": "ejecutando los tests",
  saved: "guardado",
  rejected: "descartado",
  attempt: "intento",
  "Nothing was saved.": "No se guardó nada.",
  "{count} rejected": "{count} descartados",

  // Coach and assisted mode
  Coach: "Entrenador",
  Ask: "Preguntar",
  "asking…": "preguntando…",
  "thinking…": "pensando…",
  clear: "limpiar",
  "Ask the coach… (Cmd/Ctrl+Enter to send)":
    "Pregunta al entrenador… (Cmd/Ctrl+Enter para enviar)",
  "Ask about the approach, the complexity, or why your attempt is wrong. The coach can see the statement, the reference solution and what you have written.":
    "Pregunta por el enfoque, la complejidad o por qué tu intento falla. El entrenador ve el enunciado, la solución de referencia y lo que has escrito.",
  "Ask anything about algorithms and data structures.":
    "Pregunta lo que quieras sobre algoritmos y estructuras de datos.",
  "The coach can see the statement, the solution and what you have written":
    "El entrenador ve el enunciado, la solución y lo que has escrito",
  "Tab takes the suggestion, Escape dismisses it.":
    "Tab acepta la sugerencia, Escape la descarta.",
  "Pause for a moment and the model offers the next line.":
    "Haz una pausa y el modelo te ofrece la línea siguiente.",
  Delete: "Borrar",
  "Delete this problem": "Borrar este problema",
  "It was added to your store rather than bundled with the app, so deleting it removes it for good. Recorded sessions stay.":
    "Lo añadiste tú, no viene con la app, así que al borrarlo se va para siempre. Las sesiones registradas se quedan.",
  "Delete it": "Borrarlo",

  // Design practice
  Design: "Diseño",
  "Filter briefs…": "Filtrar escenarios…",
  "System Design": "Diseño de sistemas",
  Architecture: "Arquitectura",
  Requirements: "Requisitos",
  Constraints: "Restricciones",
  "Judged on": "Se juzga por",
  Missing: "Lo que falta",
  "What you would be asked next": "Qué te preguntarían después",
  "What a strong answer covers": "Qué cubre una buena respuesta",
  "Show the notes": "Ver las notas",
  Evaluate: "Evaluar",
  "grading…": "corrigiendo…",
  "File this attempt": "Guardar el intento",
  "{count} words": "{count} palabras",
  "{count} graded": "{count} correcciones",
  "Write your design: the API, the data model, the read and write paths, what breaks first and what you would do about it. Cmd/Ctrl+Enter to have it judged.":
    "Escribe tu diseño: la API, el modelo de datos, los caminos de lectura y escritura, qué se rompe primero y qué harías al respecto. Cmd/Ctrl+Enter para que lo evalúen.",
  score: "puntuación",
  "points covered": "puntos cubiertos",
  gradings: "correcciones",
  "Delete this brief": "Borrar este escenario",
  "It was generated into your store rather than bundled with the app, so deleting it removes it for good. Graded attempts stay.":
    "Lo generaste tú, no viene con la app, así que al borrarlo se va para siempre. Los intentos corregidos se quedan.",
  "Write a design brief": "Escribir un escenario de diseño",
  "A scenario with a rubric, added to the Design list. It takes a while: the brief is graded against its own rubric before it is kept, so a rubric that would pass hand-waving is thrown away.":
    "Un escenario con su rúbrica, que se añade a la lista de Diseño. Tarda: el escenario se corrige contra su propia rúbrica antes de guardarse, así que una rúbrica que aprobaría a quien no dice nada se descarta.",
  Subject: "Tema",
  "e.g. a notification service, splitting a shared database, choosing a cache":
    "p. ej. un servicio de notificaciones, partir una base de datos compartida, elegir una caché",
  Easy: "Fácil",
  Medium: "Media",
  Hard: "Difícil",
  Again: "Otra vez",
  Done: "Listo",
  back: "volver",

  // Lessons
  time: "tiempo",
  space: "espacio",
  "Reference implementation": "Implementación de referencia",
  "Drill it": "Practicarlo",
};
