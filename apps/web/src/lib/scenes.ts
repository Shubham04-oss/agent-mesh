/**
 * Auth scenes. The pictures are the owner's "Space" set from the "Oryxa
 * Website Language" design system. They are NOT in this repo: the repo is
 * public and the sign-in sets aren't published yet. They load from
 * VITE_SCENE_BASE_URL (later R2/CDN), e.g.
 *   VITE_SCENE_BASE_URL=https://assets.example.com/scenes
 * When it's unset, the CSS starfield (styles/scene.css) is the scene.
 * Each visit shows one picture from the page's set.
 */
export interface ScenePicture {
  file: string;
  alt: string;
}

export const sceneSets = {
  "sign-in": [
    { file: "galaxy-tilted-2048.webp", alt: "A tilted spiral galaxy in a dark sky" },
    { file: "galaxy-tilted-close-2048.webp", alt: "A close view of a tilted spiral galaxy" },
  ],
  "sign-up": [
    { file: "nebula-ring-2048.webp", alt: "A ring nebula glowing in a dark sky" },
    { file: "eclipse-corona-2048.webp", alt: "An eclipse with its corona glowing around a dark disc" },
    { file: "cluster-violet-2048.webp", alt: "A violet star cluster in a dark sky" },
  ],
  code: [{ file: "eclipse-corona-2048.webp", alt: "An eclipse with its corona glowing around a dark disc" }],
  // Onboarding draws its own scene (components/onboarding/orbit-scene.tsx).
  welcome: [],
} satisfies Record<string, ScenePicture[]>;

export type SceneSet = keyof typeof sceneSets;

/** The words over each scene: the glass note (Atlas) and the headline. */
export interface SceneCopy {
  /** `attention` is drawn in gold before `sub`: only for things that need you. */
  pill: { title: string; attention?: string; sub: string };
  headline: string;
  sub: string;
}

export const sceneCopy: Record<Exclude<SceneSet, "welcome">, SceneCopy> = {
  "sign-in": {
    pill: { title: "Atlas kept watch", attention: "3 things", sub: "need you this morning" },
    headline: "One crew. Every ask answered.",
    sub: "Your team and its agents, in one place.",
  },
  "sign-up": {
    pill: { title: "Atlas is ready", sub: "Say hi once you’re in" },
    headline: "Hire your first agent in a minute.",
    sub: "It learns your tools, then gets to work.",
  },
  code: {
    pill: { title: "Nothing leaves without a yes", sub: "Atlas asks before it acts for you" },
    headline: "Sign in without a password.",
    sub: "A fresh code every time, sent to your inbox.",
  },
};

/**
 * Where each picture's subject sits, as fractions of the scene area (the
 * right-hand panel), measured from the images' bright-subject centroid
 * through `cover` + `center 58%`. Transitions start here, in the picture's
 * own colours (motion.css › data-from): the galaxy's core, the ring's
 * brightest band, the eclipse's disc edge. `from` is the CSS key.
 */
export const sceneFocus: Record<SceneSet, { from: "in" | "up" | "code" | "welcome"; x: number; y: number }> = {
  "sign-in": { from: "in", x: 0.5, y: 0.49 },
  "sign-up": { from: "up", x: 0.51, y: 0.5 },
  code: { from: "code", x: 0.454, y: 0.6 },
  // The warp leaves from the moon; its origin is set in motion.css (the
  // moon sits a fixed offset from the panel centre, not at a fraction).
  welcome: { from: "welcome", x: 0.5, y: 0.5 },
};

/** Which scene each auth path shows; null for paths outside the auth pages. */
export function sceneForPath(pathname: string): SceneSet | null {
  const path = pathname.replace(/\/+$/, "");
  if (path === "/sign-up") return "sign-up";
  if (path === "/sign-in/code") return "code";
  // Password recovery is another "check your email" flow: the eclipse.
  if (path === "/forgot-password" || path === "/reset-password") return "code";
  if (path === "/sign-in") return "sign-in";
  if (path === "/welcome") return "welcome";
  return null;
}

export function sceneBaseUrl(): string | null {
  const base = (import.meta.env.VITE_SCENE_BASE_URL as string | undefined)?.trim();
  return base ? base.replace(/\/+$/, "") : null;
}

export type PickedScene = ScenePicture & { url: string };

// One pick per set per visit, so a preloaded picture is the one we show.
const picked = new Map<SceneSet, PickedScene>();

/** The visit's picture for a set, or null when no base URL is configured. Browser only. */
export function pickScene(set: SceneSet): PickedScene | null {
  const base = sceneBaseUrl();
  if (!base) return null;
  const existing = picked.get(set);
  if (existing) return existing;
  const pictures: ScenePicture[] = sceneSets[set];
  if (pictures.length === 0) return null;
  const picture = pictures[Math.floor(Math.random() * pictures.length)] ?? pictures[0]!;
  const choice = { ...picture, url: `${base}/${picture.file}` };
  picked.set(set, choice);
  return choice;
}

/** Warm the cache for the scene a link leads to (call on hover / focus). */
export function preloadScene(set: SceneSet) {
  const scene = pickScene(set);
  if (!scene) return;
  const img = new Image();
  img.decoding = "async";
  img.src = scene.url;
}
