import { X } from "lucide-react";
import type { ReactNode } from "react";
import { Label } from "@/components/ui/label";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

interface SettingsFieldHeaderProps {
  id: string;
  label: string;
  tooltip?: string;
  onReset?: () => void;
  children?: ReactNode;
}

export function SettingsFieldHeader({
  id,
  label,
  tooltip,
  onReset,
  children,
}: SettingsFieldHeaderProps) {
  return (
    <div className="flex justify-between items-center">
      <div className="flex items-center gap-1">
        <Label htmlFor={id} className="text-sm font-medium">
          {label}
        </Label>
        {tooltip && (
          <Tooltip>
            <TooltipTrigger asChild>
              <div className="rounded-full bg-muted text-muted-foreground w-4 h-4 flex items-center justify-center text-xs cursor-help">
                ?
              </div>
            </TooltipTrigger>
            <TooltipContent>
              <p className="text-xs">{tooltip}</p>
            </TooltipContent>
          </Tooltip>
        )}
      </div>
      <div className="flex items-center">
        {children}
        {onReset && (
          <button
            type="button"
            onClick={onReset}
            className="text-muted-foreground hover:text-foreground transition-colors"
            aria-label={`Reset ${label}`}
          >
            <X className="h-3 w-3" />
          </button>
        )}
      </div>
    </div>
  );
}
