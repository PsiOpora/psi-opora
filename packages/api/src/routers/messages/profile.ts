import {
	getBotUserProfilesForGroup,
	getClientMessageStatsForGroup,
	listGroupIdentities,
} from "@psi-opora/db/queries";
import { bitrixProcedure } from "../../orpc";
import { clientThreadSchema } from "../../schemas/messages";
import {
	type ClientProfile,
	createAvatarUrl,
	type InboxMessenger,
} from "./types";

/** Карточка клиента для правой панели инбокса: профиль из bot_users + сводка
 * переписки — по группе identity, если канал объединён с другими (см. merge.ts). */
export const profile = bitrixProcedure
	.input(clientThreadSchema)
	.handler(async ({ input }): Promise<{ profile: ClientProfile }> => {
		const identities = await listGroupIdentities(input.messenger, input.userId);
		const [primary, ...secondaries] = identities;

		const [users, stats] = await Promise.all([
			getBotUserProfilesForGroup(identities),
			getClientMessageStatsForGroup(identities),
		]);

		const user = users.find(
			(row) =>
				row.messenger === primary.messenger && row.userId === primary.userId,
		);
		const blockedUsers = users.filter((row) => row.blockedAt !== null);
		const latestBlock = blockedUsers[0];

		return {
			profile: {
				messenger: input.messenger,
				userId: input.userId,
				canonicalMessenger: primary.messenger as InboxMessenger,
				canonicalUserId: primary.userId,
				linkedIdentities: secondaries.map((identity) => ({
					messenger: identity.messenger as InboxMessenger,
					userId: identity.userId,
				})),
				firstName: user?.firstName ?? null,
				lastName: user?.lastName ?? null,
				name: user?.name ?? null,
				username: user?.username ?? null,
				languageCode: user?.languageCode ?? null,
				isPremium: user?.isPremium ?? null,
				bio: user?.bio ?? null,
				avatarUrl: createAvatarUrl(
					primary.messenger,
					primary.userId,
					Boolean(user?.avatarS3Key),
				),
				source: user?.source ?? null,
				campaign: user?.campaign ?? null,
				firstSeenAt: user?.firstSeenAt?.toISOString() ?? null,
				presenceStatus: user?.presenceStatus ?? null,
				messengerLastSeenAt: user?.messengerLastSeenAt?.toISOString() ?? null,
				presenceObservedAt: user?.presenceObservedAt?.toISOString() ?? null,
				lastSeenAt: user?.lastSeenAt?.toISOString() ?? null,
				blockedAt: latestBlock?.blockedAt?.toISOString() ?? null,
				partiallyBlocked:
					blockedUsers.length > 0 && blockedUsers.length < identities.length,
				blockedByOperatorName: latestBlock?.blockedByOperatorName ?? null,
				stats: {
					totalCount: stats.totalCount,
					inCount: stats.inCount,
					outCount: stats.outCount,
					firstMessageAt: stats.firstMessageAt
						? new Date(stats.firstMessageAt).toISOString()
						: null,
					lastMessageAt: stats.lastMessageAt
						? new Date(stats.lastMessageAt).toISOString()
						: null,
				},
			},
		};
	});
