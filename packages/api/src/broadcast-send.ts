import type { BitrixApi } from "@psi-opora/bitrix-client";
import type { Messenger } from "@psi-opora/jobs";

export type BroadcastChannel = "auto" | "telegram" | "max" | "vk";
export type { Messenger };

export interface BroadcastRecipient {
	contactId: string;
	contactName: string;
	dealId: string;
	dealTitle: string;
	messenger: Messenger | null;
	/** ID пользователя в мессенджере: из поля IM или UF-полей интеграций. */
	userId: string | null;
	status: "pending" | "sent" | "skipped" | "error";
	error?: string;
}

export interface BroadcastReport {
	totalDeals: number;
	recipients: BroadcastRecipient[];
	sent: number;
	skipped: number;
	failed: number;
	dryRun: boolean;
}

interface RawDeal {
	ID: string;
	TITLE: string;
	CONTACT_ID: string | null;
}

interface RawContactIm {
	VALUE: string;
	VALUE_TYPE: string;
}

export interface RawContact {
	ID: string;
	NAME?: string;
	LAST_NAME?: string;
	IM?: RawContactIm[];
	PHONE?: RawContactIm[];
	/** UF-поля интеграций (Wazzup и др.): TelegramId_WZ, TelegramUsername_WZ… */
	[ufCode: string]: unknown;
}

/**
 * Первый телефон контакта в виде голых цифр (для resolvePhoneNumber в
 * Telegram — тот принимает только цифры, без "+"/пробелов/скобок).
 */
export function getContactPhone(contact: RawContact): string | undefined {
	const value = contact.PHONE?.[0]?.VALUE;
	if (!value) return undefined;
	const digits = value.replace(/[^\d]/g, "");
	return digits || undefined;
}

/** Коды UF-полей контакта, в которых интеграции хранят данные мессенджеров. */
export interface MessengerFieldCodes {
	telegram: string[];
	max: string[];
}

/**
 * Находит среди всех полей контакта кастомные поля с данными Telegram/MAX —
 * по коду и подписи поля (например, UF_CRM_TELEGRAMID_WZ / «TelegramId_WZ»
 * от Wazzup). Названия полей у интеграций различаются, поэтому ищем по
 * шаблону, а не по фиксированному списку.
 */
export async function discoverMessengerFields(
	api: BitrixApi,
): Promise<MessengerFieldCodes> {
	const defs = await api.call<Record<string, Record<string, unknown>>>(
		"crm.contact.fields",
		{},
	);
	const telegram: string[] = [];
	const max: string[] = [];

	for (const [code, def] of Object.entries(defs)) {
		if (!code.startsWith("UF_")) continue;
		const haystack = [
			code,
			def.title,
			def.listLabel,
			def.formLabel,
			def.editFormLabel,
			def.filterLabel,
		]
			.filter((v): v is string => typeof v === "string")
			.join(" ");

		if (/telegram|телеграм/i.test(haystack)) {
			telegram.push(code);
		} else if (/max/i.test(haystack) && /\bid\b|id_|_id|id$/i.test(haystack)) {
			max.push(code);
		}
	}

	return { telegram, max };
}

/** Все непустые строковые значения контакта по списку кодов полей. */
function fieldValues(contact: RawContact, codes: string[]): string[] {
	const out: string[] = [];
	for (const code of codes) {
		const raw = contact[code];
		for (const value of Array.isArray(raw) ? raw : [raw]) {
			if (typeof value === "string" && value.trim()) out.push(value.trim());
			else if (typeof value === "number") out.push(String(value));
		}
	}
	return out;
}

/**
 * В IMOL Bitrix24 второй сегмент — не стандартизованное имя мессенджера,
 * а ID коннектора. У наших каналов это, например, `psiopora_max_bot` и
 * `psiopora_tg_bot`, у старых записей встречаются также просто `max`,
 * `telegram` и `tg`.
 *
 * Сначала используем точные ID из окружения, затем безопасные алиасы:
 * алиас должен быть отдельным сегментом ID, поэтому `maximum` не будет
 * ошибочно распознан как MAX.
 */
export function messengerByConnectorId(connectorId: string): Messenger | null {
	const normalized = connectorId.trim().toLowerCase();
	if (!normalized) return null;

	const configured: Array<[string | undefined, Messenger]> = [
		[process.env.TG_BITRIX_CONNECTOR_ID, "telegram"],
		[process.env.MAX_BITRIX_CONNECTOR_ID, "max"],
		[process.env.VK_BITRIX_CONNECTOR_ID, "vk"],
	];
	for (const [id, messenger] of configured) {
		if (id?.trim().toLowerCase() === normalized) return messenger;
	}

	const segments = normalized.split(/[^a-z0-9а-яё]+/u).filter(Boolean);
	if (
		normalized === "telegram" ||
		normalized === "tg" ||
		segments.includes("telegram") ||
		segments.includes("tg")
	) {
		return "telegram";
	}
	if (normalized === "max" || segments.includes("max")) return "max";
	if (normalized === "vk" || segments.includes("vk")) return "vk";
	return null;
}

function imValues(contact: RawContact, messenger: Messenger): string[] {
	return (contact.IM ?? [])
		.filter((im) => im.VALUE)
		.flatMap((im) => {
			const value = im.VALUE.trim();
			const valueType = im.VALUE_TYPE?.toLowerCase() ?? "";
			if (valueType === messenger) return [value];
			// Открытые линии Bitrix24 хранят мессенджер в IMOL-поле:
			// imol|<connectorId>|<openLineId>|<userId>|<chatId>
			if (valueType === "imol" && value.toLowerCase().startsWith("imol|")) {
				const parts = value.split("|");
				if (
					messengerByConnectorId(parts[1] ?? "") === messenger &&
					parts[3]?.trim()
				) {
					return [parts[3].trim()];
				}
			}
			return [];
		});
}

interface TelegramData {
	userId?: string;
	username?: string;
}

interface MessengerLookupOptions {
	/** Учитывать UF-поля интеграций в дополнение к IM-полю «Мессенджер». */
	includeUf?: boolean;
}

/**
 * Telegram-данные контакта: сначала поле IM (пишут наши боты), затем
 * UF-поля интеграций. Числовое значение — ID (боту нужен именно он),
 * нечисловое — username: по нему Bot API отправить не может.
 */
export function findTelegram(
	contact: RawContact,
	ufCodes: string[],
	options?: MessengerLookupOptions,
): TelegramData | null {
	const includeUf = options?.includeUf ?? true;
	const candidates = [
		...imValues(contact, "telegram"),
		...(includeUf ? fieldValues(contact, ufCodes) : []),
	];
	let username: string | undefined;
	for (const value of candidates) {
		if (/^\d+$/.test(value)) return { userId: value };
		const cleaned = value.replace(/^https?:\/\/t\.me\//i, "").replace(/^@/, "");
		if (!username && cleaned) username = cleaned;
	}
	return username ? { username } : null;
}

/** VK-данные: IM-поле от нашего бота (имол-запись Открытой линии). Нужен числовой ID. */
export function findVkId(contact: RawContact): string | null {
	const candidates = imValues(contact, "vk");
	return candidates.find((value) => /^\d+$/.test(value)) ?? null;
}

/** MAX-данные: IM-поле от нашего бота, затем UF-поля. Нужен числовой ID. */
export function findMaxId(
	contact: RawContact,
	ufCodes: string[],
	options?: MessengerLookupOptions,
): string | null {
	const includeUf = options?.includeUf ?? true;
	const candidates = [
		...imValues(contact, "max"),
		...(includeUf ? fieldValues(contact, ufCodes) : []),
	];
	return candidates.find((value) => /^\d+$/.test(value)) ?? null;
}

type ResolvedMessenger =
	| { messenger: Messenger; userId: string; reason?: undefined }
	| { messenger: null; userId: null; reason: string };

const NO_MESSENGER_REASON = "нет Telegram/MAX/VK в контакте";

function resolveMessenger(
	contact: RawContact,
	channel: BroadcastChannel,
	fields: MessengerFieldCodes,
): ResolvedMessenger {
	const telegram =
		channel !== "max" && channel !== "vk"
			? findTelegram(contact, fields.telegram)
			: null;
	const maxId =
		channel !== "telegram" && channel !== "vk"
			? findMaxId(contact, fields.max)
			: null;
	const vkId =
		channel !== "telegram" && channel !== "max" ? findVkId(contact) : null;

	if (telegram?.userId) {
		return { messenger: "telegram", userId: telegram.userId };
	}
	if (maxId) return { messenger: "max", userId: maxId };
	if (vkId) return { messenger: "vk", userId: vkId };
	if (telegram?.username) {
		return {
			messenger: null,
			userId: null,
			reason: `в Telegram только username (@${telegram.username}) — боту для отправки нужен числовой ID`,
		};
	}
	return { messenger: null, userId: null, reason: NO_MESSENGER_REASON };
}

/**
 * Собирает получателей рассылки по сделкам выбранной стадии: у каждой сделки
 * берётся привязанный контакт, у контакта — мессенджер из поля IM
 * (VALUE_TYPE "telegram"/"max", записывается ботами) или из UF-полей
 * интеграций (TelegramId_WZ и т.п. — находятся динамически по всем полям).
 * Контакт получает не больше одного сообщения, даже если сделок несколько.
 */
export async function collectRecipients(
	api: BitrixApi,
	stageId: string,
	channel: BroadcastChannel,
): Promise<{ totalDeals: number; recipients: BroadcastRecipient[] }> {
	const [deals, messengerFields] = await Promise.all([
		api.list<RawDeal>("crm.deal.list", {
			select: ["ID", "TITLE", "CONTACT_ID"],
			filter: { STAGE_ID: stageId },
			order: { ID: "ASC" },
		}),
		discoverMessengerFields(api),
	]);

	const contactIds = [
		...new Set(deals.map((d) => d.CONTACT_ID).filter(Boolean)),
	] as string[];

	const contacts = contactIds.length
		? await api.list<RawContact>("crm.contact.list", {
				select: [
					"ID",
					"NAME",
					"LAST_NAME",
					"IM",
					...messengerFields.telegram,
					...messengerFields.max,
				],
				filter: { "@ID": contactIds },
			})
		: [];
	const contactById = new Map(contacts.map((c) => [c.ID, c]));

	const recipients: BroadcastRecipient[] = [];
	const seenContacts = new Set<string>();

	for (const deal of deals) {
		if (!deal.CONTACT_ID || seenContacts.has(deal.CONTACT_ID)) continue;
		seenContacts.add(deal.CONTACT_ID);

		const contact = contactById.get(deal.CONTACT_ID);
		if (!contact) continue;

		const resolved = resolveMessenger(contact, channel, messengerFields);
		recipients.push({
			contactId: contact.ID,
			contactName:
				[contact.NAME, contact.LAST_NAME].filter(Boolean).join(" ") ||
				`Контакт #${contact.ID}`,
			dealId: deal.ID,
			dealTitle: deal.TITLE,
			messenger: resolved.messenger,
			userId: resolved.userId,
			status: resolved.messenger ? "pending" : "skipped",
			...(resolved.reason ? { error: resolved.reason } : {}),
		});
	}

	return { totalDeals: deals.length, recipients };
}

export function buildReport(
	totalDeals: number,
	recipients: BroadcastRecipient[],
	dryRun: boolean,
): BroadcastReport {
	return {
		totalDeals,
		recipients,
		sent: recipients.filter((r) => r.status === "sent").length,
		skipped: recipients.filter((r) => r.status === "skipped").length,
		failed: recipients.filter((r) => r.status === "error").length,
		dryRun,
	};
}
