import { describe, expect, it } from "bun:test";
import { LiquidLimitError, liquidTokens, renderLiquid } from "./liquid";
import {
  decodeLiquidTags,
  discoverRequiredTemplateVariables,
  findMissingTemplateVariables,
} from "./render";

const bodies = (source: string) => [...liquidTokens(source)].map(({ body }) => body);

describe("liquidTokens", () => {
  it("reads outputs and tags, without whitespace control", () => {
    expect([...liquidTokens("a {{- name -}} b {%  if x %}")]).toEqual([
      { kind: "output", body: "name", start: 2, end: 14 },
      { kind: "tag", body: "if x", start: 17, end: 28 },
    ]);
    expect(bodies("{{}} {{-}} {{--}} {% - %}")).toEqual(["", "", "", "-"]);
    expect(bodies("{{ a\n | default: '}' }}{{{ b }}}")).toEqual([
      "a\n | default: '}'",
      "{ b",
    ]);
  });

  it("skips openers that never close", () => {
    expect(bodies("{{ open {% if a %} {% open {{ b }} {{ c")).toEqual([
      "open {% if a %} {% open {{ b",
    ]);
    expect(bodies("{{ open {% if a %} {% open")).toEqual(["if a"]);
  });
});

describe("template limits", () => {
  const spaces = " ".repeat(500_000);

  it("scans long templates in linear time", () => {
    const started = performance.now();
    for (const source of [
      `{{${spaces}`,
      `{%${spaces}`,
      `{% if${spaces}a\nb %}`,
      `{% for a in${spaces}b\nc %}`,
      `{{ a${spaces}b }}`,
      "{{".repeat(250_000),
      "{{%".repeat(250_000),
      `${"{% if a %}".repeat(50_000)}${"{{ b }}".repeat(50_000)}`,
      `${"{% for a in b %}".repeat(30_000)}${"{{ c }}".repeat(50_000)}`,
    ]) {
      discoverRequiredTemplateVariables(source);
      decodeLiquidTags(source);
    }
    expect(performance.now() - started).toBeLessThan(10_000);
  });

  it("doesn't load partials", async () => {
    for (const tag of ["render", "include", "layout"]) {
      await expect(renderLiquid(`{% ${tag} 'package.json' %}`, {})).rejects.toThrow(
        "ENOENT",
      );
    }
  });

  it("stops a render at its limits", async () => {
    const started = performance.now();
    const ten = "{% assign a = '1,2,3,4,5,6,7,8,9,10' | split: ',' %}";
    const limited = [
      "{% for i in (1..20000000) %}x{% endfor %}",
      `${ten}${"{% for i in a %}".repeat(12)}x${"{% endfor %}".repeat(12)}`,
      `{% assign a = 'xxxxxxxxxx' %}${"{% capture a %}{{ a }}{{ a }}{% endcapture %}".repeat(30)}`,
    ];
    for (const source of limited) {
      await expect(renderLiquid(source, {})).rejects.toThrow("limit exceeded");
    }
    await expect(renderLiquid(" ".repeat(3_000_000), {})).rejects.toBeInstanceOf(
      LiquidLimitError,
    );
    await expect(
      renderLiquid(`{% for i in (1..900000) %}${"y".repeat(100)}{% endfor %}`, {}),
    ).rejects.toThrow();
    expect(performance.now() - started).toBeLessThan(10_000);
  });

  it("leaves ordinary templates alone", async () => {
    const source =
      "{% capture hi %}Hi {{ name }}{% endcapture %}{{ hi }}: {% for i in items %}{{ i.n | upcase }} {% endfor %}";
    await expect(
      renderLiquid(source, { name: "Ada", items: [{ n: "a" }, { n: "b" }] }),
    ).resolves.toBe("Hi Ada: A B ");
  });
});

describe("findMissingTemplateVariables scopes", () => {
  it("forgets a loop variable after its loop, also when loops nest", () => {
    const source =
      "{% for x in a %}{% for x in a %}{{ x }}{{ forloop.index }}{% endfor %}{{ x }}{% endfor %}{{ x }}{{ forloop }}";
    expect(findMissingTemplateVariables(source, { a: [1] })).toEqual(["forloop", "x"]);
  });

  it("doesn't check inside a branch that doesn't render, however deep", () => {
    const source =
      "{% if no %}{% if yes %}{{ a }}{% else %}{{ b }}{% endif %}{% elsif yes %}{{ c }}{% else %}{{ d }}{% endif %}";
    expect(findMissingTemplateVariables(source, { yes: true })).toEqual(["c"]);
  });
});
