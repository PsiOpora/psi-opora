import type { BitrixApi } from "@psi-opora/bitrix-client";
import {
	deleteClientDataForGroup,
	getBotConnector,
	listGroupIdentities,
	listMaxPersonalAccounts,
	listTelegramPersonalAccounts,
	listWhatsappPersonalAccounts,
} from "@psi-opora/db/queries";
import { bitrixProcedure } from "../../orpc";
import { clientThreadSchema } from "../../schemas/messages";

interface ConnectorRef {
	connectorId: string;
	openLineId: string;
}

/**
 * Завершает диалоги Открытой линии клиента по всем его каналам —
 * best-effort: ошибки (диалога нет, коннектор отвязан, прав нет)
 * логируются и не мешают удалению. USER_CODE диалога —
 * "{connector}|{line}|{chat_id}|{user_id}" (см. resolveOpenLineDialog в
 * packages/bot-core), chat_id в этих интеграциях совпадает с user_id.
 * Для личных номеров коннекторов может быть несколько на портале —
 * пробуем каждый.
 */
async function finishOpenLineDialogs(
	api: BitrixApi,
	memberId: string | null,
	identities: { messenger: string; userId: string }[],
): Promise<void> {
	for (const identity of identities) {
		let connectors: ConnectorRef[] = [];
		try {
			if (identity.messenger === "telegram" || identity.messenger === "max") {
				const botConnector = await getBotConnector(identity.messenger);
				if (botConnector) {
					connectors = [{
						connectorId: botConnector.connectorId,
						openLineId: botConnector.openLineId,
					}];
				}
			} else if (memberId) {
				if (identity.messenger === "telegram-personal") {
					connectors = await listTelegramPersonalAccounts(memberId);
				} else if (identity.messenger === "whatsapp-personal") {
					connectors = await listWhatsappPersonalAccounts(memberId);
				} else if (identity.messenger === "max-personal") {
					connectors = await listMaxPersonalAccounts(memberId);
				}
			}
		} catch (err) {
			console.error(
				`[clients] не удалось найти коннекторы для ${identity.messenger}:${identity.userId}: ${(err as Error).message}`,
			);
			continue;
		}

		for (const connector of connectors) {
			try {
				const userCode = `${connector.connectorId}|${connector.openLineId}|${identity.userId}|${identity.userId}`;
				const dialog = (await api.call("imopenlines.dialog.get", {
					USER_CODE: userCode,
				})) as { id?: number } | undefined;
				if (!dialog?.id) continue;
				await api.call("imopenlines.operator.another.finish", {
					CHAT_ID: dialog.id,
				});
			} catch (err) {
				const message = (err as Error).message;
				// ACCESS_ERROR — диалога по этому коннектору просто нет, это норма
				// при переборе нескольких личных номеров портала.
				if (!message.includes("ACCESS_ERROR")) {
					console.error(
						`[clients] не удалось завершить диалог Открытой линии ${identity.messenger}:${identity.userId}: ${message}`,
					);
				}
			}
		}
	}
}

/**
 * Полное удаление клиента: закрывает диалоги в Открытых линиях Bitrix24
 * (best-effort) и удаляет все его данные из нашей БД — профиль, историю
 * переписки, заметки, состояние инбокса и связи объединения — по всей
 * группе identity разом (см. deleteClientDataForGroup в packages/db).
 * Переписка в самом мессенджере у клиента остаётся — удалить её оттуда
 * нельзя. Если клиент напишет снова, он заводится как новый.
 */
export const deleteClient = bitrixProcedure
	.input(clientThreadSchema)
	.handler(async ({ input, context }): Promise<{ ok: true }> => {
		const identities = await listGroupIdentities(input.messenger, input.userId);
		const api = await context.getBitrixApi().catch(() => null);
		if (api) {
			await finishOpenLineDialogs(api, context.memberId, identities);
		}
		await deleteClientDataForGroup(identities);
		return { ok: true };
	});

