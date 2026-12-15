# Staff (by Livoza)

Attendance and salaries for our staff. Admins run everything from the admin
screens; staff sign in with their mobile number and password to see their own
attendance and money, and nothing about how pay is worked out.

Built on the same stack, tooling and design system as **MealSync** (Dine):
Next.js 16, Convex (database, functions, auth), Tailwind 4 with MealSync's
tokens, its UI components, Vitest + convex-test.

## Organisations and properties (as in MealSync)

- An admin's **organisation** is their business; it has one or more
  **properties** (PGs). The first time an admin signs in they name their
  organisation and its first property. More properties are added (and
  renamed) in **Settings → Organisation**.
- **Every staff member belongs to one property**: chosen when adding them,
  shown on their profile (and on the staff member's own Profile screen), and
  changeable from **Edit** on their profile. Moving someone doesn't change
  their pay or history.
- With more than one property, the header has a picker: **All properties**
  or one property. Dashboard, Attendance, Staff, Payroll, Reports and the
  password-reset list show the chosen property, or all of them with each
  row naming its property. The choice is remembered on that device.
- Organisations are completely separate: an admin never sees another
  organisation's staff, properties, attendance, money or logs
  (`convex/tests/organizations.test.ts`).

## Past payments and payment details

- **Record a past payment** (staff member → Paydays tab): for the record
  only. The dates it was for, the salary, plus any bonus, minus any
  deduction, as one breakdown with its total, and optionally when and how it
  was paid and a note. Records never count towards what's owed, the ledger,
  payroll totals or reports (`convex/pastRecords.ts`, table `pastRecords`).
  Their days are outlined (dashed green) on both calendars, which go back to
  2 months before the joining date; staff see them under "Past payments" on
  their Payments page, outside "Total paid". Entries saved by the earlier
  version (as payments / adjustments) are converted into records on deploy
  (`migrations:convertPastEntries`, run by the Vercel build).
  Converted records are listed for the admin (marked "Converted from an
  earlier entry", removable) but not shown on the calendars or to staff:
  calendars mark only records created with "Record a past payment".
- **Salary payment details** (UPI ID and/or bank account: holder's name,
  account number, IFSC, bank): the admin sets them on the Profile tab. A
  staff member can send a change from their Profile; it waits for an admin.
  While it waits it's flagged: a badge and highlight in the Staff list, a
  notice on the Dashboard, a banner with **Approve / Reject** at the top of
  their page, and a phone notification to admins. Payroll shows "Pay to"
  with the approved details.

## Staying signed in

A login lasts 7 days, then the person signs in again (once a week). It stays
on the phone when the app or browser is closed. Change the length in
`convex/lib/loginLength.ts`. Admin Hub logins keep their own 12 hours.

## Admins

- **Settings → Admins** lists everyone who manages the organisation. Every
  admin has full access (all properties, staff, pay, reports, settings).
- **Add admin:** name and mobile number; you get a temporary password, shown
  once, to give them. They sign in with it and must choose their own.
- **Reset password** and **Remove** for other admins. You can't remove
  yourself, and an organisation always keeps at least one admin. All of it
  is in the audit log (`convex/admins.ts`).
- `setup:createFirstAdmin` is only for the very first admin of a new
  deployment.

## Editing and deleting staff

- **Edit** (Profile tab): name, mobile number (also their login; the password
  stays the same), department, property and joining date.
- **Salary terms** tab: **Edit** any row (amount, pay mode, and for a later
  change the cycle it starts on) and **Remove** any change after joining.
- Changes that would move paydays (joining date, pay mode, start of a change)
  are refused while payments or adjustments sit on those paydays, so no
  money goes missing: remove them in the Ledger, make the change, record
  them again.
- **Delete staff member** (Profile tab, type their name to confirm) removes
  their login and every record for good; the audit log notes it. Use the Exit
  tab for someone who has simply left.

## Phone notifications

- After Staff is added to the home screen and opened from its icon, people
  are asked to allow notifications (also: Settings for admins, Profile for
  staff). Android Chrome, and iPhone once added to the Home Screen.
- **Admins:** one notification per person whose salary is due that day, at
  the time set (default 09:00), with what's still owed.
- **Staff:** when a payment to them is recorded (including a final
  settlement).
- **Staff who mark attendance:** at the times set (default 11:00 and 18:00),
  if anyone else at their property isn't marked yet that day.
- **Settings → Notifications:** turn each on or off, set the times, and write
  the title and message with placeholders such as `{name}`, `{amount}`,
  `{property}`, `{count}`, with a live preview.
- Sent by `convex/notifications.ts` (a job every 5 minutes; each goes out once
  per day and time) through `convex/push.ts` (Web Push). The VAPID signing
  keys are created on the Convex deployment by the Vercel build.

## Reports

**Reports** (`/admin/reports`) downloads a spreadsheet (CSV, opens in Excel or
Google Sheets) for a date range, for the property chosen at the top (or all),
and for everyone or one staff member. A preview of the totals shows first.

| Report                  | One row per                                                                                          | Longest range |
| ----------------------- | ---------------------------------------------------------------------------------------------------- | ------------- |
| Attendance summary      | person: working days, Present, Half-day, Absent, Paid leave, Week-off, not marked                    | 366 days      |
| Attendance (day by day) | person per working day, with the mark                                                                | 100 days      |
| Paydays                 | payday due in the range: cycle, paid days, earned, bonus, deductions, advance, net, paid, still owed | 366 days      |
| Payments made           | payment with a payment date in the range: amount, mode, which payday                                 | 366 days      |

Every download is written to the audit log.

## Screens

**Admin** (`/admin`): Dashboard (today's attendance, owed now, due and paid
this month (1st to the month's last day), this month's paydays, a payday
calendar marking every day someone is due to be paid, the next 7 days) · Attendance (daily one-tap grid, per-person
month, change log) · Staff (list, add, detail with Profile, Salary terms,
Paydays (the same pay calendar as the staff Home above the payday cards;
clicking a day brings that period's card into view, clicking a card turns the
calendar to it), Ledger, Attendance, Joining Reserve, Exit) · Payroll (due and
upcoming paydays, pay several at once; this month's due / pending / paid
totals; a date range of your choice; property and department filters; Owed
now, Upcoming, Paid and All tabs) · Reports (CSV downloads) · Settings
(organisation and properties, own account, staff password resets).

**Attendance marking by staff:** an admin can let a staff member mark
attendance for the other staff at their own property, with the **Can mark
attendance** box when adding them, or **Allow / Stop attendance marking** on
their Profile tab. They get a **Mark** tab (`/me/mark`): today and the last 7
days, everyone else working at their property, one tap per person, then Save.
They can't mark themselves, another property, or see anyone's pay; every
change is in the attendance log under their name (`convex/marking.ts`).

**Staff** (`/me`, phone-first): Home (amount pending and next payday, then a
**pay calendar**: each pay period shaded green and struck through when paid,
red when pending, blue for the period running now, dashed for later ones,
grey for the Joining Reserve days; ₹ marks paydays; a red **A** marks
absent days and an amber **½** half-days; tap a day for that
period's amount, line items and payments) · Attendance calendar · Payments ·
Profile (change password).

## Setup (one time)

1. Create a Convex project at <https://dashboard.convex.dev> (e.g. `staff`).
2. Give the session a **development deploy key** as the environment variable
   `CONVEX_DEPLOY_KEY` (Convex: project → Settings → URL & Deploy Key →
   Generate Development Deploy Key). Never paste it in a chat.
3. Then (Claude can run these):
   ```bash
   npm install
   npx convex deploy                       # pushes the backend
   npx @convex-dev/auth                    # login keys (JWT_PRIVATE_KEY, JWKS, SITE_URL)
   npx convex run setup:createFirstAdmin '{"phone":"98765 43210","password":"…","name":"Your name"}'
   ```
   Or set `FIRST_ADMIN_PHONE`, `FIRST_ADMIN_PASSWORD`, `FIRST_ADMIN_NAME` on the
   deployment and run `npx convex run setup:createFirstAdmin` with no arguments.
   It works once; later admins/staff are added inside the app. At their first
   sign-in the admin names their organisation and first property.
4. Sample data (development only): set `STAFF_ALLOW_DEV_SEED=true` and
   `DEV_SEED_PASSWORD` on the deployment, then `npx convex run seed:dev`.
   Admin `9000000001`; staff `9000000002`–`9000000005` (see `convex/seed.ts`).
   If the admin has no organisation yet, "Sample organisation" is created with
   two properties, North PG and South PG.

## Going live (production)

Convex has a separate **production** database next to the development one.
Vercel hosts the website and, on every deploy, `scripts/vercel-build.mjs`
prepares production automatically (login keys, `SITE_URL`, latest backend
code, the first admin). One time:

1. **Convex:** <https://dashboard.convex.dev> → project **staff** → switch to
   **Production** (top of the page) → **Settings → URL & Deploy Key →
   Generate Production Deploy Key** → copy it.
2. **Convex, still on Production → Settings → Environment Variables:** add
   `FIRST_ADMIN_PHONE`, `FIRST_ADMIN_PASSWORD` (8+ characters, not the phone
   number) and `FIRST_ADMIN_NAME`.
3. **Vercel:** <https://vercel.com> → **Add New… → Project** → import
   **staff** → **Environment Variables**: `CONVEX_DEPLOY_KEY` = the key from
   step 1 (Production only) → **Deploy**.
4. Open the live address, sign in with the first admin's number and
   password, name your organisation and first property. Then delete
   `FIRST_ADMIN_PASSWORD` from the Convex production settings.

After that, every push to `main` deploys automatically. Never set
`STAFF_ALLOW_DEV_SEED` on production (the build refuses to run if it is).
Data in the development deployment is not copied to production. A custom
domain is added in Vercel → Settings → Domains; the next deploy updates
`SITE_URL` to match.

## Rolling reserve

Settings → Pay → **Start the rolling reserve** moves everyone to monthly pay
from the 1st of a month you choose (up to 2 months back). After that:

- A month's salary (1st to the 30th/31st) is paid on the 10th of the next
  month. Days 1–10 of a month are worked but not paid yet: that is the
  reserve, from the 10th of that month until the 10th of the next.
- On the move, each person's pay mode becomes Monthly (10th). 16-day or
  custom cycles of that month whose payday has already come stay as they are
  (paid as usual); the rest of the month is paid on the 10th of the next
  month. E.g. paid to the 12th → 13th–30th on the 10th; paid on the 25th →
  26th–30th on the 10th. (No such payday yet: monthly from the 1st, the
  cycle running then cut short.) Press it in that month, after the last
  shorter payday you want to keep. Their rolling reserve starts with days
  1–10 of the next month. Nothing already recorded changes: payments,
  adjustments and past records stay as they are.
- A Joining Reserve still held (and reserve periods from before the move)
  stays held, shown on its own under **Reserves held** (Dashboard, Payroll,
  the person's Paydays tab), never as due or overdue. When paying them,
  **Add reserve to payout** in the payment dialog adds it to that payday
  (and **Take reserve off** undoes it). Straight away, the next reserve is
  days 1–10 of the month after that payday's period (e.g. added to the 10 Jan
  payout for December → 1–10 Jan). The button is on every unpaid payday:
  on another payday it moves the reserve there (until the first one is
  paid); where it can't be used it is greyed out with the reason (no Joining
  Reserve held, a fixed amount, on hold, leaving).
- People who join afterwards have no Joining Reserve and no reserve in the
  month they join; theirs starts with days 1–10 of the next month. Only
  Monthly (10th) can be chosen for anyone from then on.
- To keep some of it back, **Hold back** an amount from a payday before
  paying (Paydays tab, or Reserve tab → Hold back before paying). It stays
  owed, listed under **Reserves held**; pay it later with **Add held back to
  payout** in the payment dialog, or it's paid with the final settlement.
  Remove a hold back to owe it on its payday again.
- When someone leaves, their pay that falls due after their last working day
  is **on hold**: not counted as owed and not in payday reminders. Release
  each payday to pay it, or use Edit to set a smaller amount or ₹0 with a
  reason. The dashboard lists everyone with pay on hold.
- Reserve payouts and later reserve periods still work as before.

**Hold pay** (Paydays tab, anyone, rolling reserve or not): for someone who
stopped coming without notice. Every payday not fully paid goes on hold (not
owed, no reminders; single paydays can still be released), and their
attendance can't be marked (they're left out of the attendance grids and
reminders). **Take hold off** goes back to normal. Once you know their last
day, set it.

The month can't be changed once started; individual salary rows can still be
edited (monthly only from that month on).

**Undo rolling reserve** (Settings → Pay) turns it off for everyone:

- The move saves each person's salary rows first (`rollingSnapshots`), so undo
  puts back the pay mode each row had. The monthly row the move added is
  removed (kept, on the old pay mode, if its salary was changed since).
  Salary changes made since stay, on the pay mode in force before them.
- Payments and adjustments move to the payday that now covers the same days.
  A reserve added to a payout is held again; pay on hold is due again;
  people who joined since get a Joining Reserve.
- All or nothing: if any payday would end up with more paid than it owes,
  nothing changes and the error names the person. Fix that payment first.
- People moved by a version before undo existed have no saved rows: they
  stay on Monthly (10th), only without the rolling reserve.

## How pay works (admin knowledge only)

- **Company calendar** (`convex/lib/companyCalendar.ts`): every month has 30
  days. The 31st is recorded but ignored for pay; joining on the 31st counts
  as the 1st of next month. Feb 29 (non-leap) and Feb 30 are virtual, paid
  days; a payday on one is paid on 1 Mar, and the next is counted from the
  virtual date.
- **Engine** (`convex/lib/payroll.ts`): paydays are computed, never stored.
  Joining Reserve = first 10 days. **One day = monthly salary ÷ 30 in every
  pay mode** (paydays, absences, half days, reserves). 16-day cycle: cycles of
  16 days from join + 10, each paying 16 days (₹16,000 on ₹30,000), paid on
  each cycle's 16th day itself. 16-day paydays due before 16 Dec 2026 keep
  the old rule (half the salary per 16 days, ÷ 32 a day), as they were paid
  (`DAY_RATE_30_FROM` in `convex/lib/payroll.ts`). Monthly (10th): the first cycle to the
  30th, then whole months, paid on the 10th. Present / paid leave / week-off /
  virtual / unmarked = 1, half-day = 0.5, absent = 0. Rounded to the rupee
  only on each payday's final line.
- Revisions and mode changes start on a cycle's first day only.
- Payday lists (admin Paydays tab, staff Payments) show anything owed now
  first (oldest first, marked Overdue), then upcoming paydays (soonest
  first), then past ones (newest first).

## Confidentiality

- Staff only reach `convex/staff.ts`, which returns dates, amounts, statuses
  and short labels. Pay periods' first and last dates are shown on the Home
  calendar (owner's decision, Nov 2026); the pay mode, period length, rates
  and formulas are not. `convex/tests/confidentiality.test.ts` calls every staff
  query and fails on `payMode`, `rate`, `dayRate`, `cycleStart`, `cycleEnd`,
  `cycleLength` (and relatives) or pay-mode text.
- The website's JavaScript never contains the engine or the pay-mode labels
  (they come from admin-only queries); `enforcement.test.ts` checks this.

## Security model (as MealSync)

Only `convex/lib/functions.ts` may use Convex's raw builders; everything else
uses `viewerQuery`, `signedInAction`, `adminQuery/Mutation/Action` (scoped to
the admin's organisation; an optional `propertyId` narrows a screen to one
property), `orgSetupQuery/Mutation` (creating the organisation only),
`staffQuery` (own data only, no staff id argument) or internal wrappers
(enforced by ESLint and a test). `attendanceLog` and `auditLog` are
append-only. No self sign-up; failed sign-ins are rate-limited.

## Commands

```bash
npm run dev           # website
npx convex dev        # backend (keeps convex/_generated fresh)
npm run lint
npm run typecheck
npm test              # engine + backend tests (no deployment needed)
npm run codegen:offline
```

## Livoza Hub for everyone

The Livoza Hub is the one sign-in for everyone, not only master admins. It
owns people, their profile types and properties; Staff keeps its own rules
for the role the hub gives (the hub's `tools.config.ts`).

- **Tickets** (`/sso`): any profile type. Staff makes itself match the ticket
  (role, properties) and opens a 12-hour login.
  When it ends, people are sent back to the hub, which opens Staff again.
  The older master-admin-only tickets still work.
- **Sync** (`POST /sso/sync`, audience `staff-sync`): the hub sends every change
  to a person or property. Staff applies it as "make it so"
  (`convex/lib/hubSync.ts`); switched-off people lose access but their
  history is kept. Rows store the hub's ids (`users.hubUserId`,
  `properties.hubPropertyId`).
- **Export** (`POST /sso/export`, audience `staff-export`): for the hub's
  one-time import (people, roles as hub profile types, properties, and
  password hashes so people keep their password).
- **`HUB_ONLY=true`** on the Convex deployment switches off Staff's own
  sign-in once everyone uses the hub; the sign-in page sends people there.
- Staff the hub adds get an account at once, but their pay details belong
  here: an admin adds them under People with the **same mobile number**, and
  the record is attached to that account. Until then they see "your admin is
  still adding your salary details".
