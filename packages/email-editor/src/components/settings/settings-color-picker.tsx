import type React from "react";
import { useEffect, useState } from "react";
import { SettingsFieldHeader } from "@/components/settings/settings-field-header";

interface SettingsColorPickerProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  defaultValue?: string;
}

export function SettingsColorPicker({
  label,
  value,
  onChange,
  defaultValue = "#000000",
}: SettingsColorPickerProps) {
  const [localValue, setLocalValue] = useState<string>(value);

  // Update local value when prop value changes
  useEffect(() => {
    setLocalValue(value);
  }, [value]);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newValue = e.target.value;
    setLocalValue(newValue);
    onChange(newValue);
  };

  const handleReset = () => {
    setLocalValue(defaultValue);
    onChange(defaultValue);
  };

  const id = `color-${label.replace(/\s+/g, "-").toLowerCase()}`;

  return (
    <div className="space-y-2">
      <SettingsFieldHeader id={id} label={label} onReset={handleReset}>
        <input
          type="color"
          value={localValue}
          onChange={handleChange}
          className="w-8 h-8 rounded-sm mr-2 cursor-pointer"
          style={{
            appearance: "none",
            WebkitAppearance: "none",
            MozAppearance: "none",
            border: "none",
            outline: "none",
            padding: 0,
            background: "none",
            borderRadius: "0.125rem",
          }}
          aria-label={`Select ${label} color`}
        />
      </SettingsFieldHeader>
    </div>
  );
}
