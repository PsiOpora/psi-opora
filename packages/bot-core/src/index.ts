export {
	type AvatarUploader,
	type AvatarUploadResult,
	type BotOptions,
	createBot,
	log,
	sendTelegramScenarioMessage,
} from "./bot";
export {
	dispatchScenarioOutput,
	retryConsentEvents,
	type ScenarioDispatchDeps,
} from "./scenario/dispatch";
export {
	actionLabel,
	applyScenarioAction,
	applyScenarioText,
	describeLead,
	type GuideCampaignContext,
	hasRecordedConsent,
	isScenarioAction,
	type KnownContact,
	looksLikeConsentRevocation,
	needsKnownContact,
	SCENARIO_ACTIONS,
	type ScenarioAction,
	type ScenarioAudience,
	type ScenarioButton,
	type ScenarioConsentEvent,
	type ScenarioContact,
	type ScenarioFlow,
	type ScenarioIssue,
	type ScenarioLead,
	type ScenarioMessage,
	type ScenarioOutput,
	type ScenarioState,
	type ScenarioStep,
	startConsultation,
	startGuideCampaign,
	startScenario,
	startTargetFlow,
	stepQuestion,
	withFields,
	withGuideFallbackUrl,
	withName,
} from "./scenario/engine";
export {
	findGuideCampaignByText,
	type GuideCampaignStart,
	handleGuideDiagnosticRequest,
	loadGuideCampaignContext,
	looksLikeDiagnosticConsent,
	resolveGuideCampaignStart,
} from "./scenario/guide-campaign";
export {
	resolveBotStart,
	resolveStartUtm,
} from "./scenario/marketing-campaign";
export {
	DEFAULT_SCENARIO_TEXTS,
	GUIDE_FILE_NAME_KEY,
	GUIDE_FILE_S3_KEY,
	GUIDE_FILE_SIZE_KEY,
	GUIDE_FILE_URL_KEY,
	type GuideFile,
	getGuideFile,
	getScenarioTexts,
	MAX_BOT_USERNAME_KEY,
	resolveGuideFile,
	SCENARIO_TEXT_DEFS,
	SCENARIO_TEXT_SECTIONS,
	type ScenarioTextDef,
	type ScenarioTextGroupInfo,
	type ScenarioTextKey,
	type ScenarioTextSection,
	type ScenarioTexts,
	TG_BOT_USERNAME_KEY,
	warmScenarioTexts,
} from "./scenario/texts";
export {
	createRedisClient,
	createRedisStorage,
	isRedisConfigured,
	type RedisClient,
	type StorageAdapter,
} from "./storage/redis";
export { withSessionMigration } from "./storage/session";
export type { AppContext, ConsultationSession } from "./types/context";
export {
	type AdCampaign,
	type AdStatsResult,
	fetchAdStats,
	getCachedAdStats,
	getRedisOrNull,
	type YandexCampaign,
	type YandexReportRow,
} from "./utils/ads-stats";
export {
	type AdEntityRefs,
	fetchYandexEntityNames,
	loadAdEntityNames,
} from "./utils/attribution/ad-directory";
export {
	buildAttribution,
	collectEntityRefs,
	type DealAttribution,
	formatClickPosition,
} from "./utils/attribution/build";
export {
	recordDealAttribution,
	resolveDealAttribution,
} from "./utils/attribution/deal-attribution";
export {
	type BitrixCaller,
	fetchSearchQueryReport,
	matchSearchQuery,
	mskDate,
	resolvePendingSearchQueries,
	type SearchQueriesResult,
} from "./utils/attribution/search-queries";
export {
	normalizeTouchPayload,
	type TouchPayload,
	touchPayloadSchema,
} from "./utils/attribution/touch";
export {
	type BotBackgroundDeps,
	type BotBackgroundQueue,
	type BotBackgroundTask,
	createBotBackgroundQueue,
	type EnqueueBotTask,
	runBotBackgroundTask,
} from "./utils/background-tasks";
export {
	appendDealComment,
	type BitrixApiLike,
	type BitrixSource,
	type ContactData,
	consumeOperatorMirrorEcho,
	createBitrixContact,
	createBitrixDeal,
	type DealConsentOutboxEntry,
	type DealData,
	enqueueOperatorMirrorEcho,
	type KnownBitrixContact,
	listBitrixSources,
	mirrorOperatorMessageToOpenLine,
	type OpenLineConnector,
	type OpenLineMessageData,
	type OperatorMirrorEcho,
	type OperatorReplyData,
	operatorMirrorEchoKey,
	type ProcessDealConsentOutboxResult,
	processDealConsentOutbox,
	registerBitrixSource,
	resolveKnownContact,
	sendMessageToOpenLine,
	updateMessageInOpenLine,
} from "./utils/bitrix";
export {
	claimCallbackClick,
	completeCallbackClick,
	releaseCallbackClick,
} from "./utils/callback-dedupe";
export {
	type SubmitContactParams,
	type SubmitDealParams,
	submitBitrixContact,
	submitConsultationDeal,
} from "./utils/consultation-deal";
export {
	type CrmEnrichmentMessage,
	enrichCrmFromClientMessage,
} from "./utils/crm-enrichment";
export { sendGuideEmail } from "./utils/email";
export {
	FUNNEL_STEPS,
	type FunnelEventContext,
	type FunnelStep,
	funnelDayKey,
	parseFunnelField,
	setFunnelUpsert,
	trackFunnelStep,
	type UpsertFunnelFn,
} from "./utils/funnel";
export {
	buildGuideTrackingUrl,
	GUIDE_VIEW_PARAM,
	GUIDE_VIEW_SOURCE_PARAM,
	type GuideTrackingContext,
	guideOpenToken,
} from "./utils/guide-link";
export { withUserLock } from "./utils/lock";
export {
	type BotMessageDirection,
	type BotMessageLogEntry,
	type BotMessageSource,
	hasManualOperatorConversation,
	logBotMessage,
} from "./utils/message-log";
export { isBotBlockedError } from "./utils/messenger-errors";
export { SITE_CODES, type SiteCodeEntry } from "./utils/site-codes";
export {
	CONSENT_ADS_DECLINED_FIELD,
	CONSENT_ADS_FIELD,
	CONSENT_OFFER_FIELD,
	getPendingStageDeal,
	handleStageConsentClick,
	handleStageConsentTextReply,
	isStageConsentAction,
	isStageConsentAffirmativeText,
	parseStageConsentPayload,
	recordStageConsent,
	removePendingStageDeal,
	STAGE_CONSENT_ACTIONS,
	type StageConsentAction,
	type StageConsentClickResult,
	type StageConsentInlineButton,
	setPendingStageDeal,
	stageConsentActionLabel,
	stageConsentPayload,
	stageConsentWhatsappText,
	toInlineKeyboard,
} from "./utils/stage-consent";
export {
	createTelegramFetch,
	resolveTelegramApiRoot,
} from "./utils/telegram-proxy";
export { logSlowUpdate, withTimeout } from "./utils/timeout";
export { resolveMaxBotToken, resolveTelegramBotToken } from "./utils/token";
export { type TriageMessage, triageOffScriptMessage } from "./utils/triage";
export {
	type BotUserProfileInput,
	upsertBotUserProfile,
} from "./utils/user-profile";
export {
	buildMaxStartLink,
	buildStartLink,
	CONSULT_START_KEYWORD,
	decodeStartParam,
	extractYmClientId,
	formatUtmLog,
	isValidCampaignKeyword,
	isValidStartParam,
	matchesConsultStartParam,
	matchesScenarioStartParam,
	parseUtmParams,
	type StartParamWithClientId,
	splitStartParam,
	type UtmParams,
} from "./utils/utm";
export { hasPhoneNumber, isValidEmail } from "./utils/validation";
export {
	type ConsultationGoalParams,
	rememberYandexMetrikaVisitor,
	sendConsultationGoalToYandexMetrika,
	sendYandexMetrikaGoal,
	type YandexMetrikaGoalParams,
} from "./utils/yandex-metrika";
