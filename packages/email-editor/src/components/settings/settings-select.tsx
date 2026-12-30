import { useEffect, useState } from "react";
import { SettingsFieldHeader } from "@/components/settings/settings-field-header";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

interface SettingsSelectOption {
  value: string;
  label: string;
}

interface SettingsSelectProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: SettingsSelectOption[];
  defaultValue?: string;
}

export function SettingsSelect({
  label,
  value,
  onChange,
  options,
  defaultValue,
}: SettingsSelectProps) {
  const [localValue, setLocalValue] = useState<string>(value);

  // Update local value when prop value changes
  useEffect(() => {
    setLocalValue(value);
  }, [value]);

  const handleChange = (newValue: string) => {
    setLocalValue(newValue);
    onChange(newValue);
  };

  const handleReset = () => {
    if (defaultValue) {
      setLocalValue(defaultValue);
      onChange(defaultValue);
    }
  };

  const id = `select-${label.replace(/\s+/g, "-").toLowerCase()}`;

  return (
    <div className="space-y-2">
      <SettingsFieldHeader
        id={id}
        label={label}
        onReset={defaultValue ? handleReset : undefined}
      />
      <Select value={localValue} onValueChange={handleChange}>
        <SelectTrigger id={id} className="w-full">
          <SelectValue placeholder="Select an option" />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
