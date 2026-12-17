import { expect, test } from "bun:test";

// client.mjs требует POSTGRES_URL уже при импорте queries/index. Реальное
// соединение тест не открывает — нужен только список runtime-экспортов.
process.env.POSTGRES_URL ||= "postgres://localhost:1/postgres";

const queries = await import("@psi-opora/db/queries");
const { dbQueryMocks } = await import("./db-queries-mock");

test("dbQueryMocks покрывает все runtime-экспорты @psi-opora/db/queries", () => {
	const missing = Object.keys(queries).filter((key) => !(key in dbQueryMocks));
	expect(missing).toEqual([]);
});
