import { describe, expect, test } from "vitest";
import { api } from "../_generated/api";
import { dayIndex, joinIndexFromRealDate } from "../lib/companyCalendar";
import {
  computeSchedule,
  paydayKey,
  type EngineInput,
  type Terms,
} from "../lib/payroll";
import {
  createAdmin,
  createStaffMember,
  errorCode,
  setupTest,
} from "./harness.test-utils";

const STAFF = "s1";

function input(
  overrides: Partial<EngineInput> & { terms: Terms[]; joinDate: string },
): EngineInput {
  return {
    staffId: STAFF,
    attendance: {},
    adjustments: [],
    payments: [],
    today: "2027-12-01",
    reserveStatus: "held",
    ...overrides,
  };
}

const at = (date: string) => joinIndexFromRealDate(date);

describe("salary changes from any day", () => {
  test("a change mid-cycle cuts the running cycle short; the new terms start that day", () => {
    const s = computeSchedule(
      input({
        joinDate: "2027-03-20",
        terms: [
          {
            effectiveFromIndex: at("2027-03-20"),
            monthlySalary: 30_000,
            payMode: "half_16day",
          },
          {
            effectiveFromIndex: at("2027-04-20"),
            monthlySalary: 36_000,
            payMode: "monthly_10th",
          },
        ],
      }),
    );
    const cut = s.paydays.find((p) => p.cycleStartDate === "2027-04-16")!;
    // 16–19 Apr at ₹30,000 ÷ 32, still paid on its usual payday.
    expect([cut.cycleEndDate, cut.dueDate, cut.net]).toEqual([
      "2027-04-19",
      "2027-05-01",
      3_750,
    ]);
    const next = s.paydays.find((p) => p.cycleStartDate === "2027-04-20")!;
    // 20–30 Apr at ₹36,000 ÷ 30, paid on 10 May.
    expect([next.cycleEndDate, next.dueDate, next.net]).toEqual([
      "2027-04-30",
      "2027-05-10",
      13_200,
    ]);
  });

  test("two cycles paid on the same day keep separate paydays", () => {
    const s = computeSchedule(
      input({
        joinDate: "2027-03-20",
        terms: [
          {
            effectiveFromIndex: at("2027-03-20"),
            monthlySalary: 30_000,
            payMode: "monthly_10th",
          },
          {
            effectiveFromIndex: at("2027-04-15"),
            monthlySalary: 36_000,
            payMode: "monthly_10th",
          },
        ],
      }),
    );
    const may10 = s.paydays.filter((p) => p.dueDate === "2027-05-10");
    expect(may10.map((p) => p.net)).toEqual([14_000, 19_200]);
    expect(may10[0].key).toBe(paydayKey(STAFF, dayIndex(2027, 5, 10)));
    expect(may10[1].key).not.toBe(may10[0].key);
  });
});

describe("custom pay cycle", () => {
  test("every 10 days, paid 2 days after, at monthly salary ÷ 30 a day", () => {
    const s = computeSchedule(
      input({
        joinDate: "2027-03-20",
        terms: [
          {
            effectiveFromIndex: at("2027-03-20"),
            monthlySalary: 30_000,
            payMode: "custom",
            cycleDays: 10,
            payDelayDays: 2,
          },
        ],
      }),
    );
    const [first, second] = s.paydays;
    expect([
      first.cycleStartDate,
      first.cycleEndDate,
      first.dueDate,
      first.net,
    ]).toEqual(["2027-03-30", "2027-04-09", "2027-04-11", 10_000]);
    expect([second.cycleStartDate, second.dueDate]).toEqual([
      "2027-04-10",
      "2027-04-21",
    ]);
    expect(first.payModeLabel).toBe("Custom: every 10 days, paid 2 days after");
  });

  test("a staff member can be added on a custom cycle; bad numbers are refused", async () => {
    const t = await setupTest("2027-04-20");
    const admin = await createAdmin(t);
    expect(
      await errorCode(
        createStaffMember(t, admin, { payMode: "custom", cycleDays: 0 }),
      ),
    ).toBe("INVALID_INPUT");
    const s = await createStaffMember(t, admin, {
      payMode: "custom",
      cycleDays: 7,
    });
    const detail = (await admin.as.query(api.people.get, {
      staffId: s.staffId,
    }))!;
    expect(detail.terms[0].payModeLabel).toBe(
      "Custom: every 7 days, paid on its last day",
    );
    expect(detail.schedule.paydays[0].net).toBe(7_000);
  });
});

describe("revising from any day (newest change wins)", () => {
  test("replaces later changes and moves money from paydays that no longer exist", async () => {
    const t = await setupTest("2027-04-20");
    const admin = await createAdmin(t);
    const s = await createStaffMember(t, admin);
    const get = async () =>
      (await admin.as.query(api.people.get, { staffId: s.staffId }))!;
    // A payment on the 1 May payday (cycle 16 Apr – 1 May).
    const may1 = (await get()).schedule.paydays.find(
      (p) => p.dueDate === "2027-05-01",
    )!;
    await admin.as.mutation(api.payments.record, {
      staffId: s.staffId,
      paydayKey: may1.key,
      amount: 1_000,
      paidOn: "2027-04-20",
      mode: "cash",
    });
    await admin.as.mutation(api.people.reviseTerms, {
      staffId: s.staffId,
      effectiveFrom: "2027-06-01",
      monthlySalary: 40_000,
      payMode: "half_16day",
    });
    // Earlier date: replaces the 1 June change; 1 May payday disappears.
    const result = await admin.as.mutation(api.people.reviseTerms, {
      staffId: s.staffId,
      effectiveFrom: "2027-04-16",
      monthlySalary: 36_000,
      payMode: "monthly_10th",
    });
    expect(result).toEqual({ replaced: 1, moneyMoved: 1 });
    const after = await get();
    expect(after.terms.map((r) => r.effectiveFromDate)).toEqual([
      "2027-03-20",
      "2027-04-16",
    ]);
    const may10 = after.schedule.paydays.find(
      (p) => p.dueDate === "2027-05-10",
    )!;
    expect([may10.cycleStartDate, may10.paid]).toEqual(["2027-04-16", 1_000]);
    const audit = await t.run((ctx) => ctx.db.query("auditLog").collect());
    const last = audit
      .filter((a) => a.action === "salary.mode_changed")
      .at(-1)!;
    expect(last.metadata.replacedChanges).toHaveLength(1);
  });

  test("a custom cycle can be chosen in a revision", async () => {
    const t = await setupTest("2027-04-20");
    const admin = await createAdmin(t);
    const s = await createStaffMember(t, admin);
    expect(
      await errorCode(
        admin.as.mutation(api.people.reviseTerms, {
          staffId: s.staffId,
          effectiveFrom: "2027-04-22",
          monthlySalary: 30_000,
          payMode: "custom",
          cycleDays: 91,
        }),
      ),
    ).toBe("INVALID_INPUT");
    await admin.as.mutation(api.people.reviseTerms, {
      staffId: s.staffId,
      effectiveFrom: "2027-04-22",
      monthlySalary: 30_000,
      payMode: "custom",
      cycleDays: 5,
      payDelayDays: 1,
    });
    const detail = (await admin.as.query(api.people.get, {
      staffId: s.staffId,
    }))!;
    const first = detail.schedule.paydays.find(
      (p) => p.cycleStartDate === "2027-04-22",
    )!;
    expect([first.cycleEndDate, first.dueDate, first.net]).toEqual([
      "2027-04-26",
      "2027-04-27",
      5_000,
    ]);
  });
});

describe("paying out the reserve with extra days, and a new reserve", () => {
  test("pays the Joining Reserve + extra days in one payment; the new reserve is held", async () => {
    const t = await setupTest("2027-05-05");
    const admin = await createAdmin(t);
    const s = await createStaffMember(t, admin);
    const get = async () =>
      (await admin.as.query(api.people.get, { staffId: s.staffId }))!;
    // Not inside the Joining Reserve.
    expect(
      await errorCode(
        admin.as.mutation(api.people.releaseReserve, {
          staffId: s.staffId,
          paidOn: "2027-05-05",
          mode: "upi",
          extraFrom: "2027-03-25",
          extraTo: "2027-04-02",
        }),
      ),
    ).toBe("INVALID_DATE");
    const { amount } = await admin.as.mutation(api.people.releaseReserve, {
      staffId: s.staffId,
      paidOn: "2027-05-05",
      mode: "upi",
      extraFrom: "2027-05-02",
      extraTo: "2027-05-04",
      newReserveFrom: "2027-05-06",
      newReserveTo: "2027-05-15",
    });
    // ₹10,000 Joining Reserve + 3 extra days at ₹1,000.
    expect(amount).toBe(13_000);
    const after = await get();
    expect(after.profile.reserveStatus).toBe("released");
    expect(after.schedule.heldReserve).toBe(10_000);
    expect(after.schedule.reservePayouts).toHaveLength(1);
    expect(after.schedule.reservePayouts[0]).toMatchObject({
      amount: 13_000,
      paid: 13_000,
      outstanding: 0,
      includesJoining: true,
    });
    // The 17 May payday (2–17 May) leaves out the 3 extra days and the 10 reserve days.
    const may17 = after.schedule.paydays.find(
      (p) => p.dueDate === "2027-05-17",
    )!;
    expect([may17.counts.reserved, may17.net]).toEqual([13, 2_813]);

    // A second new reserve can't overlap the first.
    expect(
      await errorCode(
        admin.as.mutation(api.people.releaseReserve, {
          staffId: s.staffId,
          paidOn: "2027-05-05",
          mode: "cash",
          newReserveFrom: "2027-05-15",
          newReserveTo: "2027-05-20",
        }),
      ),
    ).toBe("CONFLICT");

    // What the staff member sees: the new reserve held, the early payout, and every block of reserve days.
    const home = await s.as.query(api.staff.home, {});
    expect(home.reserve).toMatchObject({
      label: "Reserve kept for you (paid when you leave)",
      amount: 10_000,
      status: "held",
      paidOut: [{ paidOn: "2027-05-05", amount: 13_000 }],
    });
    const calendar = await s.as.query(api.staff.payCalendar, {});
    expect(
      calendar.reserve.blocks.map((b) => [b.from, b.to, b.status]),
    ).toEqual([
      ["2027-03-20", "2027-03-29", "released"],
      ["2027-05-02", "2027-05-04", "released"],
      ["2027-05-06", "2027-05-15", "held"],
    ]);
    const history = await s.as.query(api.staff.payments, {});
    const payout = history.paydays.find((r) => r.title === "Reserve paid out")!;
    expect([payout.date, payout.amount, payout.status]).toEqual([
      "2027-05-05",
      13_000,
      "paid",
    ]);

    // The dashboard counts the new reserve, not the Joining Reserve already paid out.
    expect(
      (await admin.as.query(api.dashboard.summary, {})).reservesHeld,
    ).toBe(10_000);

    // When they leave, only the new reserve is in the final settlement.
    await admin.as.mutation(api.people.setLastWorkingDay, {
      staffId: s.staffId,
      lastWorkingDay: "2027-05-20",
    });
    const leaving = await get();
    expect(leaving.schedule.settlement!.reserveAmount).toBe(10_000);
  });

  test("a held reserve period can be removed; its days go back to their payday", async () => {
    const t = await setupTest("2027-05-05");
    const admin = await createAdmin(t);
    const s = await createStaffMember(t, admin, {
      reserveStatus: "forfeited",
    }).catch(async () => createStaffMember(t, admin));
    const get = async () =>
      (await admin.as.query(api.people.get, { staffId: s.staffId }))!;
    await admin.as.mutation(api.people.releaseReserve, {
      staffId: s.staffId,
      paidOn: "2027-05-05",
      mode: "cash",
      newReserveFrom: "2027-05-06",
      newReserveTo: "2027-05-08",
    });
    const period = (await get()).schedule.reservePeriods.find(
      (p) => p.status === "held",
    )!;
    await admin.as.mutation(api.people.removeReservePeriod, {
      periodId: period.id as never,
    });
    const after = await get();
    expect(
      after.schedule.reservePeriods.filter((p) => p.status === "held"),
    ).toHaveLength(0);
    const may17 = after.schedule.paydays.find(
      (p) => p.dueDate === "2027-05-17",
    )!;
    expect(may17.counts.reserved).toBe(0);
  });
});
