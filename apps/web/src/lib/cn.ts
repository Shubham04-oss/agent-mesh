import { clsx, type ClassValue } from "clsx";

/** Joins class names. Components own their classes; callers add layout only. */
export function cn(...inputs: ClassValue[]): string {
  return clsx(inputs);
}
