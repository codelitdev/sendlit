"use client";

import { Check, Copy } from "lucide-react";
import type * as React from "react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/codelit/button";
import { IconButton } from "@/components/ui/codelit/icon-button";

/**
 * Copies `value`, then shows a tick for a moment once the clipboard write
 * succeeds. Icon-only by default; pass `showText` for a button with words.
 */
export function CopyButton({
  value,
  label,
  showText = false,
  variant = "ghost",
  className,
}: {
  value: string;
  label: string;
  showText?: boolean;
  variant?: "ghost" | "outline";
  className?: string;
}) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const props: React.ComponentProps<"button"> = {
    type: "button",
    title: copied ? "Copied" : "Copy",
    "aria-label": copied ? "Copied" : label,
    className,
    onClick: async () => {
      try {
        await navigator.clipboard.writeText(value);
        setCopied(true);
      } catch {
        // The browser refused clipboard access: show no tick, so the user can
        // tell it was not copied and select the value by hand.
      }
    },
  };
  const icon = copied ? <Check className="text-primary" /> : <Copy />;

  return showText ? (
    <Button size="sm" variant={variant} {...props}>
      {icon}
      {copied ? "Copied" : "Copy"}
    </Button>
  ) : (
    <IconButton size="sm" variant={variant} {...props}>
      {icon}
    </IconButton>
  );
}
