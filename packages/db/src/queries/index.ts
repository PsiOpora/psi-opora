/**
 * Node.js запросы к PostgreSQL. В k3s используется драйвер node-postgres.
 */
import { db, getTransactionalDatabase } from "../client";
import {
	getBitrixCrmLink as _getBitrixCrmLink,
	listBitrixCrmLinksByContactIds as _listBitrixCrmLinksByContactIds,
	upsertBitrixCrmLink as _upsertBitrixCrmLink,
} from "./bitrix-crm-links";
import {
	claimBookPreorderDealPaidSync as _claimBookPreorderDealPaidSync,
	claimBookPreorderPaidNotification as _claimBookPreorderPaidNotification,
	finalizeBookPreorderDripStep as _finalizeBookPreorderDripStep,
	getBookPreorderOrder as _getBookPreorderOrder,
	getBookPreorderOrderByOrderNo as _getBookPreorderOrderByOrderNo,
	listReservedBookPreorderOrders as _listReservedBookPreorderOrders,
	markBookPreorderAwaitingPayment as _markBookPreorderAwaitingPayment,
	markBookPreorderDeclined as _markBookPreorderDeclined,
	markBookPreorderPaid as _markBookPreorderPaid,
	markBookPreorderReserved as _markBookPreorderReserved,
	recordBookPreorderDripAnyClick as _recordBookPreorderDripAnyClick,
	recordBookPreorderDripDeferred as _recordBookPreorderDripDeferred,
	releaseBookPreorderDealPaidSync as _releaseBookPreorderDealPaidSync,
	releaseBookPreorderDripStep as _releaseBookPreorderDripStep,
	releaseBookPreorderPaidNotification as _releaseBookPreorderPaidNotification,
	reserveBookPreorderDripStep as _reserveBookPreorderDripStep,
	setBookPreorderPriceDeadline as _setBookPreorderPriceDeadline,
	setBookPreorderShipping as _setBookPreorderShipping,
	upsertBookPreorderOrder as _upsertBookPreorderOrder,
	type NewBookPreorderOrderEntry,
} from "./book-preorder-orders";
import {
	getBotConnector as _getBotConnector,
	markBotConnectorWebhookConfigured as _markBotConnectorWebhookConfigured,
	removeBotConnector as _removeBotConnector,
	upsertBotConnector as _upsertBotConnector,
} from "./bot-connectors";
import {
	addConversationTag as _addConversationTag,
	assignConversation as _assignConversation,
	assignConversationIfUnassigned as _assignConversationIfUnassigned,
	deleteConversation as _deleteConversation,
	deleteConversationsForGroup as _deleteConversationsForGroup,
	getConversationDeletionVersionForGroup as _getConversationDeletionVersionForGroup,
	getConversationMeta as _getConversationMeta,
	markConversationRead as _markConversationRead,
	setConversationTags as _setConversationTags,
	type ConversationAssignment,
} from "./bot-conversations";
import {
	getBotFunnelDropReasonsByDateRange as _getBotFunnelDropReasonsByDateRange,
	getBotFunnelEventsByDateRange as _getBotFunnelEventsByDateRange,
	getBotFunnelStepClients as _getBotFunnelStepClients,
	getBotFunnelTrendByDay as _getBotFunnelTrendByDay,
	getBotFunnelUniqueStepCountsByDateRange as _getBotFunnelUniqueStepCountsByDateRange,
	upsertBotFunnelEvent as _upsertBotFunnelEvent,
} from "./bot-funnel";
import {
	createBotGuideCampaign as _createBotGuideCampaign,
	deleteBotGuideCampaign as _deleteBotGuideCampaign,
	getBotGuideCampaign as _getBotGuideCampaign,
	getBotGuideCampaignByKeyword as _getBotGuideCampaignByKeyword,
	listBotGuideCampaigns as _listBotGuideCampaigns,
	updateBotGuideCampaign as _updateBotGuideCampaign,
} from "./bot-guide-campaigns";
import {
	createMarketingCampaign as _createMarketingCampaign,
	deleteMarketingCampaign as _deleteMarketingCampaign,
	getMarketingCampaignByCode as _getMarketingCampaignByCode,
	isGuideCampaignKeywordTaken as _isGuideCampaignKeywordTaken,
	listMarketingCampaigns as _listMarketingCampaigns,
	updateMarketingCampaign as _updateMarketingCampaign,
} from "./marketing-campaigns";
import {
	getBotGuideDelivery as _getBotGuideDelivery,
	getPendingGuideDiagnosticDelivery as _getPendingGuideDiagnosticDelivery,
	listClientGuideActivity as _listClientGuideActivity,
	listDueGuideFollowUps as _listDueGuideFollowUps,
	listGuideCampaignStats as _listGuideCampaignStats,
	markGuideDiagnosticRequested as _markGuideDiagnosticRequested,
	markGuideFollowUpSent as _markGuideFollowUpSent,
	upsertBotGuideDelivery as _upsertBotGuideDelivery,
	type NewBotGuideDeliveryEntry,
} from "./bot-guide-deliveries";
import {
	listGuideViewers as _listGuideViewers,
	recordBotGuideView as _recordBotGuideView,
	type GuideViewMeta,
	type RecordedGuideView,
} from "./bot-guide-views";
import {
	botMessageExistsByExternalId as _botMessageExistsByExternalId,
	getBotMessageMedia as _getBotMessageMedia,
	getClientMessageStats as _getClientMessageStats,
	getClientMessageStatsForGroup as _getClientMessageStatsForGroup,
	getDeletableBotMessage as _getDeletableBotMessage,
	getEditableBotMessage as _getEditableBotMessage,
	insertBotMessage as _insertBotMessage,
	listAllBotMessages as _listAllBotMessages,
	listAllBotMessagesForGroup as _listAllBotMessagesForGroup,
	listBotMessages as _listBotMessages,
	listBotMessagesBefore as _listBotMessagesBefore,
	searchBotMessages as _searchBotMessages,
	listBotMessagesSince as _listBotMessagesSince,
	listBotMessagesSinceForGroup as _listBotMessagesSinceForGroup,
	listClientsWithLastMessage as _listClientsWithLastMessage,
	markBotMessageDeleted as _markBotMessageDeleted,
	markBotMessageGuideEmailSent as _markBotMessageGuideEmailSent,
	markOutgoingBotMessagesRead as _markOutgoingBotMessagesRead,
	setBotMessageBitrixExternalId as _setBotMessageBitrixExternalId,
	updateBotMessageExternalResult as _updateBotMessageExternalResult,
	updateBotMessageStatus as _updateBotMessageStatus,
	updateBotMessageText as _updateBotMessageText,
	type BotMessageEntry,
	type BotMessageMedia,
	type ClientIdentityRef,
	type ClientListItem,
	type ClientMessageStats,
	type MessageDeliveryStatus,
} from "./bot-messages";
import {
	getBotTextsRecord as _getBotTextsRecord,
	saveBotTexts as _saveBotTexts,
} from "./bot-texts";
import {
	resolveTelegramPersonalDialogUserId as _resolveTelegramPersonalDialogUserId,
} from "./telegram-personal-dialog";
import {
	blockBotUsersForGroup as _blockBotUsersForGroup,
	deleteClientDataForGroup as _deleteClientDataForGroup,
	getBotUserProfile as _getBotUserProfile,
	getBotUserProfilesForGroup as _getBotUserProfilesForGroup,
	isBotUserBlocked as _isBotUserBlocked,
	listBlockedBotUsers as _listBlockedBotUsers,
	listBotUsersMissingAvatarUpload as _listBotUsersMissingAvatarUpload,
	searchBotUsers as _searchBotUsers,
	unblockBotUsersForGroup as _unblockBotUsersForGroup,
	updateExistingBotUserPresence as _updateExistingBotUserPresence,
	upsertBotUser as _upsertBotUser,
	upsertBotUserPresence as _upsertBotUserPresence,
	type BotUserBlockOperator,
	type BotUserProfileEntry,
} from "./bot-users";
import {
	listAllIdentityLinks as _listAllIdentityLinks,
	listGroupIdentities as _listGroupIdentities,
	mergeClientIdentities as _mergeClientIdentities,
	resolveCanonicalIdentity as _resolveCanonicalIdentity,
	unmergeClientIdentity as _unmergeClientIdentity,
	type ClientIdentity,
	type ClientIdentityLink,
	type MergeClientIdentitiesEntry,
} from "./client-identity-links";
import {
	dismissMergeSuggestion as _dismissMergeSuggestion,
	listDismissedPartnerKeys as _listDismissedPartnerKeys,
	type DismissMergeSuggestionEntry,
} from "./client-merge-dismissals";
import {
	addClientNote as _addClientNote,
	deleteClientNote as _deleteClientNote,
	listClientNotes as _listClientNotes,
	listClientNotesForGroup as _listClientNotesForGroup,
	type NewClientNoteEntry,
} from "./client-notes";
import {
	deleteQuickReply as _deleteQuickReply,
	listQuickReplies as _listQuickReplies,
	saveQuickReply as _saveQuickReply,
} from "./quick-replies";

export * from "./ad-search-queries";
export * from "./ad-touches";
export * from "./ads";
export * from "./backup";
export type { BitrixCrmLink } from "./bitrix-crm-links";
export type {
	BookPreorderOrder,
	BookPreorderOrderStatus,
	NewBookPreorderOrderEntry,
} from "./book-preorder-orders";
export type { BotConnector } from "./bot-connectors";
export type {
	BotConversation,
	ConversationAssignment,
} from "./bot-conversations";
export type {
	BotFunnelDropReasonCount,
	BotFunnelEvent,
	BotFunnelStepClient,
	BotFunnelTrendDay,
	BotFunnelUniqueStepCount,
	NewBotFunnelEvent,
} from "./bot-funnel";
export type {
	BotGuideCampaign,
	NewBotGuideCampaign,
} from "./bot-guide-campaigns";
export type {
	MarketingCampaign,
	NewMarketingCampaign,
} from "./marketing-campaigns";
export type {
	BotGuideDelivery,
	ClientGuideActivity,
	DueGuideFollowUp,
	GuideCampaignStats,
	NewBotGuideDeliveryEntry,
} from "./bot-guide-deliveries";
export type {
	BotGuideView,
	GuideViewer,
	GuideViewMeta,
	RecordedGuideView,
} from "./bot-guide-views";
export * from "./bot-guides";
export type {
	BotMessage,
	BotMessageEntry,
	BotMessageMedia,
	ClientIdentityRef,
	ClientListItem,
	ClientMessageStats,
	MessageDeliveryStatus,
	NewBotMessage,
} from "./bot-messages";
export type { BotText } from "./bot-texts";
export type { BotUser, BotUserBlockOperator, BotUserProfileEntry, NewBotUser } from "./bot-users";
export * from "./broadcast";
export type {
	ClientIdentity,
	ClientIdentityLink,
	MergeClientIdentitiesEntry,
} from "./client-identity-links";
export type { DismissMergeSuggestionEntry } from "./client-merge-dismissals";
export type { ClientNote, NewClientNoteEntry } from "./client-notes";
export * from "./deal-dictionaries";
export * from "./deal-stage-history";
export * from "./deals";
export * from "./email-campaign";
export * from "./email-events";
export * from "./email-lists";
export * from "./email-provider";
export * from "./email-suppressions";
export * from "./email-templates";
export * from "./max-personal";
export * from "./outreach";
export * from "./outreach-pacing";
export * from "./postbox";
export type { QuickReply } from "./quick-replies";
export * from "./resend";
export * from "./rusender";
export * from "./scheduled-messages";
export * from "./smtp-bz";
export * from "./telegram-personal";
export * from "./unisender";
export * from "./whatsapp-personal";
export * from "./yandex-metrika";

export async function getBotConnector(messenger: string) {
	return _getBotConnector(db, messenger);
}

export async function upsertBitrixCrmLink(
	entry: Parameters<typeof _upsertBitrixCrmLink>[1],
): Promise<void> {
	return _upsertBitrixCrmLink(db, entry);
}

export async function getBitrixCrmLink(messenger: string, userId: string) {
	return _getBitrixCrmLink(db, messenger, userId);
}

export async function listBitrixCrmLinksByContactIds(
	portalKey: string,
	contactIds: string[],
) {
	return _listBitrixCrmLinksByContactIds(db, portalKey, contactIds);
}

export async function resolveTelegramPersonalDialogUserId(
	canonicalUserId: string,
	connectorId: string,
): Promise<string> {
	return _resolveTelegramPersonalDialogUserId(
		db,
		canonicalUserId,
		connectorId,
	);
}

export async function upsertBotConnector(
	data: Parameters<typeof _upsertBotConnector>[1],
): Promise<void> {
	return _upsertBotConnector(db, data);
}

export async function markBotConnectorWebhookConfigured(
	messenger: string,
): Promise<void> {
	return _markBotConnectorWebhookConfigured(db, messenger);
}

export async function removeBotConnector(messenger: string): Promise<void> {
	return _removeBotConnector(db, messenger);
}

export async function insertBotMessage(
	entry: BotMessageEntry,
	options?: Parameters<typeof _insertBotMessage>[2],
): Promise<string | undefined> {
	return _insertBotMessage(db, entry, options);
}

export async function getBotMessageMedia(
	id: string,
): Promise<BotMessageMedia | null> {
	return _getBotMessageMedia(db, id);
}

export async function getEditableBotMessage(id: string, operatorId: string) {
	return _getEditableBotMessage(db, id, operatorId);
}

export async function getDeletableBotMessage(id: string, operatorId: string) {
	return _getDeletableBotMessage(db, id, operatorId);
}

export async function updateBotMessageText(id: string, text: string) {
	return _updateBotMessageText(db, id, text);
}

export async function markBotMessageDeleted(id: string, operatorId: string) {
	return _markBotMessageDeleted(db, id, operatorId);
}

export async function setBotMessageBitrixExternalId(
	id: string,
	bitrixExternalId: string,
): Promise<void> {
	return _setBotMessageBitrixExternalId(db, id, bitrixExternalId);
}

export async function markBotMessageGuideEmailSent(id: string): Promise<void> {
	return _markBotMessageGuideEmailSent(db, id);
}

export async function markOutgoingBotMessagesRead(
	params: Parameters<typeof _markOutgoingBotMessagesRead>[1],
): Promise<number> {
	return _markOutgoingBotMessagesRead(db, params);
}

export async function botMessageExistsByExternalId(
	params: Parameters<typeof _botMessageExistsByExternalId>[1],
): Promise<boolean> {
	return _botMessageExistsByExternalId(db, params);
}

export async function updateBotMessageStatus(
	externalId: string,
	status: MessageDeliveryStatus,
): Promise<void> {
	return _updateBotMessageStatus(db, externalId, status);
}

export async function updateBotMessageExternalResult(
	id: string,
	externalId: string | undefined,
	status: MessageDeliveryStatus,
): Promise<void> {
	return _updateBotMessageExternalResult(db, id, externalId, status);
}

export async function listBotMessages(
	messenger: string,
	userId: string,
	limit?: number,
	connectorId?: string,
) {
	return _listBotMessages(db, messenger, userId, limit, connectorId);
}

export async function listBotMessagesBefore(
	messenger: string,
	userId: string,
	before: Date,
	limit?: number,
	connectorId?: string,
) {
	return _listBotMessagesBefore(
		db,
		messenger,
		userId,
		before,
		limit,
		connectorId,
	);
}

export async function searchBotMessages(
	messenger: string,
	userId: string,
	query: string,
	limit?: number,
	connectorId?: string,
) {
	return _searchBotMessages(db, messenger, userId, query, limit, connectorId);
}

export async function listAllBotMessages(messenger: string, userId: string) {
	return _listAllBotMessages(db, messenger, userId);
}

export async function listAllBotMessagesForGroup(
	identities: ClientIdentityRef[],
) {
	return _listAllBotMessagesForGroup(db, identities);
}

export async function listBotMessagesSince(
	messenger: string,
	userId: string,
	since: Date,
	limit?: number,
	connectorId?: string,
) {
	return _listBotMessagesSince(
		db,
		messenger,
		userId,
		since,
		limit,
		connectorId,
	);
}

export async function listBotMessagesSinceForGroup(
	identities: ClientIdentityRef[],
	since: Date,
	limit?: number,
) {
	return _listBotMessagesSinceForGroup(db, identities, since, limit);
}

export async function getBotTextsRecord(): Promise<Record<string, string>> {
	return _getBotTextsRecord(db);
}

export async function saveBotTexts(
	entries: Record<string, string>,
): Promise<void> {
	return _saveBotTexts(db, entries);
}

export async function upsertBotFunnelEvent(
	data: Parameters<typeof _upsertBotFunnelEvent>[1],
): Promise<void> {
	return _upsertBotFunnelEvent(db, data);
}

export async function getBotFunnelEventsByDateRange(
	fromDate: string,
	toDate: string,
) {
	return _getBotFunnelEventsByDateRange(db, fromDate, toDate);
}

export async function getBotFunnelUniqueStepCountsByDateRange(
	fromDate: string,
	toDate: string,
) {
	return _getBotFunnelUniqueStepCountsByDateRange(db, fromDate, toDate);
}

export async function getBotFunnelDropReasonsByDateRange(
	fromDate: string,
	toDate: string,
) {
	return _getBotFunnelDropReasonsByDateRange(db, fromDate, toDate);
}

export async function getBotFunnelStepClients(
	params: Parameters<typeof _getBotFunnelStepClients>[1],
) {
	return _getBotFunnelStepClients(db, params);
}

export async function getBotFunnelTrendByDay(
	fromDate: string,
	toDate: string,
	includeTest = false,
) {
	return _getBotFunnelTrendByDay(db, fromDate, toDate, includeTest);
}

export async function upsertBotUser(entry: BotUserProfileEntry): Promise<void> {
	return _upsertBotUser(db, entry);
}

export async function upsertBotUserPresence(
	entry: Parameters<typeof _upsertBotUserPresence>[1],
): Promise<void> {
	return _upsertBotUserPresence(db, entry);
}

export async function updateExistingBotUserPresence(
	entry: Parameters<typeof _updateExistingBotUserPresence>[1],
): Promise<void> {
	return _updateExistingBotUserPresence(db, entry);
}

export async function getBotUserProfile(messenger: string, userId: string) {
	return _getBotUserProfile(db, messenger, userId);
}

export async function getBotUserProfilesForGroup(identities: ClientIdentity[]) {
	return _getBotUserProfilesForGroup(db, identities);
}

export async function listBotUsersMissingAvatarUpload(messenger: string) {
	return _listBotUsersMissingAvatarUpload(db, messenger);
}

export async function blockBotUsersForGroup(
	identities: ClientIdentity[],
	operator: BotUserBlockOperator,
): Promise<void> {
	return _blockBotUsersForGroup(db, identities, operator);
}

export async function unblockBotUsersForGroup(
	identities: ClientIdentity[],
): Promise<void> {
	return _unblockBotUsersForGroup(db, identities);
}

export async function isBotUserBlocked(
	messenger: string,
	userId: string,
): Promise<boolean> {
	return _isBotUserBlocked(db, messenger, userId);
}

export async function listBlockedBotUsers() {
	return _listBlockedBotUsers(db);
}

export async function searchBotUsers(query: string, limit?: number) {
	return _searchBotUsers(db, query, limit);
}

export async function deleteClientDataForGroup(
	identities: ClientIdentity[],
): Promise<void> {
	return _deleteClientDataForGroup(db, identities);
}

export async function getClientMessageStats(
	messenger: string,
	userId: string,
): Promise<ClientMessageStats> {
	return _getClientMessageStats(db, messenger, userId);
}

export async function getClientMessageStatsForGroup(
	identities: ClientIdentityRef[],
): Promise<ClientMessageStats> {
	return _getClientMessageStatsForGroup(db, identities);
}

export async function listClientsWithLastMessage(
	options?: Parameters<typeof _listClientsWithLastMessage>[1],
): Promise<ClientListItem[]> {
	return _listClientsWithLastMessage(db, options);
}

export async function markConversationRead(
	messenger: string,
	userId: string,
): Promise<void> {
	return _markConversationRead(db, messenger, userId);
}

export async function assignConversation(
	entry: ConversationAssignment,
): Promise<void> {
	return _assignConversation(db, entry);
}

export async function assignConversationIfUnassigned(
	entry: ConversationAssignment,
): Promise<void> {
	return _assignConversationIfUnassigned(db, entry);
}

export async function deleteConversation(
	messenger: string,
	userId: string,
	operatorId: string,
): Promise<void> {
	return _deleteConversation(db, messenger, userId, operatorId);
}

export async function deleteConversationsForGroup(
	identities: ClientIdentityRef[],
	operatorId: string,
): Promise<void> {
	return _deleteConversationsForGroup(db, identities, operatorId);
}

export async function getConversationDeletionVersionForGroup(
	identities: ClientIdentityRef[],
): Promise<string> {
	return _getConversationDeletionVersionForGroup(db, identities);
}

export async function getConversationMeta(messenger: string, userId: string) {
	return _getConversationMeta(db, messenger, userId);
}

export async function setConversationTags(
	messenger: string,
	userId: string,
	tags: string[],
): Promise<void> {
	return _setConversationTags(db, messenger, userId, tags);
}

export async function addConversationTag(
	messenger: string,
	userId: string,
	tag: string,
): Promise<void> {
	return _addConversationTag(db, messenger, userId, tag);
}

export async function listClientNotes(messenger: string, userId: string) {
	return _listClientNotes(db, messenger, userId);
}

export async function listClientNotesForGroup(identities: ClientIdentityRef[]) {
	return _listClientNotesForGroup(db, identities);
}

export async function addClientNote(entry: NewClientNoteEntry) {
	return _addClientNote(db, entry);
}

export async function deleteClientNote(noteId: string): Promise<void> {
	return _deleteClientNote(db, noteId);
}

export async function resolveCanonicalIdentity(
	messenger: string,
	userId: string,
): Promise<ClientIdentity> {
	return _resolveCanonicalIdentity(db, messenger, userId);
}

export async function listGroupIdentities(
	messenger: string,
	userId: string,
): Promise<[ClientIdentity, ...ClientIdentity[]]> {
	return _listGroupIdentities(db, messenger, userId);
}

export async function mergeClientIdentities(
	entry: MergeClientIdentitiesEntry,
): Promise<ClientIdentity> {
	return _mergeClientIdentities(await getTransactionalDatabase(), entry);
}

export async function unmergeClientIdentity(
	messenger: string,
	userId: string,
): Promise<void> {
	return _unmergeClientIdentity(db, messenger, userId);
}

export async function listAllIdentityLinks(): Promise<ClientIdentityLink[]> {
	return _listAllIdentityLinks(db);
}

export async function dismissMergeSuggestion(
	entry: DismissMergeSuggestionEntry,
): Promise<void> {
	return _dismissMergeSuggestion(db, entry);
}

export async function listDismissedPartnerKeys(
	keys: string[],
): Promise<Set<string>> {
	return _listDismissedPartnerKeys(db, keys);
}

export async function listQuickReplies() {
	return _listQuickReplies(db);
}

export async function saveQuickReply(entry: {
	id?: string;
	title: string;
	text: string;
}) {
	return _saveQuickReply(db, entry);
}

export async function deleteQuickReply(id: string): Promise<void> {
	return _deleteQuickReply(db, id);
}

export async function listBotGuideCampaigns() {
	return _listBotGuideCampaigns(db);
}

export async function getBotGuideCampaign(id: string) {
	return _getBotGuideCampaign(db, id);
}

export async function getBotGuideCampaignByKeyword(keyword: string) {
	return _getBotGuideCampaignByKeyword(db, keyword);
}

export async function createBotGuideCampaign(
	campaign: Parameters<typeof _createBotGuideCampaign>[1],
): Promise<void> {
	return _createBotGuideCampaign(db, campaign);
}

export async function updateBotGuideCampaign(
	id: string,
	patch: Parameters<typeof _updateBotGuideCampaign>[2],
): Promise<void> {
	return _updateBotGuideCampaign(db, id, patch);
}

export async function deleteBotGuideCampaign(id: string): Promise<void> {
	return _deleteBotGuideCampaign(db, id);
}

export async function listMarketingCampaigns() {
	return _listMarketingCampaigns(db);
}

export async function getMarketingCampaignByCode(code: string) {
	return _getMarketingCampaignByCode(db, code);
}

export async function isGuideCampaignKeywordTaken(
	code: string,
): Promise<boolean> {
	return _isGuideCampaignKeywordTaken(db, code);
}

export async function createMarketingCampaign(
	campaign: Parameters<typeof _createMarketingCampaign>[1],
): Promise<void> {
	return _createMarketingCampaign(db, campaign);
}

export async function updateMarketingCampaign(
	id: string,
	patch: Parameters<typeof _updateMarketingCampaign>[2],
): Promise<void> {
	return _updateMarketingCampaign(db, id, patch);
}

export async function deleteMarketingCampaign(id: string): Promise<void> {
	return _deleteMarketingCampaign(db, id);
}

export async function upsertBotGuideDelivery(
	entry: NewBotGuideDeliveryEntry,
): Promise<void> {
	return _upsertBotGuideDelivery(db, entry);
}

export async function getBotGuideDelivery(
	messenger: string,
	userId: string,
	campaignId: string,
) {
	return _getBotGuideDelivery(db, messenger, userId, campaignId);
}

export async function getPendingGuideDiagnosticDelivery(
	messenger: string,
	userId: string,
) {
	return _getPendingGuideDiagnosticDelivery(db, messenger, userId);
}

export async function listDueGuideFollowUps() {
	return _listDueGuideFollowUps(db);
}

export async function listClientGuideActivity(
	messenger: string,
	userId: string,
) {
	return _listClientGuideActivity(db, messenger, userId);
}

export async function listGuideCampaignStats() {
	return _listGuideCampaignStats(db);
}

export async function markGuideFollowUpSent(id: string): Promise<void> {
	return _markGuideFollowUpSent(db, id);
}

export async function markGuideDiagnosticRequested(
	id: string,
	dealId?: number,
): Promise<void> {
	return _markGuideDiagnosticRequested(db, id, dealId);
}

export async function recordBotGuideView(
	token: string,
	meta?: GuideViewMeta,
): Promise<RecordedGuideView | null> {
	return _recordBotGuideView(db, token, meta);
}

export async function listGuideViewers(
	opts?: Parameters<typeof _listGuideViewers>[1],
) {
	return _listGuideViewers(db, opts);
}

export async function upsertBookPreorderOrder(
	entry: NewBookPreorderOrderEntry,
) {
	return _upsertBookPreorderOrder(db, entry);
}

export async function getBookPreorderOrder(messenger: string, userId: string) {
	return _getBookPreorderOrder(db, messenger, userId);
}

export async function getBookPreorderOrderByOrderNo(orderNo: number) {
	return _getBookPreorderOrderByOrderNo(db, orderNo);
}

export async function listReservedBookPreorderOrders() {
	return _listReservedBookPreorderOrders(db);
}

export async function markBookPreorderAwaitingPayment(
	id: string,
	patch: Parameters<typeof _markBookPreorderAwaitingPayment>[2],
	expectedStatus?: "reserved",
) {
	return _markBookPreorderAwaitingPayment(db, id, patch, expectedStatus);
}

export async function markBookPreorderPaid(orderNo: number) {
	return _markBookPreorderPaid(db, orderNo);
}

export async function claimBookPreorderPaidNotification(id: string) {
	return _claimBookPreorderPaidNotification(db, id);
}

export async function releaseBookPreorderPaidNotification(id: string) {
	return _releaseBookPreorderPaidNotification(db, id);
}

export async function claimBookPreorderDealPaidSync(id: string) {
	return _claimBookPreorderDealPaidSync(db, id);
}

export async function releaseBookPreorderDealPaidSync(id: string) {
	return _releaseBookPreorderDealPaidSync(db, id);
}

export async function markBookPreorderDeclined(
	id: string,
	expectedStatus?: "reserved",
) {
	return _markBookPreorderDeclined(db, id, expectedStatus);
}

/** Возвращает заказ предзаказа в статус брони. */
export async function markBookPreorderReserved(id: string) {
	return _markBookPreorderReserved(db, id);
}

export async function setBookPreorderShipping(
	id: string,
	shipping: Parameters<typeof _setBookPreorderShipping>[2],
) {
	return _setBookPreorderShipping(db, id, shipping);
}

export async function setBookPreorderPriceDeadline(
	id: string,
	preorderPriceExpiresAt: Date,
) {
	return _setBookPreorderPriceDeadline(db, id, preorderPriceExpiresAt);
}

export async function reserveBookPreorderDripStep(
	id: string,
	previousStep: number,
	nextStep: number,
) {
	return _reserveBookPreorderDripStep(db, id, previousStep, nextStep);
}

export async function finalizeBookPreorderDripStep(id: string, step: number) {
	return _finalizeBookPreorderDripStep(db, id, step);
}

export async function releaseBookPreorderDripStep(
	id: string,
	claimedStep: number,
	previousStep: number,
) {
	return _releaseBookPreorderDripStep(db, id, claimedStep, previousStep);
}

export async function recordBookPreorderDripDeferred(id: string) {
	return _recordBookPreorderDripDeferred(db, id);
}

export async function recordBookPreorderDripAnyClick(id: string) {
	return _recordBookPreorderDripAnyClick(db, id);
}

export { withBookPreorderOrderLock } from "./book-preorder-lock";
