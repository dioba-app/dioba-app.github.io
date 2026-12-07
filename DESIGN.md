# Dioba design system

Dioba turns revenue into clear statements for indie game teams. The site should feel **calm, exact and trustworthy**, like a well-made ledger, with one moment of character: the **split bar** (dioba = division).

Built from the existing brand (colors and fonts already on dioba.app). Not compared against real sites (UXKIN not connected).

All values live in `assets/tokens.css`. Pages use the variable names, never raw values.

## Color

Warm paper, espresso ink and one caramel accent (direction: retro coffee-shop product page the owner picked from Pinterest, Dec 2026).

| Token | Value | Role |
|---|---|---|
| `--paper` | `#EFE7DC` | Page background |
| `--surface` | `#F9F5EF` | Cards, inputs, statements |
| `--ink` | `#2B1E17` | Body text, headings (13:1 on paper) |
| `--ink-soft` | `#66544A` | Secondary text, hints (5.8:1 on paper) |
| `--line` | `#D9CBBB` | Borders of cards and inputs |
| `--rule` | `#E6DACB` | Table and statement row dividers |
| `--primary` | `#2B1E17` | Pill buttons, "payable" figures. Text on it is `--surface` |
| `--primary-hover` | `#4A3628` | Hover and pressed state of primary |
| `--caramel` | `#B5652E` | The second hero word only (display size; 3.5:1 on paper, so never body text) |
| `--accent-text` | `#9A5124` | Link hover and any caramel text at body size (4.8:1) |
| `--accent` | `#D98B52` | Founding/beta CTA on dark and the focus ring on dark. Text on it is ink (6:1) |
| `--error` | `#A3392B` | Errors and warnings |
| `--seg-1..4` | `#6E3D7C`, `#22797A`, `#D99A2B`, `#5F6C85` | Split-bar segments, chart series and the 3D stands (the logo's colours) |
| `--recoup` | `#C9B8A6` | "Paying back the advance" in charts |

Rules: one caramel moment per screen. No gradients. Light mode only for now.

## Typography

- **Fraunces** (variable, self-hosted in `assets/fonts/`, OFL) for page and section headings: weight 760, `'opsz' 144, 'SOFT' 100`. The hero words use weight 900 with `'WONK' 1`, uppercase, the only all-caps text on the site.
- **System UI sans** for body, labels, buttons, card headings (`.h3`) and every number (tabular figures).

| Token | Size / line height | Use |
|---|---|---|
| hero words | clamp(5rem, 14.5vw, 14rem) / .82 | Homepage "Fair share" only |
| `--t-h1` | 2.25rem / 1.08 | Page titles |
| `--t-h2` | clamp(1.8rem, 3vw, 2.5rem) / 1.08 | Section headings |
| `--t-h3` | 1.125rem / 1.35 | Card and step headings (sans) |
| `--t-lead` | 1.15rem / 1.55 | Intro paragraphs |
| `--t-body` | 1rem (16px) / 1.6 | Body text |
| `--t-small` | 0.875rem / 1.5 | Hints, captions, footer |
| `--t-micro` | 0.78rem / 1.45 | Fine print, breadcrumb |

Lines stay under 70 characters (`--measure: 36rem`). Sentence case everywhere except the hero words.

## Homepage hero

Two giant words, "FAIR" (ink) and "SHARE" (caramel), across the top. The 3D payout plays in front of them on a transparent canvas, so the jar overlaps the words. Copy, the pill CTA and a circle-arrow button sit bottom left; the revenue amount sits bottom right. On phones the words, copy and CTA come first and the animation follows.

## Spacing

8-point scale: `--s-1` 4px, `--s-2` 8px, `--s-3` 12px, `--s-4` 16px, `--s-5` 24px, `--s-6` 32px, `--s-7` 48px, `--s-8` 64px, `--s-9` 96px.

- Section padding: `--s-9` desktop, `--s-7` mobile.
- Content width: `--width` 68rem; app width 74rem.
- Card padding: `--s-5`.

## Shape and depth

- Radius: `--r-sm` 8px (inputs), `--r-md` 10px (small boxes), `--r-pill` (buttons), `--r-lg` 14px (cards), `--r-xl` 20px (panels, plans). `.btn-circle` is a 46px round arrow button next to a main CTA.
- Depth comes from the surface/paper contrast and 1px borders. One soft shadow is allowed, on the hero product panel only.

## Components

- **Buttons**: primary (primary fill, white text), secondary (white fill, 1px line border), quiet (text with underline). Hover darkens or fills white; focus shows a 3px ink ring (accent on dark blocks, which passes 3:1 on both); disabled at 45% opacity. Labels say exactly what happens ("Open the calculator", "Reserve a founding spot"), no arrows.
- **Links**: ink with a 2px underline offset 4px; primary color on hover.
- **Inputs**: surface fill, 1px line border, `--r-sm`, 44px tall minimum for touch.
- **Cards**: surface, 1px line border, `--r-lg`, `--s-5` padding. Only used for real objects (a statement, a form), never for decoration.
- **Split bar**: the signature. A thin (10px) bar of segments sized by share, 3px gaps, inside the payout panel, with matching colour dots in the table below.
- **Statement**: label left, figure right, rule between rows; the payable row in primary, bold.
- **Navigation**: wordmark left; text links (Dioba Sync, Pricing, Calculator) and one primary "Join the beta" button right; 1px rule under the header. The same on every page; the current page's link is ink (`aria-current="page"`).
- **Section headings**: a heading and at most one lead sentence. No eyebrow labels above headings, no check-mark lists, no dark banners.
- **Footer**: logo with "Revenue-share statements for indie game teams" and the meaning of *dioba*; Product (Calculator, Google Sheet, Dioba Sync beta, Pricing) and Company (Contact, Privacy, Terms) columns; the Valve/Google disclaimer and the not-advice line. Styles live in `tokens.css`.
- **Forms** (`assets/forms.css`): one card, labels above inputs, "optional" in ink-soft beside the label, radio choices for closed answers, a status line under the button for errors. Without JavaScript the form still posts and the server redirects.
- **Tables** for data and comparisons: surface, 1px line border, `--r-lg`, small ink-soft headers, rules between rows.

## Motion

- **The landing stage** (`assets/intro3d.js`, three.js served from `assets/vendor/`): the one big moment. A jar of the month's revenue pays out coins and notes onto each person's pedestal, then the band shrinks and the logo builds itself from its share wedges. Amounts come from the calculator engine, never typed.
- Intro animation: rendered pixelized (low-res target, nearest upscale, edge outlines).
- **The live ledger** under the hero plays January to August once, with pause, replay and month tabs.
- Everything else is quiet: no fade-in on scroll, no hover animations on cards.
- `prefers-reduced-motion`: no animation at all; the stage shows the logo banner and the ledger shows August.

## Imagery and icons

No stock photos, no illustrations of people. The product itself is the imagery: the split bar and real statement UI with example numbers. Icons only when they carry meaning, drawn inline as simple 1.5px-stroke SVG. No emoji.

## Logo

- `assets/logo.svg` (ink text) and `assets/logo-white.svg` (for dark backgrounds). The "d" and "a" are circles divided into three shares (saffron, teal, slate) with a plum stem: dioba means "dividing into shares".
- `assets/favicon.svg` is the icon: the divided "d" on an ink tile. `apple-touch-icon.png` is the same at 180px.
- Header height 34px (28px on phones). Never recolour, stretch or add effects. Keep clear space of at least half the logo's height around it.
