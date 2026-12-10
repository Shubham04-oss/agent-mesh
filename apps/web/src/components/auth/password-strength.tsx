import { cn } from "../../lib/cn";

export type Strength = 0 | 1 | 2 | 3 | 4;

/** A simple, explainable score: length first, then variety. */
export function scorePassword(password: string): Strength {
  if (password.length < 8) return password.length === 0 ? 0 : 1;
  let score = 1;
  if (password.length >= 12) score++;
  if (/[a-z]/.test(password) && /[A-Z]/.test(password)) score++;
  if (/\d/.test(password) && /[^A-Za-z0-9]/.test(password)) score++;
  else if (password.length >= 16) score++;
  return Math.min(score, 4) as Strength;
}

export const strengthLabel: Record<Strength, string> = {
  0: "Use at least 8 characters.",
  1: "Too weak. Use at least 8 characters.",
  2: "Okay. A longer password is stronger.",
  3: "Good password.",
  4: "Strong password.",
};

/** Four bars under the password field. The label in the help text carries the meaning. */
export function PasswordMeter({ strength }: { strength: Strength }) {
  const fill = strength <= 1 ? "bg-danger" : strength === 4 ? "bg-live" : "bg-ink";
  return (
    <div aria-hidden className="flex gap-1.5">
      {[1, 2, 3, 4].map((bar) => (
        <span
          key={bar}
          className={cn(
            "h-1 flex-1 rounded-full transition-colors duration-(--duration-quick) ease-out",
            strength >= bar ? fill : "bg-track",
          )}
        />
      ))}
    </div>
  );
}
