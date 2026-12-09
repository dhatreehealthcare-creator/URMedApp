# Vendor Dashboard – UI Parity Report (2026-12-10)

Evidence: browser-pane screenshots of the implementation with mock data at 800 px and 375 px. **No 1280/1440 screenshot yet, so no parity is claimed at desktop widths.**

| Item | Mockup | Implementation | Status |
|---|---|---|---|
| Logo | Medby logo | Exact `/medby-primary.svg` via `BrandLogo` | Match (tagline not shown: the shared asset has none) |
| Store identity | Name, city, PIN, selector | Real name and address, no selector | Intentional difference |
| Search | Present | Present, not connected | Visual match, functional gap |
| Bell, profile | Bell with dot, Help, avatar | Bell with count, avatar dropdown, no Help | Help omitted (no support feature) |
| Primary nav | Vendor Portal, Dashboard, Orders, Prescriptions, Sales, Inventory, Reports | Same, with active state, Rx badge, Inventory dropdown | Match at 800 px |
| Heading and date filter | Welcome, date picker, range | Welcome, 7/14/30 selector, computed range | Range chooser is a preset list, not a calendar |
| KPI cards | 4 cards with icons and deltas | 4 cards, real values, delta only when yesterday > 0 | Match |
| Quick actions | 4 buttons | 4 buttons, navigate to real sections | Match |
| Sales trend | Bars with value labels, last bar dark | Same | Match |
| Inventory overview | Donut + legend | Donut + legend, real counts | Match |
| Recent orders | 5 columns | Same; type = Prescription / Standard / Offline | Match |
| Expiry alerts | 4 columns, coloured qty | Same; colour = days to expiry (red <= 30, amber <= 60, green) | Colour rule is ours |
| Mobile | Hamburger, logo, bell, bottom nav of 5 | Same | Match at 375 px (checked) |
| Fonts/colours/cards | Global tokens | Same tokens, Plus Jakarta Sans | Match; note the brief says Inter, the app-wide font was changed to Plus Jakarta Sans on your earlier instruction |

Outstanding visual checks: 1440, 1280, 1024, 768, 360 px with real data.
