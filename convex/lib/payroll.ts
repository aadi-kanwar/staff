/**
 * The payroll engine. Pure: it takes one person's salary terms, attendance,
 * adjustments and payments, plus "today", and computes every payday. Paydays
 * are never stored; they're derived here every time, so an attendance
 * correction or a salary revision is reflected everywhere at once.
 *
 * All maths runs on the 30-day company calendar (./companyCalendar).
 * Money is in rupees and kept exact until the final payout line of each
 * payday, which is rounded to the nearest rupee.
 *
 * CONFIDENTIAL: what this file returns includes pay modes, cycle boundaries
 * and per-day values. It must only ever reach admins. Staff get the
 * purpose-built summaries in convex/staff.ts.
 */
import {
  DAYS_PER_MONTH,
  addDays,
  fromRealDate,
  indexOnOrBefore,
  isVirtual,
  joinIndexFromRealDate,
  monthEnd,
  tenthOfNextMonth,
  toRealDate,
} from "./companyCalendar";

export const PAY_MODES = ["monthly_10th", "half_16day", "custom"] as const;
export type PayMode = (typeof PAY_MODES)[number];

/** Admin-only labels. Never shown to staff. */
export const PAY_MODE_LABELS: Record<PayMode, string> = {
  monthly_10th: "Monthly (10th)",
  half_16day: "Half-salary (16-day)",
  custom: "Custom cycle",
};

/** Custom cycle limits: length in days, and how many days after the cycle ends it is paid. */
export const CUSTOM_CYCLE_MIN_DAYS = 1;
export const CUSTOM_CYCLE_MAX_DAYS = 90;
export const CUSTOM_PAY_DELAY_MAX_DAYS = 30;

/** "Custom: every 10 days, paid 2 days after" (admin-only). */
export function payModeLabel(terms: {
  payMode: PayMode;
  cycleDays?: number;
  payDelayDays?: number;
}): string {
  if (terms.payMode !== "custom") return PAY_MODE_LABELS[terms.payMode];
  const days = terms.cycleDays ?? DAYS_PER_MONTH;
  const delay = terms.payDelayDays ?? 0;
  const every = `every ${days} day${days === 1 ? "" : "s"}`;
  const paid =
    delay === 0
      ? "paid on its last day"
      : `paid ${delay} day${delay === 1 ? "" : "s"} after`;
  return `Custom: ${every}, ${paid}`;
}

/** Why a custom cycle's numbers don't work, or null (also null for the other modes). */
export function customCycleProblem(terms: {
  payMode: PayMode;
  cycleDays?: number;
  payDelayDays?: number;
}): string | null {
  if (terms.payMode !== "custom") return null;
  const days = terms.cycleDays;
  const delay = terms.payDelayDays ?? 0;
  if (
    days === undefined ||
    !Number.isInteger(days) ||
    days < CUSTOM_CYCLE_MIN_DAYS ||
    days > CUSTOM_CYCLE_MAX_DAYS
  )
    return `A custom cycle must be ${CUSTOM_CYCLE_MIN_DAYS} to ${CUSTOM_CYCLE_MAX_DAYS} days long.`;
  if (
    !Number.isInteger(delay) ||
    delay < 0 ||
    delay > CUSTOM_PAY_DELAY_MAX_DAYS
  )
    return `The payday can be 0 to ${CUSTOM_PAY_DELAY_MAX_DAYS} days after the cycle ends.`;
  return null;
}

export const ATTENDANCE_STATUSES = [
  "present",
  "absent",
  "half_day",
  "paid_leave",
  "week_off",
] as const;
export type AttendanceStatus = (typeof ATTENDANCE_STATUSES)[number];

export const ATTENDANCE_WEIGHTS: Record<AttendanceStatus, number> = {
  present: 1,
  half_day: 0.5,
  paid_leave: 1,
  week_off: 1,
  absent: 0,
};

export const ADJUSTMENT_TYPES = ["advance", "deduction", "bonus"] as const;
export type AdjustmentType = (typeof ADJUSTMENT_TYPES)[number];

export const RESERVE_STATUSES = ["held", "released", "forfeited"] as const;
export type ReserveStatus = (typeof RESERVE_STATUSES)[number];

export type PaydayStatus = "upcoming" | "due" | "partially_paid" | "paid";

/** The first 10 company days from joining are withheld as the Joining Reserve. */
export const RESERVE_DAYS = 10;
/** Mode A ("Half-salary (16-day)") cycle length. */
export const HALF_CYCLE_DAYS = 16;
/** How many future paydays a schedule shows by default. */
export const DEFAULT_UPCOMING = 6;

export type Terms = {
  effectiveFromIndex: number;
  monthlySalary: number;
  payMode: PayMode;
  /** Custom cycle only: its length in days. */
  cycleDays?: number;
  /** Custom cycle only: days after the cycle's last day that it is paid (0 = on the last day). */
  payDelayDays?: number;
};

/**
 * A reserve period after joining: days whose pay is held back from their
 * payday. "held" ones are paid with the final settlement; "released" ones
 * were paid early, in one payout under `paidKey` (an "extra days" period is
 * created already released, paid together with the reserve it came with).
 */
export type ReservePeriodInput = {
  id: string;
  startIndex: number;
  endIndex: number;
  status: ReserveStatus;
  paidKey?: string;
};

export type AdjustmentInput = {
  id: string;
  type: AdjustmentType;
  amount: number;
  paydayKey: string;
  note: string;
  date: string;
};

export type PaymentInput = {
  id: string;
  paydayKey: string;
  amount: number;
  paidOn: string;
  mode: string;
  note?: string;
};

/**
 * An admin's change to one payday: a different date it is paid on and/or a
 * fixed amount to pay instead of the calculated one.
 */
export type PaydayOverrideInput = {
  paydayKey: string;
  dueDate?: string;
  amount?: number;
  note?: string;
};

export type EngineInput = {
  staffId: string;
  /** Real date (YYYY-MM-DD, Asia/Kolkata). The 31st counts as the 1st of the next month. */
  joinDate: string;
  /** Salary history; any order. The first one is the terms at joining. */
  terms: Terms[];
  /** Attendance by real date. */
  attendance: Record<string, AttendanceStatus>;
  adjustments: AdjustmentInput[];
  payments: PaymentInput[];
  /** Real date of today in Asia/Kolkata. */
  today: string;
  /** Unmarked past days from this real date on are flagged as "unmarked" (earlier: tracking hadn't begun). */
  attendanceFrom?: string;
  /** Set when the person is leaving: the last day they work. */
  lastWorkingDay?: string | null;
  reserveStatus: ReserveStatus;
  /** Set when the Joining Reserve was paid out early: the payout it was paid in. */
  joiningReservePaidKey?: string;
  /** Reserve periods after joining (see ReservePeriodInput). */
  reservePeriods?: ReservePeriodInput[];
  /** Admin changes to single paydays (see PaydayOverrideInput). */
  overrides?: PaydayOverrideInput[];
  /** How many paydays after today to include (default 6). Ignored once a last working day is set. */
  upcoming?: number;
};

export type DayCounts = Record<AttendanceStatus, number> & {
  virtual: number;
  unmarked: number;
  uncounted: number;
  /** Days of the cycle inside a reserve period: their pay is held or paid with the reserve, not here. */
  reserved: number;
};

export type AttendanceTally = {
  days: number;
  paidDays: number;
  counts: DayCounts;
  /** Past real dates with no attendance mark (counted as Present). */
  unmarkedDates: string[];
};

export type Payday = {
  key: string;
  /** The payday on the company calendar (may be virtual; the key is built from it). */
  paydayIndex: number;
  /** When it's actually due: the real date of the payday, or the day after the last working day for leavers. */
  dueDate: string;
  cycleStartIndex: number;
  cycleEndIndex: number;
  cycleStartDate: string;
  cycleEndDate: string;
  payMode: PayMode;
  /** Admin-only description of the pay mode (includes a custom cycle's length). */
  payModeLabel: string;
  monthlySalary: number;
  /** Value of one paid day in this cycle (exact, unrounded). */
  dayRate: number;
  /** True for the leaver's last, cut-short cycle. */
  isFinal: boolean;
  tally: AttendanceTally;
  /** What the cycle pays with full attendance (exact). */
  fullEarning: number;
  /** Attendance-adjusted earning (exact). */
  earning: number;
  absentDeduction: number;
  halfDayDeduction: number;
  bonus: number;
  deduction: number;
  advance: number;
  adjustments: AdjustmentInput[];
  payments: PaymentInput[];
  /** What to pay: the admin's fixed amount if set, else computedNet. */
  net: number;
  /** earning + bonus − deduction − advance, rounded to the rupee. */
  computedNet: number;
  /** The payday's date before any admin change. */
  computedDueDate: string;
  /** The admin's change to this payday, if any. */
  override: {
    amount: number | null;
    dueDate: string | null;
    note: string | null;
  } | null;
  paid: number;
  outstanding: number;
  status: PaydayStatus;
};

export type Reserve = {
  startIndex: number;
  endIndex: number;
  startDate: string;
  endDate: string;
  monthlySalary: number;
  tally: AttendanceTally;
  /** monthlySalary × 10/30 minus absent and half days at monthlySalary/30 (exact). */
  exactAmount: number;
  amount: number;
  status: ReserveStatus;
};

export type ReservePeriod = {
  id: string;
  startIndex: number;
  endIndex: number;
  startDate: string;
  endDate: string;
  tally: AttendanceTally;
  /** Pay for its days at (monthly salary of each day) ÷ 30 (exact). */
  exactAmount: number;
  amount: number;
  status: ReserveStatus;
  paidKey: string | null;
};

/** One early reserve payout: the reserve(s) and extra days paid together under `key`. */
export type ReservePayout = {
  key: string;
  includesJoining: boolean;
  periodIds: string[];
  amount: number;
  paid: number;
  outstanding: number;
  payments: PaymentInput[];
};

export type FinalSettlement = {
  key: string;
  dueDate: string;
  lastWorkingDay: string;
  reserveAmount: number;
  reserveIncluded: boolean;
  unsettledAdjustments: AdjustmentInput[];
  unsettledTotal: number;
  /** Reserve + unsettled adjustments, rounded. Paid against `key`. */
  extrasNet: number;
  extrasPaid: number;
  extrasOutstanding: number;
  /** Earnings of the cut-short last cycle (exact; it's also one of the paydays). */
  finalCycleEarning: number;
  /** What's still owed on every payday (including the final cycle). */
  paydaysOutstanding: number;
  /** Everything still to pay to close the account. */
  totalOutstanding: number;
  payments: PaymentInput[];
};

export type Schedule = {
  joinIndex: number;
  earningStartIndex: number;
  todayIndex: number;
  paydays: Payday[];
  reserve: Reserve;
  /** Reserve periods after joining, by start date. */
  reservePeriods: ReservePeriod[];
  /** Reserves paid out early (each with the payments recorded against it). */
  reservePayouts: ReservePayout[];
  /** Reserve pay still held back (joining + later periods, not forfeited and not paid out). Rounded. */
  heldReserve: number;
  /** Company owes now: Σ outstanding of cycle paydays due on or before today. Excludes the reserve. */
  pending: number;
  /** The first payday due after today (projected, assuming Present for the remaining days). */
  next: Payday | null;
  /** Adjustments that point at no payday in this schedule (e.g. too far ahead, or after an exit). */
  unsettledAdjustments: AdjustmentInput[];
  /** Present once a last working day is set. */
  settlement: FinalSettlement | null;
};

export const paydayKey = (staffId: string, paydayIndex: number) =>
  `${staffId}:${paydayIndex}`;
export const finalKey = (staffId: string) => `${staffId}:final`;
/** Past payments, bonuses and deductions the admin recorded for dates with no pay period: kept as history. */
export const pastKey = (staffId: string) => `${staffId}:past`;
/** An early reserve payout (made by `n`, any unique token). */
export const reservePayoutKey = (staffId: string, n: string | number) =>
  `${staffId}:reserve:${n}`;
export const isReservePayoutKey = (staffId: string, key: string) =>
  key.startsWith(`${staffId}:reserve:`);

/**
 * Value of one paid day: Mode A pays half the salary per 16 days; Mode B and
 * custom cycles pay the salary per 30 days.
 */
export function dayRateFor(payMode: PayMode, monthlySalary: number): number {
  return payMode === "half_16day"
    ? monthlySalary / 2 / HALF_CYCLE_DAYS
    : monthlySalary / DAYS_PER_MONTH;
}

/** Exact earning for `paidDays` (one division, so halves stay exact). */
function earningFor(
  payMode: PayMode,
  monthlySalary: number,
  paidDays: number,
): number {
  const divisor =
    payMode === "half_16day" ? 2 * HALF_CYCLE_DAYS : DAYS_PER_MONTH;
  return (monthlySalary * paidDays) / divisor;
}

/** The terms in force on company day `index` (the joining terms before any change). */
export function termsOn(terms: Terms[], index: number): Terms {
  const sorted = sortTerms(terms);
  let found = sorted[0];
  for (const t of sorted) if (t.effectiveFromIndex <= index) found = t;
  return found;
}

export function sortTerms(terms: Terms[]): Terms[] {
  return [...terms].sort((a, b) => a.effectiveFromIndex - b.effectiveFromIndex);
}

const emptyCounts = (): DayCounts => ({
  present: 0,
  absent: 0,
  half_day: 0,
  paid_leave: 0,
  week_off: 0,
  virtual: 0,
  unmarked: 0,
  uncounted: 0,
  reserved: 0,
});

/**
 * Paid days in [start, end] (company days). Days for which `reserved(i)` is
 * true are left out (counted as `reserved` only): their pay belongs to a
 * reserve period.
 */
export function tallyAttendance(
  startIndex: number,
  endIndex: number,
  attendance: Record<string, AttendanceStatus>,
  today: string,
  attendanceFrom?: string,
  reserved?: (index: number) => boolean,
): AttendanceTally {
  const counts = emptyCounts();
  const unmarkedDates: string[] = [];
  let paidDays = 0;
  for (let i = startIndex; i <= endIndex; i += 1) {
    if (reserved?.(i)) {
      counts.reserved += 1;
      continue;
    }
    if (isVirtual(i)) {
      counts.virtual += 1;
      paidDays += 1;
      continue;
    }
    const date = toRealDate(i);
    const status = attendance[date];
    if (status === undefined) {
      // Unmarked: counted as Present. Flagged only for past days once tracking began.
      paidDays += 1;
      if (
        date < today &&
        (attendanceFrom === undefined || date >= attendanceFrom)
      ) {
        counts.unmarked += 1;
        unmarkedDates.push(date);
      } else {
        counts.uncounted += 1;
      }
      continue;
    }
    counts[status] += 1;
    paidDays += ATTENDANCE_WEIGHTS[status];
  }
  return {
    days: endIndex - startIndex + 1 - counts.reserved,
    paidDays,
    counts,
    unmarkedDates,
  };
}

/** Paid weight of one company day (virtual and unmarked days count as present). */
function dayWeight(
  index: number,
  attendance: Record<string, AttendanceStatus>,
): number {
  if (isVirtual(index)) return 1;
  const status = attendance[toRealDate(index)];
  return status === undefined ? 1 : ATTENDANCE_WEIGHTS[status];
}

type Cycle = {
  startIndex: number;
  endIndex: number;
  paydayIndex: number;
  dueIndex: number;
  terms: Terms;
  isFinal: boolean;
};

/**
 * The cycles of a schedule. Each salary-terms row starts a segment at its
 * effective date (never before earning starts at join + 10). A segment may
 * start on any day: the cycle running under the earlier terms is cut short
 * the day before (paid, pro-rated, on its usual payday) and the new terms'
 * cycles start fresh from that day.
 *  - Mode A: 16-day cycles from the segment start, each paid on its 16th (last) day.
 *  - Mode B: from the segment start to the 30th (the first one pro-rated),
 *    then whole company months, each paid on the 10th of the next month.
 *  - Custom: cycles of `cycleDays` from the segment start, each paid
 *    `payDelayDays` after its last day.
 * A last working day cuts the cycle it falls in short; that cycle and every
 * later-dated payday fall due the day after the last working day.
 */
function buildCycles(
  terms: Terms[],
  earningStartIndex: number,
  lastIndex: number | null,
  todayIndex: number,
  upcoming: number,
): Cycle[] {
  const sorted = sortTerms(terms);
  const cycles: Cycle[] = [];
  let future = 0;
  const enough = () => lastIndex === null && future >= upcoming;
  for (let t = 0; t < sorted.length && !enough(); t += 1) {
    const term = sorted[t];
    const segStart = Math.max(term.effectiveFromIndex, earningStartIndex);
    const nextStart =
      t + 1 < sorted.length
        ? sorted[t + 1].effectiveFromIndex
        : Number.POSITIVE_INFINITY;
    let segEnd = nextStart - 1;
    if (lastIndex !== null) segEnd = Math.min(segEnd, lastIndex);
    let start = segStart;
    while (start <= segEnd && !enough()) {
      const naturalEnd =
        term.payMode === "half_16day"
          ? start + HALF_CYCLE_DAYS - 1
          : term.payMode === "custom"
            ? start + (term.cycleDays ?? DAYS_PER_MONTH) - 1
            : monthEnd(start);
      const end = Math.min(naturalEnd, segEnd);
      // Mode A is paid on the cycle's 16th (last) day itself.
      const paydayIndex =
        term.payMode === "half_16day"
          ? naturalEnd
          : term.payMode === "custom"
            ? naturalEnd + (term.payDelayDays ?? 0)
            : tenthOfNextMonth(start);
      const isFinal = lastIndex !== null && end === lastIndex;
      const dueIndex =
        lastIndex !== null ? Math.min(paydayIndex, lastIndex + 1) : paydayIndex;
      cycles.push({
        startIndex: start,
        endIndex: end,
        paydayIndex,
        dueIndex,
        terms: term,
        isFinal,
      });
      if (dueIndex > todayIndex) future += 1;
      start = naturalEnd + 1;
    }
  }
  return cycles;
}

function paydayStatus(
  dueDate: string,
  today: string,
  net: number,
  paid: number,
): PaydayStatus {
  const outstanding = net - paid;
  if (dueDate > today) {
    if (paid > 0) return outstanding <= 0 ? "paid" : "partially_paid";
    return "upcoming";
  }
  if (outstanding <= 0) return "paid";
  return paid > 0 ? "partially_paid" : "due";
}

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const sumOf = <T>(rows: T[], pick: (row: T) => number) => sum(rows.map(pick));

function groupBy<T>(rows: T[], key: (row: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const k = key(row);
    const list = map.get(k);
    if (list) list.push(row);
    else map.set(k, [row]);
  }
  return map;
}

/** Signed effect of adjustments on a payout: bonuses add; deductions and advances subtract. */
export function adjustmentEffect(adjustments: AdjustmentInput[]): number {
  return sumOf(adjustments, (a) => (a.type === "bonus" ? a.amount : -a.amount));
}

export function computeReserve(
  input: Pick<
    EngineInput,
    | "joinDate"
    | "terms"
    | "attendance"
    | "today"
    | "attendanceFrom"
    | "reserveStatus"
  >,
): Reserve {
  const joinIndex = joinIndexFromRealDate(input.joinDate);
  const atJoin = sortTerms(input.terms)[0];
  if (atJoin === undefined) throw new Error("No salary terms.");
  const startIndex = joinIndex;
  const endIndex = addDays(joinIndex, RESERVE_DAYS - 1);
  const tally = tallyAttendance(
    startIndex,
    endIndex,
    input.attendance,
    input.today,
    input.attendanceFrom,
  );
  // Fixed at joining: the salary at joining, never revised.
  const exactAmount = (atJoin.monthlySalary * tally.paidDays) / DAYS_PER_MONTH;
  return {
    startIndex,
    endIndex,
    startDate: toRealDate(startIndex),
    endDate: toRealDate(endIndex),
    monthlySalary: atJoin.monthlySalary,
    tally,
    exactAmount,
    amount: Math.round(exactAmount),
    status: input.reserveStatus,
  };
}

/** Everything about one person's pay. */
export function computeSchedule(input: EngineInput): Schedule {
  if (input.terms.length === 0) throw new Error("No salary terms.");
  const joinIndex = joinIndexFromRealDate(input.joinDate);
  const earningStartIndex = addDays(joinIndex, RESERVE_DAYS);
  const todayIndex = indexOnOrBefore(input.today);
  const lastIndex = input.lastWorkingDay
    ? indexOnOrBefore(input.lastWorkingDay)
    : null;
  const cycles = buildCycles(
    input.terms,
    earningStartIndex,
    lastIndex,
    todayIndex,
    input.upcoming ?? DEFAULT_UPCOMING,
  );

  const adjustmentsByKey = groupBy(input.adjustments, (a) => a.paydayKey);
  const paymentsByKey = groupBy(input.payments, (p) => p.paydayKey);
  const overrideByKey = new Map(
    (input.overrides ?? []).map((o) => [o.paydayKey, o]),
  );
  const periods = [...(input.reservePeriods ?? [])].sort(
    (a, b) => a.startIndex - b.startIndex,
  );
  const inReservePeriod = (i: number) =>
    periods.some((p) => p.startIndex <= i && i <= p.endIndex);

  const usedKeys = new Set<string>();
  const paydays: Payday[] = cycles.map((cycle) => {
    const { payMode, monthlySalary } = cycle.terms;
    // Two cycles paid on the same day (a change mid-cycle) keep separate keys.
    let key = paydayKey(input.staffId, cycle.paydayIndex);
    if (usedKeys.has(key)) key = `${key}:${cycle.startIndex}`;
    usedKeys.add(key);
    const tally = tallyAttendance(
      cycle.startIndex,
      cycle.endIndex,
      input.attendance,
      input.today,
      input.attendanceFrom,
      inReservePeriod,
    );
    const fullEarning = earningFor(payMode, monthlySalary, tally.days);
    const earning = earningFor(payMode, monthlySalary, tally.paidDays);
    const adjustments = adjustmentsByKey.get(key) ?? [];
    const payments = paymentsByKey.get(key) ?? [];
    const bonus = sumOf(
      adjustments.filter((a) => a.type === "bonus"),
      (a) => a.amount,
    );
    const deduction = sumOf(
      adjustments.filter((a) => a.type === "deduction"),
      (a) => a.amount,
    );
    const advance = sumOf(
      adjustments.filter((a) => a.type === "advance"),
      (a) => a.amount,
    );
    const computedNet = Math.round(earning + bonus - deduction - advance);
    const o = overrideByKey.get(key);
    const net = o?.amount ?? computedNet;
    const paid = sumOf(payments, (p) => p.amount);
    const computedDueDate = toRealDate(cycle.dueIndex);
    const dueDate = o?.dueDate ?? computedDueDate;
    return {
      key,
      paydayIndex: cycle.paydayIndex,
      dueDate,
      cycleStartIndex: cycle.startIndex,
      cycleEndIndex: cycle.endIndex,
      cycleStartDate: toRealDate(cycle.startIndex),
      cycleEndDate: toRealDate(cycle.endIndex),
      payMode,
      payModeLabel: payModeLabel(cycle.terms),
      monthlySalary,
      dayRate: dayRateFor(payMode, monthlySalary),
      isFinal: cycle.isFinal,
      tally,
      fullEarning,
      earning,
      absentDeduction: earningFor(payMode, monthlySalary, tally.counts.absent),
      halfDayDeduction: earningFor(
        payMode,
        monthlySalary,
        tally.counts.half_day * 0.5,
      ),
      bonus,
      deduction,
      advance,
      adjustments,
      payments,
      net,
      computedNet,
      computedDueDate,
      override: o
        ? {
            amount: o.amount ?? null,
            dueDate: o.dueDate ?? null,
            note: o.note ?? null,
          }
        : null,
      paid,
      outstanding: net - paid,
      status: paydayStatus(dueDate, input.today, net, paid),
    };
  });

  const reserve = computeReserve(input);
  const reservePeriods: ReservePeriod[] = periods.map((p) => {
    const tally = tallyAttendance(
      p.startIndex,
      p.endIndex,
      input.attendance,
      input.today,
      input.attendanceFrom,
    );
    // Each day at the salary in force that day, ÷ 30.
    let exactAmount = 0;
    for (let i = p.startIndex; i <= p.endIndex; i += 1) {
      const t = termsOn(input.terms, i);
      exactAmount +=
        (dayWeight(i, input.attendance) * t.monthlySalary) / DAYS_PER_MONTH;
    }
    return {
      id: p.id,
      startIndex: p.startIndex,
      endIndex: p.endIndex,
      startDate: toRealDate(p.startIndex),
      endDate: toRealDate(p.endIndex),
      tally,
      exactAmount,
      amount: Math.round(exactAmount),
      status: p.status,
      paidKey: p.paidKey ?? null,
    };
  });
  const joiningPaidKey = input.joiningReservePaidKey;
  const payoutKeys = [
    ...new Set([
      ...(joiningPaidKey ? [joiningPaidKey] : []),
      ...reservePeriods.flatMap((p) => (p.paidKey ? [p.paidKey] : [])),
    ]),
  ];
  const reservePayouts: ReservePayout[] = payoutKeys.map((key) => {
    const includesJoining = joiningPaidKey === key;
    const inPayout = reservePeriods.filter((p) => p.paidKey === key);
    const amount = Math.round(
      (includesJoining ? reserve.exactAmount : 0) +
        sumOf(inPayout, (p) => p.exactAmount),
    );
    const payments = paymentsByKey.get(key) ?? [];
    const paid = sumOf(payments, (p) => p.amount);
    return {
      key,
      includesJoining,
      periodIds: inPayout.map((p) => p.id),
      amount,
      paid,
      outstanding: amount - paid,
      payments,
    };
  });
  // Owed with the final settlement: not forfeited and not paid out early
  // (after the settlement the status reads "released", still included).
  const joiningHeldExact =
    input.reserveStatus !== "forfeited" && !joiningPaidKey
      ? reserve.exactAmount
      : 0;
  const periodsHeldExact = sumOf(
    reservePeriods.filter((p) => p.status !== "forfeited" && !p.paidKey),
    (p) => p.exactAmount,
  );
  // Still held back right now.
  const heldReserve = Math.round(
    (input.reserveStatus === "held" && !joiningPaidKey
      ? reserve.exactAmount
      : 0) +
      sumOf(
        reservePeriods.filter((p) => p.status === "held"),
        (p) => p.exactAmount,
      ),
  );

  const keys = new Set([
    ...paydays.map((p) => p.key),
    ...reservePayouts.map((p) => p.key),
  ]);
  const fKey = finalKey(input.staffId);
  // Past entries for dates with no pay period (pastKey) are history only.
  const past = pastKey(input.staffId);
  const unsettledAdjustments = input.adjustments.filter(
    (a) => !keys.has(a.paydayKey) && a.paydayKey !== past,
  );
  const pending = sumOf(
    paydays.filter((p) => p.dueDate <= input.today),
    (p) => p.outstanding,
  );
  // The soonest payday after today (an admin may have moved a payday's date).
  const next =
    paydays
      .filter((p) => p.dueDate > input.today)
      .reduce<Payday | null>(
        (soonest, p) =>
          soonest === null || p.dueDate < soonest.dueDate ? p : soonest,
        null,
      ) ?? null;

  let settlement: FinalSettlement | null = null;
  if (lastIndex !== null && input.lastWorkingDay) {
    const reserveIncluded =
      input.reserveStatus !== "forfeited" && !joiningPaidKey;
    // The Joining Reserve (unless forfeited or already paid out) and every
    // later reserve period still held.
    const reserveExact = joiningHeldExact + periodsHeldExact;
    const unsettledTotal = adjustmentEffect(unsettledAdjustments);
    const extrasNet = Math.round(reserveExact + unsettledTotal);
    const payments = paymentsByKey.get(fKey) ?? [];
    const extrasPaid = sumOf(payments, (p) => p.amount);
    const paydaysOutstanding = sumOf(paydays, (p) => p.outstanding);
    const finalCycle = paydays.find((p) => p.isFinal);
    settlement = {
      key: fKey,
      dueDate: toRealDate(lastIndex + 1),
      lastWorkingDay: input.lastWorkingDay,
      reserveAmount: Math.round(reserveExact),
      reserveIncluded: reserveIncluded || periodsHeldExact > 0,
      unsettledAdjustments,
      unsettledTotal,
      extrasNet,
      extrasPaid,
      extrasOutstanding: extrasNet - extrasPaid,
      finalCycleEarning: finalCycle?.earning ?? 0,
      paydaysOutstanding,
      totalOutstanding: paydaysOutstanding + extrasNet - extrasPaid,
      payments,
    };
  }

  return {
    joinIndex,
    earningStartIndex,
    todayIndex,
    paydays,
    reserve,
    reservePeriods,
    reservePayouts,
    heldReserve,
    pending,
    next,
    unsettledAdjustments,
    settlement,
  };
}

/**
 * Why a full salary history wouldn't hold, or null: the first row must start
 * on the joining date, later ones on any later day (each after the one
 * before), and custom cycles need valid numbers.
 */
export function termsProblem(joinDate: string, terms: Terms[]): string | null {
  const sorted = sortTerms(terms);
  if (sorted.length === 0) return "There must be a salary at joining.";
  if (sorted[0].effectiveFromIndex !== joinIndexFromRealDate(joinDate))
    return "The first salary must start on the joining date.";
  for (let j = 0; j < sorted.length; j += 1) {
    if (
      j > 0 &&
      sorted[j].effectiveFromIndex === sorted[j - 1].effectiveFromIndex
    )
      return "Two salary changes can't start on the same day.";
    const custom = customCycleProblem(sorted[j]);
    if (custom) return custom;
  }
  return null;
}

/** Converts a real date to a company day for comparisons; null for the 31st. */
export { fromRealDate };
