import { describe, expect, it } from "bun:test";
import { mayBeBlank, placedSegments, setFallback, tagUses } from "./inline-markdown";

describe("placedSegments", () => {
  it("splits bold, italic, links and merge tags, with their offsets", () => {
    expect(
      placedSegments(
        'Hi {{ subscriber.name | default: "there" }}, **read** *this* [now](https://x.y)',
      ),
    ).toEqual([
      { type: "text", text: "Hi ", from: 0, end: 3 },
      { type: "tag", path: "subscriber.name", fallback: "there", from: 3, end: 43 },
      { type: "text", text: ", ", from: 43, end: 45 },
      { type: "bold", text: "read", from: 47, end: 53 },
      { type: "text", text: " ", from: 53, end: 54 },
      { type: "italic", text: "this", from: 55, end: 60 },
      { type: "text", text: " ", from: 60, end: 61 },
      { type: "link", text: "now", url: "https://x.y", from: 62, end: 79 },
    ]);
  });
});

describe("fallbacks", () => {
  it("finds uses with and without a fallback", () => {
    expect(tagUses('{{ subscriber.name }} {{ event.plan | default: "free" }}')).toEqual(
      [
        { path: "subscriber.name", hasFallback: false },
        { path: "event.plan", hasFallback: true },
      ],
    );
  });

  it("sets, replaces and clears a fallback on every use", () => {
    const text = 'Hi {{ subscriber.name }} and {{subscriber.name | default: "x"}}';
    const set = setFallback(text, "subscriber.name", 'th"ere');
    expect(set).toBe(
      'Hi {{ subscriber.name | default: "there" }} and {{ subscriber.name | default: "there" }}',
    );
    expect(setFallback(set, "subscriber.name", "")).toBe(
      "Hi {{ subscriber.name }} and {{ subscriber.name }}",
    );
  });

  it("only asks for fallbacks that can be blank", () => {
    expect(mayBeBlank("subscriber.name")).toBe(true);
    expect(mayBeBlank("event.plan")).toBe(true);
    expect(mayBeBlank("subscriber.email")).toBe(false);
    expect(mayBeBlank("view_in_browser_url")).toBe(false);
    expect(mayBeBlank("customer.name")).toBe(false);
  });
});
