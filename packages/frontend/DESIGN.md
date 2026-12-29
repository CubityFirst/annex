# Annex design system

How the Annex frontend is put together, and why. Two books set the tone:

- **The Design of Everyday Things** (Norman): the look of a thing should tell you what it does. Borders, corners and hover states are signals here, not decoration.
- **Don't Make Me Think** (Krug): the same thing looks the same everywhere, so nobody has to work it out twice.

Tokens are in `src/index.css`, the surface and focus utilities in `src/styles/surfaces.css`, and components in `src/components/ui/`. `src/design-system.test.ts` fails when a call site hand-rolls something listed here.

## Borders say what a thing is

| Border | Meaning | Use |
| --- | --- | --- |
| Hairline (`--border`) | Groups content. The box itself does nothing. | `panel`, `panel-list` |
| Outline (`--input`) | You can operate this. At least 3:1 on every surface. | inputs, selects, outline buttons |
| Dashed | An empty slot: nothing here yet, or add/drop here. | `EmptyState`, `panel-empty`, add tiles |
| Destructive | This can't be undone. | `DangerRow`, delete confirmations |

- One box, not a box in a box. Split a panel with hairlines instead of nesting another panel.
- A rule between two blocks is only for separating page sections. If the next block already has a border, use space.
- Red is only for actions that destroy something. Reporting, revoking a view or signing out isn't red just because it's serious.

## Corners say how to treat it

| Radius | What it is |
| --- | --- |
| `rounded-md` (6px) | A control: buttons, inputs, menu items, small tiles |
| `rounded-lg` (8px) | A container: panels, lists, menus, popovers, alerts, previews |
| `rounded-xl` (12px) | Something you open: cards, dialogs |
| `rounded-full` | Status pills, avatars, switches |

## Spacing

Everything is on a 4px scale. Each relationship has one value:

| Relationship | Value |
| --- | --- |
| Page title to its description | 4px |
| Page header to content | 32px (24px above a card grid on the dashboard) |
| Label to field, icon to label | 8px |
| Field to field, card to card, block to block in a section | 16px |
| Sub-section to sub-section | 24px |
| Page section to page section | 40px, and 40px either side of a section rule |

Padding belongs to the kind of box:

| Box | Padding |
| --- | --- |
| Row in a panel | `px-4 py-3` |
| Row in a dialog list | `px-3 py-2.5` |
| Card | 20px, 12px between its header and content |
| Dialog, sheet header | 24px sides |
| Menu | 4px, items `px-2 py-1.5` |
| Empty state | `px-6 py-10` |

Page gutters and widths come from `src/lib/pageContainer.ts`. Don't set a page `max-w-*` by hand.

## Typography

DM Sans, with DM Mono for code. People can swap the interface font, so use `--ui-font` and never name a family. Six sizes, each with one job:

| Size | Job |
| --- | --- |
| 28px semibold | Page title. `PageHeader`, or `PAGE_TITLE` where the layout is custom |
| 16px semibold | Section title, dialog title |
| 14px | Body text and every control |
| 13px | Description under a settings row |
| 12px | Meta: dates, counts, hints |
| 11px | `SectionLabel`, badges, keyboard hints |

- There's one uppercase label, `SectionLabel` (`SECTION_LABEL` for a part that brings its own element). Full-strength `text-muted-foreground`; fading it drops below readable contrast in light mode.
- Nothing goes below 11px.
- Exceptions: the price in the billing card, the wordmark on a public site, one-time-code digits, avatar initials, and the title field on phones. Document text has its own scale in the editor styles.

## Icons

Lucide, 2px stroke. 14px beside 12px text, 16px everywhere else, 20px in empty states and large tiles.

One meaning each:

| Icon | Means |
| --- | --- |
| Lock | Private |
| Globe | On the public web |
| Sliders | Site settings |
| Gear | Account, organisation or document settings |
| `Spinner` | Loading. Pass `aria-hidden` inside a labelled button or beside "Loading…" text, and `text-current` inside a filled button |

An icon on its own needs an `aria-label`, and a tooltip unless it's universal (close, search).

## Interaction

- **Press:** `focus-ring`, or `focus-ring-inset` inside a clipping parent. A solid 2px ring, about 5:1 on every surface.
- **Type or pick:** `focus-field`. Text fields show it on click too, so the outline goes solid and the halo stays soft.
- Anything focusable that uses neither still gets the same ring from the base layer.
- **A card that opens:** `<Card interactive>`, or `card-interactive`. The border firms up and the surface lifts.
- **A row that opens:** `row-interactive`.
- Only things that respond to a click get a hover state.
- Touch targets are at least 40px below `sm`. The button sizes already handle this.

## Components

| Need | Use |
| --- | --- |
| Top of a page | `PageHeader`. Actions drop below the title on phones. |
| Nothing to show | `EmptyState` (`size="compact"` inside a section with other content) |
| A site, org or file mark | `IconTile` (32px, or `lg` 40px in headers) |
| Label above a list or group | `SectionLabel` |
| Loading | `Spinner` |
| Bordered group | `panel`, `panel-list` |
| Controls over a canvas | `panel-float` |
| Settings row | `SettingsRow`, `DangerRow` |
| Grid of cards | `CARD_GRID` in an `@container` |

A dialog is always three siblings, which fixes its spacing at 20px and 24px:

```tsx
<DialogContent>
  <DialogHeader>…</DialogHeader>
  <form>
    <DialogBody>fields</DialogBody>
    <DialogFooter>Cancel, then the primary action</DialogFooter>
  </form>
</DialogContent>
```

## Colour

Neutral greys carry the interface. Colour is for state: emerald for live or published, amber for needs attention, destructive for irreversible, violet for AI. Tint the background and ring; don't fill. Use tokens (`bg-popover`, `text-muted-foreground`), never raw greys, so custom themes work.
