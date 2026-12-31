import type { BlockComponent } from "@/types/block-registry";
import { ImageBlock as block } from "./block";
import { metadata } from "./metadata";
import { ImageQuickEdit } from "./quick-edit";
import { ImageSettings as settings } from "./settings";
import type { ImageBlockConfig, ImageBlockSettings } from "./types";

type ConfigurableImageBlock = BlockComponent<ImageBlockSettings> & {
  configure: (config: ImageBlockConfig) => BlockComponent<ImageBlockSettings>;
};

const baseImageBlock: BlockComponent<ImageBlockSettings> = {
  block,
  settings,
  metadata,
  quickEdit: ImageQuickEdit,
  // Saved on the block rather than assumed when rendering, so images in emails
  // written before this, such as full-width banners, stay as they are.
  defaultSettings: (style) => ({
    src: "",
    alt: "Image",
    alignment: "left",
    width: "auto",
    height: "auto",
    maxWidth: "100%",
    borderRadius: "0px",
    paddingTop: style?.structure.section.padding?.y ?? "16px",
    paddingBottom: style?.structure.section.padding?.y ?? "16px",
    paddingX: style?.structure.section.padding?.x ?? "16px",
  }),
};

export const ImageBlock: ConfigurableImageBlock = {
  ...baseImageBlock,
  configure: ({ uploader }) => {
    const Settings = settings;

    return {
      ...baseImageBlock,
      settings: (props) => Settings({ ...props, uploader }),
      quickEdit: (props) => ImageQuickEdit({ ...props, uploader }),
    };
  },
};
