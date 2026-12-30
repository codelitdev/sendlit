"use client";

import type { BlockSettingsProps } from "@sendlit/email-editor";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { DEFAULT_FOOTER_SETTINGS } from "./defaults";
import type { FooterLabels, FooterSettings } from "./types";

function updateSettings(
  props: BlockSettingsProps<FooterSettings>,
  patch: Partial<FooterSettings>,
) {
  props.updateBlock(props.block.id, {
    settings: { ...props.block.settings, ...patch },
  });
}

export function FooterSettingsPanel(
  props: BlockSettingsProps<FooterSettings> & { labels: FooterLabels },
) {
  const { labels, block } = props;

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label>{labels.alignment}</Label>
        <Select
          value={block.settings.alignment ?? DEFAULT_FOOTER_SETTINGS.alignment}
          onValueChange={(alignment) =>
            updateSettings(props, {
              alignment: alignment as FooterSettings["alignment"],
            })
          }
        >
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="left">{labels.alignmentLeft}</SelectItem>
            <SelectItem value="center">{labels.alignmentCenter}</SelectItem>
            <SelectItem value="right">{labels.alignmentRight}</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2">
          <Label>{labels.foregroundColor}</Label>
          <Input
            type="color"
            value={
              block.settings.foregroundColor ?? DEFAULT_FOOTER_SETTINGS.foregroundColor
            }
            onChange={(event) =>
              updateSettings(props, {
                foregroundColor: event.target.value as `#${string}`,
              })
            }
          />
        </div>
        <div className="space-y-2">
          <Label>{labels.backgroundColor}</Label>
          <Input
            type="color"
            value={
              block.settings.backgroundColor === "transparent" ||
              !block.settings.backgroundColor
                ? "#ffffff"
                : block.settings.backgroundColor
            }
            onChange={(event) =>
              updateSettings(props, {
                backgroundColor: event.target.value as `#${string}`,
              })
            }
          />
        </div>
      </div>

      {(
        [
          ["fontSize", labels.fontSize],
          ["paddingTop", labels.paddingTop],
          ["paddingBottom", labels.paddingBottom],
          ["paddingX", labels.paddingX],
        ] as const
      ).map(([key, label]) => (
        <div className="space-y-2" key={key}>
          <Label htmlFor={`footer-${key}`}>{label}</Label>
          <Input
            id={`footer-${key}`}
            type="number"
            min="0"
            value={Number.parseInt(
              block.settings[key] ?? DEFAULT_FOOTER_SETTINGS[key],
              10,
            )}
            onChange={(event) =>
              updateSettings(props, {
                [key]: `${Math.max(0, Number(event.target.value) || 0)}px`,
              })
            }
          />
        </div>
      ))}
    </div>
  );
}
