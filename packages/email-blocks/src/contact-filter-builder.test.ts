import { describe, expect, it } from "bun:test";
import {
  type ContactFilterDefinition,
  type ContactFilterTagOption,
  matchingOptions,
  resolveFilterDefinitions,
} from "./contact-filter-builder";

const tagFilter = (tags?: ContactFilterTagOption[]) =>
  resolveFilterDefinitions(undefined, tags).find(
    (definition) => definition.name === "tag",
  );

describe("built-in tag filter", () => {
  it("leaves out an empty tag, which no filter can match", () => {
    expect(tagFilter([{ tag: "" }, { tag: "vip" }])?.valueInput?.options).toHaveLength(
      1,
    );
  });

  it("searches anywhere in the name, ignoring case and outer spaces", () => {
    const options = tagFilter([
      { tag: "imported-from-kit" },
      { tag: "Re-Imported" },
      { tag: "50% off" },
      { tag: "vip" },
    ])?.valueInput?.options;
    const search = (text: string) =>
      matchingOptions(options, text).shown.map((option) => option.value);
    expect(search(" IMPORTED ")).toEqual(["imported-from-kit", "Re-Imported"]);
    expect(search("%")).toEqual(["50% off"]);
    expect(search("  ")).toHaveLength(4);
    expect(search("missing")).toEqual([]);
  });

  it("shows 100 matches at most, putting an exact match first", () => {
    const options = tagFilter([
      ...Array.from({ length: 150 }, (_, i) => ({ tag: `a-vip-${i}` })),
      { tag: "vip" },
    ])?.valueInput?.options;
    const { shown, hiddenCount } = matchingOptions(options, "VIP");
    expect(shown).toHaveLength(100);
    expect(shown[0]?.value).toBe("vip");
    expect(hiddenCount).toBe(51);
    expect(matchingOptions(options, "vip-149").hiddenCount).toBe(0);
  });

  it("is a text box unless the host passes its tags", () => {
    expect(tagFilter()?.valueInput?.type).toBe("text");
  });

  it("lists the host's tags with their contact counts, keeping the conditions", () => {
    const tag = tagFilter([{ tag: "vip", contactCount: 2 }, { tag: "beta" }]);
    expect(tag?.conditions).toEqual(tagFilter()?.conditions ?? []);
    expect(tag?.valueInput).toMatchObject({
      type: "search",
      options: [
        { value: "vip", label: "vip", hint: "2" },
        { value: "beta", label: "beta", hint: undefined },
      ],
    });
  });
});

describe("a host's own tag filter", () => {
  const plan: ContactFilterDefinition = {
    name: "plan",
    label: "Plan",
    conditions: [{ value: "is", label: "is" }],
    valueInput: { type: "text" },
  };
  const tag: ContactFilterDefinition = {
    name: "tag",
    label: "Étiquette",
    conditions: [{ value: "is", label: "a" }],
    valueInput: { type: "text", label: "Valeur", placeholder: "ex. clients" },
  };

  it("becomes searchable, keeping the host's wording and other filters", () => {
    const [first, second] = resolveFilterDefinitions([plan, tag], [{ tag: "vip" }]);
    expect(first).toBe(plan);
    expect(second).toMatchObject({
      label: "Étiquette",
      conditions: tag.conditions,
      valueInput: {
        type: "search",
        label: "Valeur",
        placeholder: "ex. clients",
        emptyLabel: "No tags found.",
        options: [{ value: "vip", label: "vip" }],
      },
    });
  });

  it("uses the host's own list messages", () => {
    const moreLabel = (count: number) => `encore ${count}`;
    const valueInput = { type: "text" as const, emptyLabel: "Aucune", moreLabel };
    const [result] = resolveFilterDefinitions([{ ...tag, valueInput }], []);
    expect(result?.valueInput).toMatchObject({ emptyLabel: "Aucune", moreLabel });
  });

  it("is searchable when it leaves out the value input, which means text", () => {
    const [result] = resolveFilterDefinitions([{ ...tag, valueInput: undefined }], []);
    expect(result?.valueInput?.type).toBe("search");
  });

  it("is left alone without tags, or when it isn't a text box", () => {
    const select: ContactFilterDefinition = {
      ...tag,
      valueInput: { type: "select", options: [] },
    };
    expect(resolveFilterDefinitions([tag])[0]).toBe(tag);
    expect(resolveFilterDefinitions([select], [{ tag: "vip" }])[0]).toBe(select);
  });
});
