import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

export type AuditAction =
  | "setup.first_admin_created"
  | "dev.seeded"
  | "staff.created"
  | "staff.updated"
  | "staff.password_reset"
  | "user.password_changed"
  | "salary.revised"
  | "salary.mode_changed"
  | "salary.revision_cancelled"
  | "payment.recorded"
  | "payment.removed"
  | "payment.updated"
  | "payday.changed"
  | "payday.change_cleared"
  | "adjustment.added"
  | "adjustment.removed"
  | "adjustment.updated"
  | "exit.last_day_set"
  | "exit.cancelled"
  | "exit.settled"
  | "reserve.forfeited"
  | "reserve.restored"
  | "reserve.paid_out"
  | "reserve.period_removed"
  | "reserve.period_updated"
  | "organization.created"
  | "organization.renamed"
  | "property.added"
  | "property.renamed"
  | "report.exported"
  | "migration.assigned_existing_data"
  | "staff.marking_changed"
  | "staff.deleted"
  | "salary.corrected"
  | "admin.added"
  | "admin.removed"
  | "admin.password_reset"
  | "sso.signed_in"
  | "sso.access_revoked"
  | "hub.person_synced"
  | "hub.property_linked"
  | "staff.payout_updated"
  | "staff.payout_requested"
  | "staff.payout_approved"
  | "staff.payout_rejected"
  | "past_record.added"
  | "past_record.removed"
  | "past_record.updated"
  | "migration.past_entries_converted"
  | "payday.hold_released"
  | "payday.held"
  | "rolling_reserve.started"
  | "rolling_reserve.staff_moved"
  | "rolling_reserve.undone"
  | "staff.pay_held"
  | "staff.pay_hold_removed"
  | "hold_back.added"
  | "hold_back.removed"
  | "hold_back.paid"
  | "hold_back.unpaid"
  | "reserve.added_to_payout"
  | "reserve.removed_from_payout";

/**
 * Appends one entry to the admin audit log. Never put passwords, tokens or
 * other secrets in `metadata`.
 */
export async function writeAudit(
  ctx: Pick<MutationCtx, "db">,
  entry: {
    /** The organisation the action belongs to (undefined only for setup outside any organisation). */
    organizationId: Id<"organizations"> | undefined;
    actorUserId: Id<"users"> | undefined;
    action: AuditAction;
    entityType: string;
    entityId: string;
    staffId?: Id<"staff">;
    metadata?: Record<string, unknown>;
  },
): Promise<void> {
  await ctx.db.insert("auditLog", { ...entry, createdAt: Date.now() });
}
