import { useEffect, useState } from "react";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

interface SettingsSwitchProps {
  label: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}

export function SettingsSwitch({
  label,
  checked,
  onCheckedChange,
}: SettingsSwitchProps) {
  const [localChecked, setLocalChecked] = useState<boolean>(checked);

  // Update local value when prop value changes
  useEffect(() => {
    setLocalChecked(checked);
  }, [checked]);

  const handleChange = (newChecked: boolean) => {
    setLocalChecked(newChecked);
    onCheckedChange(newChecked);
  };

  return (
    <div className="flex items-center justify-between">
      <div className="flex items-center gap-1">
        <Label
          htmlFor={`switch-${label.replace(/\s+/g, "-").toLowerCase()}`}
          className="text-sm font-medium"
        >
          {label}
        </Label>
      </div>
      <Switch
        id={`switch-${label.replace(/\s+/g, "-").toLowerCase()}`}
        checked={localChecked}
        onCheckedChange={handleChange}
      />
    </div>
  );
}
