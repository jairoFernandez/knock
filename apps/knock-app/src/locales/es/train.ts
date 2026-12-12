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
  "Model suggestions after a pause. Arrives with the LLM client.":
    "Sugerencias del modelo tras una pausa. Llega con el cliente LLM.",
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

  // Lessons
  time: "tiempo",
  space: "espacio",
  "Reference implementation": "Implementación de referencia",
  "Drill it": "Practicarlo",
};
