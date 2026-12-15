/** Admin: due and upcoming paydays across all staff. */
import { v } from "convex/values";
import { addRealDays } from "./lib/companyCalendar";
import { writeAudit } from "./lib/audit";
import { adminMutation, adminQuery } from "./lib/functions";
import { CHECK_UPCOMING, dayLabel, withMoneyCheck } from "./lib/moneyGuard";
import { loadStaff, scheduleFor } from "./lib/staffData";
import { allSchedules, openPaydays, paydaysBetween } from "./lib/adminViews";
import { appError } from "./lib/errors";
import { amountSchema, isoDateSchema, noteSchema } from "./lib/inputRules";
import { todayInIndia } from "./lib/time";

export const overview = adminQuery({
  args: { days: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const today = todayInIndia();
    const days = Math.min(Math.max(args.days ?? 31, 0), 120);
    const rows = openPaydays(
      await allSchedules(ctx, ctx.admin, today),
      today,
      days,
    );
    return {
      today,
      days,
      rows,
      dueNow: rows
        .filter((r) => r.dueDate <= today)
        .reduce((a, r) => a + r.outstanding, 0),
    };
  },
});

/** Longest range the Payroll screen can show at once, in days. */
export const MAX_RANGE_DAYS = 366;

/**
 * Payroll and the dashboard calendar: every payday due between `from` and
 * `to` (paid or not), what's owed now, and this month's totals.
 */
export const range = adminQuery({
  args: { from: v.string(), to: v.string() },
  handler: async (ctx, args) => {
    const from = isoDateSchema.safeParse(args.from);
    const to = isoDateSchema.safeParse(args.to);
    if (!from.success || !to.success)
      throw appError("INVALID_INPUT", "Choose a start and an end date.");
    if (to.data < from.data)
      throw appError(
        "INVALID_INPUT",
        "The end date must be on or after the start date.",
      );
    const span = (Date.parse(to.data) - Date.parse(from.data)) / 86_400_000 + 1;
    if (span > MAX_RANGE_DAYS)
      throw appError("INVALID_INPUT", `Choose at most ${MAX_RANGE_DAYS} days.`);
    const today = todayInIndia();
    return {
      today,
      from: from.data,
      to: to.data,
      ...(await paydaysBetween(ctx, ctx.admin, today, from.data, to.data)),
    };
  },
});

/** Largest fixed amount for one payday, in rupees. */
const MAX_AMOUNT = 10_000_000;

/** How far after its cycle ends a payday may be moved to. */
const MOVE_MAX_DAYS = 365;

/**
 * Changes one payday, past or future: the date it is paid on and/or a fixed
 * amount to pay instead of the calculated one (null puts either back to the
 * calculated value). The note is shown to the staff member with the amount.
 * Refused if more is already paid than the new amount.
 */
export const change = adminMutation({
  args: {
    staffId: v.id("staff"),
    paydayKey: v.string(),
    dueDate: v.union(v.string(), v.null()),
    amount: v.union(v.number(), v.null()),
    note: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const staff = await loadStaff(ctx, ctx.admin, args.staffId);
    if (staff.status !== "active")
      throw appError(
        "CONFLICT",
        "This person has left. Their record can't be changed.",
      );
    const today = todayInIndia();
    const schedule = await scheduleFor(ctx, staff, today, CHECK_UPCOMING);
    const payday = schedule.paydays.find((p) => p.key === args.paydayKey);
    if (payday === undefined)
      throw appError("NOT_FOUND", "That payday wasn't found.");

    let dueDate: string | undefined;
    if (args.dueDate !== null) {
      if (!isoDateSchema.safeParse(args.dueDate).success)
        throw appError("INVALID_DATE");
      if (args.dueDate < payday.cycleStartDate)
        throw appError(
          "INVALID_DATE",
          `The payday can't be before its period starts (${dayLabel(payday.cycleStartDate)}).`,
        );
      if (args.dueDate > addRealDays(payday.cycleEndDate, MOVE_MAX_DAYS))
        throw appError(
          "INVALID_DATE",
          "The payday can be at most a year after its period ends.",
        );
      if (args.dueDate !== payday.computedDueDate) dueDate = args.dueDate;
    }
    let amount: number | undefined;
    if (args.amount !== null) {
      if (
        !Number.isInteger(args.amount) ||
        args.amount < 0 ||
        args.amount > MAX_AMOUNT
      )
        throw appError("INVALID_INPUT", "Enter an amount in whole rupees.");
      if (args.amount !== payday.computedNet) amount = args.amount;
      // A fixed amount is the payday's total; money held back from it would
      // then be owed twice.
      if (amount !== undefined && payday.heldBack > 0)
        throw appError(
          "CONFLICT",
          "Money is held back from this payday. Remove the hold back first.",
        );
    }
    const noteResult = args.note?.trim()
      ? noteSchema.safeParse(args.note)
      : null;
    if (noteResult && !noteResult.success)
      throw appError("INVALID_INPUT", noteResult.error.issues[0]?.message);
    const note = noteResult?.data || undefined;

    const existing = await ctx.db
      .query("paydayOverrides")
      .withIndex("by_payday", (q) => q.eq("paydayKey", args.paydayKey))
      .unique();
    // A release of pay on hold stays when the date or amount changes.
    const release = existing?.release === true ? true : undefined;
    const cleared = dueDate === undefined && amount === undefined;
    if (cleared && existing === null) return null;
    await withMoneyCheck(ctx, staff, async () => {
      if (cleared && !release) await ctx.db.delete(existing!._id);
      else if (existing)
        await ctx.db.replace(existing._id, {
          staffId: staff._id,
          paydayKey: args.paydayKey,
          dueDate,
          amount,
          note,
          release,
          updatedBy: ctx.admin.userId,
          updatedAt: Date.now(),
        });
      else
        await ctx.db.insert("paydayOverrides", {
          staffId: staff._id,
          paydayKey: args.paydayKey,
          dueDate,
          amount,
          note,
          updatedBy: ctx.admin.userId,
          updatedAt: Date.now(),
        });
    });
    await writeAudit(ctx, {
      organizationId: staff.organizationId,
      actorUserId: ctx.admin.userId,
      action: cleared ? "payday.change_cleared" : "payday.changed",
      entityType: "paydayOverrides",
      entityId: existing?._id ?? args.paydayKey,
      staffId: staff._id,
      metadata: {
        paydayKey: args.paydayKey,
        calculated: {
          dueDate: payday.computedDueDate,
          amount: payday.computedNet,
        },
        before: payday.override,
        after: cleared ? null : { dueDate, amount, note },
      },
    });
    return null;
  },
});

/**
 * Rolling reserve: a leaver's pay is kept on hold until the admin decides.
 * `release: true` lets the payday be paid as it stands (to pay less or
 * nothing, set a fixed amount with Edit instead); `release: false` puts it
 * back on hold.
 */
export const decideHold = adminMutation({
  args: {
    staffId: v.id("staff"),
    paydayKey: v.string(),
    release: v.boolean(),
  },
  handler: async (ctx, args) => {
    const staff = await loadStaff(ctx, ctx.admin, args.staffId);
    if (staff.status !== "active")
      throw appError(
        "CONFLICT",
        "This person has left. Their record can't be changed.",
      );
    const schedule = await scheduleFor(
      ctx,
      staff,
      todayInIndia(),
      CHECK_UPCOMING,
    );
    const payday = schedule.paydays.find((p) => p.key === args.paydayKey);
    if (payday === undefined || !payday.holdable)
      throw appError("NOT_FOUND", "That pay isn't on hold.");
    const existing = await ctx.db
      .query("paydayOverrides")
      .withIndex("by_payday", (q) => q.eq("paydayKey", args.paydayKey))
      .unique();
    if (args.release) {
      if (existing) await ctx.db.patch(existing._id, { release: true });
      else
        await ctx.db.insert("paydayOverrides", {
          staffId: staff._id,
          paydayKey: args.paydayKey,
          release: true,
          updatedBy: ctx.admin.userId,
          updatedAt: Date.now(),
        });
    } else if (existing) {
      if (existing.dueDate === undefined && existing.amount === undefined)
        await ctx.db.delete(existing._id);
      else await ctx.db.patch(existing._id, { release: undefined });
    }
    await writeAudit(ctx, {
      organizationId: staff.organizationId,
      actorUserId: ctx.admin.userId,
      action: args.release ? "payday.hold_released" : "payday.held",
      entityType: "paydayOverrides",
      entityId: existing?._id ?? args.paydayKey,
      staffId: staff._id,
      metadata: { paydayKey: args.paydayKey, amount: payday.net },
    });
    return null;
  },
});

/**
 * Rolling reserve: "Add reserve to payout". The old reserve still held (the
 * Joining Reserve and reserve periods from before the move) is paid with
 * this payday; from then on the person has the rolling reserve. `add: false`
 * takes it off again (refused if that payday would then be overpaid).
 */
export const addReserve = adminMutation({
  args: {
    staffId: v.id("staff"),
    paydayKey: v.string(),
    add: v.boolean(),
  },
  handler: async (ctx, args) => {
    const staff = await loadStaff(ctx, ctx.admin, args.staffId);
    if (staff.status !== "active")
      throw appError(
        "CONFLICT",
        "This person has left. Their record can't be changed.",
      );
    if (staff.rollingFrom === undefined)
      throw appError(
        "CONFLICT",
        "This is for the rolling reserve, which hasn't started for them.",
      );
    const schedule = await scheduleFor(
      ctx,
      staff,
      todayInIndia(),
      CHECK_UPCOMING,
    );
    const payday = schedule.paydays.find((p) => p.key === args.paydayKey);
    if (payday === undefined)
      throw appError("NOT_FOUND", "That payday wasn't found.");
    if (args.add) {
      if (staff.lastWorkingDay !== undefined)
        throw appError(
          "CONFLICT",
          "A last working day is set: the reserve is paid with the final settlement.",
        );
      // Already on another payday: moved here (refused if that one would
      // then be overpaid).
      const moving =
        staff.reserveFoldKey !== undefined &&
        staff.reserveFoldKey !== args.paydayKey;
      if (!moving && schedule.oldReserveHeld <= 0)
        throw appError("CONFLICT", "No reserve is held for them.");
      if (payday.override?.amount != null)
        throw appError(
          "CONFLICT",
          "This payday has a fixed amount. Remove it first (Edit), or choose another payday.",
        );
      if (payday.status === "paid" || payday.status === "on_hold")
        throw appError("CONFLICT", "Choose a payday that isn't paid yet.");
      await withMoneyCheck(ctx, staff, () =>
        ctx.db.patch(staff._id, { reserveFoldKey: args.paydayKey }),
      );
    } else {
      if (staff.reserveFoldKey !== args.paydayKey)
        throw appError("CONFLICT", "The reserve isn't on that payday.");
      await withMoneyCheck(ctx, staff, async () => {
        await ctx.db.patch(staff._id, { reserveFoldKey: undefined });
      });
    }
    await writeAudit(ctx, {
      organizationId: staff.organizationId,
      actorUserId: ctx.admin.userId,
      action: args.add
        ? "reserve.added_to_payout"
        : "reserve.removed_from_payout",
      entityType: "staff",
      entityId: staff._id,
      staffId: staff._id,
      metadata: {
        paydayKey: args.paydayKey,
        amount: args.add
          ? schedule.oldReserveHeld ||
            Math.round(
              schedule.paydays.find((p) => p.key === staff.reserveFoldKey)
                ?.reserveIncluded ?? 0,
            )
          : payday.reserveIncluded,
        movedFrom:
          args.add && staff.reserveFoldKey !== args.paydayKey
            ? (staff.reserveFoldKey ?? null)
            : null,
      },
    });
    return null;
  },
});

/** Loads an active staff member (left: nothing can change). */
async function activeStaff(
  ctx: Parameters<typeof loadStaff>[0],
  admin: Parameters<typeof loadStaff>[1],
  staffId: Parameters<typeof loadStaff>[2],
) {
  const staff = await loadStaff(ctx, admin, staffId);
  if (staff.status !== "active")
    throw appError(
      "CONFLICT",
      "This person has left. Their record can't be changed.",
    );
  return staff;
}

/**
 * "Hold pay": all their unpaid pay waits for a decision (each payday can
 * still be released) and their attendance can't be marked. Off: back to normal.
 */
export const setPayHold = adminMutation({
  args: { staffId: v.id("staff"), hold: v.boolean() },
  handler: async (ctx, args) => {
    const staff = await activeStaff(ctx, ctx.admin, args.staffId);
    if (args.hold === (staff.payHeldSince !== undefined)) return null;
    await ctx.db.patch(staff._id, {
      payHeldSince: args.hold ? todayInIndia() : undefined,
    });
    await writeAudit(ctx, {
      organizationId: staff.organizationId,
      actorUserId: ctx.admin.userId,
      action: args.hold ? "staff.pay_held" : "staff.pay_hold_removed",
      entityType: "staff",
      entityId: staff._id,
      staffId: staff._id,
      metadata: { since: staff.payHeldSince ?? null },
    });
    return null;
  },
});

/**
 * "Hold back": takes `amount` off a payday that isn't paid yet; it's owed
 * again once added to a payout ("Add held back to payout"), else with the
 * final settlement.
 */
export const holdBack = adminMutation({
  args: {
    staffId: v.id("staff"),
    paydayKey: v.string(),
    amount: v.number(),
    note: v.string(),
  },
  handler: async (ctx, args) => {
    const staff = await activeStaff(ctx, ctx.admin, args.staffId);
    const amount = amountSchema.safeParse(args.amount);
    if (!amount.success)
      throw appError("INVALID_INPUT", amount.error.issues[0].message);
    const note = noteSchema.safeParse(args.note);
    if (!note.success)
      throw appError("INVALID_INPUT", note.error.issues[0].message);
    const schedule = await scheduleFor(
      ctx,
      staff,
      todayInIndia(),
      CHECK_UPCOMING,
    );
    const payday = schedule.paydays.find((p) => p.key === args.paydayKey);
    if (payday === undefined)
      throw appError("NOT_FOUND", "That payday wasn't found.");
    if (payday.override?.amount != null)
      throw appError(
        "CONFLICT",
        "This payday has a fixed amount. Remove it first (Edit), or choose another payday.",
      );
    if (amount.data > payday.outstanding)
      throw appError(
        "INVALID_INPUT",
        `At most ₹${payday.outstanding.toLocaleString("en-IN")} is left to pay on that payday.`,
      );
    const id = await withMoneyCheck(ctx, staff, () =>
      ctx.db.insert("holdBacks", {
        staffId: staff._id,
        amount: amount.data,
        note: note.data,
        paydayKey: args.paydayKey,
        createdBy: ctx.admin.userId,
        createdAt: Date.now(),
      }),
    );
    await writeAudit(ctx, {
      organizationId: staff.organizationId,
      actorUserId: ctx.admin.userId,
      action: "hold_back.added",
      entityType: "holdBacks",
      entityId: id,
      staffId: staff._id,
      metadata: { paydayKey: args.paydayKey, amount: amount.data },
    });
    return id;
  },
});

/** Removes money held back (not added to a payout yet): it's owed on its payday again. */
export const removeHoldBack = adminMutation({
  args: { holdBackId: v.id("holdBacks") },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.holdBackId);
    if (row === null) throw appError("NOT_FOUND");
    const staff = await activeStaff(ctx, ctx.admin, row.staffId);
    if (row.releasedKey)
      throw appError(
        "CONFLICT",
        "It was added to a payout. Take it off that payout first.",
      );
    await withMoneyCheck(ctx, staff, () => ctx.db.delete(row._id));
    await writeAudit(ctx, {
      organizationId: staff.organizationId,
      actorUserId: ctx.admin.userId,
      action: "hold_back.removed",
      entityType: "holdBacks",
      entityId: row._id,
      staffId: staff._id,
      metadata: { paydayKey: row.paydayKey, amount: row.amount },
    });
    return null;
  },
});

/**
 * "Add held back to payout": everything held back and not paid yet is paid
 * with this payday. `add: false` takes it off again (refused if that payday
 * would then be overpaid).
 */
export const addHeldBack = adminMutation({
  args: { staffId: v.id("staff"), paydayKey: v.string(), add: v.boolean() },
  handler: async (ctx, args) => {
    const staff = await activeStaff(ctx, ctx.admin, args.staffId);
    const schedule = await scheduleFor(
      ctx,
      staff,
      todayInIndia(),
      CHECK_UPCOMING,
    );
    const payday = schedule.paydays.find((p) => p.key === args.paydayKey);
    if (payday === undefined)
      throw appError("NOT_FOUND", "That payday wasn't found.");
    const rows = await ctx.db
      .query("holdBacks")
      .withIndex("by_staff", (q) => q.eq("staffId", staff._id))
      .collect();
    const open = new Set(schedule.holdBacks.map((h) => h.id));
    let amount = 0;
    if (args.add) {
      if (staff.lastWorkingDay !== undefined)
        throw appError(
          "CONFLICT",
          "A last working day is set: it's paid with the final settlement.",
        );
      if (payday.status === "paid" || payday.status === "on_hold")
        throw appError("CONFLICT", "Choose a payday that isn't paid yet.");
      if (payday.override?.amount != null)
        throw appError(
          "CONFLICT",
          "This payday has a fixed amount. Remove it first (Edit), or choose another payday.",
        );
      for (const r of rows)
        if (open.has(r._id) && r.paydayKey !== args.paydayKey) {
          await ctx.db.patch(r._id, { releasedKey: args.paydayKey });
          amount += r.amount;
        }
      if (amount === 0)
        throw appError("CONFLICT", "Nothing is held back for them.");
    } else {
      await withMoneyCheck(ctx, staff, async () => {
        for (const r of rows)
          if (r.releasedKey === args.paydayKey) {
            await ctx.db.patch(r._id, { releasedKey: undefined });
            amount += r.amount;
          }
      });
      if (amount === 0)
        throw appError("CONFLICT", "Nothing held back is on that payday.");
    }
    await writeAudit(ctx, {
      organizationId: staff.organizationId,
      actorUserId: ctx.admin.userId,
      action: args.add ? "hold_back.paid" : "hold_back.unpaid",
      entityType: "staff",
      entityId: staff._id,
      staffId: staff._id,
      metadata: { paydayKey: args.paydayKey, amount },
    });
    return null;
  },
});
