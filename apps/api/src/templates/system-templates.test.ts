import { describe, expect, it } from "bun:test";
import { SYSTEM_TEMPLATES } from "./system-templates";
import { validateTemplateContent } from "./validation";

describe("system template catalog", () => {
  it("contains valid purpose-specific content", () => {
    for (const template of SYSTEM_TEMPLATES) {
      expect(() =>
        validateTemplateContent(template.content, template.purpose),
      ).not.toThrow();
    }
  });

  it("keeps transactional variable metadata aligned with template content", () => {
    for (const template of SYSTEM_TEMPLATES.filter(
      ({ purpose }) => purpose === "transactional",
    )) {
      expect(
        (template.variableDefinitions ?? []).map(({ path }) => path).sort(),
      ).toEqual(template.requiredVariables);
    }
  });

  it("starts marketing templates with empty preview text, so a template's description is never sent", () => {
    const marketing = SYSTEM_TEMPLATES.filter(({ purpose }) => purpose === "marketing");
    expect(marketing.length).toBeGreaterThan(0);
    for (const template of marketing) {
      const meta = (template.content as { meta?: { previewText?: string } }).meta;
      expect(meta?.previewText ?? "").toBe("");
    }
  });

  it("offers the approved transactional starters", () => {
    expect(
      SYSTEM_TEMPLATES.filter(({ purpose }) => purpose === "transactional").map(
        ({ templateId }) => templateId,
      ),
    ).toEqual([
      "system:transactional:otp",
      "system:transactional:magic-link",
      "system:transactional:password-reset",
      "system:transactional:verify-email",
      "system:transactional:invitation",
      "system:transactional:receipt",
      "system:transactional:payment",
      "system:transactional:security-alert",
      "system:transactional:blank",
    ]);
  });
});
