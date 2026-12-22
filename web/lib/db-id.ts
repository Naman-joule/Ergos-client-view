/** A row id from a URL: a whole number the database's integer columns can hold (1 … 2,147,483,647).
 *  Larger numbers would make Postgres fail with "out of range" instead of the route answering 400. */
export const isDbId = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0 && n <= 2_147_483_647;
