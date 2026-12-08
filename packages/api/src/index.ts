import type { InferRouterInputs, InferRouterOutputs } from "@orpc/server";

import type { AppRouter } from "./routers";

/**
 * Inference helpers for input types.
 *
 * @example
 *   type CreatePostInput = RouterInputs['post']['create']
 *   //   ^? { title: string; content: string }
 */
type RouterInputs = InferRouterInputs<AppRouter>;

/**
 * Inference helpers for output types.
 *
 * @example
 *   type PostListOutput = RouterOutputs['post']['list']
 *   //   ^? { id: string; title: string; ... }[]
 */
type RouterOutputs = InferRouterOutputs<AppRouter>;

export {
	type AdCampaign,
	type AdStatsResult,
	fetchAdStats,
	getCachedAdStats,
} from "@psi-opora/bot-core";
export { getAvatarStream } from "./avatar-storage";
export type {
	BroadcastChannel,
	BroadcastRecipient,
	BroadcastReport,
} from "./broadcast-send";
export type { CostEntry } from "./costs-store";
export type {
	EmailRecipient,
	EmailRecipientsReport,
} from "./email-campaign-collect";
export {
	EMAIL_IMAGE_MAX_SIZE,
	getEmailImageStream,
	handleEmailImageUpload,
	parseEmailImageFileName,
} from "./email-image-storage";
export {
	type GuideUploadResult,
	getGuidePdfStream,
	handleGuideUpload,
	MAX_GUIDE_SIZE,
} from "./guide-storage";
export {
	downloadOutboundAttachment,
	type UploadedAttachment,
	uploadOutboundAttachment,
} from "./message-attachment-storage";
export { createORPCContext } from "./orpc";
export { publicOriginFromHeaders } from "./public-origin";
export {
	type DispatchScheduledMessagesResult,
	dispatchDueScheduledMessages,
} from "./scheduled-messages-dispatch";
export { type AppRouter, appRouter } from "./routers";
export type { BotConnectorView } from "./routers/bot-connector";
export type {
	BroadcastActionResult,
	RecentBroadcastInfo,
} from "./routers/broadcast";
export type {
	EmailCampaignActionResult,
	RecentEmailCampaignInfo,
} from "./routers/email-broadcast";
export type { ImportContactsResult } from "./routers/email-lists";
export type {
	CampaignTemplateFieldDef,
	CampaignTemplateSummary,
} from "./routers/email-templates";
export type { MaxPersonalAccountView } from "./routers/max-personal";
export type {
	ClientGuideItem,
	BlockedClientItem,
	ClientListItem,
	ClientMessageItem,
	ClientNoteItem,
	ClientProfile,
	CrmContactLink,
	CrmContactRef,
	CrmDealLink,
	CrmLeadLink,
	CrmLinksResult,
	CrmPhone,
	InboxMessenger,
	MergeSuggestion,
	MessageDeliveryStatus,
	PhoneHint,
	QuickReplyItem,
	SetClientPhoneResult,
} from "./routers/messages";
export type {
	OutreachAccountOption,
	OutreachBotOptions,
	OutreachOptions,
	OutreachPreview,
} from "./routers/outreach";
export type {
	ScheduledMessageItem,
	ScheduleMessageResult,
} from "./routers/scheduled-messages";
export type { TelegramPersonalAccountView } from "./routers/telegram-personal";
export type { WhatsappPersonalAccountView } from "./routers/whatsapp-personal";
export type {
	WidgetChannel,
	WidgetEntity,
	WidgetHistoryItem,
	WidgetMessenger,
	WidgetRecipient,
} from "./routers/widget-message";
export { type AdCredentialsInput, adCredentialsSchema } from "./schemas/ads";
export type { RouterInputs, RouterOutputs };
