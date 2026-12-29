import { afterAll, afterEach, describe, expect, it, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { UploaderProps } from "./types";

if (!GlobalRegistrator.isRegistered)
  GlobalRegistrator.register({ url: "http://localhost/" });

const { cleanup, fireEvent, render, screen } = await import("@testing-library/react");
const { ImageQuickEdit } = await import("./quick-edit");
const { ImageSettings } = await import("./settings");
const { ImageBlock } = await import("./block");
const { defaultEmail } = await import("../../lib/default-email");

afterEach(() => cleanup());
// Leave no DOM behind: the email renderer's tests need the real stream globals.
afterAll(() => GlobalRegistrator.unregister());

const block = { id: "b1", blockType: "image", settings: { src: "", alt: "Image" } };

function Uploader({ children, onChange }: UploaderProps) {
  return (
    <div
      data-testid="uploader"
      onClickCapture={() => onChange({ src: "https://x.test/a.png" })}
    >
      {children}
    </div>
  );
}

for (const [name, View] of [
  ["quick edit", ImageQuickEdit],
  ["settings", ImageSettings],
] as const) {
  describe(`image ${name}`, () => {
    it("takes the address in a field when there is no uploader", () => {
      const updateBlock = mock();
      const prompt = mock(() => null);
      window.prompt = prompt;
      render(<View block={block as never} updateBlock={updateBlock} />);
      expect(screen.queryByText("Choose image")).toBeNull();
      expect(screen.queryByTitle("Browse for image")).toBeNull();
      fireEvent.change(screen.getByLabelText("Image URL"), {
        target: { value: "https://x.test/b.png" },
      });
      expect(updateBlock).toHaveBeenLastCalledWith("b1", {
        settings: { src: "https://x.test/b.png", alt: "Image" },
      });
      expect(prompt).not.toHaveBeenCalled();
    });

    it("uses the uploader's image and keeps the other settings", () => {
      const updateBlock = mock();
      render(
        <View block={block as never} updateBlock={updateBlock} uploader={Uploader} />,
      );
      const button =
        screen.queryByText("Choose image") ?? screen.getByTitle("Browse for image");
      fireEvent.click(button);
      expect(updateBlock).toHaveBeenLastCalledWith("b1", {
        settings: { src: "https://x.test/a.png", alt: "Image" },
      });
    });
  });
}

describe("image layout", () => {
  const padding = (settings: object) =>
    render(<ImageBlock block={{ blockType: "image", settings } as never} />)
      .container.querySelector("img")
      ?.parentElement?.getAttribute("style");

  it("keeps an image saved without side padding full width", () => {
    // What the block saved before it had side padding.
    expect(padding({ src: "https://x.test/a.png", padding: "16px" })).toContain(
      "padding: 0px",
    );
  });

  it("indents an image with side padding", () => {
    expect(padding({ src: "https://x.test/a.png", paddingX: "24px" })).toContain(
      "0px 24px",
    );
  });

  it("shows and changes the side padding in the settings", () => {
    const updateBlock = mock();
    render(
      <ImageSettings
        block={{ ...block, settings: { ...block.settings, paddingX: "8px" } } as never}
        style={defaultEmail.style}
        updateBlock={updateBlock}
      />,
    );
    // Reset puts the image back in line with the text.
    fireEvent.click(screen.getByLabelText("Reset Side Padding"));
    expect(updateBlock).toHaveBeenLastCalledWith("b1", {
      settings: {
        ...block.settings,
        paddingX: defaultEmail.style.structure.section.padding?.x,
      },
    });
  });
});
