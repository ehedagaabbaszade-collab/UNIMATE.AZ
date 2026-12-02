import { EXPENSE_CATEGORIES, INCOME_CATEGORIES, loadBudgetWithImport, saveBudget } from "@unimate/core";
import { z } from "zod";
import { localImport, useRemoteValue } from "../../lib/remote-value";
import { useUser } from "../../state/session";

const base = { id: z.string(), amount: z.number().int().positive().max(1_000_000_000), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), note: z.string().max(80).optional() };
const entrySchema = z.discriminatedUnion("kind", [
  z.object({ ...base, kind: z.literal("expense"), category: z.enum(EXPENSE_CATEGORIES) }),
  z.object({ ...base, kind: z.literal("income"), category: z.enum(INCOME_CATEGORIES) }),
]);
const storeSchema = z.object({ entries: z.array(entrySchema).max(5000), monthlyLimit: z.number().int().positive().nullable() });
type Store = z.infer<typeof storeSchema>;
const EMPTY: Store = { entries: [], monthlyLimit: null };

/** Budget (transactions + monthly limit) stored per account on the server; the device-local copy from before sync is imported once. */
export function useBudgetStore() {
  const { user, supabase: sb } = useUser();
  const local = localImport(`um.budget.${user.id}`, storeSchema);
  return useRemoteValue({
    id: user.id,
    schema: storeSchema,
    initial: EMPTY,
    load: () => loadBudgetWithImport(sb, user.id, local),
    save: (prev, next) => saveBudget(sb, user.id, prev, next),
  });
}
