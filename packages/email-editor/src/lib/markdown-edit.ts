/**
 * Pure text transforms behind the inline writing surface. Text blocks hold
 * markdown, so formatting is edited as markdown: these helpers take the
 * textarea value plus selection and return the next value and selection.
 */

export interface TextEdit {
  text: string;
  start: number;
  end: number;
}

/** Wraps the selection with `marker` on both sides, or unwraps it if already wrapped. */
export function wrapSelection(
  text: string,
  start: number,
  end: number,
  marker: string,
): TextEdit {
  const selected = text.slice(start, end);
  const wrapped =
    text.slice(start - marker.length, start) === marker &&
    text.slice(end, end + marker.length) === marker;
  if (wrapped) {
    return {
      text:
        text.slice(0, start - marker.length) +
        selected +
        text.slice(end + marker.length),
      start: start - marker.length,
      end: end - marker.length,
    };
  }
  const inner = selected || "text";
  return {
    text: text.slice(0, start) + marker + inner + marker + text.slice(end),
    start: start + marker.length,
    end: start + marker.length + inner.length,
  };
}

/** Turns the selection into a markdown link, with its placeholder URL
 * selected to type over. */
export function linkSelection(text: string, start: number, end: number): TextEdit {
  const url = "https://";
  const label = text.slice(start, end) || "link text";
  const link = `[${label}](${url})`;
  const urlStart = start + label.length + 3;
  return {
    text: text.slice(0, start) + link + text.slice(end),
    start: urlStart,
    end: urlStart + url.length,
  };
}

/** `{{` typed right before the caret opens the variable menu. */
export function variableTrigger(text: string, caret: number): boolean {
  return text.slice(caret - 2, caret) === "{{";
}

/** Inserts `{{ path }}` at the selection, replacing a just-typed `{{`. */
export function insertVariable(
  text: string,
  start: number,
  end: number,
  path: string,
): TextEdit {
  const from = text.slice(start - 2, start) === "{{" ? start - 2 : start;
  const token = `{{ ${path} }}`;
  const caret = from + token.length;
  return {
    text: text.slice(0, from) + token + text.slice(end),
    start: caret,
    end: caret,
  };
}

/** Words a reader would count: markdown syntax and merge tags are not words. */
export function countWords(markdown: string): number {
  return markdown
    .replace(/\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}/g, " x ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`#>[\]()-]/g, " ")
    .split(/\s+/)
    .filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
}
