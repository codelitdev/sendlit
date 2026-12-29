import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** "1 contact", "2,500 contacts". */
export function plural(count: number, word: string, words = `${word}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? word : words}`;
}
