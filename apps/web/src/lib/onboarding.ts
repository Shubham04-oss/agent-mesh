import { useSyncExternalStore } from "react";

/**
 * Onboarding state, shared by the /welcome form (left) and its scene (the
 * moon, your planet and the system, on the right), which live in different
 * parts of the auth frame. A tiny external store, like lib/warp.ts.
 *
 * The in-progress choices survive the OAuth round trip of "Connect" in
 * sessionStorage (read once on return, cleared on launch).
 */
export const AVATARS = [
  { id: "silver", name: "Silver", moon: "#bdbdc4", tint: "#ecedf3" },
  { id: "ember", name: "Ember", moon: "#e8a27a", tint: "#ffcfae" },
  { id: "violet", name: "Violet", moon: "#9d8fe0", tint: "#cbc2ff" },
  { id: "ice", name: "Ice", moon: "#8fb3ee", tint: "#c4d9ff" },
  { id: "rose", name: "Rose", moon: "#e49ab2", tint: "#ffc6d6" },
] as const;
export type AvatarId = (typeof AVATARS)[number]["id"];

/** Autonomy choices, in display order, mapped to agents.approval_policy. */
export const POLICIES = [
  {
    id: "always",
    title: "Ask me first",
    body: "Drafts and suggests. Nothing happens until you approve it.",
    orbit: 315,
  },
  {
    id: "external_actions",
    title: "Ask for the big things",
    tag: "Recommended",
    body: "Reads, drafts and organizes on its own. Asks before it sends, buys or deletes.",
    orbit: 245,
  },
  {
    id: "never",
    title: "Act on its own",
    body: "Does the work and tells you after. Everything stays in Activity.",
    orbit: 185,
  },
] as const;
export type PolicyId = (typeof POLICIES)[number]["id"];

export type ConnectState = "idle" | "busy" | "done";
export const STEPS = ["name", "apps", "autonomy"] as const;
export type OnboardingStep = (typeof STEPS)[number];

export interface OnboardingState {
  step: OnboardingStep;
  name: string;
  avatar: AvatarId;
  policy: PolicyId;
  apps: Record<string, ConnectState>;
}

const DEFAULT: OnboardingState = {
  step: "name",
  name: "Atlas",
  avatar: "silver",
  policy: "external_actions",
  apps: {},
};

let state: OnboardingState = DEFAULT;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useOnboarding(): OnboardingState {
  return useSyncExternalStore(subscribe, () => state, () => DEFAULT);
}

export function onboardingState(): OnboardingState {
  return state;
}

export function updateOnboarding(patch: Partial<OnboardingState> | ((prev: OnboardingState) => Partial<OnboardingState>)) {
  const next = typeof patch === "function" ? patch(state) : patch;
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

export function avatarOf(id: AvatarId) {
  return AVATARS.find((avatar) => avatar.id === id) ?? AVATARS[0];
}

export function policyOf(id: PolicyId) {
  return POLICIES.find((policy) => policy.id === id) ?? POLICIES[1];
}

/** The name to show: the typed one, or a placeholder while the field is empty. */
export function displayName(name: string) {
  return name.trim() || "Your agent";
}

// ── Surviving the OAuth round trip ──────────────────────────────────
const KEY = "oryxa:onboarding";

export function saveOnboardingProgress() {
  try {
    const { step, name, avatar, policy } = state;
    sessionStorage.setItem(KEY, JSON.stringify({ step, name, avatar, policy }));
  } catch {
    // storage unavailable: the user re-enters a name after connecting
  }
}

/** Restores saved progress once (returns true if there was any), then clears it. */
export function restoreOnboardingProgress(): boolean {
  try {
    const raw = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    if (!raw) return false;
    const saved = JSON.parse(raw) as Partial<OnboardingState>;
    updateOnboarding({
      step: STEPS.includes(saved.step as OnboardingStep) ? (saved.step as OnboardingStep) : "apps",
      name: typeof saved.name === "string" ? saved.name.slice(0, 24) : DEFAULT.name,
      avatar: AVATARS.some((a) => a.id === saved.avatar) ? (saved.avatar as AvatarId) : DEFAULT.avatar,
      policy: POLICIES.some((p) => p.id === saved.policy) ? (saved.policy as PolicyId) : DEFAULT.policy,
    });
    return true;
  } catch {
    return false;
  }
}

/** Forget saved progress (after launch, so a later visit starts clean). */
export function clearOnboardingProgress() {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // storage unavailable: nothing was saved
  }
}

export function resetOnboarding(initial?: Partial<OnboardingState>) {
  state = { ...DEFAULT, ...initial };
  for (const listener of listeners) listener();
}
