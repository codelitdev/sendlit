import { afterEach, describe, expect, it, mock, vi } from "bun:test";
import { registerDom } from "@sendlit/test-utils/dom";
import type { EspConfig } from "@/lib/api";

registerDom();

const { cleanup, fireEvent, render, screen, waitFor } = await import(
  "@testing-library/react"
);
const runEspSetup = vi.fn();
const api = await import("@/lib/api");
mock.module("@/lib/api", () => ({ ...api, runEspSetup }));
const { EspConfigurationDialog } = await import("./esp-configuration-dialog");

const esp = {
  espId: "esp_1",
  name: "Marketing",
  provider: "smtp",
  connectionType: "smtp",
  host: "smtp.example.com",
  port: 587,
  secure: false,
  username: "mailer",
  hasPassword: true,
  fromEmail: "news@example.com",
  status: "active",
  secretVersion: 1,
} as EspConfig;

const dnsRecord = (index: number) => ({
  type: "CNAME",
  name: `tok${index}._domainkey.example.com`,
  value: `tok${index}.dkim.amazonses.com`,
  purpose: "DKIM",
  present: false,
});

const setup = {
  domain: { status: "done" },
  bounceDomain: { status: "done" },
  bounceNotifications: {
    status: "failed",
    code: "permission_missing",
    permission: "sns:CreateTopic",
  },
  domainAuthentication: {
    domain: "example.com",
    provider: "ses",
    records: [dnsRecord(1), dnsRecord(2)],
  },
};

const sesEsp = {
  ...esp,
  provider: "ses",
  connectionType: "api_key",
  host: "email-smtp.eu-west-1.amazonaws.com",
  username: "AKIAEXAMPLEEXAMPLE12",
} as EspConfig;

function renderDialog(props: Partial<Parameters<typeof EspConfigurationDialog>[0]>) {
  const onSubmit = vi.fn().mockResolvedValue(undefined);
  const onChanged = vi.fn();
  render(
    <EspConfigurationDialog
      open
      esp={esp}
      onOpenChange={() => undefined}
      onSubmit={onSubmit}
      onChanged={onChanged}
      {...props}
    />,
  );
  return { onSubmit, onChanged };
}

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

afterEach(() => {
  cleanup();
  runEspSetup.mockReset();
});

describe("EspConfigurationDialog", () => {
  it("asks for the saved password again only when the server changes", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <EspConfigurationDialog
        open
        esp={esp}
        onOpenChange={() => undefined}
        onSubmit={onSubmit}
        onChanged={() => undefined}
      />,
    );
    const save = screen.getByRole("button", { name: "Save ESP" });
    expect(screen.getByLabelText(/leave blank to keep/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText("SMTP host"), {
      target: { value: "smtp.other.com" },
    });
    fireEvent.click(save);
    await screen.findByText(/Enter the password again/);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(document.activeElement?.id).toBe("esp-password");

    fireEvent.change(screen.getByLabelText("Password / API key"), {
      target: { value: "new-secret" },
    });
    fireEvent.click(save);
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ host: "smtp.other.com", password: "new-secret" }),
      ),
    );
  });

  it("keeps the saved password when the server stays the same", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <EspConfigurationDialog
        open
        esp={esp}
        onOpenChange={() => undefined}
        onSubmit={onSubmit}
        onChanged={() => undefined}
      />,
    );
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Renamed" } });
    fireEvent.click(screen.getByRole("button", { name: "Save ESP" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit.mock.calls[0][0]).not.toHaveProperty("password");
  });

  it("hides the SMTP settings of a key-connected ESP", async () => {
    runEspSetup.mockResolvedValue(setup);
    const { onSubmit } = renderDialog({ esp: sesEsp });
    expect(screen.queryByLabelText("SMTP host")).toBeNull();
    expect(screen.getByRole("button", { name: "Replace key" })).toBeTruthy();

    // A new From domain has to be registered with the provider too.
    type("From email", "news@other.com");
    fireEvent.click(screen.getByRole("button", { name: "Save ESP" }));
    await waitFor(() => expect(runEspSetup).toHaveBeenCalledWith("esp_1"));
    expect(onSubmit.mock.calls[0]?.[0]).not.toHaveProperty("password");
  });

  it("needs a username and password to move a key-connected ESP to SMTP", async () => {
    const { onSubmit } = renderDialog({ esp: sesEsp });
    fireEvent.click(screen.getByRole("button", { name: /Use SMTP credentials/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save ESP" }));
    await screen.findByText(/enter the host, port, username and password together/);
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
