"use client";

import { api } from "@convex/_generated/api";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { useQuery } from "@/lib/convex";

export type PayModeValue = "monthly_10th" | "half_16day" | "custom";

/** A pay mode with a custom cycle's numbers (as typed, so a field can be empty). */
export type PayModeState = {
  payMode: PayModeValue | "";
  cycleDays: string;
  payDelayDays: string;
};

export function payModeState(terms?: {
  payMode: PayModeValue;
  cycleDays?: number | null;
  payDelayDays?: number | null;
}): PayModeState {
  return {
    payMode: terms?.payMode ?? "",
    cycleDays: terms?.cycleDays != null ? String(terms.cycleDays) : "15",
    payDelayDays:
      terms?.payDelayDays != null ? String(terms.payDelayDays) : "0",
  };
}

/** The mutation arguments for a pay mode (custom-cycle numbers only for a custom cycle). */
export function payModeArgs(state: PayModeState & { payMode: PayModeValue }) {
  return state.payMode === "custom"
    ? {
        payMode: state.payMode,
        cycleDays: Number(state.cycleDays),
        payDelayDays: Number(state.payDelayDays || 0),
      }
    : { payMode: state.payMode };
}

/**
 * Pay mode select. Choosing "Custom cycle" shows the cycle length (days) and
 * how many days after the cycle ends it is paid.
 */
export function PayModeFields({
  idPrefix,
  value,
  onChange,
  error,
  hint,
  placeholder,
}: {
  idPrefix: string;
  value: PayModeState;
  onChange: (next: PayModeState) => void;
  error?: string;
  hint?: string;
  /** Shown as the first, empty option (for forms where nothing is chosen yet). */
  placeholder?: string;
}) {
  const payModes = useQuery(api.people.payModes, {});
  return (
    <>
      <Field id={`${idPrefix}-mode`} label="Pay mode" hint={hint} error={error}>
        {(p) => (
          <NativeSelect
            {...p}
            value={value.payMode}
            onChange={(e) =>
              onChange({ ...value, payMode: e.target.value as PayModeValue })
            }
          >
            {placeholder !== undefined ? (
              <option value="">{placeholder}</option>
            ) : null}
            {payModes?.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </NativeSelect>
        )}
      </Field>
      {value.payMode === "custom" ? (
        <>
          <Field
            id={`${idPrefix}-cycle`}
            label="Cycle length (days)"
            hint="1 to 90. Each day is paid at monthly salary ÷ 30."
          >
            {(p) => (
              <Input
                {...p}
                type="number"
                inputMode="numeric"
                min={1}
                max={90}
                value={value.cycleDays}
                onChange={(e) =>
                  onChange({ ...value, cycleDays: e.target.value })
                }
              />
            )}
          </Field>
          <Field
            id={`${idPrefix}-delay`}
            label="Paid how many days after the cycle ends"
            hint="0 = on the cycle's last day (up to 30)."
          >
            {(p) => (
              <Input
                {...p}
                type="number"
                inputMode="numeric"
                min={0}
                max={30}
                value={value.payDelayDays}
                onChange={(e) =>
                  onChange({ ...value, payDelayDays: e.target.value })
                }
              />
            )}
          </Field>
        </>
      ) : null}
    </>
  );
}
