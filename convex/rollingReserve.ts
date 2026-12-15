/**
 * Admin: moving everyone to the rolling reserve (Settings → Pay).
 *
 * From the chosen month on, everyone is paid monthly: a month's salary (1st
 * to the 30th/31st) is paid on the 10th of the next month, so days 1–10 of
 * the current month are always worked but not yet paid: that is the
 * reserve. When moving:
 *  - each person's pay mode becomes "Monthly (10th)": shorter cycles of that
 *    month already paid (payday passed) stay; the rest of the month is paid
 *    on the 10th of the next month;
 *  - the reserve still held for them (Joining Reserve and earlier reserve
 *    periods) is paid with their first monthly payday from that month;
 *  - people who join from then on have no Joining Reserve.
 * A leaver's pay after their last day goes on hold until the admin decides.
 *
 * `undo` turns it off again: each person's salary rows go back to how they
 * were before the move (saved in `rollingSnapshots`), and their money moves
 * back with their paydays.
 */
import { ConvexError, v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { writeAudit } from "./lib/audit";
import { DAYS_PER_MONTH, joinIndexFromRealDate } from "./lib/companyCalendar";
import { type AppErrorData, appError } from "./lib/errors";
import { adminMutation, adminQuery } from "./lib/functions";
import { CHECK_UPCOMING, withMoneyCheck } from "./lib/moneyGuard";
import { computeSchedule, type Terms } from "./lib/payroll";
import { engineInputFor, termsOf, toTerms } from "./lib/staffData";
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
      /** People on the rolling reserve (undo changes their pay). */
      onRolling: staff.filter((s) => s.rollingFrom !== undefined).length,
    };
  },
});

/** Moves one person to monthly pay with the rolling reserve from `from`. Returns money entries moved. */
async function moveStaff(
  ctx: MutationCtx & { admin: { userId: Doc<"users">["_id"] } },
  staff: Doc<"staff">,
  from: string,
): Promise<number> {
  const monthIndex = joinIndexFromRealDate(from);
  const docs = (await termsOf(ctx, staff._id)).sort(
    (a, b) => a.effectiveFromIndex - b.effectiveFromIndex,
  );
  const monthly = (t: Terms): Terms => ({
    effectiveFromIndex: t.effectiveFromIndex,
    monthlySalary: t.monthlySalary,
    payMode: "monthly_10th",
  });
  // A shorter cycle (16-day or custom) whose payday in that month has
  // already come stays as it is (paid as usual); monthly pay starts the day
  // after the last one, so the rest of the month (and the Joining Reserve,
  // once added) is paid on the 10th of the next month. None yet: monthly
  // from the 1st, the cycle running then cut short.
  const current = computeSchedule({
    ...(await engineInputFor(ctx, staff, todayInIndia(), CHECK_UPCOMING)),
    rollingFrom: null,
  });
  const endsInMonth = current.paydays
    .filter(
      (p) =>
        p.payMode !== "monthly_10th" &&
        p.paydayIndex <= current.todayIndex &&
        p.cycleEndIndex >= monthIndex &&
        p.cycleEndIndex < monthIndex + DAYS_PER_MONTH,
    )
    .map((p) => p.cycleEndIndex);
  const start =
    endsInMonth.length > 0 ? Math.max(...endsInMonth) + 1 : monthIndex;
  // Rows from then on become monthly; so does the row in force then, from
  // that day (a new row, or that row itself).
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
      // Saved first, so "Undo rolling reserve" can put the rows back.
      const snapshot = await ctx.db.insert("rollingSnapshots", {
        organizationId: staff.organizationId,
        staffId: staff._id,
        from,
        rows: docs.map((d) => ({
          termsId: d._id,
          payMode: d.payMode,
          cycleDays: d.cycleDays,
          payDelayDays: d.payDelayDays,
        })),
        createdAt: Date.now(),
      });
      for (const d of later)
        if (d.payMode !== "monthly_10th")
          await ctx.db.patch(d._id, {
            payMode: "monthly_10th",
            cycleDays: undefined,
            payDelayDays: undefined,
          });
      if (needsRow) {
        const added = await ctx.db.insert("salaryTerms", {
          staffId: staff._id,
          effectiveFromIndex: start,
          monthlySalary: atStart!.monthlySalary,
          payMode: "monthly_10th",
          createdBy: ctx.admin.userId,
          createdAt: Date.now(),
        });
        await ctx.db.patch(snapshot, { addedTermsId: added });
      }
      await ctx.db.patch(staff._id, { rollingFrom: from });
    },
    { rollingFrom: from },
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

type Fields = Pick<Terms, "payMode" | "cycleDays" | "payDelayDays">;
const modeOf = (t: Fields): Fields => ({
  payMode: t.payMode,
  cycleDays: t.cycleDays,
  payDelayDays: t.payDelayDays,
});

/** Puts one person's salary rows back as they were before the move. */
async function undoStaff(
  ctx: MutationCtx,
  staff: Doc<"staff">,
): Promise<number> {
  const snapshots = await ctx.db
    .query("rollingSnapshots")
    .withIndex("by_staff", (q) => q.eq("staffId", staff._id))
    .collect();
  const snapshot = snapshots.at(-1);
  const saved = new Map(snapshot?.rows.map((r) => [r.termsId, r]) ?? []);
  const docs = (await termsOf(ctx, staff._id)).sort(
    (a, b) => a.effectiveFromIndex - b.effectiveFromIndex,
  );
  const terms: Terms[] = [];
  const patches: { id: Doc<"salaryTerms">["_id"]; mode: Fields }[] = [];
  const deletes: Doc<"salaryTerms">["_id"][] = [];
  for (const d of docs) {
    const prev = terms.at(-1);
    const old = saved.get(d._id);
    // The row the move added: gone again, unless its salary was changed since.
    if (snapshot?.addedTermsId === d._id && prev !== undefined) {
      if (prev.monthlySalary === d.monthlySalary) {
        deletes.push(d._id);
        continue;
      }
    }
    // Rows from before the move get their old pay mode back; rows added
    // since (salary changes) take the pay mode in force before them.
    const mode = old ? modeOf(old) : prev ? modeOf(prev) : modeOf(d);
    terms.push({
      effectiveFromIndex: d.effectiveFromIndex,
      monthlySalary: d.monthlySalary,
      ...mode,
    });
    if (
      mode.payMode !== d.payMode ||
      mode.cycleDays !== d.cycleDays ||
      mode.payDelayDays !== d.payDelayDays
    )
      patches.push({ id: d._id, mode });
  }
  try {
    return await withMoneyCheck(ctx, staff, () =>
      applyTerms(
        ctx,
        staff,
        terms,
        async () => {
          for (const id of deletes) await ctx.db.delete(id);
          for (const { id, mode } of patches)
            await ctx.db.patch(id, {
              payMode: mode.payMode,
              cycleDays: mode.cycleDays,
              payDelayDays: mode.payDelayDays,
            });
          await ctx.db.patch(staff._id, {
            rollingFrom: undefined,
            reserveFoldKey: undefined,
          });
          for (const s of snapshots) await ctx.db.delete(s._id);
        },
        { rollingFrom: null, reserveFoldKey: null },
      ),
    );
  } catch (e) {
    if (e instanceof ConvexError) {
      const data = e.data as AppErrorData;
      throw appError(data.code, `${staff.name}: ${data.message}`);
    }
    throw e;
  }
}

/**
 * Turns the rolling reserve off for the organisation. All or nothing: if
 * anyone's payday would end up with more paid than it owes, nothing changes
 * and the error names that person.
 */
export const undo = adminMutation({
  args: {},
  handler: async (ctx) => {
    const organization = ctx.admin.organization;
    if (organization.rollingReserveFrom === undefined)
      throw appError("CONFLICT", "The rolling reserve isn't on.");
    let restored = 0;
    let money = 0;
    for (const staff of await orgStaff(ctx, organization._id)) {
      if (staff.rollingFrom === undefined) continue;
      money += await undoStaff(ctx, staff);
      restored += 1;
    }
    // Anything left over (people moved and then deleted).
    for (const s of await ctx.db
      .query("rollingSnapshots")
      .withIndex("by_org", (q) => q.eq("organizationId", organization._id))
      .collect())
      await ctx.db.delete(s._id);
    await ctx.db.patch(organization._id, { rollingReserveFrom: undefined });
    await writeAudit(ctx, {
      organizationId: organization._id,
      actorUserId: ctx.admin.userId,
      action: "rolling_reserve.undone",
      entityType: "organizations",
      entityId: organization._id,
      metadata: {
        from: organization.rollingReserveFrom,
        staffRestored: restored,
        moneyMoved: money,
      },
    });
    return { restored };
  },
});
