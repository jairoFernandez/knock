/**
 * One-off importer: turns code-trainer's bundled content into the JSON knock
 * embeds in knock-core.
 *
 * Usage: bun scripts/import-training.ts [path-to-code-trainer]
 *
 * Problems and lesson prose travel as data. A lesson's `trace` is a function,
 * so it is *run here* on the lesson's own default input and the frames are
 * stored — the same shape code-trainer calls a StoredLesson. knock then needs
 * no trace code at all, only a renderer.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const src = resolve(process.argv[2] ?? "../code-trainer");
const out = resolve(import.meta.dir, "../crates/knock-core/assets/training");

const { EASY } = await import(`${src}/src/lib/catalog/easy.ts`);
const { MEDIUM } = await import(`${src}/src/lib/catalog/medium.ts`);
const { HARD } = await import(`${src}/src/lib/catalog/hard.ts`);
const { PATTERNS } = await import(`${src}/src/lib/catalog/patterns.ts`);
const { LESSONS } = await import(`${src}/src/lib/lessons/registry.ts`);
const { LESSON_CATEGORIES } = await import(`${src}/src/shared/lessons.ts`);

mkdirSync(out, { recursive: true });

const problems = [...EASY, ...MEDIUM, ...HARD];
write("patterns.json", PATTERNS);
write("problems.json", problems);
write("lesson-categories.json", LESSON_CATEGORIES);

// `trace` is a function, so it cannot travel. Run it here on the lesson's own
// default input and keep the frames — the shape code-trainer calls a
// StoredLesson. Frames are 2x the prose and only the step-through visualiser
// reads them, so they go in their own file, written on request.
const withFrames = process.argv.includes("--frames");
const lessons = LESSONS.map((lesson: any) => {
  const { trace, defaultInput, ...rest } = lesson;
  return rest;
});
write("lessons.json", lessons);

if (withFrames) {
  const frames: Record<string, unknown[]> = {};
  for (const lesson of LESSONS as any[]) {
    try {
      frames[lesson.id] = lesson.trace(lesson.defaultInput);
    } catch (err) {
      console.warn(`! ${lesson.id}: trace failed (${(err as Error).message})`);
    }
  }
  write("lesson-frames.json", frames);
}

function write(name: string, value: unknown): void {
  const json = JSON.stringify(value, null, 1);
  writeFileSync(resolve(out, name), `${json}\n`);
  const kb = (Buffer.byteLength(json) / 1024).toFixed(0);
  const n = Array.isArray(value) ? value.length : 1;
  console.log(`${name}: ${n} entries, ${kb} KB`);
}
