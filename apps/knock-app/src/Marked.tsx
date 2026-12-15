import { markParts } from "./searchModel";

/** `text` with the words of the query marked. */
export function Marked({ text, query }: { text: string; query: string }) {
  return (
    <>
      {markParts(text, query).map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}
    </>
  );
}
