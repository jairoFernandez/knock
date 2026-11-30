// Where the caret of a textarea is, in pixels relative to the textarea's box.

const COPIED = [
  "boxSizing",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
  "borderTopWidth",
  "borderRightWidth",
  "borderBottomWidth",
  "borderLeftWidth",
  "fontFamily",
  "fontSize",
  "fontWeight",
  "fontStyle",
  "letterSpacing",
  "lineHeight",
  "tabSize",
] as const;

export interface CaretPosition {
  left: number;
  /** Top and bottom of the caret's line. */
  top: number;
  bottom: number;
}

export function caretPosition(ta: HTMLTextAreaElement, offset: number): CaretPosition {
  const style = window.getComputedStyle(ta);
  const mirror = document.createElement("div");
  for (const prop of COPIED) mirror.style[prop] = style[prop];
  mirror.style.position = "absolute";
  mirror.style.visibility = "hidden";
  mirror.style.whiteSpace = "pre-wrap";
  mirror.style.overflowWrap = "break-word";
  mirror.style.borderStyle = "solid";
  // Leave the scrollbar's room out of the text width.
  const scrollbar = ta.offsetWidth - ta.clientWidth - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth);
  mirror.style.width = `${ta.offsetWidth - Math.max(0, scrollbar)}px`;
  mirror.textContent = ta.value.slice(0, offset);
  const mark = document.createElement("span");
  mark.textContent = "​";
  mirror.append(mark);
  document.body.append(mirror);
  const top = mark.offsetTop - ta.scrollTop;
  const pos = { left: mark.offsetLeft, top, bottom: top + mark.offsetHeight };
  mirror.remove();
  return pos;
}
