import { useEffect, useState } from "react";
import { SettingsFieldHeader } from "@/components/settings/settings-field-header";
import { Slider } from "@/components/ui/slider";

interface SettingsSliderProps {
  label: string;
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  defaultValue?: number;
  tooltip?: string;
}

export function SettingsSlider({
  label,
  value,
  onChange,
  min = 0,
  max = 100,
  defaultValue,
  tooltip,
}: SettingsSliderProps) {
  const [localValue, setLocalValue] = useState<number>(value);

  // Update local value when prop value changes
  useEffect(() => {
    setLocalValue(value);
  }, [value]);

  const handleSliderChange = (newValue: number[]) => {
    const value = newValue[0];
    setLocalValue(value);
    onChange(value);
  };

  const handleReset = () => {
    const resetValue = defaultValue !== undefined ? defaultValue : min;
    setLocalValue(resetValue);
    onChange(resetValue);
  };

  const id = `slider-${label.replace(/\s+/g, "-").toLowerCase()}`;

  return (
    <div className="space-y-2">
      <SettingsFieldHeader
        id={id}
        label={label}
        tooltip={tooltip}
        onReset={handleReset}
      >
        <span className="text-sm mr-1">{localValue}</span>
      </SettingsFieldHeader>
      <Slider
        aria-label={label}
        id={id}
        value={[localValue]}
        min={min}
        max={max}
        onValueChange={handleSliderChange}
        className="h-2"
      />
    </div>
  );
}
