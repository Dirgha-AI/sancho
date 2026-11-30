import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/** Joins class names and resolves Tailwind conflicts. Used by the shadcn/ui components in this folder. */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
