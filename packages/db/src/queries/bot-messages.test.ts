import { describe, expect, mock, test } from "bun:test";
import type { Database } from "../client.types";
import {
	hasBotMessageWithMediaS3Key,
	listAllBotMessages,
} from "./bot-messages";

describe("hasBotMessageWithMediaS3Key", () => {
	test.each([
		[[{ id: "message-1" }], true],
		[[], false],
	] as const)("проверяет ссылку на объект: %s", async (rows, expected) => {
		const limit = mock(() => Promise.resolve(rows));
		const where = mock(() => ({ limit }));
		const from = mock(() => ({ where }));
		const select = mock(() => ({ from }));
		const database = { select } as unknown as Database;

		await expect(
			hasBotMessageWithMediaS3Key(database, "bot/guide/test.pdf"),
		).resolves.toBe(expected);
		expect(where).toHaveBeenCalledTimes(1);
		expect(limit).toHaveBeenCalledTimes(1);
	});
});

describe("listAllBotMessages", () => {
	test("возвращает всю историю без применения limit", async () => {
		const rows = [{ id: "newest" }, { id: "oldest" }];
		const orderBy = mock(() => Promise.resolve(rows));
		const where = mock(() => ({ orderBy }));
		const from = mock(() => ({ where }));
		const select = mock(() => ({ from }));
		const database = { select } as unknown as Database;

		const result = await listAllBotMessages(database, "telegram", "123");

		expect(result).toEqual(rows);
		expect(select).toHaveBeenCalledTimes(1);
		expect(from).toHaveBeenCalledTimes(1);
		expect(where).toHaveBeenCalledTimes(1);
		expect(orderBy).toHaveBeenCalledTimes(1);
	});
});
