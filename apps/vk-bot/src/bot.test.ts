import { describe, expect, mock, test } from "bun:test";
import type { ConsultationSession, StorageAdapter } from "@psi-opora/bot-core";

const saveYandexMetrikaMessengerVisitor = mock(
	async (..._args: unknown[]) => {},
);

// Keep database-backed side effects out of this handler test — same approach
// as apps/max-bot/src/bot.test.ts: the VK adapter imports the same scenario
// graph, so all statically imported query functions must be mocked.
const getBitrixCrmLink = mock((): Promise<null> => Promise.resolve(null));
mock.module("@psi-opora/db/queries", () => ({
	withBookPreorderOrderLock: <T>(_id: string, fn: () => Promise<T>) => fn(),
	insertBotMessage: () => Promise.resolve(null),
	getBitrixCrmLink,
	getBotTextsRecord: () => Promise.resolve({}),
	getBotConnector: () => Promise.resolve(null),
	getBotUserProfile: () => Promise.resolve(null),
	getConversationMeta: () => Promise.resolve(null),
	addClientNote: () => Promise.resolve(),
	addConversationTag: () => Promise.resolve(),
	upsertBotFunnelEvent: () => Promise.resolve(),
	upsertBitrixCrmLink: () => Promise.resolve(),
	upsertBotUser: () => Promise.resolve(),
	isBotUserBlocked: () => Promise.resolve(false),
	getYandexMetrikaSettings: () => Promise.resolve(null),
	getPostboxSettings: () => Promise.resolve(null),
	saveYandexMetrikaMessengerVisitor,
	saveYandexMetrikaDealVisitor: () => Promise.resolve(),
	getAdCredentials: () => Promise.resolve(null),
	getAdEntities: () => Promise.resolve([]),
	upsertAdEntities: () => Promise.resolve(),
	insertDealTouches: () => Promise.resolve(),
	listAdTouchesForClient: () => Promise.resolve([]),
	insertAdSearchQueryLookup: () => Promise.resolve(),
	listPendingAdSearchQueryLookups: () => Promise.resolve([]),
	resolveAdSearchQueryLookup: () => Promise.resolve(),
	bumpAdSearchQueryLookupAttempt: () => Promise.resolve(),
	upsertBookPreorderOrder: () => Promise.resolve(null),
	markBookPreorderAwaitingPayment: () => Promise.resolve(),
	markBookPreorderDeclined: () => Promise.resolve(),
	markBookPreorderReserved: () => Promise.resolve(),
	getBookPreorderOrderByOrderNo: () => Promise.resolve(null),
	recordBookPreorderDripAnyClick: () => Promise.resolve(),
	recordBookPreorderDripDeferred: () => Promise.resolve(),
	getEmailProvider: () => Promise.resolve(null),
	getUnisenderSettings: () => Promise.resolve(null),
	getRusenderSettings: () => Promise.resolve(null),
	getSmtpBzSettings: () => Promise.resolve(null),
	getResendSettings: () => Promise.resolve(null),
	upsertAdDailyStats: () => Promise.resolve(null),
	getBotGuideCampaign: () => Promise.resolve(null),
	getBotGuideCampaignByKeyword: () => Promise.resolve(null),
	getMarketingCampaignByCode: () => Promise.resolve(null),
	getPendingGuideDiagnosticDelivery: () => Promise.resolve(null),
	markGuideDiagnosticRequested: () => Promise.resolve(),
	upsertBotGuideDelivery: () => Promise.resolve(),
	markBotMessageGuideEmailSent: () => Promise.resolve(),
}));
mock.module("./avatar-storage.js", () => ({
	uploadVkAvatar: () => Promise.resolve({ avatarS3Key: "test-avatar" }),
	uploadVkMedia: () => Promise.resolve({ mediaS3Key: "test-media" }),
}));

const { createVkBot } = await import("./bot");
const { DEFAULT_SCENARIO_TEXTS: t } = await import("@psi-opora/bot-core");

function startUpdate() {
	return {
		type: "message_new",
		group_id: 1,
		object: {
			message: {
				id: 1,
				conversation_message_id: 1,
				from_id: 100,
				peer_id: 100,
				date: 1,
				text: "Начало",
				payload: '{"command":"start"}',
			},
		},
	};
}

function callbackUpdate(action: string, timestamp: number, cmid?: number) {
	return {
		type: "message_event",
		group_id: 1,
		object: {
			user_id: 100,
			peer_id: 100,
			event_id: `event-${timestamp}`,
			payload: { a: action },
			conversation_message_id: cmid ?? timestamp,
		},
	};
}

function textUpdate(text: string, timestamp: number) {
	return {
		type: "message_new",
		group_id: 1,
		object: {
			message: {
				id: timestamp,
				conversation_message_id: timestamp,
				from_id: 100,
				peer_id: 100,
				date: timestamp,
				text,
			},
		},
	};
}

function makeBot(sessions: Map<string, ConsultationSession>) {
	const storage: StorageAdapter<ConsultationSession> = {
		read: (key) => sessions.get(key),
		write: (key, value) => void sessions.set(key, value),
		delete: (key) => void sessions.delete(key),
	};
	const bot = createVkBot({ storage, token: "test-token" });
	const sent: string[] = [];
	bot.api.sendMessage = mock((_userId: number, text: string) => {
		sent.push(text);
		return Promise.resolve(1);
	}) as never;
	bot.api.sendMessageEventAnswer = mock(() => Promise.resolve()) as never;
	bot.api.editMessage = mock(() => Promise.resolve()) as never;
	bot.api.getUser = mock(() =>
		Promise.resolve({ id: 100, first_name: "U", last_name: "" }),
	) as never;
	return { bot, sent };
}

describe("VK-бот: сценарий консультации", () => {
	test("старт по кнопке «Начать» → сценарий → сброс зависшего предзаказа", async () => {
		const sessions = new Map<string, ConsultationSession>([
			[
				"100",
				{
					step: "name",
					bookPreorder: {
						step: "reserved",
						name: "Пётр",
						phone: "+7 999 111-22-33",
						consentAt: "2026-01-01T00:00:00.000Z",
						nudged: 0,
					},
				},
			],
		]);
		const { bot, sent } = makeBot(sessions);

		await bot.handleEvent(startUpdate());
		await bot.handleEvent(callbackUpdate("sc_consult", 2));
		await bot.handleEvent(callbackUpdate("consent_agree", 3));
		await bot.handleEvent(textUpdate("Анна", 4));

		expect(sent.at(-1)).toBe(t.consult_phone_question);
		expect(sessions.get("100")?.bookPreorder).toBeUndefined();
	});

	test("несколько нажатий по кнопкам одного сообщения — засчитано только первое", async () => {
		const { bot, sent } = makeBot(new Map());
		await bot.handleEvent(startUpdate());
		await bot.handleEvent(callbackUpdate("sc_consult", 2, 55));
		const afterFirst = sent.length;
		await bot.handleEvent(callbackUpdate("sc_consult", 3, 55));
		await bot.handleEvent(callbackUpdate("sc_guide", 4, 55));
		expect(sent.length).toBe(afterFirst);
	});

	test("ref-ссылка vk.me запускает сценарий с первым сообщением", async () => {
		const { bot, sent } = makeBot(new Map());
		await bot.handleEvent({
			type: "message_new",
			group_id: 1,
			object: {
				message: {
					id: 10,
					conversation_message_id: 10,
					from_id: 100,
					peer_id: 100,
					date: 10,
					text: "Здравствуйте",
					ref: "SCHOOL",
				},
			},
		});
		expect(sent.length).toBeGreaterThan(0);
	});

	test("сохраняет время события (unixtime в секундах) для Яндекс.Метрики", async () => {
		const { bot } = makeBot(new Map());
		saveYandexMetrikaMessengerVisitor.mockClear();
		await bot.handleEvent({
			type: "message_new",
			group_id: 1,
			object: {
				message: {
					id: 11,
					conversation_message_id: 11,
					from_id: 100,
					peer_id: 100,
					date: 1792497600,
					text: "Начало",
					payload: '{"command":"start"}',
					ref: "SCHOOL_ym1234567890",
				},
			},
		});
		expect(saveYandexMetrikaMessengerVisitor).toHaveBeenCalledWith(
			"vk",
			"100",
			{ clientId: "1234567890", yclid: undefined },
			new Date(1792497600 * 1000),
		);
	});
});
