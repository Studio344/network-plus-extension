---
name: Network+ for DevTools
description: A precise, high-density network forensics workbench for Microsoft Edge DevTools.
colors:
  accent-light: '#096b9c'
  accent-ink-light: '#075980'
  accent-tint-light: 'rgba(9,105,154,0.12)'
  accent-dark: '#efbc79'
  accent-ink-dark: '#f3cc99'
  accent-tint-dark: 'rgba(239,188,121,0.13)'
  canvas-light: '#f3f6fa'
  surface-light: '#e9eff6'
  content-light: '#ffffff'
  ink-light: '#172a40'
  muted-light: '#52677d'
  border-light: '#d0dce8'
  control-border-light: '#748598'
  separator-light: '#6d8196'
  canvas-dark: '#121110'
  surface-dark: '#24211e'
  content-dark: '#1a1816'
  ink-dark: '#d8cdbf'
  muted-dark: '#a59889'
  border-dark: '#413a33'
  control-border-dark: '#8d8276'
  separator-dark: '#776b5e'
  success: '#059669'
  caution: '#d97706'
  error: '#dc2626'
  evidence-yellow: '#fbbf24'
  evidence-red: '#ef4444'
  evidence-green: '#22c55e'
  evidence-blue: '#3b82f6'
  evidence-purple: '#a855f7'
  evidence-orange: '#f97316'
typography:
  title:
    fontFamily: 'Segoe UI, system-ui, -apple-system, Roboto, sans-serif'
    fontSize: '14px'
    fontWeight: 800
    lineHeight: 1
    letterSpacing: '-0.3px'
  body:
    fontFamily: 'Segoe UI, system-ui, -apple-system, Roboto, sans-serif'
    fontSize: '13px'
    fontWeight: 400
  label:
    fontFamily: 'Segoe UI, system-ui, -apple-system, Roboto, sans-serif'
    fontSize: '11px'
    fontWeight: 700
    letterSpacing: '0.3px'
  mono:
    fontFamily: 'Cascadia Code, Consolas, Courier New, monospace'
    fontSize: '12px'
    fontWeight: 400
    lineHeight: 1.6
  caption:
    fontFamily: 'Segoe UI, system-ui, -apple-system, Roboto, sans-serif'
    fontSize: '10px'
    fontWeight: 600
  icon:
    fontFamily: 'Segoe UI Emoji, Segoe UI Symbol, sans-serif'
    fontSize: '16px'
    fontWeight: 400
  emptyStateIcon:
    fontFamily: 'Segoe UI Emoji, Segoe UI Symbol, sans-serif'
    fontSize: '32px'
    fontWeight: 400
rounded:
  xs: '3px'
  sm: '4px'
  md: '6px'
  lg: '8px'
  xl: '10px'
spacing:
  xs: '4px'
  sm: '8px'
  md: '12px'
  lg: '16px'
  xl: '24px'
components:
  toolbar-button:
    backgroundColor: '{colors.canvas-light}'
    textColor: '{colors.ink-light}'
    typography: '{typography.body}'
    rounded: '{rounded.lg}'
    padding: '5px 12px'
    height: '32px'
  toolbar-button-active:
    backgroundColor: '{colors.accent-tint-light}'
    textColor: '{colors.accent-ink-light}'
    typography: '{typography.body}'
    rounded: '{rounded.lg}'
    padding: '5px 12px'
    height: '32px'
  search-input:
    backgroundColor: '{colors.canvas-light}'
    textColor: '{colors.ink-light}'
    typography: '{typography.body}'
    rounded: '{rounded.md}'
    padding: '4px 8px'
  tab-active:
    backgroundColor: '{colors.accent-tint-light}'
    textColor: '{colors.accent-ink-light}'
    typography: '{typography.label}'
    rounded: '{rounded.xs}'
    padding: '5px 8px'
---

# Design System: Network+ for DevTools

## Overview

**Creative North Star: "The Network Forensics Workbench"**

Network+ is a precise instrument panel, not a destination page. It should feel like a trusted workbench where evidence is
captured, narrowed, inspected, and exported without visual ceremony. Dense information is welcome when hierarchy,
alignment, and state make the next action obvious.

The interface inherits familiar Edge DevTools patterns and strengthens them with clearer selection, filtering, and
inspection states. It rejects marketing-page composition, decorative novelty, and anything that slows a user who is
already diagnosing a live problem.

**Key Characteristics:**

- Restrained neutral surfaces with one signal accent
- Compact controls and stable, high-density geometry with a details-first reading order
- Explicit keyboard focus, selection, recording, and filtering states
- Monospaced evidence views inside a familiar system-sans workbench
- System, Dark, and Light behavior treated as one design contract

## Colors

Light uses cool neutral surfaces with a blue accent. Dark uses warm charcoal surfaces with amber for active controls, selection, and keyboard focus.

### Primary

- Focus uses `#096b9c` in Light and `#efbc79` in Dark.
- Pressed toggles can use a solid accent fill. Tinted backgrounds with matching text identify lower-emphasis states.
- The dark toolbar menu and live recording guide share the panel's charcoal and amber. Muted green identifies the saved-capture action.

### Secondary

- **Evidence Yellow** (`#fbbf24`): Keyword identity and timing evidence; never a standalone status.
- **Evidence Red** (`#ef4444`): Keyword identity and manual marking, distinct from semantic error text.
- **Evidence Green** (`#22c55e`): Keyword identity and timing evidence, distinct from semantic success text.
- **Evidence Blue** (`#3b82f6`): Keyword identity and DNS timing evidence.
- **Evidence Purple** (`#a855f7`): Keyword identity and TLS timing evidence.
- **Evidence Orange** (`#f97316`): Keyword identity and connection timing evidence.

### Neutral

- Use `canvas` for the panel background, `surface` for controls and tabs, and `content` for request and response content.
- Use `ink` for primary text and `muted` for supporting metadata.
- In Dark, request paths use warm stone, routine metadata uses a quieter neutral, and selected paths and chart headings use higher-emphasis ink. Timeline volume uses bronze so amber selection and HTTP errors are easier to find.
- Use `border` for table and panel dividers, `control-border` for control outlines, and `separator` for pane dividers.

### Tertiary

- **Success Green** (`#059669`): Successful status and duration evidence.
- **Caution Amber** (`#d97706`): Redirects, warnings, and medium-duration evidence.
- **Error Red** (`#dc2626`): Failed requests, destructive affordances, and recording emphasis.

Reserve accent colors for actions, focus, selection, and navigation.

**The Four-Theme Parity Rule.** Every new semantic color must be defined for light default, system dark, forced dark, and
forced light behavior before it ships.

## Typography

**Display Font:** Segoe UI with the system UI stack
**Body Font:** Segoe UI with the system UI stack
**Label/Mono Font:** Cascadia Code with Consolas and Courier New fallbacks

**Character:** One familiar sans-serif family keeps the tool native to Edge DevTools. Monospace is reserved for raw
headers, payloads, generated commands, and structured evidence.

### Hierarchy

- **Title** (800, 14px, 1): Product identity and compact panel titles.
- **Body** (400, 13px): Inspector content and explanatory text.
- **Label** (700, 11px, 0.3px tracking): Table headers, control labels, and status metadata.
- **Mono** (400, 12px, 1.6): Code, headers, raw traffic, and JSON structures.
- **Caption** (600 to 700, 10px): Count badges and glyphs only. Anything read as a sentence, a name or a time is 11px or larger.
- **Icon** (400, 16px / 32px empty state): Operational glyphs; never body copy.

**The Evidence Monospace Rule.** Use monospace only when character alignment or source fidelity helps diagnosis. Buttons,
navigation, and general labels remain system sans.

## Spacing

- **Scale:** 4, 8, 12, 16 and 24px. Inside dense rows and chips, 2px and 6px are allowed as half steps.
- **Gutter:** Every persistent bar, the request grid and the inspector start their content 8px from the edge, so one
  vertical line runs from the filters through the column headers to the status bar.
- **Dialogs:** 16px inset, 12px between groups and 32px buttons with 12px side padding, the same as the toolbar. Settings keeps its
  own tighter rhythm, which is measured to fit a bottom-docked panel.
- **Targets:** 24px is the floor for a pointer target. A checkbox or radio may be smaller when its label row is not.
- **Exceptions:** Request rows and key/value rows keep their 3px block padding, because rows on screen matter more than the
  scale. JSON indents follow the width of the disclosure marker.
- **Network+ Web:** The landing uses the same scale up to 48px, type at 12, 14, 16 and 20px plus the title, a 1000px column, and
  one width step at 600px. Below it the gutter is 16px and targets are 44px. The guide pages load the same stylesheet and
  take the panel's light and dark variables at build time, so they add no palette, size or spacing step of their own.

## Elevation

The workbench is flat by default. Borders and tonal surface changes define structure; shallow ambient shadows appear only
where a popup, menu, or toast must sit above live data.

### Shadow Vocabulary

- **Persistent Toolbar:** Flat Workbench Surface, separated by a single high-contrast rule rather than a gradient or shadow.
- **Transient Surface** (`0 4px 12px rgba(0,0,0,0.1)` light): Menus, filter panels, and short-lived overlays.
- **Dark Transient Surface** (`0 4px 12px rgba(0,0,0,0.4)` dark): Keeps overlays distinct on dark surfaces.

**The Flat-Until-Transient Rule.** Persistent panels use borders and tone. Shadows are reserved for controls that
temporarily overlap another work area.

## Components

Components are compact, explicit, and consistent. Familiar affordances disappear into the debugging task while state
changes remain unmistakable.

### Buttons

- **Shape:** Compact rounded rectangle (`6px`) with a `32px` minimum height in the toolbar.
- Primary buttons use the neutral canvas at rest. Filled accent colors identify active controls.
- Hover shifts the border and text to the accent color. Keyboard focus uses a visible `2px` outline.
- **Destructive:** Neutral at rest, Error Red only on hover, focus, or confirmed destructive state.
- **Disabled:** Reduced opacity with the pointer affordance removed.

### Inputs / Fields

- **Style:** One-pixel Control Boundary, canvas background, `6px` radius, compact `4px 8px` padding.
- Focus uses an accent border and a soft ring.
- **Error / Disabled:** Error text must be explicit; disabled state cannot rely on color alone.

### Navigation

- **Toolbar:** Left side owns capture and data actions; right side owns configuration and theme.
- Use single-line scrollable labels and accent text and an underline for the active tab.
- **Keyboard:** Arrow keys move within tablists; Home and End jump to boundaries; focus follows selection.

### Request Grid

- **Header:** Sticky, opaque, sentence-case medium-weight labels on the grid background with a one-pixel high-contrast rule; remains 29px tall.
- **Rows:** Compact ~25px cells with subtle zebra shading only, ellipsis for long values, unchanged semantic status text, and quietly colored unfilled method labels. Size and time figures align with tabular numerals.
- **Selection:** Background, focus, and ARIA state work together; color is never the only cue.
- **Empty capture focus:** When no requests have been captured, headers and column resizers leave sequential Tab order so the local sample action is reached directly; filtered-empty and populated grids keep their normal keyboard controls.

### Request Inspector

- **Details-first split:** The inspector takes approximately half of a wide panel and a little over half of the stacked panel, while the request grid remains scrollable. The inspector appears only once a request is selected; until then the grid takes the whole width, or the whole height of the stacked panel. It then opens beside the grid at its remembered width, or at 55% of the stacked panel, and a size the user drags is kept for the next time.
- **Request / Response:** Both keep their real collapsible sections and tabs. Key/value rows share one aligned key track, with sanitized row Copy controls reachable by hover and keyboard.
- **Timing:** A compact overview uses the same normalized HAR phases as the detailed Timing table. It appears only when phases were reported with a positive span, includes unaccounted duration, and labels a phase sum rather than presenting it as a reported total.
- **Response Body:** A localized preview heading accompanies the existing safe JSON/text/HTML/image/binary renderers and explicit loading, empty, or retrieval-error messages. No preview interprets absent bytes as successful content.

### Transient Surfaces

- **Menus and filters:** Workbench Surface, `8px` to `10px` radius, Structural Border, transient shadow.
- **Positioning:** Popups must escape clipped scrolling containers and remain reachable at narrow panel sizes.

## Do's and Don'ts

### Do:

- **Do** preserve compact `11px` to `13px` typography and `32px` toolbar controls.
- **Do** use the accent color for action, focus, selection, and navigation.
- **Do** keep sticky surfaces opaque and distinguish them with borders or inset shadows.
- **Do** verify every UI change in System, Dark, and Light themes at wide and approximately `600px` panel widths.
- **Do** pair semantic colors with labels, shape, icons, or ARIA state.
- **Do** pair every Evidence color with its visible `K1`-style keyword badge.
- **Do** honor `prefers-reduced-motion` for every transition that is not essential to understanding state.

### Don't:

- **Don't** use marketing-site heroes, low-density card grids, or excessive whitespace.
- **Don't** use decorative glassmorphism, gradient text, or motion without state meaning.
- **Don't** rely on color alone to communicate recording, selection, filtering, success, warning, or failure.
- **Don't** break Edge DevTools conventions merely to look distinctive or prioritize branding over data.
- **Don't** use colored side-stripe borders greater than `1px`; use an inset indicator, full outline, icon, or state label.
- **Don't** introduce display fonts, oversized type, or fluid heading scales into this product interface.
