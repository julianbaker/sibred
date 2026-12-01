# Web app patterns for family pages

Every family page in the web app is built from these few pieces, so the pages read as one product and a later
restyle changes styles, not layouts. Examples are Tailwind classes as used today; the names are what matter.

| Pattern | Use it for | Today |
|---|---|---|
| **Page** | every family page | `UserPageLayout` with a plain title; content in one column, `mx-auto max-w-2xl px-4 pt-6 pb-16 flex flex-col gap-8` (People uses `max-w-5xl` for its grid). Left-aligned: nothing is centred. |
| **Section heading** | a part of a page | `<Heading size="small">`, with at most one quiet action at its right (`See All`). |
| **Grouped list** | people, relatives, members, links to other pages | a small grey label above (`text-xs uppercase tracking-wide text-gray-500 px-4`), then `ul.overflow-hidden.rounded-2xl.bg-gray-100` with rows `min-h-14`, a hairline between rows, a chevron when the row opens something. A row is the whole link. |
| **Face** | a person anywhere | `FamilyFace` (their picture, or their initial); 40 px in rows, 96 px in grids, 112 px in a page header. Always pass `version` so a changed picture shows. |
| **Face grid** | many people at once | `FamilyPeopleGrid`: three across on a phone, more as the page widens, filling from the left; each name centered under its face as in the mobile app; name, then one or two quiet lines. |
| **Page link row** | a page below this one (Unidentified, Hidden) | `FamilyPageLink`. |
| **Actions** | what you can do to the thing on the page | one row: the main action as a filled round button, one or two outline buttons, then **More** (`ContextMenuButton`) for everything else. Never more than one row on a phone. |
| **Folded-away job** | rare or admin-only tools | `details.rounded-2xl.bg-gray-100.px-4.py-3.5` with a plain `summary`. |
| **Form** | editing | `Field` + `Input`/`Select`/`Textarea` from `@immich/ui`, one field per line on a phone, a filled round submit button and a ghost Cancel. Help text says what to type, never syntax. |
| **Empty line** | a page or list with nothing in it | one muted sentence that says what will appear there, left-aligned where the content would start. |
| **Notice** | a consequence ("Everyone in the family will see these photos."); never to explain a mode: give the mode its own panel instead | a grey rounded bar with one sentence and, if needed, Cancel. |
| **Words** | every label, title and message | the word established apps use (Account, Preferences, Link, Unlink, Create Link, Revoke), in Title Case for buttons and titles, matching the mobile app's term where it has one ("This Is Me", "Who Is This?", "Add Relative"). No explanatory sentence unless the control doesn't work without it. No invented phrases ("Choose Who You Are"). American spelling. (owner 2026-12-01) |

## Words
- photos (never assets); people; family; relatives; the web app; the mobile app.
- Say what a button does: "Make a link", "Add a relative", "Show in People". Title case for menu items.
- No Immich terms in family pages: context, wordmark, partner, shared link, workflow.

## Roles
- Viewers look, download and comment. Hide what they can't use; don't show it disabled.
- Members do everything on family pages except admin tools.
- Admin tools sit inside the same pages, folded away, not on separate pages.
- Whoever runs the server (Immich's server admin) also keeps Immich's Utilities, API keys and server details.
