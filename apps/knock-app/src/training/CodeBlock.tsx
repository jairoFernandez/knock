import { useMemo } from "react";
import DOMPurify from "dompurify";
import { highlight } from "./highlight";

interface Props {
  code: string;
  language: string;
  className?: string;
}

/** Read-only highlighted code: the solution, the tests, a lesson's reference. */
export function CodeBlock({ code, language, className }: Props) {
  // highlight.js escapes the text it highlights, so the only markup here is
  // its own spans. Sanitising anyway costs nothing and keeps every
  // `dangerouslySetInnerHTML` in the app behind the same guard.
  const html = useMemo(
    () => DOMPurify.sanitize(highlight(code, language)),
    [code, language],
  );
  return (
    <pre className={`practice-solution hljs${className ? ` ${className}` : ""}`}>
      <code dangerouslySetInnerHTML={{ __html: html }} />
    </pre>
  );
}
