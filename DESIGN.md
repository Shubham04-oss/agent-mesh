# DESIGN.md: the oryxa interface language

Read this before building or changing UI in `apps/web`, the same way you read `AGENTS.md` before touching the repo. Every rule has a **why**. If a rule and a design disagree, ask the owner; don't quietly pick one.

Sources: tokens live in `apps/web/src/styles/tokens.css` (color, surface, radius, shadow) and `apps/web/src/styles/motion.css` (motion). Tailwind utilities are mapped in `apps/web/src/styles/app.css`. Components live in `apps/web/src/components/ui/`. In development, the component gallery is at `/dev/ui`.

<!-- Rules below come from the owner's brief for the sign-in / sign-up screens (2026-12-10), the owner-approved auth designs in the "oryxa three-pane workspace" design artifact (SignIn, SignUp, SignInCode) with their motion spec, and the "Oryxa Website Language" design system (icons, logos, space pictures). -->

## Surfaces

- **The app shell is pure black (`--surface-shell`, `bg-shell`).** `#04050f` (`--surface-space`) appears only behind scene art.
  Why: the owner's direction is a pure-black app shell. Brand-space blue-black is for the painted scenes, so the two stay distinct.
- **Floating things (pills, menus, toasts, dialogs, tooltips) use the glass surface: the `surface-glass` class.** It is `#1c1c1fb8` + `blur(24px) saturate(140%)`, an inset 0.5px `#ffffff12` edge, and a `0 8px 24px -12px #000000cc` drop.
  Why: one recipe keeps every overlay reading as the same material. Under `prefers-reduced-transparency` the tokens swap to a solid `#1c1c1f`, so components never branch.
- **Depth comes from shadows and inset hairlines, not solid borders.** Every shadow-edged element also carries `border: 1px solid transparent`.
  Why: forced-colors mode drops `box-shadow`; the transparent border is what it paints instead (better-ui).
- **Radius:** pills (buttons, tabs, badges) are fully rounded. Fields and OTP slots use `--radius-field` (14px). Menus and toasts use `--radius-surface` (18px). Dialogs use `--radius-dialog` (24px). Menu items use `--radius-item` (10px).
  Why: nested radii stay concentric. A menu's 18px = its 10px items + 7px padding + 1px edge.
- **Auth scenes are the owner's space pictures, loaded from `VITE_SCENE_BASE_URL`, never committed.** The sets are in `apps/web/src/lib/scenes.ts`:
  - sign-in: `galaxy-tilted`, `galaxy-tilted-close`
  - sign-up: `nebula-ring`, `eclipse-corona`, `cluster-violet`
  - the code flow: `eclipse-corona`

  One picture shows per visit, placed `cover` at `center 58%`. It is masked into the black (`linear-gradient(90deg, transparent, #000 34%)`) under a bottom veil (`transparent 55% → #000c`). Without the variable, the CSS starfield in `styles/scene.css` stands in.
  Why: the repo is public and the sign-in sets aren't published yet; the variable points at R2 or a CDN later.
- **The auth layout** is one frame (`routes/_auth.tsx` → `AuthFrame`) shared by /sign-in, /sign-up and /sign-in/code, so moving between them plays a scene transition instead of remounting the screen.
  - The form side is 640px (padding 32 / 56 / 28): logo on top, a 400px column centred, a quiet footer.
  - The scene starts 460px from the left.
  - Under 860px the scene is hidden and the side padding is 24px.
  - The floating glass note shows Atlas as the pearl orb (`--orb-atlas`).

## Color

- **Name tokens by role, never by hue or component.** Components use `text-ink`, `text-ink-secondary`, `bg-field`, `shadow-glass` and similar, never a hex value. The default Tailwind palette is removed in `app.css` (`--color-*: initial`), so `bg-zinc-800` doesn't exist.
  Why: a role token survives a palette change; a hue name doesn't (better-colors).
- **Ink on black, measured (WCAG 1.4.3):**

  | Token | Value | On `#000` | On glass `#1c1c1f` | Use |
  | --- | --- | --- | --- | --- |
  | `--ink-primary` | `#ededed` | 17.9:1 | 14.5:1 | headings, values, input text |
  | `--ink-strong` | `#ffffff` | 21:1 | 17.2:1 | h1, scene headline, pill title |
  | `--ink-secondary` | `#a1a1a6` | 8.2:1 | 6.6:1 | sub-heads, labels, footer links |
  | `--ink-on-scene` | `#c7c7cc` | 12.5:1 | 10.1:1 | scene sub-headline |
  | `--ink-muted` | `#8a8a8f` | 6.1:1 | 4.95:1 | help text, divider text, footer |
  | `--ink-placeholder` | `#7d7d84` | 5.1:1 | 4.2:1 | placeholders only |
  | `--accent-danger` | `#f0b8b3` | 12.2:1 | 9.9:1 | error text; invalid fields get a 1px `#e4aaa6` ring |

  Why: every text pair clears 4.5:1 so nothing depends on the user's screen.
- **One accent, one meaning:**
  - periwinkle `--accent-agent` (`#a3b2f5`): the agent speaking or acting.
  - gold `--accent-attention` (`#d98e62`): only "needs you". Never decoration, never errors, never a primary button.
  - green `--accent-live` (`#6fd0a0`): live, ready or done.
  - rose `--accent-danger` (`#f0b8b3`, ring `#e4aaa6`): errors and destructive actions.

  The gold square in the oryxa mark is part of the logo, not the accent.
  Why: if gold also decorates, "needs you" stops meaning anything.
- **Color is never the only signal.** Status dots sit next to text, and errors are written out as words.
  Why: WCAG 1.4.1.
- **Hairlines are `#ffffff14` (`--line-hairline`) at 0.5px.**
  Known gap: a field's resting edge (`#ffffff14`, about 1.1:1) and its focus edge (`#ffffff40`, about 2:1) are below the 3:1 non-text contrast in WCAG 1.4.11. That is the owner's design, flagged and not changed. `prefers-contrast: more` lifts both lines.

## Typography

- **Plus Jakarta Sans, self-hosted** (`apps/web/public/fonts`, latin + latin-ext, variable 200–800, OFL). The latin file is preloaded in `__root.tsx`. A metric-matched fallback (`size-adjust: 103.11%`) prevents layout shift when the font swaps in.
  Why: no third-party font request, and no layout jump on load (fix-layout-shift).
- **Scale:**

  | Role | Size / weight / tracking / leading |
  | --- | --- |
  | Auth H1 | 36px (32px under 860px) / 500 / -0.035em / 1.1, white, `text-wrap: balance` |
  | Scene headline | 32px / 500 / -0.03em / 1.15, white; sub 15px `#c7c7cc` |
  | Sub | 15.5px / 400 / 0 / 1.5, secondary ink |
  | Wordmark | 18px / 700 / -0.03em |
  | Body, menu items | 14–14.5px |
  | Label | 12.5px / 500 / +0.01em, secondary ink |
  | Help, error | 12.5px / 18px line |

- **Inputs are 14.5px, and 16px under 860px or on touch pointers (`pointer-coarse`).**
  Why: iOS zooms into any input under 16px. Never fix that by disabling zoom.
- **Numbers that tick (countdowns, codes) use `tabular-nums`.**
  Why: changing digits must not shift the text around them.

## Buttons

- **Pills, three variants, three sizes (`components/ui/button.tsx`, cva):**
  - **primary:** `linear-gradient(180deg,#fff,#e4e4e7)`, black 600 text, `0 1px 0 #fff inset, 0 8px 24px -10px #ffffff40`.
  - **ghost:** `#ffffff08`, glass blur, `inset 0 0 0 0.5px #ffffff1c`.
  - **quiet:** transparent, secondary ink.
  - **Sizes:** `lg` 50px / 14.5px, `md` 40px, `sm` 32px.
- **One primary per view.** Verb labels in sentence case: "Sign in", "Send code", "Create account".
  Why: a filled button reads as *the* action across the room.
- **Forward actions get the trailing arrow (`arrow`).** It slides 3px on hover, motion-safe only. The arrow side gets 2px less padding.
  Why: optical alignment (better-ui).
- **An icon-only button must have `aria-label`.** The type system enforces it: `iconOnly: true` requires `aria-label`.
- **Busy is `aria-busy`, not disabled.** Repeat clicks are ignored and the button stays focusable.
  - The label cross-swaps to its busy form (`loadingLabel`): "Signing in", "Sending code", "Creating your account", "Checking code".
  - The arrow swaps to a spinner.
  - Both pairs share one grid cell, so the width never changes.

  Why: disabling a focused submit drops keyboard focus to `<body>`, and a resizing button jumps under the cursor.

## Icons and logos

- **Icons come only from `apps/web/src/components/icons.tsx`.**
  - The Pika icons v2 stroke set from the design system: 24 grid, 2px stroke, round caps and joins, `currentColor`.
  - Plus our own additions drawn in the same style (mail, paperclip, plus, eye, eye-off).

  Need a new one? Draw it there in that style; don't add an icon library.
  Why: one stroke language across the product (better-ui).
- **Logos:** `public/brand/oryxa-mark-night.svg` (on dark), `oryxa-mark-light.svg` (on light), `oryxa-app-icon.svg` (the favicon). In React use `<OryxaMark>` / `<OryxaLogo>` (`components/auth/logo.tsx`): the ring takes `currentColor` and the square stays brand gold.
- **No status or indicator dots.** That means no online, connected or running dots, no "needs you" dots, and no unread or round count badges (owner's rule). Where a dot would carry meaning, use words ("Needs you", "Connected") or a warm text colour. Spinners are a thin arc (`SpinnerIcon`), never an orbiting dot. An agent's moon is its avatar, not a status marker.

## Inputs and forms

- **Fields are 50px, radius 14, padding 0 16, `#ffffff05` fill, 0.5px inset hairline.**
  - Focus: `#ffffff0a` fill + `inset 0 0 0 0.5px #ffffff40, 0 0 0 4px #ffffff08`.
  - Invalid: `inset 0 0 0 1px #e4aaa6`.
  - OTP boxes are 56px, with 22px tabular digits (Base UI `OTPField`). The first box takes the field label; the rest are "Digit n of 6".
- **Label above, help below, error replaces help in the same slot.** Fields without help grow the slot open with a grid-rows reveal instead of jumping.
  Why: no layout shift on validation (fix-layout-shift).
- **Validate on submit, never by disabling submit.** On error:
  - set `aria-invalid`, which `<Field>` wires up;
  - shake the field (transitions.dev error state shake). When one error covers several fields (a wrong email and password), wrap them in `<Shake>` so they shake together, and mark both invalid;
  - focus the first invalid field;
  - the message slot is the control's `aria-describedby` and a polite `role="status"`, so an error that arrives while focus is in the field is still announced.

  Errors stay until the user edits the field.
  Why: better-accessibility. Errors that vanish on a timer can't be read.
- **Never reveal whether an account exists.** A failed password sign-in reads "That email and password don’t match." followed by "No account yet? **Create one**", for every failure.
  - The link goes to /sign-up and carries the typed email over in sessionStorage (`lib/email-handoff.ts`), read once and cleared, never in the URL.
  - No endpoint or copy may say "no account for this email".

  Why: telling a wrong password apart from an unknown email lets anyone probe which emails have accounts (owner's decision, 2026-12-10).
- **Every field gets `autocomplete`, the right `type` and `inputMode`, and allows paste.** One-time codes use `autocomplete="one-time-code"`.
- **Copy voice:** short, plain, sentence case. No exclamation marks, no emoji. Errors say what happened and what to do: "That code didn’t work. Check the email and try again." Use typographic apostrophes (’).

## Motion

Values come from transitions.dev's `_root.css` (in `motion.css`). Pick a token by **usage**, not by number.

| Token | Value | Usage |
| --- | --- | --- |
| `--duration-quick` | 150ms | close of a dropdown or modal, tooltip appear, color/shadow changes |
| `--duration-fast` | 250ms | dropdown or modal open, tabs sliding, step swap, arrow slide |
| `--duration-very-slow` | 500ms | success check |
| `--ease-smooth-out` | `cubic-bezier(0.22, 1, 0.36, 1)` | opens, closes, slides |
| `--press-scale` / `--press-duration` / `--press-ease` | 0.97 / 160ms / `cubic-bezier(.2,.8,.2,1)` | button press |
| `--scale-medium` → `--scale-tiny` | 0.97 → 0.99 | dropdown in → out |
| `--modal-scale` | 0.96 | modal in and out (centered, scales from center) |

- **Exits are shorter than enters** (250 → 150ms).
  Why: the user is already moving on (better-motion).
- **Popups scale from their trigger** via Base UI's `--transform-origin`, never from the center. Modals are the exception.
- **Press is 0.97 over 160ms, never on disabled or busy buttons.** This is the owner's value from the sign-in design. better-motion's default is 0.96 over 150ms; the owner's value wins.
- **Hover effects only on hover-capable pointers.** Tailwind 4 `hover:` already compiles under `@media (hover: hover)`. Plain CSS `:hover` must be wrapped the same way.
- **Reduced motion:** movement, scale and blur run only under `motion-safe:` or a `prefers-reduced-motion` guard. Under reduce, they fall back to opacity. The press scale and spinners stay.
- **Name the transitioned properties, never `transition: all`.**
- **Recipes in use, each from transitions.dev:**
  - error state shake (`.t-input`)
  - success check (`.t-success-check`)
  - toggle (`.t-toggle`)
  - tabs sliding (Base UI indicator vars)
  - menu dropdown
  - modal
  - tooltip
  - page side-by-side: `<Steps>` stacks a flow's steps in one grid cell. They cross-fade over 250ms, 8px toward their side with a 3px blur; hidden steps are `visibility:hidden` and `inert`. Focus moves to the new step's h1, or to the code input on the code step.

- **Auth entrance (owner's spec, first load only):** each item rises 12px out of a 4px blur over 500ms on `--ease-smooth-out`. Use `.enter-rise` / `.enter-fade` with `delay(ms)`:

  | Item | Delay |
  | --- | --- |
  | title and sub | 0ms |
  | Google | 80ms |
  | divider | 120ms (fade only) |
  | fields | 150 / 175 / 195ms |
  | primary | 200–215ms |
  | footer link | 240–250ms (fade only) |
  | scene | fades over 700ms |
  | pill | rises at 300ms |
  | headline | rises at 380ms |

  Under reduced motion: a 200ms fade with no delays.
- **Swaps** (busy labels, the password eye): the old state leaves up 4px through a 2px blur and the new one arrives from 4px below, over 200ms. Icons scale from 0.25 instead of travelling.
- **Scene transitions between auth pages** (`AuthFrame`, motion.css › Scene transitions):
  - The old scene recedes in its own way (see the next rule), 700ms `cubic-bezier(.7,0,.84,0)`.
  - A star burst of 64 streaks radiates from the scene centre: 700ms, staggered 0–250ms.
  - The new scene eases in from scale 1.18 and a 10px blur: 1.3s `cubic-bezier(.16,1,.3,1)` after 450ms.
  - Its note and headline fade in at about 950ms.
  - The incoming form waits 550ms, then slides 8px.
  - Step changes within a page (email → code) don't touch the scene.
  - Links between auth pages are `<AuthLink>`, which preloads the next scene picture on hover and focus.
- **Transitions take their look from the scene they leave** (the scene on screen, for the jump). Focal points, as fractions of the scene panel, live in `lib/scenes.ts` › `sceneFocus`: galaxy 0.50/49%, ring 0.51/50%, eclipse 0.454/60%. Streaks start at that point, in that picture's colours (`[data-from]` in motion.css):
  - **galaxy:** warm gold streaks that swirl 30°, from 20px out;
  - **ring:** wider, shorter amber/violet rays starting on the ring (130px);
  - **eclipse:** thin, long white flares from the disc edge (95px).

  Each scene also exits and enters in its own way, about its subject:
  - **galaxy:** spins away as it shrinks, and un-spins in;
  - **ring:** opens past you, brightening, and grows in from small;
  - **eclipse:** dims to black, and comes in from overexposed.

  During the jump the galaxy turns −14° and the eclipse dims. The timings and curves below are unchanged.
- **Light-speed arrival** (`lib/warp.ts`, `<WarpOverlay>` in `__root.tsx`). This replaces a success page: there is no "Open your workspace" step. After a successful sign-in, sign-up or code, the button stays busy and:
  - **0ms:** the form side fades and blurs (400ms).
  - **0–1.3s:** the scene accelerates to scale 1.7 with a 6px blur (ease-in-expo).
  - **0–1.6s:** 64 streaks fly from the screen centre (900ms each, staggered 0–700ms).
  - **1150ms:** a hard cut to black (one frame, no transition) while the streaks are still at full speed, held through the hand-off.
  - **1350ms:** the router moves to the workspace.
  - **1350ms + 800ms:** the workspace arrives out of the black, from scale 1.04 and a 10px blur.

  The overlay lives at the root, so the route change can't cut it off.
- **Onboarding (`/welcome`)** is a scene of the same auth frame (`routes/_auth/welcome.tsx`, `components/onboarding/orbit-scene.tsx`, `styles/onboarding.css`, classes prefixed `ob-`). A new account gets there by a normal scene change from sign-up (or a first Google sign-in); the light-speed jump moves to the end of onboarding. A signed-in agent with no `onboardedAt` is sent here from sign-in, the code flow and `/`; an onboarded one skips it.
  - The scene draws itself (no picture). It fades in under the burst at +0.45s over 0.9s.
  - The camera is a 980×900 stage. `@property` `--tx`/`--ty`/`--s` move over 1.6s `cubic-bezier(.65,0,.25,1)`: step 1 scale 7.5 on the moon, step 2 scale 3.4, step 3 scale 0.8 on the whole system.
  - The moon's orbit is the autonomy choice: ask first 315, big things 245, own 185. It moves over 0.9s `cubic-bezier(.34,1.25,.64,1)`. Connected apps pop in as small moons on a ring around it.
  - Launch saves, then jumps from the moon: scale 9 over 1.3s `cubic-bezier(.7,0,.84,0)` with a 6px blur. Streaks start at the moon, in the avatar's tints; the cut to black and the hand-off keep the warp timings above.
  - Both choices are radiogroups with roving tabindex: arrows, Home and End move the selection and focus follows. Progress is announced by an sr-only "Step N of 3" line.
- **Performance:** the transitions and the warp are CSS keyframes on transform, opacity and filter only. Streaks are pre-rendered once from a seeded layout, there is no per-frame JS or React state, and blur stays at 10px or less.
- **Reduced motion:** no zoom, burst or streaks. Scenes cross-fade over 300ms; the jump cuts straight to black (it isn't motion) and the workspace fades in over 300ms.
- **Accepted trade-offs**, flagged by review-animations and kept because the owner picked these recipes:
  - The toggle uses keyframes, so it can't retarget mid-flight.
  - The tab pill tweens `width`.
  - Press timing is symmetric.

## Accessibility floor

- Every interactive element has a visible `:focus-visible` ring: 2px `--line-focus` (`#ffffffb3`, renders 10:1 on black), offset 2px.
- Keyboard: every flow completes without a mouse. Menus, tabs and dialogs follow the APG key maps; Base UI provides them. Dialogs trap and return focus.
- Hit targets are at least 24×24px, or meet the spacing exception (WCAG 2.5.8). Controls are 32px or more.
- Toasts that report an error or need action stay until dismissed (`duration: Infinity`).
- Pages work at 320px width, at 200% zoom, with `100dvh` heights and `env(safe-area-inset-*)` padding. Zoom is never disabled.

## Library picks

| Need | Library | Status |
| --- | --- | --- |
| Styling | Tailwind CSS v4 (`@tailwindcss/vite`), `class-variance-authority`, `clsx` | in use |
| Primitives (menu, dialog, tooltip, tabs, switch) | `@base-ui/react` (renamed from `@base-ui-components/react`) | in use |
| Springs, gestures, layout animation | `motion` | planned: auth motion is CSS; add `motion` with `MotionConfig reducedMotion="user"` for the first spring or drag |
| Toasts | `sonner` (one `<Toaster />` in `__root.tsx`) | in use |
| OTP input | Base UI `OTPField` (stable since 1.6) | in use; `input-otp` was dropped so we carry one primitive library |
| Auth | `lib/auth-client.ts`: `fetch` to the worker’s `/api/auth/*` (WorkOS behind it, our own pages) | in use |
| Command palette | Base UI `Autocomplete` (documented command-palette example) first; `cmdk` only if it falls short (no release since 2025-03) | planned |
| Mobile drawer | Base UI `Drawer` (swipe to dismiss, snap points) | planned; not vaul (unmaintained) |
| Forms | `@tanstack/react-form` + `@tanstack/react-form-start` (Standard Schema, so Zod 4 plugs in; server validation for Start) | planned: auth forms are small `useState` forms today |
| Password strength estimator | `@zxcvbn-ts/core` 4.x, dictionaries loaded only on the client, dynamically, on password-field focus (~800 KB gz; never in the Worker bundle) | planned: the meter is rule-based today |
| Three-pane shell | `react-resizable-panels` 4.x (px default sizes + a cookie `defaultLayout` to avoid SSR shift) | planned |
| Accessibility gaps in Base UI | `react-aria` 3.54 subpaths only (`useLandmark` for F6 pane cycling, `announce()` for streaming status) | planned |
| Shortcuts | `react-hotkeys-hook` 5.x | planned |
| Drag and drop | `@dnd-kit/react` (not `@dnd-kit/core`) | planned, if ever needed |
| Scroll areas | Base UI `ScrollArea` | planned |
| Lint + a11y CI | Biome 2.6 (formatter + a11y rules); `@axe-core/playwright` per route, also with reduced motion emulated | planned |
| Warp visuals | CSS/WAAPI now; a dependency-free WebGL2 starfield (React Bits "Galaxy" style, MIT + Commons Clause) is a possible later upgrade | planned |
| Animated numbers | NumberFlow | planned |
| Code highlighting | shiki | planned |
| Long lists | react-virtuoso | planned |
| Client state | zustand | planned |
| Tuning panel (dev) | Leva | planned |

Add a planned library in the PR that builds its screen, not before.

**Avoid:** `vaul`, `@base-ui-components/react` (the old, deprecated name of `@base-ui/react`), `react-aria-components` (duplicates Base UI), `@axe-core/react` (doesn't support React 18+), the original `eslint-plugin-jsx-a11y`, `usehooks-ts`, three/R3F for backgrounds, Aceternity UI and coss ui (license concerns).
