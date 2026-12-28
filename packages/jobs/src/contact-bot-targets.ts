import { z } from "zod";
import type { Messenger } from "./messenger";

export interface ContactIm {
	VALUE?: string;
	VALUE_TYPE?: string;
}

export interface DirectBotTarget {
	messenger: Messenger;
	userId: string;
}

export interface ContactBotTargetFields {
	IM?: ContactIm[];
	UF_CRM_MAXID_WZ?: unknown;
	UF_CRM_TELEGRAMID_WZ?: unknown;
}

const wazzupFieldValueSchema = z.union([
	z.string(),
	z.number(),
	z.array(z.union([z.string(), z.number()])),
]);

function messengerFromImType(raw: unknown): Messenger | null {
	const type = String(raw ?? "")
		.trim()
		.toLowerCase();
	if (type.includes("telegram")) return "telegram";
	if (type === "max" || type.endsWith("|max") || type.includes("max.ru")) {
		return "max";
	}
	return null;
}

/**
 * Все пользователи наших ботов (Telegram/MAX) из полей контакта Bitrix.
 * В IM VALUE должен быть числовым ID пользователя, а не ID чата Открытой
 * линии — такие записи пропускаются. Дополнительно учитываются числовые ID,
 * которые Wazzup пишет в свои UF-поля контакта.
 */
function listImBotTargets(
	contact: ContactBotTargetFields | false,
): DirectBotTarget[] {
	return (contact ? (contact.IM ?? []) : [])
		.map((entry): DirectBotTarget | null => {
			const messenger = messengerFromImType(entry.VALUE_TYPE);
			const userId = String(entry.VALUE ?? "").trim();
			return messenger && /^\d+$/.test(userId) ? { messenger, userId } : null;
		})
		.filter((target): target is DirectBotTarget => target !== null);
}

function listWazzupBotTargets(
	contact: ContactBotTargetFields | false,
): DirectBotTarget[] {
	return (
		[
			["max", "UF_CRM_MAXID_WZ"],
			["telegram", "UF_CRM_TELEGRAMID_WZ"],
		] as const
	).flatMap(([messenger, field]): DirectBotTarget[] => {
		const parsed = wazzupFieldValueSchema.safeParse(
			contact ? contact[field] : undefined,
		);
		if (!parsed.success) return [];
		const values = Array.isArray(parsed.data) ? parsed.data : [parsed.data];
		return values
			.map((value) => String(value).trim())
			.filter((userId) => /^\d+$/.test(userId))
			.map((userId) => ({ messenger, userId }));
	});
}

export function listContactBotTargets(
	contact: ContactBotTargetFields | false,
): DirectBotTarget[] {
	return dedupeTargets([
		...listImBotTargets(contact),
		...listWazzupBotTargets(contact),
	]);
}

export interface CrmLinkBotTarget {
	messenger: string;
	userId: string;
	updatedAt?: Date | string | null;
}

export interface ContactBotTargetLookupDeps {
	listLinkedTargets?: (contactId: string) => Promise<CrmLinkBotTarget[]>;
}

function isBotMessenger(value: string): value is Messenger {
	return value === "telegram" || value === "max";
}

function dedupeTargets(targets: DirectBotTarget[]): DirectBotTarget[] {
	const seen = new Set<string>();
	return targets.filter((target) => {
		const key = `${target.messenger}:${target.userId}`;
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}

function linkedTargets(rows: CrmLinkBotTarget[]): DirectBotTarget[] {
	return rows
		.slice()
		.sort((a, b) => {
			const aTime = a.updatedAt ? new Date(a.updatedAt).getTime() : 0;
			const bTime = b.updatedAt ? new Date(b.updatedAt).getTime() : 0;
			return bTime - aTime;
		})
		.flatMap((row): DirectBotTarget[] => {
			const userId = String(row.userId ?? "").trim();
			return isBotMessenger(row.messenger) && /^\d+$/.test(userId)
				? [{ messenger: row.messenger, userId }]
				: [];
		});
}

async function defaultListLinkedTargets(
	contactId: string,
): Promise<CrmLinkBotTarget[]> {
	const { env } = await import("@psi-opora/config");
	const memberId = env?.BITRIX_MEMBER_ID;
	if (!memberId) return [];
	const [{ resolveBitrixPortalKey }, { listBitrixCrmLinksByContactIds }] =
		await Promise.all([
			import("@psi-opora/bitrix-client"),
			import("@psi-opora/db/queries"),
		]);
	const portalKey = await resolveBitrixPortalKey(memberId);
	return listBitrixCrmLinksByContactIds(portalKey, [contactId]);
}

export async function listContactBotTargetsWithCrmLinks(
	contactId: number,
	contact: ContactBotTargetFields | false,
	deps: ContactBotTargetLookupDeps = {},
): Promise<DirectBotTarget[]> {
	const imTargets = listImBotTargets(contact);
	const wazzupTargets = listWazzupBotTargets(contact);
	if (!Number.isInteger(contactId) || contactId <= 0) {
		return dedupeTargets([...imTargets, ...wazzupTargets]);
	}

	try {
		const listLinked = deps.listLinkedTargets ?? defaultListLinkedTargets;
		const linked = linkedTargets(await listLinked(String(contactId)));
		return dedupeTargets([...imTargets, ...linked, ...wazzupTargets]);
	} catch (error) {
		console.warn(
			`[bot-targets] не удалось проверить bitrix_crm_links для контакта ${contactId}: ${(error as Error).message}`,
		);
		return dedupeTargets([...imTargets, ...wazzupTargets]);
	}
}
