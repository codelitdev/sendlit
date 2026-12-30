import type React from "react";
import { useEffect, useState } from "react";
import { SettingsFieldHeader } from "@/components/settings/settings-field-header";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

interface SettingsInputProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  className?: string;
}

export function SettingsInput({
  label,
  value,
  onChange,
  placeholder = "",
  className = "",
}: SettingsInputProps) {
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
    setLocalValue("");
    onChange("");
  };

  const id = `input-${label.replace(/\s+/g, "-").toLowerCase()}`;

  return (
    <div className={cn("space-y-2", className)}>
      <SettingsFieldHeader id={id} label={label} onReset={handleReset} />
      <Input
        id={id}
        type="text"
        value={localValue}
        onChange={handleChange}
        placeholder={placeholder}
        className="w-full"
      />
    </div>
  );
}
