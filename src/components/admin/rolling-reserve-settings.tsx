"use client";

import { useMutation } from "convex/react";
import { RefreshCcw, Undo2 } from "lucide-react";
import { useState } from "react";
import { api } from "@convex/_generated/api";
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
import { NativeSelect } from "@/components/ui/native-select";
import { LoadingState } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toaster";
import { useQuery } from "@/lib/convex";
import { friendlyError } from "@/lib/errors";
import { addMonths, formatDay, formatMonth } from "@/lib/format";

/** The months between two "YYYY-MM-01" dates, as "YYYY-MM". */
function monthsBetween(first: string, last: string): string[] {
  const out: string[] = [];
  for (let m = first.slice(0, 7); m <= last.slice(0, 7); m = addMonths(m, 1))
    out.push(m);
  return out;
}

/** Settings → Pay: moving everyone to monthly pay with the rolling reserve. */
export function RollingReserveSettings() {
  const data = useQuery(api.rollingReserve.status, {});
  const start = useMutation(api.rollingReserve.start);
  const undo = useMutation(api.rollingReserve.undo);
  const [open, setOpen] = useState(false);
  const [undoOpen, setUndoOpen] = useState(false);
  const [month, setMonth] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const chosen = month ?? data?.suggested.slice(0, 7) ?? "";
  const example = chosen
    ? {
        month: formatMonth(chosen),
        reserve: `1–10 ${formatDay(`${chosen}-01`, "MMM")}`,
        nextReserve: `1–10 ${formatDay(`${addMonths(chosen, 1)}-01`, "MMM")}`,
        payday: formatDay(`${addMonths(chosen, 1)}-10`, "d MMM"),
      }
    : null;

  const run = async (from: string) => {
    setBusy(true);
    try {
      const result = await start({ from });
      toast.success(
        result.moved === 1
          ? "1 person moved to the rolling reserve."
          : `${result.moved} people moved to the rolling reserve.`,
      );
      setOpen(false);
    } catch (error) {
      toast.error(friendlyError(error));
    } finally {
      setBusy(false);
    }
  };

  const runUndo = async () => {
    setBusy(true);
    try {
      await undo({});
      toast.success("Rolling reserve turned off. Pay is back as it was.");
      setUndoOpen(false);
    } catch (error) {
      toast.error(friendlyError(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="pay-settings" className="flex flex-col gap-2">
      <h2 id="pay-settings" className="font-serif text-2xl tracking-tight">
        Pay
      </h2>
      <Card>
        <CardBody className="flex flex-col gap-3">
          {data === undefined ? (
            <LoadingState rows={2} />
          ) : data.from ? (
            <>
              <p className="font-medium">
                Rolling reserve since {formatMonth(data.from.slice(0, 7))}
              </p>
              <p className="text-sm text-foreground-secondary">
                Everyone is paid monthly: a month&apos;s salary is paid on the
                10th of the next month, and days 1–10 of the month are the
                reserve. People who join have no Joining Reserve. When someone
                leaves, their pay after their last day is on hold until you
                release it (or set what to pay on the payday).
              </p>
              {data.toMove > 0 ? (
                <Banner
                  tone="warning"
                  title={`${data.toMove} ${data.toMove === 1 ? "person isn't" : "people aren't"} moved yet`}
                  action={
                    <Button
                      variant="secondary"
                      loading={busy}
                      onClick={() => run(data.from!)}
                    >
                      Move them
                    </Button>
                  }
                />
              ) : null}
              <Dialog open={undoOpen} onOpenChange={setUndoOpen}>
                <DialogTrigger asChild>
                  <Button variant="secondary" className="self-start">
                    <Icon icon={Undo2} />
                    Undo rolling reserve
                  </Button>
                </DialogTrigger>
                <DialogContent
                  title="Undo rolling reserve"
                  description="Everyone's pay goes back to how it was before it started."
                >
                  <div className="flex flex-col gap-4">
                    <ul className="flex list-disc flex-col gap-1 pl-5 text-sm text-foreground-secondary">
                      <li>
                        Each person ({data.onRolling}) gets back the pay mode
                        they had before. Salary changes made since stay, on that
                        pay mode.
                      </li>
                      <li>
                        Payments, bonuses and deductions move to the payday that
                        now covers the same days.
                      </li>
                      <li>
                        A Joining Reserve added to a payout is held again.
                        People who joined since get a Joining Reserve.
                      </li>
                      <li>Pay on hold for leavers is due again.</li>
                      <li>
                        If any payday would end up with more paid than it owes,
                        nothing changes and you&apos;ll see whose. Fix that
                        payment first.
                      </li>
                    </ul>
                    <DialogFooter>
                      <DialogClose asChild>
                        <Button variant="ghost">Cancel</Button>
                      </DialogClose>
                      <Button
                        variant="destructive"
                        loading={busy}
                        onClick={() => void runUndo()}
                      >
                        Undo for everyone
                      </Button>
                    </DialogFooter>
                  </div>
                </DialogContent>
              </Dialog>
            </>
          ) : (
            <>
              <p className="font-medium">Rolling reserve</p>
              <p className="text-sm text-foreground-secondary">
                Move everyone to monthly pay. A month&apos;s salary (1st to the
                30th/31st) is paid on the 10th of the next month, so days 1–10
                of the month are always worked but not yet paid: that is the
                reserve.
              </p>
              <Dialog open={open} onOpenChange={setOpen}>
                <DialogTrigger asChild>
                  <Button className="self-start">
                    <Icon icon={RefreshCcw} />
                    Start the rolling reserve
                  </Button>
                </DialogTrigger>
                <DialogContent
                  title="Start the rolling reserve"
                  description="This changes everyone's pay. You can undo it later from here."
                >
                  <form
                    className="flex flex-col gap-4"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void run(`${chosen}-01`);
                    }}
                  >
                    <Field id="rolling-month" label="From the month of">
                      {(p) => (
                        <NativeSelect
                          {...p}
                          value={chosen}
                          onChange={(e) => setMonth(e.target.value)}
                        >
                          {monthsBetween(data.earliest, data.latest).map(
                            (m) => (
                              <option key={m} value={m}>
                                {formatMonth(m)}
                              </option>
                            ),
                          )}
                        </NativeSelect>
                      )}
                    </Field>
                    {example ? (
                      <ul className="flex list-disc flex-col gap-1 pl-5 text-sm text-foreground-secondary">
                        <li>
                          Everyone ({data.toMove}) moves to monthly pay in{" "}
                          {example.month}. Shorter pay cycles whose payday in{" "}
                          {example.month} has already come stay as they are; the
                          rest of {example.month} is paid on {example.payday}.
                          (Press it in that month, after the last shorter payday
                          you want to keep.)
                        </li>
                        <li>
                          A Joining Reserve still held stays held (not due)
                          until you add it to a payout with “Add reserve to
                          payout”, e.g. on {example.payday}.
                        </li>
                        <li>
                          The reserve is then {example.reserve} for those
                          already paid monthly, and {example.nextReserve} for
                          the others, and so on each month (for someone with a
                          Joining Reserve still held, once it is added to a
                          payout).
                        </li>
                        <li>
                          People who join from then on have no Joining Reserve.
                        </li>
                        <li>
                          When someone leaves, their pay after their last day is
                          on hold until you decide.
                        </li>
                      </ul>
                    ) : null}
                    <DialogFooter>
                      <DialogClose asChild>
                        <Button variant="ghost">Cancel</Button>
                      </DialogClose>
                      <Button type="submit" loading={busy}>
                        Move everyone
                      </Button>
                    </DialogFooter>
                  </form>
                </DialogContent>
              </Dialog>
            </>
          )}
        </CardBody>
      </Card>
    </section>
  );
}
