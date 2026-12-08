import {
	and,
	type Column,
	desc,
	eq,
	ilike,
	inArray,
	or,
	sql,
} from "drizzle-orm";
import type { Database } from "../client.types";
import { botConversations } from "../schema/bot-conversations";
import { botMessages } from "../schema/bot-messages";
import { botUsers } from "../schema/bot-users";
import { clientIdentityLinks } from "../schema/client-identity-links";
import { clientNotes } from "../schema/client-notes";
import { scheduledMessages } from "../schema/scheduled-messages";
import type { ClientIdentity } from "./client-identity-links";

export type BotUser = typeof botUsers.$inferSelect;
export type NewBotUser = typeof botUsers.$inferInsert;

export interface BotUserProfileEntry {
	messenger: string;
	userId: string;
	firstName?: string;
	lastName?: string;
	name?: string;
	username?: string;
	languageCode?: string;
	isPremium?: boolean;
	isBot?: boolean;
	bio?: string;
	photoFileId?: string;
	avatarS3Key?: string;
	source?: string;
	campaign?: string;
	rawProfile?: unknown;
}

export interface BotUserPresenceEntry {
	messenger: string;
	userId: string;
	status: string;
	lastSeenAt?: Date | null;
	observedAt?: Date;
}

function makeId(messenger: string, userId: string): string {
	return `${messenger}:${userId}`;
}

/**
 * Сохраняет/обновляет профиль клиента бота. При повторном обращении
 * новые непустые поля перезаписывают старые, а поля, не пришедшие в этот
 * раз (undefined), сохраняют прежнее значение — так профиль постепенно
 * дополняется данными из разных источников (апдейт, getChat, форма).
 */
export async function upsertBotUser(
	db: Database,
	entry: BotUserProfileEntry,
): Promise<void> {
	if (!db) return;

	const id = makeId(entry.messenger, entry.userId);
	const values: NewBotUser = {
		id,
		messenger: entry.messenger,
		userId: entry.userId,
		firstName: entry.firstName,
		lastName: entry.lastName,
		name: entry.name,
		username: entry.username,
		languageCode: entry.languageCode,
		isPremium: entry.isPremium,
		isBot: entry.isBot,
		bio: entry.bio,
		photoFileId: entry.photoFileId,
		avatarS3Key: entry.avatarS3Key,
		source: entry.source,
		campaign: entry.campaign,
		rawProfile: entry.rawProfile,
	};

	await db
		.insert(botUsers)
		.values(values)
		.onConflictDoUpdate({
			target: botUsers.id,
			set: {
				firstName: sql`coalesce(${values.firstName ?? null}, ${botUsers.firstName})`,
				lastName: sql`coalesce(${values.lastName ?? null}, ${botUsers.lastName})`,
				name: sql`coalesce(${values.name ?? null}, ${botUsers.name})`,
				username: sql`coalesce(${values.username ?? null}, ${botUsers.username})`,
				languageCode: sql`coalesce(${values.languageCode ?? null}, ${botUsers.languageCode})`,
				isPremium: sql`coalesce(${values.isPremium ?? null}, ${botUsers.isPremium})`,
				isBot: sql`coalesce(${values.isBot ?? null}, ${botUsers.isBot})`,
				bio: sql`coalesce(${values.bio ?? null}, ${botUsers.bio})`,
				photoFileId: sql`coalesce(${values.photoFileId ?? null}, ${botUsers.photoFileId})`,
				avatarS3Key: sql`coalesce(${values.avatarS3Key ?? null}, ${botUsers.avatarS3Key})`,
				source: sql`coalesce(${botUsers.source}, ${values.source ?? null})`,
				campaign: sql`coalesce(${botUsers.campaign}, ${values.campaign ?? null})`,
				rawProfile: sql`coalesce(${values.rawProfile != null ? JSON.stringify(values.rawProfile) : null}, ${botUsers.rawProfile})`,
				lastSeenAt: sql`now()`,
				updatedAt: sql`now()`,
			},
		});
}

/**
 * Сохраняет presence, полученный непосредственно от API мессенджера.
 * В отличие от bot_users.last_seen_at это не время сообщения/обновления
 * профиля, а настоящий online/last seen с учётом настроек приватности.
 */
export async function upsertBotUserPresence(
	db: Database,
	entry: BotUserPresenceEntry,
): Promise<void> {
	if (!db) return;

	const id = makeId(entry.messenger, entry.userId);
	const observedAt = entry.observedAt ?? new Date();
	await db
		.insert(botUsers)
		.values({
			id,
			messenger: entry.messenger,
			userId: entry.userId,
			presenceStatus: entry.status,
			messengerLastSeenAt: entry.lastSeenAt ?? null,
			presenceObservedAt: observedAt,
		})
		.onConflictDoUpdate({
			target: botUsers.id,
			set: {
				presenceStatus: entry.status,
				messengerLastSeenAt: entry.lastSeenAt ?? null,
				presenceObservedAt: observedAt,
				updatedAt: sql`now()`,
			},
		});
}

/** Обновляет presence только у уже известных клиентов. Используется для
 * глобального потока Telegram updateUserStatus, чтобы не импортировать в
 * инбокс всю адресную книгу подключённого личного аккаунта. */
export async function updateExistingBotUserPresence(
	db: Database,
	entry: BotUserPresenceEntry,
): Promise<void> {
	if (!db) return;

	await db
		.update(botUsers)
		.set({
			presenceStatus: entry.status,
			messengerLastSeenAt: entry.lastSeenAt ?? null,
			presenceObservedAt: entry.observedAt ?? new Date(),
			updatedAt: sql`now()`,
		})
		.where(eq(botUsers.id, makeId(entry.messenger, entry.userId)));
}

/**
 * Профили мессенджера, у которых уже есть исходное фото (photoFileId), но
 * ещё не перезалито в наше S3 (avatarS3Key) — список для разового backfill
 * (см. apps/tg-bot/scripts/backfill-avatars.ts).
 */
export async function listBotUsersMissingAvatarUpload(
	db: Database,
	messenger: string,
): Promise<Pick<BotUser, "userId" | "photoFileId">[]> {
	if (!db) return [];
	return db
		.select({ userId: botUsers.userId, photoFileId: botUsers.photoFileId })
		.from(botUsers)
		.where(
			and(
				eq(botUsers.messenger, messenger),
				sql`${botUsers.photoFileId} is not null`,
				sql`${botUsers.avatarS3Key} is null`,
			),
		);
}

/** Профиль клиента по мессенджеру и его user_id — для обогащения карточки CRM. */
export async function getBotUserProfile(
	db: Database,
	messenger: string,
	userId: string,
): Promise<BotUser | null> {
	if (!db) return null;
	const [row] = await db
		.select()
		.from(botUsers)
		.where(and(eq(botUsers.messenger, messenger), eq(botUsers.userId, userId)))
		.limit(1);
	return row ?? null;
}

/** Профили всех существующих каналов группы; свежие блокировки первыми среди заблокированных. */
export async function getBotUserProfilesForGroup(
	db: Database,
	identities: ClientIdentity[],
): Promise<BotUser[]> {
	if (!db || identities.length === 0) return [];
	return db
		.select()
		.from(botUsers)
		.where(
			inArray(
				botUsers.id,
				identities.map(({ messenger, userId }) => makeId(messenger, userId)),
			),
		)
		.orderBy(desc(botUsers.blockedAt));
}

export interface BotUserBlockOperator {
	operatorId?: string;
	operatorName?: string;
}

/**
 * Блокирует клиента на всех каналах группы identity разом: боты проверяют
 * blockedAt по своему (messenger,userId) одним запросом по PK, поэтому
 * метка должна стоять на каждом канале группы, а не только на каноническом.
 * Строки upsert'ятся — канал мог ещё не попасть в bot_users (например,
 * объединён оператором до первого входящего сообщения в него).
 */
export async function blockBotUsersForGroup(
	db: Database,
	identities: { messenger: string; userId: string }[],
	operator: BotUserBlockOperator,
): Promise<void> {
	if (!db || identities.length === 0) return;
	const now = new Date();
	const block = {
		blockedAt: now,
		blockedByOperatorId: operator.operatorId ?? null,
		blockedByOperatorName: operator.operatorName ?? null,
	};
	await db
		.insert(botUsers)
		.values(
			identities.map((identity) => ({
				id: makeId(identity.messenger, identity.userId),
				messenger: identity.messenger,
				userId: identity.userId,
				...block,
			})),
		)
		.onConflictDoUpdate({
			target: botUsers.id,
			set: { ...block, updatedAt: sql`now()` },
		});
}

/** Снимает блокировку со всех каналов группы identity. */
export async function unblockBotUsersForGroup(
	db: Database,
	identities: { messenger: string; userId: string }[],
): Promise<void> {
	if (!db || identities.length === 0) return;
	await db
		.update(botUsers)
		.set({
			blockedAt: null,
			blockedByOperatorId: null,
			blockedByOperatorName: null,
			updatedAt: sql`now()`,
		})
		.where(
			or(
				...identities.map((identity) =>
					and(
						eq(botUsers.messenger, identity.messenger),
						eq(botUsers.userId, identity.userId),
					),
				),
			),
		);
}

/**
 * Заблокирован ли клиент — горячий путь бота на каждое входящее сообщение,
 * поэтому один запрос по PK. Каналы, привязанные к уже заблокированной
 * группе ПОСЛЕ блокировки, метку не наследуют — их блокирует повторное
 * действие оператора (в инбоксе видно, что клиент заблокирован не весь).
 */
export async function isBotUserBlocked(
	db: Database,
	messenger: string,
	userId: string,
): Promise<boolean> {
	if (!db) return false;
	const [row] = await db
		.select({ blockedAt: botUsers.blockedAt })
		.from(botUsers)
		.where(eq(botUsers.id, makeId(messenger, userId)))
		.limit(1);
	return row?.blockedAt != null;
}

/** Все заблокированные клиенты, свежие первыми — для страницы управления
 * блокировками в дашборде. */
export async function listBlockedBotUsers(db: Database): Promise<BotUser[]> {
	if (!db) return [];
	return db
		.select()
		.from(botUsers)
		.where(sql`${botUsers.blockedAt} is not null`)
		.orderBy(desc(botUsers.blockedAt));
}

/** Поиск клиентов по имени/username/user_id — для ручной блокировки из
 * дашборда, когда диалога в инбоксе ещё нет под рукой. */
export async function searchBotUsers(
	db: Database,
	query: string,
	limit = 20,
): Promise<BotUser[]> {
	if (!db) return [];
	const trimmed = query.trim();
	if (!trimmed) return [];
	const pattern = `%${trimmed}%`;
	const username = trimmed.replace(/^@/, "");
	return db
		.select()
		.from(botUsers)
		.where(
			or(
				ilike(botUsers.firstName, pattern),
				ilike(botUsers.lastName, pattern),
				ilike(botUsers.name, pattern),
				username ? ilike(botUsers.username, `%${username}%`) : undefined,
				ilike(botUsers.userId, pattern),
			),
		)
		.orderBy(desc(botUsers.lastSeenAt))
		.limit(limit);
}

function identityPairs(
	identities: { messenger: string; userId: string }[],
	columns: { messenger: Column; userId: Column },
) {
	return or(
		...identities.map((identity) =>
			and(
				eq(columns.messenger, identity.messenger),
				eq(columns.userId, identity.userId),
			),
		),
	);
}

/**
 * Полное удаление клиента из нашей БД: профиль, история переписки, заметки,
 * состояние инбокса и связи объединения каналов — по всей группе identity
 * разом. В мессенджере у клиента и в Открытой линии Bitrix24 история
 * остаётся (там её удалить нельзя) — диалог в линии закрывается отдельно
 * на уровне API-роутера. Если клиент напишет снова, он заводится заново,
 * как новый. Таблицы воронки/метрики/касаний намеренно не трогаем: это
 * агрегатная аналитика, а не данные диалога.
 */
export async function deleteClientDataForGroup(
	db: Database,
	identities: { messenger: string; userId: string }[],
): Promise<void> {
	if (!db || identities.length === 0) return;

	// Один SQL-запрос атомарен в PostgreSQL и не требует интерактивной
	// транзакции, которую neon-http не поддерживает.
	const notes = db
		.delete(clientNotes)
		.where(identityPairs(identities, clientNotes));
	const messages = db
		.delete(botMessages)
		.where(identityPairs(identities, botMessages));
	const conversations = db
		.delete(botConversations)
		.where(identityPairs(identities, botConversations));
	const scheduled = db
		.delete(scheduledMessages)
		.where(identityPairs(identities, scheduledMessages));
	// Связи объединения удаляем с обеих сторон: secondary и primary.
	const links = db.delete(clientIdentityLinks).where(
		or(
			identityPairs(identities, clientIdentityLinks),
			identityPairs(identities, {
				messenger: clientIdentityLinks.primaryMessenger,
				userId: clientIdentityLinks.primaryUserId,
			}),
		),
	);
	const profiles = db
		.delete(botUsers)
		.where(identityPairs(identities, botUsers));

	await db.execute(sql`
		WITH deleted_notes AS (${notes.getSQL()}),
			deleted_messages AS (${messages.getSQL()}),
			deleted_conversations AS (${conversations.getSQL()}),
			deleted_scheduled AS (${scheduled.getSQL()}),
			deleted_links AS (${links.getSQL()})
		${profiles.getSQL()}
	`);
}
