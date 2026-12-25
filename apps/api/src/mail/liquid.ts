import { CaptureTag, type Context, Liquid } from "liquidjs";

/** The limits of one render. A real email uses a small fraction of these. */
const LIMITS = {
  /** Characters of template source. */
  parseLimit: 2_000_000,
  /** Milliseconds of rendering. */
  renderLimit: 1_000,
  /** Characters and array items handled by filters, ranges and captures. */
  memoryLimit: 1_000_000,
};
const MAX_OUTPUT_LENGTH = 10_000_000;

/** Counts captured text towards `memoryLimit`, which LiquidJS itself doesn't. */
class LimitedCaptureTag extends CaptureTag {
  *render(ctx: Context): Generator<unknown, void, string> {
    yield* super.render(ctx);
    const captured = (ctx.bottom() as Record<string, unknown>)[this.variable];
    ctx.memoryLimit.use(typeof captured === "string" ? captured.length : 0);
  }
}

// Email templates stand alone, so there are no partials for `{% render %}`,
// `{% include %}` and `{% layout %}` to load.
const engine = new Liquid({ ...LIMITS, templates: {} });
engine.registerTag("capture", LimitedCaptureTag);

export class LiquidLimitError extends Error {
  constructor() {
    super("template_too_large");
    this.name = "LiquidLimitError";
  }
}

export async function renderLiquid(
  source: string,
  variables: Record<string, unknown>,
): Promise<string> {
  if (source.length > LIMITS.parseLimit) throw new LiquidLimitError();
  const output = await engine.parseAndRender(source, variables);
  if (output.length > MAX_OUTPUT_LENGTH) throw new LiquidLimitError();
  return output;
}

export type LiquidToken = {
  kind: "output" | "tag";
  /** The text between the delimiters, without whitespace control or padding. */
  body: string;
  start: number;
  end: number;
};

/**
 * The `{{ output }}` and `{% tag %}` tokens of a template, in order. Scans
 * with `indexOf`, which keeps the time linear in the template's length.
 */
export function* liquidTokens(source: string): Generator<LiquidToken> {
  // Once a closer isn't found, no later opener of that kind can close either.
  const closable = { output: true, tag: true };
  let position = 0;
  while (closable.output || closable.tag) {
    const start = source.indexOf("{", position);
    if (start === -1) return;
    const next = source[start + 1];
    const kind = next === "{" ? "output" : next === "%" ? "tag" : null;
    if (!kind || !closable[kind]) {
      position = start + 1;
      continue;
    }
    const close = source.indexOf(kind === "output" ? "}}" : "%}", start + 2);
    if (close === -1) {
      closable[kind] = false;
      position = start + 1;
      continue;
    }
    let from = start + 2;
    let to = close;
    if (from < to && source[from] === "-") from++;
    if (from < to && source[to - 1] === "-") to--;
    position = close + 2;
    yield { kind, body: source.slice(from, to).trim(), start, end: position };
  }
}

/** `source` with every `{{ }}` and `{% %}` token replaced. */
export function replaceLiquidTokens(
  source: string,
  replace: (token: string) => string,
): string {
  const parts: string[] = [];
  let position = 0;
  for (const { start, end } of liquidTokens(source)) {
    parts.push(source.slice(position, start), replace(source.slice(start, end)));
    position = end;
  }
  parts.push(source.slice(position));
  return parts.join("");
}
