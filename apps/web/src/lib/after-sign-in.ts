import { refreshSession, type SignedIn } from "./auth-client";
import { launchWarp } from "./warp";

type Navigate = (options: { to: "/" | "/welcome"; replace: true }) => void | Promise<void>;

/**
 * Where a just-signed-in user goes, from the `signed_in` answer itself: an
 * account that hasn't been through onboarding goes to /welcome (a scene
 * change); everyone else takes the light-speed jump into the workspace.
 */
export async function enterAfterSignIn(result: SignedIn, navigate: Navigate) {
  await refreshSession();
  if (!result.onboarded) {
    await navigate({ to: "/welcome", replace: true });
    return;
  }
  await launchWarp(() => navigate({ to: "/", replace: true }));
}
