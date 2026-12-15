import { describe, expect, test } from "vitest";
import { api } from "../_generated/api";
import { joinIndexFromRealDate } from "../lib/companyCalendar";
import { computeSchedule, type EngineInput, type Terms } from "../lib/payroll";
import {
  createAdmin,
  createStaffMember,
  errorCode,
  setToday,
  setupTest,
} from "./harness.test-utils";

const at = (date: string) => joinIndexFromRealDate(date);

const monthly = (from: string, salary = 30_000): Terms => ({
  effectiveFromIndex: at(from),
  monthlySalary: salary,
  payMode: "monthly_10th",
});

/** The March payday's key (where the old reserve is added in these tests). */
const MARCH = `s1:${joinIndexFromRealDate("2027-04-10")}`;
/** The February payday's key (paid 10 Mar). */
const FEB = `s1:${joinIndexFromRealDate("2027-03-10")}`;

function input(
  overrides: Partial<EngineInput> & { joinDate: string },
): EngineInput {
  return {
    reserveFoldKey: MARCH,
    staffId: "s1",
    terms: [monthly(overrides.joinDate)],
    attendance: {},
    adjustments: [],
    payments: [],
    today: "2027-03-15",
    reserveStatus: "held",
    rollingFrom: "2027-03-01",
    ...overrides,
  };
}

describe("rolling reserve (engine)", () => {
  test("the old reserve stays held (not due) until added to a payout", () => {
    const held = computeSchedule(
      input({ joinDate: "2027-01-01", reserveFoldKey: null }),
    );
    expect(held.oldReserveHeld).toBe(10_000);
    expect(held.heldReserve).toBe(10_000);
    expect(held.rolling).toBeNull();
    expect(held.paydays.every((p) => p.reserveIncluded === 0)).toBe(true);
    const key = held.paydays.find(
      (p) => p.cycleStartDate === "2027-03-01",
    )!.key;
    const s = computeSchedule(
      input({ joinDate: "2027-01-01", reserveFoldKey: key }),
    );
    const march = s.paydays.find((p) => p.cycleStartDate === "2027-03-01")!;
    expect(march.dueDate).toBe("2027-04-10");
    expect(Math.round(march.reserveIncluded)).toBe(10_000);
    expect(march.net).toBe(40_000);
    expect(s.reserve.foldedInto).toBe(march.key);
    expect([s.heldReserve, s.oldReserveHeld]).toEqual([0, 0]);
    // Straight away, the next reserve is 1–10 April (the month after the
    // payout's period), still to come.
    expect(s.rolling).toMatchObject({
      startDate: "2027-04-01",
      upcoming: true,
      dueDate: "2027-05-10",
    });
    // Other months are unchanged.
    const feb = s.paydays.find((p) => p.cycleStartDate === "2027-02-01")!;
    expect([feb.reserveIncluded, feb.net]).toEqual([0, 30_000]);
  });

  test("the reserve is days 1–10 of the month, from its 10th to the next 10th", () => {
    const base = { joinDate: "2027-01-01", reserveFoldKey: FEB };
    const mid = computeSchedule(input(base));
    expect(mid.rolling).toMatchObject({
      startDate: "2027-03-01",
      endDate: "2027-03-10",
      amount: 10_000,
      dueDate: "2027-04-10",
    });
    const before10th = computeSchedule(input({ ...base, today: "2027-04-09" }));
    expect(before10th.rolling?.startDate).toBe("2027-03-01");
    const on10th = computeSchedule(input({ ...base, today: "2027-04-10" }));
    expect(on10th.rolling?.startDate).toBe("2027-04-01");
    // Before the move's first 10th: the month before it isn't a reserve;
    // it's the move's month, being worked.
    const early = computeSchedule(input({ ...base, today: "2027-03-05" }));
    expect(early.rolling).toMatchObject({
      startDate: "2027-03-01",
      upcoming: false,
    });
  });

  test("absent days lower the reserve", () => {
    const s = computeSchedule(
      input({
        joinDate: "2027-01-01",
        reserveFoldKey: FEB,
        attendance: { "2027-03-02": "absent", "2027-03-03": "half_day" },
      }),
    );
    expect(s.rolling?.amount).toBe(8_500);
  });

  test("people joining under it have no Joining Reserve; their first reserve is the next month", () => {
    const joined = computeSchedule(
      input({ joinDate: "2027-03-15", today: "2027-03-20" }),
    );
    expect(joined.reserve.exists).toBe(false);
    expect(joined.heldReserve).toBe(0);
    expect(joined.rolling).toMatchObject({
      startDate: "2027-04-01",
      upcoming: true,
    });
    const first = joined.paydays[0];
    expect([first.cycleStartDate, first.dueDate, first.net]).toEqual([
      "2027-03-15",
      "2027-04-10",
      16_000,
    ]);
    const nextMonth = computeSchedule(
      input({ joinDate: "2027-03-15", today: "2027-04-12" }),
    );
    expect(nextMonth.rolling?.startDate).toBe("2027-04-01");
  });

  test("a leaver's pay goes on hold until released", () => {
    const base = input({
      joinDate: "2027-01-01",
      today: "2027-04-07",
      lastWorkingDay: "2027-04-05",
    });
    const held = computeSchedule(base);
    const march = held.paydays.find((p) => p.cycleStartDate === "2027-03-01")!;
    const final = held.paydays.find((p) => p.isFinal)!;
    expect([march.status, final.status]).toEqual(["on_hold", "on_hold"]);
    // Only pay due before they left is owed (January and February here).
    expect(held.pending).toBe(20_000 + 30_000);
    expect(held.onHold).toBe(march.net + final.net);
    expect(held.rolling).toBeNull();

    const released = computeSchedule({
      ...base,
      overrides: [{ paydayKey: march.key, release: true }],
    });
    const m2 = released.paydays.find((p) => p.key === march.key)!;
    expect(m2.status).toBe("due");
    expect(released.pending).toBe(held.pending + m2.net);
    // Paying less (a fixed amount) is a decision too.
    const less = computeSchedule({
      ...base,
      overrides: [
        { paydayKey: final.key, amount: 0, note: "Left without notice" },
      ],
    });
    expect(less.paydays.find((p) => p.key === final.key)!.status).not.toBe(
      "on_hold",
    );
  });

  test("without the rolling reserve nothing changes", () => {
    const s = computeSchedule(
      input({ joinDate: "2027-01-01", rollingFrom: null }),
    );
    expect(s.rolling).toBeNull();
    expect(s.heldReserve).toBe(10_000);
    expect(s.paydays.every((p) => p.reserveIncluded === 0)).toBe(true);
  });
});

describe("moving everyone to the rolling reserve", () => {
  test("staff move to monthly pay from that month; new staff must be monthly", async () => {
    const t = await setupTest("2027-03-20");
    const admin = await createAdmin(t);
    const s = await createStaffMember(t, admin, {
      joinDate: "2027-01-01",
      payMode: "half_16day",
    });
    expect(
      await errorCode(
        admin.as.mutation(api.rollingReserve.start, { from: "2027-03-15" }),
      ),
    ).toBe("INVALID_DATE");
    const result = await admin.as.mutation(api.rollingReserve.start, {
      from: "2027-03-01",
    });
    expect(result.moved).toBe(1);

    const view = (await admin.as.query(api.people.get, {
      staffId: s.staffId,
    }))!;
    expect(view.schedule.rollingFrom).toBe("2027-03-01");
    expect(view.current.payMode).toBe("monthly_10th");
    // 16-day paydays of March already passed stay (paid to 14 Mar); the rest
    // of March (15–30, 16 days) is paid on 10 Apr.
    const march = view.schedule.paydays.find(
      (p) => p.dueDate === "2027-04-10",
    )!;
    expect([march.cycleStartDate, march.cycleEndDate, march.net]).toEqual([
      "2027-03-15",
      "2027-03-30",
      16_000,
    ]);
    expect(
      view.schedule.paydays.find((p) => p.dueDate === "2027-03-14")
        ?.cycleStartDate,
    ).toBe("2027-03-01");
    // The old Joining Reserve stays held, on its own, until added to a payout.
    expect(march.reserveIncluded).toBe(0);
    expect(march.reserveToAdd).toBe(10_000);
    expect(view.schedule.oldReserveHeld).toBe(10_000);
    expect(view.schedule.rolling).toBeNull();
    await admin.as.mutation(api.paydays.addReserve, {
      staffId: s.staffId,
      paydayKey: march.key,
      add: true,
    });
    const added = (await admin.as.query(api.people.get, {
      staffId: s.staffId,
    }))!;
    const march2 = added.schedule.paydays.find((p) => p.key === march.key)!;
    expect([march2.reserveIncluded, march2.reserveAdded]).toEqual([
      10_000,
      true,
    ]);
    expect(added.schedule.heldReserve).toBe(0);
    // Straight away the next reserve is 1–10 April (1–14 March was paid on
    // the 16-day cycle; the rest of March is on this payout).
    expect(added.schedule.rolling).toMatchObject({
      startDate: "2027-04-01",
      upcoming: true,
    });
    setToday("2027-04-12");
    expect(
      (await admin.as.query(api.people.get, { staffId: s.staffId }))!.schedule
        .rolling?.startDate,
    ).toBe("2027-04-01");
    setToday("2027-03-20");
    // It can be taken off again.
    await admin.as.mutation(api.paydays.addReserve, {
      staffId: s.staffId,
      paydayKey: march.key,
      add: false,
    });
    expect(
      (await admin.as.query(api.people.get, { staffId: s.staffId }))!.schedule
        .oldReserveHeld,
    ).toBe(10_000);

    // Another month can't be chosen now; the same one again is fine.
    expect(
      await errorCode(
        admin.as.mutation(api.rollingReserve.start, { from: "2027-04-01" }),
      ),
    ).toBe("CONFLICT");
    expect(
      (
        await admin.as.mutation(api.rollingReserve.start, {
          from: "2027-03-01",
        })
      ).moved,
    ).toBe(0);

    // Other pay modes are refused from then on.
    expect(
      await errorCode(
        createStaffMember(t, admin, {
          joinDate: "2027-03-20",
          payMode: "half_16day",
        }),
      ),
    ).toBe("INVALID_INPUT");
    const fresh = await createStaffMember(t, admin, {
      joinDate: "2027-03-20",
      payMode: "monthly_10th",
    });
    const freshView = (await admin.as.query(api.people.get, {
      staffId: fresh.staffId,
    }))!;
    expect(freshView.schedule.reserve.exists).toBe(false);
    expect(freshView.schedule.paydays[0].cycleStartDate).toBe("2027-03-20");
    expect(
      await errorCode(
        admin.as.mutation(api.people.reviseTerms, {
          staffId: s.staffId,
          effectiveFrom: "2027-04-01",
          monthlySalary: 30_000,
          payMode: "half_16day",
        }),
      ),
    ).toBe("INVALID_INPUT");
  });

  test("a leaver's pay is on hold until the admin releases it", async () => {
    const t = await setupTest("2027-03-20");
    const admin = await createAdmin(t);
    const s = await createStaffMember(t, admin, {
      joinDate: "2027-01-01",
      payMode: "monthly_10th",
    });
    await admin.as.mutation(api.rollingReserve.start, { from: "2027-03-01" });
    await admin.as.mutation(api.people.setLastWorkingDay, {
      staffId: s.staffId,
      lastWorkingDay: "2027-04-05",
    });
    setToday("2027-04-07");
    const view = (await admin.as.query(api.people.get, {
      staffId: s.staffId,
    }))!;
    const held = view.schedule.paydays.filter((p) => p.status === "on_hold");
    expect(held.length).toBe(2);
    const before = view.schedule.pending;
    await admin.as.mutation(api.paydays.decideHold, {
      staffId: s.staffId,
      paydayKey: held[0].key,
      release: true,
    });
    const after = (await admin.as.query(api.people.get, {
      staffId: s.staffId,
    }))!;
    expect(after.schedule.pending).toBe(before + held[0].net);
    const summary = await admin.as.query(api.dashboard.summary, {});
    expect(summary.onHold.map((r) => r.amount)).toEqual([held[1].net]);
    // Staff see it as on hold, not as owed.
    const home = await s.as.query(api.staff.home, {});
    expect([home.pending, home.onHold]).toEqual([
      before + held[0].net,
      held[1].net,
    ]);
  });

  test("undo puts everyone's pay back as it was; money moves back with it", async () => {
    const t = await setupTest("2027-03-20");
    const admin = await createAdmin(t);
    const s = await createStaffMember(t, admin, {
      joinDate: "2027-01-01",
      payMode: "half_16day",
    });
    const get = async (id = s.staffId) =>
      (await admin.as.query(api.people.get, { staffId: id }))!;
    const before = await get();
    await admin.as.mutation(api.rollingReserve.start, { from: "2027-03-01" });
    // Changes made while it was on: a payment, a raise, a new joiner.
    const march = (await get()).schedule.paydays.find(
      (p) => p.dueDate === "2027-04-10",
    )!;
    await admin.as.mutation(api.payments.record, {
      staffId: s.staffId,
      paydayKey: march.key,
      amount: 5_000,
      paidOn: "2027-03-20",
      mode: "upi",
    });
    await admin.as.mutation(api.people.reviseTerms, {
      staffId: s.staffId,
      effectiveFrom: "2027-05-01",
      monthlySalary: 36_000,
      payMode: "monthly_10th",
    });
    const fresh = await createStaffMember(t, admin, {
      joinDate: "2027-03-20",
      payMode: "monthly_10th",
    });
    expect(
      (await admin.as.query(api.rollingReserve.status, {})).onRolling,
    ).toBe(2);

    await admin.as.mutation(api.rollingReserve.undo, {});

    const status = await admin.as.query(api.rollingReserve.status, {});
    expect([status.from, status.onRolling]).toEqual([null, 0]);
    const after = await get();
    expect(after.schedule.rollingFrom).toBeNull();
    // The old rows are back; the raise stays, on the old pay mode.
    expect(
      after.terms.map((r) => [r.effectiveFromDate, r.monthlySalary, r.payMode]),
    ).toEqual([
      ...before.terms.map((r) => [
        r.effectiveFromDate,
        r.monthlySalary,
        r.payMode,
      ]),
      ["2027-05-01", 36_000, "half_16day"],
    ]);
    // The payment now sits on a payday that exists.
    const paidOn = after.schedule.paydays.filter((p) => p.paid > 0);
    expect(paidOn.map((p) => p.paid)).toEqual([5_000]);
    expect(after.schedule.reserve.status).toBe("held");
    // The joiner gets a Joining Reserve again.
    expect((await get(fresh.staffId)).schedule.reserve.exists).toBe(true);
    // It can be started again.
    expect(
      (
        await admin.as.mutation(api.rollingReserve.start, {
          from: "2027-03-01",
        })
      ).moved,
    ).toBe(2);
  });

  test("undo is refused, naming the person, if a payday would be overpaid", async () => {
    const t = await setupTest("2027-03-20");
    const admin = await createAdmin(t);
    const s = await createStaffMember(t, admin, {
      name: "Asha",
      joinDate: "2027-01-01",
      payMode: "monthly_10th",
    });
    await admin.as.mutation(api.rollingReserve.start, { from: "2027-03-01" });
    const get = async () =>
      (await admin.as.query(api.people.get, { staffId: s.staffId }))!;
    const march = (await get()).schedule.paydays.find(
      (p) => p.dueDate === "2027-04-10",
    )!;
    await admin.as.mutation(api.paydays.addReserve, {
      staffId: s.staffId,
      paydayKey: march.key,
      add: true,
    });
    const withReserve = (await get()).schedule.paydays.find(
      (p) => p.key === march.key,
    )!;
    await admin.as.mutation(api.payments.record, {
      staffId: s.staffId,
      paydayKey: march.key,
      amount: withReserve.net,
      paidOn: "2027-03-20",
      mode: "upi",
    });
    let message = "";
    try {
      await admin.as.mutation(api.rollingReserve.undo, {});
    } catch (e) {
      message = (e as { data: { message: string } }).data.message;
    }
    expect(message).toMatch(/^Asha: .*already paid/);
    // Nothing changed.
    const status = await admin.as.query(api.rollingReserve.status, {});
    expect(status.from).toBe("2027-03-01");
    expect(
      (await get()).schedule.paydays.find((p) => p.key === march.key)!
        .reserveAdded,
    ).toBe(true);
  });

  test("a 16-day payday on the 25th stays; the 5 days left are paid on the 10th", async () => {
    const t = await setupTest("2027-02-27");
    const admin = await createAdmin(t);
    const s = await createStaffMember(t, admin, {
      joinDate: "2027-01-30",
      payMode: "half_16day",
    });
    await admin.as.mutation(api.rollingReserve.start, { from: "2027-02-01" });
    const view = (await admin.as.query(api.people.get, {
      staffId: s.staffId,
    }))!;
    const rows = view.schedule.paydays.map((p) => [
      p.cycleStartDate,
      p.cycleEndDate,
      p.dueDate,
      p.net,
    ]);
    expect(rows[0]).toEqual(["2027-02-10", "2027-02-25", "2027-02-25", 16_000]);
    // 26–30 Feb (company calendar) = 5 days, on 10 Mar; with the reserve added, 10 days more.
    expect(rows[1]).toEqual(["2027-02-26", "2027-03-01", "2027-03-10", 5_000]);
    expect(view.schedule.paydays[1].reserveToAdd).toBe(10_000);
  });
});

describe("holding back and holding pay", () => {
  async function setup() {
    const t = await setupTest("2027-04-12");
    const admin = await createAdmin(t);
    const s = await createStaffMember(t, admin, {
      joinDate: "2027-01-01",
      payMode: "monthly_10th",
    });
    const get = async () =>
      (await admin.as.query(api.people.get, { staffId: s.staffId }))!;
    const due = async (date: string) =>
      (await get()).schedule.paydays.find((p) => p.dueDate === date)!;
    return { t, admin, s, get, due };
  }

  test("held back money stays owed and is paid with a later payout", async () => {
    const { admin, s, get, due } = await setup();
    const apr = await due("2027-04-10");
    expect(
      await errorCode(
        admin.as.mutation(api.paydays.holdBack, {
          staffId: s.staffId,
          paydayKey: apr.key,
          amount: apr.outstanding + 1,
          note: "",
        }),
      ),
    ).toBe("INVALID_INPUT");
    await admin.as.mutation(api.paydays.holdBack, {
      staffId: s.staffId,
      paydayKey: apr.key,
      amount: 3_000,
      note: "Kept as reserve",
    });
    expect((await due("2027-04-10")).net).toBe(apr.net - 3_000);
    expect((await get()).schedule.heldBack).toBe(3_000);
    const payroll = await admin.as.query(api.paydays.range, {
      from: "2027-04-01",
      to: "2027-05-31",
    });
    expect(payroll.oldReserves.map((r) => r.heldBack)).toEqual([3_000]);

    const may = await due("2027-05-10");
    expect(may.heldBackToAdd).toBe(3_000);
    await admin.as.mutation(api.paydays.addHeldBack, {
      staffId: s.staffId,
      paydayKey: may.key,
      add: true,
    });
    expect((await due("2027-05-10")).net).toBe(may.net + 3_000);
    expect((await get()).schedule.heldBack).toBe(0);
    const row = (await get()).schedule.holdBacks[0];
    expect(row.paidWithDate).toBe("2027-05-10");
    expect(
      await errorCode(
        admin.as.mutation(api.paydays.removeHoldBack, {
          holdBackId: row.holdBackId,
        }),
      ),
    ).toBe("CONFLICT");
    // Taken off again, then removed: owed on April's payday again.
    await admin.as.mutation(api.paydays.addHeldBack, {
      staffId: s.staffId,
      paydayKey: may.key,
      add: false,
    });
    await admin.as.mutation(api.paydays.removeHoldBack, {
      holdBackId: row.holdBackId,
    });
    expect((await due("2027-04-10")).net).toBe(apr.net);
  });

  test("held back money is paid with the final settlement", async () => {
    const { admin, s, get, due } = await setup();
    const apr = await due("2027-04-10");
    await admin.as.mutation(api.paydays.holdBack, {
      staffId: s.staffId,
      paydayKey: apr.key,
      amount: 2_000,
      note: "",
    });
    await admin.as.mutation(api.people.setLastWorkingDay, {
      staffId: s.staffId,
      lastWorkingDay: "2027-04-20",
    });
    const settlement = (await get()).schedule.settlement!;
    expect(settlement.heldBack).toBe(2_000);
    expect(settlement.extrasNet).toBe(settlement.reserveAmount + 2_000);
  });

  test("hold pay: everything unpaid waits, and attendance can't be marked", async () => {
    const { admin, s, get } = await setup();
    const before = (await get()).schedule.pending;
    expect(before).toBeGreaterThan(0);
    await admin.as.mutation(api.paydays.setPayHold, {
      staffId: s.staffId,
      hold: true,
    });
    const held = await get();
    expect(held.profile.payHeldSince).toBe("2027-04-12");
    expect(held.schedule.pending).toBe(0);
    expect(held.schedule.onHold).toBeGreaterThanOrEqual(before);
    expect(
      held.schedule.paydays
        .filter((p) => p.outstanding > 0)
        .every((p) => p.status === "on_hold"),
    ).toBe(true);
    expect(
      await errorCode(
        admin.as.mutation(api.attendance.setOne, {
          staffId: s.staffId,
          date: "2027-04-11",
          status: "absent",
        }),
      ),
    ).toBe("CONFLICT");
    const day = await admin.as.query(api.attendance.day, {
      date: "2027-04-11",
    });
    expect(day.rows.length).toBe(0);
    // One payday can still be released.
    const first = held.schedule.paydays.find((p) => p.status === "on_hold")!;
    await admin.as.mutation(api.paydays.decideHold, {
      staffId: s.staffId,
      paydayKey: first.key,
      release: true,
    });
    expect((await get()).schedule.pending).toBe(first.outstanding);
    // Off again: back to normal.
    await admin.as.mutation(api.paydays.setPayHold, {
      staffId: s.staffId,
      hold: false,
    });
    expect((await get()).schedule.pending).toBe(before);
    await admin.as.mutation(api.attendance.setOne, {
      staffId: s.staffId,
      date: "2027-04-11",
      status: "absent",
    });
  });

  test("a payday with a fixed amount can't take the reserve or a hold back", async () => {
    const { admin, s, due } = await setup();
    await admin.as.mutation(api.rollingReserve.start, { from: "2027-04-01" });
    const may = await due("2027-05-10");
    await admin.as.mutation(api.paydays.change, {
      staffId: s.staffId,
      paydayKey: may.key,
      dueDate: null,
      amount: 15_000,
      note: "Agreed",
    });
    for (const call of [
      admin.as.mutation(api.paydays.addReserve, {
        staffId: s.staffId,
        paydayKey: may.key,
        add: true,
      }),
      admin.as.mutation(api.paydays.holdBack, {
        staffId: s.staffId,
        paydayKey: may.key,
        amount: 1_000,
        note: "",
      }),
    ])
      expect(await errorCode(call)).toBe("CONFLICT");
    // And a payday with money held back from it can't get a fixed amount.
    const jun = await due("2027-06-10");
    await admin.as.mutation(api.paydays.holdBack, {
      staffId: s.staffId,
      paydayKey: jun.key,
      amount: 1_000,
      note: "",
    });
    expect(
      await errorCode(
        admin.as.mutation(api.paydays.change, {
          staffId: s.staffId,
          paydayKey: jun.key,
          dueDate: null,
          amount: 20_000,
        }),
      ),
    ).toBe("CONFLICT");
  });

  test("every unpaid payday offers the reserve: added, moved, or why not", async () => {
    const { t, admin, s, get, due } = await setup();
    await admin.as.mutation(api.rollingReserve.start, { from: "2027-04-01" });
    const apr = await due("2027-04-10");
    const may = await due("2027-05-10");
    expect([apr.reserveToAdd, may.reserveToAdd]).toEqual([10_000, 10_000]);
    await admin.as.mutation(api.paydays.addReserve, {
      staffId: s.staffId,
      paydayKey: apr.key,
      add: true,
    });
    // The next reserve (1–10 April, after March's payout) starts straight away.
    expect((await get()).schedule.rolling?.startDate).toBe("2027-04-01");
    // May's payday can take it instead: it moves.
    const may2 = await due("2027-05-10");
    expect([may2.reserveToAdd, may2.reserveMovesFrom]).toEqual([
      10_000,
      "2027-04-10",
    ]);
    await admin.as.mutation(api.paydays.addReserve, {
      staffId: s.staffId,
      paydayKey: may.key,
      add: true,
    });
    expect([
      (await due("2027-04-10")).net,
      (await due("2027-05-10")).net,
    ]).toEqual([apr.net, may.net + 10_000]);
    expect((await get()).schedule.rolling).toMatchObject({
      startDate: "2027-05-01",
      upcoming: true,
    });
    // Once paid there, it can't move back; the other paydays say why.
    await admin.as.mutation(api.payments.record, {
      staffId: s.staffId,
      paydayKey: may.key,
      amount: may.net + 10_000,
      paidOn: "2027-04-12",
      mode: "upi",
    });
    expect((await due("2027-06-10")).reserveNote).toMatch(
      /paid with the payday of 10 May/,
    );
    // Someone with no Joining Reserve held is told so, with their reserve.
    const released = await createStaffMember(t, admin, {
      joinDate: "2027-01-01",
      payMode: "monthly_10th",
      reserveStatus: "released",
    });
    await admin.as.mutation(api.rollingReserve.start, { from: "2027-04-01" });
    const view = (await admin.as.query(api.people.get, {
      staffId: released.staffId,
    }))!;
    const row = view.schedule.paydays.find((p) => p.dueDate === "2027-05-10")!;
    expect(row.reserveToAdd).toBe(0);
    expect(row.reserveNote).toMatch(
      /No Joining Reserve is held.*1 Apr – 10 Apr/,
    );
  });
});
