import { BlockSettingsSection } from "@/components/settings/block-settings-section";
import { SettingsColorPicker } from "@/components/settings/settings-color-picker";
import { SettingsSelect } from "@/components/settings/settings-select";
import { SettingsTextarea } from "@/components/settings/settings-textarea";
import type { EmailBlock, EmailStyle } from "@/types/email-editor";
import type { TextBlockSettings } from "./types";

interface TextSettingsProps {
  block: Required<EmailBlock> & { settings: TextBlockSettings };
  style?: EmailStyle;
  updateBlock: (id: string, content: Partial<EmailBlock>) => void;
}

export function TextSettings({ block, style, updateBlock }: TextSettingsProps) {
  const handleSettingChange = (key: string, value: any) => {
    updateBlock(block.id, {
      settings: {
        ...block.settings,
        [key]: value,
      },
    });
  };

  const fontSizeOptions = [
    { value: "12px", label: "12px" },
    { value: "14px", label: "14px" },
    { value: "16px", label: "16px" },
    { value: "18px", label: "18px" },
    { value: "20px", label: "20px" },
    { value: "24px", label: "24px" },
    { value: "28px", label: "28px" },
    { value: "32px", label: "32px" },
    { value: "36px", label: "36px" },
    { value: "42px", label: "42px" },
    { value: "48px", label: "48px" },
  ];

  const lineHeightOptions = [
    { value: "1", label: "1" },
    { value: "1.2", label: "1.2" },
    { value: "1.5", label: "1.5" },
    { value: "1.8", label: "1.8" },
    { value: "2", label: "2" },
  ];

  const alignmentOptions = [
    { value: "left", label: "Left" },
    { value: "center", label: "Center" },
    { value: "right", label: "Right" },
    { value: "justify", label: "Justify" },
  ];

  return (
    <div className="space-y-4">
      <SettingsTextarea
        label="Text Content"
        value={block.settings.content || ""}
        onChange={(value) => handleSettingChange("content", value)}
        placeholder="Enter your text here"
        rows={5}
      />

      <SettingsSelect
        label="Text Alignment"
        value={block.settings.alignment || "left"}
        onChange={(value) => handleSettingChange("alignment", value)}
        options={alignmentOptions}
        defaultValue="left"
      />

      <SettingsSelect
        label="Font Size"
        value={block.settings.fontSize || "16px"}
        onChange={(value) => handleSettingChange("fontSize", value)}
        options={fontSizeOptions}
        defaultValue="16px"
      />

      <SettingsSelect
        label="Line Height"
        value={block.settings.lineHeight || "1.5"}
        onChange={(value) => handleSettingChange("lineHeight", value)}
        options={lineHeightOptions}
        defaultValue="1.5"
      />

      <BlockSettingsSection
        settings={block.settings}
        style={style}
        onChange={handleSettingChange}
      >
        <SettingsColorPicker
          label="Foreground Color"
          value={block.settings.foregroundColor || "#000000"}
          onChange={(value) => handleSettingChange("foregroundColor", value)}
          defaultValue="#000000"
        />
      </BlockSettingsSection>
    </div>
  );
}
