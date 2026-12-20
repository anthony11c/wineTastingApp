# TO-DO

## Housekeeping
- [ ] Commit and push the "message the winery" change in `wine-degustation-app.html` (guests can message from My Bookings without waiting for a winery reply)
- [ ] Delete test booking **#85** (Cosko ceskic, anthony11c@live.com, 10 Dec 2026 12:00) — admin panel or Supabase Table Editor
- [ ] Delete the old setup file that contains the cron secret in plain text: `C:\Users\Antonio\AppData\Local\Temp\claude\s\343023050988\scratchpad\reminders-setup.sql`

## Data cleanup
- [ ] Remove duplicate reservations — e.g. Annabel (#60, #61, #62) and Johann Anderwald (#78, #79) were each saved more than once. Check the whole table for other duplicates
- [ ] Go through old reservations still marked **pending** whose date has already passed and close them out

## New features
- [ ] **Search in admin "All bookings"** — search by date or customer name; works on every tab (All, Pending, Confirmed, Declined)
- [ ] **Decline an already confirmed reservation** — let the admin decline a booking that was previously confirmed
- [ ] **Pending overview in admin Overview** — next to the existing cards (Tastings today, Tastings tomorrow, Total guests today, Pending), show how many requests are pending for **Today**, **Tomorrow** and **Other days**. Could be part of the existing Pending card or a separate design (to be decided later)

## Bugs / improvements
- [ ] **Time zone in the "slot has already passed" check** (`server.js`, `slotDateTime` in `POST /api/reservations`): it uses the server clock, which is UTC on Vercel, so it's 1–2 h off from Croatian time. Fix with the existing `localSlotToUtcMs()` helper
- [ ] **Escape user text before putting it in HTML.** Guest messages, names and notes are inserted as raw HTML in the page (My Bookings and admin conversation views) and in the emails. A message containing HTML/script would run in the admin panel
- [ ] Booking request takes a few seconds because the server waits for the emails to send. The "Processing…" pop-up covers it. Sending after responding isn't safe on Vercel (the function can be stopped before the email goes out), so a faster fix would need Vercel's `waitUntil` or a queue

## To verify
- [ ] First real 24h reminder email arrives for a real confirmed booking (check Supabase → Integrations → Cron → `reservation-reminders` for run history)
- [ ] Opening hours on the home page say **Mon – Sat** and all Mon–Sat dates from April to October 2027 are bookable on the live site
