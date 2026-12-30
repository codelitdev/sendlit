import { describe, expect, it } from "bun:test";
import {
  countWords,
  insertVariable,
  linkSelection,
  variableTrigger,
  wrapSelection,
} from "./markdown-edit";

describe("wrapSelection", () => {
  it("wraps and unwraps the selection", () => {
    const wrapped = wrapSelection("hello world", 6, 11, "**");
    expect(wrapped.text).toBe("hello **world**");
    expect(wrapped.text.slice(wrapped.start, wrapped.end)).toBe("world");
    const back = wrapSelection(wrapped.text, wrapped.start, wrapped.end, "**");
    expect(back.text).toBe("hello world");
  });

  it("inserts a placeholder with nothing selected", () => {
    const edit = wrapSelection("", 0, 0, "*");
    expect(edit.text).toBe("*text*");
    expect(edit.text.slice(edit.start, edit.end)).toBe("text");
  });
});

describe("linkSelection", () => {
  it("selects the url so it can be typed over", () => {
    const edit = linkSelection("see docs", 4, 8);
    expect(edit.text).toBe("see [docs](https://)");
    expect(edit.text.slice(edit.start, edit.end)).toBe("https://");
  });
});

describe("menus", () => {
  it("detects {{ and replaces it with the variable", () => {
    expect(variableTrigger("Hi {{", 5)).toBe(true);
    const edit = insertVariable("Hi {{", 5, 5, "subscriber.name");
    expect(edit.text).toBe("Hi {{ subscriber.name }}");
    expect(edit.start).toBe(edit.text.length);
  });
});

describe("countWords", () => {
  it("ignores markdown syntax and counts merge tags as words", () => {
    expect(countWords("# Hi {{ subscriber.name }}, read [the docs](https://x.y)")).toBe(
      5,
    );
  });
});
