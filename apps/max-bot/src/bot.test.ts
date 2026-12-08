import { describe, expect, mock, test } from "bun:test";
import type { Update } from "@maxhub/max-bot-api/types";
import type { ConsultationSession, StorageAdapter } from "@psi-opora/bot-core";

const saveYandexMetrikaMessengerVisitor = mock(
	async (..._args: unknown[]) => {},
);

// Keep database-backed side effects out of this handler test. The MAX adapter
// imports the same scenario graph as the Telegram bot, so all statically
// imported query functions must be available before importing the adapter.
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
	uploadMaxAvatar: () => Promise.resolve({ avatarS3Key: "test-avatar" }),
	uploadMaxMedia: () => Promise.resolve({ mediaS3Key: "test-media" }),
}));

const { AppContext, createMaxBot } = await import("./bot");
const { DEFAULT_SCENARIO_TEXTS: t } = await import("@psi-opora/bot-core");

const user = {
	user_id: 100,
	name: "U",
	first_name: "U",
	username: null,
	is_bot: false,
	last_activity_time: 0,
};

function botStartedUpdate(): Update {
	return {
		update_type: "bot_started",
		timestamp: 1,
		chat_id: 100,
		user,
	};
}

let nextCallbackMid = 1000;

/** По умолчанию каждое нажатие — на новое сообщение: повторные нажатия на то
 * же сообщение отсекаются (см. claimCallbackClick), для их проверки mid
 * передаётся явно. */
function callbackUpdate(
	payload: string,
	timestamp: number,
	body: { text: string | null; markup?: Array<Record<string, unknown>> } = {
		text: null,
	},
	mid: string = String(nextCallbackMid++),
): Update {
	return {
		update_type: "message_callback",
		timestamp,
		callback: {
			timestamp,
			callback_id: `callback-${timestamp}`,
			payload,
			user,
		},
		message: {
			sender: user,
			timestamp,
			recipient: {
				chat_id: 100,
				chat_type: "dialog",
				user_id: 100,
				post_id: null,
			},
			body: { mid, seq: timestamp, ...body } as never,
		},
	};
}

function textUpdate(text: string, timestamp: number): Update {
	return {
		update_type: "message_created",
		timestamp,
		message: {
			sender: user,
			timestamp,
			recipient: {
				chat_id: 100,
				chat_type: "dialog",
				user_id: 100,
				post_id: null,
			},
			body: { mid: String(timestamp), seq: timestamp, text },
		},
	};
}

async function dispatch(bot: ReturnType<typeof createMaxBot>, update: Update) {
	const ctx = new AppContext(update, bot.api);
	await bot.middleware()(ctx, () => Promise.resolve());
}

describe("MAX-бот: сброс предзаказа книги", () => {
	test("обычный сценарий принимает имя после незавершённой брони книги", async () => {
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
		const storage: StorageAdapter<ConsultationSession> = {
			read: (key) => sessions.get(key),
			write: (key, value) => void sessions.set(key, value),
			delete: (key) => void sessions.delete(key),
		};
		const bot = createMaxBot({ storage, token: "test-token" });
		const sent: string[] = [];
		bot.api.getChat = mock(() => Promise.resolve({ icon: null })) as never;
		bot.api.sendMessageToChat = mock((_chatId: number, text: string) => {
			sent.push(text);
			return Promise.resolve({});
		}) as never;
		bot.api.answerOnCallback = mock(() => Promise.resolve({})) as never;
		bot.api.editMessage = mock(() => Promise.resolve({})) as never;

		// A normal MAX start dispatches the ordinary scenario and must clear the
		// stale book-preorder state before the customer continues this flow.
		await dispatch(bot, botStartedUpdate());
		await dispatch(bot, callbackUpdate("sc_consult", 2));
		await dispatch(bot, callbackUpdate("consent_agree", 3));
		await dispatch(bot, textUpdate("Анна", 4));

		expect(sent.at(-1)).toBe(t.consult_phone_question);
		expect(sessions.get("100")?.bookPreorder).toBeUndefined();
	});
});

describe("MAX-бот: кнопка «Заказать книгу»", () => {
	function makeBotWithSessions(
		sessions: Map<string, ConsultationSession>,
		background?: import("@psi-opora/bot-core").BotBackgroundQueue,
	) {
		const storage: StorageAdapter<ConsultationSession> = {
			read: (key) => sessions.get(key),
			write: (key, value) => void sessions.set(key, value),
			delete: (key) => void sessions.delete(key),
		};
		const bot = createMaxBot({ storage, token: "test-token", background });
		const sent: string[] = [];
		bot.api.getChat = mock(() => Promise.resolve({ icon: null })) as never;
		bot.api.sendMessageToChat = mock((_chatId: number, text: string) => {
			sent.push(text);
			return Promise.resolve({});
		}) as never;
		bot.api.answerOnCallback = mock(() => Promise.resolve({})) as never;
		const edits: Array<{ messageId: string; extra: Record<string, unknown> }> =
			[];
		bot.api.editMessage = mock(
			(messageId: string, extra: Record<string, unknown>) => {
				edits.push({ messageId, extra });
				return Promise.resolve({});
			},
		) as never;
		return { bot, sent, edits };
	}

	for (const action of ["sc_consult", "sc_book", "start_consultation"]) {
		test(`${action}: failed send preserves buttons and permits retry`, async () => {
			const { bot, edits } = makeBotWithSessions(new Map());
			await dispatch(bot, botStartedUpdate());
			const send = bot.api.sendMessageToChat;
			bot.api.sendMessageToChat = mock(() =>
				Promise.reject(new Error("send failed")),
			) as never;
			const update = callbackUpdate(
				action,
				2,
				{ text: "Question" },
				`retry-${action}`,
			);
			await expect(dispatch(bot, update)).rejects.toThrow("send failed");
			expect(edits).toHaveLength(0);
			bot.api.sendMessageToChat = mock((...args: Parameters<typeof send>) => {
				expect(edits).toHaveLength(0);
				return send(...args);
			}) as never;
			await dispatch(bot, update);
			expect(edits).toHaveLength(1);
		});
	}

	test("после нажатия кнопки согласия кнопки убираются, ссылки сохраняются", async () => {
		const { bot, edits } = makeBotWithSessions(new Map());
		await dispatch(bot, botStartedUpdate());
		await dispatch(bot, callbackUpdate("sc_consult", 2));
		await dispatch(
			bot,
			callbackUpdate(
				"consent_agree",
				3,
				{
					text: "Согласие: https://psi-opora.ru/x",
					markup: [
						{
							type: "link",
							from: 10,
							length: 22,
							url: "https://psi-opora.ru/x",
						},
					],
				},
				"consent-msg",
			),
		);

		const last = edits.at(-1);
		expect(last?.messageId).toBe("consent-msg");
		expect(last?.extra.attachments).toEqual([]);
		expect(last?.extra.format).toBe("markdown");
		expect(last?.extra.text).toBe(
			"Согласие: [https://psi-opora.ru/x](https://psi-opora.ru/x)",
		);
	});

	test("несколько нажатий по кнопкам одного сообщения — засчитано только первое", async () => {
		const { bot, sent } = makeBotWithSessions(new Map());
		await dispatch(bot, botStartedUpdate());
		await dispatch(bot, callbackUpdate("sc_consult", 2, { text: null }, "dup"));
		const afterFirst = sent.length;
		await dispatch(bot, callbackUpdate("sc_consult", 3, { text: null }, "dup"));
		await dispatch(bot, callbackUpdate("sc_guide", 4, { text: null }, "dup"));
		expect(sent.length).toBe(afterFirst);
	});

	test("повторный тап по старому согласию не сбрасывает ушедший вперёд сценарий", async () => {
		const { bot, sent } = makeBotWithSessions(new Map());
		await dispatch(bot, botStartedUpdate());
		await dispatch(bot, callbackUpdate("sc_guide", 2));
		await dispatch(bot, callbackUpdate("consent_agree", 3));
		const before = sent.length;
		await dispatch(bot, callbackUpdate("consent_agree", 4));
		expect(sent.length).toBe(before);
	});

	test("поиск контакта: общий срок при зависании forwarding", async () => {
		const background = {
			mirrorToOpenLine: () => {},
			analyze: () => {},
			waitForOpenLine: () => new Promise<void>(() => {}),
			drain: async () => {},
		};
		getBitrixCrmLink.mockClear();
		getBitrixCrmLink.mockImplementation(() => new Promise<null>(() => {}));
		try {
			const { bot, sent } = makeBotWithSessions(new Map(), background);
			const started = Date.now();
			await dispatch(bot, botStartedUpdate());
			await dispatch(bot, callbackUpdate("sc_consult", 2));
			expect(Date.now() - started).toBeLessThan(2_100);
			expect(sent.at(-1)).toBe(t.consent_text);
			expect(getBitrixCrmLink.mock.calls.length).toBe(0);
		} finally {
			getBitrixCrmLink.mockImplementation(() => Promise.resolve(null));
		}
	});

	test("поиск контакта: общий срок при зависании crm", async () => {
		const background = {
			mirrorToOpenLine: () => {},
			analyze: () => {},
			waitForOpenLine: () =>
				new Promise<void>((resolve) => setTimeout(resolve, 800)),
			drain: async () => {},
		};
		getBitrixCrmLink.mockClear();
		getBitrixCrmLink.mockImplementation(() => new Promise<null>(() => {}));
		try {
			const { bot, sent } = makeBotWithSessions(new Map(), background);
			const started = Date.now();
			await dispatch(bot, botStartedUpdate());
			await dispatch(bot, callbackUpdate("sc_consult", 2));
			expect(Date.now() - started).toBeLessThan(2_100);
			expect(sent.at(-1)).toBe(t.consent_text);
			expect(getBitrixCrmLink.mock.calls.length).toBe(1);
		} finally {
			getBitrixCrmLink.mockImplementation(() => Promise.resolve(null));
		}
	});

	test("старое согласие заново спрашивает согласие без поиска в CRM", async () => {
		const { bot, sent } = makeBotWithSessions(new Map());
		getBitrixCrmLink.mockClear();
		await dispatch(bot, callbackUpdate("consent_agree", 1));
		expect(sent).toEqual([t.consent_text]);
		expect(getBitrixCrmLink).not.toHaveBeenCalled();
	});

	test("сохраняет время события bot_started из MAX в миллисекундах", async () => {
		const { bot } = makeBotWithSessions(new Map());
		saveYandexMetrikaMessengerVisitor.mockClear();
		await dispatch(bot, {
			update_type: "bot_started",
			timestamp: 1792497600123,
			chat_id: 100,
			user,
			payload: "SCHOOL_ym1234567890",
		});
		expect(saveYandexMetrikaMessengerVisitor).toHaveBeenCalledWith(
			"max",
			"100",
			{ clientId: "1234567890", yclid: undefined },
			new Date(1792497600123),
		);
	});

	test("из общего меню запускает предзаказ книги с нуля", async () => {
		const sessions = new Map<string, ConsultationSession>();
		const { bot, sent } = makeBotWithSessions(sessions);

		await dispatch(bot, botStartedUpdate());
		await dispatch(bot, callbackUpdate("sc_book", 2));

		expect(sent.at(-1)).toBe(t.bp_consent_text);
		expect(sessions.get("100")?.bookPreorder?.step).toBe("consent");
	});

	test("резюмирует уже начатую бронь вместо повторного согласия", async () => {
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
		const { bot, sent } = makeBotWithSessions(sessions);

		await dispatch(bot, callbackUpdate("sc_book", 2));

		expect(sent.at(-1)).toBe(t.bp_reserved_text.replace("{name}", "Пётр"));
		expect(sessions.get("100")?.bookPreorder?.step).toBe("reserved");
	});

	test("сбрасывает зависший сценарий консультации/гайда", async () => {
		const sessions = new Map<string, ConsultationSession>([
			["100", { step: "name", scenario: { step: "name", flow: "consult" } }],
		]);
		const { bot } = makeBotWithSessions(sessions);

		await dispatch(bot, callbackUpdate("sc_book", 2));

		expect(sessions.get("100")?.scenario).toBeUndefined();
		expect(sessions.get("100")?.bookPreorder?.step).toBe("consent");
	});
});
