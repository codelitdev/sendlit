import { describe, expect, it } from "bun:test";
import { classifyEmails } from "./email-domains";

describe("classifyEmails", () => {
  it("counts free, role and disposable addresses", () => {
    expect(
      classifyEmails(["a@mailinator.com", "info@acme.example", "b@gmail.com"]),
    ).toEqual({ total: 3, free: 1, role: 1, disposable: 1 });
  });
});
