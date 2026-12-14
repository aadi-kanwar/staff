/** Admin: advances, deductions and bonuses, each settling against one payday. */
import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { writeAudit } from "./lib/audit";
import { appError } from "./lib/errors";
import { CHECK_UPCOMING, withMoneyCheck } from "./lib/moneyGuard";
import { adminMutation } from "./lib/functions";
import { amountSchema, isoDateSchema, noteSchema } from "./lib/inputRules";
import type { Schedule } from "./lib/payroll";
import { loadStaff, scheduleFor } from "./lib/staffData";
import { todayInIndia } from "./lib/time";
import { vAdjustmentType } from "./lib/validators";

/**
 * An adjustment can settle against any payday, paid or not, or the final
 * settlement. (On a paid payday a bonus is owed on top; a deduction is
 * refused if more is already paid than the payday would then owe.)
 */
function validTarget(schedule: Schedule, key: string): boolean {
  if (schedule.settlement?.key === key) return true;
  return schedule.paydays.some((p) => p.key === key);
}

function checkFields(args: { amount: number; note: string; date: string }) {
  const amount = amountSchema.safeParse(args.amount);
  if (!amount.success)
    throw appError("INVALID_INPUT", amount.error.issues[0]?.message);
  const note = noteSchema
    .min(1, "Add a note; staff will see it.")
    .safeParse(args.note);
  if (!note.success)
    throw appError("INVALID_INPUT", note.error.issues[0]?.message);
  if (!isoDateSchema.safeParse(args.date).success)
    throw appError("INVALID_DATE");
  return { amount: amount.data, note: note.data };
}

function requireActive(staff: Doc<"staff">) {
  if (staff.status !== "active")
    throw appError(
      "CONFLICT",
      "This person has left. Their record can't be changed.",
    );
}

export const add = adminMutation({
  args: {
    staffId: v.id("staff"),
    type: vAdjustmentType,
    amount: v.number(),
    note: v.string(),
    date: v.string(),
    paydayKey: v.string(),
  },
  handler: async (ctx, args) => {
    const staff = await loadStaff(ctx, ctx.admin, args.staffId);
    requireActive(staff);
    const { amount, note } = checkFields(args);
    const schedule = await scheduleFor(
      ctx,
      staff,
      todayInIndia(),
      CHECK_UPCOMING,
    );
    if (!validTarget(schedule, args.paydayKey))
      throw appError("INVALID_INPUT", "Choose one of their paydays.");
    const adjustmentId = await withMoneyCheck(ctx, staff, () =>
      ctx.db.insert("adjustments", {
        staffId: staff._id,
        type: args.type,
        amount: amount,
        note: note,
        date: args.date,
        paydayKey: args.paydayKey,
        createdBy: ctx.admin.userId,
        createdAt: Date.now(),
      }),
    );
    await writeAudit(ctx, {
      organizationId: staff.organizationId,
      actorUserId: ctx.admin.userId,
      action: "adjustment.added",
      entityType: "adjustments",
      entityId: adjustmentId,
      staffId: staff._id,
      metadata: {
        type: args.type,
        amount: amount,
        paydayKey: args.paydayKey,
        note: note,
      },
    });
    return adjustmentId;
  },
});

export const remove = adminMutation({
  args: { adjustmentId: v.id("adjustments") },
  handler: async (ctx, { adjustmentId }) => {
    const adjustment = await ctx.db.get(adjustmentId);
    if (adjustment === null) throw appError("NOT_FOUND");
    const staff = await loadStaff(ctx, ctx.admin, adjustment.staffId);
    requireActive(staff);
    await withMoneyCheck(ctx, staff, () => ctx.db.delete(adjustmentId));
    await writeAudit(ctx, {
      organizationId: staff.organizationId,
      actorUserId: ctx.admin.userId,
      action: "adjustment.removed",
      entityType: "adjustments",
      entityId: adjustmentId,
      staffId: staff._id,
      metadata: {
        type: adjustment.type,
        amount: adjustment.amount,
        paydayKey: adjustment.paydayKey,
        note: adjustment.note,
      },
    });
    return null;
  },
});

/**
 * Corrects an adjustment on any payday, paid or not: type, amount, note,
 * date, or the payday it settles on. Refused if it would leave more paid on
 * a payday than it owes. The old values stay in the audit log.
 */
export const update = adminMutation({
  args: {
    adjustmentId: v.id("adjustments"),
    type: vAdjustmentType,
    amount: v.number(),
    note: v.string(),
    date: v.string(),
    paydayKey: v.string(),
  },
  handler: async (ctx, args) => {
    const adjustment = await ctx.db.get(args.adjustmentId);
    if (adjustment === null) throw appError("NOT_FOUND");
    const staff = await loadStaff(ctx, ctx.admin, adjustment.staffId);
    requireActive(staff);
    const { amount, note } = checkFields(args);
    if (args.paydayKey !== adjustment.paydayKey) {
      const schedule = await scheduleFor(
        ctx,
        staff,
        todayInIndia(),
        CHECK_UPCOMING,
      );
      if (!validTarget(schedule, args.paydayKey))
        throw appError("INVALID_INPUT", "Choose one of their paydays.");
    }
    const next = {
      type: args.type,
      amount,
      note,
      date: args.date,
      paydayKey: args.paydayKey,
    };
    await withMoneyCheck(ctx, staff, () => ctx.db.patch(adjustment._id, next));
    await writeAudit(ctx, {
      organizationId: staff.organizationId,
      actorUserId: ctx.admin.userId,
      action: "adjustment.updated",
      entityType: "adjustments",
      entityId: adjustment._id,
      staffId: staff._id,
      metadata: {
        before: {
          type: adjustment.type,
          amount: adjustment.amount,
          note: adjustment.note,
          date: adjustment.date,
          paydayKey: adjustment.paydayKey,
        },
        after: next,
      },
    });
    return null;
  },
});
