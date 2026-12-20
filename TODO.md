# TO-DO

## Housekeeping
- [ ] Commit and push the "message the winery" change in `wine-degustation-app.html` (guests can message from My Bookings without waiting for a winery reply)
- [ ] Delete test booking **#85** (Cosko ceskic, anthony11c@live.com, 10 Dec 2026 12:00) — admin panel or Supabase Table Editor
- [ ] Delete the old setup file that contains the cron secret in plain text: `C:\Users\Antonio\AppData\Local\Temp\claude\s\343023050988\scratchpad\reminders-setup.sql`

## Data cleanup
- [ ] Remove duplicate reservations — e.g. Annabel (#60, #61, #62) and Johann Anderwald (#78, #79) were each saved more than once. Check the whole table for other duplicates
- [ ] Go through old reservations still marked **pending** whose date has already passed and close them out

## New features — built 20 Dec 2026, waiting for review (on `redesign`, not committed yet)
- [x] **Search in admin "All bookings"** — search box above the tabs; matches name, email or date (2027-04-17, 17.4.2027, 17.04.2027, 17/04/2027, "17 apr"); several words narrow it down ("anna 17.4"); tab counts follow the search
- [x] **Decline an already confirmed reservation** — Decline button on confirmed bookings (today or later) in All bookings, the Calendar day view, the Overview schedule and the Reply window; asks "are you sure?" first; the guest gets a "Reservation cancelled" email
- [x] **Suggest alternative times in the decline email** — up to 4 free times closest to the picked date (max 2 per day, at least 2 h ahead, room for the whole party, searched from 3 weeks before to 6 months after); each has a "Book this time →" link that opens the booking calendar with date, time, package and guests filled in
- [x] **Week view in admin Overview** — Mon–Sun buttons with date, "n booked" and an amber pending badge; date picker after Sunday; ‹ › week arrows with the range ("14 – 20 Dec 2026"); opens on today after signing in, then remembers the last day picked when you come back to Overview; highlight follows the clicked day; arrows keep the same weekday selected
- [x] **Pending overview in admin Overview** — Pending card shows Today · Tomorrow · Other days counts; Today/Tomorrow jump to that day, Other days opens All bookings → Pending (plus the per-day badges in the week view)

### Decisions (20 Dec 2026)
- Cancellation wording and 4 suggested times (max 2 per day): OK as built
- Sunday stays visible in the week view
- Overview schedule keeps its Reply / Decline buttons
- Overview remembers the last day picked

## New features — to do
- [x] **"Next available day" note in the booking calendar** — built 20 Dec 2026: when the month shown has no free days, a gold note above the calendar says "No free tastings in December 2026. The next available day is Fri 5 Mar 2027" with a "Show March 2027 →" button that jumps there and selects the day. If nothing is open at all, it says so and gives the email address. The home page "Next free slot" badge now also looks beyond the current month

## Bugs / improvements
- [ ] **Time zone in the "slot has already passed" check** (`server.js`, `slotDateTime` in `POST /api/reservations`): it uses the server clock, which is UTC on Vercel, so it's 1–2 h off from Croatian time. Fix with the existing `localSlotToUtcMs()` helper
- [ ] **Escape user text before putting it in HTML.** *(page: done in the redesign; emails: confirmation / decline emails done, reply / reminder / admin-notification emails still to do)* Guest messages, names and notes are inserted as raw HTML in the page (My Bookings and admin conversation views) and in the emails. A message containing HTML/script would run in the admin panel
- [ ] Booking request takes a few seconds because the server waits for the emails to send. The "Processing…" pop-up covers it. Sending after responding isn't safe on Vercel (the function can be stopped before the email goes out), so a faster fix would need Vercel's `waitUntil` or a queue

## To verify
- [ ] First real 24h reminder email arrives for a real confirmed booking (check Supabase → Integrations → Cron → `reservation-reminders` for run history)
- [ ] Opening hours on the home page say **Mon – Sat** and all Mon–Sat dates from April to October 2027 are bookable on the live site
