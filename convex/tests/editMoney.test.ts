import { describe, expect, test } from "vitest";
import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import {
  createAdmin,
  createStaffMember,
  errorCode,
  setupTest,
} from "./harness.test-utils";

// Default staff member: joined 2027-03-20 on ₹30,000, Half-salary (16-day).
// Paydays: 15 Apr (30 Mar – 15 Apr), 1 May (16 Apr – 1 May), 17 May… ₹15,000 each.
async function setup() {
  const t = await setupTest("2027-05-05");
  const admin = await createAdmin(t);
  const s = await createStaffMember(t, admin);
  const get = async () =>
    (await admin.as.query(api.people.get, { staffId: s.staffId }))!;
  const payday = async (dueDate: string) =>
    (await get()).schedule.paydays.find(
      (p) => p.dueDate === dueDate || p.computedDueDate === dueDate,
    )!;
  const pay = async (key: string, amount: number) =>
    await admin.as.mutation(api.payments.record, {
      staffId: s.staffId,
      paydayKey: key,
      amount,
      paidOn: "2027-05-04",
      mode: "upi",
    });
  return { t, admin, s, get, payday, pay };
}

describe("changing a payday", () => {
  test("moves its date and fixes its amount; staff see the change; it can be undone", async () => {
    const { admin, s, payday, pay } = await setup();
    const may1 = await payday("2027-05-01");
    await admin.as.mutation(api.paydays.change, {
      staffId: s.staffId,
      paydayKey: may1.key,
      dueDate: "2027-05-03",
      amount: 16_000,
      note: "Festival top-up",
    });
    const changed = await payday("2027-05-01");
    expect(changed).toMatchObject({
      dueDate: "2027-05-03",
      computedDueDate: "2027-05-01",
      net: 16_000,
      computedNet: 15_000,
      outstanding: 16_000,
      override: {
        amount: 16_000,
        dueDate: "2027-05-03",
        note: "Festival top-up",
      },
    });

    // Staff see the new amount and date, with the reason as a line that adds up.
    const history = await s.as.query(api.staff.payments, {});
    const row = history.paydays.find((r) => r.date === "2027-05-03")!;
    expect(row.amount).toBe(16_000);
    expect(row.lines).toContainEqual({
      label: "Amount changed: Festival top-up",
      amount: 1_000,
    });
    expect(row.lines.reduce((a, l) => a + l.amount, 0)).toBe(16_000);

    // Can't go below what's already paid.
    await pay(may1.key, 15_500);
    expect(
      await errorCode(
        admin.as.mutation(api.paydays.change, {
          staffId: s.staffId,
          paydayKey: may1.key,
          dueDate: null,
          amount: 15_000,
        }),
      ),
    ).toBe("CONFLICT");

    // Not before its period starts.
    expect(
      await errorCode(
        admin.as.mutation(api.paydays.change, {
          staffId: s.staffId,
          paydayKey: may1.key,
          dueDate: "2027-04-01",
          amount: 16_000,
        }),
      ),
    ).toBe("INVALID_DATE");

    // Back to the calculated date (amount still fixed).
    await admin.as.mutation(api.paydays.change, {
      staffId: s.staffId,
      paydayKey: may1.key,
      dueDate: "2027-05-01",
      amount: 16_000,
    });
    expect((await payday("2027-05-01")).override).toEqual({
      amount: 16_000,
      dueDate: null,
      note: null,
      release: false,
    });
  });

  test("putting both back to the calculated values removes the change", async () => {
    const { admin, s, payday } = await setup();
    const apr15 = await payday("2027-04-15");
    await admin.as.mutation(api.paydays.change, {
      staffId: s.staffId,
      paydayKey: apr15.key,
      dueDate: null,
      amount: 0,
    });
    expect((await payday("2027-04-15")).net).toBe(0);
    await admin.as.mutation(api.paydays.change, {
      staffId: s.staffId,
      paydayKey: apr15.key,
      dueDate: null,
      amount: null,
    });
    const back = await payday("2027-04-15");
    expect([back.net, back.override]).toEqual([15_000, null]);
  });

  test("a change goes with its payday when a salary change replaces that payday", async () => {
    const { admin, s, get, payday } = await setup();
    const may17 = await payday("2027-05-17");
    await admin.as.mutation(api.paydays.change, {
      staffId: s.staffId,
      paydayKey: may17.key,
      dueDate: null,
      amount: 20_000,
    });
    await admin.as.mutation(api.people.reviseTerms, {
      staffId: s.staffId,
      effectiveFrom: "2027-05-02",
      monthlySalary: 30_000,
      payMode: "custom",
      cycleDays: 10,
      payDelayDays: 0,
    });
    const after = await get();
    expect(after.schedule.paydays.every((p) => p.override === null)).toBe(true);
  });
});

describe("editing payments", () => {
  test("any payday, paid or not: amount, date, method and payday; never overpaid", async () => {
    const { admin, payday, pay } = await setup();
    const apr15 = await payday("2027-04-15");
    const may1 = await payday("2027-05-01");
    const paymentId = (await pay(apr15.key, 15_000)) as Id<"payments">;
    const edit = (
      changes: Partial<{ amount: number; paidOn: string; paydayKey: string }>,
    ) =>
      admin.as.mutation(api.payments.update, {
        paymentId,
        paydayKey: apr15.key,
        amount: 15_000,
        paidOn: "2027-05-04",
        mode: "upi",
        ...changes,
      });
    expect(await errorCode(edit({ amount: 16_000 }))).toBe("CONFLICT");
    expect(await errorCode(edit({ paidOn: "2027-06-01" }))).toBe(
      "INVALID_DATE",
    );
    expect(await errorCode(edit({ paydayKey: "nope" }))).toBe("NOT_FOUND");

    await admin.as.mutation(api.payments.update, {
      paymentId,
      paydayKey: apr15.key,
      amount: 14_000,
      paidOn: "2027-04-16",
      mode: "cash",
      note: "Corrected",
    });
    expect((await payday("2027-04-15")).outstanding).toBe(1_000);

    await edit({ amount: 14_000, paydayKey: may1.key });
    expect((await payday("2027-04-15")).outstanding).toBe(15_000);
    expect((await payday("2027-05-01")).outstanding).toBe(1_000);
  });
});

describe("editing adjustments", () => {
  test("work on paid paydays too, but can't leave one overpaid", async () => {
    const { admin, s, payday, pay } = await setup();
    const apr15 = await payday("2027-04-15");
    await pay(apr15.key, 15_000);
    const add = (type: "bonus" | "deduction", amount: number) =>
      admin.as.mutation(api.adjustments.add, {
        staffId: s.staffId,
        type,
        amount,
        note: "Correction",
        date: "2027-04-15",
        paydayKey: apr15.key,
      });
    const bonusId = await add("bonus", 500);
    expect(await payday("2027-04-15")).toMatchObject({
      outstanding: 500,
      status: "partially_paid",
    });
    expect(await errorCode(add("deduction", 1_000))).toBe("CONFLICT");

    const update = (type: "bonus" | "deduction", amount: number) =>
      admin.as.mutation(api.adjustments.update, {
        adjustmentId: bonusId,
        type,
        amount,
        note: "Correction",
        date: "2027-04-15",
        paydayKey: apr15.key,
      });
    await update("bonus", 2_000);
    expect((await payday("2027-04-15")).outstanding).toBe(2_000);
    expect(await errorCode(update("deduction", 2_000))).toBe("CONFLICT");

    // Removing it is fine until the bonus itself has been paid.
    await pay(apr15.key, 2_000);
    expect(
      await errorCode(
        admin.as.mutation(api.adjustments.remove, { adjustmentId: bonusId }),
      ),
    ).toBe("CONFLICT");
  });
});

describe("editing reserve periods", () => {
  test("held or paid out; a paid-out one changes what its payout owes", async () => {
    const { admin, s, get, payday, pay } = await setup();
    await admin.as.mutation(api.people.releaseReserve, {
      staffId: s.staffId,
      paidOn: "2027-05-05",
      mode: "upi",
      extraFrom: "2027-05-02",
      extraTo: "2027-05-04",
      newReserveFrom: "2027-05-06",
      newReserveTo: "2027-05-15",
    });
    const periods = (await get()).schedule.reservePeriods;
    const extra = periods.find((p) => p.status === "released")!;
    const held = periods.find((p) => p.status === "held")!;
    const edit = (id: string, from: string, to: string) =>
      admin.as.mutation(api.people.updateReservePeriod, {
        periodId: id as Id<"reservePeriods">,
        from,
        to,
      });

    // ₹13,000 was paid for 10 reserve days + 3 extra days: 2 extra days would overpay it.
    expect(await errorCode(edit(extra.id, "2027-05-02", "2027-05-03"))).toBe(
      "CONFLICT",
    );
    await edit(extra.id, "2027-05-02", "2027-05-05");
    const payout = (await get()).schedule.reservePayouts[0];
    expect([payout.amount, payout.outstanding]).toEqual([14_000, 1_000]);
    await pay(payout.key, 1_000);

    // Overlap refused; a held reserve can move.
    expect(await errorCode(edit(held.id, "2027-05-04", "2027-05-08"))).toBe(
      "CONFLICT",
    );
    await edit(held.id, "2027-05-10", "2027-05-12");
    expect((await get()).schedule.heldReserve).toBe(3_000);

    // Moving reserve days into a paid payday would leave it overpaid.
    await pay((await payday("2027-04-15")).key, 15_000);
    expect(await errorCode(edit(held.id, "2027-04-10", "2027-04-12"))).toBe(
      "CONFLICT",
    );
  });
});

describe("editing past records", () => {
  test("dates, amounts and note can be corrected", async () => {
    const { admin, s, get } = await setup();
    const recordId = await admin.as.mutation(api.pastRecords.add, {
      staffId: s.staffId,
      from: "2027-01-01",
      to: "2027-01-31",
      salary: 20_000,
    });
    await admin.as.mutation(api.pastRecords.update, {
      recordId,
      from: "2027-02-01",
      to: "2027-02-28",
      salary: 21_000,
      bonus: 500,
      paidOn: "2027-03-02",
      mode: "bank",
      note: "February",
    });
    expect((await get()).pastRecords[0]).toMatchObject({
      from: "2027-02-01",
      to: "2027-02-28",
      salary: 21_000,
      bonus: 500,
      total: 21_500,
      paidOn: "2027-03-02",
      mode: "bank",
      note: "February",
    });
  });
});
