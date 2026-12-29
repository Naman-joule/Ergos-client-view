import 'server-only';
import { cookies } from 'next/headers';

/** Cookie with the last client and plant viewed ('client:plant', or 'client:all' for the group), set by middleware.ts. */
export const SCOPE_COOKIE = 'ecv_scope';

/** The client and plant the user last looked at, so pages opened from the menu stay on it. */
export async function rememberedScope(): Promise<{ client?: string; plant?: string }> {
  const v = (await cookies()).get(SCOPE_COOKIE)?.value ?? '';
  const m = /^(\d+):(\d+|all)$/.exec(v);
  return m ? { client: m[1], plant: m[2] } : {};
}

/** Cookie with the bill month last picked on Overview, Savings, Billing or Energy ('YYYY-MM'), set by middleware.ts. */
export const MONTH_COOKIE = 'ecv_month';

/** The month the user last picked (YYYY-MM), so the other month pages open on it too; undefined if none. */
export async function rememberedMonth(): Promise<string | undefined> {
  const v = (await cookies()).get(MONTH_COOKIE)?.value ?? '';
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(v) ? v : undefined;
}
