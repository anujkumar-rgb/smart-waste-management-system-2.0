---
version: "2.0"
name: EcoClear Design System
description: >
  Unified civic operations & environmental telemetry design system for EcoClear
  (Smart Waste Management System). Synthesizes dark-native obsidian-forest
  surfaces, crisp paper-white daylight mode, Outfit display typography,
  Plus Jakarta Sans UI prose, single-pixel hairline borders, and disciplined
  emerald + cobalt operational accents.
---

# EcoClear Design System (`DESIGN.md`)

## 1. Visual Theme & Atmosphere
EcoClear is a **multi-role municipal civic utility** serving citizens, institutions, hospitals, field crews, and municipal administrators. Its visual voice balances **civic authority** with **modern operational clarity**:
- **Dark Mode (Default)**: Deep obsidian-forest carbon canvas (`#090d0b`) with elevated slate-pine cards (`#101714`) and inset telemetry surfaces (`#16201b`), framed by 1px hairline borders.
- **Light Mode (Daylight / Field)**: Anti-glare mineral paper backdrop (`#f6f8f6`) with crisp pure-white panels (`#ffffff`) and subtle stone-mint insets (`#eef2ef`) engineered for outdoor sunlight legibility.
- **5-Second Scan Clarity**: Every screen leads with status, real metrics (`tabular-nums`), and the primary operational action. Thin 1px hairline dividers replace heavy drop shadows and decorative clutter.

## 2. Color Palette & Semantic Roles

### Core Surfaces & Ink
| Token | Light | Dark | Role |
|---|---|---|---|
| `--civic-paper-bg` | `#f6f8f6` | `#090d0b` | Page canvas |
| `--civic-surface` | `#ffffff` | `#101714` | Primary card / panel surface |
| `--civic-surface-muted` | `#eef2ef` | `#16201b` | Inset sub-panels, table headers, input wells |
| `--civic-surface-elevated` | `#ffffff` | `#19241f` | Hover states, popovers, dropdowns |
| `--civic-border` | `#dce4df` | `#1f3028` | Primary 1px architectural hairline |
| `--civic-border-strong` | `#94a89e` | `#334d41` | Interactive control borders & hover emphasis |
| `--civic-forest-ink` | `#0f1f18` | `#eef4f0` | Primary display & body ink |
| `--civic-text-muted` | `#4b6157` | `#94a89e` | Secondary descriptions, table metadata |
| `--civic-text-subtle` | `#6b7f75` | `#6c8277` | Captions, placeholders, timestamps |

### Operational Accents
| Token | Light | Dark | Role |
|---|---|---|---|
| `--civic-spruce-green` | `#15803d` | `#10b981` | Cleared status, eco-actions, primary sustainability signal |
| `--civic-cobalt-accent` | `#1d4ed8` | `#3b82f6` | Dispatch actions, active tabs, `:focus-visible` ring |
| `--civic-signal-amber` | `#b45309` | `#f59e0b` | Pending dispatch, SLA warning, caution |
| `--civic-signal-crimson` | `#b91c1c` | `#ef4444` | Emergency hazard, SLA breach, escalation |

### Statutory Biomedical Tokens (BMW Rules 2016 — Non-Negotiable)
- `--bmw-yellow` / `--bmw-yellow-bg` / `--bmw-yellow-text` (Anatomical & soiled waste)
- `--bmw-red` / `--bmw-red-bg` / `--bmw-red-text` (Contaminated plastics & tubing)
- `--bmw-white` / `--bmw-white-bg` / `--bmw-white-text` (Sharps & needles)
- `--bmw-black-blue` / `--bmw-black-bg` / `--bmw-black-text` (Chemical & expired pharmaceuticals)

## 3. Typography Rules
- **Display Face (`--font-display`)**: `Outfit` (600, 700, 800) with `-0.02em` tracking on `h1`–`h3` and `overflow-wrap: break-word; min-width: 0`.
- **UI & Prose Face (`--font-ui`)**: `Plus Jakarta Sans` (400, 500, 600, 700), base `16px`, line-height `1.55`.
- **Technical / Telemetry**: `ui-monospace` with `font-variant-numeric: tabular-nums` reserved strictly for GPS coordinates, badge IDs, timestamps, and numeric metrics.

## 4. Layout & Craft Guardrails
- `overflow-x: clip` on both `html` and `body` (never `100vw`, never unintended horizontal scroll).
- Grid tracks with nested maps, tables, or long text must use `minmax(0, 1fr)`.
- **No `transition: all`**: animate only `transform`, `opacity`, `background-color`, `border-color`, `color`, and `box-shadow` with explicit durations (`150ms`–`220ms`).
- **Accessible Focus & Reduced Motion**: crisp 2px `:focus-visible` outline (`var(--civic-cobalt-accent)`) on all interactive controls; comprehensive `@media (prefers-reduced-motion: reduce)` overrides.
- **No Card-Inside-Card Bloat**: nested panels use inset muted fills (`--civic-surface-muted`) and 1px hairline borders instead of stacked shadows.
- **Theme Parity**: Avoid hardcoded light-only inline hex colors (`#64748b`, `#334155`, `white`) in HTML; route all surfaces and text through CSS variables so both Light and Dark modes stay high-contrast.

## 5. Responsive Breakpoints
- **Desktop Wide (`>= 1280px`)**: Container capped at `1320px` centered; 2-column split grids (`420px / 1fr`).
- **Tablet (`<= 1024px`)**: Split grids collapse cleanly to single-column stack; scrollable segmented admin tabs.
- **Mobile (`<= 768px`)**: Full-width buttons (`min-height: 40px`), single-column stat grids, compact navbar controls.
