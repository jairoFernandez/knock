// The small decisions the design editor makes about an answer, kept pure so
// they can be tested without a model or a window.

/** Shortest answer worth sending to the grader. Mirrors the core's own floor. */
export const MIN_ANSWER_CHARS = 40;

/** Words, the way a person counts them: runs of non-space. */
export function countWords(answer: string): number {
  const trimmed = answer.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

/** Whether there is enough here to judge. */
export function readyToGrade(answer: string): boolean {
  return answer.trim().length >= MIN_ANSWER_CHARS;
}

/** Which band a score falls in, for the colour of the number. */
export function scoreBand(score: number): "weak" | "fair" | "strong" {
  if (score >= 80) return "strong";
  if (score >= 55) return "fair";
  return "weak";
}

/**
 * Where a draft is kept between visits. A design answer is twenty minutes of
 * writing; losing it to a reload would be the worst bug in the view.
 */
export function draftKey(briefId: string): string {
  return `knock.design.draft.${briefId}`;
}
