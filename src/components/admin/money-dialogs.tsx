"use client";

import { useMutation } from "convex/react";
import type { Id } from "@convex/_generated/dataModel";
import { HandCoins, History, Pencil, Plus } from "lucide-react";
import { useState } from "react";
import { api } from "@convex/_generated/api";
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

type Mode = "cash" | "upi" | "bank";

/** A past payment record as the staff record lists it. */
type PastRecord = {
  recordId: Id<"pastRecords">;
  from: string;
  to: string;
  salary: number;
  bonus: number;
  deduction: number;
  paidOn: string | null;
  mode: Mode | "opening" | null;
  note: string | null;
};

export function PaymentModeSelect({
  id,
  value,
  onChange,
}: {
  id: string;
  value: Mode;
  onChange: (m: Mode) => void;
}) {
  return (
    <Field id={id} label="Paid by">
      {(p) => (
        <NativeSelect
          {...p}
          value={value}
          onChange={(e) => onChange(e.target.value as Mode)}
        >
          {(["cash", "upi", "bank"] as const).map((m) => (
            <option key={m} value={m}>
              {PAYMENT_MODE_LABEL[m]}
            </option>
          ))}
        </NativeSelect>
      )}
    </Field>
  );
}

/** Records a (possibly partial) payment against one payday. */
export function RecordPaymentDialog({
  staffId,
  paydayKey,
  outstanding,
  title,
  trigger = "Record payment",
  reserveToAdd = 0,
  reserveAdded = 0,
  heldBackToAdd = 0,
  heldBackPaid = 0,
  reserveNote = null,
  reserveMovesFrom = null,
}: {
  staffId: Id<"staff">;
  paydayKey: string;
  outstanding: number;
  title: string;
  trigger?: string;
  /** Rolling reserve: the old reserve still held, which can be added to this payout. */
  reserveToAdd?: number;
  /** The old reserve already added to this payout (it can be taken off). */
  reserveAdded?: number;
  /** Money held back on other paydays, which can be added to this payout. */
  heldBackToAdd?: number;
  /** Money held back earlier, already added to this payout (it can be taken off). */
  heldBackPaid?: number;
  /** Rolling reserve: why the reserve can't be added here (shown with the button greyed out). */
  reserveNote?: string | null;
  /** The reserve is on another payday (this date): adding it here moves it. */
  reserveMovesFrom?: string | null;
}) {
  const record = useMutation(api.payments.record);
  const addReserve = useMutation(api.paydays.addReserve);
  const [reserveBusy, setReserveBusy] = useState(false);
  const changeReserve = async (add: boolean) => {
    setReserveBusy(true);
    setError(null);
    try {
      await addReserve({ staffId, paydayKey, add });
      const change = add ? reserveToAdd : -reserveAdded;
      setAmount((a) => String(Math.max(Number(a || 0) + change, 0)));
      toast.success(
        add
          ? `Reserve ${formatINR(reserveToAdd)} added to this payout.`
          : "Reserve taken off this payout.",
      );
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setReserveBusy(false);
    }
  };
  const addHeldBack = useMutation(api.paydays.addHeldBack);
  const changeHeldBack = async (add: boolean) => {
    setReserveBusy(true);
    setError(null);
    try {
      await addHeldBack({ staffId, paydayKey, add });
      const change = add ? heldBackToAdd : -heldBackPaid;
      setAmount((a) => String(Math.max(Number(a || 0) + change, 0)));
      toast.success(
        add
          ? `Held back ${formatINR(heldBackToAdd)} added to this payout.`
          : "Held back money taken off this payout.",
      );
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setReserveBusy(false);
    }
  };
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState(String(outstanding));
  const [paidOn, setPaidOn] = useState(todayIn());
  const [mode, setMode] = useState<Mode>("upi");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setAmount(String(outstanding));
          setPaidOn(todayIn());
          setNote("");
          setError(null);
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="secondary" disabled={outstanding <= 0}>
          <Icon icon={HandCoins} />
          {trigger}
        </Button>
      </DialogTrigger>
      <DialogContent
        title="Record payment"
        description={`${title}. ${formatINR(outstanding)} still owed; part payments are fine.`}
      >
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={async (event) => {
            event.preventDefault();
            const value = Number(amount);
            if (!Number.isInteger(value) || value <= 0)
              return setError("Enter an amount in whole rupees.");
            if (value > outstanding)
              return setError(
                `That's more than the ${formatINR(outstanding)} owed.`,
              );
            setBusy(true);
            setError(null);
            try {
              await record({
                staffId,
                paydayKey,
                amount: value,
                paidOn,
                mode,
                note: note.trim() || undefined,
              });
              toast.success(`Recorded ${formatINR(value)}.`);
              setOpen(false);
            } catch (e) {
              setError(friendlyError(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          {error ? <Banner tone="danger">{error}</Banner> : null}
          {reserveToAdd > 0 ? (
            <div className="flex flex-col gap-2 rounded-md border border-border bg-subtle px-3 py-2 text-sm">
              <span>
                {reserveMovesFrom ? (
                  <>
                    The Joining Reserve (
                    <strong>{formatINR(reserveToAdd)}</strong>) is on the payday
                    of {formatDay(reserveMovesFrom, "d MMM")}. Add it here to
                    move it to this payout.
                  </>
                ) : (
                  <>
                    Reserve still held:{" "}
                    <strong>{formatINR(reserveToAdd)}</strong> (Joining
                    Reserve). Add it to this payout to clear it; the next
                    reserve (days 1–10 of the month after this payout&apos;s
                    period) starts straight away.
                  </>
                )}
              </span>
              <Button
                type="button"
                variant="secondary"
                className="self-start"
                loading={reserveBusy}
                onClick={() => changeReserve(true)}
              >
                Add reserve to payout
              </Button>
            </div>
          ) : reserveAdded > 0 ? (
            <div className="flex flex-col gap-2 rounded-md border border-border bg-subtle px-3 py-2 text-sm">
              <span>
                Includes the reserve: <strong>{formatINR(reserveAdded)}</strong>
                .
              </span>
              <Button
                type="button"
                variant="ghost"
                className="self-start"
                loading={reserveBusy}
                onClick={() => changeReserve(false)}
              >
                Take reserve off
              </Button>
            </div>
          ) : reserveNote ? (
            <div className="flex flex-col gap-2 rounded-md border border-border bg-subtle px-3 py-2 text-sm">
              <span className="text-foreground-secondary">{reserveNote}</span>
              <Button
                type="button"
                variant="secondary"
                className="self-start"
                disabled
              >
                Add reserve to payout
              </Button>
            </div>
          ) : null}
          {heldBackToAdd > 0 ? (
            <div className="flex flex-col gap-2 rounded-md border border-border bg-subtle px-3 py-2 text-sm">
              <span>
                Held back: <strong>{formatINR(heldBackToAdd)}</strong>. Add it
                to this payout to pay it now.
              </span>
              <Button
                type="button"
                variant="secondary"
                className="self-start"
                loading={reserveBusy}
                onClick={() => changeHeldBack(true)}
              >
                Add held back to payout
              </Button>
            </div>
          ) : null}
          {heldBackPaid > 0 ? (
            <div className="flex flex-col gap-2 rounded-md border border-border bg-subtle px-3 py-2 text-sm">
              <span>
                Includes money held back earlier:{" "}
                <strong>{formatINR(heldBackPaid)}</strong>.
              </span>
              <Button
                type="button"
                variant="ghost"
                className="self-start"
                loading={reserveBusy}
                onClick={() => changeHeldBack(false)}
              >
                Take held back off
              </Button>
            </div>
          ) : null}
          <Field id="pay-amount" label="Amount (₹)">
            {(p) => (
              <Input
                {...p}
                type="number"
                inputMode="numeric"
                min={1}
                max={outstanding}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            )}
          </Field>
          <Field id="pay-date" label="Paid on">
            {(p) => (
              <Input
                {...p}
                type="date"
                max={todayIn()}
                value={paidOn}
                onChange={(e) => setPaidOn(e.target.value)}
              />
            )}
          </Field>
          <PaymentModeSelect id="pay-mode" value={mode} onChange={setMode} />
          <Field id="pay-note" label="Note (optional)">
            {(p) => (
              <Input
                {...p}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                maxLength={200}
              />
            )}
          </Field>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="ghost">Cancel</Button>
            </DialogClose>
            <Button type="submit" loading={busy}>
              Record payment
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

type Target = {
  key: string;
  date: string;
  status: string;
  label: string | null;
};

/** Adds an advance, deduction or bonus that settles against a payday (default: the next unpaid one). */
export function AddAdjustmentDialog({
  staffId,
  targets,
  defaultTarget,
  defaultKey,
  defaultType = "bonus",
  triggerLabel = "Add adjustment",
}: {
  staffId: Id<"staff">;
  targets: Target[];
  defaultTarget: string | null;
  defaultKey?: string;
  defaultType?: "advance" | "deduction" | "bonus";
  triggerLabel?: string;
}) {
  const add = useMutation(api.adjustments.add);
  const [open, setOpen] = useState(false);
  const initial = () => ({
    type: defaultType as "advance" | "deduction" | "bonus",
    amount: "",
    note: "",
    date: todayIn(),
    key: defaultKey ?? defaultTarget ?? "",
  });
  const [form, setForm] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setForm(initial());
          setError(null);
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="secondary" disabled={targets.length === 0}>
          <Icon icon={Plus} />
          {triggerLabel}
        </Button>
      </DialogTrigger>
      <DialogContent
        title="Add adjustment"
        description="The staff member sees the type, amount and your note on that payday."
      >
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={async (event) => {
            event.preventDefault();
            const value = Number(form.amount);
            if (!Number.isInteger(value) || value <= 0)
              return setError("Enter an amount in whole rupees.");
            if (!form.note.trim()) return setError("Add a note.");
            setBusy(true);
            setError(null);
            try {
              await add({
                staffId,
                type: form.type,
                amount: value,
                note: form.note,
                date: form.date,
                paydayKey: form.key,
              });
              toast.success("Adjustment added.");
              setOpen(false);
            } catch (e) {
              setError(friendlyError(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          {error ? <Banner tone="danger">{error}</Banner> : null}
          <Field id="adj-type" label="Type">
            {(p) => (
              <NativeSelect
                {...p}
                value={form.type}
                onChange={(e) =>
                  setForm({ ...form, type: e.target.value as typeof form.type })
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
          <Field id="adj-amount" label="Amount (₹)">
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
          <Field id="adj-note" label="Note (shown to the staff member)">
            {(p) => (
              <Input
                {...p}
                value={form.note}
                maxLength={200}
                onChange={(e) => setForm({ ...form, note: e.target.value })}
              />
            )}
          </Field>
          <Field id="adj-date" label="Date">
            {(p) => (
              <Input
                {...p}
                type="date"
                value={form.date}
                onChange={(e) => setForm({ ...form, date: e.target.value })}
              />
            )}
          </Field>
          <Field id="adj-payday" label="Settles on payday">
            {(p) => (
              <NativeSelect
                {...p}
                value={form.key}
                onChange={(e) => setForm({ ...form, key: e.target.value })}
              >
                {targets.map((t) => (
                  <option key={t.key} value={t.key}>
                    {t.label ? `${t.label} · ` : ""}
                    {formatDay(t.date, "d MMM yyyy")}
                    {t.key === defaultTarget ? " (next unpaid)" : ""}
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="ghost">Cancel</Button>
            </DialogClose>
            <Button type="submit" loading={busy}>
              Add adjustment
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Records a past payment, for the record only: the dates it was for and one
 * breakdown (salary + bonus − deduction). It shows on the calendars and in
 * the payment history but never changes what's owed or the ledger.
 */
export function PastPaymentDialog({
  staffId,
  name,
  record,
}: {
  staffId: Id<"staff">;
  name: string;
  /** Given: edit this record instead of adding one. */
  record?: PastRecord;
}) {
  const add = useMutation(api.pastRecords.add);
  const update = useMutation(api.pastRecords.update);
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [salary, setSalary] = useState("");
  const [bonus, setBonus] = useState("");
  const [deduction, setDeduction] = useState("");
  const [paidOn, setPaidOn] = useState("");
  const [mode, setMode] = useState<Mode>("cash");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const n = (x: string) => (Number(x) > 0 ? Math.round(Number(x)) : 0);
  const total = n(salary) + n(bonus) - n(deduction);
  const ready =
    from !== "" && to !== "" && n(salary) + n(bonus) + n(deduction) > 0;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          const amount = (n: number | undefined) => (n ? String(n) : "");
          setFrom(record?.from ?? "");
          setTo(record?.to ?? "");
          setSalary(amount(record?.salary));
          setBonus(amount(record?.bonus));
          setDeduction(amount(record?.deduction));
          setPaidOn(record?.paidOn ?? "");
          setMode(
            record?.mode && record.mode !== "opening" ? record.mode : "cash",
          );
          setNote(record?.note ?? "");
        }
      }}
    >
      <DialogTrigger asChild>
        {record ? (
          <Button variant="ghost">
            <Icon icon={Pencil} />
            Edit
          </Button>
        ) : (
          <Button variant="secondary">
            <Icon icon={History} />
            Record a past payment
          </Button>
        )}
      </DialogTrigger>
      <DialogContent
        title={`${record ? "Edit past payment" : "Past payment"} to ${name}`}
        description="For the record only: it shows on the calendars and in the payment history, but doesn't change what's owed or the ledger."
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            try {
              const fields = {
                from,
                to,
                salary: n(salary),
                bonus: n(bonus) || undefined,
                deduction: n(deduction) || undefined,
                paidOn: paidOn || undefined,
                mode: paidOn ? mode : undefined,
                note: note.trim() || undefined,
              };
              if (record)
                await update({ recordId: record.recordId, ...fields });
              else await add({ staffId, ...fields });
              toast.success(
                record ? "Past payment saved." : "Past payment recorded.",
              );
              setOpen(false);
            } catch (error) {
              toast.error(friendlyError(error));
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="grid grid-cols-2 gap-3">
            <Field id="past-from" label="For: from">
              {(p) => (
                <Input
                  {...p}
                  type="date"
                  value={from}
                  onChange={(e) => setFrom(e.target.value)}
                  required
                />
              )}
            </Field>
            <Field id="past-to" label="to">
              {(p) => (
                <Input
                  {...p}
                  type="date"
                  value={to}
                  onChange={(e) => setTo(e.target.value)}
                  required
                />
              )}
            </Field>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <Field id="past-salary" label="Salary (₹)">
              {(p) => (
                <Input
                  {...p}
                  type="number"
                  inputMode="numeric"
                  min={0}
                  step={1}
                  value={salary}
                  onChange={(e) => setSalary(e.target.value)}
                />
              )}
            </Field>
            <Field id="past-bonus" label="+ Bonus (₹)">
              {(p) => (
                <Input
                  {...p}
                  type="number"
                  inputMode="numeric"
                  min={0}
                  step={1}
                  value={bonus}
                  onChange={(e) => setBonus(e.target.value)}
                />
              )}
            </Field>
            <Field id="past-deduction" label="− Deduction (₹)">
              {(p) => (
                <Input
                  {...p}
                  type="number"
                  inputMode="numeric"
                  min={0}
                  step={1}
                  value={deduction}
                  onChange={(e) => setDeduction(e.target.value)}
                />
              )}
            </Field>
          </div>
          <p
            className="flex justify-between rounded-md bg-subtle px-3 py-2 text-sm font-medium"
            aria-live="polite"
          >
            <span>Total paid</span>
            <span className="tabular">{formatINR(total)}</span>
          </p>
          <div className="grid grid-cols-2 gap-3">
            <Field id="past-paid-on" label="Paid on (optional)">
              {(p) => (
                <Input
                  {...p}
                  type="date"
                  value={paidOn}
                  onChange={(e) => setPaidOn(e.target.value)}
                />
              )}
            </Field>
            <PaymentModeSelect id="past-mode" value={mode} onChange={setMode} />
          </div>
          <Field
            id="past-note"
            label="Note (optional)"
            hint="Shown to the staff member."
          >
            {(p) => (
              <Input
                {...p}
                value={note}
                maxLength={200}
                onChange={(e) => setNote(e.target.value)}
                placeholder="e.g. March salary"
              />
            )}
          </Field>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="ghost">Cancel</Button>
            </DialogClose>
            <Button type="submit" loading={busy} disabled={!ready}>
              Save record
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
