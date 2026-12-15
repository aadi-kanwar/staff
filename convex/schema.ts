import { authTables } from "@convex-dev/auth/server";
import { vPayout, vPayoutRequest } from "./lib/payout";
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import {
  vAdjustmentType,
  vAttendanceStatus,
  vPayMode,
  vNotificationSettings,
  vRecordStatus,
  vReserveStatus,
  vRole,
  vStaffStatus,
  vStoredPaymentMode,
} from "./lib/validators";

/**
 * Staff attendance & salary data model.
 *
 * Convex has no unique constraints. Every "one per X" rule below is
 * enforced inside the mutation that inserts the row (look up by index
 * first, then insert or update). Mutations are transactional, so this is safe.
 *
 * Paydays are NOT stored: convex/lib/payroll.ts computes them from
 * salaryTerms, attendance, adjustments and payments. Adjustments and
 * payments point at a payday by its deterministic key,
 * `${staffId}:${virtualPaydayIndex}` (or `${staffId}:final` for the
 * leaver's final settlement extras).
 *
 * Dates are real dates "YYYY-MM-DD" in Asia/Kolkata; "...Index" fields are
 * days on the 30-day company calendar (convex/lib/companyCalendar.ts).
 *
 * As in MealSync, an organisation (one per Admin) has one or more
 * properties. Every staff member belongs to one property of one
 * organisation; an admin sees every property of their organisation and
 * nothing of any other. Rows that hang off a staff member (terms,
 * attendance, adjustments, payments) reach the organisation through it.
 */
export default defineSchema({
  ...authTables,

  // Admin Hub sign-in tickets already used (by their one-time `jti`), so a
  // ticket can't be used twice. Rows older than 10 minutes are deleted by a
  // scheduled job; by then the ticket has long expired anyway.
  ssoUsedTickets: defineTable({
    jti: v.string(), // unique
    usedAt: v.number(),
  })
    .index("by_jti", ["jti"])
    .index("by_usedAt", ["usedAt"]),

  organizations: defineTable({
    name: v.string(),
    status: vRecordStatus,
    /** The admin's choices for phone notifications (absent: defaults; see lib/notificationText.ts). */
    notificationSettings: v.optional(vNotificationSettings),
    /** Rolling reserve for everyone from this month (YYYY-MM-01): monthly pay, days 1–10 as the reserve. */
    rollingReserveFrom: v.optional(v.string()),
    createdBy: v.optional(v.id("users")),
    createdAt: v.number(),
  }),

  properties: defineTable({
    organizationId: v.id("organizations"),
    name: v.string(), // unique within the organisation (case-insensitive)
    status: vRecordStatus,
    createdAt: v.number(),
    /** The property's id in the Livoza Hub (set by the hub's sync or import). */
    hubPropertyId: v.optional(v.string()),
  })
    .index("by_org_status", ["organizationId", "status"])
    .index("by_hubPropertyId", ["hubPropertyId"]),

  // Convex Auth's users table, plus who the account belongs to.
  users: defineTable({
    name: v.optional(v.string()),
    image: v.optional(v.string()),
    email: v.optional(v.string()),
    emailVerificationTime: v.optional(v.number()),
    phone: v.optional(v.string()), // E.164: the login identifier
    phoneVerificationTime: v.optional(v.number()),
    isAnonymous: v.optional(v.boolean()),
    // Absent until the account is set up by an admin (or the first-admin script).
    role: v.optional(vRole),
    /** The organisation the account belongs to. Absent for an admin who hasn't set one up yet. */
    organizationId: v.optional(v.id("organizations")),
    /** Set when an admin created the account or reset its password. */
    mustChangePassword: v.optional(v.boolean()),
    disabled: v.optional(v.boolean()),
    /** True once a master admin has signed in through the Admin Hub (single sign-on). */
    ssoManaged: v.optional(v.boolean()),
    /** The person's id in the Livoza Hub, once the hub has synced or signed them in. */
    hubUserId: v.optional(v.string()),
  })
    .index("email", ["email"])
    .index("phone", ["phone"])
    .index("by_hubUserId", ["hubUserId"])
    .index("by_role", ["role"])
    .index("by_org_role", ["organizationId", "role"]),

  staff: defineTable({
    organizationId: v.id("organizations"),
    propertyId: v.id("properties"), // a property of organizationId
    userId: v.id("users"), // unique
    name: v.string(),
    phone: v.string(), // E.164, same as the login
    department: v.string(),
    joinDate: v.string(),
    status: vStaffStatus,
    lastWorkingDay: v.optional(v.string()),
    /** Rolling reserve from this month (YYYY-MM-01); see lib/payroll.ts. */
    rollingFrom: v.optional(v.string()),
    /** Rolling reserve: the payday (key) the old reserve was added to ("Add reserve to payout"). */
    reserveFoldKey: v.optional(v.string()),
    /** "Hold pay": since this date all their unpaid pay waits for a decision and attendance can't be marked. */
    payHeldSince: v.optional(v.string()),
    reserveStatus: vReserveStatus,
    reserveForfeitReason: v.optional(v.string()),
    /** Set when the Joining Reserve was paid out early: the payout key it was paid under. */
    reservePaidKey: v.optional(v.string()),
    /** Where their salary is paid (UPI / bank), as approved or set by an admin. */
    payout: v.optional(vPayout),
    /** A change they asked for, waiting for an admin's approval. */
    payoutRequest: v.optional(vPayoutRequest),
    /** May mark attendance for the other staff of their property (set by an admin). */
    canMarkAttendance: v.optional(v.boolean()),
    /** Unmarked days before this date are not flagged (tracking hadn't begun for them). */
    attendanceFrom: v.string(),
    createdAt: v.number(),
    createdBy: v.optional(v.id("users")),
    exitedAt: v.optional(v.number()),
  })
    .index("by_user", ["userId"])
    .index("by_org", ["organizationId"])
    .index("by_property", ["propertyId"])
    .index("by_phone", ["phone"]),

  // Salary history. The earliest row is the terms at joining (it fixes the
  // Joining Reserve); later rows may start on any day after it (the cycle
  // running then is cut short; the new terms win from their date).
  salaryTerms: defineTable({
    staffId: v.id("staff"),
    effectiveFromIndex: v.number(),
    monthlySalary: v.number(),
    payMode: vPayMode,
    /** Custom cycle only: length in days, and days after its last day that it is paid. */
    cycleDays: v.optional(v.number()),
    payDelayDays: v.optional(v.number()),
    createdBy: v.optional(v.id("users")),
    createdAt: v.number(),
  }).index("by_staff_effective", ["staffId", "effectiveFromIndex"]),

  // Rolling reserve: each person's salary rows as they were just before the
  // move, so "Undo rolling reserve" can put them back exactly.
  rollingSnapshots: defineTable({
    organizationId: v.id("organizations"),
    staffId: v.id("staff"),
    from: v.string(),
    /** The pay mode fields of each salary row before the move. */
    rows: v.array(
      v.object({
        termsId: v.id("salaryTerms"),
        payMode: vPayMode,
        cycleDays: v.optional(v.number()),
        payDelayDays: v.optional(v.number()),
      }),
    ),
    /** The monthly row the move added at the start month, if any. */
    addedTermsId: v.optional(v.id("salaryTerms")),
    createdAt: v.number(),
  })
    .index("by_staff", ["staffId"])
    .index("by_org", ["organizationId"]),

  // Reserve periods after joining: days whose pay is held back from their
  // payday ("held", paid with the final settlement) or was paid early with a
  // reserve payout ("released", `paidKey` = that payout's key). Periods of
  // one person never overlap each other or the Joining Reserve.
  reservePeriods: defineTable({
    staffId: v.id("staff"),
    startIndex: v.number(),
    endIndex: v.number(),
    /** "reserve": held as a new reserve; "extra": extra days paid with a reserve payout. */
    kind: v.union(v.literal("reserve"), v.literal("extra")),
    status: vReserveStatus,
    paidKey: v.optional(v.string()),
    createdBy: v.optional(v.id("users")),
    createdAt: v.number(),
  }).index("by_staff", ["staffId"]),

  // An admin's change to one payday (by key): the date it is paid on and/or a
  // fixed amount to pay instead of the calculated one. One per payday.
  paydayOverrides: defineTable({
    staffId: v.id("staff"),
    paydayKey: v.string(),
    dueDate: v.optional(v.string()),
    amount: v.optional(v.number()), // whole rupees, ≥ 0
    note: v.optional(v.string()),
    /** A leaver's payday on hold: the admin let it be paid. */
    release: v.optional(v.boolean()),
    updatedBy: v.optional(v.id("users")),
    updatedAt: v.number(),
  })
    .index("by_staff", ["staffId"])
    .index("by_payday", ["paydayKey"]),

  // Current mark only. One per staff + date.
  attendance: defineTable({
    staffId: v.id("staff"),
    date: v.string(),
    status: vAttendanceStatus,
    markedBy: v.id("users"),
    updatedAt: v.number(),
  })
    .index("by_staff_date", ["staffId", "date"])
    .index("by_date", ["date"]),

  // Append-only: every change to attendance, never edited or deleted.
  attendanceLog: defineTable({
    organizationId: v.optional(v.id("organizations")),
    staffId: v.id("staff"),
    date: v.string(),
    oldStatus: v.union(vAttendanceStatus, v.null()), // null: the day had no mark yet
    newStatus: vAttendanceStatus,
    changedBy: v.id("users"),
    changedAt: v.number(),
  })
    .index("by_org_changedAt", ["organizationId", "changedAt"])
    .index("by_staff_changedAt", ["staffId", "changedAt"]),

  adjustments: defineTable({
    staffId: v.id("staff"),
    type: vAdjustmentType,
    amount: v.number(), // whole rupees, > 0
    note: v.string(),
    date: v.string(),
    paydayKey: v.string(),
    /** Past bonuses / deductions entered by period: the dates they were for. */
    periodFrom: v.optional(v.string()),
    periodTo: v.optional(v.string()),
    createdBy: v.optional(v.id("users")),
    createdAt: v.number(),
  })
    .index("by_staff", ["staffId"])
    .index("by_payday", ["paydayKey"]),

  // Money held back from a payday to be paid later ("Hold back"): owed
  // again on `releasedKey` once added to a payout, else with the final settlement.
  holdBacks: defineTable({
    staffId: v.id("staff"),
    amount: v.number(), // whole rupees, > 0
    note: v.string(),
    paydayKey: v.string(),
    releasedKey: v.optional(v.string()),
    createdBy: v.optional(v.id("users")),
    createdAt: v.number(),
  }).index("by_staff", ["staffId"]),

  payments: defineTable({
    staffId: v.id("staff"),
    paydayKey: v.string(),
    amount: v.number(), // whole rupees, > 0
    paidOn: v.string(),
    mode: vStoredPaymentMode,
    note: v.optional(v.string()),
    /** Past payments entered by period: the salary period the admin said it was for. */
    periodFrom: v.optional(v.string()),
    periodTo: v.optional(v.string()),
    recordedBy: v.optional(v.id("users")),
    recordedAt: v.number(),
  })
    .index("by_staff", ["staffId"])
    .index("by_payday", ["paydayKey"]),

  // Past payments, for the record only: what was paid before (outside the
  // app) for a period, as one breakdown (salary + bonus − deduction). They
  // never count towards what's owed, the ledger or any totals; they're shown
  // on the calendars and in the payment history.
  pastRecords: defineTable({
    staffId: v.id("staff"),
    from: v.string(), // the period it was for
    to: v.string(),
    salary: v.number(), // whole rupees, ≥ 0
    bonus: v.number(),
    deduction: v.number(),
    paidOn: v.optional(v.string()),
    mode: v.optional(vStoredPaymentMode),
    note: v.optional(v.string()),
    /** "converted": made from an entry saved with the earlier version, not entered as a record. */
    source: v.optional(v.literal("converted")),
    createdBy: v.optional(v.id("users")),
    createdAt: v.number(),
  }).index("by_staff", ["staffId"]),

  // Phones/browsers that receive notifications. One per endpoint.
  pushSubscriptions: defineTable({
    organizationId: v.id("organizations"),
    userId: v.id("users"),
    endpoint: v.string(), // unique
    p256dh: v.string(),
    auth: v.string(),
    createdAt: v.number(),
  })
    .index("by_endpoint", ["endpoint"])
    .index("by_user", ["userId"]),

  // Scheduled notifications already sent, so each goes out once per day and time.
  notificationRuns: defineTable({
    organizationId: v.id("organizations"),
    kind: v.string(), // "payday" | "marking"
    date: v.string(), // India date
    time: v.string(), // "HH:mm"
    sentAt: v.number(),
    recipients: v.number(),
  }).index("by_org_kind_date_time", ["organizationId", "kind", "date", "time"]),

  // Sign-in abuse protection (copied from MealSync): failed attempts per phone.
  authAttemptLimits: defineTable({
    key: v.string(),
    windowStart: v.number(),
    count: v.number(),
  }).index("by_key", ["key"]),

  // Append-only log of admin actions: salary revisions, mode changes,
  // payments, exits, forfeits... Never store passwords or tokens here.
  auditLog: defineTable({
    organizationId: v.optional(v.id("organizations")), // absent for setup steps outside any organisation
    actorUserId: v.optional(v.id("users")), // absent for setup steps run from the CLI
    action: v.string(),
    entityType: v.string(),
    entityId: v.string(),
    staffId: v.optional(v.id("staff")),
    metadata: v.optional(v.any()),
    createdAt: v.number(),
  })
    .index("by_org_createdAt", ["organizationId", "createdAt"])
    .index("by_staff_createdAt", ["staffId", "createdAt"]),
});
