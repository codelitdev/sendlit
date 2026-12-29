import { BlockSettingsSection } from "@/components/settings/block-settings-section";
import { SettingsColorPicker } from "@/components/settings/settings-color-picker";
import { SettingsSelect } from "@/components/settings/settings-select";
import { SettingsSlider } from "@/components/settings/settings-slider";
import { pxToNumber } from "@/lib/utils";
import type { EmailBlock, EmailStyle } from "@/types/email-editor";
import type { SeparatorBlockSettings } from "./types";

interface SeparatorSettingsProps {
  block: Required<EmailBlock> & { settings: SeparatorBlockSettings };
  style?: EmailStyle;
  updateBlock: (id: string, content: Partial<EmailBlock>) => void;
}

export function SeparatorSettings({
  block,
  style,
  updateBlock,
}: SeparatorSettingsProps) {
  const handleSettingChange = (key: string, value: any) => {
    updateBlock(block.id, {
      settings: {
        ...block.settings,
        [key]: value,
      },
    });
  };

  const thickness = pxToNumber(block.settings.thickness, 1);

  const styleOptions = [
    { value: "solid", label: "Solid" },
    { value: "dashed", label: "Dashed" },
    { value: "dotted", label: "Dotted" },
    { value: "double", label: "Double" },
  ];

  return (
    <div className="space-y-4">
      <SettingsColorPicker
        label="Color"
        value={block.settings.color || "#e2e8f0"}
        onChange={(value) => handleSettingChange("color", value)}
        defaultValue="#e2e8f0"
      />

      <SettingsSlider
        label="Thickness"
        value={thickness}
        onChange={(value) => handleSettingChange("thickness", `${value}px`)}
        min={1}
        max={20}
        defaultValue={1}
      />

      <SettingsSelect
        label="Style"
        value={block.settings.style || "solid"}
        onChange={(value) => handleSettingChange("style", value)}
        options={styleOptions}
        defaultValue="solid"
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
