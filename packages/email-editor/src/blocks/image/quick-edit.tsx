import type { BlockSettingsProps } from "@/types/email-editor";
import type { ImageBlockSettings, UploadedImage, Uploader } from "./types";

export function ImageQuickEdit({
  block,
  updateBlock,
  uploader: UploaderComponent,
}: BlockSettingsProps<ImageBlockSettings> & { uploader?: Uploader }) {
  const merge = (image: Partial<UploadedImage>) =>
    updateBlock(block.id, { settings: { ...block.settings, ...image } });

  return (
    <>
      {UploaderComponent ? (
        <UploaderComponent value={block.settings as UploadedImage} onChange={merge}>
          <button type="button" className="sle-btn o" style={{ height: 30 }}>
            {block.settings.src ? "Change image" : "Choose image"}
          </button>
        </UploaderComponent>
      ) : (
        <input
          className="sle-in u"
          type="url"
          aria-label="Image URL"
          placeholder="https://example.com/image.jpg"
          value={block.settings.src ?? ""}
          onChange={(event) => merge({ src: event.target.value })}
        />
      )}
      <input
        className="sle-in u"
        aria-label="Alt text"
        placeholder="Alt text: describe the image"
        value={block.settings.alt ?? ""}
        onChange={(event) => merge({ alt: event.target.value })}
      />
    </>
  );
}
