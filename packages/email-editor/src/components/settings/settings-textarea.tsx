import type React from "react";
import { useEffect, useState } from "react";
import { SettingsFieldHeader } from "@/components/settings/settings-field-header";
import { Textarea } from "@/components/ui/textarea";

interface SettingsTextareaProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  rows?: number;
  style?: React.CSSProperties;
}

export function SettingsTextarea({
  label,
  value,
  onChange,
  placeholder = "",
  rows = 3,
  style,
}: SettingsTextareaProps) {
  const [localValue, setLocalValue] = useState<string>(value);

  // Update local value when prop value changes
  useEffect(() => {
    setLocalValue(value);
  }, [value]);

  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const newValue = e.target.value;
    setLocalValue(newValue);
    onChange(newValue);
  };

  const handleReset = () => {
    setLocalValue("");
    onChange("");
  };

  const id = `textarea-${label.replace(/\s+/g, "-").toLowerCase()}`;

  return (
    <div className="space-y-2">
      <SettingsFieldHeader id={id} label={label} onReset={handleReset} />
      <Textarea
        id={id}
        value={localValue}
        onChange={handleChange}
        placeholder={placeholder}
        className="w-full"
        rows={rows}
        style={style}
      />
    </div>
  );
}
