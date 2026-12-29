import type { ReactNode } from "react";
import { SettingsColorPicker } from "@/components/settings/settings-color-picker";
import { SettingsSection } from "@/components/settings/settings-section";
import { SettingsSlider } from "@/components/settings/settings-slider";
import { pxToNumber } from "@/lib/utils";
import type { CommonBlockSettings, EmailStyle } from "@/types/email-editor";

interface BlockSettingsSectionProps {
  settings: CommonBlockSettings;
  style?: EmailStyle;
  onChange: (key: string, value: string) => void;
  /** Extra controls shown between the background color and the padding. */
  children?: ReactNode;
}

export function BlockSettingsSection({
  settings,
  style,
  onChange,
  children,
}: BlockSettingsSectionProps) {
  const defaultPadding = style?.structure.section.padding?.y;

  return (
    <SettingsSection title="Block Settings">
      <SettingsColorPicker
        label="Background Color"
        value={settings.backgroundColor || "transparent"}
        onChange={(value) => onChange("backgroundColor", value)}
        defaultValue="transparent"
      />
      {children}
      <SettingsSlider
        label="Padding Top"
        value={pxToNumber(settings.paddingTop || defaultPadding, 16)}
        onChange={(value) => onChange("paddingTop", `${value}px`)}
        min={0}
        max={100}
        defaultValue={pxToNumber(defaultPadding, 16)}
      />
      <SettingsSlider
        label="Padding Bottom"
        value={pxToNumber(settings.paddingBottom || defaultPadding, 16)}
        onChange={(value) => onChange("paddingBottom", `${value}px`)}
        min={0}
        max={100}
        defaultValue={pxToNumber(defaultPadding, 16)}
      />
    </SettingsSection>
  );
}
