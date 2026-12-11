import { useLayoutEffect, useMemo, useRef, type MutableRefObject } from "react";
import DOMPurify from "dompurify";
import { highlight } from "./highlight";

interface Props {
  value: string;
  language: string;
  placeholder?: string;
  onChange: (next: string) => void;
  onKeyDown?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  onPaste?: (e: React.ClipboardEvent) => void;
  areaRef?: MutableRefObject<HTMLTextAreaElement | null>;
}

/**
 * A code editor you type into, highlighted.
 *
 * The same overlay the request editor uses: a transparent textarea over a
 * highlighted copy of its own text. The textarea keeps the caret, the
 * selection and every key the platform knows about; the `<pre>` behind it does
 * the colour. They must stay in the same font metrics or the two drift apart,
 * which is why both read their font from one CSS rule.
 */
export function CodeInput({
  value,
  language,
  placeholder,
  onChange,
  onKeyDown,
  onPaste,
  areaRef,
}: Props) {
  const localRef = useRef<HTMLTextAreaElement | null>(null);
  const preRef = useRef<HTMLPreElement>(null);

  // A trailing newline has no height of its own in a `<pre>`, so the last line
  // of the textarea would scroll past the highlighted copy.
  const html = useMemo(
    () => DOMPurify.sanitize(highlight(`${value}\n`, language)),
    [value, language],
  );

  useLayoutEffect(() => {
    const area = localRef.current;
    const pre = preRef.current;
    if (!area || !pre) return;
    pre.scrollTop = area.scrollTop;
    pre.scrollLeft = area.scrollLeft;
  });

  return (
    <div className="practice-input">
      <pre ref={preRef} className="practice-input-pre hljs" aria-hidden="true">
        <code dangerouslySetInnerHTML={{ __html: html }} />
      </pre>
      <textarea
        ref={(node) => {
          localRef.current = node;
          if (areaRef) areaRef.current = node;
        }}
        className="practice-input-ta"
        value={value}
        spellCheck={false}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        onScroll={(e) => {
          const pre = preRef.current;
          if (!pre) return;
          pre.scrollTop = e.currentTarget.scrollTop;
          pre.scrollLeft = e.currentTarget.scrollLeft;
        }}
      />
    </div>
  );
}
