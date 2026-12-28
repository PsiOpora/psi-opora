import {
	afterEach,
	beforeEach,
	describe,
	expect,
	mock,
	spyOn,
	test,
} from "bun:test";
import type { BitrixApi } from "@psi-opora/bitrix-client";
import * as bitrixClient from "@psi-opora/bitrix-client";
import * as queries from "@psi-opora/db/queries";
import { loadHistory, resolveContact, resolveWidgetContact } from "./helpers";

const memberId = "member-test";
const contactId = "1001";
const phone = "79000000000";
const canonicalTelegramUserId = "123456789";
const connectorId = "psiopora_tg_personal";

const api = {
	call: async (method: string) => {
		switch (method) {
			case "crm.deal.get":
				return { CONTACT_ID: contactId };
			case "crm.contact.get":
				return {
					NAME: "Тест",
					PHONE: [{ VALUE: "+7 900 000-00-00" }],
					IM: [],
				};
			case "crm.contact.fields":
				return {};
			default:
				throw new Error(`Unexpected CRM call: ${method}`);
		}
	},
} as unknown as BitrixApi;

beforeEach(() => {
	spyOn(bitrixClient, "resolveBitrixPortalKey").mockResolvedValue(
		"portal.test",
	);
	spyOn(queries, "listTelegramPersonalAccounts").mockResolvedValue([
		{
			id: "account-id",
			memberId,
			openLineId: "6",
			connectorId,
			phone: "+7 900 111-11-11",
			apiId: "12345",
			apiHashEncrypted: "encrypted-test",
			sessionEncrypted: "encrypted-test",
			status: "connected",
			lastError: null,
			createdAt: new Date(),
			updatedAt: new Date(),
		},
	]);
	spyOn(queries, "listWhatsappPersonalAccounts").mockResolvedValue([]);
	spyOn(queries, "listMaxPersonalAccounts").mockResolvedValue([]);
	spyOn(queries, "listBitrixCrmLinksByContactIds").mockResolvedValue([
		{
			id: "link-phone",
			messenger: "telegram-personal",
			userId: phone,
			portalKey: "portal.test",
			contactId,
			dealId: null,
			updatedAt: new Date(),
		},
		{
			id: "link-canonical",
			messenger: "telegram-personal",
			userId: canonicalTelegramUserId,
			portalKey: "portal.test",
			contactId,
			dealId: null,
			updatedAt: new Date(),
		},
	]);
});

afterEach(() => mock.restore());

describe("resolveContact telegram-personal history aliases", () => {
	test("добавляет канонический Telegram ID из CRM-связей в историю канала по телефону", async () => {
		const result = await resolveContact(api, "deal", "2001", memberId);
		const channel = result.contact?.channels.find(
			(item) => item.messenger === "telegram-personal",
		);

		expect(channel).toMatchObject({
			userId: phone,
			personalTargetKind: "phone",
			connectorId,
		});
		expect(channel?.historyUserIds).toEqual([canonicalTelegramUserId]);
	});

	test("добавляет bot-канал MAX из CRM-связей, если IM контакта пустое", async () => {
		spyOn(queries, "listBitrixCrmLinksByContactIds").mockResolvedValue([
			{
				id: "link-max-bot",
				messenger: "max",
				userId: "18946171",
				portalKey: "portal.test",
				contactId,
				dealId: null,
				updatedAt: new Date(),
			},
		]);

		const result = await resolveContact(api, "deal", "2001", memberId);

		expect(
			result.contact?.channels.find((item) => item.messenger === "max"),
		).toMatchObject({
			userId: "18946171",
			fromCrmLink: true,
			label: "MAX",
		});
	});

	test("loadHistory читает и телефонный, и канонический ключ диалога", async () => {
		const result = await resolveContact(api, "deal", "2001", memberId);
		const channel = result.contact?.channels.find(
			(item) => item.messenger === "telegram-personal",
		);
		if (!channel) throw new Error("telegram-personal channel not resolved");

		const listMessages = spyOn(queries, "listBotMessages").mockResolvedValue(
			[],
		);
		await loadHistory([channel]);

		expect(
			new Set(listMessages.mock.calls.map(([, userId]) => userId)),
		).toEqual(new Set([phone, canonicalTelegramUserId]));
	});

	test("resolveWidgetContact принимает числовой ID элемента CRM", async () => {
		const result = await resolveWidgetContact(
			{ entity: "deal", id: "2001" },
			{ memberId, getBitrixApi: async () => api },
		);

		expect(result).toHaveProperty("contact");
	});

	test("resolveWidgetContact отклоняет нечисловой ID до обращения в Bitrix", async () => {
		let bitrixCalled = false;
		const result = await resolveWidgetContact(
			{ entity: "deal", id: "abc" },
			{
				memberId,
				getBitrixApi: async () => {
					bitrixCalled = true;
					return api;
				},
			},
		);

		expect(result).toEqual({ error: "Некорректный ID элемента CRM" });
		expect(bitrixCalled).toBe(false);
	});
});
