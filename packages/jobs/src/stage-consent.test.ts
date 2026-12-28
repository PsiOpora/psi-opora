import { describe, expect, spyOn, test } from "bun:test";
import type { BitrixApi } from "@psi-opora/bitrix-client";
import type { RedisClient } from "@psi-opora/bot-core";
import { DEFAULT_SCENARIO_TEXTS } from "../../bot-core/src/scenario/texts";
import type { BotDeliveryResult, WhatsappTarget } from "./reminders/shared";

process.env.POSTGRES_URL ||= "postgres://localhost:1/postgres";

const { handleStageConsentTrigger } = await import("./stage-consent");

class MemoryRedis {
	values = new Map<string, unknown>();
	sets = new Map<string, Set<unknown>>();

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
		for (const key of keys) deleted += Number(this.values.delete(key));
		return deleted;
	}

	async sadd(key: string, ...members: unknown[]): Promise<number> {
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

function bitrixApi(contact: Record<string, unknown>): BitrixApi {
	return {
		async call<T>(method: string) {
			if (method === "crm.deal.get") {
				return {
					ID: "42",
					CATEGORY_ID: "0",
					STAGE_ID: "UC_WWIO8W",
					CONTACT_ID: "9",
				} as T;
			}
			if (method === "crm.contact.get") return contact as T;
			if (method === "crm.deal.update") return true as T;
			if (method === "crm.timeline.comment.add") return 1 as T;
			throw new Error(`Unexpected method ${method}`);
		},
		async list<T>() {
			return [] as T[];
		},
	};
}

const whatsappTarget: WhatsappTarget = {
	sessionName: "wa_test",
	connectorId: "connector",
	jid: "79990000000@c.us",
};

// Логирование напоминаний fail-open и при отсутствии тестовой БД пишет
// понятную ошибку в console.error — она не относится к проверяемой логике.
spyOn(console, "error").mockImplementation(() => {});

describe("handleStageConsentTrigger", () => {
	test("после сбоя отправки снимает sent-флаг и повторяет попытку", async () => {
		const memory = new MemoryRedis();
		const api = bitrixApi({
			ID: "9",
			IM: [{ VALUE_TYPE: "telegram", VALUE: "12345" }],
		});
		let shouldFail = true;
		let attempts = 0;
		const deps = {
			texts: DEFAULT_SCENARIO_TEXTS,
			resolveWhatsapp: async () => null,
			sendBot: async () => {
				attempts++;
				if (shouldFail) throw new Error("Telegram недоступен");
				return "external-1";
			},
		};

		await expect(
			handleStageConsentTrigger(api, redis(memory), 42, deps),
		).rejects.toThrow("Telegram недоступен");
		expect(memory.values.has("stage-consent:sent:42")).toBe(false);
		expect(memory.values.has("stage-consent:pending:telegram:12345")).toBe(
			false,
		);

		shouldFail = false;
		const result = await handleStageConsentTrigger(
			api,
			redis(memory),
			42,
			deps,
		);
		expect(result.action).toBe("sent");
		expect(attempts).toBe(2);
		expect(memory.values.get("stage-consent:pending:telegram:12345")).toBe(42);
	});

	test("использует bitrix_crm_links, когда IM контакта пустое", async () => {
		const memory = new MemoryRedis();
		const api = bitrixApi({
			ID: "9",
			PHONE: [{ VALUE: "+79990000000" }],
		});
		let botTarget: { messenger: string; userId: string } | null = null;
		let whatsappCalled = false;

		const result = await handleStageConsentTrigger(api, redis(memory), 42, {
			texts: DEFAULT_SCENARIO_TEXTS,
			botTargetDeps: {
				listLinkedTargets: async (contactId) =>
					contactId === "9" ? [{ messenger: "max", userId: "18946171" }] : [],
			},
			resolveWhatsapp: async () => whatsappTarget,
			sendBot: async (messenger, userId) => {
				botTarget = { messenger, userId };
				return "external-max-1";
			},
			sendWhatsapp: async () => {
				whatsappCalled = true;
				return {
					status: "sent",
					messenger: "whatsapp-personal",
					userId: whatsappTarget.jid,
				} satisfies BotDeliveryResult;
			},
		});

		expect(result.action).toBe("sent");
		expect(botTarget).toEqual({ messenger: "max", userId: "18946171" });
		expect(whatsappCalled).toBe(false);
		expect(memory.values.get("stage-consent:pending:max:18946171")).toBe(42);
	});

	test("без Telegram/MAX-ID уходит в WhatsApp и заранее привязывает pending-сделку", async () => {
		const memory = new MemoryRedis();
		const api = bitrixApi({
			ID: "9",
			PHONE: [{ VALUE: "+79990000000" }],
		});
		let pendingAtSend: unknown;
		let sentText = "";
		const result = await handleStageConsentTrigger(api, redis(memory), 42, {
			texts: DEFAULT_SCENARIO_TEXTS,
			resolveWhatsapp: async () => whatsappTarget,
			sendWhatsapp: async (_target, text) => {
				sentText = text;
				pendingAtSend = memory.values.get(
					"stage-consent:pending:whatsapp-personal:79990000000@c.us",
				);
				return {
					status: "sent",
					messenger: "whatsapp-personal",
					userId: whatsappTarget.jid,
				} satisfies BotDeliveryResult;
			},
		});

		expect(result.action).toBe("sent");
		expect(pendingAtSend).toBe(42);
		expect(sentText).toContain("отправьте в ответ слово");
		expect(sentText).not.toContain("[Публичной офертой]");
	});

	test("после сбоя bot target пробует WhatsApp вместо бесконечных повторов в бота", async () => {
		const memory = new MemoryRedis();
		const api = bitrixApi({
			ID: "9",
			IM: [{ VALUE_TYPE: "telegram", VALUE: "12345" }],
			PHONE: [{ VALUE: "+79990000000" }],
		});
		let whatsappText = "";

		const result = await handleStageConsentTrigger(api, redis(memory), 42, {
			texts: DEFAULT_SCENARIO_TEXTS,
			resolveWhatsapp: async () => whatsappTarget,
			sendBot: async () => {
				throw new Error("Forbidden: bot was blocked by the user");
			},
			sendWhatsapp: async (_target, text) => {
				whatsappText = text;
				return {
					status: "sent",
					messenger: "whatsapp-personal",
					userId: whatsappTarget.jid,
				} satisfies BotDeliveryResult;
			},
		});

		expect(result.action).toBe("sent");
		expect(whatsappText).toContain("отправьте в ответ слово");
		expect(memory.values.has("stage-consent:pending:telegram:12345")).toBe(
			false,
		);
		expect(
			memory.values.get(
				"stage-consent:pending:whatsapp-personal:79990000000@c.us",
			),
		).toBe(42);
	});

	test("сбой WhatsApp снимает sent-флаг и pending-привязку", async () => {
		const memory = new MemoryRedis();
		const api = bitrixApi({
			ID: "9",
			PHONE: [{ VALUE: "+79990000000" }],
		});

		await expect(
			handleStageConsentTrigger(api, redis(memory), 42, {
				texts: DEFAULT_SCENARIO_TEXTS,
				resolveWhatsapp: async () => whatsappTarget,
				sendWhatsapp: async () => ({
					status: "error",
					reason: "whatsapp_send_failed: down",
				}),
			}),
		).rejects.toThrow("whatsapp_send_failed: down");

		expect(memory.values.has("stage-consent:sent:42")).toBe(false);
		expect(
			memory.values.has(
				"stage-consent:pending:whatsapp-personal:79990000000@c.us",
			),
		).toBe(false);
	});

	test("без bot target и WhatsApp ничего не помечает отправленным", async () => {
		const memory = new MemoryRedis();
		const api = bitrixApi({ ID: "9", PHONE: [{ VALUE: "+79990000000" }] });

		const result = await handleStageConsentTrigger(api, redis(memory), 42, {
			texts: DEFAULT_SCENARIO_TEXTS,
			resolveWhatsapp: async () => null,
		});

		expect(result).toEqual({
			action: "skip",
			reason: "bot_target_not_found; whatsapp_target_not_found",
		});
		expect(memory.values.has("stage-consent:sent:42")).toBe(false);
	});
});
