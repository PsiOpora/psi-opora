import { describe, expect, mock, test } from "bun:test";
import { dbQueryMocks } from "../../tests/db-queries-mock";

const calls: string[] = [];
const events: { id: string; textVersion: string }[] = [];
let dbDown = false;
let tagShouldFail = false;

// Без БД: тесты не должны ходить в Postgres.
mock.module("@psi-opora/db/queries", () => ({
	...dbQueryMocks,
	insertConsentEvent: async (event: { id: string; textVersion: string }) => {
		events.push(event);
		if (dbDown) throw new Error("offline");
		return event.id;
	},
	insertBotMessage: () => Promise.resolve(null),
	upsertBotFunnelEvent: () => Promise.resolve(),
	getBotTextsRecord: () => Promise.resolve({}),
	getBotGuide: () =>
		Promise.resolve({
			fileUrl: "https://dash.test/api/guide-file/campaign/guide.pdf",
			fileName: "guide.pdf",
			s3Key: "bot/guide/campaign.pdf",
		}),
	markBotMessageGuideEmailSent: () => Promise.resolve(),
	getUnisenderSettings: () => Promise.resolve(null),
	getSmtpBzSettings: () => Promise.resolve(null),
	getRusenderSettings: () => Promise.resolve(null),
	getResendSettings: () => Promise.resolve(null),
	getPostboxSettings: () => Promise.resolve(null),
	getEmailProvider: () => Promise.resolve(null),
	getConversationMeta: () => Promise.resolve(null),
	saveYandexMetrikaDealVisitor: () => Promise.resolve(null),
	getBotUserProfile: () => Promise.resolve(null),
	saveYandexMetrikaMessengerVisitor: () => Promise.resolve(null),
	listAdTouchesForClient: () => Promise.resolve(null),
	insertDealTouches: () => Promise.resolve(null),
	insertAdSearchQueryLookup: () => Promise.resolve(null),
	upsertAdEntities: () => Promise.resolve(null),
	getAdEntities: () => Promise.resolve(null),
	getAdCredentials: () => Promise.resolve(null),
	upsertAdDailyStats: () => Promise.resolve(null),
	upsertBitrixCrmLink: () => Promise.resolve(null),
	getBitrixCrmLink: () => Promise.resolve(null),
	getBotConnector: () => Promise.resolve(null),
	getYandexMetrikaSettings: () => Promise.resolve(null),
	upsertBotGuideDelivery: () => Promise.resolve(),
	addClientNote: async () => {
		calls.push("note");
		return null;
	},
	addConversationTag: async () => {
		calls.push("tag");
		if (tagShouldFail) throw new Error("db down");
	},
}));

let dealId: number | null = null;
mock.module("../utils/consultation-deal", () => ({
	submitConsultationDeal: async () => dealId,
	submitBitrixContact: async () => null,
}));
const { dispatchScenarioOutput, retryConsentEvents } = await import(
	"./dispatch"
);
const { applyScenarioText, applyScenarioAction, startTargetFlow } =
	await import("./engine");
const { DEFAULT_SCENARIO_TEXTS: t } = await import("./texts");
const { setFunnelUpsert } = await import("../utils/funnel");

setFunnelUpsert(async () => {});

function deps(sendMessage: () => Promise<void>) {
	return {
		messenger: "max",
		userId: 1,
		texts: t,
		sendMessage,
	};
}

describe("dispatchScenarioOutput: отзыв согласия", () => {
	test("сбой отправки ответа не мешает пометить обращение", async () => {
		calls.length = 0;
		const out = await applyScenarioText(
			{ step: "category", flow: "guide" },
			"Прошу отозвать согласие на обработку персональных данных",
			t,
		);
		if (!out) throw new Error("ожидался output");
		await expect(
			dispatchScenarioOutput(
				out,
				deps(() => Promise.reject(new Error("send failed"))),
			),
		).rejects.toThrow("send failed");
		expect(calls).toEqual(["tag", "note"]);
	});

	test("сбой записи уведомления помечает состояние для повтора, повтор его снимает", async () => {
		calls.length = 0;
		tagShouldFail = true;
		const first = await applyScenarioText(
			{ step: "category", flow: "guide" },
			"отзываю согласие",
			t,
		);
		if (!first) throw new Error("ожидался output");
		await dispatchScenarioOutput(
			first,
			deps(async () => {}),
		);
		expect(first.state.consentFlagPending).toBe(true);

		tagShouldFail = false;
		calls.length = 0;
		const retry = await applyScenarioText(first.state, "алло", t);
		expect(retry).toBeNull(); // не отзыв — не повторяем
		const retryRevoke = await applyScenarioText(
			first.state,
			"отзываю согласие",
			t,
		);
		if (!retryRevoke) throw new Error("ожидался повтор");
		await dispatchScenarioOutput(
			retryRevoke,
			deps(async () => {}),
		);
		expect(calls).toEqual(["tag", "note"]);
		expect(retryRevoke.state.consentFlagPending).toBeUndefined();
	});
});

test("сбой БД: повтор сохраняет ID и версию показанного текста", async () => {
	const pending: Record<string, unknown> = {};
	const redis = {
		hset: async (_: string, data: Record<string, unknown>) =>
			Object.assign(pending, JSON.parse(JSON.stringify(data))),
		hgetall: async () => pending,
		hdel: async (_: string, id: string) => delete pending[id],
	} as unknown as import("../storage/redis").RedisClient;
	events.length = 0;
	dbDown = true;
	for (const flow of ["consult", "book"] as const) {
		const start = startTargetFlow(flow, t);
		const out = applyScenarioAction(
			start.state,
			flow === "consult" ? "consent_decline" : "sc_sub_no",
			t,
		);
		if (!out) throw new Error("нет ответа");
		await dispatchScenarioOutput(out, {
			...deps(async () => {}),
			redis,
			texts: { ...t, consent_text: "new", subscribe_question: "new" },
		});
		expect(events.at(-1)?.textVersion).toBe(start.state.consentTextVersion);
	}
	expect(Object.keys(pending)).toHaveLength(2);
	await expect(retryConsentEvents(redis)).rejects.toThrow();
	dbDown = false;
	await retryConsentEvents(redis);
	expect(events.slice(-2).map((e) => e.id)).toEqual(
		events.slice(0, 2).map((e) => e.id),
	);
	expect(pending).toEqual({});
});

test("заявка: ошибка CRM, блокировка рекламы, повтор", async () => {
	const out = applyScenarioAction(
		{ step: "email", flow: "consult", name: "Анна", phone: "123" },
		"sc_skip_email",
		t,
	);
	if (!out) throw new Error("нет заявки");
	const sent: string[] = [];
	const options = {
		...deps(async () => {}),
		sendMessage: async (m: { text: string }) => {
			sent.push(m.text);
		},
	};
	await dispatchScenarioOutput(out, options);
	expect(sent).not.toContain(t.consult_success);
	expect(sent).not.toContain(t.subscribe_question);
	expect(applyScenarioAction(out.state, "sc_sub_yes", t)).toBeNull();
	const retry = await applyScenarioText(out.state, "Повторить", t);
	expect(retry?.lead).toEqual(out.lead);
	if (!retry) throw new Error("нет повтора");
	dealId = 123;
	await dispatchScenarioOutput(retry, options);
	expect(sent).toContain(t.consult_success);
	expect(retry.state.dealId).toBe(123);
});

test("открытый гайд не запускает email-выдачу и не ждёт комментария в сделку", async () => {
	const out = startTargetFlow("guide", t);
	expect(out.messages[0]).toMatchObject({
		guide: true,
		guideChatOnly: true,
	});
	if (out.messages[0]) out.messages[0].guideId = "campaign-guide";
	const sent: Array<{
		buttons?: Array<Array<{ label: string; url?: string }>>;
		guideFile?: { url: string } | null;
		guideFallback?: { label: string; url: string };
	}> = [];

	await dispatchScenarioOutput(out, {
		...deps(async () => {}),
		sendMessage: async (message: {
			buttons?: Array<Array<{ label: string; url?: string }>>;
			guideFile?: { url: string } | null;
			guideFallback?: { label: string; url: string };
		}) => {
			sent.push(message);
		},
	});

	expect(out.state.pendingGuideComment).toBeUndefined();
	expect(out.state.pendingGuideEmailMissing).toBeUndefined();
	expect(sent[0]?.buttons?.flat().find((button) => button.url)?.url).toBe(
		"https://dash.test/api/guide-file/campaign/guide.pdf",
	);
	expect(sent[0]?.guideFile?.url).toBe(
		"https://dash.test/api/guide-file/campaign/guide.pdf",
	);
	expect(sent[0]?.guideFallback).toEqual({
		label: t.btn_open_guide,
		url: t.guide_url,
	});
});
