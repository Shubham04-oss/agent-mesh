/**
 * Auth scene pictures. The files are the owner's "Space" set from the
 * "Oryxa Website Language" design system. They are NOT in this repo: the
 * repo is public and the sign-in sets aren't published yet. They load from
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
} satisfies Record<string, ScenePicture[]>;

export type SceneSet = keyof typeof sceneSets;

export function sceneBaseUrl(): string | null {
  const base = (import.meta.env.VITE_SCENE_BASE_URL as string | undefined)?.trim();
  return base ? base.replace(/\/+$/, "") : null;
}

/** One picture from the set, or null when no base URL is configured. */
export function pickScene(set: SceneSet, random: () => number = Math.random): (ScenePicture & { url: string }) | null {
  const base = sceneBaseUrl();
  if (!base) return null;
  const pictures: ScenePicture[] = sceneSets[set];
  const picture = pictures[Math.floor(random() * pictures.length)] ?? pictures[0]!;
  return { ...picture, url: `${base}/${picture.file}` };
}
