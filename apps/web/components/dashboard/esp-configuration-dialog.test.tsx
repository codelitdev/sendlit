import { afterEach, describe, expect, it, vi } from "bun:test";
import { registerDom } from "@sendlit/test-utils/dom";
import type { EspConfig } from "@/lib/api";

registerDom();

const { cleanup, fireEvent, render, screen, waitFor } = await import(
  "@testing-library/react"
);
const { EspConfigurationDialog } = await import("./esp-configuration-dialog");

const esp = {
  espId: "esp_1",
  name: "Marketing",
  provider: "smtp",
  host: "smtp.example.com",
  port: 587,
  secure: false,
  username: "mailer",
  hasPassword: true,
  fromEmail: "news@example.com",
  status: "active",
  secretVersion: 1,
} as EspConfig;

afterEach(cleanup);

describe("EspConfigurationDialog", () => {
  it("asks for the saved password again only when the server changes", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <EspConfigurationDialog
        open
        esp={esp}
        onOpenChange={() => undefined}
        onSubmit={onSubmit}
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
      />,
    );
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Renamed" } });
    fireEvent.click(screen.getByRole("button", { name: "Save ESP" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit.mock.calls[0][0]).not.toHaveProperty("password");
  });
});
