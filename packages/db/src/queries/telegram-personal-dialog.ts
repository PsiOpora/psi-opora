import type { Database } from "../client.types";
import {
	getBitrixCrmLink,
	listBitrixCrmLinksByContactIds,
} from "./bitrix-crm-links";
import { listBotMessages } from "./bot-messages";

/**
 * Локальный ключ диалога для личного Telegram. Первое сообщение часто
 * отправляется по телефону или username, а MTProto-апдейты и Открытая линия
 * оперируют canonical user ID собеседника. Если оба ключа уже привязаны к
 * одному CRM-контакту и переписка под старым ключом этого же
 * номера-коннектора раньше резолвилась именно в этот canonical user ID,
 * продолжаем писать в старый диалог — иначе ответы попадали бы в новый thread
 * с числовым ID и не отображались в уже открытом диалоге. Если старый ключ
 * резолвился в другой Telegram ID, это другой аккаунт, даже когда CRM-контакт
 * совпадает. Ошибка поиска пробрасывается: вызывающий код откладывает запись.
 */
export async function resolveTelegramPersonalDialogUserId(
	db: Database,
	canonicalUserId: string,
	connectorId: string,
	queries: {
		getCrmLink: typeof getBitrixCrmLink;
		listCrmLinksByContactIds: typeof listBitrixCrmLinksByContactIds;
		listMessages: typeof listBotMessages;
	} = {
		getCrmLink: getBitrixCrmLink,
		listCrmLinksByContactIds: listBitrixCrmLinksByContactIds,
		listMessages: listBotMessages,
	},
): Promise<string> {
	const canonicalLink = await queries.getCrmLink(
		db,
		"telegram-personal",
		canonicalUserId,
	);
	if (!canonicalLink?.portalKey) return canonicalUserId;

	const links = await queries.listCrmLinksByContactIds(
		db,
		canonicalLink.portalKey,
		[canonicalLink.contactId],
	);
	const candidates = links
		.filter(
			(link) =>
				link.messenger === "telegram-personal" &&
				link.userId !== canonicalUserId,
		)
		.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());

	let best: { userId: string; lastMessageAt: number } | null = null;
	for (const candidate of candidates) {
		const [existing] = await queries.listMessages(
			db,
			"telegram-personal",
			candidate.userId,
			1,
			connectorId,
			true, // Последнее сообщение с известным externalChatId.
		);
		if (
			existing?.externalChatId === canonicalUserId &&
			(!best || existing.createdAt.getTime() > best.lastMessageAt)
		) {
			best = {
				userId: candidate.userId,
				lastMessageAt: existing.createdAt.getTime(),
			};
		}
	}
	if (best) return best.userId;
	return canonicalUserId;
}
