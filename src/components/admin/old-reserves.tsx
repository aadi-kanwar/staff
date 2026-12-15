import { PiggyBank } from "lucide-react";
import Link from "next/link";
import type { Id } from "@convex/_generated/dataModel";
import { Card } from "@/components/ui/card";
import { Icon } from "@/components/ui/icon";
import { formatINR } from "@/lib/format";

/**
 * Rolling reserve: Joining Reserves still held from before the move. Shown
 * on their own, never as due or overdue; each is cleared by "Add reserve to
 * payout" when paying that person.
 */
export function OldReserves({
  rows,
}: {
  rows: { staffId: Id<"staff">; name: string; amount: number }[];
}) {
  if (rows.length === 0) return null;
  const total = rows.reduce((a, r) => a + r.amount, 0);
  return (
    <section aria-labelledby="old-reserves" className="flex flex-col gap-2">
      <h2 id="old-reserves" className="font-serif text-2xl tracking-tight">
        Reserves held · {formatINR(total)}
      </h2>
      <p className="text-sm text-foreground-secondary">
        Joining Reserves from before the rolling reserve. Not due: when you pay
        one of them, choose “Add reserve to payout” to clear it.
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
                <span className="flex-1 font-medium">{r.name}</span>
                <span className="tabular">{formatINR(r.amount)}</span>
              </Link>
            </li>
          ))}
        </ul>
      </Card>
    </section>
  );
}
