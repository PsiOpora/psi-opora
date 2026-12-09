import { describe, expect, mock, test } from "bun:test";
import type { Database } from "../client.types";
import type {
	getBitrixCrmLink,
	listBitrixCrmLinksByContactIds,
} from "./bitrix-crm-links";
import type { listBotMessages } from "./bot-messages";
import { resolveTelegramPersonalDialogUserId } from "./telegram-personal-dialog";

type CrmLink = NonNullable<Awaited<ReturnType<typeof getBitrixCrmLink>>>;
type Message = Awaited<ReturnType<typeof listBotMessages>>[number];

const db = {} as Database;

function crmLink(userId: string, contactId = "42"): CrmLink {
	return {
		id: `telegram-personal:${userId}`,
		messenger: "telegram-personal",
		userId,
		portalKey: "portal.test",
		contactId,
		dealId: null,
		updatedAt: new Date(),
	};
}

function message(externalChatId: string | null): Message {
	return {
		externalChatId,
		createdAt: new Date(),
	} as Message;
}

function makeQueries(rows: Message[]) {
	return {
		getCrmLink: mock(async () =>
			crmLink("123456789"),
		) as unknown as typeof getBitrixCrmLink,
		listCrmLinksByContactIds: mock(async () => [
			crmLink("123456789"),
			crmLink("79001234567"),
		]) as unknown as typeof listBitrixCrmLinksByContactIds,
		listMessages: mock<typeof listBotMessages>(
			async (
				_db,
				_messenger,
				_userId,
				limit,
				_connectorId,
				withExternalChatId,
			) =>
				(withExternalChatId
					? rows.filter((row) => row.externalChatId)
					: rows
				).slice(0, limit),
		),
	};
}

describe("resolveTelegramPersonalDialogUserId", () => {
	test("продолжает старый диалог, если его внешний Telegram ID совпадает с canonical", async () => {
		const result = await resolveTelegramPersonalDialogUserId(
			db,
			"123456789",
			"connector-1",
			makeQueries([message("123456789")]),
		);
		expect(result).toBe("79001234567");
	});

	test("новая запись без внешнего ID не отменяет подтверждение", async () => {
		const result = await resolveTelegramPersonalDialogUserId(
			db,
			"123456789",
			"connector-1",
			makeQueries([message(null), message("123456789")]),
		);
		expect(result).toBe("79001234567");
	});

	test("не склеивает старый диалог, если он принадлежит другому Telegram ID", async () => {
		const result = await resolveTelegramPersonalDialogUserId(
			db,
			"123456789",
			"connector-1",
			makeQueries([message(null), message("987654321"), message("123456789")]),
		);
		expect(result).toBe("123456789");
	});
});
