/** Admin: the dashboard. */
import { addRealDays } from "./lib/companyCalendar";
import { adminQuery } from "./lib/functions";
import {
  allSchedules,
  monthBounds,
  openPaydays,
  paydaysBetween,
} from "./lib/adminViews";
import type { Schedule } from "./lib/payroll";
import { allStaff, markable } from "./lib/staffData";
import { todayInIndia } from "./lib/time";

function rollingSummary(entries: { schedule: Schedule }[]) {
  const rows = entries.flatMap(({ schedule }) =>
    schedule.rolling && !schedule.rolling.upcoming ? [schedule.rolling] : [],
  );
  if (rows.length === 0) return null;
  const first = rows[0];
  return {
    from: first.startDate,
    to: first.endDate,
    paidOn: first.dueDate,
    total: rows.reduce((a, r) => a + r.amount, 0),
    people: rows.length,
  };
}

export const summary = adminQuery({
  args: {},
  handler: async (ctx) => {
    const today = todayInIndia();
    const entries = await allSchedules(ctx, ctx.admin, today);
    const working = entries.filter(
      ({ staff }) => staff.status === "active" && markable(staff, today),
    );
    let marked = 0;
    for (const { staff } of working) {
      const mark = await ctx.db
        .query("attendance")
        .withIndex("by_staff_date", (q) =>
          q.eq("staffId", staff._id).eq("date", today),
        )
        .unique();
      if (mark !== null) marked += 1;
    }
    const open = openPaydays(entries, today, 7);
    const weekEnd = addRealDays(today, 7);
    const thisMonth = monthBounds(today);
    const {
      month,
      rows: monthRows,
      oldReserves,
    } = await paydaysBetween(
      ctx,
      ctx.admin,
      today,
      thisMonth.start,
      thisMonth.end,
    );
    return {
      today,
      /** This calendar month: total due, still pending, paid this month. */
      month,
      /** Every payday due this month, paid or not. */
      monthRows,
      /** Rolling reserve: old reserves still held (not due), to add to a payout. */
      oldReserves,
      attendance: { working: working.length, marked },
      dueSoon: open.filter(
        (r) => r.dueDate >= today && r.dueDate <= weekEnd && !r.overdue,
      ),
      overdue: open.filter((r) => r.overdue),
      totalOwed: entries.reduce((a, { schedule }) => a + schedule.pending, 0),
      /** Every reserve still held for active staff: the Joining Reserve
       *  (unless paid out early), later reserve periods, money held back
       *  and the rolling reserve. */
      reservesHeld: entries
        .filter(({ staff }) => staff.status === "active")
        .reduce(
          (a, { schedule }) =>
            a +
            schedule.heldReserve +
            schedule.heldBack +
            (schedule.rolling && !schedule.rolling.upcoming
              ? schedule.rolling.amount
              : 0),
          0,
        ),
      /** Rolling reserve (days 1–10 of a month, paid on the next 10th): its dates and total. */
      rolling: rollingSummary(entries),
      /** Leavers' pay kept on hold until decided. */
      onHold: entries
        .filter(({ schedule }) => schedule.onHold > 0)
        .map(({ staff, schedule }) => ({
          staffId: staff._id,
          name: staff.name,
          amount: schedule.onHold,
          lastWorkingDay: staff.lastWorkingDay ?? null,
          /** "Hold pay" is on (else: a leaver's pay). */
          payHeldSince: staff.payHeldSince ?? null,
        })),
      activeStaff: entries.filter(({ staff }) => staff.status === "active")
        .length,
      /** People who asked to change where their salary is paid. */
      payoutApprovals: (await allStaff(ctx, ctx.admin))
        .filter((s) => s.payoutRequest !== undefined)
        .map((s) => ({ staffId: s._id, name: s.name })),
      settlementsWaiting: entries
        .filter(
          ({ staff }) =>
            staff.status === "active" &&
            staff.lastWorkingDay !== undefined &&
            staff.lastWorkingDay <= today,
        )
        .map(({ staff, schedule }) => ({
          staffId: staff._id,
          name: staff.name,
          lastWorkingDay: staff.lastWorkingDay!,
          total: schedule.settlement?.totalOutstanding ?? 0,
        })),
    };
  },
});
