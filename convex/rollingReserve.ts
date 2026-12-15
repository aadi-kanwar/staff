/**
 * Admin: moving everyone to the rolling reserve (Settings → Pay).
 *
 * From the chosen month on, everyone is paid monthly: a month's salary (1st
 * to the 30th/31st) is paid on the 10th of the next month, so days 1–10 of
 * the current month are always worked but not yet paid: that is the
 * reserve. When moving:
 *  - each person's pay mode becomes "Monthly (10th)" from that month (the
 *    cycle running then is cut short and paid as usual);
 *  - the reserve still held for them (Joining Reserve and earlier reserve
 *    periods) is paid with their first monthly payday from that month;
 *  - people who join from then on have no Joining Reserve.
 * A leaver's pay after their last day goes on hold until the admin decides.
 */
import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { writeAudit } from "./lib/audit";
import { joinIndexFromRealDate } from "./lib/companyCalendar";
import { appError } from "./lib/errors";
import { adminMutation, adminQuery } from "./lib/functions";
import type { Terms } from "./lib/payroll";
import { termsOf, toTerms } from "./lib/staffData";
import { todayInIndia } from "./lib/time";
import { applyTerms } from "./people";

/** How many months back the move may start (paydays of earlier months are already settled). */
const MAX_MONTHS_BACK = 2;
const MAX_MONTHS_AHEAD = 12;

/** "2026-12-15" → "2026-12-01", moved by `months`. */
function monthFirst(date: string, months = 0): string {
  const [y, m] = date.split("-").map(Number);
  const total = y * 12 + (m - 1) + months;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  return `${year}-${String(month).padStart(2, "0")}-01`;
}

async function orgStaff(
  ctx: MutationCtx,
  organizationId: Doc<"organizations">["_id"],
) {
  return await ctx.db
    .query("staff")
    .withIndex("by_org", (q) => q.eq("organizationId", organizationId))
    .collect();
}

export const status = adminQuery({
  args: {},
  handler: async (ctx) => {
    const today = todayInIndia();
    const from = ctx.admin.organization.rollingReserveFrom ?? null;
    const staff = await ctx.db
      .query("staff")
      .withIndex("by_org", (q) =>
        q.eq("organizationId", ctx.admin.organization._id),
      )
      .collect();
    const toMove = staff.filter(
      (s) => s.status === "active" && s.rollingFrom === undefined,
    ).length;
    return {
      today,
      from,
      /** Active staff not on the rolling reserve yet. */
      toMove,
      earliest: monthFirst(today, -MAX_MONTHS_BACK),
      latest: monthFirst(today, MAX_MONTHS_AHEAD),
      suggested: monthFirst(today),
    };
  },
});

/** Moves one person to monthly pay with the rolling reserve from `from`. Returns money entries moved. */
async function moveStaff(
  ctx: MutationCtx & { admin: { userId: Doc<"users">["_id"] } },
  staff: Doc<"staff">,
  from: string,
): Promise<number> {
  const start = joinIndexFromRealDate(from);
  const docs = (await termsOf(ctx, staff._id)).sort(
    (a, b) => a.effectiveFromIndex - b.effectiveFromIndex,
  );
  const monthly = (t: Terms): Terms => ({
    effectiveFromIndex: t.effectiveFromIndex,
    monthlySalary: t.monthlySalary,
    payMode: "monthly_10th",
  });
  // Rows starting in or after that month become monthly; so does the row in
  // force then, from that month (a new row, or the joining row itself).
  const kept = docs.filter((d) => d.effectiveFromIndex < start);
  const later = docs.filter((d) => d.effectiveFromIndex >= start);
  const atStart = kept.at(-1);
  const needsRow =
    atStart !== undefined &&
    atStart.payMode !== "monthly_10th" &&
    later[0]?.effectiveFromIndex !== start;
  const terms: Terms[] = [
    ...kept.map(toTerms),
    ...(needsRow
      ? [monthly({ ...toTerms(atStart!), effectiveFromIndex: start })]
      : []),
    ...later.map((d) => monthly(toTerms(d))),
  ];
  return await applyTerms(
    ctx,
    staff,
    terms,
    async () => {
      for (const d of later)
        if (d.payMode !== "monthly_10th")
          await ctx.db.patch(d._id, {
            payMode: "monthly_10th",
            cycleDays: undefined,
            payDelayDays: undefined,
          });
      if (needsRow)
        await ctx.db.insert("salaryTerms", {
          staffId: staff._id,
          effectiveFromIndex: start,
          monthlySalary: atStart!.monthlySalary,
          payMode: "monthly_10th",
          createdBy: ctx.admin.userId,
          createdAt: Date.now(),
        });
      await ctx.db.patch(staff._id, { rollingFrom: from });
    },
    from,
  );
}

/**
 * Starts the rolling reserve for the whole organisation from the 1st of a
 * month. Safe to run again with the same month (moves anyone not moved yet).
 */
export const start = adminMutation({
  args: { from: v.string() },
  handler: async (ctx, args) => {
    const today = todayInIndia();
    const from = monthFirst(args.from);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(args.from) || args.from !== from)
      throw appError("INVALID_DATE", "Choose the 1st of a month.");
    if (from < monthFirst(today, -MAX_MONTHS_BACK))
      throw appError(
        "INVALID_DATE",
        `Choose a month at most ${MAX_MONTHS_BACK} months back.`,
      );
    if (from > monthFirst(today, MAX_MONTHS_AHEAD))
      throw appError(
        "INVALID_DATE",
        `Choose a month at most ${MAX_MONTHS_AHEAD} months ahead.`,
      );
    const organization = ctx.admin.organization;
    if (
      organization.rollingReserveFrom !== undefined &&
      organization.rollingReserveFrom !== from
    )
      throw appError(
        "CONFLICT",
        "The rolling reserve has already started. It can't be moved to another month.",
      );
    let moved = 0;
    let money = 0;
    for (const staff of await orgStaff(ctx, organization._id)) {
      if (staff.status !== "active" || staff.rollingFrom !== undefined)
        continue;
      // Gone before the month starts: nothing to move.
      if (staff.lastWorkingDay !== undefined && staff.lastWorkingDay < from)
        continue;
      money += await moveStaff(ctx, staff, from);
      moved += 1;
      await writeAudit(ctx, {
        organizationId: organization._id,
        actorUserId: ctx.admin.userId,
        action: "rolling_reserve.staff_moved",
        entityType: "staff",
        entityId: staff._id,
        staffId: staff._id,
        metadata: { from },
      });
    }
    if (organization.rollingReserveFrom === undefined) {
      await ctx.db.patch(organization._id, { rollingReserveFrom: from });
      await writeAudit(ctx, {
        organizationId: organization._id,
        actorUserId: ctx.admin.userId,
        action: "rolling_reserve.started",
        entityType: "organizations",
        entityId: organization._id,
        metadata: { from, staffMoved: moved, moneyMoved: money },
      });
    }
    return { moved, from };
  },
});
