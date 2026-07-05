# Manifold — UI Design Brief

**Version:** 1.0  
**Date:** 2026-07-01  
**Audience:** UI designers, AI design tools, mockup generators  
**Purpose:** Canonical visual and interaction reference for all Manifold screens and components

---

## 1. Product Summary & Design Mission

### What Is Manifold?

Manifold is a **self-hosted financial observability platform** — an operations control plane for personal finances, small teams, and households. It connects to bank accounts via Open Banking providers (TrueLayer, JSON import), normalizes data into a unified domain model, and enables users to observe, analyze, and alert on financial events.

The key philosophical distinction that must permeate every design decision:

> **Manifold monitors finances. It does not balance them.**

This is not a budgeting app. It is not Mint, YNAB, or a personal finance tracker with pie charts of spending categories. Think **Grafana or Datadog — but for money**. The product is for power users and technically-minded people who want full control and privacy over their financial data, hosted on their own infrastructure.

### Design Mission

Every screen must feel like an **operations dashboard**, not a consumer finance app. The visual language should communicate:

- **Precision** — numbers, statuses, and data states are always explicit and unambiguous
- **Calm authority** — the system is in control; alerts are surgical, not anxious
- **Observability** — the user is an operator monitoring a system, not a person managing a budget
- **Trust through transparency** — audit trails, sync status, connection health, and data provenance are first-class concerns
- **Security without ceremony** — encryption and per-user isolation are features, shown not hidden

### Target Users

- Developers and power users who self-host
- Small households managing shared finances with privacy requirements
- Technical individuals who distrust cloud-hosted finance tools
- Teams with multi-user RBAC needs (Superadmin, User, Viewer, delegated Admin)

### Positioning Language

Use this vocabulary consistently across UI copy, labels, and empty states:

| Use this | Not this |
|---|---|
| Connections | Banks / linked accounts |
| Alarms | Budget alerts / spending warnings |
| Sync | Import / refresh |
| Observability | Budgeting |
| Monitor | Track / manage |
| Financial health | Budget status |
| Control plane | Dashboard |
| Firing | Triggered / active |
| Provider | Bank / institution |

---

## 2. Brand & Visual Identity

### Tone

**Precise. Calm. Trustworthy. Technical-but-human.**

Manifold sits at the intersection of two worlds: fintech and DevOps tooling. The aesthetic borrows from observability platforms — dense information display, status indicators, log feeds, real-time sync states — while remaining approachable enough for non-engineers who run their own servers.

Avoid:
- Consumer fintech warmth (gradients, illustrative characters, pastel palettes)
- Enterprise sterility (pure blue-grey, aggressive whitespace, corporate stock imagery)
- Budgeting-app aesthetics (category color wheels, progress bars toward spending limits, green-for-good/red-for-bad emotion)

Aim for:
- The quiet confidence of a well-built developer tool
- Clean data density without feeling cramped
- A system that clearly knows what it is doing

### Voice in UI Copy

- Short, declarative sentences
- Status copy that describes the system state, not the user's emotion
- Never moralize about spending; describe what happened
- Numbers are never "good" or "bad" — they are values in a system

Examples:
- "3 alarms firing" not "Warning: budget exceeded"
- "Last synced 4 minutes ago" not "Your accounts are up to date!"
- "Connection requires re-authorization" not "Oops! Your bank needs attention"
- "No transactions in this range" not "Nothing to see here yet"

---

## 3. Color System

### Philosophy

The palette is built on two axes:
1. **Muted teal** (`hue ≈ 186`) — the brand and system color. Signals interactivity, the primary data series, system health, and active state. Used sparingly so it carries meaning.
2. **Pure grayscale neutrals** (chroma = 0) — carry the entire UI. All surfaces, text, borders, and secondary chrome are neutral.

Teal is the pulse of the system. Neutrals are the body.

**Destructive red** is reserved strictly for errors, firing alarms, and negative/critical states. It must not appear in decorative contexts.

### Full Palette — Light Mode (`:root`)

```css
/* Surfaces */
--background:          oklch(1 0 0);          /* Pure white page */
--card:                oklch(1 0 0);          /* Card surface = page surface */
--popover:             oklch(1 0 0);          /* Dropdown/popover surface */
--sidebar:             oklch(0.985 0 0);      /* Sidebar: near-white, faintly distinct */

/* Foreground / Text */
--foreground:          oklch(0.145 0 0);      /* Primary text — near black */
--card-foreground:     oklch(0.145 0 0);
--popover-foreground:  oklch(0.145 0 0);
--sidebar-foreground:  oklch(0.145 0 0);
--muted-foreground:    oklch(0.556 0 0);      /* Secondary/meta text */

/* Brand / Interactive — Teal */
--primary:             oklch(0.511 0.086 186.4);   /* Brand teal: buttons, links, active states */
--primary-foreground:  oklch(0.985 0 0);            /* Text on teal — near white */
--ring:                oklch(0.511 0.086 186.4);    /* Focus ring */
--sidebar-primary:     oklch(0.511 0.086 186.4);
--sidebar-primary-foreground: oklch(0.985 0 0);

/* Secondary / Neutral Interactive */
--secondary:           oklch(0.97 0 0);       /* Subtle backgrounds */
--secondary-foreground: oklch(0.205 0 0);
--muted:               oklch(0.97 0 0);       /* Muted chip/tag backgrounds */
--accent:              oklch(0.97 0 0);       /* Hover states */
--accent-foreground:   oklch(0.205 0 0);
--sidebar-accent:      oklch(0.97 0 0);
--sidebar-accent-foreground: oklch(0.205 0 0);

/* Borders & Inputs */
--border:              oklch(0.922 0 0);
--input:               oklch(0.922 0 0);
--sidebar-border:      oklch(0.922 0 0);

/* Destructive */
--destructive:         oklch(0.577 0.245 27.325);  /* Error / firing alarm / delete */

/* Chart Series (in order) */
--chart-1:             oklch(0.511 0.086 186.4);   /* Primary: teal */
--chart-2:             oklch(0.627 0.08 186.4);    /* Lighter teal */
--chart-3:             oklch(0.439 0 0);            /* Mid-grey */
--chart-4:             oklch(0.371 0 0);            /* Dark-mid grey */
--chart-5:             oklch(0.269 0 0);            /* Deep grey */
```

### Full Palette — Dark Mode (`.dark`)

```css
/* Surfaces */
--background:          oklch(0.145 0 0);      /* Deep near-black */
--card:                oklch(0.205 0 0);      /* Card: one step lighter than bg */
--popover:             oklch(0.205 0 0);
--sidebar:             oklch(0.205 0 0);      /* Sidebar same as card */

/* Foreground / Text */
--foreground:          oklch(0.985 0 0);      /* Near-white text */
--card-foreground:     oklch(0.985 0 0);
--popover-foreground:  oklch(0.985 0 0);
--sidebar-foreground:  oklch(0.985 0 0);
--muted-foreground:    oklch(0.708 0 0);      /* Secondary text: mid-light grey */

/* Brand / Interactive — Teal (lighter in dark mode) */
--primary:             oklch(0.72 0.1 186.4);      /* Brighter teal for dark bg contrast */
--primary-foreground:  oklch(0.145 0 0);            /* Dark text on bright teal */
--ring:                oklch(0.72 0.1 186.4);
--sidebar-primary:     oklch(0.72 0.1 186.4);
--sidebar-primary-foreground: oklch(0.145 0 0);

/* Secondary / Neutral Interactive */
--secondary:           oklch(0.269 0 0);      /* Subtle dark surface */
--secondary-foreground: oklch(0.985 0 0);
--muted:               oklch(0.269 0 0);
--accent:              oklch(0.269 0 0);
--accent-foreground:   oklch(0.985 0 0);
--sidebar-accent:      oklch(0.269 0 0);
--sidebar-accent-foreground: oklch(0.985 0 0);

/* Borders & Inputs */
--border:              oklch(1 0 0 / 10%);    /* White at 10% opacity */
--input:               oklch(1 0 0 / 15%);    /* White at 15% opacity */
--sidebar-border:      oklch(1 0 0 / 10%);

/* Destructive */
--destructive:         oklch(0.704 0.191 22.216);  /* Brighter red for dark mode */

/* Chart Series (in order) */
--chart-1:             oklch(0.72 0.1 186.4);      /* Primary: bright teal */
--chart-2:             oklch(0.627 0.08 186.4);    /* Softer teal */
--chart-3:             oklch(0.439 0 0);            /* Mid-grey */
--chart-4:             oklch(0.371 0 0);            /* Dark-mid grey */
--chart-5:             oklch(0.269 0 0);            /* Near-bg grey */
```

### Color Usage Guide

| Context | Color Token | Notes |
|---|---|---|
| Primary buttons | `--primary` | CTAs, save, connect, create alarm |
| Active nav link | `--sidebar-primary` | Left sidebar active state |
| Focus rings | `--ring` | All keyboard focus indicators |
| Charts — series 1 | `--chart-1` | Always teal; primary balance/trend line |
| Charts — series 2 | `--chart-2` | Secondary series; lighter teal |
| Charts — series 3-5 | `--chart-3/4/5` | Additional series; grayscale steps |
| Positive amounts | `--primary` | Incoming credits, deposits |
| Negative amounts | `--destructive` | Debits, withdrawals, outflows |
| Firing alarms | `--destructive` | FIRING badge, alarm state |
| Errors | `--destructive` | Form errors, failed sync, connection error |
| Delete actions | `--destructive` | Destructive confirm dialogs |
| Muted/meta text | `--muted-foreground` | Timestamps, secondary labels, counts |
| Page chrome | `--background` + `--border` | Surfaces, dividers |
| Cards | `--card` | All card containers |
| Hover states | `--accent` | Row hover, nav hover |

**Critical rule:** Do not introduce any hue other than teal (hue ≈ 186) as a brand or semantic color. Do not use green for "good" or any other hue for status decoration. The only non-neutral hue allowed is teal (primary) and the destructive red for errors/alarms. All status differentiation beyond teal/red must use grayscale variants.

---

## 4. Typography

### Font Family

**Geist Variable** — loaded via `@fontsource-variable/geist`. Applied as both body sans and heading font. There is no separate heading face; weight and size carry the hierarchy.

```
font-family: 'Geist Variable', ui-sans-serif, system-ui, sans-serif;
```

### Type Scale & Hierarchy

Use Tailwind's default type scale. The following hierarchy applies across screens:

| Role | Size | Weight | Notes |
|---|---|---|---|
| Page title | `text-2xl` (24px) | `font-semibold` (600) | Section/screen heading |
| Section heading | `text-xl` (20px) | `font-semibold` | Card titles, major sections |
| Subsection / card label | `text-sm` (14px) | `font-medium` (500) | Card sub-labels, column headers |
| Body / prose | `text-sm` (14px) | `font-normal` (400) | Default content |
| Meta / secondary | `text-xs` (12px) | `font-normal` | Timestamps, helper text, captions |
| Data / numeric | `text-sm`–`text-2xl` | `font-mono` or `font-semibold` | Financial amounts |
| Table headers | `text-xs` (12px) | `font-medium` uppercase | Column labels |
| Badge / tag | `text-xs` (12px) | `font-medium` | Status badges |

### Financial Numbers

**Always use tabular figures for financial amounts.** This ensures columns of numbers align correctly. Apply `font-variant-numeric: tabular-nums` (Tailwind: `tabular-nums`) to all amount cells, balance displays, and currency values.

- Large summary figures (e.g., total balance): `text-2xl font-semibold tabular-nums`
- Table amount cells: `text-sm font-mono tabular-nums text-right`
- Small contextual amounts: `text-sm tabular-nums`

Currency symbols sit immediately before the amount with no space. Always show two decimal places for display amounts. Use locale-aware formatting for thousands separators.

### Line Length & Density

Manifold favors **data density**. Do not over-space. Tables and feeds should show as many rows as fit comfortably. Use `text-sm` as the baseline. Reserve generous whitespace for empty states and landing moments — not routine data views.

---

## 5. Shape, Spacing & Elevation

### Border Radius Scale

Base radius: `--radius: 0.75rem`. The full scale:

| Token | Value | Use |
|---|---|---|
| `radius-sm` | `0.45rem` | Small chips, badges, tight inputs |
| `radius-md` | `0.6rem` | Input fields, small buttons |
| `radius-lg` | `0.75rem` | Default cards, standard buttons |
| `radius-xl` | `1.05rem` | Large cards, modals |
| `radius-2xl` | `1.35rem` | Prominent feature cards |
| `radius-3xl` | `1.65rem` | Decorative/hero containers |
| `radius-4xl` | `1.95rem` | Pill-like containers |

The overall feeling is **rounded and modern** — avoid sharp corners. Cards should feel like physical objects with substance, not flat rectangles. Standard cards use `radius-lg` (0.75rem).

### Spacing Rhythm

Use Tailwind's default spacing scale (4px base unit). Common patterns:

- Card padding: `p-6` (24px)
- Section gaps: `gap-4` to `gap-6`
- Table cell padding: `px-4 py-3`
- Sidebar item padding: `px-3 py-2`
- Form field gaps: `space-y-4`
- Content area top padding: `p-6`

### Elevation

No custom shadow tokens. Use shadcn/ui's default shadow utilities:

- Cards: `shadow-sm` or no shadow on light, subtle border on dark
- Dropdowns/popovers: `shadow-lg`
- Modals/dialogs: `shadow-xl`
- Sidebar: no shadow; relies on background color differentiation

In dark mode, elevation is conveyed through **lightness steps** (card is lighter than background, not via shadow). Do not add colored glows or tinted shadows.

---

## 6. Layout & App Shell

### Overall Structure

```
┌──────────────────────────────────────────────────┐
│  Sidebar (64px collapsed / 256px expanded)       │
├─────────────┬────────────────────────────────────┤
│             │  Top Bar (breadcrumbs + user menu) │
│   Sidebar   ├────────────────────────────────────┤
│             │                                    │
│             │    Main Content Area               │
│             │    max-w-7xl  p-6                  │
│             │                                    │
└─────────────┴────────────────────────────────────┘
```

### Sidebar

- **Collapsed state:** 64px wide, icon-only navigation with tooltips on hover
- **Expanded state:** 256px wide, icon + label for each nav item
- **Persistence:** User-controlled collapse state persisted in local storage
- **Top of sidebar:** Manifold logo (teal mark) + collapse/expand toggle button
- **Nav items:** Lucide icons + labels, role-filtered (some items hidden based on RBAC role)
- **Active item:** `--sidebar-primary` background tint, `--sidebar-primary` teal text/icon
- **Hover item:** `--sidebar-accent` background
- **Bottom of sidebar:** Settings link, user avatar / role indicator
- **Background:** `--sidebar` token (near-white in light, same as card in dark)
- **Border:** Right border using `--sidebar-border`

### Top Bar

- Height: ~56–64px
- Left: Dynamic breadcrumb trail reflecting current route (e.g., "Accounts / HSBC Current")
- Right: User dropdown (name + role badge), logout, session indicator (idle timeout warning when approaching limit)
- Background: `--background` (blends with page, subtle bottom border)

### Breadcrumbs

- Separator: `/` in `--muted-foreground`
- Parent segments: linked, `--muted-foreground` color
- Current segment: `--foreground`, not linked

### Main Content

- `flex-grow` filling available space right of sidebar
- `max-w-7xl` with `mx-auto` for centering on wide displays
- `p-6` padding all around
- Starts below top bar

### Toast Notifications

- Sonner toasts appear **top-right**
- Default: neutral / informational
- Success: teal accent
- Error: destructive red
- Keep copy brief and factual ("Sync completed — 47 new transactions")

### Session Idle Warning

- Modal dialog appears when session approaches idle timeout threshold
- Two actions: "Continue session" (primary, teal) and "Log out" (ghost/secondary)
- Countdown timer shown in dialog body

---

## 7. Component Inventory & Conventions

### Cards

Primary container for all content groups. Conventions:
- `--card` background, `rounded-lg`, `border` using `--border`
- Internal padding: `p-6`
- Card header: title (`text-sm font-medium`) + optional subtitle (`text-xs text-muted-foreground`) + optional trailing action (button or icon)
- Cards do not nest cards

### Data Tables

Built on TanStack Table. Conventions:
- Full-width within content area
- Column headers: `text-xs font-medium uppercase tracking-wide text-muted-foreground`
- Row hover: `--accent` background
- Linked cell values (e.g., account names, alarm names): teal link color with underline on hover
- Amount cells: right-aligned, `font-mono tabular-nums`, positive = teal (`--primary`), negative = destructive red (`--destructive`)
- Column visibility toggle (eye icon) in table toolbar
- Sort indicators: small Lucide chevron in header, active column highlighted
- Pagination or infinite scroll depending on context

### Status Badges

Used throughout for connection status, alarm state, sync health, transaction status. Design conventions:
- Small pill shape: `rounded-full px-2 py-0.5 text-xs font-medium`
- Do not use arbitrary hue colors — map all states to the allowed palette

| Status | Visual Treatment |
|---|---|
| OK / Active / Synced | Teal (`--primary`) background at low opacity, teal text |
| PENDING / Syncing | Muted background (`--muted`), muted-foreground text |
| FIRING / Error / Failed | Destructive red background at low opacity, destructive text |
| RESOLVED / Inactive | Neutral muted, lighter text |
| MUTED (alarm) | Muted background, strikethrough or italic label |
| CONNECTED | Teal accent |
| DISCONNECTED | Destructive accent |
| REAUTH\_REQUIRED | Destructive accent |

### Charts (Recharts)

- Always use CSS variable tokens, not hardcoded hex values
- Area charts: `--chart-1` (teal) as primary fill, low opacity fill below line
- Grid lines: `--border` color, dashed
- Tooltip: styled as card (`--card` bg, `--border` border, `--card-foreground` text)
- Axes labels: `--muted-foreground`, `text-xs`
- Multiple series: chart-1 → chart-2 → chart-3 → chart-4 → chart-5 in order
- No decorative gradients; gradient fill under area charts is acceptable as subtle depth cue

### Dialogs & Modals

- `shadcn/ui Dialog` component; `rounded-xl` or `rounded-2xl`
- Header: title + optional subtitle
- Footer: action buttons right-aligned (destructive action left-aligned if present)
- Destructive confirm dialogs: primary button styled with `--destructive`
- Overlay: dark scrim, content centered

### Forms

- Labels above inputs, `text-sm font-medium`
- Helper text below: `text-xs text-muted-foreground`
- Error messages below: `text-xs text-destructive`
- Input focus: `--ring` teal focus ring
- Required field indicator: small asterisk in destructive color
- Field group spacing: `space-y-4`

### Empty States

- Dashed border container, centered content
- Lucide icon (large, `text-muted-foreground`)
- Heading: `text-sm font-medium`
- Body: `text-xs text-muted-foreground`
- Optional CTA button (teal primary) for first-time setup states
- Examples: "No alarms configured yet", "No connections found — add your first provider"

### Loading States

- **Skeleton pulse** for all data-loading states: `animate-pulse` on `bg-muted` rounded placeholder blocks
- Show skeleton structure that mirrors the real content shape (e.g., skeleton table rows, skeleton cards)
- Never show empty states while loading; always skeleton first
- Inline spinner (Lucide `Loader2` with `animate-spin`) for button loading states and small inline operations

### Alarm Rule Builder

- `react-querybuilder` component styled to match app theme
- AND/OR/NOT condition groups displayed as nested indented blocks
- Rule rows: field selector + operator selector + value input
- Add rule / add group buttons: ghost/secondary style
- Remove buttons: small icon-only, destructive red on hover

---

## 8. Iconography & Data Visualization

### Icons

**Lucide icons** are the sole icon library. Do not mix in other icon sets.

Guidelines:
- Default stroke width: 1.5px (Lucide default)
- Default size: 16px (`size-4`) for nav and inline; 20px (`size-5`) for card headers; 24px (`size-6`) for empty states and feature moments
- Color: inherit from parent text color or set explicitly to `text-muted-foreground` for decorative/secondary icons
- Teal icons: use only for active states, interactive signals, or brand moments

Common icon assignments:

| Screen / Element | Suggested Lucide Icon |
|---|---|
| Dashboard / Overview | `LayoutDashboard` |
| Accounts | `Landmark` or `CreditCard` |
| Transactions | `ArrowLeftRight` |
| Connections / Providers | `Plug` or `Link` |
| Alarms | `Bell` or `BellRing` |
| Notifiers | `Send` or `Megaphone` |
| Cards | `CreditCard` |
| Direct Debits | `CalendarClock` |
| Standing Orders | `Repeat` |
| Settings | `Settings` or `SlidersHorizontal` |
| Users | `Users` |
| Sync | `RefreshCw` |
| Firing alarm | `BellRing` (destructive color) |
| Muted alarm | `BellOff` |
| Sort | `ChevronsUpDown` |
| External link | `ExternalLink` |
| Collapse sidebar | `PanelLeftClose` / `PanelLeftOpen` |

### Financial Number Formatting

- Always two decimal places: `£1,234.56` not `£1,234.6` or `£1,235`
- Thousands separator: locale-appropriate (comma in en-GB/en-US)
- Currency symbol immediately preceding amount, no space
- Multi-currency: show original currency amount + optionally a converted amount in muted text
- Positive amounts: prefix with `+` in transaction contexts; teal color
- Negative amounts: prefix with `−` (minus sign U+2212, not hyphen); destructive red

### Chart Design Details

- Balance history area charts: single teal series, subtle fill opacity (~0.15), solid 2px stroke
- Axis ticks: 4–6 ticks on x-axis, 4 on y-axis; label in `text-xs text-muted-foreground`
- Y-axis: currency formatted, auto-scaled with reasonable max headroom
- X-axis: date labels, abbreviated (e.g., "Jan 15", "Feb", etc.)
- Recharts `ResponsiveContainer` wrapping all charts; do not set fixed heights where avoidable
- No 3D, no pie/donut charts, no sparklines as primary visualization

---

## 9. Screen-by-Screen Design Notes

### Overview / Dashboard (`/`)

**Purpose:** At-a-glance system health view. Operator's morning briefing.

**Layout:** 4 summary cards in a top row, then a two-column layout (wide feed left, narrow widget right) or a full-width section stack on smaller viewports.

**Key elements:**
- **Summary cards (top row):**
  - Total balance (sum of all accounts) — large number, teal, tabular-nums
  - Active alarms count — destructive red if >0, muted if 0
  - Sync status — badge + "last synced X minutes ago"
  - Recent activity count (transactions in last 24h)
- **Recent Transactions feed:** Compact table or feed list — merchant/description, account, amount (colored), date. Linked to `/transactions`
- **Upcoming Debits widget:** Predicted recurring debits with confidence badges and due dates. Shows "next 7 days" or configurable window.
- Empty state: if no connections, full-width prompt to add first provider

### Accounts (`/accounts`)

**Purpose:** Inventory and management of all known accounts across providers.

**Layout:** Full-width content area. Optional merge-suggestions bar at top when merge candidates detected.

**Key elements:**
- **Merge-suggestions bar:** dismissible, yellow/neutral-accented notice ("2 accounts may be duplicates — Review"), links to merge flow
- **Account list:** Table or card-grid view. Columns/fields: account name, provider, type, currency, current balance, last sync time, status badge
- **Merge/unmerge UI:** Multi-select accounts, "Merge selected" action, confirm dialog explaining what merge means
- Balance shown in teal, with currency code
- Accounts with sync errors show destructive status badge
- Each row/card links to account detail

**Account Detail (`/accounts/$id`):**
- Header: account name, provider badge, account type, current balance (large, teal)
- Balance history area chart (full width, teal series, last 30/90/365 days range selector)
- Transaction list for this account (same table as main transactions screen but filtered)
- Connection status + last sync time

### Transactions (`/transactions`)

**Purpose:** Complete transaction feed — searchable, filterable, sortable.

**Layout:** Filter toolbar above full-width TanStack Table.

**Key elements:**
- **Filter toolbar:** Date range picker, currency multi-select, status filter, free-text search (description/merchant)
- **Table columns:** Date, Description/Merchant, Account, Category (if available), Currency, Amount
- Amount column: right-aligned, `font-mono tabular-nums`, positive = teal, negative = destructive
- Row click: expandable detail row or slide-over panel with full transaction metadata, confidence indicators, raw provider data
- Status badges on transactions (e.g., PENDING, SETTLED)
- Pagination controls at bottom

### Connections (`/connections`)

**Purpose:** Manage provider connections, view sync state, initiate OAuth flows.

**Layout:** Card-per-connection layout or table. "Add Connection" CTA prominent.

**Key elements:**
- Each connection card: provider name + logo placeholder, connected accounts count, last sync time, sync status badge (CONNECTED/REAUTH\_REQUIRED/ERROR)
- "Sync Now" button per connection (with loading state — spinning icon while syncing)
- Connection status badge prominently displayed
- **Sync run log:** expandable section per connection showing recent sync runs with timestamps, records fetched, and any errors
- REAUTH\_REQUIRED state: destructive badge + "Re-authorize" primary CTA

**Connect Flow (OAuth):**
- Step-by-step: select provider → OAuth redirect → callback confirmation screen
- Clear messaging about what data will be accessed and that it remains on their server

**Connection Detail:**
- Consent details, authorized scopes, connected accounts list
- Disconnect/remove action (with destructive confirm dialog)

### Alarms (`/alarms`)

**Purpose:** View, manage, and respond to financial monitoring rules.

**Layout:** Table or card list of alarms with filter/sort. "New Alarm" CTA.

**Key elements:**
- Alarm list: Name, Rule summary, State badge (OK/PENDING/FIRING/RESOLVED/MUTED), Last triggered, Actions
- State badges prominently styled — FIRING in destructive red, OK in teal, MUTED in grey
- Mute toggle per alarm (quick action without entering detail)
- FIRING alarms sorted/pinned to top
- Empty state: "No alarms yet — create your first rule to start monitoring"

**Alarm Detail:**
- Full rule display (condition tree summary)
- State badge (large, prominent)
- Firing history timeline (most recent at top): timestamp, state transition, value that triggered
- Mute/unmute, edit, delete actions

**Create Alarm (`/alarms/new`):**
- Named form with two sections: metadata (name, description) and rule builder
- **Rule builder:** `react-querybuilder` with AND/OR/NOT groups, fields from domain model (account balance, transaction amount, transaction description, transaction date, etc.), operators (equals, greater than, contains, etc.), value inputs
- Preview pane or "Test rule" capability if available
- Save button (primary, teal)

### Notifiers (`/notifiers`)

**Purpose:** Configure delivery channels for alarm notifications.

**Layout:** Card-per-channel or table. "Add Notifier" CTA.

**Key elements:**
- Channel cards: type icon (email envelope, Slack bolt, Telegram plane, webhook chain), channel name, enabled toggle, test button
- Notifier types: Email, Slack webhook, Telegram bot, Generic webhook
- Config forms per type: relevant fields (email address, webhook URL, token, etc.)
- "Send test notification" action with success/fail feedback via toast

### Cards (`/cards`)

**Purpose:** View payment cards linked to accounts.

**Layout:** Card grid or table.

**Key elements:**
- Card name/number (masked), linked account, card type, status
- Recent transactions per card (inline or linked)

### Direct Debits (`/direct-debits`)

**Purpose:** View recurring direct debit patterns detected from transaction history.

**Layout:** Table with prediction metadata.

**Key elements:**
- Merchant name, linked account, typical amount, frequency, next predicted date
- **Confidence/prediction badges:** "High confidence", "Estimated", "Variable amount" — using muted secondary styling, not teal or red (not errors, just metadata)
- Upcoming in next N days highlighted with proximity indicator

### Standing Orders (`/standing-orders`)

**Purpose:** View regular outgoing standing orders.

**Layout:** Similar to direct debits.

**Key elements:**
- Reference, amount, destination, frequency, next due date
- Amount shown in destructive color (outflow)

### Settings

**Users (superadmin only):**
- User table: name, email, role badge, status, actions (edit role, deactivate, delete)
- Invite user flow: email + role selection
- Role badges: Superadmin (teal, prominent), Admin (neutral, strong), User (neutral), Viewer (neutral, muted)

**Email Config:**
- SMTP settings form
- Test connection button

**Security Policy:**
- Session timeout, password policy configuration
- Per-user encryption status indicators

**Sessions:**
- Active session list: device/browser info, last active, location
- "Revoke" action per session (destructive confirm)

**Access / Delegation:**
- Delegated admin assignment
- Per-user account visibility configuration

---

## 10. Interaction & State Patterns

### Loading States

1. Initial page load: full skeleton layout matching page structure
2. Data refetch (background): subtle loading indicator in top bar or component header; do not re-skeleton entire page
3. Button in progress: replace label with `Loader2` spinning icon, disable button, maintain width

### Empty States

Always explain WHY empty and offer a next action where applicable:
- "No transactions found for this filter" + [Clear filters] button
- "No alarms configured" + [Create alarm] button
- "No connections yet" + [Add connection] button

### Error States

- Inline form errors: `text-xs text-destructive` below the relevant field
- Page-level data errors: error card with destructive border and icon, message, and retry button
- Connection errors: clear error message, reconnect CTA
- Toast for transient errors: "Failed to sync — will retry in 5 minutes"

### Alarm State Color Semantics

| State | Badge Color | Description |
|---|---|---|
| OK | Teal (muted) | Rule evaluated, no condition met |
| PENDING | Neutral muted | Rule created but not yet evaluated |
| FIRING | Destructive red | Condition met, notification sent |
| RESOLVED | Neutral, lighter | Was FIRING, now condition no longer met |
| MUTED | Grey, italic/strikethrough | Silenced by user; still evaluates but does not notify |

### Positive vs. Negative Amounts

This is not a moral judgment — it is a system convention:

- **Incoming credit / deposit / positive balance change:** `--primary` (teal)
- **Outgoing debit / withdrawal / negative:** `--destructive` (red)
- **Zero / neutral:** `--foreground` (default text)

The teal-for-positive convention aligns with the brand primary, not a "green = good" cliche. Do not use green.

### Dark Mode

The app respects OS-level dark mode preference (no manual toggle in UI). Themes switch via `.dark` class on `<html>`.

Dark mode design considerations:
- Elevation expressed through lightness: `--background` (darkest) → `--card` (mid) → `--popover` (same as card)
- Teal primary shifts lighter in dark mode to maintain contrast on dark surfaces
- Borders use white at 10% opacity — subtle but present
- Do not add glow effects, neon tints, or colored shadows in dark mode
- Chart fills remain the same series tokens; they appear appropriately on dark canvas

### Sync Status Indicators

Sync status appears in multiple contexts (connection cards, dashboard summary card, account detail header). Design conventions:
- "Syncing…" — spinner icon + text, neutral muted
- "Synced X minutes ago" — neutral muted text, no icon or clock icon
- "Sync failed" — destructive icon + text, with retry action

---

## 11. Accessibility & Content Tone

### Contrast Requirements

- All text must meet WCAG AA (4.5:1 for body, 3:1 for large text/UI)
- Teal primary (`oklch(0.511 0.086 186.4)`) on white meets AA for large text; verify for small body text
- In dark mode, teal primary shifts to `oklch(0.72 0.1 186.4)` which provides higher contrast on dark backgrounds
- Focus rings (`--ring` teal) must be clearly visible; do not suppress focus outlines
- Status badge text must maintain contrast against its background — use oklch adjustments as needed rather than introducing new hues

### Semantic HTML

- Use `<table>` elements for data tables (not CSS grid simulations)
- Form fields must have associated `<label>` elements
- Dialogs use proper ARIA roles (`role="dialog"`, `aria-labelledby`, `aria-describedby`)
- Status badges should include screen-reader text if relying solely on color for meaning

### Keyboard Navigation

- All interactive elements reachable via Tab
- Sidebar collapse toggle keyboard accessible
- Table sorting keyboard accessible via column headers
- Modal/dialog focus trapped while open; focus returned to trigger on close
- Alarm rule builder (react-querybuilder) must be keyboard navigable

### Terminology & Content Standards

| Concept | Correct Term | Never Use |
|---|---|---|
| Bank data provider | Connection / Provider | Bank integration, linked bank |
| Monitoring rule | Alarm | Budget, spending limit, alert rule |
| Rule fires | FIRING | Triggered, breached, exceeded |
| Account aggregation | Accounts | Imported accounts, scraped data |
| Data normalization | (avoid surfacing) | — |
| Sync operation | Sync | Import, update, refresh (inconsistently) |
| Financial data view | Observability / overview | Budget overview, spending summary |
| Recurring payments | Direct Debits / Standing Orders | Bills, recurring expenses |

### Tone in Empty States & Errors

- Neutral, factual, non-emotional
- Never imply the user did something wrong in a data-state context
- Never congratulate the user for having money or good balances
- Do not use exclamation points in system messages

---

## 12. Do / Don't List

### DO

- **DO** use the exact oklch color palette specified above — both light and dark — without substitution or approximation
- **DO** treat teal as the singular brand hue; use it sparingly so it carries signal weight
- **DO** apply `tabular-nums` and `font-mono` to all financial amounts displayed in tables or comparison contexts
- **DO** show system status everywhere: sync times, connection health, alarm states, session expiry
- **DO** use Lucide icons exclusively
- **DO** express dark mode elevation through lightness steps on the neutral scale, not shadows or glows
- **DO** use skeleton loaders that match the shape of real content
- **DO** design for data density — users want to see more, not less
- **DO** use the Geist Variable font for all text including headings
- **DO** write copy that describes system state, not user emotion
- **DO** position the product visually as a DevOps-style observability tool (Grafana energy, not Mint energy)
- **DO** use dashed borders for empty state containers
- **DO** use `--destructive` for negative amounts, errors, and FIRING alarm states — and only for those

### DON'T

- **DON'T** introduce any new hues beyond teal and the destructive red — not green, not blue, not purple, not amber
- **DON'T** use green for "good" or "positive" — use teal (the brand primary)
- **DON'T** introduce a "budgeting" visual vocabulary: no spending category wheels, no progress bars toward limits, no monthly budget summaries
- **DON'T** use illustrations, abstract shapes, or decorative gradients in the main UI — this is a tool, not a marketing page
- **DON'T** add shadows or glows with color tints in dark mode
- **DON'T** use rounded corners below 0.45rem — this is a soft, modern UI
- **DON'T** mix icon libraries — Lucide only
- **DON'T** write celebratory or emotional UI copy ("Great job! You're saving!")
- **DON'T** use fixed heights for charts — always use `ResponsiveContainer`
- **DON'T** show empty states while data is loading — show skeletons instead
- **DON'T** use color alone to convey status — always pair with text label or icon
- **DON'T** use pie or donut charts — Manifold is a time-series / feed-based product
- **DON'T** suppress focus outlines or rings
- **DON'T** nest cards inside cards
- **DON'T** use `green` or `emerald` Tailwind color classes for positive financial indicators — use `text-primary` (teal)

---

*End of Design Brief — Manifold v1.0*
