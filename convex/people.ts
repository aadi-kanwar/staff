/**
 * Admin: staff records, salary terms, exits and the Joining Reserve.
 * Every function here is admin-only (adminQuery / adminMutation / adminAction).
 */
import {
  invalidateSessions,
  modifyAccountCredentials,
} from "@convex-dev/auth/server";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { PHONE_PASSWORD_PROVIDER } from "./auth";
import { createLogin, temporaryPassword } from "./lib/accounts";
import { writeAudit } from "./lib/audit";
import { withMoneyCheck } from "./lib/moneyGuard";
import {
  addRealDays,
  DAYS_PER_MONTH,
  indexOnOrBefore,
  joinIndexFromRealDate,
  toRealDate,
} from "./lib/companyCalendar";
import { appError } from "./lib/errors";
import {
  adminAction,
  adminMutation,
  adminQuery,
  internalMutation,
  internalQuery,
  orgProperty,
} from "./lib/functions";
import {
  departmentSchema,
  displayNameSchema,
  isoDateSchema,
  normalizePhone,
  noteSchema,
  passwordProblem,
  amountSchema,
  salarySchema,
} from "./lib/inputRules";
import {
  PAY_MODE_LABELS,
  computeSchedule,
  customCycleProblem,
  finalKey,
  pastKey,
  payModeLabel,
  reservePayoutKey,
  rollingStartIndex,
  sortTerms,
  type PayMode,
  type Schedule,
} from "./lib/payroll";
import { paydayRow } from "./lib/adminViews";
import { recordSettlement } from "./lib/settlement";
import {
  allStaff,
  engineInputFor,
  holdBacksOf,
  loadStaff,
  overridesOf,
  reservePeriodsOf,
  scheduleFor,
  termsOf,
  toTerms,
} from "./lib/staffData";
import { todayInIndia } from "./lib/time";
import { pastRecordsOf } from "./pastRecords";
import {
  checkPayout,
  payoutDetails,
  payoutSummary,
  vPayoutInput,
} from "./lib/payout";
import { RESERVE_DAYS, termsProblem, type Terms } from "./lib/payroll";
import { notifyPayment } from "./notifications";
import {
  vAdjustmentType,
  vPayMode,
  vPaymentMode,
  vReserveStatus,
} from "./lib/validators";

function check<T>(
  result:
    | { success: true; data: T }
    | { success: false; error: { issues: { message: string }[] } },
): T {
  if (!result.success)
    throw appError("INVALID_INPUT", result.error.issues[0]?.message);
  return result.data;
}

function currentTerms(terms: Doc<"salaryTerms">[], todayIndex: number) {
  const sorted = [...terms].sort(
    (a, b) => a.effectiveFromIndex - b.effectiveFromIndex,
  );
  return (
    sorted.filter((t) => t.effectiveFromIndex <= todayIndex).at(-1) ?? sorted[0]
  );
}

/** Staff list with search-friendly fields and pay at a glance. */
export const list = adminQuery({
  args: {},
  handler: async (ctx) => {
    const today = todayInIndia();
    const todayIndex = indexOnOrBefore(today);
    const names = new Map(
      ctx.admin.properties.map((p) => [p._id as string, p.name]),
    );
    const propertyName = (id: Id<"properties">) => names.get(id) ?? "";
    const rows = await Promise.all(
      (await allStaff(ctx, ctx.admin)).map(async (staff) => {
        const schedule = await scheduleFor(ctx, staff, today, 1);
        const terms = currentTerms(await termsOf(ctx, staff._id), todayIndex);
        const user = await ctx.db.get(staff.userId);
        return {
          staffId: staff._id,
          name: staff.name,
          phone: staff.phone,
          department: staff.department,
          propertyId: staff.propertyId,
          propertyName: propertyName(staff.propertyId),
          status: staff.status,
          joinDate: staff.joinDate,
          lastWorkingDay: staff.lastWorkingDay ?? null,
          payHeld: staff.payHeldSince !== undefined,
          monthlySalary: terms.monthlySalary,
          payMode: terms.payMode,
          payModeLabel: payModeLabel(terms),
          pending: schedule.pending,
          next: schedule.next && {
            date: schedule.next.dueDate,
            net: schedule.next.net,
          },
          reserve: {
            amount: schedule.reserve.amount,
            status: staff.reserveStatus,
            exists: schedule.reserve.exists,
            rolling: schedule.rolling?.amount ?? null,
          },
          mustChangePassword: user?.mustChangePassword === true,
          canMarkAttendance: staff.canMarkAttendance === true,
          payoutPending: staff.payoutRequest !== undefined,
        };
      }),
    );
    return rows;
  },
});

/** Pay modes with their admin-only labels (kept on the server so the website code never contains them). */
export const payModes = adminQuery({
  args: {},
  handler: async () =>
    (Object.keys(PAY_MODE_LABELS) as PayMode[]).map((value) => ({
      value,
      label: PAY_MODE_LABELS[value],
    })),
});

export const departments = adminQuery({
  args: {},
  handler: async (ctx) =>
    [
      ...new Set((await allStaff(ctx, ctx.admin)).map((s) => s.department)),
    ].sort(),
});

/** Everything on one staff member's detail screen. */
export const get = adminQuery({
  args: { staffId: v.id("staff") },
  handler: async (ctx, { staffId }) => {
    // Null once deleted (e.g. the page that deleted them is still open).
    if ((await ctx.db.get(staffId)) === null) return null;
    const staff = await loadStaff(ctx, ctx.admin, staffId);
    const today = todayInIndia();
    const todayIndex = indexOnOrBefore(today);
    const input = await engineInputFor(ctx, staff, today);
    const schedule = computeSchedule(input);
    const termRows = sortTerms(input.terms);
    const termDocs = (await termsOf(ctx, staffId)).sort(
      (a, b) => a.effectiveFromIndex - b.effectiveFromIndex,
    );
    const current = currentTerms(termDocs, todayIndex);
    const user = await ctx.db.get(staff.userId);
    const adjustments = await ctx.db
      .query("adjustments")
      .withIndex("by_staff", (q) => q.eq("staffId", staffId))
      .collect();
    const payments = await ctx.db
      .query("payments")
      .withIndex("by_staff", (q) => q.eq("staffId", staffId))
      .collect();
    const paydayDates = new Map(
      schedule.paydays.map((p) => [p.key, p.dueDate]),
    );
    if (schedule.settlement)
      paydayDates.set(schedule.settlement.key, schedule.settlement.dueDate);
    for (const payout of schedule.reservePayouts)
      paydayDates.set(payout.key, payout.payments[0]?.paidOn ?? today);
    const editable = staff.status === "active";
    // Absent and half days, for the Paydays tab's calendar.
    const absences = Object.entries(input.attendance)
      .filter(([, status]) => status === "absent" || status === "half_day")
      .map(([date, status]) => ({
        date,
        kind: status as "absent" | "half_day",
      }))
      .sort((a, b) => a.date.localeCompare(b.date));

    return {
      absences,
      /** Past payments, for the record only (never in the ledger or balance). */
      pastRecords: await pastRecordsOf(ctx, staff._id),
      profile: {
        staffId: staff._id,
        name: staff.name,
        phone: staff.phone,
        department: staff.department,
        propertyId: staff.propertyId,
        propertyName:
          ctx.admin.properties.find((p) => p._id === staff.propertyId)?.name ??
          "",
        joinDate: staff.joinDate,
        status: staff.status,
        lastWorkingDay: staff.lastWorkingDay ?? null,
        /** "Hold pay" is on since this date (attendance can't be marked). */
        payHeldSince: staff.payHeldSince ?? null,
        attendanceFrom: staff.attendanceFrom,
        reserveStatus: staff.reserveStatus,
        reserveForfeitReason: staff.reserveForfeitReason ?? null,
        mustChangePassword: user?.mustChangePassword === true,
        canMarkAttendance: staff.canMarkAttendance === true,
        payout: payoutDetails(staff.payout),
        payoutUpdatedAt: staff.payout?.updatedAt ?? null,
        payoutRequest: staff.payoutRequest
          ? {
              ...payoutDetails(staff.payoutRequest)!,
              submittedAt: staff.payoutRequest.submittedAt,
            }
          : null,
        exitedAt: staff.exitedAt ?? null,
      },
      today,
      terms: termDocs.map((t, i) => ({
        termsId: t._id,
        effectiveFromIndex: t.effectiveFromIndex,
        effectiveFromDate: toRealDate(t.effectiveFromIndex),
        monthlySalary: t.monthlySalary,
        payMode: t.payMode,
        cycleDays: t.cycleDays ?? null,
        payDelayDays: t.payDelayDays ?? null,
        payModeLabel: payModeLabel(t),
        isCurrent: t._id === current._id,
        isFuture: t.effectiveFromIndex > todayIndex,
        canCancel: editable && i > 0 && t.effectiveFromIndex > todayIndex,
        /** Any row can be corrected (and any change after joining removed) while they work here. */
        canEdit: editable,
        canDelete: editable && i > 0,
        /** For changes after joining: the range of days it could start on instead (any day between its neighbours). */
        startRange:
          editable && i > 0
            ? {
                min: toRealDate(termRows[i - 1].effectiveFromIndex + 1),
                max:
                  termRows[i + 1] !== undefined
                    ? toRealDate(termRows[i + 1].effectiveFromIndex - 1)
                    : null,
              }
            : null,
        createdAt: t.createdAt,
      })),
      current: {
        monthlySalary: current.monthlySalary,
        payMode: current.payMode,
        payModeLabel: payModeLabel(current),
      },
      /** A new salary or pay mode may start on any day in this range (null: can't revise now). */
      revisionRange:
        editable && staff.lastWorkingDay === undefined
          ? {
              min: toRealDate(termRows[0].effectiveFromIndex + 1),
              max: addRealDays(today, REVISION_MAX_DAYS_AHEAD),
              suggested: toRealDate(
                Math.max(todayIndex, termRows[0].effectiveFromIndex + 1),
              ),
            }
          : null,
      schedule: {
        reserve: schedule.reserve,
        reservePeriods: schedule.reservePeriods,
        reservePayouts: schedule.reservePayouts,
        heldReserve: schedule.heldReserve,
        /** Rolling reserve: from when, and the days 1–10 it is now. */
        rollingFrom: staff.rollingFrom ?? null,
        rolling: schedule.rolling,
        /** Pay kept on hold after leaving, until decided. */
        onHold: schedule.onHold,
        pending: schedule.pending,
        next: schedule.next && paydayRow(staff, schedule.next, today, schedule),
        settlement: schedule.settlement,
        unsettledAdjustments: schedule.unsettledAdjustments,
        paydays: schedule.paydays.map((p) =>
          paydayRow(staff, p, today, schedule),
        ),
        /** Rolling reserve: the old reserve still held (shown on its own, not as due). */
        oldReserveHeld: schedule.oldReserveHeld,
        /** Money held back from paydays, not added to a payout yet. */
        heldBack: schedule.heldBack,
        holdBacks: (await holdBacksOf(ctx, staff._id))
          .map((h) => ({
            holdBackId: h._id,
            amount: h.amount,
            note: h.note,
            fromDate: paydayDates.get(h.paydayKey) ?? null,
            paidWithDate: h.releasedKey
              ? (paydayDates.get(h.releasedKey) ?? null)
              : null,
            createdAt: h.createdAt,
          }))
          .sort((a, b) => b.createdAt - a.createdAt),
      },
      adjustments: adjustments
        .map((a) => ({
          ...a,
          paydayDate: paydayDates.get(a.paydayKey) ?? null,
        }))
        .sort(
          (a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt,
        ),
      payments: payments
        .map((p) => ({
          ...p,
          paydayDate: paydayDates.get(p.paydayKey) ?? null,
          isFinal: p.paydayKey === finalKey(staffId),
        }))
        .sort(
          (a, b) =>
            b.paidOn.localeCompare(a.paidOn) || b.recordedAt - a.recordedAt,
        ),
      /** Paydays an adjustment can settle against: any payday (paid ones too) or the final settlement. */
      adjustmentTargets: [
        ...schedule.paydays.map((p) => ({
          key: p.key,
          date: p.dueDate,
          status: p.status,
          label: p.isFinal ? "Final cycle" : null,
        })),
        ...(schedule.settlement
          ? [
              {
                key: schedule.settlement.key,
                date: schedule.settlement.dueDate,
                status: "due",
                label: "Final settlement",
              },
            ]
          : []),
      ],
      /** What a payment can count towards: any payday, a reserve payout, or the final settlement. */
      paymentTargets: [
        ...schedule.paydays.map((p) => ({
          key: p.key,
          date: p.dueDate,
          status: p.status,
          label: p.isFinal ? "Final cycle" : null,
        })),
        ...schedule.reservePayouts.map((p) => ({
          key: p.key,
          date: p.payments[0]?.paidOn ?? today,
          status: p.outstanding <= 0 ? "paid" : "due",
          label: "Reserve payout",
        })),
        ...(schedule.settlement
          ? [
              {
                key: schedule.settlement.key,
                date: schedule.settlement.dueDate,
                status: "due",
                label: "Final settlement",
              },
            ]
          : []),
      ],
      defaultAdjustmentTarget:
        schedule.paydays.find((p) => p.status !== "paid" && p.dueDate >= today)
          ?.key ??
        schedule.paydays.find((p) => p.status !== "paid")?.key ??
        schedule.settlement?.key ??
        null,
    };
  },
});

/** For the add-staff form: paydays already due, to choose "Paid up to". */
export const previewOpening = adminQuery({
  args: {
    joinDate: v.string(),
    monthlySalary: v.number(),
    payMode: vPayMode,
    cycleDays: v.optional(v.number()),
    payDelayDays: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    if (
      !isoDateSchema.safeParse(args.joinDate).success ||
      !(args.monthlySalary > 0) ||
      customCycleProblem(args) !== null
    )
      return [];
    const today = todayInIndia();
    const schedule = computeSchedule({
      staffId: "new",
      joinDate: args.joinDate,
      terms: [
        {
          effectiveFromIndex: joinIndexFromRealDate(args.joinDate),
          monthlySalary: args.monthlySalary,
          ...termsMode(args),
        },
      ],
      attendance: {},
      adjustments: [],
      payments: [],
      today,
      reserveStatus: "held",
      upcoming: 1,
      rollingFrom: ctx.admin.organization.rollingReserveFrom ?? null,
    });
    return {
      reserveAmount: schedule.reserve.amount,
      /** False under the rolling reserve: no Joining Reserve. */
      hasJoiningReserve: schedule.reserve.exists,
      past: schedule.paydays
        .filter((p) => p.dueDate <= today)
        .map((p) => ({
          paydayIndex: p.paydayIndex,
          date: p.dueDate,
          net: p.net,
        }))
        .reverse(),
      next: schedule.next && {
        date: schedule.next.dueDate,
        net: schedule.next.net,
      },
    };
  },
});

const vOpening = v.object({
  type: vAdjustmentType,
  amount: v.number(),
  note: v.string(),
});

const newStaffArgs = {
  /** The property they work at (one of the admin's organisation). */
  propertyId: v.id("properties"),
  name: v.string(),
  phone: v.string(),
  department: v.string(),
  joinDate: v.string(),
  monthlySalary: v.number(),
  payMode: vPayMode,
  /** Custom cycle only: its length in days, and days after its last day that it is paid. */
  cycleDays: v.optional(v.number()),
  payDelayDays: v.optional(v.number()),
  /** The last payday already settled outside the app (its company-day index), if any. */
  paidUpToIndex: v.optional(v.number()),
  reserveStatus: vReserveStatus,
  reserveForfeitReason: v.optional(v.string()),
  /** May mark attendance for the other staff of their property. */
  canMarkAttendance: v.optional(v.boolean()),
  opening: v.optional(vOpening),
};

/**
 * Creates a staff member's login (mobile + initial password; they must
 * change it at first sign-in) and their record.
 */
export const create = adminAction({
  args: { ...newStaffArgs, initialPassword: v.string() },
  handler: async (ctx, args): Promise<{ staffId: Id<"staff"> }> => {
    const phone = normalizePhone(args.phone);
    if (phone === null) throw appError("INVALID_PHONE");
    const problem = passwordProblem(args.initialPassword, phone);
    if (problem !== null) throw appError("WEAK_PASSWORD", problem);
    const { initialPassword, ...details } = args;
    const organizationId = ctx.admin.organizationId;
    // Someone the Livoza Hub already added as Staff has an account here but
    // no staff record yet: this adds their pay details to that account (they
    // keep signing in through the hub; the password typed here isn't used).
    const hubLogin: Id<"users"> | null = await ctx.runQuery(
      internal.people.hubLoginWithoutRecord,
      { phone },
    );
    await ctx.runQuery(internal.people.checkNewStaff, {
      ...details,
      phone,
      organizationId,
      ownLogin: hubLogin ?? undefined,
    });
    let userId: Id<"users">;
    if (hubLogin !== null) userId = hubLogin;
    else {
      try {
        userId = await createLogin(ctx, phone, initialPassword);
      } catch {
        throw appError(
          "CONFLICT",
          "That mobile number already has an account.",
        );
      }
    }
    try {
      const staffId: Id<"staff"> = await ctx.runMutation(
        internal.people.insertStaff,
        {
          ...details,
          phone,
          organizationId,
          userId,
          createdBy: ctx.admin.userId,
        },
      );
      return { staffId };
    } catch (error) {
      if (hubLogin === null)
        await ctx.runMutation(internal.people.removeLogin, { userId });
      throw error;
    }
  },
});

/** A staff account the Livoza Hub made that has no staff record yet (see `create`), or null. */
export const hubLoginWithoutRecord = internalQuery({
  args: { phone: v.string() },
  returns: v.union(v.null(), v.id("users")),
  handler: async (ctx, { phone }) => {
    const user = await ctx.db
      .query("users")
      .withIndex("phone", (q) => q.eq("phone", phone))
      .first();
    if (user === null || user.hubUserId === undefined || user.role !== "staff")
      return null;
    const record = await ctx.db
      .query("staff")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .unique();
    return record === null ? user._id : null;
  },
});

type NewStaff = {
  organizationId: Id<"organizations">;
  propertyId: Id<"properties">;
  name: string;
  phone: string;
  department: string;
  joinDate: string;
  monthlySalary: number;
  payMode: PayMode;
  cycleDays?: number;
  payDelayDays?: number;
  paidUpToIndex?: number;
  reserveStatus: Doc<"staff">["reserveStatus"];
  reserveForfeitReason?: string;
  opening?: { type: Doc<"adjustments">["type"]; amount: number; note: string };
};

/** Validates a new staff member; returns the opening schedule (before any attendance). */
async function validateNewStaff(
  ctx: Pick<QueryCtx, "db">,
  args: NewStaff,
  today: string,
  ownLogin?: Id<"users">,
) {
  await requireOpenProperty(ctx, args.organizationId, args.propertyId);
  const name = check(displayNameSchema.safeParse(args.name));
  const department = check(departmentSchema.safeParse(args.department));
  const joinDate = check(isoDateSchema.safeParse(args.joinDate));
  if (joinDate > addRealDays(today, 60))
    throw appError(
      "INVALID_DATE",
      "The joining date can be at most 60 days ahead.",
    );
  const monthlySalary = check(salarySchema.safeParse(args.monthlySalary));
  const cycleProblem = customCycleProblem(args);
  if (cycleProblem) throw appError("INVALID_INPUT", cycleProblem);
  const rollingFrom =
    (await ctx.db.get(args.organizationId))?.rollingReserveFrom ?? null;
  const rollingProblem = rollingTermsProblem(rollingFrom, [
    {
      effectiveFromIndex: joinIndexFromRealDate(joinDate),
      monthlySalary,
      ...termsMode(args),
    },
  ]);
  if (rollingProblem) throw appError("INVALID_INPUT", rollingProblem);
  if (
    args.reserveStatus === "forfeited" &&
    !args.reserveForfeitReason?.trim()
  ) {
    throw appError(
      "INVALID_INPUT",
      "Give a reason for forfeiting the Joining Reserve.",
    );
  }
  const existing = await ctx.db
    .query("staff")
    .withIndex("by_phone", (q) => q.eq("phone", args.phone))
    .first();
  const login = await ctx.db
    .query("users")
    .withIndex("phone", (q) => q.eq("phone", args.phone))
    .first();
  if (existing !== null || (login !== null && login._id !== ownLogin))
    throw appError("CONFLICT", "That mobile number already has an account.");
  const schedule = computeSchedule({
    staffId: "new",
    joinDate,
    terms: [
      {
        effectiveFromIndex: joinIndexFromRealDate(joinDate),
        monthlySalary,
        ...termsMode(args),
      },
    ],
    attendance: {},
    adjustments: [],
    payments: [],
    today,
    reserveStatus: args.reserveStatus,
    upcoming: 1,
    rollingFrom,
  });
  if (args.paidUpToIndex !== undefined) {
    const payday = schedule.paydays.find(
      (p) => p.paydayIndex === args.paidUpToIndex,
    );
    if (!payday || payday.dueDate > today)
      throw appError(
        "INVALID_INPUT",
        "Choose a payday that has already passed.",
      );
  }
  if (args.opening) {
    check(amountSchema.safeParse(args.opening.amount));
    check(
      noteSchema
        .min(1, "Add a note for the opening balance.")
        .safeParse(args.opening.note),
    );
  }
  return { name, department, joinDate, monthlySalary, rollingFrom };
}

/** The property must be an active one of the organisation. */
async function requireOpenProperty(
  ctx: Pick<QueryCtx, "db">,
  organizationId: Id<"organizations">,
  propertyId: Id<"properties">,
) {
  const property = await ctx.db.get(propertyId);
  if (
    property === null ||
    property.organizationId !== organizationId ||
    property.status !== "active"
  ) {
    throw appError("INVALID_INPUT", "Choose the property they work at.");
  }
  return property;
}

export const checkNewStaff = internalQuery({
  args: {
    ...newStaffArgs,
    organizationId: v.id("organizations"),
    ownLogin: v.optional(v.id("users")),
  },
  handler: async (ctx, { ownLogin, ...args }) => {
    await validateNewStaff(ctx, args, todayInIndia(), ownLogin);
    return null;
  },
});

/** Inserts the staff record, terms, opening payments and opening balance. Used by `create` and the seed. */
export const insertStaff = internalMutation({
  args: {
    ...newStaffArgs,
    organizationId: v.id("organizations"),
    userId: v.id("users"),
    createdBy: v.optional(v.id("users")),
    /** Seed only: pretend "today" (and attendance tracking start) is this date. */
    asOf: v.optional(v.string()),
    mustChangePassword: v.optional(v.boolean()),
  },
  handler: async (ctx, args): Promise<Id<"staff">> => {
    const today = args.asOf ?? todayInIndia();
    const valid = await validateNewStaff(ctx, args, today, args.userId);
    const now = Date.now();
    // People from the Livoza Hub sign in there, so there's no password to change here.
    const fromHub = (await ctx.db.get(args.userId))?.hubUserId !== undefined;
    await ctx.db.patch(args.userId, {
      role: "staff",
      organizationId: args.organizationId,
      name: valid.name,
      mustChangePassword: fromHub
        ? undefined
        : (args.mustChangePassword ?? true),
    });
    const staffId = await ctx.db.insert("staff", {
      organizationId: args.organizationId,
      propertyId: args.propertyId,
      userId: args.userId,
      name: valid.name,
      phone: args.phone,
      department: valid.department,
      joinDate: valid.joinDate,
      status: "active",
      reserveStatus: args.reserveStatus,
      reserveForfeitReason:
        args.reserveStatus === "forfeited"
          ? args.reserveForfeitReason?.trim()
          : undefined,
      canMarkAttendance: args.canMarkAttendance === true ? true : undefined,
      rollingFrom: valid.rollingFrom ?? undefined,
      attendanceFrom: today,
      createdAt: now,
      createdBy: args.createdBy,
    });
    await ctx.db.insert("salaryTerms", {
      staffId,
      effectiveFromIndex: joinIndexFromRealDate(valid.joinDate),
      monthlySalary: valid.monthlySalary,
      ...termsMode(args),
      createdBy: args.createdBy,
      createdAt: now,
    });
    const staff = (await ctx.db.get(staffId))!;
    const schedule = await scheduleFor(ctx, staff, today);
    let openingPaid = 0;
    if (args.paidUpToIndex !== undefined) {
      for (const payday of schedule.paydays.filter(
        (p) => p.paydayIndex <= args.paidUpToIndex!,
      )) {
        if (payday.net <= 0) continue;
        await ctx.db.insert("payments", {
          staffId,
          paydayKey: payday.key,
          amount: payday.net,
          paidOn: payday.dueDate,
          mode: "opening",
          note: "Settled before the app was used",
          recordedBy: args.createdBy,
          recordedAt: now,
        });
        openingPaid += 1;
      }
    }
    if (args.opening) {
      const target =
        schedule.paydays.find(
          (p) =>
            args.paidUpToIndex === undefined ||
            p.paydayIndex > args.paidUpToIndex,
        ) ?? schedule.paydays.at(-1)!;
      await ctx.db.insert("adjustments", {
        staffId,
        type: args.opening.type,
        amount: args.opening.amount,
        note: args.opening.note.trim(),
        date: today,
        paydayKey: target.key,
        createdBy: args.createdBy,
        createdAt: now,
      });
    }
    await writeAudit(ctx, {
      organizationId: staff.organizationId,
      actorUserId: args.createdBy,
      action: "staff.created",
      entityType: "staff",
      entityId: staffId,
      staffId,
      metadata: {
        joinDate: valid.joinDate,
        monthlySalary: valid.monthlySalary,
        payMode: args.payMode,
        openingPaydaysPaid: openingPaid,
        reserveStatus: args.reserveStatus,
        propertyId: args.propertyId,
      },
    });
    return staffId;
  },
});

/** Undoes a login whose staff record couldn't be saved. */
export const removeLogin = internalMutation({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    for (const account of await ctx.db
      .query("authAccounts")
      .withIndex("userIdAndProvider", (q) => q.eq("userId", userId))
      .collect()) {
      await ctx.db.delete(account._id);
    }
    const user = await ctx.db.get(userId);
    if (user !== null && user.role === undefined) await ctx.db.delete(userId);
    return null;
  },
});

export const updateProfile = adminMutation({
  args: {
    staffId: v.id("staff"),
    name: v.string(),
    department: v.string(),
    /** Moves them to another property of the organisation. Omit to keep it. */
    staffPropertyId: v.optional(v.id("properties")),
    /** A new mobile number: it is also their login. Omit to keep it. */
    phone: v.optional(v.string()),
    /** A corrected joining date (moves the salary at joining with it). Omit to keep it. */
    joinDate: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const staff = await loadStaff(ctx, ctx.admin, args.staffId);
    const name = check(displayNameSchema.safeParse(args.name));
    const department = check(departmentSchema.safeParse(args.department));
    const propertyId =
      args.staffPropertyId === undefined
        ? staff.propertyId
        : orgProperty(ctx.admin, args.staffPropertyId)._id;
    if (propertyId !== staff.propertyId) requireEditable(staff);

    let phone = staff.phone;
    if (args.phone !== undefined) {
      const normalized = normalizePhone(args.phone);
      if (normalized === null) throw appError("INVALID_PHONE");
      phone = normalized;
    }
    let joinDate = staff.joinDate;
    if (args.joinDate !== undefined) {
      joinDate = check(isoDateSchema.safeParse(args.joinDate));
      if (joinDate > addRealDays(todayInIndia(), 60))
        throw appError(
          "INVALID_DATE",
          "The joining date can be at most 60 days ahead.",
        );
    }
    if (
      name === staff.name &&
      department === staff.department &&
      propertyId === staff.propertyId &&
      phone === staff.phone &&
      joinDate === staff.joinDate
    )
      return null;

    if (phone !== staff.phone) await changeLoginPhone(ctx, staff, phone);
    if (joinDate !== staff.joinDate) {
      requireEditable(staff);
      const docs = (await termsOf(ctx, staff._id)).sort(
        (a, b) => a.effectiveFromIndex - b.effectiveFromIndex,
      );
      const terms = docs.map(toTerms);
      terms[0] = {
        ...terms[0],
        effectiveFromIndex: joinIndexFromRealDate(joinDate),
      };
      if (
        terms.length > 1 &&
        terms[0].effectiveFromIndex >= terms[1].effectiveFromIndex
      ) {
        throw appError(
          "CONFLICT",
          "That joining date is after a salary change. Remove the change first.",
        );
      }
      const problem = termsProblem(joinDate, terms);
      if (problem)
        throw appError(
          "CONFLICT",
          `${problem} Correct or remove that change first.`,
        );
      await requireMoneyFits(ctx, { ...staff, joinDate }, terms);
      await ctx.db.patch(docs[0]._id, {
        effectiveFromIndex: terms[0].effectiveFromIndex,
      });
    }
    await ctx.db.patch(staff._id, {
      name,
      department,
      propertyId,
      phone,
      joinDate,
    });
    await ctx.db.patch(staff.userId, { name, phone });
    await writeAudit(ctx, {
      organizationId: staff.organizationId,
      actorUserId: ctx.admin.userId,
      action: "staff.updated",
      entityType: "staff",
      entityId: staff._id,
      staffId: staff._id,
      metadata: {
        before: {
          name: staff.name,
          department: staff.department,
          propertyId: staff.propertyId,
          phone: staff.phone,
          joinDate: staff.joinDate,
        },
        after: { name, department, propertyId, phone, joinDate },
      },
    });
    return null;
  },
});

/** Moves the login to a new mobile number (the password stays the same). */
async function changeLoginPhone(
  ctx: MutationCtx,
  staff: Doc<"staff">,
  phone: string,
) {
  const takenByStaff = await ctx.db
    .query("staff")
    .withIndex("by_phone", (q) => q.eq("phone", phone))
    .first();
  const takenByLogin = await ctx.db
    .query("users")
    .withIndex("phone", (q) => q.eq("phone", phone))
    .first();
  if (
    (takenByStaff && takenByStaff._id !== staff._id) ||
    (takenByLogin && takenByLogin._id !== staff.userId)
  ) {
    throw appError("CONFLICT", "That mobile number already has an account.");
  }
  for (const account of await ctx.db
    .query("authAccounts")
    .withIndex("userIdAndProvider", (q) =>
      q.eq("userId", staff.userId).eq("provider", PHONE_PASSWORD_PROVIDER),
    )
    .collect()) {
    await ctx.db.patch(account._id, { providerAccountId: phone });
  }
}

/**
 * Payments and adjustments point at paydays by key. A change that would
 * move paydays out from under them (joining date, pay mode, start of a
 * change) is refused until they're removed, so no money goes missing.
 */
async function requireMoneyFits(
  ctx: Pick<QueryCtx, "db">,
  staff: Doc<"staff">,
  terms: Terms[],
) {
  const today = todayInIndia();
  const input = await engineInputFor(ctx, staff, today, 24);
  const schedule = computeSchedule({
    ...input,
    joinDate: staff.joinDate,
    terms,
  });
  const keys = moneyKeys(staff, schedule);
  const lost = [
    ...input.payments
      .filter((p) => !keys.has(p.paydayKey))
      .map(
        (p) =>
          `a payment of ₹${p.amount.toLocaleString("en-IN")} (${p.paidOn})`,
      ),
    ...input.adjustments
      .filter((a) => !keys.has(a.paydayKey))
      .map((a) => `a ${a.type} of ₹${a.amount.toLocaleString("en-IN")}`),
  ];
  if (lost.length > 0) {
    throw appError(
      "CONFLICT",
      `This would move paydays that already have money recorded: ${lost.slice(0, 3).join(", ")}${lost.length > 3 ? ` and ${lost.length - 3} more` : ""}. Remove them in the Ledger first, then record them again after the change.`,
    );
  }
}

/**
 * Corrects one salary row: amount and pay mode, and for a later change, the
 * day it starts (any day between the rows before and after it). Payments and
 * adjustments on paydays that change move to the payday now covering the
 * same days (see relinkMoney).
 */
export const editTerms = adminMutation({
  args: {
    termsId: v.id("salaryTerms"),
    monthlySalary: v.number(),
    payMode: vPayMode,
    cycleDays: v.optional(v.number()),
    payDelayDays: v.optional(v.number()),
    /** A real date (YYYY-MM-DD) for the start of a change after joining. */
    effectiveFrom: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.termsId);
    if (row === null) throw appError("NOT_FOUND");
    const staff = await loadStaff(ctx, ctx.admin, row.staffId);
    requireEditable(staff);
    const monthlySalary = check(salarySchema.safeParse(args.monthlySalary));
    const docs = (await termsOf(ctx, staff._id)).sort(
      (a, b) => a.effectiveFromIndex - b.effectiveFromIndex,
    );
    const i = docs.findIndex((d) => d._id === row._id);
    const effectiveFromIndex =
      i === 0 || args.effectiveFrom === undefined
        ? row.effectiveFromIndex
        : startIndexOf(args.effectiveFrom);
    const mode = termsMode(args);
    const edited = { effectiveFromIndex, monthlySalary, ...mode };
    const terms = docs.map((d, j) => (j === i ? edited : toTerms(d)));
    if (
      i > 0 &&
      (effectiveFromIndex <= docs[i - 1].effectiveFromIndex ||
        (docs[i + 1] !== undefined &&
          effectiveFromIndex >= docs[i + 1].effectiveFromIndex))
    ) {
      throw appError(
        "INVALID_DATE",
        "Choose a day after the change before it and before the change after it.",
      );
    }
    const problem = termsProblem(staff.joinDate, terms);
    if (problem) throw appError("INVALID_DATE", problem);
    const prev = toTerms(row);
    if (
      effectiveFromIndex === row.effectiveFromIndex &&
      monthlySalary === row.monthlySalary &&
      sameMode(prev, edited)
    )
      return null;
    const moved = await applyTerms(ctx, staff, terms, async () => {
      await ctx.db.patch(row._id, {
        effectiveFromIndex,
        monthlySalary,
        payMode: mode.payMode,
        cycleDays: mode.cycleDays,
        payDelayDays: mode.payDelayDays,
      });
    });
    await writeAudit(ctx, {
      organizationId: staff.organizationId,
      actorUserId: ctx.admin.userId,
      action: "salary.corrected",
      entityType: "salaryTerms",
      entityId: row._id,
      staffId: staff._id,
      metadata: {
        before: {
          effectiveFrom: toRealDate(row.effectiveFromIndex),
          monthlySalary: row.monthlySalary,
          payMode: payModeLabel(prev),
        },
        after: {
          effectiveFrom: toRealDate(effectiveFromIndex),
          monthlySalary,
          payMode: payModeLabel(edited),
        },
        moneyMoved: moved,
      },
    });
    return null;
  },
});

/** Removes a salary change (past or future). The salary at joining can be edited but not removed. */
export const deleteTerms = adminMutation({
  args: { termsId: v.id("salaryTerms") },
  handler: async (ctx, { termsId }) => {
    const row = await ctx.db.get(termsId);
    if (row === null) throw appError("NOT_FOUND");
    const staff = await loadStaff(ctx, ctx.admin, row.staffId);
    requireEditable(staff);
    const docs = (await termsOf(ctx, staff._id)).sort(
      (a, b) => a.effectiveFromIndex - b.effectiveFromIndex,
    );
    if (docs[0]._id === termsId)
      throw appError(
        "CONFLICT",
        "The salary at joining can be edited but not removed.",
      );
    const terms = docs.filter((d) => d._id !== termsId).map(toTerms);
    const problem = termsProblem(staff.joinDate, terms);
    if (problem)
      throw appError("CONFLICT", `${problem} Correct that change first.`);
    await applyTerms(ctx, staff, terms, async () => {
      await ctx.db.delete(termsId);
    });
    await writeAudit(ctx, {
      organizationId: staff.organizationId,
      actorUserId: ctx.admin.userId,
      action: "salary.revision_cancelled",
      entityType: "salaryTerms",
      entityId: termsId,
      staffId: staff._id,
      metadata: {
        effectiveFrom: toRealDate(row.effectiveFromIndex),
        monthlySalary: row.monthlySalary,
        payMode: row.payMode,
      },
    });
    return null;
  },
});

/**
 * Deletes a staff member for good: their login, salary history, attendance,
 * adjustments, payments and phone notifications. The append-only attendance
 * and audit logs keep their entries; the audit log records who was deleted.
 * The admin must type the person's name to confirm.
 */
export const deleteStaff = adminMutation({
  args: { staffId: v.id("staff"), confirmName: v.string() },
  handler: async (ctx, args) => {
    const staff = await loadStaff(ctx, ctx.admin, args.staffId);
    if (
      args.confirmName.trim().toLowerCase() !== staff.name.trim().toLowerCase()
    ) {
      throw appError("INVALID_INPUT", "Type their name exactly to confirm.");
    }
    const rows = {
      salaryTerms: await termsOf(ctx, staff._id),
      attendance: await ctx.db
        .query("attendance")
        .withIndex("by_staff_date", (q) => q.eq("staffId", staff._id))
        .collect(),
      adjustments: await ctx.db
        .query("adjustments")
        .withIndex("by_staff", (q) => q.eq("staffId", staff._id))
        .collect(),
      payments: await ctx.db
        .query("payments")
        .withIndex("by_staff", (q) => q.eq("staffId", staff._id))
        .collect(),
      pastRecords: await ctx.db
        .query("pastRecords")
        .withIndex("by_staff", (q) => q.eq("staffId", staff._id))
        .collect(),
      reservePeriods: await reservePeriodsOf(ctx, staff._id),
      paydayOverrides: await overridesOf(ctx, staff._id),
      holdBacks: await holdBacksOf(ctx, staff._id),
      rollingSnapshots: await ctx.db
        .query("rollingSnapshots")
        .withIndex("by_staff", (q) => q.eq("staffId", staff._id))
        .collect(),
    };
    for (const list of Object.values(rows))
      for (const doc of list) await ctx.db.delete(doc._id);
    const counts = Object.fromEntries(
      Object.entries(rows).map(([k, list]) => [k, list.length]),
    );
    await deleteLogin(ctx, staff.userId);
    await ctx.db.delete(staff._id);
    await writeAudit(ctx, {
      organizationId: staff.organizationId,
      actorUserId: ctx.admin.userId,
      action: "staff.deleted",
      entityType: "staff",
      entityId: staff._id,
      metadata: {
        name: staff.name,
        phone: staff.phone,
        joinDate: staff.joinDate,
        status: staff.status,
        deleted: counts,
      },
    });
    return null;
  },
});

/** Removes a login entirely: sessions, tokens, accounts, phone notifications and the user. */
export async function deleteLogin(ctx: MutationCtx, userId: Id<"users">) {
  for (const session of await ctx.db
    .query("authSessions")
    .withIndex("userId", (q) => q.eq("userId", userId))
    .collect()) {
    for (const token of await ctx.db
      .query("authRefreshTokens")
      .withIndex("sessionId", (q) => q.eq("sessionId", session._id))
      .collect())
      await ctx.db.delete(token._id);
    await ctx.db.delete(session._id);
  }
  for (const account of await ctx.db
    .query("authAccounts")
    .withIndex("userIdAndProvider", (q) => q.eq("userId", userId))
    .collect()) {
    for (const code of await ctx.db
      .query("authVerificationCodes")
      .withIndex("accountId", (q) => q.eq("accountId", account._id))
      .collect())
      await ctx.db.delete(code._id);
    await ctx.db.delete(account._id);
  }
  for (const sub of await ctx.db
    .query("pushSubscriptions")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .collect())
    await ctx.db.delete(sub._id);
  await ctx.db.delete(userId);
}

/** The admin sets where the salary is paid (UPI / bank). Replaces any pending request. */
export const setPayout = adminMutation({
  args: { staffId: v.id("staff"), details: vPayoutInput },
  handler: async (ctx, args) => {
    const staff = await loadStaff(ctx, ctx.admin, args.staffId);
    const details = checkPayout(args.details, false);
    const empty =
      details.upiId === undefined && details.accountNumber === undefined;
    await ctx.db.patch(staff._id, {
      payout: empty
        ? undefined
        : { ...details, updatedAt: Date.now(), updatedBy: ctx.admin.userId },
      payoutRequest: undefined,
    });
    await writeAudit(ctx, {
      organizationId: staff.organizationId,
      actorUserId: ctx.admin.userId,
      action: "staff.payout_updated",
      entityType: "staff",
      entityId: staff._id,
      staffId: staff._id,
      metadata: {
        before: payoutSummary(staff.payout),
        after: payoutSummary(details),
      },
    });
    return null;
  },
});

/** Accepts the change a staff member asked for: it becomes their payment details. */
export const approvePayout = adminMutation({
  args: { staffId: v.id("staff") },
  handler: async (ctx, { staffId }) => {
    const staff = await loadStaff(ctx, ctx.admin, staffId);
    const request = staff.payoutRequest;
    if (!request)
      throw appError("CONFLICT", "There's no change waiting for approval.");
    const details = payoutDetails(request)!;
    await ctx.db.patch(staff._id, {
      payout: {
        ...details,
        updatedAt: Date.now(),
        updatedBy: ctx.admin.userId,
      },
      payoutRequest: undefined,
    });
    await writeAudit(ctx, {
      organizationId: staff.organizationId,
      actorUserId: ctx.admin.userId,
      action: "staff.payout_approved",
      entityType: "staff",
      entityId: staff._id,
      staffId: staff._id,
      metadata: {
        before: payoutSummary(staff.payout),
        after: payoutSummary(details),
      },
    });
    return null;
  },
});

/** Turns down the change a staff member asked for; their current details stay. */
export const rejectPayout = adminMutation({
  args: { staffId: v.id("staff") },
  handler: async (ctx, { staffId }) => {
    const staff = await loadStaff(ctx, ctx.admin, staffId);
    if (!staff.payoutRequest) return null;
    await ctx.db.patch(staff._id, { payoutRequest: undefined });
    await writeAudit(ctx, {
      organizationId: staff.organizationId,
      actorUserId: ctx.admin.userId,
      action: "staff.payout_rejected",
      entityType: "staff",
      entityId: staff._id,
      staffId: staff._id,
      metadata: { requested: payoutSummary(staff.payoutRequest) },
    });
    return null;
  },
});

/** Gives or takes away attendance marking for the other staff of their property. */
export const setMarking = adminMutation({
  args: { staffId: v.id("staff"), allowed: v.boolean() },
  handler: async (ctx, args) => {
    const staff = await loadStaff(ctx, ctx.admin, args.staffId);
    if (args.allowed) requireEditable(staff);
    if ((staff.canMarkAttendance === true) === args.allowed) return null;
    await ctx.db.patch(staff._id, {
      canMarkAttendance: args.allowed ? true : undefined,
    });
    await writeAudit(ctx, {
      organizationId: staff.organizationId,
      actorUserId: ctx.admin.userId,
      action: "staff.marking_changed",
      entityType: "staff",
      entityId: staff._id,
      staffId: staff._id,
      metadata: { canMarkAttendance: args.allowed },
    });
    return null;
  },
});

function requireEditable(staff: Doc<"staff">) {
  if (staff.status !== "active")
    throw appError(
      "CONFLICT",
      "This person has left. Their record can't be changed.",
    );
}

/**
 * A salary revision or pay-mode change from any day the admin picks (past or
 * future). The newest change wins: the cycle running on that day is cut
 * short the day before, and any change already set for that day or later is
 * replaced (it stays in the audit log). Payments and adjustments on paydays
 * that no longer exist move to the payday now covering the same days.
 */
export const reviseTerms = adminMutation({
  args: {
    staffId: v.id("staff"),
    /** The real date (YYYY-MM-DD) the new terms apply from. */
    effectiveFrom: v.string(),
    monthlySalary: v.number(),
    payMode: vPayMode,
    cycleDays: v.optional(v.number()),
    payDelayDays: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const staff = await loadStaff(ctx, ctx.admin, args.staffId);
    requireEditable(staff);
    if (staff.lastWorkingDay !== undefined)
      throw appError(
        "CONFLICT",
        "A last working day is set. Cancel it to revise the salary.",
      );
    const monthlySalary = check(salarySchema.safeParse(args.monthlySalary));
    const mode = termsMode(args);
    const cycleProblem = customCycleProblem(mode);
    if (cycleProblem) throw appError("INVALID_INPUT", cycleProblem);
    const today = todayInIndia();
    const date = check(isoDateSchema.safeParse(args.effectiveFrom));
    if (date > addRealDays(today, REVISION_MAX_DAYS_AHEAD))
      throw appError(
        "INVALID_DATE",
        `A change can start at most ${REVISION_MAX_DAYS_AHEAD} days ahead.`,
      );
    const effectiveFromIndex = startIndexOf(date);
    const docs = (await termsOf(ctx, staff._id)).sort(
      (a, b) => a.effectiveFromIndex - b.effectiveFromIndex,
    );
    if (effectiveFromIndex <= docs[0].effectiveFromIndex)
      throw appError(
        "INVALID_DATE",
        "A change must start after the joining date. To change the salary at joining, edit that row.",
      );
    const kept = docs.filter((d) => d.effectiveFromIndex < effectiveFromIndex);
    const replaced = docs.filter(
      (d) => d.effectiveFromIndex >= effectiveFromIndex,
    );
    const previous = toTerms(kept.at(-1)!);
    const next = { effectiveFromIndex, monthlySalary, ...mode };
    if (
      replaced.length === 0 &&
      previous.monthlySalary === monthlySalary &&
      sameMode(previous, next)
    ) {
      throw appError(
        "INVALID_INPUT",
        "That's the same salary and pay mode as before that day.",
      );
    }
    let termsId: Id<"salaryTerms"> | null = null;
    const moved = await applyTerms(
      ctx,
      staff,
      [...kept.map(toTerms), next],
      async () => {
        for (const d of replaced) await ctx.db.delete(d._id);
        termsId = await ctx.db.insert("salaryTerms", {
          staffId: staff._id,
          effectiveFromIndex,
          monthlySalary,
          payMode: mode.payMode,
          cycleDays: mode.cycleDays,
          payDelayDays: mode.payDelayDays,
          createdBy: ctx.admin.userId,
          createdAt: Date.now(),
        });
      },
    );
    await writeAudit(ctx, {
      organizationId: staff.organizationId,
      actorUserId: ctx.admin.userId,
      action:
        previous.payMode !== next.payMode || !sameMode(previous, next)
          ? "salary.mode_changed"
          : "salary.revised",
      entityType: "salaryTerms",
      entityId: termsId!,
      staffId: staff._id,
      metadata: {
        effectiveFrom: toRealDate(effectiveFromIndex),
        before: {
          monthlySalary: previous.monthlySalary,
          payMode: payModeLabel(previous),
        },
        after: { monthlySalary, payMode: payModeLabel(next) },
        replacedChanges: replaced.map((d) => ({
          effectiveFrom: toRealDate(d.effectiveFromIndex),
          monthlySalary: d.monthlySalary,
          payMode: payModeLabel(d),
        })),
        moneyMoved: moved,
      },
    });
    return { replaced: replaced.length, moneyMoved: moved };
  },
});

/** How far ahead a salary change may be set. */
const REVISION_MAX_DAYS_AHEAD = 365;

/** A real date as the company day a change starts on (the 31st counts as the 1st of the next month). */
function startIndexOf(date: string): number {
  return joinIndexFromRealDate(check(isoDateSchema.safeParse(date)));
}

/** The pay-mode part of terms, with the custom cycle's numbers only for a custom cycle. */
function termsMode(args: {
  payMode: PayMode;
  cycleDays?: number;
  payDelayDays?: number;
}): Pick<Terms, "payMode" | "cycleDays" | "payDelayDays"> {
  if (args.payMode !== "custom") return { payMode: args.payMode };
  const mode = {
    payMode: args.payMode,
    cycleDays: args.cycleDays,
    payDelayDays: args.payDelayDays ?? 0,
  };
  const problem = customCycleProblem(mode);
  if (problem) throw appError("INVALID_INPUT", problem);
  return mode;
}

function sameMode(a: Terms, b: Terms): boolean {
  return (
    a.payMode === b.payMode &&
    (a.payMode !== "custom" ||
      (a.cycleDays === b.cycleDays &&
        (a.payDelayDays ?? 0) === (b.payDelayDays ?? 0)))
  );
}

/**
 * Under the rolling reserve everyone is paid monthly: the terms in force from
 * the month after the move on must all be "Monthly (10th)".
 */
export function rollingTermsProblem(
  rollingFrom: string | null | undefined,
  terms: Terms[],
): string | null {
  const month = rollingStartIndex(rollingFrom);
  if (month === null) return null;
  // In the month of the move a shorter cycle may still run (see
  // rollingReserve.ts); from the next month on, everyone is monthly.
  const start = month + DAYS_PER_MONTH;
  const sorted = sortTerms(terms);
  const inForce = sorted.filter(
    (t, j) =>
      t.effectiveFromIndex >= start ||
      sorted[j + 1] === undefined ||
      sorted[j + 1].effectiveFromIndex > start,
  );
  return inForce.some((t) => t.payMode !== "monthly_10th")
    ? "Everyone is paid monthly (10th) under the rolling reserve. Choose Monthly (10th)."
    : null;
}

/** Every payday key money may point at: paydays, reserve payouts, the final settlement and past history. */
function moneyKeys(staff: Doc<"staff">, schedule: Schedule): Set<string> {
  const keys = new Set(schedule.paydays.map((p) => p.key));
  for (const payout of schedule.reservePayouts) keys.add(payout.key);
  keys.add(finalKey(staff._id));
  keys.add(pastKey(staff._id));
  return keys;
}

/** Enough paydays ahead to cover money recorded for far-off paydays. */
const RELINK_UPCOMING = 60;

/**
 * Saves a change to the salary history (`write`) and then moves payments and
 * adjustments whose payday no longer exists to the payday that now covers
 * the same days: the one whose cycle contains the old cycle's first day, else
 * the first one after it, else the last one. No money is lost or doubled.
 * Returns how many entries moved.
 */
export async function applyTerms(
  ctx: MutationCtx,
  staff: Doc<"staff">,
  terms: Terms[],
  write: () => Promise<void>,
  /**
   * Rolling reserve fields being changed now: a start month to set, or null
   * to clear it (undo); `reserveFoldKey: null` clears "Add reserve to payout".
   */
  changes: { rollingFrom?: string | null; reserveFoldKey?: null } = {},
): Promise<number> {
  const rollingFrom =
    changes.rollingFrom === undefined
      ? (staff.rollingFrom ?? null)
      : changes.rollingFrom;
  const problem = rollingTermsProblem(rollingFrom, terms);
  if (problem) throw appError("INVALID_INPUT", problem);
  const today = todayInIndia();
  const input = await engineInputFor(ctx, staff, today, RELINK_UPCOMING);
  const before = computeSchedule(input);
  const after = computeSchedule({
    ...input,
    terms,
    rollingFrom,
    ...(changes.reserveFoldKey === null ? { reserveFoldKey: null } : {}),
  });
  await write();
  const keys = moneyKeys(staff, after);
  const oldStart = new Map(
    before.paydays.map((p) => [p.key, p.cycleStartIndex]),
  );
  const target = (key: string): string | null => {
    const start = oldStart.get(key);
    if (start === undefined || after.paydays.length === 0) return null;
    const found =
      after.paydays.find(
        (p) => p.cycleStartIndex <= start && start <= p.cycleEndIndex,
      ) ??
      after.paydays.find((p) => p.cycleStartIndex > start) ??
      after.paydays.at(-1)!;
    return found.key;
  };
  let moved = 0;
  for (const p of await ctx.db
    .query("payments")
    .withIndex("by_staff", (q) => q.eq("staffId", staff._id))
    .collect()) {
    if (keys.has(p.paydayKey)) continue;
    const to = target(p.paydayKey);
    if (to === null) continue;
    await ctx.db.patch(p._id, { paydayKey: to });
    moved += 1;
  }
  for (const a of await ctx.db
    .query("adjustments")
    .withIndex("by_staff", (q) => q.eq("staffId", staff._id))
    .collect()) {
    if (keys.has(a.paydayKey)) continue;
    const to = target(a.paydayKey);
    if (to === null) continue;
    await ctx.db.patch(a._id, { paydayKey: to });
    moved += 1;
  }
  for (const h of await holdBacksOf(ctx, staff._id)) {
    const patch: { paydayKey?: string; releasedKey?: string } = {};
    if (!keys.has(h.paydayKey)) {
      const to = target(h.paydayKey);
      if (to !== null) patch.paydayKey = to;
    }
    if (h.releasedKey && !keys.has(h.releasedKey)) {
      const to = target(h.releasedKey);
      if (to !== null) patch.releasedKey = to;
    }
    if (patch.paydayKey || patch.releasedKey) {
      await ctx.db.patch(h._id, patch);
      moved += 1;
    }
  }
  // The old reserve added to a payday that's gone moves with its days.
  if (
    changes.reserveFoldKey === undefined &&
    staff.reserveFoldKey &&
    !keys.has(staff.reserveFoldKey)
  ) {
    const to = target(staff.reserveFoldKey);
    await ctx.db.patch(staff._id, { reserveFoldKey: to ?? undefined });
  }
  // A payday change (date or fixed amount) belongs to that exact payday:
  // if the payday is gone, so is the change (kept in the audit log).
  for (const o of await overridesOf(ctx, staff._id))
    if (!keys.has(o.paydayKey)) await ctx.db.delete(o._id);
  return moved;
}

/** Cancels a revision that hasn't started yet. */
export const cancelRevision = adminMutation({
  args: { termsId: v.id("salaryTerms") },
  handler: async (ctx, { termsId }) => {
    const terms = await ctx.db.get(termsId);
    if (terms === null) throw appError("NOT_FOUND");
    const staff = await loadStaff(ctx, ctx.admin, terms.staffId);
    requireEditable(staff);
    const all = (await termsOf(ctx, staff._id)).sort(
      (a, b) => a.effectiveFromIndex - b.effectiveFromIndex,
    );
    const today = todayInIndia();
    if (
      all[0]._id === termsId ||
      terms.effectiveFromIndex <= indexOnOrBefore(today)
    ) {
      throw appError(
        "CONFLICT",
        "Only a revision that hasn't started yet can be cancelled.",
      );
    }
    await applyTerms(
      ctx,
      staff,
      all.filter((d) => d._id !== termsId).map(toTerms),
      async () => {
        await ctx.db.delete(termsId);
      },
    );
    await writeAudit(ctx, {
      organizationId: staff.organizationId,
      actorUserId: ctx.admin.userId,
      action: "salary.revision_cancelled",
      entityType: "salaryTerms",
      entityId: termsId,
      staffId: staff._id,
      metadata: {
        effectiveFrom: toRealDate(terms.effectiveFromIndex),
        monthlySalary: terms.monthlySalary,
        payMode: terms.payMode,
      },
    });
    return null;
  },
});

export const setLastWorkingDay = adminMutation({
  args: { staffId: v.id("staff"), lastWorkingDay: v.string() },
  handler: async (ctx, args) => {
    const staff = await loadStaff(ctx, ctx.admin, args.staffId);
    requireEditable(staff);
    const date = check(isoDateSchema.safeParse(args.lastWorkingDay));
    const today = todayInIndia();
    if (date < staff.joinDate)
      throw appError(
        "INVALID_DATE",
        "The last working day can't be before the joining date.",
      );
    if (date > addRealDays(today, 90))
      throw appError(
        "INVALID_DATE",
        "The last working day can be at most 90 days ahead.",
      );
    const input = await engineInputFor(
      ctx,
      { ...staff, lastWorkingDay: date },
      today,
    );
    const schedule = computeSchedule(input);
    const keys = moneyKeys(staff, schedule);
    if (input.payments.some((p) => !keys.has(p.paydayKey))) {
      throw appError(
        "CONFLICT",
        "Payments are already recorded for a payday after that date.",
      );
    }
    await ctx.db.patch(staff._id, { lastWorkingDay: date });
    await writeAudit(ctx, {
      organizationId: staff.organizationId,
      actorUserId: ctx.admin.userId,
      action: "exit.last_day_set",
      entityType: "staff",
      entityId: staff._id,
      staffId: staff._id,
      metadata: {
        lastWorkingDay: date,
        previous: staff.lastWorkingDay ?? null,
      },
    });
    return null;
  },
});

export const cancelExit = adminMutation({
  args: { staffId: v.id("staff") },
  handler: async (ctx, { staffId }) => {
    const staff = await loadStaff(ctx, ctx.admin, staffId);
    requireEditable(staff);
    if (staff.lastWorkingDay === undefined)
      throw appError("CONFLICT", "No last working day is set.");
    const settlementPayments = await ctx.db
      .query("payments")
      .withIndex("by_payday", (q) => q.eq("paydayKey", finalKey(staffId)))
      .first();
    if (settlementPayments !== null)
      throw appError(
        "CONFLICT",
        "Final settlement payments are already recorded.",
      );
    await ctx.db.patch(staffId, { lastWorkingDay: undefined });
    await writeAudit(ctx, {
      organizationId: staff.organizationId,
      actorUserId: ctx.admin.userId,
      action: "exit.cancelled",
      entityType: "staff",
      entityId: staffId,
      staffId,
      metadata: { cancelledLastWorkingDay: staff.lastWorkingDay },
    });
    return null;
  },
});

export const forfeitReserve = adminMutation({
  args: { staffId: v.id("staff"), reason: v.string() },
  handler: async (ctx, args) => {
    const staff = await loadStaff(ctx, ctx.admin, args.staffId);
    requireEditable(staff);
    const reason = check(
      noteSchema.min(3, "Give a reason for forfeiting.").safeParse(args.reason),
    );
    if (staff.reserveStatus !== "held")
      throw appError("CONFLICT", "The Joining Reserve isn't held any more.");
    if (staff.reserveFoldKey !== undefined)
      throw appError(
        "CONFLICT",
        "The reserve was added to a payout. Take it off that payout first.",
      );
    await ctx.db.patch(staff._id, {
      reserveStatus: "forfeited",
      reserveForfeitReason: reason,
    });
    await writeAudit(ctx, {
      organizationId: staff.organizationId,
      actorUserId: ctx.admin.userId,
      action: "reserve.forfeited",
      entityType: "staff",
      entityId: staff._id,
      staffId: staff._id,
      metadata: { reason },
    });
    return null;
  },
});

export const restoreReserve = adminMutation({
  args: { staffId: v.id("staff") },
  handler: async (ctx, { staffId }) => {
    const staff = await loadStaff(ctx, ctx.admin, staffId);
    requireEditable(staff);
    if (staff.reserveStatus !== "forfeited")
      throw appError("CONFLICT", "The Joining Reserve isn't forfeited.");
    await ctx.db.patch(staffId, {
      reserveStatus: "held",
      reserveForfeitReason: undefined,
    });
    await writeAudit(ctx, {
      organizationId: staff.organizationId,
      actorUserId: ctx.admin.userId,
      action: "reserve.restored",
      entityType: "staff",
      entityId: staffId,
      staffId,
      metadata: { previousReason: staff.reserveForfeitReason ?? null },
    });
    return null;
  },
});

/** Longest extra-days range or new reserve period, in days. */
const RESERVE_PERIOD_MAX_DAYS = 90;

/** A real-date range as company days, checked to lie after the Joining Reserve. */
function periodIndices(
  staff: Doc<"staff">,
  from: string,
  to: string,
  what: string,
): { startIndex: number; endIndex: number } {
  const start = check(isoDateSchema.safeParse(from));
  const end = check(isoDateSchema.safeParse(to));
  if (end < start)
    throw appError("INVALID_DATE", `${what}: the end is before the start.`);
  const startIndex = joinIndexFromRealDate(start);
  const endIndex = indexOnOrBefore(end);
  const earningStart = joinIndexFromRealDate(staff.joinDate) + RESERVE_DAYS;
  if (startIndex < earningStart)
    throw appError(
      "INVALID_DATE",
      `${what} must start after the Joining Reserve (from ${toRealDate(earningStart)}).`,
    );
  if (endIndex < startIndex)
    throw appError("INVALID_DATE", `${what} has no working days.`);
  if (endIndex - startIndex + 1 > RESERVE_PERIOD_MAX_DAYS)
    throw appError(
      "INVALID_DATE",
      `${what} can be at most ${RESERVE_PERIOD_MAX_DAYS} days long.`,
    );
  return { startIndex, endIndex };
}

function overlaps(
  a: { startIndex: number; endIndex: number },
  b: { startIndex: number; endIndex: number },
) {
  return a.startIndex <= b.endIndex && b.startIndex <= a.endIndex;
}

/**
 * Pays out the reserve held now (the Joining Reserve, if still held, and any
 * later reserve period still held) in one payment, optionally together with
 * extra days (a date range: those days' pay comes out of their normal
 * payday and is paid here instead, so nothing is paid twice), and optionally
 * starts a new reserve period (those days' pay is held back from their
 * payday until the person leaves or it is paid out the same way).
 */
export const releaseReserve = adminMutation({
  args: {
    staffId: v.id("staff"),
    paidOn: v.string(),
    mode: vPaymentMode,
    note: v.optional(v.string()),
    /** Extra days paid with it (real dates, inclusive). */
    extraFrom: v.optional(v.string()),
    extraTo: v.optional(v.string()),
    /** A new reserve period (real dates, inclusive). */
    newReserveFrom: v.optional(v.string()),
    newReserveTo: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const staff = await loadStaff(ctx, ctx.admin, args.staffId);
    requireEditable(staff);
    if (staff.reserveFoldKey !== undefined)
      throw appError(
        "CONFLICT",
        "The reserve was added to a payout. Take it off that payout first.",
      );
    if (staff.lastWorkingDay !== undefined)
      throw appError(
        "CONFLICT",
        "A last working day is set: the reserve is paid with the final settlement.",
      );
    const today = todayInIndia();
    const paidOn = check(isoDateSchema.safeParse(args.paidOn));
    if (paidOn > today)
      throw appError(
        "INVALID_DATE",
        "The payment date can't be in the future.",
      );
    const note = args.note?.trim()
      ? check(noteSchema.safeParse(args.note))
      : undefined;
    if ((args.extraFrom === undefined) !== (args.extraTo === undefined))
      throw appError("INVALID_INPUT", "Give both dates for the extra days.");
    if (
      (args.newReserveFrom === undefined) !==
      (args.newReserveTo === undefined)
    )
      throw appError("INVALID_INPUT", "Give both dates for the new reserve.");

    const existing = await reservePeriodsOf(ctx, staff._id);
    const joinIndex = joinIndexFromRealDate(staff.joinDate);
    const taken = [
      { startIndex: joinIndex, endIndex: joinIndex + RESERVE_DAYS - 1 },
      ...existing,
    ];
    const extra =
      args.extraFrom !== undefined
        ? periodIndices(staff, args.extraFrom, args.extraTo!, "The extra days")
        : null;
    const fresh =
      args.newReserveFrom !== undefined
        ? periodIndices(
            staff,
            args.newReserveFrom,
            args.newReserveTo!,
            "The new reserve",
          )
        : null;
    for (const [range, what] of [
      [extra, "The extra days"],
      [fresh, "The new reserve"],
    ] as const) {
      if (range && taken.some((t) => overlaps(t, range)))
        throw appError(
          "CONFLICT",
          `${what} overlap a reserve that already exists.`,
        );
    }
    if (extra && fresh && overlaps(extra, fresh))
      throw appError(
        "CONFLICT",
        "The extra days and the new reserve can't overlap.",
      );

    const joiningHeld =
      staff.reserveStatus === "held" && staff.reservePaidKey === undefined;
    const heldPeriods = existing.filter(
      (p) => p.status === "held" && p.paidKey === undefined,
    );
    if (!joiningHeld && heldPeriods.length === 0 && !extra && !fresh)
      throw appError(
        "CONFLICT",
        "No reserve is held now. Add extra days or a new reserve period.",
      );

    const now = Date.now();
    const key = reservePayoutKey(staff._id, now);
    const paysSomething = joiningHeld || heldPeriods.length > 0 || !!extra;
    if (paysSomething) {
      if (joiningHeld)
        await ctx.db.patch(staff._id, {
          reserveStatus: "released",
          reservePaidKey: key,
        });
      for (const p of heldPeriods)
        await ctx.db.patch(p._id, { status: "released", paidKey: key });
      if (extra)
        await ctx.db.insert("reservePeriods", {
          staffId: staff._id,
          ...extra,
          kind: "extra",
          status: "released",
          paidKey: key,
          createdBy: ctx.admin.userId,
          createdAt: now,
        });
    }
    if (fresh)
      await ctx.db.insert("reservePeriods", {
        staffId: staff._id,
        ...fresh,
        kind: "reserve",
        status: "held",
        createdBy: ctx.admin.userId,
        createdAt: now,
      });

    let amount = 0;
    if (paysSomething) {
      const after = await scheduleFor(
        ctx,
        (await ctx.db.get(staff._id))!,
        today,
      );
      amount =
        after.reservePayouts.find((p) => p.key === key)?.outstanding ?? 0;
      if (amount > 0)
        await ctx.db.insert("payments", {
          staffId: staff._id,
          paydayKey: key,
          amount,
          paidOn,
          mode: args.mode,
          note: note ?? "Reserve paid out",
          recordedBy: ctx.admin.userId,
          recordedAt: now,
        });
    }
    await writeAudit(ctx, {
      organizationId: staff.organizationId,
      actorUserId: ctx.admin.userId,
      action: "reserve.paid_out",
      entityType: "staff",
      entityId: staff._id,
      staffId: staff._id,
      metadata: {
        amount,
        paidOn,
        mode: args.mode,
        joiningReserve: joiningHeld,
        reservePeriods: heldPeriods.map((p) => ({
          from: toRealDate(p.startIndex),
          to: toRealDate(p.endIndex),
        })),
        extraDays: extra && {
          from: toRealDate(extra.startIndex),
          to: toRealDate(extra.endIndex),
        },
        newReserve: fresh && {
          from: toRealDate(fresh.startIndex),
          to: toRealDate(fresh.endIndex),
        },
      },
    });
    if (amount > 0)
      await notifyPayment(ctx, staff, {
        amount,
        paidOn,
        paydayDate: null,
        remaining: 0,
      });
    return { amount };
  },
});

/** Removes a reserve period that is still held (its days go back to their normal payday). */
export const removeReservePeriod = adminMutation({
  args: { periodId: v.id("reservePeriods") },
  handler: async (ctx, { periodId }) => {
    const period = await ctx.db.get(periodId);
    if (period === null) throw appError("NOT_FOUND");
    const staff = await loadStaff(ctx, ctx.admin, period.staffId);
    requireEditable(staff);
    if (period.status !== "held" || period.paidKey !== undefined)
      throw appError(
        "CONFLICT",
        "Only a reserve that is still held can be removed.",
      );
    await ctx.db.delete(periodId);
    await writeAudit(ctx, {
      organizationId: staff.organizationId,
      actorUserId: ctx.admin.userId,
      action: "reserve.period_removed",
      entityType: "reservePeriods",
      entityId: periodId,
      staffId: staff._id,
      metadata: {
        from: toRealDate(period.startIndex),
        to: toRealDate(period.endIndex),
      },
    });
    return null;
  },
});

/**
 * Changes the dates of a reserve period, held or already paid out (a paid-out
 * period changes what its payout owes). The days that leave or join it go
 * back to, or come out of, their normal payday. Refused if it would overlap
 * another reserve, or leave more paid on a payday than it owes.
 */
export const updateReservePeriod = adminMutation({
  args: { periodId: v.id("reservePeriods"), from: v.string(), to: v.string() },
  handler: async (ctx, args) => {
    const period = await ctx.db.get(args.periodId);
    if (period === null) throw appError("NOT_FOUND");
    const staff = await loadStaff(ctx, ctx.admin, period.staffId);
    requireEditable(staff);
    const what = period.kind === "extra" ? "The extra days" : "The reserve";
    const range = periodIndices(staff, args.from, args.to, what);
    const others = (await reservePeriodsOf(ctx, staff._id)).filter(
      (p) => p._id !== period._id,
    );
    if (others.some((p) => overlaps(p, range)))
      throw appError("CONFLICT", `${what} would overlap another reserve.`);
    await withMoneyCheck(ctx, staff, () => ctx.db.patch(period._id, range));
    await writeAudit(ctx, {
      organizationId: staff.organizationId,
      actorUserId: ctx.admin.userId,
      action: "reserve.period_updated",
      entityType: "reservePeriods",
      entityId: period._id,
      staffId: staff._id,
      metadata: {
        kind: period.kind,
        status: period.status,
        before: {
          from: toRealDate(period.startIndex),
          to: toRealDate(period.endIndex),
        },
        after: {
          from: toRealDate(range.startIndex),
          to: toRealDate(range.endIndex),
        },
      },
    });
    return null;
  },
});

/**
 * Confirms the final settlement: records a payment for everything still
 * owed (each payday, plus the reserve and unsettled adjustments), releases
 * the reserve unless forfeited, and marks the person as exited. Their login
 * stays, read-only, so they can see their history.
 */
export const confirmSettlement = adminMutation({
  args: {
    staffId: v.id("staff"),
    paidOn: v.string(),
    mode: v.union(v.literal("cash"), v.literal("upi"), v.literal("bank")),
    note: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const staff = await loadStaff(ctx, ctx.admin, args.staffId);
    requireEditable(staff);
    const paidOn = check(isoDateSchema.safeParse(args.paidOn));
    const note = args.note ? check(noteSchema.safeParse(args.note)) : undefined;
    const today = todayInIndia();
    if (staff.lastWorkingDay === undefined)
      throw appError("CONFLICT", "Set the last working day first.");
    if (staff.lastWorkingDay > today)
      throw appError(
        "INVALID_DATE",
        "The settlement can be confirmed once the last working day has come.",
      );
    if (paidOn > today)
      throw appError(
        "INVALID_DATE",
        "The payment date can't be in the future.",
      );
    return await recordSettlement(
      ctx,
      staff,
      { paidOn, mode: args.mode, note },
      ctx.admin.userId,
      today,
    );
  },
});

/**
 * Gives a staff member who forgot their password a temporary one, shown
 * once to the admin. Their devices are signed out and they must choose a
 * new password at next sign-in. Admin accounts can't be reset here.
 */
export const resetPassword = adminAction({
  args: { staffId: v.id("staff") },
  handler: async (ctx, args): Promise<{ temporaryPassword: string }> => {
    const target = await ctx.runQuery(internal.people.resetTarget, {
      staffId: args.staffId,
      organizationId: ctx.admin.organizationId,
    });
    const password = temporaryPassword();
    await modifyAccountCredentials(ctx, {
      provider: PHONE_PASSWORD_PROVIDER,
      account: { id: target.phone, secret: password },
    });
    await invalidateSessions(ctx, { userId: target.userId });
    await ctx.runMutation(internal.people.recordPasswordReset, {
      staffId: args.staffId,
      actorUserId: ctx.admin.userId,
    });
    return { temporaryPassword: password };
  },
});

export const resetTarget = internalQuery({
  args: { staffId: v.id("staff"), organizationId: v.id("organizations") },
  returns: v.object({ userId: v.id("users"), phone: v.string() }),
  handler: async (ctx, { staffId, organizationId }) => {
    const staff = await loadStaff(
      ctx,
      { organization: { _id: organizationId } },
      staffId,
    );
    const user = await ctx.db.get(staff.userId);
    if (!user?.phone) throw appError("NOT_FOUND");
    if (user.role !== "staff")
      throw appError("FORBIDDEN", "Admin passwords can't be reset here.");
    return { userId: staff.userId, phone: user.phone };
  },
});

export const recordPasswordReset = internalMutation({
  args: { staffId: v.id("staff"), actorUserId: v.id("users") },
  handler: async (ctx, { staffId, actorUserId }) => {
    const staff = (await ctx.db.get(staffId))!;
    await ctx.db.patch(staff.userId, { mustChangePassword: true });
    await writeAudit(ctx, {
      organizationId: staff.organizationId,
      actorUserId,
      action: "staff.password_reset",
      entityType: "staff",
      entityId: staffId,
      staffId,
    });
    return null;
  },
});
