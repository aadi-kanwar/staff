import { PiggyBank } from "lucide-react";
import Link from "next/link";
import type { Id } from "@convex/_generated/dataModel";
import { Card } from "@/components/ui/card";
import { Icon } from "@/components/ui/icon";
import { formatINR } from "@/lib/format";

/**
 * Money held for later, shown on its own (never due or overdue): Joining
 * Reserves from before the rolling reserve ("Add reserve to payout") and
 * money held back from paydays ("Add held back to payout").
 */
export function OldReserves({
  rows,
}: {
  rows: {
    staffId: Id<"staff">;
    name: string;
    amount: number;
    heldBack: number;
  }[];
}) {
  if (rows.length === 0) return null;
  const total = rows.reduce((a, r) => a + r.amount + r.heldBack, 0);
  return (
    <section aria-labelledby="old-reserves" className="flex flex-col gap-2">
      <h2 id="old-reserves" className="font-serif text-2xl tracking-tight">
        Reserves held · {formatINR(total)}
      </h2>
      <p className="text-sm text-foreground-secondary">
        Joining Reserves from before the rolling reserve, and money held back
        from paydays. Not due: when you pay that person, choose “Add reserve to
        payout” or “Add held back to payout”.
      </p>
      <Card>
        <ul className="divide-y divide-border">
          {rows.map((r) => (
            <li key={r.staffId}>
              <Link
                href={`/admin/staff/${r.staffId}?tab=paydays`}
                className="flex items-center gap-3 px-4 py-3 hover:bg-subtle"
              >
                <Icon icon={PiggyBank} className="text-foreground-secondary" />
                <span className="flex flex-1 flex-col">
                  <span className="font-medium">{r.name}</span>
                  <span className="text-sm text-foreground-secondary">
                    {[
                      r.amount > 0 ? `Reserve ${formatINR(r.amount)}` : null,
                      r.heldBack > 0
                        ? `Held back ${formatINR(r.heldBack)}`
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </span>
                <span className="tabular">
                  {formatINR(r.amount + r.heldBack)}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </Card>
    </section>
  );
}
