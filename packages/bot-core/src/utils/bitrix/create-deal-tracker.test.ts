import { beforeEach, describe, expect, mock, test } from "bun:test";
import { dbQueryMocks } from "../../../tests/db-queries-mock";

let crmLink: { contactId: string; dealId: string | null } | null = null;
const getBitrixCrmLink = mock(() => Promise.resolve(crmLink));
const upsertBitrixCrmLink = mock(() => Promise.resolve());
mock.module("@psi-opora/db/queries", () => ({
	...dbQueryMocks,
	getBitrixCrmLink,
	upsertBitrixCrmLink,
	getYandexMetrikaSettings: () => Promise.resolve(null),
}));
mock.module("@psi-opora/config", () => ({
	bitrixPortalKey: () => "portal",
}));

let trackerDeal: { CLOSED: string; COMMENTS?: string } | null = null;
let updateFails = false;
const bitrixPost = mock((method: string, _body: object) => {
	if (method === "crm.deal.get") return Promise.resolve(trackerDeal);
	if (method === "crm.deal.add") return Promise.resolve(777);
	if (method === "crm.deal.update" && updateFails)
		return Promise.reject(new Error("UPDATE_FAILED"));
	return Promise.resolve(true);
});
mock.module("./client", () => ({
	bitrixPost,
	getBotId: () => "bot",
	getEnv: () => "https://example.bitrix24.ru/rest/1/x/",
	getSourceId: () => "SRC",
	getWebhookBase: () => "https://example.bitrix24.ru/rest/1/x/",
}));

let dealIdOnDialog: number | null = null;
mock.module("./openline", () => ({
	resolveOpenLineDialog: () =>
		Promise.resolve({
			chatId: 1,
			imol: "imol",
			contactId: 55,
			dealId: dealIdOnDialog,
			leadId: null,
		}),
}));

const { createBitrixContact, createBitrixDeal } = await import("./create-deal");

const data = {
	name: "Клиент",
	phone: "+79990000000",
	consentGranted: true,
	messenger: "max",
	telegramUserId: 100,
	chatId: 100,
	flow: "guide" as const,
	categoryId: 8,
	stageId: "C8:NEW",
};

function calls(method: string) {
	return bitrixPost.mock.calls.filter((c) => c[0] === method);
}

describe("createBitrixDeal", () => {
	beforeEach(() => {
		bitrixPost.mockClear();
		crmLink = null;
		trackerDeal = { CLOSED: "N", COMMENTS: "" };
		updateFails = false;
		dealIdOnDialog = null;
	});

	test("сделки трекера нет — создаёт новую", async () => {
		const res = await createBitrixDeal(data);
		expect(res.dealId).toBe(777);
		expect(calls("crm.deal.add")).toHaveLength(1);
		expect(calls("crm.deal.update")).toHaveLength(0);
	});

	test("трекер уже создал сделку — переносит её в воронку, без дубля", async () => {
		dealIdOnDialog = 6104;
		const res = await createBitrixDeal(data);
		expect(res.dealId).toBe(6104);
		expect(calls("crm.deal.add")).toHaveLength(0);
		const update = calls("crm.deal.update")[0]?.[1] as {
			id: number;
			fields: Record<string, unknown>;
		};
		expect(update.id).toBe(6104);
		expect(update.fields.CATEGORY_ID).toBe(8);
		expect(update.fields.STAGE_ID).toBe("C8:NEW");
		expect(update.fields).not.toHaveProperty("ASSIGNED_BY_ID");
	});

	test("сделка диалога уже была нашей — новая заявка получает новую сделку", async () => {
		dealIdOnDialog = 6104;
		crmLink = { contactId: "55", dealId: "6104" };
		const res = await createBitrixDeal(data);
		expect(res.dealId).toBe(777);
		expect(calls("crm.deal.update")).toHaveLength(0);
	});

	test("сделка трекера закрыта — создаёт новую", async () => {
		dealIdOnDialog = 6104;
		trackerDeal = { CLOSED: "Y" };
		const res = await createBitrixDeal(data);
		expect(res.dealId).toBe(777);
	});

	test("сделка трекера уже с нашей строкой «Бот:» — создаёт новую", async () => {
		dealIdOnDialog = 6104;
		trackerDeal = { CLOSED: "N", COMMENTS: "Бот: max-bot" };
		const res = await createBitrixDeal(data);
		expect(res.dealId).toBe(777);
		expect(calls("crm.deal.update")).toHaveLength(0);
	});

	test("непонятный ответ crm.deal.get — не занимает сделку", async () => {
		dealIdOnDialog = 6104;
		trackerDeal = { COMMENTS: "" } as never;
		const res = await createBitrixDeal(data);
		expect(res.dealId).toBe(777);
	});

	test("crm.deal.update упал — заявка не теряется, создаётся новая сделка", async () => {
		dealIdOnDialog = 6104;
		updateFails = true;
		const res = await createBitrixDeal(data);
		expect(res.dealId).toBe(777);
		expect(calls("crm.deal.add")).toHaveLength(1);
	});

	test("сценарий без своей воронки не занимает сделку трекера", async () => {
		dealIdOnDialog = 6104;
		const { categoryId: _c, stageId: _s, ...consult } = data;
		const res = await createBitrixDeal({ ...consult, flow: "consult" });
		expect(res.dealId).toBe(777);
		expect(calls("crm.deal.update")).toHaveLength(0);
	});
});

describe("имя контакта трекера", () => {
	beforeEach(() => bitrixPost.mockClear());

	test.each(["Max Mustermann", "Клиент"])(
		"передаёт имя %s контакту трекера только если оно настоящее",
		async (name) => {
			await createBitrixContact({ ...data, name });

			const update = calls("crm.contact.update")[0]?.[1];
			expect(update).toMatchObject({ id: 55 });
			if (name === "Клиент") expect(update).not.toHaveProperty("fields.NAME");
			else expect(update).toHaveProperty("fields.NAME", name);
		},
	);
});
