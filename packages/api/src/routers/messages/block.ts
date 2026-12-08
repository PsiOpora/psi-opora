import {
	blockBotUsersForGroup,
	listBlockedBotUsers,
	listGroupIdentities,
	searchBotUsers,
	unblockBotUsersForGroup,
} from "@psi-opora/db/queries";
import { bitrixProcedure } from "../../orpc";
import {
	blockClientSchema,
	clientThreadSchema,
	searchBotUsersSchema,
} from "../../schemas/messages";
import type { BlockedClientItem, InboxMessenger } from "./types";

function toBlockedItem(row: {
	messenger: string;
	userId: string;
	firstName: string | null;
	lastName: string | null;
	name: string | null;
	username: string | null;
	blockedAt: Date | null;
	blockedByOperatorName: string | null;
}): BlockedClientItem {
	return {
		messenger: row.messenger as InboxMessenger,
		userId: row.userId,
		firstName: row.firstName,
		lastName: row.lastName,
		name: row.name,
		username: row.username,
		blockedAt: row.blockedAt?.toISOString() ?? null,
		blockedByOperatorName: row.blockedByOperatorName,
	};
}

/**
 * Блокирует клиента на всех каналах его группы identity (см. merge.ts):
 * боты начинают игнорировать его сообщения, в Открытую линию они больше
 * не пересылаются. Сама переписка и профиль никуда не деваются — это
 * не удаление, блокировку можно снять.
 */
export const blockClient = bitrixProcedure
	.input(blockClientSchema)
	.handler(async ({ input, context }): Promise<{ ok: true }> => {
		const identities = await listGroupIdentities(input.messenger, input.userId);
		await blockBotUsersForGroup(identities, {
			operatorId: input.operatorId ?? context.bitrixSession?.userId,
			operatorName: input.operatorName,
		});
		return { ok: true };
	});

/** Снимает блокировку со всех каналов группы identity. */
export const unblockClient = bitrixProcedure
	.input(clientThreadSchema)
	.handler(async ({ input }): Promise<{ ok: true }> => {
		const identities = await listGroupIdentities(input.messenger, input.userId);
		await unblockBotUsersForGroup(identities);
		return { ok: true };
	});

/** Все заблокированные клиенты — список для страницы управления
 * блокировками в дашборде. */
export const blockedClients = bitrixProcedure.handler(
	async (): Promise<{ clients: BlockedClientItem[] }> => {
		const rows = await listBlockedBotUsers();
		return { clients: rows.map(toBlockedItem) };
	},
);

/** Поиск клиентов по имени/username/ID — чтобы заблокировать клиента из
 * дашборда, не открывая инбокс. */
export const searchClients = bitrixProcedure
	.input(searchBotUsersSchema)
	.handler(async ({ input }): Promise<{ clients: BlockedClientItem[] }> => {
		const rows = await searchBotUsers(input.query);
		return { clients: rows.map(toBlockedItem) };
	});
