/**
 * Edits to money already recorded (payments, adjustments, reserve periods,
 * payday changes) may touch any period, paid or not. The one thing they may
 * not do is leave more paid on a payday than it now owes: `withMoneyCheck`
 * makes the change, works the schedule out again and, if any payday, reserve
 * payout or final settlement ends up overpaid where it wasn't before, throws,
 * which undoes the whole change.
 */
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { appError } from "./errors";
import type { Schedule } from "./payroll";
import { scheduleFor } from "./staffData";
import { todayInIndia } from "./time";

/** Enough paydays ahead to cover money recorded for far-off paydays. */
export const CHECK_UPCOMING = 60;

const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
/** "2026-12-14" → "14 Dec 2026". */
export const dayLabel = (date: string) => {
  const [y, m, d] = date.split("-").map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
};

type Balance = { label: string; net: number; paid: number };

export function balancesOf(schedule: Schedule): Map<string, Balance> {
  const map = new Map<string, Balance>();
  for (const p of schedule.paydays)
    map.set(p.key, {
      label: `the payday of ${dayLabel(p.dueDate)}`,
      net: p.net,
      paid: p.paid,
    });
  for (const p of schedule.reservePayouts)
    map.set(p.key, {
      label: "the reserve payout",
      net: p.amount,
      paid: p.paid,
    });
  const s = schedule.settlement;
  if (s)
    map.set(s.key, {
      label: "the final settlement",
      net: s.extrasNet,
      paid: s.extrasPaid,
    });
  return map;
}

const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;

export async function withMoneyCheck<T>(
  ctx: MutationCtx,
  staff: Doc<"staff">,
  change: () => Promise<T>,
): Promise<T> {
  const today = todayInIndia();
  const before = balancesOf(
    await scheduleFor(ctx, staff, today, CHECK_UPCOMING),
  );
  const result = await change();
  const fresh = (await ctx.db.get(staff._id)) ?? staff;
  const after = balancesOf(
    await scheduleFor(ctx, fresh, today, CHECK_UPCOMING),
  );
  for (const [key, b] of after) {
    const over = b.paid - b.net;
    if (over <= 0) continue;
    const was = before.get(key);
    if (was !== undefined && was.paid - was.net >= over) continue;
    throw appError(
      "CONFLICT",
      `${rupees(b.paid)} is already paid for ${b.label}, more than the ${rupees(b.net)} it would owe after this change. Change or remove that payment first.`,
    );
  }
  return result;
}
