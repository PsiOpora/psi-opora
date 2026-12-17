export { createBitrixContact, createBitrixDeal } from "./create-deal";
export {
	findContactFieldByLabels,
	markContactAdsConsent,
} from "./consent-fields";
export {
	type KnownBitrixContact,
	resolveKnownContact,
} from "./known-contact";
export {
	deliverMessageToOpenLine,
	mirrorOperatorMessageToOpenLine,
	type OpenLineConnector,
	type OpenLineDeliveryKind,
	type OpenLineMessageData,
	type OperatorReplyData,
	sendMessageToOpenLine,
	updateMessageInOpenLine,
} from "./openline";
export {
	consumeOperatorMirrorEcho,
	enqueueOperatorMirrorEcho,
	type OperatorMirrorEcho,
	operatorMirrorEchoKey,
} from "./operator-mirror";
export {
	appendDealComment,
	type BitrixSource,
	type DealConsentOutboxEntry,
	listBitrixSources,
	type ProcessDealConsentOutboxResult,
	processDealConsentOutbox,
	registerBitrixSource,
	setDealConsentTimestamp,
} from "./sources";
export { createBitrixTask } from "./tasks";
export { appendPhoneToTrackerDeal } from "./tracker-phone";
export type { BitrixApiLike, ContactData, DealData } from "./types";
