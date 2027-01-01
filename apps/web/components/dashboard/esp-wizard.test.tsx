import { afterEach, describe, expect, it, mock, vi } from "bun:test";
import { registerDom } from "@sendlit/test-utils/dom";
import type { EspConfig } from "@/lib/api";

registerDom();

const { act, cleanup, fireEvent, render, screen } = await import(
  "@testing-library/react"
);
const calls = {
  connectEsp: vi.fn(),
  createEsp: vi.fn(),
  hasRoute53Dns: vi.fn(),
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

const setupWith = (
  present: boolean,
  notifications: object = { status: "done" },
  dnsRecords: object = { status: "skipped", code: "dns_hosted_elsewhere" },
) => ({
  domain: { status: "done" },
  bounceDomain: { status: "done" },
  bounceNotifications: notifications,
  dnsRecords,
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

/** Goes on to the policy, once it's known who hosts the domain's DNS. */
async function toPolicy() {
  press("Continue");
  await screen.findByTestId("ses-policy");
}

/** Goes from the first screen to a chosen AWS region. */
function toRegion() {
  fireEvent.click(screen.getByRole("radio", { name: "Amazon SES" }));
  press("Continue");
  // The policy has to name the domain in lowercase, as SendLit does.
  type("From email", "news@Example.com");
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
  calls.hasRoute53Dns.mockResolvedValue(false);
});

calls.hasRoute53Dns.mockResolvedValue(false);
Object.defineProperty(navigator, "clipboard", {
  value: { writeText: async () => undefined },
  configurable: true,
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
    await toPolicy();
    const policy = screen.getByTestId("ses-policy").textContent;
    expect(policy).toContain("arn:aws:ses:eu-west-1:*:identity/example.com");
    expect(policy).not.toContain("route53");
    expect(screen.queryByLabelText("Add my DNS records for me")).toBeNull();
    // Copying isn't done with the step.
    press("Copy IAM policy");
    expect(screen.getByTestId("ses-policy")).toBeTruthy();
    press("I created the policy");
    press("I created the user");

    pasteKey("ASIAEXAMPLEEXAMPLE12");
    await screen.findByText(/starts with AKIA/);
    expect(calls.connectEsp).not.toHaveBeenCalled();
    pasteKey("AKIAEXAMPLEEXAMPLE12");
    await screen.findByText("Add these DNS records");
    expect(calls.connectEsp).toHaveBeenCalledWith({
      name: "Amazon SES (example.com)",
      fromEmail: "news@Example.com",
      credentials: {
        provider: "ses",
        accessKeyId: "AKIAEXAMPLEEXAMPLE12",
        secretAccessKey: "s".repeat(40),
        region: "eu-west-1",
      },
      addDnsRecords: false,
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
    await toPolicy();
    press("I created the policy");
    press("I created the user");
    pasteKey("AKIAEXAMPLEEXAMPLE12");
    await screen.findByText(/doesn't accept this key/);
    expect(screen.getByLabelText("Access key ID")).toBeTruthy();
  });

  it.each([true, false])(
    "adds the records of a domain on Route 53 if the user wants that (%p)",
    async (wanted) => {
      calls.hasRoute53Dns.mockResolvedValue(true);
      calls.connectEsp.mockResolvedValue({
        esp: sesEsp,
        setup: setupWith(
          false,
          undefined,
          wanted ? { status: "done" } : { status: "skipped", code: "not_requested" },
        ),
      });
      renderWizard();
      toRegion();
      await toPolicy();
      const choice = screen.getByLabelText("Add my DNS records for me");
      if (!wanted) fireEvent.click(choice);
      const policy = screen.getByTestId("ses-policy").textContent;
      expect(policy?.includes("route53:ChangeResourceRecordSets")).toBe(wanted);
      press("I created the policy");
      press("I created the user");
      pasteKey("AKIAEXAMPLEEXAMPLE12");
      if (wanted) {
        await screen.findByText(/SendLit added these records/);
        expect(screen.queryByText(/Sign in where you manage/)).toBeNull();
      } else {
        await screen.findByText(/Sign in where you manage/);
      }
      expect(calls.connectEsp.mock.calls[0][0].addDnsRecords).toBe(wanted);
    },
  );

  it("adds the records later, and says when the key may not", async () => {
    const skipped = { status: "skipped", code: "not_requested" };
    calls.runEspSetup.mockResolvedValueOnce(setupWith(false, undefined, skipped));
    calls.runEspSetup.mockResolvedValueOnce(
      setupWith(false, undefined, {
        status: "failed",
        code: "permission_missing",
        permission: "route53:ListHostedZonesByName",
      }),
    );
    renderWizard({ esp: sesEsp });
    fireEvent.click(await screen.findByRole("button", { name: "Add them for me" }));
    await screen.findByText(/isn't allowed to use route53:ListHostedZonesByName/);
    expect(calls.runEspSetup).toHaveBeenLastCalledWith("esp_1", {
      addDnsRecords: true,
    });
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    // The manual way is still there.
    expect(screen.getByText(/Sign in where you manage/)).toBeTruthy();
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
    expect(calls.runEspSetup).toHaveBeenCalledWith("esp_1", { addDnsRecords: false });
    press("Skip");
    press("Send test email");
    await screen.findByText("Not verified yet");
    // A failed test can't be activated.
    expect(screen.queryByRole("button", { name: /It arrived/ })).toBeNull();
  });

  it("ignores an answer that belongs to an ESP opened before", async () => {
    let answerFirst: (value: unknown) => void = () => undefined;
    calls.runEspSetup.mockReturnValueOnce(
      new Promise((resolve) => {
        answerFirst = resolve;
      }),
    );
    calls.runEspSetup.mockResolvedValueOnce(setupWith(false));
    const props = { onOpenChange: vi.fn(), onChanged: vi.fn() };
    const { rerender } = render(<EspWizard open esp={sesEsp} {...props} />);
    rerender(<EspWizard open={false} esp={sesEsp} {...props} />);
    rerender(<EspWizard open esp={{ ...sesEsp, espId: "esp_2" }} {...props} />);
    await screen.findByText("Add these DNS records");
    await screen.findByText("tok1.dkim.amazonses.com");
    await act(async () => answerFirst(setupWith(true)));
    expect(screen.queryByText("All records are in place.")).toBeNull();
    expect(screen.getByText("tok1.dkim.amazonses.com")).toBeTruthy();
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
