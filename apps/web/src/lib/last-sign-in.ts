/** Remembers this browser's last way in, for the "Last used" hint. */
const KEY = "oryxa:last-sign-in";
export type SignInMethod = "google" | "email" | "code";

export function rememberSignInMethod(method: SignInMethod) {
  try {
    localStorage.setItem(KEY, method);
  } catch {
    // storage unavailable (private mode): the hint is optional
  }
}

export function lastSignInMethod(): SignInMethod | null {
  try {
    return localStorage.getItem(KEY) as SignInMethod | null;
  } catch {
    return null;
  }
}
