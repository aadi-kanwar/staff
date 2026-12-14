/** Admin: payments against paydays. Partial payments are allowed; overpaying isn't. */
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { notifyPayment } from "./notifications";
import { writeAudit } from "./lib/audit";
import { appError } from "./lib/errors";
import { balancesOf, CHECK_UPCOMING, withMoneyCheck } from "./lib/moneyGuard";
import { adminMutation, type AdminViewer } from "./lib/functions";
import { amountSchema, isoDateSchema, noteSchema } from "./lib/inputRules";
import type { Schedule } from "./lib/payroll";
import { loadStaff, scheduleFor } from "./lib/staffData";
import { todayInIndia } from "./lib/time";
import { vPaymentMode, vStoredPaymentMode } from "./lib/validators";

const vItem = v.object({
  staffId: v.id("staff"),
  paydayKey: v.string(),
  amount: v.number(),
  paidOn: v.string(),
  mode: vPaymentMode,
  note: v.optional(v.string()),
});
type Item = typeof vItem.type;

/** What's still owed on `key`, or throws if it isn't one of this person's paydays. */
function outstandingOf(schedule: Schedule, key: string): number {
  if (schedule.settlement?.key === key)
    return schedule.settlement.extrasOutstanding;
  const payout = schedule.reservePayouts.find((p) => p.key === key);
  if (payout !== undefined) return payout.outstanding;
  const payday = schedule.paydays.find((p) => p.key === key);
  if (payday === undefined)
    throw appError("NOT_FOUND", "That payday wasn't found.");
  return payday.outstanding;
}

async function recordAll(
  ctx: Pick<MutationCtx, "db" | "scheduler">,
  admin: AdminViewer,
  items: Item[],
) {
  const actor = admin.userId;
  if (items.length === 0 || items.length > 200)
    throw appError("INVALID_INPUT", "Choose between 1 and 200 payments.");
  const today = todayInIndia();
  const schedules = new Map<
    Id<"staff">,
    { staff: Doc<"staff">; schedule: Schedule }
  >();
  const used = new Map<string, number>();
  const ids: Id<"payments">[] = [];
  for (const item of items) {
    const amount = amountSchema.safeParse(item.amount);
    if (!amount.success)
      throw appError("INVALID_INPUT", amount.error.issues[0]?.message);
    if (!isoDateSchema.safeParse(item.paidOn).success)
      throw appError("INVALID_DATE");
    if (item.paidOn > today)
      throw appError(
        "INVALID_DATE",
        "The payment date can't be in the future.",
      );
    const note = item.note?.trim() ? noteSchema.safeParse(item.note) : null;
    if (note && !note.success)
      throw appError("INVALID_INPUT", note.error.issues[0]?.message);
    let entry = schedules.get(item.staffId);
    if (!entry) {
      const staff = await loadStaff(ctx, admin, item.staffId);
      entry = { staff, schedule: await scheduleFor(ctx, staff, today) };
      schedules.set(item.staffId, entry);
    }
    const left =
      outstandingOf(entry.schedule, item.paydayKey) -
      (used.get(item.paydayKey) ?? 0);
    if (amount.data > left) {
      throw appError(
        "INVALID_INPUT",
        left <= 0
          ? `Nothing is owed on that payday for ${entry.staff.name}.`
          : `That's more than the ₹${left.toLocaleString("en-IN")} still owed to ${entry.staff.name} for that payday.`,
      );
    }
    used.set(item.paydayKey, (used.get(item.paydayKey) ?? 0) + amount.data);
    const paymentId = await ctx.db.insert("payments", {
      staffId: item.staffId,
      paydayKey: item.paydayKey,
      amount: amount.data,
      paidOn: item.paidOn,
      mode: item.mode,
      note: note?.data || undefined,
      recordedBy: actor,
      recordedAt: Date.now(),
    });
    await writeAudit(ctx, {
      organizationId: entry.staff.organizationId,
      actorUserId: actor,
      action: "payment.recorded",
      entityType: "payments",
      entityId: paymentId,
      staffId: item.staffId,
      metadata: {
        paydayKey: item.paydayKey,
        amount: amount.data,
        paidOn: item.paidOn,
        mode: item.mode,
      },
    });
    ids.push(paymentId);
    await notifyPayment(ctx, entry.staff, {
      amount: amount.data,
      paidOn: item.paidOn,
      paydayDate:
        entry.schedule.paydays.find((p) => p.key === item.paydayKey)?.dueDate ??
        null,
      remaining: left - amount.data,
    });
  }
  return ids;
}

export const record = adminMutation({
  args: vItem.fields,
  handler: async (ctx, args) => (await recordAll(ctx, ctx.admin, [args]))[0],
});

/** Several payments at once (e.g. everyone due this week). All or nothing. */
export const recordMany = adminMutation({
  args: { items: v.array(vItem) },
  handler: async (ctx, { items }) => ({
    recorded: (await recordAll(ctx, ctx.admin, items)).length,
  }),
});

/** Removes a payment entered by mistake (kept in the audit log). */
export const remove = adminMutation({
  args: { paymentId: v.id("payments") },
  handler: async (ctx, { paymentId }) => {
    const payment = await ctx.db.get(paymentId);
    if (payment === null) throw appError("NOT_FOUND");
    const staff = await loadStaff(ctx, ctx.admin, payment.staffId);
    if (staff.status !== "active")
      throw appError(
        "CONFLICT",
        "This person has left. Their payments can't be changed.",
      );
    await ctx.db.delete(paymentId);
    await writeAudit(ctx, {
      organizationId: staff.organizationId,
      actorUserId: ctx.admin.userId,
      action: "payment.removed",
      entityType: "payments",
      entityId: paymentId,
      staffId: staff._id,
      metadata: {
        paydayKey: payment.paydayKey,
        amount: payment.amount,
        paidOn: payment.paidOn,
        mode: payment.mode,
      },
    });
    return null;
  },
});

/**
 * Corrects a recorded payment, for any period (paid or not): its amount,
 * date, method, note, or the payday it counts towards. Refused if it would
 * leave more paid on a payday than it owes. The old values stay in the audit log.
 */
export const update = adminMutation({
  args: {
    paymentId: v.id("payments"),
    paydayKey: v.string(),
    amount: v.number(),
    paidOn: v.string(),
    /** "opening" only for a payment already recorded as paid before the app. */
    mode: vStoredPaymentMode,
    note: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const payment = await ctx.db.get(args.paymentId);
    if (payment === null) throw appError("NOT_FOUND");
    const staff = await loadStaff(ctx, ctx.admin, payment.staffId);
    if (staff.status !== "active")
      throw appError(
        "CONFLICT",
        "This person has left. Their payments can't be changed.",
      );
    if (args.mode === "opening" && payment.mode !== "opening")
      throw appError("INVALID_INPUT", "Choose cash, UPI or bank transfer.");
    const amount = amountSchema.safeParse(args.amount);
    if (!amount.success)
      throw appError("INVALID_INPUT", amount.error.issues[0]?.message);
    if (!isoDateSchema.safeParse(args.paidOn).success)
      throw appError("INVALID_DATE");
    const today = todayInIndia();
    if (args.paidOn > today)
      throw appError(
        "INVALID_DATE",
        "The payment date can't be in the future.",
      );
    const note = args.note?.trim() ? noteSchema.safeParse(args.note) : null;
    if (note && !note.success)
      throw appError("INVALID_INPUT", note.error.issues[0]?.message);
    if (args.paydayKey !== payment.paydayKey) {
      const schedule = await scheduleFor(ctx, staff, today, CHECK_UPCOMING);
      if (!balancesOf(schedule).has(args.paydayKey))
        throw appError("NOT_FOUND", "That payday wasn't found.");
    }
    const next = {
      paydayKey: args.paydayKey,
      amount: amount.data,
      paidOn: args.paidOn,
      mode: args.mode,
      note: note?.data || undefined,
    };
    await withMoneyCheck(ctx, staff, () => ctx.db.patch(payment._id, next));
    await writeAudit(ctx, {
      organizationId: staff.organizationId,
      actorUserId: ctx.admin.userId,
      action: "payment.updated",
      entityType: "payments",
      entityId: payment._id,
      staffId: staff._id,
      metadata: {
        before: {
          paydayKey: payment.paydayKey,
          amount: payment.amount,
          paidOn: payment.paidOn,
          mode: payment.mode,
          note: payment.note,
        },
        after: next,
      },
    });
    return null;
  },
});
