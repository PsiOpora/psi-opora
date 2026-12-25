import {
	and,
	asc,
	desc,
	eq,
	gt,
	ilike,
	inArray,
	isNotNull,
	isNull,
	lt,
	ne,
	or,
	sql,
} from "drizzle-orm";
import type { Database } from "../client.types";
import { botConversations } from "../schema/bot-conversations";
import { botMessages } from "../schema/bot-messages";
import { botUsers } from "../schema/bot-users";
import { markOutgoingReadByClientReply } from "./bot-messages-reply-read";
import { listAllIdentityLinks } from "./client-identity-links";

export interface ClientIdentityRef {
	messenger: string;
	userId: string;
}

/** `or(and(messenger=..,userId=..), ...)` по списку identity — общий фильтр
 * для *ForGroup-запросов (слияние клиентов, см. client-identity-links.ts). */
function identitiesFilter(identities: ClientIdentityRef[]) {
	return or(
		...identities.map((identity) =>
			and(
				eq(botMessages.messenger, identity.messenger),
				eq(botMessages.userId, identity.userId),
			),
		),
	);
}

/** Сообщение не скрыто удалением диалога из инбокса (bot_conversations.
 * deleted_at, см. deleteConversation) — всё, что создано до удаления,
 * инбокс больше не показывает. Поиск по id использует PK bot_conversations. */
const visibleInInbox = sql`not exists (
  select 1 from bot_conversations
  where bot_conversations.id = ${botMessages.messenger} || ':' || ${botMessages.userId}
    and bot_conversations.deleted_at is not null
    and ${botMessages.createdAt} <= bot_conversations.deleted_at
)`;

// Автосообщения без привязки к оператору (напоминания, виджет) — правит и
// удаляет любой оператор, а не только тот, кто их отправил, ведь отправил их
// не человек.
const UNOWNED_EDITABLE_SOURCES = ["widget", "reminder"] as const;

export type BotMessage = typeof botMessages.$inferSelect;
export type NewBotMessage = typeof botMessages.$inferInsert;

/** Доставку/прочтение отдают WAHA (WhatsApp) и личные Telegram/MAX; у
 * официальных ботов «read» выводится из ответа клиента (см.
 * bot-messages-reply-read.ts), «delivered» там не бывает. */
export type MessageDeliveryStatus =
	| "queued"
	| "sent"
	| "delivered"
	| "read"
	| "failed";

export interface BotMessageEntry {
	id?: string;
	messenger: string;
	userId: string;
	direction: "in" | "out";
	source: "scenario" | "reminder" | "widget" | "broadcast" | "operator";
	text: string;
	/** Bitrix-ID/имя оператора, реально написавшего сообщение — для
	 * source="operator" и source="widget" (см. bot-messages/index.ts). */
	operatorId?: string;
	operatorName?: string;
	/** По умолчанию "sent". */
	status?: MessageDeliveryStatus;
	/** ID сообщения во внешней системе: ack WAHA / редактирование TG и MAX. */
	externalId?: string;
	externalChatId?: string;
	/** Внутренний ID исходного ответа оператора в Bitrix. */
	bitrixMessageId?: number;
	/** ID зеркала, переданный в imconnector.send.messages. */
	bitrixExternalId?: string;
	/** Только для telegram-personal/whatsapp-personal — какой из нескольких
	 * личных номеров портала отправил/принял сообщение. */
	connectorId?: string;
	/** По умолчанию "text". voice/image/file — заливаем mediaS3Key в
	 * раздающий роут (apps/dashboard/src/app/api/message-media). */
	kind?: "text" | "voice" | "image" | "file";
	mediaS3Key?: string;
	mediaMimeType?: string;
	mediaDurationSec?: number;
	/** Исходное имя файла (kind="file"/"image") — для Content-Disposition и
	 * подписи в списке сообщений. */
	mediaFileName?: string;
	/** Время самого сообщения, если запись делается с задержкой; по умолчанию —
	 * момент вставки. */
	createdAt?: Date;
}

export async function hasManualOperatorReply(
	db: Database,
	messenger: string,
	userId: string,
): Promise<boolean> {
	if (!db) return false;
	const [row] = await db
		.select({ id: botMessages.id })
		.from(botMessages)
		.where(
			and(
				eq(botMessages.messenger, messenger),
				eq(botMessages.userId, userId),
				eq(botMessages.direction, "out"),
				or(
					eq(botMessages.source, "widget"),
					and(
						eq(botMessages.source, "operator"),
						inArray(botMessages.status, ["sent", "delivered", "read"]),
					),
				),
				isNull(botMessages.deletedAt),
				visibleInInbox,
			),
		)
		.limit(1);
	return Boolean(row);
}

export async function insertBotMessage(
	db: Database,
	entry: BotMessageEntry,
	options?: { ignoreDuplicateId: boolean },
): Promise<string | undefined> {
	if (!db) return undefined;
	const now = entry.createdAt ?? new Date();
	const id = entry.id ?? crypto.randomUUID();
	const insert = db.insert(botMessages).values({
		id,
		messenger: entry.messenger,
		userId: entry.userId,
		direction: entry.direction,
		source: entry.source,
		text: entry.text,
		operatorId: entry.operatorId,
		operatorName: entry.operatorName,
		status: entry.status ?? "sent",
		externalId: entry.externalId,
		externalChatId: entry.externalChatId,
		bitrixMessageId: entry.bitrixMessageId,
		bitrixExternalId: entry.bitrixExternalId,
		connectorId: entry.connectorId,
		kind: entry.kind ?? "text",
		mediaS3Key: entry.mediaS3Key,
		mediaMimeType: entry.mediaMimeType,
		mediaDurationSec: entry.mediaDurationSec,
		mediaFileName: entry.mediaFileName,
		createdAt: now,
		updatedAt: options?.ignoreDuplicateId ? new Date() : now,
	});
	if (options?.ignoreDuplicateId) {
		const [row] = await insert
			.onConflictDoNothing({ target: botMessages.id })
			.returning({ id: botMessages.id });
		if (!row) return id;
	} else {
		await insert;
	}
	// Ответ клиента официальному боту = он прочитал всё, что мы слали раньше.
	if (entry.direction === "in") {
		await markOutgoingReadByClientReply(db, {
			messenger: entry.messenger,
			userId: entry.userId,
			repliedAt: now,
		}).catch((err) =>
			console.error(
				`[bot-messages] не удалось отметить прочтение по ответу клиента: ${(err as Error).message}`,
			),
		);
	}
	return id;
}

export interface BotMessageMedia {
	mediaS3Key: string;
	mediaMimeType: string | null;
	mediaFileName: string | null;
}

/** Ключ, mime-type и имя файла вложения (voice/image/file) по id сообщения —
 * для раздающего роута apps/dashboard/src/app/api/message-media/[id]. */
export async function getBotMessageMedia(
	db: Database,
	id: string,
): Promise<BotMessageMedia | null> {
	if (!db) return null;
	const [row] = await db
		.select({
			mediaS3Key: botMessages.mediaS3Key,
			mediaMimeType: botMessages.mediaMimeType,
			mediaFileName: botMessages.mediaFileName,
		})
		.from(botMessages)
		.where(and(eq(botMessages.id, id), isNull(botMessages.deletedAt)))
		.limit(1);
	if (!row?.mediaS3Key) return null;
	return {
		mediaS3Key: row.mediaS3Key,
		mediaMimeType: row.mediaMimeType,
		mediaFileName: row.mediaFileName,
	};
}

export async function hasBotMessageWithMediaS3Key(
	db: Database,
	mediaS3Key: string,
): Promise<boolean> {
	if (!db) return false;
	const rows = await db
		.select({ id: botMessages.id })
		.from(botMessages)
		.where(eq(botMessages.mediaS3Key, mediaS3Key))
		.limit(1);
	return rows.length > 0;
}

/**
 * Собеседник прочитал исходящие сообщения личного номера до указанного
 * места: Telegram сообщает ID последнего прочитанного сообщения (в диалоге
 * ID растут), MAX — время прочтения. Статус поднимается только у
 * отправленных/доставленных — неудачные не становятся «прочитанными».
 * Возвращает число обновлённых сообщений.
 */
export async function markOutgoingBotMessagesRead(
	db: Database,
	params: {
		messenger: string;
		connectorId: string;
		/** Ключи диалога: user_id или канонический external_chat_id. */
		chatIds: string[];
		upToExternalId?: number;
		upToTime?: Date;
	},
): Promise<number> {
	if (!db || params.chatIds.length === 0) return 0;
	const upTo =
		params.upToExternalId !== undefined
			? sql`(${botMessages.externalId} ~ '^[0-9]+$' and ${botMessages.externalId}::bigint <= ${params.upToExternalId})`
			: params.upToTime
				? sql`${botMessages.createdAt} <= ${params.upToTime.toISOString()}::timestamptz`
				: null;
	if (!upTo) return 0;
	const rows = await db
		.update(botMessages)
		.set({ status: "read", updatedAt: new Date() })
		.where(
			and(
				eq(botMessages.messenger, params.messenger),
				eq(botMessages.connectorId, params.connectorId),
				eq(botMessages.direction, "out"),
				inArray(botMessages.status, ["sent", "delivered"]),
				or(
					inArray(botMessages.userId, params.chatIds),
					inArray(botMessages.externalChatId, params.chatIds),
				),
				upTo,
			),
		)
		.returning({ id: botMessages.id });
	return rows.length;
}

/** Обновляет статус доставки по внешнему id сообщения (сейчас — только
 * WAHA-вебхук `message.ack`). */
export async function updateBotMessageStatus(
	db: Database,
	externalId: string,
	status: MessageDeliveryStatus,
): Promise<void> {
	if (!db) return;
	await db
		.update(botMessages)
		.set({ status, updatedAt: new Date() })
		.where(eq(botMessages.externalId, externalId));
}

/** Есть ли уже сообщение личного номера с таким внешним id — чтобы эхо
 * собственной отправки (MAX присылает его пушем) не писалось второй раз. */
export async function botMessageExistsByExternalId(
	db: Database,
	params: {
		messenger: string;
		connectorId: string;
		externalId: string;
		/** Внешний ID не всегда глобально уникален (в Telegram он уникален в
		 * пределах чата) — для таких каналов передавайте локальный ключ диалога
		 * и/или canonical external_chat_id. */
		userId?: string;
		externalChatId?: string;
	},
): Promise<boolean> {
	if (!db) return false;
	const chatScope =
		params.userId && params.externalChatId
			? or(
					eq(botMessages.externalChatId, params.externalChatId),
					and(
						eq(botMessages.userId, params.userId),
						isNull(botMessages.externalChatId),
					),
				)
			: params.userId
				? eq(botMessages.userId, params.userId)
				: params.externalChatId
					? eq(botMessages.externalChatId, params.externalChatId)
					: undefined;
	const [row] = await db
		.select({ id: botMessages.id })
		.from(botMessages)
		.where(
			and(
				eq(botMessages.messenger, params.messenger),
				eq(botMessages.connectorId, params.connectorId),
				eq(botMessages.externalId, params.externalId),
				...(chatScope ? [chatScope] : []),
			),
		)
		.limit(1);
	return Boolean(row);
}

/** Возвращает текстовое сообщение, которое текущий оператор вправе изменить. */
export async function getEditableBotMessage(
	db: Database,
	id: string,
	operatorId: string,
): Promise<BotMessage | null> {
	if (!db) return null;
	const [row] = await db
		.select()
		.from(botMessages)
		.where(
			and(
				eq(botMessages.id, id),
				eq(botMessages.direction, "out"),
				eq(botMessages.kind, "text"),
				or(
					eq(botMessages.operatorId, operatorId),
					and(
						isNull(botMessages.operatorId),
						inArray(botMessages.source, UNOWNED_EDITABLE_SOURCES),
					),
				),
				isNotNull(botMessages.externalId),
				isNull(botMessages.deletedAt),
			),
		)
		.limit(1);
	return row ?? null;
}

/** Дописывает внешний ID после асинхронной отправки личным Telegram-worker. */
export async function updateBotMessageExternalResult(
	db: Database,
	id: string,
	externalId: string | undefined,
	status: MessageDeliveryStatus,
): Promise<void> {
	if (!db) return;
	await db
		.update(botMessages)
		.set({ externalId, status, updatedAt: new Date() })
		.where(eq(botMessages.id, id));
}

/** Возвращает исходящее сообщение, которое текущий оператор вправе удалить. */
export async function getDeletableBotMessage(
	db: Database,
	id: string,
	operatorId: string,
): Promise<BotMessage | null> {
	if (!db) return null;
	const [row] = await db
		.select()
		.from(botMessages)
		.where(
			and(
				eq(botMessages.id, id),
				eq(botMessages.direction, "out"),
				or(
					eq(botMessages.operatorId, operatorId),
					and(
						isNull(botMessages.operatorId),
						inArray(botMessages.source, UNOWNED_EDITABLE_SOURCES),
					),
				),
				isNotNull(botMessages.externalId),
				isNull(botMessages.deletedAt),
			),
		)
		.limit(1);
	return row ?? null;
}

/** Фиксирует текст после успешного редактирования во внешнем мессенджере. */
export async function updateBotMessageText(
	db: Database,
	id: string,
	text: string,
): Promise<BotMessage | null> {
	if (!db) return null;
	const now = new Date();
	const [row] = await db
		.update(botMessages)
		.set({ text, editedAt: now, updatedAt: now })
		.where(eq(botMessages.id, id))
		.returning();
	return row ?? null;
}

/** Отмечает сообщение удалённым, сохраняя исходный текст в БД для аудита. */
export async function markBotMessageDeleted(
	db: Database,
	id: string,
	operatorId: string,
): Promise<BotMessage | null> {
	if (!db) return null;
	const now = new Date();
	const [row] = await db
		.update(botMessages)
		.set({
			deletedAt: now,
			deletedByOperatorId: operatorId,
			updatedAt: now,
		})
		.where(and(eq(botMessages.id, id), isNull(botMessages.deletedAt)))
		.returning();
	return row ?? null;
}

export async function setBotMessageBitrixExternalId(
	db: Database,
	id: string,
	bitrixExternalId: string,
): Promise<void> {
	if (!db) return;
	await db
		.update(botMessages)
		.set({ bitrixExternalId, updatedAt: new Date() })
		.where(eq(botMessages.id, id));
}

/** Отмечает, что гайд-PDF из этого сообщения продублирован клиенту на email
 * (см. dispatchScenarioOutput/sendGuideEmail) — инбокс «Клиенты» показывает
 * это в треде. */
export async function markBotMessageGuideEmailSent(
	db: Database,
	id: string,
): Promise<void> {
	if (!db) return;
	const now = new Date();
	await db
		.update(botMessages)
		.set({ guideEmailSentAt: now, updatedAt: now })
		.where(eq(botMessages.id, id));
}

/** Последние сообщения диалога с клиентом (новые первыми). `connectorId`
 * сужает до конкретного личного номера (telegram-personal/whatsapp-personal),
 * когда на одну messenger+userId приходится несколько подключённых номеров —
 * иначе тред одного номера подмешивает сообщения другого. */
export async function listBotMessages(
	db: Database,
	messenger: string,
	userId: string,
	limit = 50,
	connectorId?: string,
	withExternalChatId = false,
): Promise<BotMessage[]> {
	if (!db) return [];
	return db
		.select()
		.from(botMessages)
		.where(
			and(
				eq(botMessages.messenger, messenger),
				eq(botMessages.userId, userId),
				withExternalChatId ? ne(botMessages.externalChatId, "") : undefined,
				...(connectorId ? [eq(botMessages.connectorId, connectorId)] : []),
			),
		)
		.orderBy(desc(botMessages.createdAt))
		.limit(limit);
}

/** Страница более старых сообщений диалога (новые первыми): всё, что создано
 * строго до `before`. Для подгрузки истории вверх в виджете CRM. */
export async function listBotMessagesBefore(
	db: Database,
	messenger: string,
	userId: string,
	before: Date,
	limit = 30,
	connectorId?: string,
): Promise<BotMessage[]> {
	if (!db) return [];
	return db
		.select()
		.from(botMessages)
		.where(
			and(
				eq(botMessages.messenger, messenger),
				eq(botMessages.userId, userId),
				lt(botMessages.createdAt, before),
				...(connectorId ? [eq(botMessages.connectorId, connectorId)] : []),
			),
		)
		.orderBy(desc(botMessages.createdAt))
		.limit(limit);
}

/** Поиск по тексту сообщений диалога (регистронезависимо, новые первыми).
 * Удалённые сообщения не ищем — их текст оператору уже не показывается. */
export async function searchBotMessages(
	db: Database,
	messenger: string,
	userId: string,
	query: string,
	limit = 50,
	connectorId?: string,
): Promise<BotMessage[]> {
	if (!db) return [];
	const needle = query.trim().replace(/[\\%_]/g, "\\$&");
	if (!needle) return [];
	return db
		.select()
		.from(botMessages)
		.where(
			and(
				eq(botMessages.messenger, messenger),
				eq(botMessages.userId, userId),
				isNull(botMessages.deletedAt),
				ilike(botMessages.text, `%${needle}%`),
				...(connectorId ? [eq(botMessages.connectorId, connectorId)] : []),
			),
		)
		.orderBy(desc(botMessages.createdAt))
		.limit(limit);
}

/** Полная история диалога с клиентом (новые первыми), без ограничения числа
 * сообщений. Используется единым инбоксом, где оператору должна быть доступна
 * вся переписка; компактные виджеты продолжают использовать listBotMessages. */
export async function listAllBotMessages(
	db: Database,
	messenger: string,
	userId: string,
): Promise<BotMessage[]> {
	if (!db) return [];
	return db
		.select()
		.from(botMessages)
		.where(
			and(eq(botMessages.messenger, messenger), eq(botMessages.userId, userId)),
		)
		.orderBy(desc(botMessages.createdAt));
}

/** Как listAllBotMessages, но по группе identity сразу (слитые каналы одного
 * клиента, см. client-identity-links.ts) — тред показывает переписку из всех
 * каналов вперемешку по времени. */
export async function listAllBotMessagesForGroup(
	db: Database,
	identities: ClientIdentityRef[],
): Promise<BotMessage[]> {
	if (!db || identities.length === 0) return [];
	return db
		.select()
		.from(botMessages)
		.where(and(identitiesFilter(identities), visibleInInbox))
		.orderBy(desc(botMessages.createdAt));
}

/** Сообщения диалога, появившиеся или изменившиеся (сменился status) после
 * `since` — для поллинга инбокса. Курсор по updatedAt, а не createdAt: иначе
 * статусный апдейт уже показанного сообщения (sent → delivered → read)
 * никогда не попадёт в открытый тред. */
export async function listBotMessagesSince(
	db: Database,
	messenger: string,
	userId: string,
	since: Date,
	limit = 50,
	connectorId?: string,
): Promise<BotMessage[]> {
	if (!db) return [];
	return db
		.select()
		.from(botMessages)
		.where(
			and(
				eq(botMessages.messenger, messenger),
				eq(botMessages.userId, userId),
				gt(botMessages.updatedAt, since),
				...(connectorId ? [eq(botMessages.connectorId, connectorId)] : []),
			),
		)
		.orderBy(asc(botMessages.updatedAt))
		.limit(limit);
}

/** Как listBotMessagesSince, но по группе identity сразу — поллинг открытого
 * треда слитого клиента должен ловить новые сообщения из любого его канала. */
export async function listBotMessagesSinceForGroup(
	db: Database,
	identities: ClientIdentityRef[],
	since: Date,
	limit = 50,
): Promise<BotMessage[]> {
	if (!db || identities.length === 0) return [];
	return db
		.select()
		.from(botMessages)
		.where(
			and(
				identitiesFilter(identities),
				gt(botMessages.updatedAt, since),
				visibleInInbox,
			),
		)
		.orderBy(asc(botMessages.updatedAt))
		.limit(limit);
}

export interface ClientMessageStats {
	totalCount: number;
	inCount: number;
	outCount: number;
	firstMessageAt: Date | null;
	lastMessageAt: Date | null;
}

/** Сводка переписки с клиентом — для карточки профиля в инбоксе «Клиенты». */
export async function getClientMessageStats(
	db: Database,
	messenger: string,
	userId: string,
): Promise<ClientMessageStats> {
	const empty: ClientMessageStats = {
		totalCount: 0,
		inCount: 0,
		outCount: 0,
		firstMessageAt: null,
		lastMessageAt: null,
	};
	if (!db) return empty;
	const [row] = await db
		.select({
			totalCount: sql<number>`count(*)::int`,
			inCount: sql<number>`count(*) filter (where ${botMessages.direction} = 'in')::int`,
			outCount: sql<number>`count(*) filter (where ${botMessages.direction} = 'out')::int`,
			firstMessageAt: sql<Date | null>`min(${botMessages.createdAt})`,
			lastMessageAt: sql<Date | null>`max(${botMessages.createdAt})`,
		})
		.from(botMessages)
		.where(
			and(eq(botMessages.messenger, messenger), eq(botMessages.userId, userId)),
		);
	return row ?? empty;
}

/** Как getClientMessageStats, но агрегирует по группе identity сразу —
 * карточка профиля слитого клиента показывает сводку по всем его каналам. */
export async function getClientMessageStatsForGroup(
	db: Database,
	identities: ClientIdentityRef[],
): Promise<ClientMessageStats> {
	const empty: ClientMessageStats = {
		totalCount: 0,
		inCount: 0,
		outCount: 0,
		firstMessageAt: null,
		lastMessageAt: null,
	};
	if (!db || identities.length === 0) return empty;
	const [row] = await db
		.select({
			totalCount: sql<number>`count(*)::int`,
			inCount: sql<number>`count(*) filter (where ${botMessages.direction} = 'in')::int`,
			outCount: sql<number>`count(*) filter (where ${botMessages.direction} = 'out')::int`,
			firstMessageAt: sql<Date | null>`min(${botMessages.createdAt})`,
			lastMessageAt: sql<Date | null>`max(${botMessages.createdAt})`,
		})
		.from(botMessages)
		.where(and(identitiesFilter(identities), visibleInInbox));
	return row ?? empty;
}

export interface ClientListItem {
	messenger: string;
	userId: string;
	name: string | null;
	username: string | null;
	hasAvatar: boolean;
	lastMessageText: string;
	lastMessageDirection: "in" | "out";
	lastMessageAt: Date;
	unread: boolean;
	/** Число входящих сообщений после lastReadAt — бейдж-кружок в списке, как в Wazzup. */
	unreadCount: number;
	assignedOperatorId: string | null;
	assignedOperatorName: string | null;
	tags: string[];
	/** Остальные каналы, схлопнутые в этого клиента слиянием (см.
	 * client-identity-links.ts) — пусто, если клиент не объединён ни с кем. */
	linkedChannels: string[];
}

/**
 * Клиенты, у которых есть переписка, с последним сообщением и метаданными
 * инбокса — для списка «Клиенты» в дашборде (packages/api routers/messages).
 * Сортировка — по свежести последнего сообщения.
 */
export async function listClientsWithLastMessage(
	db: Database,
	options: {
		limit?: number;
		offset?: number;
		search?: string;
		/** Клиенты, найденные вне нашей БД (по телефону/фамилии в CRM): попадают в
		 * выдачу наравне с совпадением по имени. */
		identities?: ClientIdentityRef[];
	} = {},
): Promise<ClientListItem[]> {
	if (!db) return [];
	const { limit = 50, offset = 0, search, identities = [] } = options;

	const lastMessage = db
		.selectDistinctOn([botMessages.messenger, botMessages.userId], {
			messenger: botMessages.messenger,
			userId: botMessages.userId,
			text: sql<string>`case when ${botMessages.deletedAt} is not null then 'Сообщение удалено' else ${botMessages.text} end`.as(
				"text",
			),
			direction: botMessages.direction,
			createdAt: botMessages.createdAt,
		})
		.from(botMessages)
		.where(visibleInInbox)
		.orderBy(
			botMessages.messenger,
			botMessages.userId,
			desc(botMessages.createdAt),
		)
		.as("last_message");

	// Каждое слово запроса должно встретиться где-то в имени, фамилии или
	// username («Иванова Мария» находит и «Мария Иванова»). Телефона у нас в
	// bot_users нет — по нему и по фамилии из CRM приходят identities.
	const tokens = (search ?? "").split(/\s+/).filter(Boolean);
	const textFilter =
		tokens.length > 0
			? and(
					...tokens.map(
						(token) =>
							sql`concat_ws(' ', ${botUsers.name}, ${botUsers.firstName}, ${botUsers.lastName}, ${botUsers.username}) ilike ${`%${token.replace(/[\\%_]/g, "\\$&")}%`}`,
					),
				)
			: undefined;
	const identityFilter = identities.length
		? or(
				...identities.map((identity) =>
					and(
						eq(lastMessage.messenger, identity.messenger),
						eq(lastMessage.userId, identity.userId),
					),
				),
			)
		: undefined;
	const searchFilter =
		textFilter && identityFilter
			? or(textFilter, identityFilter)
			: (textFilter ?? identityFilter);

	// Слитые каналы (см. client-identity-links.ts) схлопываются в одну карточку
	// ниже. Поэтому совпадение хотя бы по одному каналу должно вернуть ВСЕ
	// каналы клиента — иначе счётчик непрочитанных, последнее сообщение и
	// ответственный соберутся из неполного набора строк.
	const links = await listAllIdentityLinks(db);
	const primaryOf = new Map<string, ClientIdentityRef>();
	for (const link of links) {
		primaryOf.set(`${link.messenger}:${link.userId}`, {
			messenger: link.primaryMessenger,
			userId: link.primaryUserId,
		});
	}

	let rowFilter: ReturnType<typeof or>;
	if (searchFilter) {
		const matched = await db
			.select({
				messenger: lastMessage.messenger,
				userId: lastMessage.userId,
			})
			.from(lastMessage)
			.leftJoin(
				botUsers,
				and(
					eq(botUsers.messenger, lastMessage.messenger),
					eq(botUsers.userId, lastMessage.userId),
				),
			)
			.where(searchFilter);
		if (matched.length === 0) return [];
		const matchedGroups = new Set(
			matched.map((row) => {
				const primary = primaryOf.get(`${row.messenger}:${row.userId}`);
				return `${primary?.messenger ?? row.messenger}:${primary?.userId ?? row.userId}`;
			}),
		);
		const members = new Map<string, ClientIdentityRef>();
		for (const row of matched)
			members.set(`${row.messenger}:${row.userId}`, row);
		for (const link of links) {
			if (!matchedGroups.has(`${link.primaryMessenger}:${link.primaryUserId}`))
				continue;
			members.set(`${link.messenger}:${link.userId}`, {
				messenger: link.messenger,
				userId: link.userId,
			});
			members.set(`${link.primaryMessenger}:${link.primaryUserId}`, {
				messenger: link.primaryMessenger,
				userId: link.primaryUserId,
			});
		}
		rowFilter = or(
			...[...members.values()].map((identity) =>
				and(
					eq(lastMessage.messenger, identity.messenger),
					eq(lastMessage.userId, identity.userId),
				),
			),
		);
	}

	const rows = await db
		.select({
			messenger: lastMessage.messenger,
			userId: lastMessage.userId,
			name: botUsers.name,
			username: botUsers.username,
			hasAvatar: sql<boolean>`${botUsers.avatarS3Key} is not null`,
			lastMessageText: lastMessage.text,
			lastMessageDirection: lastMessage.direction,
			lastMessageAt: lastMessage.createdAt,
			assignedOperatorId: botConversations.assignedOperatorId,
			assignedOperatorName: botConversations.assignedOperatorName,
			tags: botConversations.tags,
			// Точное число непрочитанных, а не только флаг «есть ли» — бейдж в
			// списке (как в Wazzup) показывает именно счётчик, а не точку.
			unreadCount: sql<number>`(
        select count(*)::int from bot_messages
        where bot_messages.messenger = ${lastMessage.messenger}
          and bot_messages.user_id = ${lastMessage.userId}
          and bot_messages.direction = 'in'
          and bot_messages.created_at > coalesce(greatest(${botConversations.lastReadAt}, ${botConversations.deletedAt}), to_timestamp(0))
      )`,
		})
		.from(lastMessage)
		.leftJoin(
			botUsers,
			and(
				eq(botUsers.messenger, lastMessage.messenger),
				eq(botUsers.userId, lastMessage.userId),
			),
		)
		.leftJoin(
			botConversations,
			and(
				eq(botConversations.messenger, lastMessage.messenger),
				eq(botConversations.userId, lastMessage.userId),
			),
		)
		.where(rowFilter)
		.orderBy(desc(lastMessage.createdAt));

	// Схлопываем строки слитых identity (см. client-identity-links.ts) в одну
	// карточку клиента. Связей всегда единицы, поэтому дешевле собрать их одним
	// запросом и объединить в приложении, чем городить самосоединение в SQL —
	// limit/offset поэтому тоже применяются после схлопывания, а не до.

	type Row = (typeof rows)[number];
	const groups = new Map<
		string,
		{ canonical: ClientIdentityRef; rows: Row[] }
	>();
	for (const row of rows) {
		const canonical = primaryOf.get(`${row.messenger}:${row.userId}`) ?? {
			messenger: row.messenger,
			userId: row.userId,
		};
		const key = `${canonical.messenger}:${canonical.userId}`;
		const group = groups.get(key);
		if (group) group.rows.push(row);
		else groups.set(key, { canonical, rows: [row] });
	}

	const items: ClientListItem[] = [];
	for (const { canonical, rows: groupRows } of groups.values()) {
		const sorted = [...groupRows].sort(
			(a, b) => b.lastMessageAt.getTime() - a.lastMessageAt.getTime(),
		);
		const latest = sorted[0];
		if (!latest) continue;
		const primaryRow =
			sorted.find(
				(r) =>
					r.messenger === canonical.messenger && r.userId === canonical.userId,
			) ?? latest;
		const nameRow =
			sorted.find((r) => r.name) ??
			sorted.find((r) => r.username) ??
			primaryRow;

		items.push({
			messenger: canonical.messenger,
			userId: canonical.userId,
			name: primaryRow.name ?? nameRow.name,
			username: primaryRow.username ?? nameRow.username,
			hasAvatar: sorted.some((r) => r.hasAvatar),
			lastMessageText: latest.lastMessageText,
			lastMessageDirection: latest.lastMessageDirection as "in" | "out",
			lastMessageAt: latest.lastMessageAt,
			unread: sorted.some((r) => r.unreadCount > 0),
			unreadCount: sorted.reduce((sum, r) => sum + r.unreadCount, 0),
			assignedOperatorId: primaryRow.assignedOperatorId,
			assignedOperatorName: primaryRow.assignedOperatorName,
			tags: primaryRow.tags ?? [],
			linkedChannels: [
				...new Set(
					sorted
						.filter(
							(r) =>
								r.messenger !== canonical.messenger ||
								r.userId !== canonical.userId,
						)
						.map((r) => r.messenger),
				),
			],
		});
	}

	items.sort((a, b) => b.lastMessageAt.getTime() - a.lastMessageAt.getTime());
	return items.slice(offset, offset + limit);
}
