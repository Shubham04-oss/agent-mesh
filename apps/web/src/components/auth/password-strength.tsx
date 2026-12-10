import { cn } from "../../lib/cn";

export type Strength = 0 | 1 | 2 | 3 | 4;

/** The owner's scoring: 8+ chars, 12+ chars, letters and digits, a symbol. */
export function scorePassword(password: string): Strength {
  if (!password) return 0;
  const score =
    Number(password.length >= 8) +
    Number(password.length >= 12) +
    Number(/[0-9]/.test(password) && /[a-zA-Z]/.test(password)) +
    Number(/[^a-zA-Z0-9]/.test(password));
  return Math.min(4, score) as Strength;
}

/** Help copy under the password field, by strength. */
export function strengthHelp(password: string): string {
  const score = scorePassword(password);
  if (password.length < 8) return "Use at least 8 characters.";
  if (score < 3) return "Good. A number or a symbol makes it stronger.";
  if (score < 4) return "Strong. One more symbol and it’s very strong.";
  return "Very strong.";
}

/** Four 2px bars under the password field. The help text carries the meaning. */
export function PasswordMeter({ strength }: { strength: Strength }) {
  return (
    <div aria-hidden className="flex gap-1">
      {[0, 1, 2, 3].map((bar) => (
        <span
          key={bar}
          className={cn(
            "h-0.5 flex-1 rounded-full transition-colors duration-(--duration-fast) ease-out",
            bar < strength ? "bg-ink" : "bg-hairline",
          )}
        />
      ))}
    </div>
  );
}
