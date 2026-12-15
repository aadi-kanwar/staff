"use client";

import { useAction, useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import {
  BadgeAlert,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Copy,
  CirclePause,
  CirclePlay,
  DoorOpen,
  History,
  KeyRound,
  Pencil,
  PiggyBank,
  ShieldOff,
  Trash2,
  Undo2,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { formatPhoneForDisplay } from "@convex/lib/inputRules";
import {
  AddAdjustmentDialog,
  PastPaymentDialog,
  PaymentModeSelect,
  RecordPaymentDialog,
} from "@/components/admin/money-dialogs";
import {
  EditAdjustmentDialog,
  EditPaydayDialog,
  EditPaymentDialog,
  EditReservePeriodDialog,
} from "@/components/admin/edit-dialogs";
import { PaydayBreakdown } from "@/components/admin/payday-breakdown";
import {
  PayModeFields,
  payModeArgs,
  payModeState,
  type PayModeValue,
} from "@/components/admin/pay-mode-fields";
import { StaffMonth } from "@/components/admin/staff-month";
import { PaydayStatusBadge } from "@/components/app/payday-status";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { DetailList } from "@/components/ui/stat";
import { EmptyState } from "@/components/ui/states";
import { StatusBadge } from "@/components/ui/status-badge";
import { TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";
import { toast } from "@/components/ui/toaster";
import { cn } from "@/lib/utils";
import { PayoutDialog, PayoutList } from "@/components/app/payout";
import {
  nextPeriodOf,
  PayPeriodGrid,
  periodStateOf,
  type CalendarPeriod,
} from "@/components/app/pay-period-grid";
import { usePropertyScope } from "@/components/app/property-scope";
import { friendlyError } from "@/lib/errors";
import {
  addMonths,
  formatDate,
  formatDateTime,
  formatDay,
  formatINR,
  formatMonth,
  todayIn,
} from "@/lib/format";
import { ADJUSTMENT_LABEL, PAYMENT_MODE_LABEL } from "@/lib/labels";

export type StaffData = NonNullable<FunctionReturnType<typeof api.people.get>>;
type Props = { data: StaffData };

function SectionTitle({
  children,
  description,
}: {
  children: React.ReactNode;
  description?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1">
      <h2 className="font-serif text-2xl tracking-tight">{children}</h2>
      {description ? (
        <p className="text-sm text-foreground-secondary">{description}</p>
      ) : null}
    </div>
  );
}

/** Runs a mutation with a toast, and returns whether it worked. */
function useRun() {
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<unknown>, success: string) => {
    setBusy(true);
    try {
      await work();
      toast.success(success);
      return true;
    } catch (error) {
      toast.error(friendlyError(error));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, run };
}

// --- Profile -----------------------------------------------------------------

export function ProfileTab({ data }: Props) {
  const { profile } = data;
  return (
    <>
      <Card>
        <CardBody className="flex flex-col gap-4">
          <DetailList
            rows={[
              { label: "Name", value: profile.name },
              {
                label: "Mobile (login)",
                value: formatPhoneForDisplay(profile.phone),
              },
              { label: "Property", value: profile.propertyName },
              { label: "Department", value: profile.department },
              { label: "Joined", value: formatDate(profile.joinDate) },
              {
                label: "Attendance tracked from",
                value: formatDate(profile.attendanceFrom),
              },
              {
                label: "Status",
                value: profile.status === "active" ? "Working" : "Left",
              },
              ...(profile.lastWorkingDay
                ? [
                    {
                      label: "Last working day",
                      value: formatDate(profile.lastWorkingDay),
                    },
                  ]
                : []),
              {
                label: "Password",
                value: profile.mustChangePassword
                  ? "Temporary (not changed yet)"
                  : "Chosen by them",
              },
              {
                label: "Attendance marking",
                value: profile.canMarkAttendance
                  ? "Can mark the other staff at their property"
                  : "No",
              },
            ]}
          />
          <div className="flex flex-wrap gap-2">
            <EditProfileDialog data={data} />
            <ResetPasswordDialog
              staffId={data.profile.staffId}
              name={data.profile.name}
            />
            <MarkingToggle data={data} />
          </div>
          <div className="flex flex-col gap-2 border-t border-border pt-4">
            <p className="text-sm text-foreground-secondary">
              Deleting removes their login and every record (salary, attendance,
              payments) for good. Use the Exit tab instead if they&apos;ve
              simply left.
            </p>
            <DeleteStaffDialog data={data} />
          </div>
        </CardBody>
      </Card>
      <PayoutCard data={data} />
    </>
  );
}

/** Profile tab: where the salary is paid, editable by the admin. */
function PayoutCard({ data }: Props) {
  const setPayout = useMutation(api.people.setPayout);
  const { profile } = data;
  return (
    <section aria-labelledby="payout" className="flex flex-col gap-2">
      <h3 id="payout" className="font-serif text-xl">
        Salary payment details
      </h3>
      <Card>
        <CardBody className="flex flex-col gap-3">
          <PayoutList details={profile.payout} />
          {profile.payoutUpdatedAt ? (
            <p className="text-xs text-foreground-secondary">
              Last changed {formatDateTime(profile.payoutUpdatedAt)}
            </p>
          ) : null}
          <PayoutDialog
            initial={profile.payout}
            trigger={
              profile.payout ? "Edit payment details" : "Add payment details"
            }
            title="Salary payment details"
            description={`Where ${profile.name}'s salary is paid. Saving this replaces anything they asked for.`}
            saveLabel="Save"
            onSave={async (details) => {
              await setPayout({ staffId: profile.staffId, details });
              toast.success("Payment details saved.");
            }}
          />
        </CardBody>
      </Card>
    </section>
  );
}

/**
 * Shown at the top of a staff member's page while they've asked to change
 * where their salary is paid: the new details, to approve or reject.
 */
export function PayoutRequestBanner({ data }: Props) {
  const approve = useMutation(api.people.approvePayout);
  const reject = useMutation(api.people.rejectPayout);
  const { busy, run } = useRun();
  const request = data.profile.payoutRequest;
  if (!request) return null;
  return (
    <div
      className="flex flex-col gap-3 rounded-md border-2 border-warning-border bg-warning-subtle p-4"
      role="region"
      aria-label="Payment details to approve"
    >
      <div className="flex flex-col gap-0.5">
        <p className="flex items-center gap-2 font-semibold text-warning">
          <Icon icon={BadgeAlert} />
          Payment details waiting for your approval
        </p>
        <p className="text-sm text-foreground-secondary">
          {data.profile.name} asked on {formatDateTime(request.submittedAt)} to
          be paid here instead
          {data.profile.payout ? " of the details on their profile" : ""}.
        </p>
      </div>
      <div className="rounded-md bg-surface px-3 py-2">
        <PayoutList details={request} />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          loading={busy}
          onClick={() =>
            run(
              () => approve({ staffId: data.profile.staffId }),
              "Approved. These are now their payment details.",
            )
          }
        >
          Approve
        </Button>
        <Button
          variant="secondary"
          loading={busy}
          onClick={() =>
            run(
              () => reject({ staffId: data.profile.staffId }),
              "Rejected. Their details stay as they were.",
            )
          }
        >
          Reject
        </Button>
      </div>
    </div>
  );
}

/** Deletes the staff member for good, after typing their name. */
function DeleteStaffDialog({ data }: Props) {
  const remove = useMutation(api.people.deleteStaff);
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const { profile } = data;
  const matches =
    typed.trim().toLowerCase() === profile.name.trim().toLowerCase();
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setTyped("");
      }}
    >
      <DialogTrigger asChild>
        <Button variant="destructive" className="self-start">
          <Icon icon={Trash2} />
          Delete staff member
        </Button>
      </DialogTrigger>
      <DialogContent
        title={`Delete ${profile.name}?`}
        description="This removes their login, salary history, attendance, adjustments and payments for good. It can't be undone. The audit log keeps a note that they were deleted."
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            try {
              await remove({ staffId: profile.staffId, confirmName: typed });
              toast.success(`${profile.name} was deleted.`);
              router.replace("/admin/staff");
            } catch (error) {
              toast.error(friendlyError(error));
              setBusy(false);
            }
          }}
        >
          <Field id="delete-name" label={`Type “${profile.name}” to confirm`}>
            {(p) => (
              <Input
                {...p}
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                autoComplete="off"
              />
            )}
          </Field>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="ghost">Cancel</Button>
            </DialogClose>
            <Button
              type="submit"
              variant="destructive"
              loading={busy}
              disabled={!matches}
            >
              Delete for good
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Gives or takes away attendance marking (for the other staff of their property). */
function MarkingToggle({ data }: Props) {
  const setMarking = useMutation(api.people.setMarking);
  const { busy, run } = useRun();
  const { profile } = data;
  if (profile.status !== "active" && !profile.canMarkAttendance) return null;
  const allowed = profile.canMarkAttendance;
  return (
    <Button
      variant="secondary"
      loading={busy}
      onClick={() =>
        run(
          () => setMarking({ staffId: profile.staffId, allowed: !allowed }),
          allowed
            ? `${profile.name} can no longer mark attendance.`
            : `${profile.name} can now mark attendance for their property.`,
        )
      }
    >
      <Icon icon={ClipboardCheck} />
      {allowed ? "Stop attendance marking" : "Allow attendance marking"}
    </Button>
  );
}

function EditProfileDialog({ data }: Props) {
  const update = useMutation(api.people.updateProfile);
  const { busy, run } = useRun();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(data.profile.name);
  const [department, setDepartment] = useState(data.profile.department);
  const [phone, setPhone] = useState(formatPhoneForDisplay(data.profile.phone));
  const [joinDate, setJoinDate] = useState(data.profile.joinDate);
  const [propertyId, setPropertyId] = useState<string>(data.profile.propertyId);
  const active = data.profile.status === "active";
  const { properties } = usePropertyScope();
  const canMove = data.profile.status === "active" && properties.length > 1;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setName(data.profile.name);
          setDepartment(data.profile.department);
          setPhone(formatPhoneForDisplay(data.profile.phone));
          setJoinDate(data.profile.joinDate);
          setPropertyId(data.profile.propertyId);
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="secondary">
          <Icon icon={Pencil} />
          Edit
        </Button>
      </DialogTrigger>
      <DialogContent
        title="Edit details"
        description="Changing the mobile number changes their login; their password stays the same."
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={async (e) => {
            e.preventDefault();
            if (
              await run(
                () =>
                  update({
                    staffId: data.profile.staffId,
                    name,
                    department,
                    phone,
                    joinDate: active ? joinDate : undefined,
                    staffPropertyId: canMove
                      ? (propertyId as Id<"properties">)
                      : undefined,
                  }),
                "Saved.",
              )
            )
              setOpen(false);
          }}
        >
          <Field id="edit-name" label="Full name">
            {(p) => (
              <Input
                {...p}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            )}
          </Field>
          <Field id="edit-phone" label="Mobile number (login)">
            {(p) => (
              <Input
                {...p}
                type="tel"
                inputMode="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
              />
            )}
          </Field>
          <Field id="edit-dept" label="Department">
            {(p) => (
              <Input
                {...p}
                value={department}
                onChange={(e) => setDepartment(e.target.value)}
              />
            )}
          </Field>
          {active ? (
            <Field
              id="edit-join"
              label="Joining date"
              hint="Moves the Joining Reserve and paydays. Not allowed while payments sit on paydays that would move."
            >
              {(p) => (
                <Input
                  {...p}
                  type="date"
                  value={joinDate}
                  onChange={(e) => setJoinDate(e.target.value)}
                />
              )}
            </Field>
          ) : null}
          {canMove ? (
            <Field
              id="edit-property"
              label="Property"
              hint="Moving them doesn't change their pay or history."
            >
              {(p) => (
                <NativeSelect
                  {...p}
                  value={propertyId}
                  onChange={(e) => setPropertyId(e.target.value)}
                >
                  {properties.map((property) => (
                    <option
                      key={property.propertyId}
                      value={property.propertyId}
                    >
                      {property.name}
                    </option>
                  ))}
                </NativeSelect>
              )}
            </Field>
          ) : null}
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="ghost">Cancel</Button>
            </DialogClose>
            <Button type="submit" loading={busy}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ResetPasswordDialog({
  staffId,
  name,
}: {
  staffId: StaffData["profile"]["staffId"];
  name: string;
}) {
  const reset = useAction(api.people.resetPassword);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [password, setPassword] = useState<string | null>(null);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setPassword(null);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="secondary">
          <Icon icon={KeyRound} />
          Reset password
        </Button>
      </DialogTrigger>
      <DialogContent
        title="Reset password"
        description={
          password
            ? "Tell them this password in person. It's shown only once."
            : `${name} gets a temporary password, is signed out everywhere, and must choose a new password at next sign-in.`
        }
      >
        {password ? (
          <>
            <p className="rounded-md border border-border bg-subtle px-4 py-3 text-center font-mono text-2xl tracking-widest">
              {password}
            </p>
            <DialogFooter>
              <Button
                variant="secondary"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(password);
                    toast.success("Copied.");
                  } catch {
                    toast.error("Couldn't copy. Please write it down.");
                  }
                }}
              >
                <Icon icon={Copy} />
                Copy
              </Button>
              <DialogClose asChild>
                <Button>Done</Button>
              </DialogClose>
            </DialogFooter>
          </>
        ) : (
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="ghost">Cancel</Button>
            </DialogClose>
            <Button
              loading={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  setPassword((await reset({ staffId })).temporaryPassword);
                } catch (error) {
                  toast.error(friendlyError(error));
                } finally {
                  setBusy(false);
                }
              }}
            >
              Reset password
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

// --- Salary terms --------------------------------------------------------------

export function SalaryTab({ data }: Props) {
  const remove = useMutation(api.people.deleteTerms);
  const { busy, run } = useRun();
  return (
    <>
      <SectionTitle description="The earliest row is the salary at joining (it fixes the Joining Reserve). A change can start on any day: the pay cycle running that day ends the day before, and the new salary and pay mode apply from that day. The newest change wins: setting one earlier than a change already saved replaces that later change.">
        Salary history
      </SectionTitle>
      <Table>
        <THead>
          <TR>
            <TH>From</TH>
            <TH>Monthly salary</TH>
            <TH>Pay mode</TH>
            <TH />
          </TR>
        </THead>
        <TBody>
          {[...data.terms].reverse().map((t) => (
            <TR key={t.termsId}>
              <TD className="whitespace-nowrap">
                {formatDate(t.effectiveFromDate)}
              </TD>
              <TD className="tabular">{formatINR(t.monthlySalary)}</TD>
              <TD>{t.payModeLabel}</TD>
              <TD className="text-right">
                {t.isCurrent ? (
                  <StatusBadge tone="success" icon={KeyRound}>
                    Current
                  </StatusBadge>
                ) : null}
                {t.isFuture ? (
                  <StatusBadge tone="info" icon={ChevronRight}>
                    Scheduled
                  </StatusBadge>
                ) : null}
                <span className="inline-flex flex-wrap justify-end gap-1">
                  {t.canEdit ? (
                    <EditTermsDialog
                      terms={t}
                      isJoining={t.termsId === data.terms[0].termsId}
                    />
                  ) : null}
                  {t.canDelete ? (
                    <Button
                      variant="ghost"
                      loading={busy}
                      onClick={() => {
                        if (
                          !window.confirm(
                            `Remove the change from ${formatDate(t.effectiveFromDate)}?`,
                          )
                        )
                          return;
                        void run(
                          () => remove({ termsId: t.termsId }),
                          "Salary change removed.",
                        );
                      }}
                    >
                      <Icon icon={Undo2} />
                      Remove
                    </Button>
                  ) : null}
                </span>
              </TD>
            </TR>
          ))}
        </TBody>
      </Table>
      {data.revisionRange !== null ? (
        <ReviseForm data={data} range={data.revisionRange} />
      ) : (
        <Banner tone="info">
          {data.profile.status === "exited"
            ? "This person has left."
            : "Salary can't be revised while a last working day is set."}
        </Banner>
      )}
    </>
  );
}

type TermsRow = Props["data"]["terms"][number];

/** Corrects one salary row: amount, pay mode and, for a later change, the day it starts. */
function EditTermsDialog({
  terms,
  isJoining,
}: {
  terms: TermsRow;
  isJoining: boolean;
}) {
  const edit = useMutation(api.people.editTerms);
  const { busy, run } = useRun();
  const [open, setOpen] = useState(false);
  const [salary, setSalary] = useState(String(terms.monthlySalary));
  const [mode, setMode] = useState(payModeState(terms));
  const [start, setStart] = useState(terms.effectiveFromDate);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setSalary(String(terms.monthlySalary));
          setMode(payModeState(terms));
          setStart(terms.effectiveFromDate);
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="ghost">
          <Icon icon={Pencil} />
          Edit
        </Button>
      </DialogTrigger>
      <DialogContent
        title={isJoining ? "Edit salary at joining" : "Edit salary change"}
        description="Recalculates every payday it covers. Payments and adjustments on paydays that change move to the payday now covering the same days."
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={async (e) => {
            e.preventDefault();
            if (mode.payMode === "") return;
            const ok = await run(
              () =>
                edit({
                  termsId: terms.termsId,
                  monthlySalary: Number(salary),
                  ...payModeArgs({
                    ...mode,
                    payMode: mode.payMode as PayModeValue,
                  }),
                  effectiveFrom: isJoining ? undefined : start,
                }),
              "Salary corrected.",
            );
            if (ok) setOpen(false);
          }}
        >
          {isJoining || terms.startRange === null ? null : (
            <Field
              id="edit-terms-start"
              label="Applies from"
              hint="Any day after the change before it (and before the change after it)."
            >
              {(p) => (
                <Input
                  {...p}
                  type="date"
                  min={terms.startRange!.min}
                  max={terms.startRange!.max ?? undefined}
                  value={start}
                  onChange={(e) => setStart(e.target.value)}
                />
              )}
            </Field>
          )}
          <Field id="edit-terms-salary" label="Monthly salary (₹)">
            {(p) => (
              <Input
                {...p}
                type="number"
                inputMode="numeric"
                min={1}
                value={salary}
                onChange={(e) => setSalary(e.target.value)}
              />
            )}
          </Field>
          <PayModeFields
            idPrefix="edit-terms"
            value={mode}
            onChange={setMode}
          />
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="ghost">Cancel</Button>
            </DialogClose>
            <Button type="submit" loading={busy}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ReviseForm({
  data,
  range,
}: Props & { range: NonNullable<StaffData["revisionRange"]> }) {
  const revise = useMutation(api.people.reviseTerms);
  const { busy, run } = useRun();
  const latest = data.terms.at(-1)!;
  const [effective, setEffective] = useState(range.suggested);
  const [salary, setSalary] = useState(String(latest.monthlySalary));
  const [mode, setMode] = useState(payModeState(latest));
  const replaces = data.terms.filter(
    (t, i) => i > 0 && t.effectiveFromDate >= effective,
  );
  return (
    <Card>
      <CardBody>
        <form
          className="grid gap-4 sm:grid-cols-3"
          onSubmit={async (e) => {
            e.preventDefault();
            if (mode.payMode === "") return;
            if (
              replaces.length > 0 &&
              !window.confirm(
                `This replaces the change${replaces.length > 1 ? "s" : ""} from ${replaces
                  .map((t) => formatDate(t.effectiveFromDate))
                  .join(", ")}. Continue?`,
              )
            )
              return;
            await run(
              () =>
                revise({
                  staffId: data.profile.staffId,
                  effectiveFrom: effective,
                  monthlySalary: Number(salary),
                  ...payModeArgs({
                    ...mode,
                    payMode: mode.payMode as PayModeValue,
                  }),
                }),
              "Revision saved.",
            );
          }}
        >
          <h3 className="font-medium sm:col-span-3">
            Revise salary or pay mode
          </h3>
          <Field
            id="rev-from"
            label="Applies from"
            hint="Any day, past or future. The cycle running that day ends the day before."
          >
            {(p) => (
              <Input
                {...p}
                type="date"
                min={range.min}
                max={range.max}
                value={effective}
                onChange={(e) => setEffective(e.target.value)}
              />
            )}
          </Field>
          <Field id="rev-salary" label="Monthly salary (₹)">
            {(p) => (
              <Input
                {...p}
                type="number"
                inputMode="numeric"
                min={1}
                value={salary}
                onChange={(e) => setSalary(e.target.value)}
              />
            )}
          </Field>
          <PayModeFields idPrefix="rev" value={mode} onChange={setMode} />
          {replaces.length > 0 ? (
            <div className="sm:col-span-3">
              <Banner tone="warning">
                The newest change wins: saving replaces the change
                {replaces.length > 1 ? "s" : ""} from{" "}
                {replaces
                  .map((t) => formatDate(t.effectiveFromDate))
                  .join(", ")}
                .
              </Banner>
            </div>
          ) : null}
          <div className="flex justify-end sm:col-span-3">
            <Button type="submit" loading={busy}>
              Save revision
            </Button>
          </div>
        </form>
      </CardBody>
    </Card>
  );
}

// --- Paydays -----------------------------------------------------------------

export function PaydaysTab({ data }: Props) {
  const { schedule, profile } = data;
  const editable = profile.status === "active";
  // Owed now first (oldest first), then upcoming (soonest first), then the
  // rest of the past (newest first).
  const owed = (p: (typeof schedule.paydays)[number]) =>
    p.dueDate <= data.today && p.outstanding > 0;
  const overdue = schedule.paydays
    .filter(owed)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const upcoming = schedule.paydays
    .filter((p) => p.dueDate > data.today)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const past = schedule.paydays
    .filter((p) => p.dueDate <= data.today && !owed(p))
    .reverse();
  const rows = [...overdue, ...upcoming, ...past];

  // The calendar above the cards: one band per payday's cycle.
  const periods: CalendarPeriod[] = schedule.paydays.map((p) => ({
    id: p.key,
    from: p.cycleStartDate,
    to: p.cycleEndDate,
    payday: p.dueDate,
    state: periodStateOf(
      {
        from: p.cycleStartDate,
        payday: p.dueDate,
        paid: p.paid,
        outstanding: p.outstanding,
      },
      data.today,
    ),
  }));
  const [selectedId, setSelectedId] = useState<string | null>(
    () => overdue[0]?.key ?? nextPeriodOf(periods)?.id ?? null,
  );
  // Selecting a period on the calendar brings its card into view.
  const select = (id: string, scroll: boolean) => {
    setSelectedId(id);
    if (!scroll) return;
    requestAnimationFrame(() =>
      document
        .getElementById(`payday-card-${id}`)
        ?.scrollIntoView({ behavior: "smooth", block: "start" }),
    );
  };
  const initialMonth =
    profile.status === "exited" && profile.lastWorkingDay
      ? profile.lastWorkingDay.slice(0, 7)
      : data.today.slice(0, 7);
  return (
    <>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <SectionTitle description="Anything owed now first, then the next six paydays (soonest first), then past ones (newest first). Paydays are worked out from salary terms, attendance and adjustments.">
          Payday schedule
        </SectionTitle>
        {editable ? (
          <div className="flex flex-wrap gap-2">
            <PastPaymentDialog staffId={profile.staffId} name={profile.name} />
            <AddAdjustmentDialog
              staffId={profile.staffId}
              targets={data.adjustmentTargets}
              defaultTarget={data.defaultAdjustmentTarget}
            />
            <HoldBackDialog data={data} />
          </div>
        ) : null}
      </div>
      {editable ? <PayHoldCard data={data} /> : null}
      <HeldBackCard data={data} />
      {schedule.oldReserveHeld > 0 ? (
        <Card>
          <CardBody className="flex flex-col gap-1">
            <span className="text-sm text-foreground-secondary">
              Joining Reserve held (from before the rolling reserve)
            </span>
            <span className="tabular font-serif text-2xl">
              {formatINR(schedule.oldReserveHeld)}
            </span>
            <span className="text-sm text-foreground-secondary">
              Not due. When you pay a payday, choose “Add reserve to payout” to
              pay it with that salary; their rolling reserve starts after.
            </span>
          </CardBody>
        </Card>
      ) : null}
      {schedule.settlement ? (
        <Banner tone="info" title="Leaving">
          Last working day {formatDate(schedule.settlement.lastWorkingDay)}. See
          the Exit tab for the final settlement.
          {schedule.onHold > 0
            ? ` ${formatINR(schedule.onHold)} of their pay is on hold: release each payday to pay it, or use Edit to pay less or nothing.`
            : ""}
        </Banner>
      ) : null}
      {rows.length > 0 ? (
        <PayPeriodGrid
          periods={periods}
          reserves={[
            ...(schedule.reserve.exists
              ? [
                  {
                    from: schedule.reserve.startDate,
                    to: schedule.reserve.endDate,
                  },
                ]
              : []),
            ...schedule.reservePeriods.map((p) => ({
              from: p.startDate,
              to: p.endDate,
            })),
          ]}
          rollingReserve={
            schedule.rolling
              ? {
                  from: schedule.rolling.startDate,
                  to: schedule.rolling.endDate,
                }
              : null
          }
          settlementDate={schedule.settlement?.dueDate ?? null}
          absences={data.absences}
          pastRecords={data.pastRecords.filter((r) => !r.converted)}
          today={data.today}
          initialMonth={initialMonth}
          selectedId={selectedId}
          onSelect={(id) => select(id, true)}
        />
      ) : null}
      {selectedId === "reserve" ? (
        <Banner tone="info" title="Reserve days">
          Joining Reserve {formatDate(schedule.reserve.startDate)} –{" "}
          {formatDate(schedule.reserve.endDate)}:{" "}
          {formatINR(schedule.reserve.amount)}, {schedule.reserve.status}
          {schedule.reservePeriods.map((p) => (
            <span key={p.id}>
              ; {formatDate(p.startDate)} – {formatDate(p.endDate)}:{" "}
              {formatINR(p.amount)}, {p.status}
            </span>
          ))}
          . Held now: {formatINR(schedule.heldReserve)}. See the Joining Reserve
          tab.
        </Banner>
      ) : null}
      {rows.length === 0 ? (
        <EmptyState title="No paydays yet" />
      ) : (
        <div className="flex flex-col gap-3">
          {rows.map((row) => (
            <Card
              key={row.key}
              id={`payday-card-${row.key}`}
              className={cn(
                "scroll-mt-20 transition-shadow",
                selectedId === row.key &&
                  "ring-2 ring-primary ring-offset-2 ring-offset-background",
              )}
              onClick={() => select(row.key, false)}
            >
              <CardBody className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-col">
                    <span className="font-serif text-xl">
                      {formatDay(row.dueDate, "EEE d MMM yyyy")}
                      {row.isFinal ? " · final cycle" : ""}
                    </span>
                    <span className="tabular text-sm text-foreground-secondary">
                      {formatINR(row.net)} net
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <PaydayStatusBadge
                      status={row.status}
                      overdue={row.overdue}
                    />
                    {editable && row.outstanding > 0 ? (
                      <RecordPaymentDialog
                        staffId={profile.staffId}
                        paydayKey={row.key}
                        outstanding={row.outstanding}
                        title={`${profile.name}, payday ${formatDay(row.dueDate, "d MMM")}`}
                        reserveToAdd={row.reserveToAdd}
                        reserveAdded={
                          row.reserveAdded ? row.reserveIncluded : 0
                        }
                        heldBackToAdd={row.heldBackToAdd}
                        heldBackPaid={row.heldBackPaid}
                        reserveNote={row.reserveNote}
                        reserveMovesFrom={row.reserveMovesFrom}
                      />
                    ) : null}
                    {editable && row.holdable ? (
                      <HoldButton
                        staffId={profile.staffId}
                        paydayKey={row.key}
                        held={row.status === "on_hold"}
                        released={row.override?.release === true}
                      />
                    ) : null}
                    {editable ? (
                      <EditPaydayDialog
                        payday={row}
                        title={`${profile.name}, payday ${formatDay(row.dueDate, "d MMM yyyy")}`}
                      />
                    ) : null}
                  </div>
                </div>
                {row.status === "on_hold" ? (
                  <p className="text-sm text-info">
                    On hold: they have left. Release it to pay as shown, or Edit
                    to pay less or nothing (with a reason).
                  </p>
                ) : null}
                <PaydayBreakdown row={row} />
                <PaydayEntries data={data} paydayKey={row.key} />
              </CardBody>
            </Card>
          ))}
        </div>
      )}
      <PastRecordsList data={data} />
    </>
  );
}

/** A leaver's payday under the rolling reserve: release it to be paid, or put it back on hold. */
/** "Hold pay": all their unpaid pay waits for a decision; attendance can't be marked. */
function PayHoldCard({ data }: Props) {
  const { profile, schedule } = data;
  const setHold = useMutation(api.paydays.setPayHold);
  const { busy, run } = useRun();
  const [open, setOpen] = useState(false);
  if (profile.payHeldSince)
    return (
      <Banner
        tone="warning"
        title={`Pay on hold since ${formatDay(profile.payHeldSince, "d MMM yyyy")}`}
        action={
          <Button
            variant="secondary"
            loading={busy}
            onClick={() =>
              run(
                () => setHold({ staffId: profile.staffId, hold: false }),
                "Hold taken off.",
              )
            }
          >
            <Icon icon={CirclePlay} />
            Take hold off
          </Button>
        }
      >
        {formatINR(schedule.onHold)} waits for your decision: release single
        paydays below, or take the hold off. Their attendance can&apos;t be
        marked while this is on. If they&apos;ve left, set their last working
        day.
      </Banner>
    );
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" className="self-start">
          <Icon icon={CirclePause} />
          Hold pay
        </Button>
      </DialogTrigger>
      <DialogContent
        title={`Hold ${profile.name}'s pay`}
        description="For someone who stopped coming without notice, or whose pay you need to stop for now."
      >
        <ul className="flex list-disc flex-col gap-1 pl-5 text-sm text-foreground-secondary">
          <li>
            Every payday not fully paid goes on hold: not owed, no reminders.
            You can still release single paydays.
          </li>
          <li>Their attendance can&apos;t be marked while it&apos;s on.</li>
          <li>Take the hold off at any time to go back to normal.</li>
        </ul>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="ghost">Cancel</Button>
          </DialogClose>
          <Button
            variant="destructive"
            loading={busy}
            onClick={async () => {
              if (
                await run(
                  () => setHold({ staffId: profile.staffId, hold: true }),
                  "Pay on hold.",
                )
              )
                setOpen(false);
            }}
          >
            Hold pay
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** "Hold back": takes an amount off a payday not paid yet, to pay later. */
function HoldBackDialog({
  data,
  defaultKey,
  triggerLabel = "Hold back",
}: Props & { defaultKey?: string; triggerLabel?: string }) {
  const { profile, schedule } = data;
  const holdBack = useMutation(api.paydays.holdBack);
  const { busy, run } = useRun();
  const choices = schedule.paydays
    .filter((p) => p.outstanding > 0 && p.status !== "on_hold")
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState("");
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const chosen = choices.find((p) => p.key === key) ?? null;
  if (choices.length === 0) return null;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setKey(
            choices.find((p) => p.key === defaultKey)?.key ??
              choices.find((p) => p.dueDate >= data.today)?.key ??
              choices[0].key,
          );
          setAmount("");
          setNote("");
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="secondary">
          <Icon icon={PiggyBank} />
          {triggerLabel}
        </Button>
      </DialogTrigger>
      <DialogContent
        title="Hold back"
        description="Takes an amount off a payday. It stays owed: add it to a later payout with “Add held back to payout”, or it's paid with the final settlement."
      >
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={async (e) => {
            e.preventDefault();
            const value = Number(amount);
            if (
              await run(
                () =>
                  holdBack({
                    staffId: profile.staffId,
                    paydayKey: key,
                    amount: value,
                    note: note.trim(),
                  }),
                `Held back ${formatINR(value)}.`,
              )
            )
              setOpen(false);
          }}
        >
          <Field id="hold-back-payday" label="From the payday of">
            {(p) => (
              <NativeSelect
                {...p}
                value={key}
                onChange={(e) => setKey(e.target.value)}
              >
                {choices.map((c) => (
                  <option key={c.key} value={c.key}>
                    {formatDay(c.dueDate, "d MMM yyyy")} ·{" "}
                    {formatINR(c.outstanding)} left
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
          <Field
            id="hold-back-amount"
            label="Amount (₹)"
            hint={
              chosen ? `At most ${formatINR(chosen.outstanding)}.` : undefined
            }
          >
            {(p) => (
              <Input
                {...p}
                type="number"
                inputMode="numeric"
                min={1}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            )}
          </Field>
          <Field id="hold-back-note" label="Note (optional)">
            {(p) => (
              <Input
                {...p}
                value={note}
                maxLength={200}
                onChange={(e) => setNote(e.target.value)}
              />
            )}
          </Field>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="ghost">Cancel</Button>
            </DialogClose>
            <Button type="submit" loading={busy}>
              Hold back
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Money held back: what's still held (with Remove) and what was paid later. */
function HeldBackCard({ data }: Props) {
  const { schedule, profile } = data;
  const remove = useMutation(api.paydays.removeHoldBack);
  const { busy, run } = useRun();
  if (schedule.holdBacks.length === 0) return null;
  const editable = profile.status === "active";
  return (
    <Card>
      <CardBody className="flex flex-col gap-2">
        <span className="text-sm text-foreground-secondary">Held back</span>
        <span className="tabular font-serif text-2xl">
          {formatINR(schedule.heldBack)}
        </span>
        <span className="text-sm text-foreground-secondary">
          Not due. When you pay a payday, choose “Add held back to payout” to
          pay it with that salary.
        </span>
        <ul className="divide-y divide-border text-sm">
          {schedule.holdBacks.map((h) => (
            <li
              key={h.holdBackId}
              className="flex flex-wrap items-center gap-2 py-2"
            >
              <span className="flex flex-1 flex-col">
                <span className="tabular font-medium">
                  {formatINR(h.amount)}
                </span>
                <span className="text-foreground-secondary">
                  {h.fromDate
                    ? `From the payday of ${formatDay(h.fromDate, "d MMM yyyy")}`
                    : "From a payday"}
                  {h.paidWithDate
                    ? ` · paid with ${formatDay(h.paidWithDate, "d MMM yyyy")}`
                    : " · held"}
                  {h.note ? ` · ${h.note}` : ""}
                </span>
              </span>
              {editable && !h.paidWithDate ? (
                <Button
                  variant="ghost"
                  loading={busy}
                  onClick={() =>
                    run(
                      () => remove({ holdBackId: h.holdBackId }),
                      "Removed: it's owed on its payday again.",
                    )
                  }
                >
                  Remove
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      </CardBody>
    </Card>
  );
}

function HoldButton({
  staffId,
  paydayKey,
  held,
  released,
}: {
  staffId: Id<"staff">;
  paydayKey: string;
  held: boolean;
  released: boolean;
}) {
  const decide = useMutation(api.paydays.decideHold);
  const { busy, run } = useRun();
  if (held)
    return (
      <Button
        variant="secondary"
        loading={busy}
        onClick={() =>
          run(
            () => decide({ staffId, paydayKey, release: true }),
            "Released: it can be paid now.",
          )
        }
      >
        <Icon icon={CirclePlay} />
        Release
      </Button>
    );
  if (!released) return null;
  return (
    <Button
      variant="ghost"
      loading={busy}
      onClick={() =>
        run(
          () => decide({ staffId, paydayKey, release: false }),
          "Back on hold.",
        )
      }
    >
      <Icon icon={CirclePause} />
      Hold again
    </Button>
  );
}

/** A payday card's adjustments and payments, each editable. */
function PaydayEntries({ data, paydayKey }: Props & { paydayKey: string }) {
  const editable = data.profile.status === "active";
  const adjustments = data.adjustments.filter((a) => a.paydayKey === paydayKey);
  const payments = data.payments.filter((p) => p.paydayKey === paydayKey);
  if (adjustments.length === 0 && payments.length === 0) return null;
  return (
    <ul
      className="flex flex-col divide-y divide-border rounded-md border border-border text-sm"
      aria-label="Adjustments and payments on this payday"
    >
      {adjustments.map((a) => (
        <li key={a._id} className="flex items-center gap-2 px-3 py-1">
          <span className="min-w-0 flex-1">
            {ADJUSTMENT_LABEL[a.type]}: {a.note}
          </span>
          <span className="tabular">
            {formatINR(a.type === "bonus" ? a.amount : -a.amount, {
              signed: true,
            })}
          </span>
          {editable ? (
            <EditAdjustmentDialog
              adjustment={a}
              targets={data.adjustmentTargets}
              compact
            />
          ) : null}
        </li>
      ))}
      {payments.map((p) => (
        <li key={p._id} className="flex items-center gap-2 px-3 py-1">
          <span className="min-w-0 flex-1">
            Paid {formatDay(p.paidOn, "d MMM yyyy")} ·{" "}
            {PAYMENT_MODE_LABEL[p.mode]}
            {p.note ? ` · ${p.note}` : ""}
          </span>
          <span className="tabular">{formatINR(p.amount)}</span>
          {editable ? (
            <EditPaymentDialog
              payment={p}
              targets={data.paymentTargets}
              compact
            />
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/** Paydays tab: past payments, for the record only (never in the ledger or balance). */
function PastRecordsList({ data }: Props) {
  const remove = useMutation(api.pastRecords.remove);
  const { busy, run } = useRun();
  if (data.pastRecords.length === 0) return null;
  return (
    <section aria-labelledby="past-records" className="flex flex-col gap-2">
      <h3 id="past-records" className="font-serif text-xl">
        Past payments (records)
      </h3>
      <p className="text-sm text-foreground-secondary">
        For the record only: they don&apos;t change what&apos;s owed or the
        ledger.
      </p>
      <ul className="flex flex-col gap-3" aria-label="Past payment records">
        {[...data.pastRecords].reverse().map((r) => (
          <li key={r.recordId}>
            <Card>
              <CardBody className="flex flex-col gap-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex flex-col">
                    <span className="text-sm text-foreground-secondary">
                      {formatDay(r.from, "d MMM")} –{" "}
                      {formatDay(r.to, "d MMM yyyy")}
                      {r.paidOn
                        ? ` · paid ${formatDay(r.paidOn, "d MMM yyyy")}${r.mode ? ` · ${PAYMENT_MODE_LABEL[r.mode]}` : ""}`
                        : ""}
                    </span>
                    <span className="tabular font-serif text-xl">
                      {formatINR(r.total)}
                    </span>
                    {r.converted ? (
                      <span className="mt-1 self-start">
                        <StatusBadge tone="neutral" icon={History}>
                          Converted from an earlier entry · not on the calendar
                        </StatusBadge>
                      </span>
                    ) : null}
                  </div>
                  <div className="flex gap-1">
                    <PastPaymentDialog
                      staffId={data.profile.staffId}
                      name={data.profile.name}
                      record={r}
                    />
                    <Button
                      variant="ghost"
                      loading={busy}
                      onClick={() => {
                        if (window.confirm("Remove this past payment record?"))
                          void run(
                            () => remove({ recordId: r.recordId }),
                            "Record removed.",
                          );
                      }}
                    >
                      <Icon icon={Trash2} />
                      Remove
                    </Button>
                  </div>
                </div>
                <DetailList
                  rows={[
                    { label: "Salary", value: formatINR(r.salary) },
                    ...(r.bonus
                      ? [
                          {
                            label: "Bonus",
                            value: formatINR(r.bonus, { signed: true }),
                          },
                        ]
                      : []),
                    ...(r.deduction
                      ? [
                          {
                            label: "Deduction",
                            value: formatINR(-r.deduction, { signed: true }),
                          },
                        ]
                      : []),
                    {
                      label: "Total paid",
                      value: formatINR(r.total),
                      strong: true,
                    },
                  ]}
                />
                {r.note ? (
                  <p className="text-sm text-foreground-secondary">{r.note}</p>
                ) : null}
              </CardBody>
            </Card>
          </li>
        ))}
      </ul>
    </section>
  );
}

// --- Ledger ------------------------------------------------------------------

export function LedgerTab({ data }: Props) {
  const { profile, schedule } = data;
  const removeAdjustment = useMutation(api.adjustments.remove);
  const removePayment = useMutation(api.payments.remove);
  const { busy, run } = useRun();
  const editable = profile.status === "active";
  const today = data.today;
  type Entry = {
    date: string;
    label: string;
    detail?: string;
    amount: number;
    kind: "earning" | "payment";
  };
  const entries: Entry[] = [
    ...schedule.paydays
      .filter((p) => p.dueDate <= today)
      .map((p) => ({
        date: p.dueDate,
        label: p.isFinal ? "Final cycle earnings" : "Payday",
        detail: `${formatINR(p.earning, { exact: true })} earned${p.bonus ? ` · +${formatINR(p.bonus)} bonus` : ""}${p.deduction ? ` · −${formatINR(p.deduction)} deduction` : ""}${p.advance ? ` · −${formatINR(p.advance)} advance` : ""}`,
        amount: p.net,
        kind: "earning" as const,
      })),
    ...(schedule.settlement
      ? [
          {
            date: schedule.settlement.dueDate,
            label: "Final settlement (reserve and other items)",
            amount: schedule.settlement.extrasNet,
            kind: "earning" as const,
          },
        ]
      : []),
    ...data.payments.map((p) => ({
      date: p.paidOn,
      label: `Payment · ${PAYMENT_MODE_LABEL[p.mode]}`,
      detail: [
        p.paydayDate
          ? `for ${p.isFinal ? "final settlement" : formatDay(p.paydayDate, "d MMM")}`
          : null,
        p.note,
      ]
        .filter(Boolean)
        .join(" · "),
      amount: -p.amount,
      kind: "payment" as const,
    })),
  ].sort(
    (a, b) => a.date.localeCompare(b.date) || (a.kind === "earning" ? -1 : 1),
  );
  const withBalance = entries.reduce<(Entry & { balance: number })[]>(
    (rows, e) => [
      ...rows,
      { ...e, balance: (rows.at(-1)?.balance ?? 0) + e.amount },
    ],
    [],
  );

  return (
    <>
      <SectionTitle description="Net payable on each payday that has come, and every payment. The balance is what's owed (the Joining Reserve is separate until the final settlement).">
        Ledger
      </SectionTitle>
      {withBalance.length === 0 ? (
        <EmptyState
          title="Nothing yet"
          description="The first payday hasn't come."
        />
      ) : (
        <Table>
          <THead>
            <TR>
              <TH>Date</TH>
              <TH>Entry</TH>
              <TH className="text-right">Amount</TH>
              <TH className="text-right">Balance</TH>
            </TR>
          </THead>
          <TBody>
            {[...withBalance].reverse().map((e, i) => (
              <TR key={i}>
                <TD className="whitespace-nowrap">
                  {formatDay(e.date, "d MMM yyyy")}
                </TD>
                <TD>
                  <div className="font-medium">{e.label}</div>
                  {e.detail ? (
                    <div className="text-xs text-foreground-secondary">
                      {e.detail}
                    </div>
                  ) : null}
                </TD>
                <TD className="tabular text-right whitespace-nowrap">
                  {formatINR(e.amount, { signed: true })}
                </TD>
                <TD className="tabular text-right whitespace-nowrap">
                  {formatINR(e.balance)}
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}

      <SectionTitle>Adjustments</SectionTitle>
      {data.adjustments.length === 0 ? (
        <EmptyState
          title="No adjustments"
          description="Advances, deductions and bonuses appear here."
        />
      ) : (
        <Table>
          <THead>
            <TR>
              <TH>Date</TH>
              <TH>Type</TH>
              <TH>Note</TH>
              <TH>Payday</TH>
              <TH className="text-right">Amount</TH>
              <TH />
            </TR>
          </THead>
          <TBody>
            {data.adjustments.map((a) => (
              <TR key={a._id}>
                <TD className="whitespace-nowrap">
                  {formatDay(a.date, "d MMM yyyy")}
                </TD>
                <TD>{ADJUSTMENT_LABEL[a.type]}</TD>
                <TD>{a.note}</TD>
                <TD className="whitespace-nowrap">
                  {a.paydayDate
                    ? formatDay(a.paydayDate, "d MMM")
                    : "Not scheduled yet"}
                </TD>
                <TD className="tabular text-right">
                  {formatINR(a.type === "bonus" ? a.amount : -a.amount, {
                    signed: true,
                  })}
                </TD>
                <TD className="text-right whitespace-nowrap">
                  {editable ? (
                    <EditAdjustmentDialog
                      adjustment={a}
                      targets={data.adjustmentTargets}
                      compact
                    />
                  ) : null}
                  {editable ? (
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="Remove adjustment"
                      loading={busy}
                      onClick={() =>
                        run(
                          () => removeAdjustment({ adjustmentId: a._id }),
                          "Adjustment removed.",
                        )
                      }
                    >
                      <Icon icon={Trash2} />
                    </Button>
                  ) : null}
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}

      <SectionTitle>Payments</SectionTitle>
      {data.payments.length === 0 ? (
        <EmptyState title="No payments recorded" />
      ) : (
        <Table>
          <THead>
            <TR>
              <TH>Paid on</TH>
              <TH>For payday</TH>
              <TH>Mode</TH>
              <TH>Note</TH>
              <TH className="text-right">Amount</TH>
              <TH />
            </TR>
          </THead>
          <TBody>
            {data.payments.map((p) => (
              <TR key={p._id}>
                <TD className="whitespace-nowrap">
                  {formatDay(p.paidOn, "d MMM yyyy")}
                </TD>
                <TD className="whitespace-nowrap">
                  {p.isFinal
                    ? "Final settlement"
                    : p.paydayDate
                      ? formatDay(p.paydayDate, "d MMM yyyy")
                      : "—"}
                </TD>
                <TD>{PAYMENT_MODE_LABEL[p.mode]}</TD>
                <TD className="text-foreground-secondary">{p.note ?? ""}</TD>
                <TD className="tabular text-right">{formatINR(p.amount)}</TD>
                <TD className="text-right whitespace-nowrap">
                  {editable ? (
                    <EditPaymentDialog
                      payment={p}
                      targets={data.paymentTargets}
                      compact
                    />
                  ) : null}
                  {editable ? (
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="Remove payment"
                      loading={busy}
                      onClick={() => {
                        if (
                          window.confirm(
                            `Remove the ${formatINR(p.amount)} payment of ${formatDate(p.paidOn)}? It stays in the audit log.`,
                          )
                        ) {
                          void run(
                            () => removePayment({ paymentId: p._id }),
                            "Payment removed.",
                          );
                        }
                      }}
                    >
                      <Icon icon={Trash2} />
                    </Button>
                  ) : null}
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}
    </>
  );
}

// --- Attendance --------------------------------------------------------------

export function AttendanceTab({ data }: Props) {
  const [month, setMonth] = useState(todayIn().slice(0, 7));
  return (
    <>
      <div className="flex items-center gap-2">
        <Button
          variant="secondary"
          size="icon"
          aria-label="Previous month"
          onClick={() => setMonth(addMonths(month, -1))}
        >
          <Icon icon={ChevronLeft} />
        </Button>
        <span className="flex min-h-11 min-w-40 items-center justify-center font-medium">
          {formatMonth(month)}
        </span>
        <Button
          variant="secondary"
          size="icon"
          aria-label="Next month"
          onClick={() => setMonth(addMonths(month, 1))}
        >
          <Icon icon={ChevronRight} />
        </Button>
        <Button asChild variant="ghost" className="ml-auto">
          <Link
            href={`/admin/attendance?tab=log&staff=${data.profile.staffId}`}
          >
            Change log
          </Link>
        </Button>
      </div>
      <StaffMonth staffId={data.profile.staffId} month={month} />
    </>
  );
}

// --- Joining Reserve -----------------------------------------------------------

const RESERVE_STATUS: Record<string, string> = {
  held: "Held",
  released: "Paid out",
  forfeited: "Forfeited",
};

/** Rolling reserve: days 1–10 of the month, paid with that month on the next 10th. */
function RollingReserveCard({ data }: Props) {
  const { schedule, profile } = data;
  if (!schedule.rollingFrom) return null;
  const rolling = schedule.rolling;
  const editable =
    profile.status === "active" && profile.lastWorkingDay === null;
  return (
    <>
      <SectionTitle description="Each month is paid in full on the 10th of the next, so days 1–10 of the month are worked but not paid yet. To keep some back, hold back an amount from that payday before paying: it stays owed and is paid later.">
        Rolling reserve
      </SectionTitle>
      <Card>
        <CardBody className="flex flex-col gap-3">
          {rolling ? (
            <DetailList
              rows={[
                {
                  label: rolling.upcoming ? "Next reserve" : "Reserve days",
                  value: `${formatDay(rolling.startDate, "d MMM")} – ${formatDay(rolling.endDate, "d MMM yyyy")}${rolling.upcoming ? " (still to come)" : ""}`,
                },
                {
                  label: "Amount",
                  value: formatINR(rolling.amount),
                  strong: true,
                },
                {
                  label: "Paid with",
                  value: rolling.dueDate
                    ? `the payday of ${formatDay(rolling.dueDate, "d MMM yyyy")}`
                    : "—",
                },
                {
                  label: "Since",
                  value: formatDay(schedule.rollingFrom, "MMMM yyyy"),
                },
              ]}
            />
          ) : (
            <p className="text-sm text-foreground-secondary">
              {profile.lastWorkingDay
                ? "Leaving: their pay after the last working day is on hold until you decide (Paydays tab)."
                : schedule.oldReserveHeld > 0
                  ? `Starts once the Joining Reserve still held (${formatINR(schedule.oldReserveHeld)}) is added to a payout: use “Add reserve to payout” when paying.`
                  : `No reserve this month: it starts with days 1–10 of the month after joining (since ${formatDay(schedule.rollingFrom, "MMMM yyyy")}).`}
            </p>
          )}
          {editable && rolling?.paydayKey ? (
            <div className="self-start">
              <HoldBackDialog
                data={data}
                defaultKey={rolling.paydayKey}
                triggerLabel="Hold back before paying"
              />
            </div>
          ) : null}
        </CardBody>
      </Card>
    </>
  );
}

export function ReserveTab({ data }: Props) {
  const { reserve } = data.schedule;
  const { profile } = data;
  const forfeit = useMutation(api.people.forfeitReserve);
  const restore = useMutation(api.people.restoreReserve);
  const { busy, run } = useRun();
  const [reason, setReason] = useState("");
  const folded = reserve.foldedInto
    ? (data.schedule.paydays.find((p) => p.key === reserve.foldedInto) ?? null)
    : null;
  const editable = profile.status === "active" && reserve.foldedInto === null;
  const t = reserve.tally;
  if (!reserve.exists)
    return (
      <>
        <RollingReserveCard data={data} />
        <SectionTitle>Joining Reserve</SectionTitle>
        <p className="text-sm text-foreground-secondary">
          None: they joined under the rolling reserve and are paid from their
          first day.
        </p>
        <ReservePeriodsSection data={data} />
      </>
    );
  return (
    <>
      <RollingReserveCard data={data} />
      <SectionTitle description="The first 10 days from joining are withheld and paid with the final settlement (or, under the rolling reserve, with the payout you add it to). Shown to staff as “Joining Reserve (paid when you leave)”.">
        Joining Reserve
      </SectionTitle>
      <Card>
        <CardBody>
          <DetailList
            rows={[
              {
                label: "Days withheld",
                value: `${formatDay(reserve.startDate, "d MMM")} – ${formatDay(reserve.endDate, "d MMM yyyy")}`,
              },
              {
                label: "Salary at joining",
                value: formatINR(reserve.monthlySalary),
              },
              {
                label: "Paid days in the block",
                value: `${t.paidDays} of ${t.days}`,
              },
              {
                label: "Amount",
                value: formatINR(reserve.amount),
                strong: true,
              },
              {
                label: "Status",
                value: folded
                  ? `Paid with the payday of ${formatDay(folded.dueDate, "d MMM yyyy")} (rolling reserve)`
                  : RESERVE_STATUS[profile.reserveStatus],
              },
              ...(profile.reserveForfeitReason
                ? [
                    {
                      label: "Reason forfeited",
                      value: profile.reserveForfeitReason,
                    },
                  ]
                : []),
            ]}
          />
        </CardBody>
      </Card>
      <ReservePeriodsSection data={data} />
      {editable && profile.reserveStatus === "held" ? (
        <Card>
          <CardBody>
            <form
              className="flex flex-col gap-3 sm:flex-row sm:items-end"
              onSubmit={async (e) => {
                e.preventDefault();
                if (
                  await run(
                    () => forfeit({ staffId: profile.staffId, reason }),
                    "Joining Reserve forfeited.",
                  )
                )
                  setReason("");
              }}
            >
              <Field
                id="forfeit-reason"
                label="Forfeit the reserve"
                hint="A reason is required and is kept in the audit log."
                className="flex-1"
              >
                {(p) => (
                  <Input
                    {...p}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="e.g. Left without notice"
                  />
                )}
              </Field>
              <Button
                type="submit"
                variant="destructive"
                loading={busy}
                disabled={reason.trim().length < 3}
              >
                <Icon icon={ShieldOff} />
                Forfeit
              </Button>
            </form>
          </CardBody>
        </Card>
      ) : null}
      {editable && profile.reserveStatus === "forfeited" ? (
        <Button
          variant="secondary"
          className="self-start"
          loading={busy}
          onClick={() =>
            run(
              () => restore({ staffId: profile.staffId }),
              "Reserve held again.",
            )
          }
        >
          <Icon icon={Undo2} />
          Undo forfeit
        </Button>
      ) : null}
    </>
  );
}

/** Reserves after joining, early payouts, and the "Pay out reserve" action. */
function ReservePeriodsSection({ data }: Props) {
  const { schedule, profile } = data;
  const removePeriod = useMutation(api.people.removeReservePeriod);
  const { busy, run } = useRun();
  const editable =
    profile.status === "active" && profile.lastWorkingDay === null;
  const periods = schedule.reservePeriods;
  const payouts = schedule.reservePayouts;
  return (
    <>
      <SectionTitle description="Pay out the reserve held now, with extra days if you like (those days' pay comes out of their normal payday, so nothing is paid twice), and hold a new period as reserve. A held reserve is paid with the final settlement.">
        Reserve payouts and new reserves
      </SectionTitle>
      <Card>
        <CardBody>
          <DetailList
            rows={[
              {
                label: "Held now (all reserves)",
                value: formatINR(schedule.heldReserve),
                strong: true,
              },
            ]}
          />
        </CardBody>
      </Card>
      {periods.length > 0 ? (
        <Table>
          <THead>
            <TR>
              <TH>Days</TH>
              <TH>Amount</TH>
              <TH>Status</TH>
              <TH />
            </TR>
          </THead>
          <TBody>
            {periods.map((p) => (
              <TR key={p.id}>
                <TD className="whitespace-nowrap">
                  {formatDay(p.startDate, "d MMM")} –{" "}
                  {formatDay(p.endDate, "d MMM yyyy")}
                </TD>
                <TD className="tabular">{formatINR(p.amount)}</TD>
                <TD>{RESERVE_STATUS[p.status]}</TD>
                <TD className="text-right whitespace-nowrap">
                  {profile.status === "active" ? (
                    <EditReservePeriodDialog period={p} />
                  ) : null}
                  {editable && p.status === "held" && p.paidKey === null ? (
                    <Button
                      variant="ghost"
                      loading={busy}
                      onClick={() => {
                        if (
                          !window.confirm(
                            "Remove this reserve? Its days go back to their normal payday.",
                          )
                        )
                          return;
                        void run(
                          () =>
                            removePeriod({
                              periodId: p.id as Id<"reservePeriods">,
                            }),
                          "Reserve removed.",
                        );
                      }}
                    >
                      <Icon icon={Undo2} />
                      Remove
                    </Button>
                  ) : null}
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      ) : null}
      {payouts.length > 0 ? (
        <Table>
          <THead>
            <TR>
              <TH>Paid on</TH>
              <TH>What</TH>
              <TH>Amount</TH>
              <TH>Paid</TH>
              <TH />
            </TR>
          </THead>
          <TBody>
            {payouts.map((p) => (
              <TR key={p.key}>
                <TD className="whitespace-nowrap">
                  {p.payments[0] ? formatDate(p.payments[0].paidOn) : "—"}
                </TD>
                <TD>
                  {[
                    p.includesJoining ? "Joining Reserve" : null,
                    ...periods
                      .filter((x) => p.periodIds.includes(x.id))
                      .map(
                        (x) =>
                          `${formatDay(x.startDate, "d MMM")} – ${formatDay(x.endDate, "d MMM")}`,
                      ),
                  ]
                    .filter(Boolean)
                    .join(", ")}
                </TD>
                <TD className="tabular">{formatINR(p.amount)}</TD>
                <TD className="tabular">{formatINR(p.paid)}</TD>
                <TD className="text-right">
                  {profile.status === "active" && p.outstanding > 0 ? (
                    <RecordPaymentDialog
                      staffId={profile.staffId}
                      paydayKey={p.key}
                      outstanding={p.outstanding}
                      title={`${profile.name}, reserve payout`}
                      trigger="Pay the rest"
                    />
                  ) : null}
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      ) : null}
      {editable ? <PayOutReserveDialog data={data} /> : null}
    </>
  );
}

function PayOutReserveDialog({ data }: Props) {
  const release = useMutation(api.people.releaseReserve);
  const { busy, run } = useRun();
  const [open, setOpen] = useState(false);
  const today = data.today;
  const [paidOn, setPaidOn] = useState(today);
  const [mode, setMode] = useState<"cash" | "upi" | "bank">("upi");
  const [withExtra, setWithExtra] = useState(false);
  const [extraFrom, setExtraFrom] = useState("");
  const [extraTo, setExtraTo] = useState("");
  const [withNew, setWithNew] = useState(true);
  const [newFrom, setNewFrom] = useState("");
  const [newTo, setNewTo] = useState("");
  const [note, setNote] = useState("");
  const heldNow = data.schedule.heldReserve;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setPaidOn(today);
          setWithExtra(false);
          setExtraFrom("");
          setExtraTo("");
          setWithNew(true);
          setNewFrom("");
          setNewTo("");
          setNote("");
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="secondary" className="self-start">
          <Icon icon={ClipboardCheck} />
          Pay out reserve / add a new reserve
        </Button>
      </DialogTrigger>
      <DialogContent
        title="Pay out reserve"
        description={`Pays the reserve held now (${formatINR(heldNow)}) in one payment, with any extra days you add. The amount is worked out from attendance.`}
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={async (e) => {
            e.preventDefault();
            const ok = await run(
              () =>
                release({
                  staffId: data.profile.staffId,
                  paidOn,
                  mode,
                  note: note.trim() || undefined,
                  ...(withExtra ? { extraFrom, extraTo } : {}),
                  ...(withNew
                    ? { newReserveFrom: newFrom, newReserveTo: newTo }
                    : {}),
                }),
              "Reserve saved.",
            );
            if (ok) setOpen(false);
          }}
        >
          <Field id="ro-paid-on" label="Paid on">
            {(p) => (
              <Input
                {...p}
                type="date"
                max={today}
                value={paidOn}
                onChange={(e) => setPaidOn(e.target.value)}
              />
            )}
          </Field>
          <PaymentModeSelect id="ro-mode" value={mode} onChange={setMode} />
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={withExtra}
              onChange={(e) => setWithExtra(e.target.checked)}
            />
            Also pay extra days with it
          </label>
          {withExtra ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field
                id="ro-extra-from"
                label="Extra days from"
                hint="Taken out of their normal payday."
              >
                {(p) => (
                  <Input
                    {...p}
                    type="date"
                    value={extraFrom}
                    onChange={(e) => setExtraFrom(e.target.value)}
                  />
                )}
              </Field>
              <Field id="ro-extra-to" label="to">
                {(p) => (
                  <Input
                    {...p}
                    type="date"
                    min={extraFrom || undefined}
                    value={extraTo}
                    onChange={(e) => setExtraTo(e.target.value)}
                  />
                )}
              </Field>
            </div>
          ) : null}
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={withNew}
              onChange={(e) => setWithNew(e.target.checked)}
            />
            Hold a new period as reserve
          </label>
          {withNew ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field
                id="ro-new-from"
                label="New reserve from"
                hint="These days' pay is held until they leave."
              >
                {(p) => (
                  <Input
                    {...p}
                    type="date"
                    value={newFrom}
                    onChange={(e) => setNewFrom(e.target.value)}
                  />
                )}
              </Field>
              <Field id="ro-new-to" label="to">
                {(p) => (
                  <Input
                    {...p}
                    type="date"
                    min={newFrom || undefined}
                    value={newTo}
                    onChange={(e) => setNewTo(e.target.value)}
                  />
                )}
              </Field>
            </div>
          ) : null}
          <Field id="ro-note" label="Note (optional)">
            {(p) => (
              <Input
                {...p}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            )}
          </Field>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="ghost">Cancel</Button>
            </DialogClose>
            <Button
              type="submit"
              loading={busy}
              disabled={
                (withExtra && (!extraFrom || !extraTo)) ||
                (withNew && (!newFrom || !newTo))
              }
            >
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// --- Exit --------------------------------------------------------------------

export function ExitTab({ data }: Props) {
  const { profile, schedule } = data;
  const setLast = useMutation(api.people.setLastWorkingDay);
  const cancelExit = useMutation(api.people.cancelExit);
  const confirm = useMutation(api.people.confirmSettlement);
  const { busy, run } = useRun();
  const today = data.today;
  const [lastDay, setLastDay] = useState(profile.lastWorkingDay ?? today);
  const [paidOn, setPaidOn] = useState(today);
  const [mode, setMode] = useState<"cash" | "upi" | "bank">("bank");
  const [note, setNote] = useState("");
  const s = schedule.settlement;

  if (profile.status === "exited") {
    return (
      <Banner tone="success" title="Settled">
        {profile.name} left after{" "}
        {profile.lastWorkingDay ? formatDate(profile.lastWorkingDay) : "—"}
        {profile.exitedAt
          ? `; settled ${formatDateTime(profile.exitedAt)}`
          : ""}
        . Their login still works, read-only, so they can see their history.
      </Banner>
    );
  }
  const finalCycle = schedule.paydays.find((p) => p.isFinal);
  const otherPending = s
    ? s.paydaysOutstanding - (finalCycle?.outstanding ?? 0)
    : 0;
  return (
    <>
      <SectionTitle description="Set the last working day. The final settlement is the pay for the last, short cycle, everything still owed, the Joining Reserve (unless forfeited) and any adjustments not yet settled.">
        Exit
      </SectionTitle>
      <Card>
        <CardBody>
          <form
            className="flex flex-col gap-3 sm:flex-row sm:items-end"
            onSubmit={(e) => {
              e.preventDefault();
              void run(
                () =>
                  setLast({
                    staffId: profile.staffId,
                    lastWorkingDay: lastDay,
                  }),
                "Last working day saved.",
              );
            }}
          >
            <Field id="last-day" label="Last working day" className="sm:w-60">
              {(p) => (
                <Input
                  {...p}
                  type="date"
                  min={profile.joinDate}
                  value={lastDay}
                  onChange={(e) => setLastDay(e.target.value)}
                />
              )}
            </Field>
            <Button type="submit" loading={busy}>
              <Icon icon={DoorOpen} />
              {profile.lastWorkingDay ? "Change" : "Set last working day"}
            </Button>
            {profile.lastWorkingDay ? (
              <Button
                variant="ghost"
                loading={busy}
                onClick={() =>
                  run(
                    () => cancelExit({ staffId: profile.staffId }),
                    "Exit cancelled.",
                  )
                }
              >
                <Icon icon={Undo2} />
                Cancel exit
              </Button>
            ) : null}
          </form>
        </CardBody>
      </Card>
      {s ? (
        <Card>
          <CardBody className="flex flex-col gap-4">
            <h3 className="font-serif text-xl">Settlement summary</h3>
            <DetailList
              rows={[
                ...(finalCycle
                  ? [
                      {
                        label: `Final cycle ${formatDay(finalCycle.cycleStartDate, "d MMM")} – ${formatDay(finalCycle.cycleEndDate, "d MMM")} (${finalCycle.paidDays} paid days)`,
                        value: formatINR(finalCycle.outstanding),
                      },
                    ]
                  : []),
                {
                  label: "Other paydays still owed",
                  value: formatINR(otherPending),
                },
                {
                  label: s.reserveIncluded
                    ? "Joining Reserve"
                    : "Joining Reserve (forfeited)",
                  value: formatINR(s.reserveAmount),
                },
                ...s.unsettledAdjustments.map((a) => ({
                  label: `${ADJUSTMENT_LABEL[a.type]}: ${a.note}`,
                  value: formatINR(a.type === "bonus" ? a.amount : -a.amount, {
                    signed: true,
                  }),
                })),
                ...(s.extrasPaid > 0
                  ? [
                      {
                        label: "Already paid towards the reserve",
                        value: formatINR(-s.extrasPaid),
                      },
                    ]
                  : []),
                {
                  label: "Total to pay",
                  value: formatINR(s.totalOutstanding),
                  strong: true,
                },
              ]}
            />
            {profile.lastWorkingDay && profile.lastWorkingDay > today ? (
              <Banner tone="info">
                You can confirm the settlement from{" "}
                {formatDate(profile.lastWorkingDay)}.
              </Banner>
            ) : (
              <form
                className="grid gap-3 sm:grid-cols-3 sm:items-end"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (
                    !window.confirm(
                      `Record ${formatINR(s.totalOutstanding)} as paid and mark ${profile.name} as left?`,
                    )
                  )
                    return;
                  await run(
                    () =>
                      confirm({
                        staffId: profile.staffId,
                        paidOn,
                        mode,
                        note: note.trim() || undefined,
                      }),
                    "Settlement recorded.",
                  );
                }}
              >
                <Field id="settle-date" label="Paid on">
                  {(p) => (
                    <Input
                      {...p}
                      type="date"
                      max={today}
                      value={paidOn}
                      onChange={(e) => setPaidOn(e.target.value)}
                    />
                  )}
                </Field>
                <PaymentModeSelect
                  id="settle-mode"
                  value={mode}
                  onChange={setMode}
                />
                <Field id="settle-note" label="Note (optional)">
                  {(p) => (
                    <Input
                      {...p}
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                    />
                  )}
                </Field>
                <div className="flex justify-end sm:col-span-3">
                  <Button type="submit" loading={busy}>
                    Confirm and record payment
                  </Button>
                </div>
              </form>
            )}
          </CardBody>
        </Card>
      ) : null}
    </>
  );
}
