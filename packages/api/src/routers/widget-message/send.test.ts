import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { BitrixApi } from "@psi-opora/bitrix-client";

process.env.POSTGRES_URL ||= "postgres://localhost:1/postgres";

const jobs = await import("@psi-opora/jobs");
const bitrixClient = await import("@psi-opora/bitrix-client");
const queries = await import("@psi-opora/db/queries");
const crmLinking = await import("./crm-linking");
const helpers = await import("./helpers");
const { sendWidgetMessage } = await import("./send");

const api = {
	call: async () => 1,
} as unknown as BitrixApi;

function mockContactChannel(fromCrmLink: boolean) {
	spyOn(helpers, "resolveContact").mockResolvedValue({
		contact: {
			contactId: "1001",
			contactName: "Тест",
			channels: [
				{
					messenger: "max",
					userId: "18946171",
					fromCrmLink,
					label: "MAX",
				},
			],
		},
	});
}

async function sendMaxMessage() {
	return sendWidgetMessage(
		{
			entity: "contact",
			entityId: "1001",
			messenger: "max",
			text: "Тест",
		},
		{
			memberId: "member-test",
			getBitrixApi: async () => api,
		},
	);
}

afterEach(() => mock.restore());

describe("sendWidgetMessage CRM links", () => {
	test("не перезаписывает CRM-связь, если канал найден только по ней", async () => {
		mockContactChannel(true);
		spyOn(jobs, "sendMessengerMessage").mockResolvedValue("external-1");
		spyOn(queries, "insertBotMessage").mockResolvedValue(undefined);
		const persist = spyOn(
			crmLinking,
			"persistWidgetCrmLinks",
		).mockResolvedValue();
		const portalKey = spyOn(bitrixClient, "resolveBitrixPortalKey");

		const result = await sendMaxMessage();

		expect(result).toEqual({ ok: true });
		expect(persist).not.toHaveBeenCalled();
		expect(portalKey).not.toHaveBeenCalled();
	});

	test("сохраняет CRM-связь для канала с независимым адресом в карточке", async () => {
		mockContactChannel(false);
		spyOn(jobs, "sendMessengerMessage").mockResolvedValue("external-1");
		spyOn(queries, "insertBotMessage").mockResolvedValue(undefined);
		spyOn(bitrixClient, "resolveBitrixPortalKey").mockResolvedValue(
			"portal.test",
		);
		const persist = spyOn(
			crmLinking,
			"persistWidgetCrmLinks",
		).mockResolvedValue();

		const result = await sendMaxMessage();

		expect(result).toEqual({ ok: true });
		expect(persist).toHaveBeenCalledWith({
			portalKey: "portal.test",
			messenger: "max",
			userId: "18946171",
			contactId: "1001",
			canonicalTelegramUserId: undefined,
			canonicalMaxChatId: undefined,
		});
	});
});
