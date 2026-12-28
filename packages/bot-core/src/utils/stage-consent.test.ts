import { describe, expect, test } from "bun:test";
import { DEFAULT_SCENARIO_TEXTS } from "../scenario/texts";
import type { RedisClient } from "../storage/redis";
import type { DealConsentOutboxEntry } from "./bitrix/sources";
import {
	CONSENT_ADS_FIELD,
	CONSENT_OFFER_FIELD,
	getPendingStageDeal,
	handleStageConsentClick,
	handleStageConsentTextReply,
	isStageConsentAffirmativeText,
	parseStageConsentPayload,
	removePendingStageDeal,
	setPendingStageDeal,
	stageConsentWhatsappText,
	toInlineKeyboard,
} from "./stage-consent";

class MemoryRedis {
	values = new Map<string, unknown>();
	sets = new Map<string, Set<unknown>>();
	outbox: DealConsentOutboxEntry[] = [];
	failOutbox = false;
	failAdsAt: "claim" | "outbox" | null = null;

	async get<T>(key: string): Promise<T | null> {
		return (this.values.get(key) as T | undefined) ?? null;
	}

	async set(
		key: string,
		value: unknown,
		options: { nx?: boolean } = {},
	): Promise<"OK" | null> {
		if (options.nx && this.values.has(key)) return null;
		this.values.set(key, value);
		return "OK";
	}

	async del(...keys: string[]): Promise<number> {
		let deleted = 0;
		for (const key of keys) {
			deleted += Number(this.values.delete(key));
			deleted += Number(this.sets.delete(key));
		}
		return deleted;
	}

	async sadd(key: string, ...members: unknown[]): Promise<number> {
		if (this.failAdsAt === "claim" && members.includes("ads")) {
			throw new Error("Redis unavailable");
		}
		const set = this.sets.get(key) ?? new Set();
		const before = set.size;
		for (const member of members) set.add(member);
		this.sets.set(key, set);
		return set.size - before;
	}

	async srem(key: string, ...members: unknown[]): Promise<number> {
		const set = this.sets.get(key);
		if (!set) return 0;
		let removed = 0;
		for (const member of members) removed += Number(set.delete(member));
		return removed;
	}

	async smembers<T>(key: string): Promise<T[]> {
		return [...(this.sets.get(key) ?? [])] as T[];
	}

	async expire(): Promise<number> {
		return 1;
	}

	async zadd(
		_key: string,
		entry: { member: DealConsentOutboxEntry },
	): Promise<number> {
		if (
			this.failOutbox ||
			(this.failAdsAt === "outbox" && entry.member.field === CONSENT_ADS_FIELD)
		) {
			throw new Error("Redis unavailable");
		}
		this.outbox.push(entry.member);
		return 1;
	}

	async eval(
		_script: string,
		keys: string[],
		args: unknown[],
	): Promise<number> {
		const key = keys[0];
		if (key && this.values.get(key) === args[0]) {
			this.values.delete(key);
			return 1;
		}
		return 0;
	}
}

function redis(memory: MemoryRedis): RedisClient {
	return memory as unknown as RedisClient;
}

describe("stage consent", () => {
	test("строит общие подписи и payload с идентификатором сделки", () => {
		const keyboard = toInlineKeyboard(
			["stage_ads_agree", "stage_ads_decline"],
			42,
			DEFAULT_SCENARIO_TEXTS,
		);

		expect(keyboard).toEqual([
			[
				{
					label: DEFAULT_SCENARIO_TEXTS.btn_stage_consent_ads_agree,
					action: "stage_ads_agree:42",
				},
				{
					label: DEFAULT_SCENARIO_TEXTS.btn_stage_consent_ads_decline,
					action: "stage_ads_decline:42",
				},
			],
		]);
		expect(parseStageConsentPayload("stage_ads_agree:42")).toEqual({
			action: "stage_ads_agree",
			dealId: 42,
		});
		expect(parseStageConsentPayload("stage_ads_agree")).toBeNull();
	});

	test("игнорирует кнопку от сделки, которая больше не ожидается", async () => {
		const memory = new MemoryRedis();
		await setPendingStageDeal(redis(memory), "telegram", 7, 43);

		const result = await handleStageConsentClick(
			redis(memory),
			"telegram",
			7,
			42,
			"stage_offer_agree",
			DEFAULT_SCENARIO_TEXTS,
		);

		expect(result).toBeNull();
		expect(memory.outbox).toHaveLength(0);
	});

	test("хранит независимые ожидания согласия для нескольких сделок", async () => {
		const memory = new MemoryRedis();
		await setPendingStageDeal(redis(memory), "max", 7, 42);
		await setPendingStageDeal(redis(memory), "max", 7, 43);

		const result = await handleStageConsentClick(
			redis(memory),
			"max",
			7,
			42,
			"stage_consent_agree",
			DEFAULT_SCENARIO_TEXTS,
		);

		expect(result?.replyText).toBe(DEFAULT_SCENARIO_TEXTS.stage_consent_agreed);
		expect(memory.outbox).toEqual([
			expect.objectContaining({ dealId: 42, field: CONSENT_OFFER_FIELD }),
			expect.objectContaining({ dealId: 42, field: CONSENT_ADS_FIELD }),
		]);
		expect(await getPendingStageDeal(redis(memory), "max", 7)).toBe(43);
	});

	test("удаление неудачного второго ожидания сохраняет первое", async () => {
		const memory = new MemoryRedis();
		await setPendingStageDeal(redis(memory), "max", 7, 42);
		await setPendingStageDeal(redis(memory), "max", 7, 43);

		await removePendingStageDeal(redis(memory), "max", 7, 43);

		expect(await getPendingStageDeal(redis(memory), "max", 7)).toBe(42);
		const result = await handleStageConsentClick(
			redis(memory),
			"max",
			7,
			42,
			"stage_consent_agree",
			DEFAULT_SCENARIO_TEXTS,
		);
		expect(result?.replyText).toBe(DEFAULT_SCENARIO_TEXTS.stage_consent_agreed);
	});

	test("сохраняет оба согласия в outbox и удаляет завершённую привязку", async () => {
		const memory = new MemoryRedis();
		await setPendingStageDeal(redis(memory), "telegram", 7, 42);

		await handleStageConsentClick(
			redis(memory),
			"telegram",
			7,
			42,
			"stage_offer_agree",
			DEFAULT_SCENARIO_TEXTS,
		);
		expect(await getPendingStageDeal(redis(memory), "telegram", 7)).toBe(42);

		await handleStageConsentClick(
			redis(memory),
			"telegram",
			7,
			42,
			"stage_ads_agree",
			DEFAULT_SCENARIO_TEXTS,
		);

		expect(memory.outbox).toEqual([
			expect.objectContaining({ dealId: 42, field: CONSENT_OFFER_FIELD }),
			expect.objectContaining({ dealId: 42, field: CONSENT_ADS_FIELD }),
		]);
		expect(await getPendingStageDeal(redis(memory), "telegram", 7)).toBeNull();
	});

	test("не возвращает успешный результат при сбое durable-записи", async () => {
		const memory = new MemoryRedis();
		memory.failOutbox = true;
		await setPendingStageDeal(redis(memory), "max", 7, 42);

		expect(
			handleStageConsentClick(
				redis(memory),
				"max",
				7,
				42,
				"stage_offer_agree",
				DEFAULT_SCENARIO_TEXTS,
			),
		).rejects.toThrow("Redis unavailable");
	});

	test("повторное нажатие той же кнопки не записывает согласие ещё раз", async () => {
		const memory = new MemoryRedis();
		await setPendingStageDeal(redis(memory), "max", 7, 42);
		const click = () =>
			handleStageConsentClick(
				redis(memory),
				"max",
				7,
				42,
				"stage_offer_agree",
				DEFAULT_SCENARIO_TEXTS,
			);

		expect(await click()).toEqual({
			replyText: DEFAULT_SCENARIO_TEXTS.stage_consent_offer_agreed,
			resendAdsQuestion: false,
		});
		expect(await click()).toBeNull();
		expect(memory.outbox).toHaveLength(1);
		expect(await getPendingStageDeal(redis(memory), "max", 7)).toBe(42);
	});

	test("после сбоя записи согласие можно нажать снова", async () => {
		const memory = new MemoryRedis();
		await setPendingStageDeal(redis(memory), "max", 7, 42);
		memory.failOutbox = true;
		const click = () =>
			handleStageConsentClick(
				redis(memory),
				"max",
				7,
				42,
				"stage_ads_agree",
				DEFAULT_SCENARIO_TEXTS,
			);

		await expect(click()).rejects.toThrow("Redis unavailable");
		memory.failOutbox = false;
		expect(await click()).not.toBeNull();
		expect(memory.outbox).toHaveLength(1);
	});

	test("отказ от рассылки: переспрашивает один раз, дальше игнорирует повторы", async () => {
		const memory = new MemoryRedis();
		await setPendingStageDeal(redis(memory), "max", 7, 42);
		const decline = () =>
			handleStageConsentClick(
				redis(memory),
				"max",
				7,
				42,
				"stage_ads_decline",
				DEFAULT_SCENARIO_TEXTS,
			);

		expect((await decline())?.resendAdsQuestion).toBe(true);
		expect((await decline())?.resendAdsQuestion).toBe(false);
		expect(await decline()).toBeNull();
		expect(memory.outbox).toHaveLength(2);
	});

	test("отказ после согласия на рассылку игнорируется", async () => {
		const memory = new MemoryRedis();
		await setPendingStageDeal(redis(memory), "max", 7, 42);
		await handleStageConsentClick(
			redis(memory),
			"max",
			7,
			42,
			"stage_ads_agree",
			DEFAULT_SCENARIO_TEXTS,
		);

		expect(
			await handleStageConsentClick(
				redis(memory),
				"max",
				7,
				42,
				"stage_ads_decline",
				DEFAULT_SCENARIO_TEXTS,
			),
		).toBeNull();
		expect(memory.outbox).toHaveLength(1);
	});

	test("после сбоя записи первого отказа бот всё равно переспросит", async () => {
		const memory = new MemoryRedis();
		await setPendingStageDeal(redis(memory), "max", 7, 42);
		const decline = () =>
			handleStageConsentClick(
				redis(memory),
				"max",
				7,
				42,
				"stage_ads_decline",
				DEFAULT_SCENARIO_TEXTS,
			);

		memory.failOutbox = true;
		await expect(decline()).rejects.toThrow("Redis unavailable");
		memory.failOutbox = false;
		expect((await decline())?.resendAdsQuestion).toBe(true);
	});

	test("после сбоя записи окончательного отказа его можно нажать снова", async () => {
		const memory = new MemoryRedis();
		await setPendingStageDeal(redis(memory), "max", 7, 42);
		const decline = () =>
			handleStageConsentClick(
				redis(memory),
				"max",
				7,
				42,
				"stage_ads_decline",
				DEFAULT_SCENARIO_TEXTS,
			);

		await decline();
		memory.failOutbox = true;
		await expect(decline()).rejects.toThrow("Redis unavailable");
		memory.failOutbox = false;
		expect((await decline())?.resendAdsQuestion).toBe(false);
		expect(memory.outbox).toHaveLength(2);
	});

	test("единая кнопка записывает оба согласия и отпускает привязку", async () => {
		const memory = new MemoryRedis();
		await setPendingStageDeal(redis(memory), "max", 7, 42);
		const click = () =>
			handleStageConsentClick(
				redis(memory),
				"max",
				7,
				42,
				"stage_consent_agree",
				DEFAULT_SCENARIO_TEXTS,
			);

		expect(await click()).toEqual({
			replyText: DEFAULT_SCENARIO_TEXTS.stage_consent_agreed,
			resendAdsQuestion: false,
		});
		expect(memory.outbox).toEqual([
			expect.objectContaining({ dealId: 42, field: CONSENT_OFFER_FIELD }),
			expect.objectContaining({ dealId: 42, field: CONSENT_ADS_FIELD }),
		]);
		expect(await getPendingStageDeal(redis(memory), "max", 7)).toBeNull();

		// Повторное нажатие той же кнопки ничего не записывает.
		expect(await click()).toBeNull();
		expect(memory.outbox).toHaveLength(2);
	});

	test("единая кнопка дописывает недостающее согласие после старой кнопки", async () => {
		const memory = new MemoryRedis();
		await setPendingStageDeal(redis(memory), "max", 7, 42);
		await handleStageConsentClick(
			redis(memory),
			"max",
			7,
			42,
			"stage_offer_agree",
			DEFAULT_SCENARIO_TEXTS,
		);

		const result = await handleStageConsentClick(
			redis(memory),
			"max",
			7,
			42,
			"stage_consent_agree",
			DEFAULT_SCENARIO_TEXTS,
		);

		expect(result?.replyText).toBe(DEFAULT_SCENARIO_TEXTS.stage_consent_agreed);
		expect(memory.outbox).toEqual([
			expect.objectContaining({ dealId: 42, field: CONSENT_OFFER_FIELD }),
			expect.objectContaining({ dealId: 42, field: CONSENT_ADS_FIELD }),
		]);
		expect(await getPendingStageDeal(redis(memory), "max", 7)).toBeNull();
	});

	test("после сбоя записи единую кнопку можно нажать снова", async () => {
		const memory = new MemoryRedis();
		await setPendingStageDeal(redis(memory), "max", 7, 42);
		const click = () =>
			handleStageConsentClick(
				redis(memory),
				"max",
				7,
				42,
				"stage_consent_agree",
				DEFAULT_SCENARIO_TEXTS,
			);

		memory.failOutbox = true;
		await expect(click()).rejects.toThrow("Redis unavailable");
		memory.failOutbox = false;
		expect(await click()).not.toBeNull();
		expect(memory.outbox).toHaveLength(2);
	});

	test.each(["claim", "outbox"] as const)(
		"после сбоя %s для рассылки повтор сохраняет первое время оферты",
		async (failAdsAt) => {
			const memory = new MemoryRedis();
			await setPendingStageDeal(redis(memory), "max", 7, 42);
			const click = () =>
				handleStageConsentClick(
					redis(memory),
					"max",
					7,
					42,
					"stage_consent_agree",
					DEFAULT_SCENARIO_TEXTS,
				);

			memory.failAdsAt = failAdsAt;
			await expect(click()).rejects.toThrow("Redis unavailable");
			expect(memory.outbox).toEqual([
				expect.objectContaining({ dealId: 42, field: CONSENT_OFFER_FIELD }),
			]);
			const firstOffer = { ...memory.outbox[0] };
			expect(await getPendingStageDeal(redis(memory), "max", 7)).toBe(42);

			memory.failAdsAt = null;
			expect((await click())?.replyText).toBe(
				DEFAULT_SCENARIO_TEXTS.stage_consent_agreed,
			);
			expect(memory.outbox).toEqual([
				firstOffer,
				expect.objectContaining({ dealId: 42, field: CONSENT_ADS_FIELD }),
			]);
			expect(await getPendingStageDeal(redis(memory), "max", 7)).toBeNull();
		},
	);

	test("whatsapp-текст превращает markdown-ссылки в URL и просит текстовый ответ", () => {
		const text = stageConsentWhatsappText(DEFAULT_SCENARIO_TEXTS);

		expect(text).not.toContain("[Публичной офертой]");
		expect(text).toContain(
			"Публичной офертой: https://psi-opora.ru/oferta-kurs-rod/",
		);
		expect(text).toContain(
			`отправьте в ответ слово «${DEFAULT_SCENARIO_TEXTS.btn_stage_consent_agree}»`,
		);
	});

	test.each(["Согласен", "согласна!", "  Я согласен  ", "«Согласен»"])(
		"принимает явное текстовое согласие: %s",
		(answer) => {
			expect(
				isStageConsentAffirmativeText(
					answer,
					DEFAULT_SCENARIO_TEXTS.btn_stage_consent_agree,
				),
			).toBe(true);
		},
	);

	test.each(["да", "хорошо", "согласен получать", "не согласен"])(
		"не принимает неоднозначный текст как согласие: %s",
		(answer) => {
			expect(
				isStageConsentAffirmativeText(
					answer,
					DEFAULT_SCENARIO_TEXTS.btn_stage_consent_agree,
				),
			).toBe(false);
		},
	);

	test("текстовое согласие из WhatsApp записывает оба согласия по pending-сделке", async () => {
		const memory = new MemoryRedis();
		await setPendingStageDeal(
			redis(memory),
			"whatsapp-personal",
			"79990000000@c.us",
			42,
		);

		const result = await handleStageConsentTextReply(
			redis(memory),
			"whatsapp-personal",
			"79990000000@c.us",
			"Я согласна",
			DEFAULT_SCENARIO_TEXTS,
		);

		expect(result?.replyText).toBe(DEFAULT_SCENARIO_TEXTS.stage_consent_agreed);
		expect(memory.outbox).toEqual([
			expect.objectContaining({ dealId: 42, field: CONSENT_OFFER_FIELD }),
			expect.objectContaining({ dealId: 42, field: CONSENT_ADS_FIELD }),
		]);
		expect(
			await getPendingStageDeal(
				redis(memory),
				"whatsapp-personal",
				"79990000000@c.us",
			),
		).toBeNull();
	});

	test("текстовое согласие без pending-сделки игнорируется", async () => {
		const memory = new MemoryRedis();

		const result = await handleStageConsentTextReply(
			redis(memory),
			"whatsapp-personal",
			"79990000000@c.us",
			"Согласен",
			DEFAULT_SCENARIO_TEXTS,
		);

		expect(result).toBeNull();
		expect(memory.outbox).toHaveLength(0);
	});
});
