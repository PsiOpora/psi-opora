import { beforeEach, describe, expect, mock, test } from "bun:test";
import { GrammyError, HttpError, InputFile, type StorageAdapter } from "grammy";
import { dbQueryMocks } from "../tests/db-queries-mock";
import type { ConsultationSession } from "./types/context";
import type {
	BotBackgroundQueue,
	BotBackgroundTask,
} from "./utils/background-tasks";

// Мокаем слой БД до импорта бота: иначе logBotMessage/getScenarioTexts
// пытались бы открыть настоящее сетевое соединение на каждый шаг сценария —
// это и медленно, и не даёт проверить, что журнал сообщений пишется верно.
interface LoggedMessage {
	messenger: string;
	userId: string;
	direction: "in" | "out";
	source: string;
	text: string;
	kind?: "text" | "voice" | "image" | "file";
	mediaS3Key?: string;
	mediaMimeType?: string;
	mediaFileName?: string;
}
const insertBotMessage = mock((entry: LoggedMessage) => Promise.resolve(entry));
let manualOperatorReply = false;
const hasManualOperatorReply = mock(() => Promise.resolve(manualOperatorReply));
const saveYandexMetrikaMessengerVisitor = mock(
	async (..._args: unknown[]) => {},
);
const getBitrixCrmLink = mock((): Promise<null> => Promise.resolve(null));
mock.module("@psi-opora/db/queries", () => ({
	...dbQueryMocks,
	insertBotMessage,
	hasManualOperatorReply,
	getBitrixCrmLink,
	getBotTextsRecord: () => Promise.resolve({}),
	getBotConnector: () => Promise.resolve(null),
	getBotUserProfile: () => Promise.resolve(null),
	saveYandexMetrikaDealVisitor: () => Promise.resolve(),
	getConversationMeta: () => Promise.resolve(null),
	addClientNote: () => Promise.resolve(null),
	addConversationTag: () => Promise.resolve(),
	upsertBotFunnelEvent: () => Promise.resolve(),
	upsertBitrixCrmLink: () => Promise.resolve(),
	upsertBotUser: () => Promise.resolve(),
	isBotUserBlocked: () => Promise.resolve(false),
	getYandexMetrikaSettings: () => Promise.resolve(null),
	getPostboxSettings: () => Promise.resolve(null),
	saveYandexMetrikaMessengerVisitor,
	// Гайд-письма (utils/email.ts → @psi-opora/emails) читают настройки
	// почтовых провайдеров при отправке — без этих экспортов статический
	// импорт всей цепочки (bot.ts → dispatch.ts → utils/email.ts →
	// @psi-opora/emails) падает на этапе линковки модуля, даже если тест
	// до отправки письма не доходит.
	getEmailProvider: () => Promise.resolve(null),
	getUnisenderSettings: () => Promise.resolve(null),
	getRusenderSettings: () => Promise.resolve(null),
	getSmtpBzSettings: () => Promise.resolve(null),
	getResendSettings: () => Promise.resolve(null),
	// Кампании гайда по кодовому слову (scenario/guide-campaign.ts) и
	// напоминания о диагностике — тоже часть статического графа импортов bot.ts.
	getBotGuideCampaign: () => Promise.resolve(null),
	getBotGuide: (id: string) =>
		Promise.resolve(
			id === "g1"
				? {
						fileUrl: "https://dash.test/api/guide-file/g1/guide.pdf",
						fileName: "guide.pdf",
						s3Key: "bot/guide/test-guide.pdf",
					}
				: null,
		),
	getBotGuideCampaignByKeyword: () => Promise.resolve(null),
	getMarketingCampaignByCode: (code: string) =>
		Promise.resolve(code.toLowerCase() === "book" ? { code: "BOOK" } : null),
	getPendingGuideDiagnosticDelivery: () => Promise.resolve(null),
	markGuideDiagnosticRequested: () => Promise.resolve(),
	upsertBotGuideDelivery: () => Promise.resolve(),
	markBotMessageGuideEmailSent: () => Promise.resolve(),
	// Касания с рекламой (utils/consultation-deal.ts → utils/attribution →
	// ads-stats.ts) — тоже часть статического графа импортов bot.ts.
	upsertAdDailyStats: () => Promise.resolve(),
	getAdCredentials: () => Promise.resolve(null),
	getAdEntities: () => Promise.resolve([]),
	upsertAdEntities: () => Promise.resolve(),
	insertDealTouches: () => Promise.resolve(),
	insertAdSearchQueryLookup: () => Promise.resolve(),
	listAdTouchesForClient: () => Promise.resolve([]),
}));

mock.module("./utils/consultation-deal", () => ({
	submitConsultationDeal: async () => 123,
	submitBitrixContact: async () => null,
}));
const { createBot, sendTelegramScenarioMessage } = await import("./bot");
const { createBotBackgroundQueue } = await import("./utils/background-tasks");
const { DEFAULT_SCENARIO_TEXTS: t } = await import("./scenario/texts");

beforeEach(() => {
	insertBotMessage.mockClear();
	hasManualOperatorReply.mockClear();
	manualOperatorReply = false;
	getBitrixCrmLink.mockClear();
});

interface SentCall {
	method: string;
	// biome-ignore lint/suspicious/noExplicitAny: сырые payload'ы Bot API
	payload: any;
}

/** Бот с замоканным Bot API: вызовы копятся в sent, сеть не трогается. */
function makeBot(
	storage?: StorageAdapter<ConsultationSession>,
	background?: BotBackgroundQueue,
	// Хук транспорта: может бросить, чтобы сымитировать сбой Bot API / сети.
	beforeCall?: (method: string, payload: SentCall["payload"]) => void,
) {
	const bot = createBot({
		token: "1:TEST_TOKEN",
		storage,
		background,
		// Эти тесты проверяют сценарий и журнал, а не реальный Bitrix.
		enrichCrm: () => Promise.resolve(),
	});
	bot.botInfo = {
		id: 42,
		is_bot: true,
		first_name: "Опора",
		username: "opora_test_bot",
		can_join_groups: true,
		can_read_all_group_messages: false,
		supports_inline_queries: false,
		can_connect_to_business: false,
		has_main_web_app: false,
	};

	const sent: SentCall[] = [];
	bot.api.config.use(async (_prev, method, payload) => {
		sent.push({ method, payload });
		beforeCall?.(method, payload);
		const result = method === "sendMessage" ? { message_id: 1 } : true;
		// biome-ignore lint/suspicious/noExplicitAny: мок транспорта grammy
		return { ok: true, result } as any;
	});

	return { bot, sent };
}

const chat = { id: 100, type: "private" as const, first_name: "U" };
const from = { id: 100, is_bot: false, first_name: "U" };

function commandUpdate(text: string, updateId = 1) {
	return {
		update_id: updateId,
		message: {
			message_id: updateId,
			date: 0,
			chat,
			from,
			text,
			entities: [
				{
					type: "bot_command" as const,
					offset: 0,
					length: (text.split(" ")[0] ?? text).length,
				},
			],
		},
	};
}

function textUpdate(text: string, updateId = 1) {
	return {
		update_id: updateId,
		message: { message_id: updateId, date: 0, chat, from, text },
	};
}

let nextCallbackMessageId = 1000;

/** По умолчанию каждое нажатие — на новое сообщение: повторные нажатия на то
 * же сообщение отсекаются (см. callback-dedupe), для их проверки messageId
 * передаётся явно. */
function callbackUpdate(
	data: string,
	updateId = 2,
	messageId = nextCallbackMessageId++,
) {
	return {
		update_id: updateId,
		callback_query: {
			id: `cb${updateId}`,
			from,
			chat_instance: "ci",
			data,
			message: { message_id: messageId, date: 0, chat, from },
		},
	};
}

function sentMessages(sent: SentCall[]): SentCall[] {
	return sent.filter((call) => call.method === "sendMessage");
}

/** Новый вход без метки: сначала согласие на ПДн, затем главное меню. */
async function openMenu(bot: {
	handleUpdate: (update: unknown) => Promise<unknown>;
}) {
	await bot.handleUpdate(commandUpdate("/start"));
	await bot.handleUpdate(callbackUpdate("consent_agree", 90));
}

test.each([true, false])(
	"миграция сессии Telegram: bookPreorder=%s",
	async (legacy) => {
		const initial: ConsultationSession = {
			step: "name",
			scenario: { step: "phone", flow: "consult" },
			source: "VK",
		};
		const legacySession = { ...initial, bookPreorder: { step: "done" } };
		let stored: ConsultationSession = legacy ? legacySession : initial;
		const { bot, sent } = makeBot({
			read: () => stored,
			write: (_key, value) => {
				stored = value;
			},
			delete: () => {},
		});

		await bot.handleUpdate(textUpdate("+7 999 123-45-67"));

		if (legacy) {
			// Без коннектора подтверждения передачи нет.
			expect(sentMessages(sent)).toEqual([]);
			expect(stored).toEqual({
				step: "name",
				source: "VK",
			});
		} else {
			expect(sentMessages(sent).map((call) => call.payload.text)).toEqual([
				t.name_question,
			]);
			expect(stored.scenario?.step).toBe("name");
		}
	},
);

describe("телеграм-бот: /start", () => {
	test("сохраняет время события /start из Telegram в секундах", async () => {
		const { bot } = makeBot();
		const update = commandUpdate("/start SCHOOL_ym1234567890");
		update.message.date = 1792497600;
		saveYandexMetrikaMessengerVisitor.mockClear();
		await bot.handleUpdate(update);
		expect(saveYandexMetrikaMessengerVisitor).toHaveBeenCalledWith(
			"telegram",
			"100",
			{ clientId: "1234567890", yclid: undefined },
			new Date(1792497600000),
		);
	});

	test("новый вход без метки отправляет согласие на обработку ПДн", async () => {
		const { bot, sent } = makeBot();
		await bot.handleUpdate(commandUpdate("/start"));

		const messages = sentMessages(sent);
		expect(messages.map((m) => m.payload.text)).toEqual([t.consent_text]);
		const keyboard = messages[0]?.payload.reply_markup?.inline_keyboard;
		expect(
			keyboard?.flat().map((b: { callback_data: string }) => b.callback_data),
		).toEqual(["consent_agree", "consent_decline"]);
	});

	test("отвечает, не дожидаясь сбора профиля (getChat завис)", async () => {
		const { bot, sent } = makeBot();
		bot.api.config.use((prev, method, payload, signal) =>
			method === "getChat"
				? new Promise(() => {})
				: prev(method, payload, signal),
		);

		const handled = await Promise.race([
			bot.handleUpdate(commandUpdate("/start")).then(() => true),
			new Promise<false>((resolve) => setTimeout(() => resolve(false), 1_000)),
		]);

		expect(handled).toBe(true);
		expect(sentMessages(sent).map((m) => m.payload.text)).toEqual([
			t.consent_text,
		]);
	});

	test("/start с utm-меткой тоже запускает сценарий", async () => {
		const { bot, sent } = makeBot();
		await bot.handleUpdate(
			commandUpdate("/start utm_source=google&utm_campaign=test"),
		);
		expect(sentMessages(sent).length).toBe(1);
	});

	test("открытый гайд выдаётся сразу после выбора в меню, без анкеты", async () => {
		const { bot, sent } = makeBot();
		await openMenu(bot);
		await bot.handleUpdate(callbackUpdate("sc_guide", 2));

		const texts = sentMessages(sent).map((m) => m.payload.text);
		expect(texts).toEqual([
			t.consent_text,
			t.welcome,
			t.guide_text,
			t.guide_followup,
			t.subscribe_question,
		]);
	});

	test("флоу консультации: подтверждение → имя → телефон → email → заявка и рекламное согласие", async () => {
		const { bot, sent } = makeBot();
		await openMenu(bot);
		await bot.handleUpdate(callbackUpdate("sc_consult", 2));
		await bot.handleUpdate(callbackUpdate("sc_confirm", 3));
		await bot.handleUpdate(textUpdate("Анна", 4));
		await bot.handleUpdate(textUpdate("+7 999 123-45-67", 5));
		await bot.handleUpdate(textUpdate("anna@example.com", 6));

		const texts = sentMessages(sent).map((m) => m.payload.text);
		expect(texts[0]).toBe(t.consent_text);
		expect(texts[1]).toBe(t.welcome);
		expect(texts[2]).toBe(t.consult_intro);
		expect(texts[3]).toBe(t.name_question);
		expect(texts[4]).toBe(t.consult_phone_question);
		expect(texts[5]).toBe(t.consult_email_question);
		expect(texts[6]).toBe(t.consult_success);
		expect(texts[7]).toBe(t.book_fragment_after_application);
		expect(texts[8]).toBe(t.subscribe_question);
	});
});

describe("телеграм-бот: кнопки старого сценария", () => {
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
			const { bot, sent } = makeBot(undefined, background);
			const started = Date.now();
			await bot.handleUpdate(callbackUpdate("start_consultation"));
			expect(Date.now() - started).toBeLessThan(2_100);
			expect(sentMessages(sent).map((m) => m.payload.text)).toEqual([
				t.consent_text,
			]);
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
			const { bot, sent } = makeBot(undefined, background);
			const started = Date.now();
			await bot.handleUpdate(callbackUpdate("start_consultation"));
			expect(Date.now() - started).toBeLessThan(2_100);
			expect(sentMessages(sent).map((m) => m.payload.text)).toEqual([
				t.consent_text,
			]);
			expect(getBitrixCrmLink.mock.calls.length).toBe(1);
		} finally {
			getBitrixCrmLink.mockImplementation(() => Promise.resolve(null));
		}
	});

	test("«Записаться на консультацию» открывает согласие на ПДн", async () => {
		const { bot, sent } = makeBot();
		await bot.handleUpdate(callbackUpdate("start_consultation"));

		expect(sent.some((c) => c.method === "answerCallbackQuery")).toBe(true);
		expect(sentMessages(sent).map((m) => m.payload.text)).toEqual([
			t.consent_text,
		]);
	});

	test("старое согласие без активного сценария показывает согласие заново", async () => {
		const { bot, sent } = makeBot();
		getBitrixCrmLink.mockClear();
		await bot.handleUpdate(callbackUpdate("consent_agree"));
		expect(getBitrixCrmLink).not.toHaveBeenCalled();
		expect(sentMessages(sent).map((m) => m.payload.text)).toEqual([
			t.consent_text,
		]);
	});

	test("повторный тап по старому согласию не сбрасывает ушедший вперёд сценарий", async () => {
		const { bot, sent } = makeBot();
		await bot.handleUpdate(commandUpdate("/start"));
		await bot.handleUpdate(callbackUpdate("sc_guide", 2));
		await bot.handleUpdate(callbackUpdate("consent_agree", 3, 777));
		const before = sentMessages(sent).length;
		// клиент снова жмёт кнопку из нового сообщения (другой message_id) —
		// сценарий уже на следующем шаге, экран согласия показывать нельзя
		await bot.handleUpdate(callbackUpdate("consent_agree", 4));
		expect(sentMessages(sent).length).toBe(before);
	});

	test("несколько нажатий по кнопкам одного сообщения — засчитано только первое", async () => {
		const { bot, sent } = makeBot();
		await bot.handleUpdate(commandUpdate("/start"));
		await bot.handleUpdate(callbackUpdate("sc_consult", 2, 4242));
		const afterFirst = sentMessages(sent).length;
		await bot.handleUpdate(callbackUpdate("sc_consult", 3, 4242));
		await bot.handleUpdate(callbackUpdate("sc_guide", 4, 4242));
		expect(sentMessages(sent).length).toBe(afterFirst);
		// но на повторный тап приходит ответ на callback — «часики» гаснут
		expect(
			sent.filter((c) => c.method === "answerCallbackQuery").length,
		).toBeGreaterThanOrEqual(3);
	});

	test("отказ от согласия без активного сценария молча игнорируется", async () => {
		const { bot, sent } = makeBot();
		await bot.handleUpdate(callbackUpdate("consent_decline"));
		expect(sent.some((c) => c.method === "answerCallbackQuery")).toBe(true);
		expect(sentMessages(sent)).toEqual([]);
	});
});

describe("телеграм-бот: журнал сообщений (bot_messages)", () => {
	test("логирует входящие и исходящие на каждом шаге флоу консультации", async () => {
		const { bot } = makeBot();
		await openMenu(bot);
		await bot.handleUpdate(callbackUpdate("sc_consult", 2));
		await bot.handleUpdate(callbackUpdate("sc_confirm", 3));
		await bot.handleUpdate(textUpdate("Анна", 4));
		await bot.handleUpdate(textUpdate("+7 999 123-45-67", 5));
		await bot.handleUpdate(textUpdate("anna@example.com", 6));

		const calls = insertBotMessage.mock.calls.map(([entry]) => entry);
		for (const entry of calls) {
			expect(entry.messenger).toBe("telegram");
			expect(entry.userId).toBe("100");
			expect(entry.source).toBe("scenario");
		}

		expect(calls.map((e) => e.direction)).toEqual([
			"in",
			"out",
			"in",
			"out",
			"in",
			"out",
			"in",
			"out",
			"in",
			"out",
			"in",
			"out",
			"in",
			"out",
			"out",
			"out",
		]);

		const texts = calls.map((e) => e.text);
		expect(texts[0]).toBe("/start");
		expect(texts[1]).toBe(t.consent_text);
		expect(texts[2]).toBe(t.btn_consent_agree);
		expect(texts[3]).toBe(t.welcome);
		expect(texts[4]).toBe(t.btn_consult);
		expect(texts[5]).toBe(t.consult_intro);
		expect(texts[6]).toBe(t.btn_confirm_consult);
		expect(texts[7]).toBe(t.name_question);
		expect(texts[8]).toBe("Анна");
		expect(texts[9]).toBe(t.consult_phone_question);
		expect(texts[10]).toBe("+7 999 123-45-67");
		expect(texts[11]).toBe(t.consult_email_question);
		expect(texts[12]).toBe("anna@example.com");
		expect(texts[13]).toBe(t.consult_success);
		expect(texts[14]).toBe(t.book_fragment_after_application);
		expect(texts[15]).toBe(t.subscribe_question);
	});

	test("кнопка запускает журнал с человекочитаемой подписью, а не с кодом action", async () => {
		const { bot } = makeBot();
		await openMenu(bot);
		await bot.handleUpdate(callbackUpdate("sc_guide", 2));

		const inbound = insertBotMessage.mock.calls
			.map(([entry]) => entry)
			.filter((e) => e.direction === "in");
		expect(inbound.map((e) => e.text)).toEqual([
			"/start",
			t.btn_consent_agree,
			t.btn_guide,
		]);
	});
});

const openLine = (text: string) => ({
	messenger: "telegram",
	userId: 1,
	chatId: 1,
	text,
});

describe("фоновая очередь бота", () => {
	test("пересылает в Открытую линию по порядку; waitForOpenLine ждёт пересылку", async () => {
		const delivered: string[] = [];
		let release = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const queue = createBotBackgroundQueue({
			runTask: async (task) => {
				if (task.type !== "openline") return;
				if (task.data.text === "первое") await gate;
				delivered.push(task.data.text);
			},
		});

		queue.mirrorToOpenLine("telegram:1", "send", openLine("первое"));
		queue.mirrorToOpenLine("telegram:1", "send", openLine("второе"));
		let waited = false;
		const wait = queue.waitForOpenLine("telegram:1").then(() => {
			waited = true;
		});
		await Bun.sleep(10);
		expect(delivered).toEqual([]);
		expect(waited).toBe(false);

		release();
		await wait;
		expect(delivered).toEqual(["первое", "второе"]);
	});

	test("неудачную пересылку ставит на повтор в Hatchet с исходными id и временем", async () => {
		const enqueued: BotBackgroundTask[] = [];
		const queue = createBotBackgroundQueue({
			runTask: () => Promise.reject(new Error("Bitrix недоступен")),
			enqueue: async (task) => {
				enqueued.push(task);
			},
		});

		queue.mirrorToOpenLine("telegram:1", "send", openLine("привет"));
		await queue.drain(1_000);

		expect(enqueued).toHaveLength(1);
		const task = enqueued[0];
		if (task?.type !== "openline") throw new Error("ожидалась задача openline");
		expect(task.data.date).toBeNumber();
		expect(task.data.externalId).toStartWith("telegram-1-");
	});

	test("анализ идёт после пересылки чата: в Hatchet, а без него — в процессе", async () => {
		const ran: string[] = [];
		const runTask = async (task: BotBackgroundTask) => {
			ran.push(task.type);
		};
		const analysis = {
			type: "triage" as const,
			chatKey: "telegram:1",
			message: { messenger: "telegram", userId: "1", text: "текст" },
		};

		const withHatchet = createBotBackgroundQueue({
			runTask,
			enqueue: async (task) => {
				ran.push(`hatchet:${task.type}`);
			},
		});
		withHatchet.mirrorToOpenLine("telegram:1", "send", openLine("текст"));
		withHatchet.analyze(analysis);
		await withHatchet.drain(1_000);
		expect(ran).toEqual(["openline", "hatchet:triage"]);

		ran.length = 0;
		const withoutHatchet = createBotBackgroundQueue({
			runTask,
			enqueue: () => Promise.reject(new Error("Hatchet недоступен")),
		});
		withoutHatchet.mirrorToOpenLine("telegram:1", "send", openLine("текст"));
		withoutHatchet.analyze(analysis);
		await withoutHatchet.drain(1_000);
		expect(ran).toEqual(["openline", "triage"]);
	});

	test("бот отвечает на шаге сценария, не дожидаясь Открытой линии", async () => {
		const background = createBotBackgroundQueue({
			runTask: () => new Promise(() => {}),
		});
		const { bot, sent } = makeBot(undefined, background);
		await openMenu(bot);
		await bot.handleUpdate(callbackUpdate("sc_consult", 2));
		await bot.handleUpdate(callbackUpdate("sc_confirm", 3));

		const handled = await Promise.race([
			bot.handleUpdate(textUpdate("Анна", 4)).then(() => true),
			new Promise<false>((resolve) => setTimeout(() => resolve(false), 1_000)),
		]);

		expect(handled).toBe(true);
		expect(sentMessages(sent).at(-1)?.payload.text).toBe(
			t.consult_phone_question,
		);
	});
});

describe("телеграм-бот: сбои Bot API", () => {
	const apiError = (code: number, description: string) =>
		new GrammyError(
			`Call failed! (${code}: ${description})`,
			{ ok: false, error_code: code, description, parameters: {} },
			"test",
			{},
		);

	test("устаревший callback_query не роняет обработку кнопки", async () => {
		const { bot, sent } = makeBot(undefined, undefined, (method) => {
			if (method === "answerCallbackQuery") {
				throw apiError(400, "Bad Request: query is too old");
			}
		});

		await bot.handleUpdate(callbackUpdate("start_consultation"));

		expect(sentMessages(sent).map((m) => m.payload.text)).toEqual([
			t.consent_text,
		]);
	});

	test("сетевой сбой sendMessage: handleUpdate не отклоняется, повтора без Markdown нет", async () => {
		let failures = 0;
		const { bot, sent } = makeBot(undefined, undefined, (method) => {
			if (method === "sendMessage" && failures++ === 0) {
				throw new HttpError("Network request for 'sendMessage' failed!", {});
			}
		});

		await expect(
			bot.handleUpdate(callbackUpdate("start_consultation")),
		).resolves.toBeUndefined();
		// ответ об ошибке уходит «в фоне» (void ctx.reply)
		await new Promise((resolve) => setTimeout(resolve, 0));

		const texts = sentMessages(sent).map((m) => m.payload.text);
		expect(texts).toEqual([
			t.consent_text,
			"⚠️ Что-то пошло не так. Попробуйте ещё раз или напишите /start.",
		]);
	});

	test("ошибка разбора Markdown: повторная отправка обычным текстом", async () => {
		let failures = 0;
		const { bot, sent } = makeBot(undefined, undefined, (method) => {
			if (method === "sendMessage" && failures++ === 0) {
				throw apiError(400, "Bad Request: can't parse entities: bad markup");
			}
		});

		await bot.handleUpdate(callbackUpdate("start_consultation"));

		const messages = sentMessages(sent);
		expect(messages).toHaveLength(2);
		expect(messages[0]?.payload.parse_mode).toBe("Markdown");
		expect(messages[1]?.payload.parse_mode).toBeUndefined();
		expect(messages[1]?.payload.text).toBe(t.consent_text);
	});
});

describe("PDF-гайд в Telegram", () => {
	function fakeApi(failDocument = false) {
		const calls: Array<{ method: string; args: unknown[] }> = [];
		const api = {
			sendMessage: async (...args: unknown[]) => {
				calls.push({ method: "sendMessage", args });
				return { message_id: 1 };
			},
			sendDocument: async (...args: unknown[]) => {
				calls.push({ method: "sendDocument", args });
				if (failDocument) throw new Error("boom");
				return { message_id: 2 };
			},
			editMessageReplyMarkup: async (...args: unknown[]) => {
				calls.push({ method: "editMessageReplyMarkup", args });
				return true;
			},
			// biome-ignore lint/suspicious/noExplicitAny: урезанный Api для теста
		} as any;
		return { api, calls };
	}

	test("после текста шага документом уходят байты PDF гайда, а не ссылка", async () => {
		const realFetch = globalThis.fetch;
		const requested: string[] = [];
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			requested.push(String(input));
			return new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]));
		}) as typeof fetch;
		try {
			const { api, calls } = fakeApi();
			await sendTelegramScenarioMessage(api, 100, {
				text: "держите гайд",
				guide: true,
				guideId: "g1",
			});
			expect(calls.map((c) => c.method)).toEqual([
				"sendMessage",
				"sendDocument",
			]);
			expect(requested).toEqual([
				"https://dash.test/api/guide-file/g1/guide.pdf",
			]);
			expect(calls[1]?.args[1]).toBeInstanceOf(InputFile);
			expect(insertBotMessage).toHaveBeenCalledWith(
				expect.objectContaining({
					kind: "file",
					mediaS3Key: "bot/guide/test-guide.pdf",
					mediaMimeType: "application/pdf",
					mediaFileName: "guide.pdf",
				}),
			);
		} finally {
			globalThis.fetch = realFetch;
		}
	});

	test("при недоступности источника PDF кнопка заменяется на независимую ссылку", async () => {
		const realFetch = globalThis.fetch;
		globalThis.fetch = (async () =>
			new Response("missing", { status: 500 })) as typeof fetch;
		try {
			const directUrl = "https://dash.test/api/guide-file/active/guide.pdf";
			const fallbackUrl = "https://guides.example.test/fallback.pdf";
			const { api, calls } = fakeApi();
			await sendTelegramScenarioMessage(api, 100, {
				text: "держите гайд",
				guide: true,
				guideFile: {
					url: directUrl,
					name: "guide.pdf",
					s3Key: "bot/guide/test-guide.pdf",
				},
				guideFallback: { label: "Открыть гайд", url: fallbackUrl },
				buttons: [[{ label: "Открыть гайд", url: directUrl }]],
			});

			expect(calls.map((c) => c.method)).toEqual([
				"sendMessage",
				"editMessageReplyMarkup",
			]);
			const options = calls[1]?.args[2] as {
				reply_markup?: { inline_keyboard?: Array<Array<{ url?: string }>> };
			};
			expect(options.reply_markup?.inline_keyboard?.[0]?.[0]?.url).toBe(
				fallbackUrl,
			);
		} finally {
			globalThis.fetch = realFetch;
		}
	});

	test("без флага guide документ не отправляется", async () => {
		const { api, calls } = fakeApi();
		await sendTelegramScenarioMessage(api, 100, { text: "привет" });
		expect(calls.map((c) => c.method)).toEqual(["sendMessage"]);
	});

	test("сбой отправки файла не ломает шаг сценария и сохраняет прямую кнопку", async () => {
		const realFetch = globalThis.fetch;
		globalThis.fetch = (async () =>
			new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]))) as typeof fetch;
		try {
			const directUrl = "https://dash.test/api/guide-file/active/guide.pdf";
			const { api, calls } = fakeApi(true);
			await sendTelegramScenarioMessage(api, 100, {
				text: "держите гайд",
				guide: true,
				guideFile: { url: directUrl, name: "guide.pdf" },
				guideFallback: {
					label: "Открыть гайд",
					url: "https://guides.example.test/fallback.pdf",
				},
				buttons: [[{ label: "Открыть гайд", url: directUrl }]],
			});
			expect(calls.map((c) => c.method)).toEqual([
				"sendMessage",
				"sendDocument",
			]);
		} finally {
			globalThis.fetch = realFetch;
		}
	});
});

test("BOOK_VK остаётся кампанией, book — целевой меткой", async () => {
	const { resolveBotStart } = await import("./scenario/marketing-campaign");
	expect(await resolveBotStart("BOOK_VK")).toEqual({
		utm: { campaign: "BOOK", source: "VK" },
	});
	expect(await resolveBotStart("book")).toEqual({ target: { flow: "book" } });
});
test("без ручной переписки отправляет уведомление о передаче оператору", async () => {
	let stored: ConsultationSession = { step: "name" };
	const { bot, sent } = makeBot(
		{
			read: () => stored,
			write: (_, value) => {
				stored = value;
			},
			delete: () => {},
		},
		createBotBackgroundQueue({ runTask: async () => true }),
	);

	await bot.handleUpdate(textUpdate("Не смогу прийти"));

	expect(sentMessages(sent).map((call) => call.payload.text)).toEqual([
		t.operator_handoff,
	]);
	expect(hasManualOperatorReply).toHaveBeenCalledWith("telegram", "100");
	expect(stored.operatorMode).toBe(true);
});

test("не отправляет уведомление о передаче, если оператор уже писал в диалог", async () => {
	manualOperatorReply = true;
	let stored: ConsultationSession = { step: "name" };
	const { bot, sent } = makeBot(
		{
			read: () => stored,
			write: (_, value) => {
				stored = value;
			},
			delete: () => {},
		},
		createBotBackgroundQueue({ runTask: async () => true }),
	);

	await bot.handleUpdate(textUpdate("Не смогу прийти"));

	expect(sentMessages(sent)).toEqual([]);
	expect(stored.operatorMode).toBe(true);
});

test("сбой уведомления не отменяет передачу оператору", async () => {
	let stored: ConsultationSession = { step: "name" };
	const { bot } = makeBot(
		{
			read: () => stored,
			write: (_, value) => {
				stored = value;
			},
			delete: () => {},
		},
		createBotBackgroundQueue({ runTask: async () => true }),
		(method) => {
			if (method === "sendMessage") throw new Error("offline");
		},
	);
	await bot.handleUpdate(textUpdate("Вопрос?"));
	expect(stored.operatorMode).toBe(true);
});
