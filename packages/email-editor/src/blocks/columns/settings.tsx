import { BlockSettingsSection } from "@/components/settings/block-settings-section";
import { SettingsSelect } from "@/components/settings/settings-select";
import { SettingsSwitch } from "@/components/settings/settings-switch";
import { SettingsTextarea } from "@/components/settings/settings-textarea";
import type { BlockSettingsProps } from "@/types/email-editor";
import type { ColumnsBlockSettings } from "./types";

export function ColumnsSettings({
  block,
  style,
  updateBlock,
}: BlockSettingsProps<ColumnsBlockSettings>) {
  const set = (key: string, value: unknown) =>
    updateBlock(block.id, { settings: { ...block.settings, [key]: value } });

  return (
    <div className="space-y-4">
      <SettingsTextarea
        label="Left column"
        value={block.settings.left}
        onChange={(value) => set("left", value)}
        rows={5}
      />
      <SettingsTextarea
        label="Right column"
        value={block.settings.right}
        onChange={(value) => set("right", value)}
        rows={5}
      />
      <SettingsSelect
        label="Widths"
        value={block.settings.ratio || "11"}
        onChange={(value) => set("ratio", value)}
        options={[
          { value: "11", label: "Equal" },
          { value: "12", label: "Narrow, wide" },
          { value: "21", label: "Wide, narrow" },
        ]}
        defaultValue="11"
      />
      <SettingsSwitch
        label="Stack on small screens"
        checked={block.settings.stack ?? true}
        onCheckedChange={(value) => set("stack", value)}
      />
      <BlockSettingsSection settings={block.settings} style={style} onChange={set} />
    </div>
  );
}
