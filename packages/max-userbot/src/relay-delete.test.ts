import { describe, expect, test } from "bun:test";
import type { MaxProtocolClient } from "./protocol/client";
import { OPCODE } from "./protocol/opcodes";
import { deleteUserbotMessage, deleteUserbotMessages } from "./relay";

function captureClient() {
	const requests: Array<{
		opcode: number;
		payload: Record<string, unknown>;
	}> = [];
	const client = {
		request: async (opcode: number, payload: Record<string, unknown>) => {
			requests.push({ opcode, payload });
			return {};
		},
	} as unknown as MaxProtocolClient;
	return { client, requests };
}

describe("deleteUserbotMessage", () => {
	test("передаёт externalId числовым ID, а не строкой", async () => {
		const { client, requests } = captureClient();

		await deleteUserbotMessage(client, "9000000000004", "117806853762062226");

		expect(requests).toEqual([
			{
				opcode: OPCODE.MSG_DELETE,
				payload: {
					chatId: 9_000_000_000_004,
					messageIds: [117_806_853_762_062_226n],
					forMe: false,
				},
			},
		]);
	});

	test("принимает максимальный uint64", async () => {
		const { client, requests } = captureClient();

		await deleteUserbotMessage(client, "9000000000004", "18446744073709551615");

		expect(requests[0]?.payload.messageIds).toEqual([
			18_446_744_073_709_551_615n,
		]);
	});

	test("отклоняет ID больше uint64 до запроса", async () => {
		const { client, requests } = captureClient();

		await expect(
			deleteUserbotMessage(client, "9000000000004", "18446744073709551616"),
		).rejects.toThrow("Некорректный messageId MAX");
		expect(requests).toEqual([]);
	});
});

describe("deleteUserbotMessages", () => {
	test("не округляет messageIds больше Number.MAX_SAFE_INTEGER", async () => {
		const { client, requests } = captureClient();

		await deleteUserbotMessages(client, "9000000000004", [
			"117806853762062226",
		]);

		expect(requests[0]?.payload.messageIds).toEqual([117_806_853_762_062_226n]);
	});

	test("отбрасывает ID больше uint64 до формирования запроса", async () => {
		const { client, requests } = captureClient();

		const result = await deleteUserbotMessages(client, "9000000000004", [
			"117806853762062226",
			"18446744073709551616",
		]);

		expect(result).toBe(true);
		expect(requests[0]?.payload.messageIds).toEqual([117_806_853_762_062_226n]);
	});
});
