import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { addRealDays } from "./companyCalendar";
import { payoutSummary } from "./payout";
import type { Payday, Schedule } from "./payroll";
import { allStaff, scheduleFor } from "./staffData";

/** One payday as the admin payroll screens show it (admin only: includes cycle details). */
const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
/** "2027-01-10" → "10 Jan". */
const dayMonth = (date: string) =>
  `${Number(date.slice(8))} ${MONTHS[Number(date.slice(5, 7)) - 1]}`;

function reserveNoteFor(
  staff: Doc<"staff">,
  p: Payday,
  schedule?: Pick<Schedule, "oldReserveHeld" | "paydays" | "rolling">,
): string | null {
  if (staff.rollingFrom === undefined || schedule === undefined) return null;
  if (staff.reserveFoldKey === p.key) return null;
  if (staff.status !== "active") return "They have left.";
  if (staff.lastWorkingDay !== undefined)
    return "A last working day is set: any reserve held is paid with the final settlement.";
  if (p.status === "on_hold") return "This payday is on hold.";
  if (p.override?.amount != null)
    return "This payday has a fixed amount. Remove it (Edit) to add the reserve.";
  if (schedule.oldReserveHeld > 0) return null;
  const rolling = schedule.rolling;
  const next = rolling
    ? ` Their reserve now is ${dayMonth(rolling.startDate)} – ${dayMonth(rolling.endDate)}${rolling.dueDate ? `, paid with that month's salary on ${dayMonth(rolling.dueDate)}` : ""}.`
    : "";
  if (staff.reserveFoldKey) {
    const at = schedule.paydays.find((x) => x.key === staff.reserveFoldKey);
    if (at && at.status !== "paid") return null; // it can be moved here
    return `The Joining Reserve was paid with the payday of ${at ? dayMonth(at.dueDate) : "another payday"}.${next}`;
  }
  return `No Joining Reserve is held (paid, forfeited, or none).${next}`;
}

export function paydayRow(
  staff: Doc<"staff">,
  p: Payday,
  today: string,
  schedule?: Pick<
    Schedule,
    "oldReserveHeld" | "heldBack" | "holdBacks" | "paydays" | "rolling"
  >,
) {
  const canTakeReserve =
    staff.status === "active" &&
    staff.lastWorkingDay === undefined &&
    p.status !== "paid" &&
    p.status !== "on_hold" &&
    p.override?.amount == null;
  const foldedElsewhere =
    staff.reserveFoldKey && staff.reserveFoldKey !== p.key
      ? (schedule?.paydays.find((x) => x.key === staff.reserveFoldKey) ?? null)
      : null;
  return {
    kind: "payday" as const,
    staffId: staff._id,
    /** Still works here: their paydays can be changed. */
    editable: staff.status === "active",
    name: staff.name,
    department: staff.department,
    propertyId: staff.propertyId,
    /** Where to send the money (UPI / bank), if known. */
    payTo: payoutSummary(staff.payout),
    key: p.key,
    dueDate: p.dueDate,
    /** The latest payment against it, if any. */
    lastPaidOn: lastPaidOn(p.payments),
    payModeLabel: p.payModeLabel,
    cycleStartDate: p.cycleStartDate,
    cycleEndDate: p.cycleEndDate,
    isFinal: p.isFinal,
    cycleDays: p.tally.days,
    paidDays: p.tally.paidDays,
    counts: p.tally.counts,
    unmarkedDates: p.tally.unmarkedDates,
    fullEarning: p.fullEarning,
    earning: p.earning,
    absentDeduction: p.absentDeduction,
    halfDayDeduction: p.halfDayDeduction,
    bonus: p.bonus,
    deduction: p.deduction,
    advance: p.advance,
    /** Reserve held before the move to the rolling reserve, paid with this payday. */
    reserveIncluded: Math.round(p.reserveIncluded),
    /** Rolling reserve: the old reserve still held, which "Add reserve to payout" adds here (0: none, or not this payday). */
    reserveToAdd: canTakeReserve
      ? (schedule?.oldReserveHeld ?? 0) ||
        Math.round(foldedElsewhere?.reserveIncluded ?? 0)
      : 0,
    /** The reserve is on another payday (this date): adding it here moves it. */
    reserveMovesFrom:
      canTakeReserve && foldedElsewhere ? foldedElsewhere.dueDate : null,
    /** The old reserve was added to this payday (it can be taken off again). */
    reserveAdded: staff.reserveFoldKey === p.key,
    /** Rolling reserve: why "Add reserve to payout" can't be used here (null: it can, or it doesn't apply). */
    reserveNote: reserveNoteFor(staff, p, schedule),
    /** Held back from this payday, to be paid later. */
    heldBack: p.heldBack,
    /** Held back earlier, paid with this payday ("Take held back off" undoes it). */
    heldBackPaid: p.heldBackPaid,
    /** Held back on other paydays, which "Add held back to payout" adds here. */
    heldBackToAdd: canTakeReserve
      ? (schedule?.holdBacks ?? [])
          .filter((h) => h.paydayKey !== p.key)
          .reduce((a, h) => a + h.amount, 0)
      : 0,
    /** A leaver's payday that waits for the admin's decision (rolling reserve). */
    holdable: p.holdable,
    net: p.net,
    /** Before any admin change to the payday. */
    computedNet: p.computedNet,
    computedDueDate: p.computedDueDate,
    /** The admin's change to this payday (date and/or fixed amount), if any. */
    override: p.override,
    paid: p.paid,
    outstanding: p.outstanding,
    status: p.status,
    overdue: p.dueDate < today && p.outstanding > 0 && p.status !== "on_hold",
  };
}

export type PaydayRow = ReturnType<typeof paydayRow>;

const lastPaidOn = (payments: { paidOn: string }[]) =>
  payments.reduce<string | null>(
    (latest, p) => (latest === null || p.paidOn > latest ? p.paidOn : latest),
    null,
  );

export function settlementRow(
  staff: Doc<"staff">,
  schedule: Schedule,
  today: string,
) {
  const s = schedule.settlement!;
  return {
    kind: "final" as const,
    staffId: staff._id,
    name: staff.name,
    department: staff.department,
    propertyId: staff.propertyId,
    /** Where to send the money (UPI / bank), if known. */
    payTo: payoutSummary(staff.payout),
    key: s.key,
    dueDate: s.dueDate,
    lastPaidOn: lastPaidOn(s.payments),
    reserveAmount: s.reserveAmount,
    heldBack: s.heldBack,
    unsettledTotal: s.unsettledTotal,
    net: s.extrasNet,
    paid: s.extrasPaid,
    outstanding: s.extrasOutstanding,
    status:
      s.extrasOutstanding <= 0
        ? ("paid" as const)
        : s.extrasPaid > 0
          ? ("partially_paid" as const)
          : ("due" as const),
    overdue: s.dueDate < today && s.extrasOutstanding > 0,
  };
}

export type SettlementRow = ReturnType<typeof settlementRow>;

/** Everyone's schedules (active staff, and leavers with anything left to settle). */
export async function allSchedules(
  ctx: Pick<QueryCtx, "db">,
  admin: Parameters<typeof allStaff>[1],
  today: string,
) {
  const result: { staff: Doc<"staff">; schedule: Schedule }[] = [];
  for (const staff of await allStaff(ctx, admin)) {
    const schedule = await scheduleFor(ctx, staff, today, 2);
    if (staff.status === "exited") {
      const owed =
        schedule.paydays.some((p) => p.outstanding !== 0) ||
        (schedule.settlement?.extrasOutstanding ?? 0) !== 0;
      if (!owed) continue;
    }
    result.push({ staff, schedule });
  }
  return result;
}

/** Paydays not fully paid that are due, or due within `days`. */
export function openPaydays(
  entries: { staff: Doc<"staff">; schedule: Schedule }[],
  today: string,
  days: number,
) {
  const until = addRealDays(today, days);
  const rows: (PaydayRow | SettlementRow)[] = [];
  for (const { staff, schedule } of entries) {
    for (const p of schedule.paydays) {
      if (p.status === "paid" || p.dueDate > until) continue;
      rows.push(paydayRow(staff, p, today, schedule));
    }
    if (schedule.settlement && schedule.settlement.extrasOutstanding !== 0)
      rows.push(settlementRow(staff, schedule, today));
  }
  return rows.sort(
    (a, b) =>
      a.dueDate.localeCompare(b.dueDate) || a.name.localeCompare(b.name),
  );
}

/** First and last day of the real calendar month containing `date` ("YYYY-MM-DD"). */
export function monthBounds(date: string): { start: string; end: string } {
  const [y, m] = date.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return {
    start: `${date.slice(0, 7)}-01`,
    end: `${date.slice(0, 7)}-${String(last).padStart(2, "0")}`,
  };
}

const daysBetween = (a: string, b: string) =>
  Math.round(
    (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000,
  );

/**
 * Every payday (and final settlement) due between `from` and `to`, paid or
 * not, for the staff a screen covers (including people who have left);
 * what's owed now whatever its date; and this calendar month's totals:
 * due (net payable), still pending, and paid (payments made this month).
 */
export async function paydaysBetween(
  ctx: Pick<QueryCtx, "db">,
  admin: Parameters<typeof allStaff>[1],
  today: string,
  from: string,
  to: string,
) {
  const month = monthBounds(today);
  const reach = [to, month.end].sort().at(-1)!;
  // Enough future paydays to reach the end of the range (16-day cycles are the shortest).
  const upcoming = Math.min(
    Math.max(Math.ceil(daysBetween(today, reach) / 15) + 2, 2),
    60,
  );
  const rows: (PaydayRow | SettlementRow)[] = [];
  const owedNow: (PaydayRow | SettlementRow)[] = [];
  /** Rolling reserve: old reserves still held, shown on their own (never due). */
  const oldReserves: {
    staffId: Doc<"staff">["_id"];
    name: string;
    propertyId: Doc<"staff">["propertyId"];
    amount: number;
    /** Held back from paydays (not added to a payout yet). */
    heldBack: number;
  }[] = [];
  const figures = {
    due: 0,
    pending: 0,
    paid: 0,
    tickets: 0,
    paidTickets: 0,
    /** Leavers' pay on hold (any date): not counted as pending until released. */
    onHold: 0,
  };
  const inMonth = (d: string) => d >= month.start && d <= month.end;
  for (const staff of await allStaff(ctx, admin)) {
    const schedule = await scheduleFor(ctx, staff, today, upcoming);
    const lines: (PaydayRow | SettlementRow)[] = schedule.paydays.map((p) =>
      paydayRow(staff, p, today, schedule),
    );
    if (schedule.settlement && schedule.settlement.extrasNet !== 0)
      lines.push(settlementRow(staff, schedule, today));
    figures.onHold += schedule.onHold;
    if (
      (schedule.oldReserveHeld > 0 || schedule.heldBack > 0) &&
      staff.status === "active"
    )
      oldReserves.push({
        staffId: staff._id,
        name: staff.name,
        propertyId: staff.propertyId,
        amount: schedule.oldReserveHeld,
        heldBack: schedule.heldBack,
      });
    for (const row of lines) {
      const held = row.status === "on_hold";
      if (row.dueDate >= from && row.dueDate <= to) rows.push(row);
      if (row.dueDate <= today && row.outstanding > 0 && !held)
        owedNow.push(row);
      if (inMonth(row.dueDate)) {
        figures.due += row.net;
        if (!held) figures.pending += Math.max(row.outstanding, 0);
        figures.tickets += 1;
        if (row.outstanding <= 0) figures.paidTickets += 1;
      }
    }
    const payments = [
      ...schedule.paydays.flatMap((p) => p.payments),
      ...(schedule.settlement?.payments ?? []),
    ];
    for (const pay of payments)
      if (pay.mode !== "opening" && inMonth(pay.paidOn))
        figures.paid += pay.amount;
  }
  const byDate = (a: PaydayRow | SettlementRow, b: PaydayRow | SettlementRow) =>
    a.dueDate.localeCompare(b.dueDate) || a.name.localeCompare(b.name);
  return {
    month: { ...month, ...figures },
    rows: rows.sort(byDate),
    owedNow: owedNow.sort(byDate),
    oldReserves: oldReserves.sort((a, b) => a.name.localeCompare(b.name)),
  };
}
