import { and, eq, exists, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Database } from "../client.types";
import { clientIdentityLinks } from "../schema/client-identity-links";

export type ClientIdentityLink = typeof clientIdentityLinks.$inferSelect;

export interface ClientIdentity {
	messenger: string;
	userId: string;
}

function makeId(messenger: string, userId: string): string {
	return `${messenger}:${userId}`;
}

function sameIdentity(a: ClientIdentity, b: ClientIdentity): boolean {
	return a.messenger === b.messenger && a.userId === b.userId;
}

function hasDuplicateMessengers(links: ClientIdentityLink[]): boolean {
	return new Set(links.map((link) => link.messenger)).size !== links.length;
}

async function readIdentityGroup(db: Database, identity: ClientIdentity) {
	const outgoing = alias(clientIdentityLinks, "outgoing");
	const id = makeId(identity.messenger, identity.userId);
	const rows = await db
		.select()
		.from(clientIdentityLinks)
		.where(
			or(
				eq(clientIdentityLinks.id, id),
				and(
					eq(clientIdentityLinks.primaryMessenger, identity.messenger),
					eq(clientIdentityLinks.primaryUserId, identity.userId),
				),
				exists(
					db
						.select({ id: outgoing.id })
						.from(outgoing)
						.where(
							and(
								eq(outgoing.id, id),
								eq(
									outgoing.primaryMessenger,
									clientIdentityLinks.primaryMessenger,
								),
								eq(outgoing.primaryUserId, clientIdentityLinks.primaryUserId),
							),
						),
				),
			),
		);

	const link = rows.find((row) => row.id === id);
	const primary =
		link && link.primaryMessenger !== identity.messenger
			? { messenger: link.primaryMessenger, userId: link.primaryUserId }
			: identity;
	const secondaries = rows.filter(
		(row) =>
			row.primaryMessenger === primary.messenger &&
			row.primaryUserId === primary.userId,
	);
	const visible = secondaries.filter(
		(row) => row.messenger !== primary.messenger,
	);
	const ambiguous = hasDuplicateMessengers(visible);
	const identities: [ClientIdentity, ...ClientIdentity[]] = ambiguous
		? [identity]
		: [
				primary,
				...visible.map(({ messenger, userId }) => ({ messenger, userId })),
			];

	return {
		identities,
		// Не переносим скрытые связи и не превращаем их в активные при слиянии.
		requiresUnmerge:
			ambiguous ||
			visible.length !== secondaries.length ||
			link?.primaryMessenger === identity.messenger ||
			(!sameIdentity(primary, identity) &&
				rows.some(
					(row) =>
						row.primaryMessenger === identity.messenger &&
						row.primaryUserId === identity.userId,
				)),
	};
}

/** Каноническая identity, если её группа однозначна; иначе исходная identity. */
export async function resolveCanonicalIdentity(
	db: Database,
	messenger: string,
	userId: string,
): Promise<ClientIdentity> {
	const [primary] = await listGroupIdentities(db, messenger, userId);
	return primary;
}

/** Каноническая identity (первой) и её каналы; неоднозначные группы изолированы. */
export async function listGroupIdentities(
	db: Database,
	messenger: string,
	userId: string,
): Promise<[ClientIdentity, ...ClientIdentity[]]> {
	const identity = { messenger, userId };
	if (!db) return [identity];
	return (await readIdentityGroup(db, identity)).identities;
}

export interface MergeClientIdentitiesEntry {
	messenger: string;
	userId: string;
	intoMessenger: string;
	intoUserId: string;
	operatorId?: string;
	operatorName?: string;
}

/**
 * Мёржит identity (messenger,userId) в канал (intoMessenger,intoUserId) —
 * второй становится/остаётся каноническим (primary). Если у цели уже есть
 * свой primary (её саму уже с кем-то объединили), поглощаемая identity
 * подвешивается под этот истинный root, а не под промежуточное звено —
 * так primary никогда сама не оказывается чьей-то secondary (инвариант,
 * на который опирается resolveCanonicalIdentity: один шаг резолвинга).
 */
export async function mergeClientIdentities(
	db: Database,
	entry: MergeClientIdentitiesEntry,
): Promise<ClientIdentity> {
	const source: ClientIdentity = {
		messenger: entry.messenger,
		userId: entry.userId,
	};
	const target: ClientIdentity = {
		messenger: entry.intoMessenger,
		userId: entry.intoUserId,
	};

	if (sameIdentity(source, target)) {
		throw new Error("Нельзя объединить клиента с самим собой");
	}
	if (source.messenger === target.messenger) {
		throw new Error(
			"Нельзя объединять два аккаунта одного мессенджера — ответ может уйти не в тот аккаунт",
		);
	}
	if (!db) return target;

	return db.transaction(
		async (tx) => {
			// Сериализуем записи, даже если у целевой группы ещё нет ни одной связи.
			// Обычные чтения продолжаются; удаление связей тоже ждёт эту блокировку.
			await tx.execute(
				sql`LOCK TABLE ${clientIdentityLinks} IN SHARE ROW EXCLUSIVE MODE`,
			);
			const sourceGroup = await readIdentityGroup(tx, source);
			const targetGroup = await readIdentityGroup(tx, target);
			const [root] = targetGroup.identities;

			if (
				sourceGroup.requiresUnmerge ||
				targetGroup.requiresUnmerge ||
				sameIdentity(root, source)
			) {
				throw new Error(
					"Не удалось объединить каналы — сначала расцепите существующие связи",
				);
			}
			const targetMessengers = new Set(
				targetGroup.identities.map((identity) => identity.messenger),
			);
			if (
				sourceGroup.identities.some((identity) =>
					targetMessengers.has(identity.messenger),
				)
			) {
				throw new Error(
					"Нельзя объединять два аккаунта одного мессенджера — ответ может уйти не в тот аккаунт",
				);
			}

			const id = makeId(source.messenger, source.userId);
			await tx
				.insert(clientIdentityLinks)
				.values({
					id,
					messenger: source.messenger,
					userId: source.userId,
					primaryMessenger: root.messenger,
					primaryUserId: root.userId,
					mergedByOperatorId: entry.operatorId,
					mergedByOperatorName: entry.operatorName,
				})
				.onConflictDoUpdate({
					target: clientIdentityLinks.id,
					set: {
						primaryMessenger: root.messenger,
						primaryUserId: root.userId,
						mergedByOperatorId: entry.operatorId,
						mergedByOperatorName: entry.operatorName,
						createdAt: new Date(),
					},
				});

			// Поглощаемая identity могла сама быть primary для кого-то — переподвешиваем
			// её secondary под новый root, чтобы объединять целые группы одним действием.
			await tx
				.update(clientIdentityLinks)
				.set({ primaryMessenger: root.messenger, primaryUserId: root.userId })
				.where(
					and(
						eq(clientIdentityLinks.primaryMessenger, source.messenger),
						eq(clientIdentityLinks.primaryUserId, source.userId),
					),
				);

			return root;
		},
		{ isolationLevel: "read committed" },
	);
}

/** Расцепляет канал — он снова становится независимым клиентом. */
export async function unmergeClientIdentity(
	db: Database,
	messenger: string,
	userId: string,
): Promise<void> {
	if (!db) return;
	await db
		.delete(clientIdentityLinks)
		.where(eq(clientIdentityLinks.id, makeId(messenger, userId)));
}

/** Вся таблица связей одним запросом — для схлопывания списка клиентов (таблица маленькая). */
export async function listAllIdentityLinks(
	db: Database,
): Promise<ClientIdentityLink[]> {
	if (!db) return [];
	const links = await db
		.select()
		.from(clientIdentityLinks)
		.where(
			ne(clientIdentityLinks.messenger, clientIdentityLinks.primaryMessenger),
		);
	const groups = new Map<string, ClientIdentityLink[]>();
	for (const link of links) {
		const key = makeId(link.primaryMessenger, link.primaryUserId);
		const group = groups.get(key);
		if (group) group.push(link);
		else groups.set(key, [link]);
	}
	return [...groups.values()].flatMap((group) =>
		hasDuplicateMessengers(group) ? [] : group,
	);
}
