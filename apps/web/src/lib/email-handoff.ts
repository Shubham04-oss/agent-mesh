/**
 * Carries a typed email from one auth page to the next ("No account yet?
 * Create one") without putting it in the URL, where it would land in
 * history, logs and referrers. sessionStorage, read once and cleared.
 */
const KEY = "oryxa:handoff-email";

export function handOffEmail(email: string) {
  try {
    if (email.trim()) sessionStorage.setItem(KEY, email.trim());
  } catch {
    // storage unavailable: the next page just starts empty
  }
}

export function takeHandedOffEmail(): string | null {
  try {
    const email = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    return email;
  } catch {
    return null;
  }
}
