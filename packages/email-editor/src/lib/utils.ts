import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function pxToNumber(value: string | undefined, defaultValue: number): number {
  const match = value?.match(/^(\d+)px$/);
  return match ? Number.parseInt(match[1], 10) : defaultValue;
}
