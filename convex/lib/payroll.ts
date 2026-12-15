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
  monthStart,
  tenthOfNextMonth,
  toRealDate,
} from "./companyCalendar";

export const PAY_MODES = ["monthly_10th", "half_16day", "custom"] as const;
export type PayMode = (typeof PAY_MODES)[number];

/** Admin-only labels. Never shown to staff. */
export const PAY_MODE_LABELS: Record<PayMode, string> = {
  monthly_10th: "Monthly (10th)",
  half_16day: "16-day cycle",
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

/** "on_hold": a leaver's pay kept back until the admin decides (rolling reserve only). */
export type PaydayStatus =
  "upcoming" | "due" | "partially_paid" | "paid" | "on_hold";

/** The first 10 company days from joining are withheld as the Joining Reserve. */
export const RESERVE_DAYS = 10;
/**
 * Rolling reserve: each month is paid in full on the 10th of the next one,
 * so days 1–10 of a month are always worked but not yet paid. Those days
 * are "the reserve": from the 10th of a month until the 10th of the next,
 * it's days 1–10 of that month (never the joining month).
 */
export const ROLLING_RESERVE_DAYS = 10;
/** Mode A ("16-day cycle") cycle length. */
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

/**
 * Money held back from a payday (paid later): taken off `paydayKey`, owed
 * again on `releasedKey` once the admin adds it to a payout ("Add held back
 * to payout"), else with the final settlement.
 */
export type HoldBackInput = {
  id: string;
  amount: number;
  paydayKey: string;
  releasedKey?: string;
  note: string;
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
  /** A leaver's payday on hold: the admin let it be paid (as calculated, or as `amount`). */
  release?: boolean;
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
  /**
   * Real date (a month's 1st) from which the rolling reserve applies. Staff
   * who join on or after it have no Joining Reserve (paid from their first
   * day); staff who joined before have the reserve still held paid with the
   * payday the admin adds it to (reserveFoldKey). Leavers' later pay goes on hold.
   */
  rollingFrom?: string | null;
  /**
   * Rolling reserve: the payday (key) the admin added the old reserve to
   * ("Add reserve to payout"). The Joining Reserve and earlier reserve
   * periods still held are paid with it; the rolling reserve starts then.
   */
  reserveFoldKey?: string | null;
  /** Money held back from paydays (see HoldBackInput). */
  holdBacks?: HoldBackInput[];
  /** The admin put all their pay on hold ("Hold pay"): unpaid paydays wait for a decision. */
  payHeld?: boolean;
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
  /** Reserve held before the move to the rolling reserve, paid with this payday (exact). */
  reserveIncluded: number;
  /** Held back from this payday, to be paid later. */
  heldBack: number;
  /** Money held back earlier, paid with this payday. */
  heldBackPaid: number;
  adjustments: AdjustmentInput[];
  payments: PaymentInput[];
  /** What to pay: the admin's fixed amount if set, else computedNet. */
  net: number;
  /** earning + reserveIncluded + bonus − deduction − advance, rounded to the rupee. */
  computedNet: number;
  /** The payday's date before any admin change. */
  computedDueDate: string;
  /** The admin's change to this payday, if any. */
  override: {
    amount: number | null;
    dueDate: string | null;
    note: string | null;
    release: boolean;
  } | null;
  /** A leaver's payday that goes on hold until the admin decides (rolling reserve). */
  holdable: boolean;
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
  /** False for staff who joined under the rolling reserve: they have no Joining Reserve. */
  exists: boolean;
  /** Paid with this payday (key) on the move to the rolling reserve. */
  foldedInto: string | null;
};

/** Days 1–10 of a month: worked, paid with that month on the 10th of the next. */
export type RollingReserve = {
  startDate: string;
  endDate: string;
  /** Pay for those days (exact; rounded in `amount`). */
  exactAmount: number;
  amount: number;
  /** The payday that pays them, and its date. */
  paydayKey: string | null;
  dueDate: string | null;
  /** The next reserve, starting after today (e.g. right after the old reserve was added to a payout). */
  upcoming: boolean;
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
  /** Paid with this payday (key) on the move to the rolling reserve. */
  foldedInto: string | null;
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
  /** Money held back from paydays and not paid yet. */
  heldBack: number;
  unsettledAdjustments: AdjustmentInput[];
  unsettledTotal: number;
  /** Reserve + held back + unsettled adjustments, rounded. Paid against `key`. */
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
  /** Held back from paydays, not added to a payout yet. */
  heldBack: number;
  holdBacks: HoldBackInput[];
  /** Company owes now: Σ outstanding of cycle paydays due on or before today. Excludes the reserve and pay on hold. */
  pending: number;
  /** The rolling reserve now (days 1–10 of a month), or null (also while an old reserve is still held). */
  rolling: RollingReserve | null;
  /** Rolling reserve: the old reserve still held (Joining Reserve, earlier periods), to add to a payout. Rounded. */
  oldReserveHeld: number;
  /** True when the rolling reserve applies to this person. */
  rollingApplies: boolean;
  /** A leaver's pay on hold until the admin decides (rolling reserve). */
  onHold: number;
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
 * 16-day paydays due before this date keep the old rule (half the salary per
 * 16 days, i.e. ÷ 32 a day): they were worked out and paid that way.
 */
export const DAY_RATE_30_FROM = "2026-12-16";

/** Days the monthly salary is divided by for one day of this cycle. */
function divisorFor(payMode: PayMode, paydayIndex?: number): number {
  return payMode === "half_16day" &&
    paydayIndex !== undefined &&
    toRealDate(paydayIndex) < DAY_RATE_30_FROM
    ? 2 * HALF_CYCLE_DAYS
    : DAYS_PER_MONTH;
}

/**
 * Value of one paid day: the monthly salary ÷ 30, in every pay mode (a
 * 16-day cycle pays 16 days of it), and for reserves too. (Older 16-day
 * paydays: see DAY_RATE_30_FROM.)
 */
export function dayRateFor(
  payMode: PayMode,
  monthlySalary: number,
  paydayIndex?: number,
): number {
  return monthlySalary / divisorFor(payMode, paydayIndex);
}

/** Exact earning for `paidDays` (one division, so halves stay exact). */
function earningFor(
  payMode: PayMode,
  monthlySalary: number,
  paidDays: number,
  paydayIndex?: number,
): number {
  return (monthlySalary * paidDays) / divisorFor(payMode, paydayIndex);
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
    exists: true,
    foldedInto: null,
  };
}

/** The company day the rolling reserve starts from (a month's 1st), or null. */
export function rollingStartIndex(rollingFrom?: string | null): number | null {
  if (!rollingFrom) return null;
  return monthStart(joinIndexFromRealDate(rollingFrom));
}

/** The month whose days 1–10 are the rolling reserve on `todayIndex`: from its 10th to the next 10th. */
export function rollingReserveMonth(todayIndex: number): number {
  const start = monthStart(todayIndex);
  return todayIndex >= start + ROLLING_RESERVE_DAYS - 1
    ? start
    : start - DAYS_PER_MONTH;
}

/** Everything about one person's pay. */
export function computeSchedule(input: EngineInput): Schedule {
  if (input.terms.length === 0) throw new Error("No salary terms.");
  const joinIndex = joinIndexFromRealDate(input.joinDate);
  const rollingIndex = rollingStartIndex(input.rollingFrom);
  // Joined under the rolling reserve: no Joining Reserve, paid from day one.
  const noJoiningReserve = rollingIndex !== null && joinIndex >= rollingIndex;
  const earningStartIndex = noJoiningReserve
    ? joinIndex
    : addDays(joinIndex, RESERVE_DAYS);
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

  const reserve: Reserve = noJoiningReserve
    ? {
        ...computeReserve(input),
        endIndex: joinIndex - 1,
        endDate: toRealDate(joinIndex - 1),
        exactAmount: 0,
        amount: 0,
        status: "released",
        exists: false,
      }
    : computeReserve(input);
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
      foldedInto: null as string | null,
    };
  });

  // Rolling reserve: the reserve still held from before (Joining Reserve and
  // reserve periods that started before the move) is paid with the payday
  // the admin adds it to.
  const cycleKeys: string[] = [];
  {
    const seen = new Set<string>();
    for (const c of cycles) {
      let k = paydayKey(input.staffId, c.paydayIndex);
      if (seen.has(k)) k = `${k}:${c.startIndex}`;
      seen.add(k);
      cycleKeys.push(k);
    }
  }
  const foldIndex =
    rollingIndex !== null && input.reserveFoldKey
      ? cycleKeys.indexOf(input.reserveFoldKey)
      : -1;
  const joiningOld =
    rollingIndex !== null &&
    reserve.exists &&
    input.reserveStatus === "held" &&
    !input.joiningReservePaidKey;
  const oldPeriods =
    rollingIndex === null
      ? []
      : reservePeriods.filter(
          (p) =>
            p.status === "held" && !p.paidKey && p.startIndex < rollingIndex,
        );
  const foldJoining = foldIndex >= 0 && joiningOld;
  const foldPeriods = new Set(
    foldIndex >= 0 ? oldPeriods.map((p) => p.id) : [],
  );
  const foldExact =
    (foldJoining ? reserve.exactAmount : 0) +
    sumOf(oldPeriods, (p) => (foldPeriods.has(p.id) ? p.exactAmount : 0));
  const oldReserveHeld =
    foldIndex >= 0
      ? 0
      : Math.round(
          (joiningOld ? reserve.exactAmount : 0) +
            sumOf(oldPeriods, (p) => p.exactAmount),
        );

  const holdBacks = input.holdBacks ?? [];
  const usedKeys = new Set<string>();
  const paydays: Payday[] = cycles.map((cycle, index) => {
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
    const at = cycle.paydayIndex;
    const fullEarning = earningFor(payMode, monthlySalary, tally.days, at);
    const earning = earningFor(payMode, monthlySalary, tally.paidDays, at);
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
    const reserveIncluded = index === foldIndex ? foldExact : 0;
    const heldBack = sumOf(
      holdBacks.filter((h) => h.paydayKey === key),
      (h) => h.amount,
    );
    const heldBackPaid = sumOf(
      holdBacks.filter((h) => h.releasedKey === key),
      (h) => h.amount,
    );
    const computedNet = Math.round(
      earning +
        reserveIncluded +
        heldBackPaid -
        heldBack +
        bonus -
        deduction -
        advance,
    );
    const o = overrideByKey.get(key);
    const net = o?.amount ?? computedNet;
    const paid = sumOf(payments, (p) => p.amount);
    const computedDueDate = toRealDate(cycle.dueIndex);
    const dueDate = o?.dueDate ?? computedDueDate;
    // A leaver's pay that was due after their last day is kept back until
    // the admin decides (rolling reserve): released, or a fixed amount set.
    // All pay is also on hold while the admin has "Hold pay" on.
    const holdable =
      input.payHeld === true ||
      (rollingIndex !== null &&
        lastIndex !== null &&
        cycle.paydayIndex > lastIndex &&
        cycle.endIndex >= rollingIndex);
    const decided = o?.release === true || o?.amount !== undefined;
    const onHold = holdable && !decided && net - paid > 0;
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
      dayRate: dayRateFor(payMode, monthlySalary, at),
      isFinal: cycle.isFinal,
      tally,
      fullEarning,
      earning,
      absentDeduction: earningFor(
        payMode,
        monthlySalary,
        tally.counts.absent,
        at,
      ),
      halfDayDeduction: earningFor(
        payMode,
        monthlySalary,
        tally.counts.half_day * 0.5,
        at,
      ),
      bonus,
      deduction,
      advance,
      reserveIncluded,
      heldBack,
      heldBackPaid,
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
            release: o.release === true,
          }
        : null,
      holdable,
      paid,
      outstanding: net - paid,
      status: onHold
        ? ("on_hold" as const)
        : paydayStatus(dueDate, input.today, net, paid),
    };
  });
  const foldKey = foldIndex >= 0 ? paydays[foldIndex].key : null;
  if (foldJoining) reserve.foldedInto = foldKey;
  for (const p of reservePeriods)
    if (foldPeriods.has(p.id)) p.foldedInto = foldKey;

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
    input.reserveStatus !== "forfeited" && !joiningPaidKey && !foldJoining
      ? reserve.exactAmount
      : 0;
  const periodsHeldExact = sumOf(
    reservePeriods.filter(
      (p) => p.status !== "forfeited" && !p.paidKey && !foldPeriods.has(p.id),
    ),
    (p) => p.exactAmount,
  );
  // Still held back right now (what's folded into a payday is owed there).
  const heldReserve = Math.round(
    (input.reserveStatus === "held" && !joiningPaidKey && !foldJoining
      ? reserve.exactAmount
      : 0) +
      sumOf(
        reservePeriods.filter(
          (p) => p.status === "held" && !foldPeriods.has(p.id),
        ),
        (p) => p.exactAmount,
      ),
  );

  const keys = new Set([
    ...paydays.map((p) => p.key),
    ...reservePayouts.map((p) => p.key),
  ]);
  // Held back and not added to a payout yet (owed with the final settlement).
  const heldBackOpen = holdBacks.filter(
    (h) => !h.releasedKey || !keys.has(h.releasedKey),
  );
  const heldBack = sumOf(heldBackOpen, (h) => h.amount);
  const fKey = finalKey(input.staffId);
  // Past entries for dates with no pay period (pastKey) are history only.
  const past = pastKey(input.staffId);
  const unsettledAdjustments = input.adjustments.filter(
    (a) => !keys.has(a.paydayKey) && a.paydayKey !== past,
  );
  const pending = sumOf(
    paydays.filter((p) => p.dueDate <= input.today && p.status !== "on_hold"),
    (p) => p.outstanding,
  );
  // ("Hold pay": only what has fallen due counts; later paydays wait too.)
  const onHold = sumOf(
    paydays.filter(
      (p) =>
        p.status === "on_hold" && (!input.payHeld || p.dueDate <= input.today),
    ),
    (p) => p.outstanding,
  );

  // The rolling reserve: days 1–10 of a month, from the 10th of that month
  // until the 10th of the next. Never before the move, the month after
  // joining, or a month whose 1st is still on a shorter cycle (those days are
  // paid by that cycle). Once the old reserve is added to a payout, the next
  // reserve is the month after that payout's period, straight away.
  let rolling: RollingReserve | null = null;
  if (rollingIndex !== null && lastIndex === null && oldReserveHeld === 0) {
    const byDate = rollingReserveMonth(todayIndex);
    const afterFold =
      foldIndex >= 0
        ? monthStart(cycles[foldIndex].endIndex) + DAYS_PER_MONTH
        : Number.NEGATIVE_INFINITY;
    let month = Math.max(
      byDate,
      afterFold,
      rollingIndex,
      monthStart(joinIndex) + DAYS_PER_MONTH,
    );
    for (
      let k = 0;
      k < 24 && termsOn(input.terms, month).payMode !== "monthly_10th";
      k += 1
    )
      month += DAYS_PER_MONTH;
    if (termsOn(input.terms, month).payMode === "monthly_10th") {
      const from = Math.max(month, earningStartIndex);
      const to = month + ROLLING_RESERVE_DAYS - 1;
      let exactAmount = 0;
      for (let i = from; i <= to; i += 1) {
        if (inReservePeriod(i)) continue;
        exactAmount +=
          (dayWeight(i, input.attendance) *
            termsOn(input.terms, i).monthlySalary) /
          DAYS_PER_MONTH;
      }
      const payday =
        paydays.find((p) => p.cycleStartIndex <= to && to <= p.cycleEndIndex) ??
        null;
      if (from <= to)
        rolling = {
          startDate: toRealDate(month),
          endDate: toRealDate(to),
          exactAmount,
          amount: Math.round(exactAmount),
          paydayKey: payday?.key ?? null,
          dueDate: payday?.dueDate ?? null,
          upcoming: month > todayIndex,
        };
    }
  }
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
    const extrasNet = Math.round(reserveExact + unsettledTotal + heldBack);
    const payments = paymentsByKey.get(fKey) ?? [];
    const extrasPaid = sumOf(payments, (p) => p.amount);
    const paydaysOutstanding = sumOf(paydays, (p) => p.outstanding);
    const finalCycle = paydays.find((p) => p.isFinal);
    settlement = {
      key: fKey,
      dueDate: toRealDate(lastIndex + 1),
      lastWorkingDay: input.lastWorkingDay,
      reserveAmount: Math.round(reserveExact),
      heldBack,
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
    heldBack,
    holdBacks: heldBackOpen,
    pending,
    rolling,
    oldReserveHeld,
    rollingApplies: rollingIndex !== null,
    onHold,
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
