# DESIGN.md: the oryxa interface language

Read this before building or changing UI in `apps/web`, the same way you read `AGENTS.md` before touching the repo. Every rule has a **why**. If a rule and a design disagree, ask the owner; don't quietly pick one.

Sources: tokens live in `apps/web/src/styles/tokens.css` (color, surface, radius, shadow) and `apps/web/src/styles/motion.css` (motion). Tailwind utilities are mapped in `apps/web/src/styles/app.css`. Components live in `apps/web/src/components/ui/`. In development, the component gallery is at `/dev/ui`.

<!-- Rules below come from the owner's brief for the sign-in / sign-up screens (2026-12-10), the "oryxa Home redesign" sign-in design, and the "Oryxa Website Language" design system. -->

## Surfaces

- **The app shell is pure black (`--surface-shell`, `bg-shell`).** `#04050f` (`--surface-space`) appears only behind scene art.
  Why: the owner's direction is a pure-black app shell. Brand-space blue-black is for the painted scenes, so the two stay distinct.
- **Floating things (pills, menus, toasts, dialogs, tooltips) use the glass surface: the `surface-glass` class.** It is `#1c1c1fb8` + `blur(24px) saturate(140%)`, an inset 0.5px `#ffffff12` edge, and a `0 8px 24px -12px #000000cc` drop.
  Why: one recipe keeps every overlay reading as the same material. Under `prefers-reduced-transparency` the tokens swap to a solid `#1c1c1f`, so components never branch.
- **Depth comes from shadows and inset hairlines, not solid borders.** Every shadow-edged element also carries `border: 1px solid transparent`.
  Why: forced-colors mode drops `box-shadow`; the transparent border is what it paints instead (better-ui).
- **Radius:** pills (buttons, tabs, badges) are fully rounded. Fields and OTP slots use `--radius-field` (14px). Menus and toasts use `--radius-surface` (18px). Dialogs use `--radius-dialog` (24px). Menu items use `--radius-item` (10px).
  Why: nested radii stay concentric. A menu's 18px = its 10px items + 7px padding + 1px edge.
- **A painted plate goes in the scene slot, not into new CSS.** `<AuthScene art="/scenes/…webp" />` sets `--scene-art` over the CSS starfield (`data-slot="scene-art"`).
  Why: the starfield and nebula are a stand-in until the owner's starry and sky-nebula plates land.

## Color

- **Name tokens by role, never by hue or component.** Components use `text-ink`, `text-ink-secondary`, `bg-field`, `shadow-glass` and similar, never a hex value. The default Tailwind palette is removed in `app.css` (`--color-*: initial`), so `bg-zinc-800` doesn't exist.
  Why: a role token survives a palette change; a hue name doesn't (better-colors).
- **Ink on black, measured (WCAG 1.4.3):**

  | Token | Value | On `#000` | On glass `#1c1c1f` | Use |
  | --- | --- | --- | --- | --- |
  | `--ink-primary` | `#ededed` | 17.9:1 | 14.5:1 | headings, values, input text |
  | `--ink-secondary` | `#a1a1aa` | 8.2:1 | 6.6:1 | sub-heads, labels |
  | `--ink-muted` | `#8e8e96` | 6.5:1 | 5.2:1 | help text, dividers' text, quiet copy |
  | `--ink-placeholder` | `#7c7c85` | 5.1:1 | 4.1:1 | placeholders only |
  | `--accent-danger` | `#f87171` | 7.6:1 | 6.2:1 | errors |

  Why: every text pair clears 4.5:1 so nothing depends on the user's screen.
- **One accent, one meaning:**
  - periwinkle `--accent-agent` (`#a3b2f5`): the agent speaking or acting.
  - gold `--accent-attention` (`#d98e62`): only "needs you". Never decoration, never errors, never a primary button.
  - green `--accent-live` (`#6fd0a0`): live, ready or done.
  - red `--accent-danger`: errors and destructive actions.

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
  | Auth H1 | 36px (32px under `sm`) / 500 / -0.035em / 1.1, `text-wrap: balance` |
  | Scene headline | 32px / 500 / -0.035em / 1.12 |
  | Sub | 15.5px / 400 / 0 / 1.5, secondary ink |
  | Wordmark | 18px / 700 / -0.03em |
  | Body, menu items | 14–14.5px |
  | Label | 12.5px / 500 / +0.01em, secondary ink |
  | Help, error | 12.5px / 18px line |

- **Inputs are 16px on touch pointers (`pointer-coarse`) and 15px on fine pointers.**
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
- **Loading is `aria-busy`, not disabled.** The button keeps its width, shows a spinner and stays focusable.
  Why: disabling a focused submit drops keyboard focus to `<body>`.

## Inputs and forms

- **Fields are 50px, radius 14, padding 0 16, `#ffffff05` fill, 0.5px inset hairline.** Focus: `#ffffff0a` fill + `inset 0 0 0 0.5px #ffffff40, 0 0 0 4px #ffffff08`.
- **Label above, help below, error replaces help in the same slot.** Fields without help grow the slot open with a grid-rows reveal instead of jumping.
  Why: no layout shift on validation (fix-layout-shift).
- **Validate on submit, never by disabling submit.** On error:
  - set `aria-invalid`, which `<Field>` wires up;
  - shake the field (transitions.dev error state shake);
  - focus the first invalid field;
  - the message is in `aria-describedby` and also announced through a polite status region.

  Errors stay until the user edits the field.
  Why: better-accessibility. Errors that vanish on a timer can't be read.
- **Every field gets `autocomplete`, the right `type` and `inputMode`, and allows paste.** One-time codes use `autocomplete="one-time-code"`.
- **Copy voice:** short, plain, sentence case. No exclamation marks, no emoji. Errors say what happened and what to do: "That code isn't right. Check it and try again."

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
  - page side-by-side: the code flow's step swap, built with `motion/react` + `LazyMotion`
- **Accepted trade-offs**, flagged by review-animations and kept because the owner picked these recipes:
  - The toggle uses keyframes, so it can't retarget mid-flight.
  - The tab pill tweens `width`.
  - Press timing is symmetric.

## Accessibility floor

- Every interactive element has a visible `:focus-visible` ring: 2px `--line-focus` (`#ededed`), offset 2px.
- Keyboard: every flow completes without a mouse. Menus, tabs and dialogs follow the APG key maps; Base UI provides them. Dialogs trap and return focus.
- Hit targets are at least 24×24px, or meet the spacing exception (WCAG 2.5.8). Controls are 32px or more.
- Toasts that report an error or need action stay until dismissed (`duration: Infinity`).
- Pages work at 320px width, at 200% zoom, with `100dvh` heights and `env(safe-area-inset-*)` padding. Zoom is never disabled.

## Library picks

| Need | Library | Status |
| --- | --- | --- |
| Styling | Tailwind CSS v4 (`@tailwindcss/vite`), `class-variance-authority`, `clsx` | in use |
| Primitives (menu, dialog, tooltip, tabs, switch) | `@base-ui/react` (renamed from `@base-ui-components/react`) | in use |
| Motion | `motion` (`motion/react`, `LazyMotion` + `m`) | in use |
| Toasts | `sonner` (one `<Toaster />` in `__root.tsx`) | in use |
| OTP input | `input-otp` | in use |
| Auth | `better-auth/react` + `emailOTPClient` | in use |
| Command palette | `cmdk` | planned |
| Animated numbers | NumberFlow | planned |
| Code highlighting | shiki | planned |
| Long lists | react-virtuoso | planned |
| Client state | zustand | planned |
| Tuning panel (dev) | Leva | planned |

Add a planned library in the PR that builds its screen, not before.
