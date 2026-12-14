"use client";

/**
 * Admin: changing money already on record, for any period (paid or not).
 * The server refuses a change that would leave more paid on a payday than it
 * owes, and keeps the old values in the audit log.
 */
import { useMutation } from "convex/react";
import { Pencil } from "lucide-react";
import { useState } from "react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { PaymentModeSelect } from "@/components/admin/money-dialogs";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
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
import { toast } from "@/components/ui/toaster";
import { friendlyError } from "@/lib/errors";
import { formatDay, formatINR, todayIn } from "@/lib/format";
import { PAYMENT_MODE_LABEL } from "@/lib/labels";

/** A payday (or reserve payout / final settlement) money can be linked to. */
export type MoneyTarget = {
  key: string;
  date: string;
  status: string;
  label: string | null;
};

function targetText(t: MoneyTarget) {
  return `${t.label ? `${t.label} · ` : ""}${formatDay(t.date, "d MMM yyyy")}${t.status === "paid" ? " (paid)" : ""}`;
}

/**
 * The Edit button that opens each dialog: a labelled icon in tables, a text
 * button elsewhere. Passes the dialog trigger's props (click handler, ref…)
 * on to the button.
 */
function EditTrigger({
  label,
  compact,
  ...props
}: { label: string; compact?: boolean } & React.ComponentProps<typeof Button>) {
  return compact ? (
    <Button {...props} variant="ghost" size="icon" aria-label={label}>
      <Icon icon={Pencil} />
    </Button>
  ) : (
    <Button {...props} variant="ghost" aria-label={label}>
      <Icon icon={Pencil} />
      Edit
    </Button>
  );
}

/** Dialog state shared by the edit dialogs: open/close, busy, and an error shown inside. */
function useEditDialog() {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (work: () => Promise<unknown>, success: string) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      toast.success(success);
      setOpen(false);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };
  return { open, setOpen, busy, error, setError, save };
}

function TargetSelect({
  id,
  label,
  value,
  onChange,
  targets,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (key: string) => void;
  targets: MoneyTarget[];
}) {
  // The entry's current payday may not be in the list (e.g. a past entry); keep it choosable.
  const known = targets.some((t) => t.key === value);
  return (
    <Field id={id} label={label}>
      {(p) => (
        <NativeSelect
          {...p}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        >
          {known ? null : <option value={value}>As recorded</option>}
          {targets.map((t) => (
            <option key={t.key} value={t.key}>
              {targetText(t)}
            </option>
          ))}
        </NativeSelect>
      )}
    </Field>
  );
}

// --- Payday ------------------------------------------------------------------

export type EditablePayday = {
  staffId: Id<"staff">;
  key: string;
  dueDate: string;
  computedDueDate: string;
  net: number;
  computedNet: number;
  paid: number;
  cycleStartDate: string;
  cycleEndDate: string;
  override: {
    amount: number | null;
    dueDate: string | null;
    note: string | null;
  } | null;
};

/**
 * Changes one payday: the date it's paid on and the amount to pay. The
 * calculated values stay visible, and either can be put back.
 */
export function EditPaydayDialog({
  payday,
  title,
}: {
  payday: EditablePayday;
  title: string;
}) {
  const change = useMutation(api.paydays.change);
  const d = useEditDialog();
  const [dueDate, setDueDate] = useState(payday.dueDate);
  const [amount, setAmount] = useState(String(payday.net));
  const [note, setNote] = useState(payday.override?.note ?? "");
  const reset = () => {
    setDueDate(payday.dueDate);
    setAmount(String(payday.net));
    setNote(payday.override?.note ?? "");
    d.setError(null);
  };
  const changed = payday.override !== null;
  return (
    <Dialog
      open={d.open}
      onOpenChange={(next) => {
        d.setOpen(next);
        if (next) reset();
      }}
    >
      <DialogTrigger asChild>
        <EditTrigger label={`Edit payday ${title}`} />
      </DialogTrigger>
      <DialogContent
        title="Edit payday"
        description={`${title}. Period ${formatDay(payday.cycleStartDate, "d MMM")} – ${formatDay(payday.cycleEndDate, "d MMM yyyy")}. The period, pay mode and paid days come from the Salary and Attendance tabs.`}
      >
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            const value = Number(amount);
            if (amount.trim() === "" || !Number.isInteger(value) || value < 0)
              return d.setError("Enter an amount in whole rupees.");
            if (value < payday.paid)
              return d.setError(
                `${formatINR(payday.paid)} is already paid for this payday. Change or remove that payment first.`,
              );
            if (dueDate === "") return d.setError("Choose the payday date.");
            void d.save(
              () =>
                change({
                  staffId: payday.staffId,
                  paydayKey: payday.key,
                  dueDate: dueDate === payday.computedDueDate ? null : dueDate,
                  amount: value === payday.computedNet ? null : value,
                  note: note.trim() || undefined,
                }),
              "Payday saved.",
            );
          }}
        >
          {d.error ? <Banner tone="danger">{d.error}</Banner> : null}
          <Field
            id="payday-date"
            label="Paid on (payday)"
            hint={`Calculated: ${formatDay(payday.computedDueDate, "EEE d MMM yyyy")}.`}
          >
            {(p) => (
              <Input
                {...p}
                type="date"
                min={payday.cycleStartDate}
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
              />
            )}
          </Field>
          <Field
            id="payday-amount"
            label="Amount to pay (₹)"
            hint={`Calculated from attendance and adjustments: ${formatINR(payday.computedNet)}. A different amount stays fixed: attendance and adjustments stop changing it.`}
          >
            {(p) => (
              <Input
                {...p}
                type="number"
                inputMode="numeric"
                min={0}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            )}
          </Field>
          <Field
            id="payday-note"
            label="Reason (optional)"
            hint="Shown to the staff member next to a changed amount."
          >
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
            {changed ||
            dueDate !== payday.computedDueDate ||
            amount !== String(payday.computedNet) ? (
              <Button
                type="button"
                variant="ghost"
                className="sm:mr-auto"
                onClick={() => {
                  setDueDate(payday.computedDueDate);
                  setAmount(String(payday.computedNet));
                }}
              >
                Use calculated
              </Button>
            ) : null}
            <DialogClose asChild>
              <Button variant="ghost">Cancel</Button>
            </DialogClose>
            <Button type="submit" loading={d.busy}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// --- Payment -----------------------------------------------------------------

type StoredMode = "cash" | "upi" | "bank" | "opening";

export type EditablePayment = {
  _id: Id<"payments">;
  paydayKey: string;
  amount: number;
  paidOn: string;
  mode: StoredMode;
  note?: string;
};

export function EditPaymentDialog({
  payment,
  targets,
  compact,
}: {
  payment: EditablePayment;
  targets: MoneyTarget[];
  compact?: boolean;
}) {
  const update = useMutation(api.payments.update);
  const d = useEditDialog();
  const initial = () => ({
    key: payment.paydayKey,
    amount: String(payment.amount),
    paidOn: payment.paidOn,
    mode: payment.mode,
    note: payment.note ?? "",
  });
  const [form, setForm] = useState(initial);
  return (
    <Dialog
      open={d.open}
      onOpenChange={(next) => {
        d.setOpen(next);
        if (next) {
          setForm(initial());
          d.setError(null);
        }
      }}
    >
      <DialogTrigger asChild>
        <EditTrigger
          label={`Edit the ${formatINR(payment.amount)} payment of ${formatDay(payment.paidOn, "d MMM yyyy")}`}
          compact={compact}
        />
      </DialogTrigger>
      <DialogContent
        title="Edit payment"
        description="Correct the amount, date, method or which payday it counts towards. The old values stay in the audit log."
      >
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            const value = Number(form.amount);
            if (!Number.isInteger(value) || value <= 0)
              return d.setError("Enter an amount in whole rupees.");
            void d.save(
              () =>
                update({
                  paymentId: payment._id,
                  paydayKey: form.key,
                  amount: value,
                  paidOn: form.paidOn,
                  mode: form.mode,
                  note: form.note.trim() || undefined,
                }),
              "Payment saved.",
            );
          }}
        >
          {d.error ? <Banner tone="danger">{d.error}</Banner> : null}
          <Field id="edit-pay-amount" label="Amount (₹)">
            {(p) => (
              <Input
                {...p}
                type="number"
                inputMode="numeric"
                min={1}
                value={form.amount}
                onChange={(e) => setForm({ ...form, amount: e.target.value })}
              />
            )}
          </Field>
          <Field id="edit-pay-date" label="Paid on">
            {(p) => (
              <Input
                {...p}
                type="date"
                max={todayIn()}
                value={form.paidOn}
                onChange={(e) => setForm({ ...form, paidOn: e.target.value })}
              />
            )}
          </Field>
          {form.mode === "opening" ? (
            <p className="text-sm text-foreground-secondary">
              Paid by: {PAYMENT_MODE_LABEL.opening}
            </p>
          ) : (
            <PaymentModeSelect
              id="edit-pay-mode"
              value={form.mode}
              onChange={(mode) => setForm({ ...form, mode })}
            />
          )}
          <TargetSelect
            id="edit-pay-target"
            label="Counts towards"
            value={form.key}
            onChange={(key) => setForm({ ...form, key })}
            targets={targets}
          />
          <Field id="edit-pay-note" label="Note (optional)">
            {(p) => (
              <Input
                {...p}
                value={form.note}
                maxLength={200}
                onChange={(e) => setForm({ ...form, note: e.target.value })}
              />
            )}
          </Field>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="ghost">Cancel</Button>
            </DialogClose>
            <Button type="submit" loading={d.busy}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// --- Adjustment --------------------------------------------------------------

type AdjustmentType = "advance" | "deduction" | "bonus";

export type EditableAdjustment = {
  _id: Id<"adjustments">;
  type: AdjustmentType;
  amount: number;
  note: string;
  date: string;
  paydayKey: string;
};

export function EditAdjustmentDialog({
  adjustment,
  targets,
  compact,
}: {
  adjustment: EditableAdjustment;
  targets: MoneyTarget[];
  compact?: boolean;
}) {
  const update = useMutation(api.adjustments.update);
  const d = useEditDialog();
  const initial = () => ({
    type: adjustment.type,
    amount: String(adjustment.amount),
    note: adjustment.note,
    date: adjustment.date,
    key: adjustment.paydayKey,
  });
  const [form, setForm] = useState(initial);
  return (
    <Dialog
      open={d.open}
      onOpenChange={(next) => {
        d.setOpen(next);
        if (next) {
          setForm(initial());
          d.setError(null);
        }
      }}
    >
      <DialogTrigger asChild>
        <EditTrigger label="Edit adjustment" compact={compact} />
      </DialogTrigger>
      <DialogContent
        title="Edit adjustment"
        description="Works on any payday, paid or not. A bonus added to a paid payday is owed on top."
      >
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            const value = Number(form.amount);
            if (!Number.isInteger(value) || value <= 0)
              return d.setError("Enter an amount in whole rupees.");
            if (!form.note.trim()) return d.setError("Add a note.");
            void d.save(
              () =>
                update({
                  adjustmentId: adjustment._id,
                  type: form.type,
                  amount: value,
                  note: form.note,
                  date: form.date,
                  paydayKey: form.key,
                }),
              "Adjustment saved.",
            );
          }}
        >
          {d.error ? <Banner tone="danger">{d.error}</Banner> : null}
          <Field id="edit-adj-type" label="Type">
            {(p) => (
              <NativeSelect
                {...p}
                value={form.type}
                onChange={(e) =>
                  setForm({ ...form, type: e.target.value as AdjustmentType })
                }
              >
                <option value="bonus">Bonus (adds to the payday)</option>
                <option value="deduction">
                  Deduction (reduces the payday)
                </option>
                <option value="advance">
                  Advance (money given now, recovered from the payday)
                </option>
              </NativeSelect>
            )}
          </Field>
          <Field id="edit-adj-amount" label="Amount (₹)">
            {(p) => (
              <Input
                {...p}
                type="number"
                inputMode="numeric"
                min={1}
                value={form.amount}
                onChange={(e) => setForm({ ...form, amount: e.target.value })}
              />
            )}
          </Field>
          <Field id="edit-adj-note" label="Note (shown to the staff member)">
            {(p) => (
              <Input
                {...p}
                value={form.note}
                maxLength={200}
                onChange={(e) => setForm({ ...form, note: e.target.value })}
              />
            )}
          </Field>
          <Field id="edit-adj-date" label="Date">
            {(p) => (
              <Input
                {...p}
                type="date"
                value={form.date}
                onChange={(e) => setForm({ ...form, date: e.target.value })}
              />
            )}
          </Field>
          <TargetSelect
            id="edit-adj-target"
            label="Settles on payday"
            value={form.key}
            onChange={(key) => setForm({ ...form, key })}
            targets={targets}
          />
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="ghost">Cancel</Button>
            </DialogClose>
            <Button type="submit" loading={d.busy}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// --- Reserve period ----------------------------------------------------------

export function EditReservePeriodDialog({
  period,
}: {
  period: {
    id: string;
    startDate: string;
    endDate: string;
    status: string;
  };
}) {
  const update = useMutation(api.people.updateReservePeriod);
  const d = useEditDialog();
  const [from, setFrom] = useState(period.startDate);
  const [to, setTo] = useState(period.endDate);
  const paidOut = period.status !== "held";
  return (
    <Dialog
      open={d.open}
      onOpenChange={(next) => {
        d.setOpen(next);
        if (next) {
          setFrom(period.startDate);
          setTo(period.endDate);
          d.setError(null);
        }
      }}
    >
      <DialogTrigger asChild>
        <EditTrigger
          label={`Edit reserve days ${formatDay(period.startDate, "d MMM")} – ${formatDay(period.endDate, "d MMM yyyy")}`}
          compact
        />
      </DialogTrigger>
      <DialogContent
        title="Edit reserve days"
        description={
          paidOut
            ? "These days were already paid out. Changing them changes what that payout owes, and days that leave the period go back to their normal payday."
            : "Days that leave the period go back to their normal payday; days that join it are held from theirs."
        }
      >
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (from === "" || to === "")
              return d.setError("Choose both dates.");
            void d.save(
              () =>
                update({
                  periodId: period.id as Id<"reservePeriods">,
                  from,
                  to,
                }),
              "Reserve days saved.",
            );
          }}
        >
          {d.error ? <Banner tone="danger">{d.error}</Banner> : null}
          <div className="grid grid-cols-2 gap-3">
            <Field id="edit-reserve-from" label="From">
              {(p) => (
                <Input
                  {...p}
                  type="date"
                  value={from}
                  onChange={(e) => setFrom(e.target.value)}
                />
              )}
            </Field>
            <Field id="edit-reserve-to" label="To">
              {(p) => (
                <Input
                  {...p}
                  type="date"
                  min={from || undefined}
                  value={to}
                  onChange={(e) => setTo(e.target.value)}
                />
              )}
            </Field>
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="ghost">Cancel</Button>
            </DialogClose>
            <Button type="submit" loading={d.busy}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
