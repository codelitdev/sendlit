import type React from "react";

interface SettingsSectionProps {
  title?: string;
  children: React.ReactNode;
}

export function SettingsSection({ title, children }: SettingsSectionProps) {
  return (
    <div className="space-y-4 pb-4 mb-4">
      {title && <div className="text-sm font-medium text-foreground">{title}</div>}
      <div className="space-y-4">{children}</div>
    </div>
  );
}
