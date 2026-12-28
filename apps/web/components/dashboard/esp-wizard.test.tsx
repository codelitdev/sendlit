import { afterEach, describe, expect, it, mock, vi } from "bun:test";
import { registerDom } from "@sendlit/test-utils/dom";
import type { EspConfig } from "@/lib/api";

registerDom();

const { cleanup, fireEvent, render, screen } = await import("@testing-library/react");
const calls = {
  connectEsp: vi.fn(),
  createEsp: vi.fn(),
  runEspSetup: vi.fn(),
  testEsp: vi.fn(),
  activateEsp: vi.fn(),
};
const api = await import("@/lib/api");
mock.module("@/lib/api", () => ({ ...api, ...calls }));
const { ApiError } = await import("@/lib/api-client");
const { EspWizard } = await import("./esp-wizard");

const sesEsp = {
  espId: "esp_1",
  name: "Amazon SES (example.com)",
  provider: "ses",
  connectionType: "api_key",
  host: "email-smtp.eu-west-1.amazonaws.com",
  port: 587,
  secure: false,
  fromEmail: "news@example.com",
  status: "draft",
} as EspConfig;

const setupWith = (present: boolean, notifications: object = { status: "done" }) => ({
  domain: { status: "done" },
  bounceDomain: { status: "done" },
  bounceNotifications: notifications,
  domainAuthentication: {
    domain: "example.com",
    provider: "ses",
    records: [
      {
        type: "CNAME",
        name: "tok1._domainkey.example.com",
        value: "tok1.dkim.amazonses.com",
        purpose: "DKIM",
        present,
      },
    ],
  },
});

function renderWizard(props: Partial<Parameters<typeof EspWizard>[0]> = {}) {
  const onChanged = vi.fn();
  const onOpenChange = vi.fn();
  render(
    <EspWizard open onOpenChange={onOpenChange} onChanged={onChanged} {...props} />,
  );
  return { onChanged, onOpenChange };
}

const press = (name: string | RegExp) =>
  fireEvent.click(screen.getByRole("button", { name }));
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

/** Goes from the first screen to a chosen AWS region. */
function toRegion() {
  fireEvent.click(screen.getByRole("radio", { name: "Amazon SES" }));
  press("Continue");
  type("From email", "news@example.com");
  press("Continue");
  fireEvent.keyDown(screen.getByLabelText("AWS region"), { key: "Enter" });
  fireEvent.keyDown(screen.getByRole("option", { name: /eu-west-1/ }), {
    key: "Enter",
  });
}

function pasteKey(accessKeyId: string) {
  type("Access key ID", accessKeyId);
  type("Secret access key", "s".repeat(40));
  press("Connect and set up");
}

afterEach(() => {
  cleanup();
  for (const call of Object.values(calls)) call.mockReset();
});

describe("EspWizard", () => {
  it("takes a new Amazon SES user from the provider to sending", async () => {
    calls.connectEsp.mockResolvedValue({ esp: sesEsp, setup: setupWith(false) });
    calls.runEspSetup.mockResolvedValue(setupWith(true));
    calls.testEsp.mockResolvedValue({ success: true });
    calls.activateEsp.mockResolvedValue({ ...sesEsp, status: "active" });
    const { onOpenChange } = renderWizard();

    // One question at a time: no key fields before their turn.
    expect(screen.queryByLabelText("Access key ID")).toBeNull();
    toRegion();
    press("Continue");
    expect(screen.getByTestId("ses-policy").textContent).toContain(
      "arn:aws:ses:eu-west-1:*:identity/example.com",
    );
    press("I created the policy");
    press("I created the user");

    pasteKey("ASIAEXAMPLEEXAMPLE12");
    await screen.findByText(/starts with AKIA/);
    expect(calls.connectEsp).not.toHaveBeenCalled();
    pasteKey("AKIAEXAMPLEEXAMPLE12");
    await screen.findByText("Add these DNS records");
    expect(calls.connectEsp).toHaveBeenCalledWith({
      name: "Amazon SES (example.com)",
      fromEmail: "news@example.com",
      credentials: {
        provider: "ses",
        accessKeyId: "AKIAEXAMPLEEXAMPLE12",
        secretAccessKey: "s".repeat(40),
        region: "eu-west-1",
      },
    });

    press("Check again");
    await screen.findByText("All records are in place.");
    press("Continue");
    press("Send test email");
    fireEvent.click(await screen.findByRole("button", { name: /It arrived/ }));
    await screen.findByText("You're ready to send");
    expect(calls.activateEsp).toHaveBeenCalledWith("esp_1");
    press("Finish");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("stays on the key when AWS refuses it", async () => {
    calls.connectEsp.mockRejectedValue(new ApiError(422, "esp_key_invalid"));
    renderWizard();
    toRegion();
    press("Continue");
    press("I created the policy");
    press("I created the user");
    pasteKey("AKIAEXAMPLEEXAMPLE12");
    await screen.findByText(/doesn't accept this key/);
    expect(screen.getByLabelText("Access key ID")).toBeTruthy();
  });

  it("carries on with an unfinished ESP and says what setup still needs", async () => {
    calls.runEspSetup.mockResolvedValue(
      setupWith(false, {
        status: "failed",
        code: "permission_missing",
        permission: "sns:CreateTopic",
      }),
    );
    calls.testEsp.mockResolvedValue({ success: false, error: "Not verified yet" });
    renderWizard({ esp: sesEsp });
    await screen.findByText(/isn't allowed to use sns:CreateTopic/);
    expect(calls.runEspSetup).toHaveBeenCalledWith("esp_1");
    press("Skip");
    press("Send test email");
    await screen.findByText("Not verified yet");
    // A failed test can't be activated.
    expect(screen.queryByRole("button", { name: /It arrived/ })).toBeNull();
  });

  it("fills in the mail server of a known SMTP provider", async () => {
    calls.createEsp.mockResolvedValue({ ...sesEsp, provider: "sendgrid" });
    renderWizard();
    fireEvent.click(screen.getByRole("radio", { name: "SendGrid" }));
    press("Continue");
    type("From email", "news@example.com");
    press("Continue");
    type("Password or API key", "SG.key");
    press("Save and continue");
    await screen.findByText("Send yourself a test email");
    expect(calls.createEsp).toHaveBeenCalledWith({
      name: "SendGrid (example.com)",
      fromEmail: "news@example.com",
      provider: "sendgrid",
      host: "smtp.sendgrid.net",
      port: 587,
      secure: false,
      username: "apikey",
      password: "SG.key",
    });
  });

  it("offers SMTP to someone who already has SES SMTP credentials", () => {
    renderWizard();
    toRegion();
    press(/Use those instead/);
    expect(screen.getByLabelText("SMTP host")).toBeTruthy();
    expect(screen.queryByLabelText("Access key ID")).toBeNull();
  });
});
