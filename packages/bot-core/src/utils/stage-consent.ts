/**
 * Согласия (оферта + рекламная рассылка), которые бот запрашивает одним
 * сообщением с единой кнопкой «Согласен», когда сделка попадает в стадию
 * «Б/п консультация» — не часть машины состояний сценария (см.
 * scenario/engine.ts), а отдельный триггер по CRM (packages/jobs/src/
 * stage-consent.ts шлёт сообщение, эти хелперы читает и пишет обработчик
 * нажатия кнопки в apps/tg-bot и apps/max-bot).
 *
 * Действия stage_offer_agree / stage_ads_agree / stage_ads_decline оставлены
 * для кнопок из ранее отправленных сообщений (оферта и рассылка спрашивались
 * отдельными сообщениями) — новым сделкам такие сообщения не уходят.
 *
 * Сделка, которой адресован клик, передаётся в callback_data и одновременно
 * хранится в Redis среди ожидающих сделок мессенджера+userId. Обработчик
 * принимает клик только когда эта сделка всё ещё ожидается — кнопка от
 * старой или чужой сделки не может записать согласие в новую.
 */

import type { ScenarioTexts } from "../scenario/texts";
import type { RedisClient } from "../storage/redis";
import { setDealConsentTimestamp } from "./bitrix/sources";

export const STAGE_CONSENT_ACTIONS = [
	"stage_consent_agree",
	"stage_offer_agree",
	"stage_ads_agree",
	"stage_ads_decline",
] as const;
export type StageConsentAction = (typeof STAGE_CONSENT_ACTIONS)[number];

const STAGE_CONSENT_ACTION_LABEL_KEYS: Record<
	StageConsentAction,
	keyof ScenarioTexts
> = {
	stage_consent_agree: "btn_stage_consent_agree",
	stage_offer_agree: "btn_stage_consent_offer_agree",
	stage_ads_agree: "btn_stage_consent_ads_agree",
	stage_ads_decline: "btn_stage_consent_ads_decline",
};

export interface StageConsentInlineButton {
	label: string;
	action: string;
}

export function stageConsentActionLabel(
	action: StageConsentAction,
	texts: ScenarioTexts,
): string {
	return texts[STAGE_CONSENT_ACTION_LABEL_KEYS[action]];
}

export function stageConsentPayload(
	action: StageConsentAction,
	dealId: number,
): string {
	return `${action}:${dealId}`;
}

export function parseStageConsentPayload(
	value: string,
): { action: StageConsentAction; dealId: number } | null {
	const separator = value.lastIndexOf(":");
	if (separator <= 0) return null;
	const action = value.slice(0, separator);
	const dealIdText = value.slice(separator + 1);
	if (!isStageConsentAction(action) || !/^\d+$/.test(dealIdText)) return null;
	const dealId = Number(dealIdText);
	return Number.isSafeInteger(dealId) && dealId > 0 ? { action, dealId } : null;
}

/** Общая клавиатура для Telegram, MAX и фоновой отправки триггера. */
export function toInlineKeyboard(
	actions: readonly StageConsentAction[],
	dealId: number,
	texts: ScenarioTexts,
): StageConsentInlineButton[][] {
	return [
		actions.map((action) => ({
			label: stageConsentActionLabel(action, texts),
			action: stageConsentPayload(action, dealId),
		})),
	];
}

export function isStageConsentAction(
	value: string,
): value is StageConsentAction {
	return (STAGE_CONSENT_ACTIONS as readonly string[]).includes(value);
}

/** WhatsApp не показывает inline-кнопки бота, поэтому там просим ответить
 * текстом. Markdown-ссылки превращаем в явные URL — WAHA отправляет plain text,
 * иначе клиент увидел бы техническую разметку вместо ссылок. */
export function stageConsentWhatsappText(texts: ScenarioTexts): string {
	const plainText = texts.stage_consent_text.replace(
		/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
		"$1: $2",
	);
	return `${plainText}\n\nЕсли вы согласны, отправьте в ответ слово «${texts.btn_stage_consent_agree}».`;
}

function normalizeConsentAnswer(value: string): string {
	return value.toLocaleLowerCase("ru-RU").replace(/[«»"'`.,!?…\s]+/g, "");
}

/** Только явное утвердительное слово/кнопочный ярлык — произвольное «да» или
 * часть обычной фразы не должны случайно стать юридическим согласием. */
export function isStageConsentAffirmativeText(
	text: string,
	agreeLabel: string,
): boolean {
	const normalized = normalizeConsentAnswer(text);
	return new Set([
		normalizeConsentAnswer(agreeLabel),
		"согласен",
		"согласна",
		"ясогласен",
		"ясогласна",
	]).has(normalized);
}

export const CONSENT_OFFER_FIELD = "UF_CRM_CONSENT_OFFER_DT";
export const CONSENT_ADS_FIELD = "UF_CRM_CONSENT_ADS_DT";
export const CONSENT_ADS_DECLINED_FIELD = "UF_CRM_CONSENT_ADS_DECLINED_DT";

const PENDING_TTL_SECONDS = 30 * 24 * 60 * 60;

function legacyPendingDealKey(
	messenger: string,
	userId: number | string,
): string {
	return `stage-consent:pending:${messenger}:${userId}`;
}

function pendingDealsKey(messenger: string, userId: number | string): string {
	return `stage-consent:pending-deals:${messenger}:${userId}`;
}

const REMOVE_PENDING_DEAL_SCRIPT = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
end
return 0
`;

function validPendingDealId(value: unknown): number | null {
	const dealId = Number(value);
	return Number.isInteger(dealId) && dealId > 0 ? dealId : null;
}

async function listPendingStageDeals(
	redis: RedisClient,
	messenger: string,
	userId: number | string,
): Promise<number[]> {
	const values = await redis.smembers<unknown>(
		pendingDealsKey(messenger, userId),
	);
	return values
		.map(validPendingDealId)
		.filter((dealId): dealId is number => dealId !== null);
}

async function getLegacyPendingStageDeal(
	redis: RedisClient,
	messenger: string,
	userId: number | string,
): Promise<number | null> {
	const value = await redis.get<number>(
		legacyPendingDealKey(messenger, userId),
	);
	return validPendingDealId(value);
}

async function removeLegacyPendingStageDeal(
	redis: RedisClient,
	messenger: string,
	userId: number | string,
	dealId: number,
): Promise<boolean> {
	const removed = await redis.eval(
		REMOVE_PENDING_DEAL_SCRIPT,
		[legacyPendingDealKey(messenger, userId)],
		[dealId],
	);
	return Number(removed) === 1;
}

async function hasPendingStageDeal(
	redis: RedisClient,
	messenger: string,
	userId: number | string,
	dealId: number,
): Promise<boolean> {
	const pending = await listPendingStageDeals(redis, messenger, userId);
	if (pending.includes(dealId)) return true;
	return (await getLegacyPendingStageDeal(redis, messenger, userId)) === dealId;
}

/** Запоминает сделку, которой адресовано сообщение-триггер. У одного
 * пользователя может быть несколько открытых сделок, поэтому ожидания
 * хранятся независимо; legacy-ключ с последней сделкой оставлен для
 * совместимости на время rolling deploy. */
export async function setPendingStageDeal(
	redis: RedisClient,
	messenger: string,
	userId: number | string,
	dealId: number,
): Promise<void> {
	try {
		await redis.sadd(pendingDealsKey(messenger, userId), dealId);
		await redis.expire(pendingDealsKey(messenger, userId), PENDING_TTL_SECONDS);
		await redis.set(legacyPendingDealKey(messenger, userId), dealId, {
			ex: PENDING_TTL_SECONDS,
		});
	} catch (error) {
		// Иначе частично записанное ожидание может принять согласие за сообщение,
		// которое после ошибки Redis так и не было отправлено.
		await Promise.allSettled([
			redis.srem(pendingDealsKey(messenger, userId), dealId),
			removeLegacyPendingStageDeal(redis, messenger, userId, dealId),
		]);
		throw error;
	}
}

/** Последняя ожидающая сделка — используется только для текстового согласия
 * в каналах без кнопок, где клиент не может указать dealId явно. */
export async function getPendingStageDeal(
	redis: RedisClient,
	messenger: string,
	userId: number | string,
): Promise<number | null> {
	const pending = await listPendingStageDeals(redis, messenger, userId);
	const legacy = await getLegacyPendingStageDeal(redis, messenger, userId);
	if (legacy && pending.includes(legacy)) return legacy;
	return pending[0] ?? legacy;
}

/** Удаляет только ожидаемую сделку, не затрагивая другие ожидания этого же
 * пользователя и не затирая более новую legacy-привязку. */
export async function removePendingStageDeal(
	redis: RedisClient,
	messenger: string,
	userId: number | string,
	dealId: number,
): Promise<boolean> {
	const removedFromSet =
		Number(await redis.srem(pendingDealsKey(messenger, userId), dealId)) > 0;
	if (!removedFromSet) {
		return removeLegacyPendingStageDeal(redis, messenger, userId, dealId);
	}

	if ((await getLegacyPendingStageDeal(redis, messenger, userId)) !== dealId) {
		return true;
	}
	const [fallback] = await listPendingStageDeals(redis, messenger, userId);
	if (fallback) {
		await redis.set(legacyPendingDealKey(messenger, userId), fallback, {
			ex: PENDING_TTL_SECONDS,
		});
	} else {
		await removeLegacyPendingStageDeal(redis, messenger, userId, dealId);
	}
	return true;
}

/** Пишет дату/время согласия в сделку — без ручного заполнения оператором. */
export async function recordStageConsent(
	redis: RedisClient,
	messenger: string,
	dealId: number,
	field: string,
): Promise<void> {
	await setDealConsentTimestamp(
		redis,
		messenger,
		dealId,
		field,
		new Date().toISOString(),
	);
}

function completedConsentsKey(dealId: number): string {
	return `stage-consent:completed:${dealId}`;
}

type CompletedConsent = "offer" | "ads" | "ads_declined";

/**
 * Атомарно отмечает ответ на вопрос согласия в рамках сделки. false — этот
 * ответ уже был принят: повторное нажатие той же кнопки (в MAX кнопки
 * остаются под сообщением) не должно ни перезаписывать время согласия в
 * сделке, ни слать «Спасибо!» ещё раз.
 */
async function claimConsent(
	redis: RedisClient,
	dealId: number,
	consent: CompletedConsent,
): Promise<boolean> {
	const key = completedConsentsKey(dealId);
	const added = await redis.sadd(key, consent);
	await redis.expire(key, PENDING_TTL_SECONDS);
	return added > 0;
}

/** Пишет согласие в сделку; при сбое снимает отметку, чтобы клиент мог
 * нажать ещё раз. */
async function recordClaimedConsent(
	redis: RedisClient,
	messenger: string,
	dealId: number,
	consent: CompletedConsent,
	field: string,
): Promise<void> {
	try {
		await recordStageConsent(redis, messenger, dealId, field);
	} catch (error) {
		await redis.srem(completedConsentsKey(dealId), consent);
		throw error;
	}
}

async function releasePendingIfCompleted(
	redis: RedisClient,
	messenger: string,
	userId: number | string,
	dealId: number,
): Promise<void> {
	const key = completedConsentsKey(dealId);
	const completed = await redis.smembers<string>(key);
	if (completed.includes("offer") && completed.includes("ads")) {
		await removePendingStageDeal(redis, messenger, userId, dealId);
		await redis.del(key);
	}
}

function adsRetryKey(dealId: number): string {
	return `stage-consent:ads-retried:${dealId}`;
}

const ADS_RETRY_TTL_SECONDS = 30 * 24 * 60 * 60;

/** true — это первый отказ от рассылки на этой сделке, стоит переспросить
 * ещё раз (единственный повторный триггер из ТЗ). false — уже переспрашивали. */
async function claimAdsRetry(
	redis: RedisClient,
	dealId: number,
): Promise<boolean> {
	const result = await redis.set(adsRetryKey(dealId), true, {
		ex: ADS_RETRY_TTL_SECONDS,
		nx: true,
	});
	return result === "OK";
}

export interface StageConsentClickResult {
	/** Текст, который бот отвечает сразу на нажатие. */
	replyText: string;
	/** Согласие на рассылку отклонено впервые — переспросить тем же
	 * сообщением с кнопками (см. claimAdsRetry). */
	resendAdsQuestion: boolean;
}

/**
 * Обрабатывает нажатие кнопки согласия стадии «Б/п консультация»: пишет
 * дату/время в сделку и решает, нужно ли переспросить про рассылку.
 * Кнопка от устаревшего/чужого сообщения (сделки уже нет в Redis) —
 * возвращает null, вызывающая сторона просто игнорирует клик.
 */
export async function handleStageConsentClick(
	redis: RedisClient,
	messenger: string,
	userId: number | string,
	dealId: number,
	action: StageConsentAction,
	texts: ScenarioTexts,
): Promise<StageConsentClickResult | null> {
	if (!(await hasPendingStageDeal(redis, messenger, userId, dealId))) {
		return null;
	}

	// Единая кнопка «Согласен» — пишет оба согласия одним нажатием. Если одно из
	// них уже было записано (например, раньше нажали старую кнопку оферты),
	// дописывается только недостающее.
	if (action === "stage_consent_agree") {
		const offerClaimed = await claimConsent(redis, dealId, "offer");
		if (offerClaimed) {
			await recordClaimedConsent(
				redis,
				messenger,
				dealId,
				"offer",
				CONSENT_OFFER_FIELD,
			);
		}
		const adsClaimed = await claimConsent(redis, dealId, "ads");
		if (adsClaimed) {
			await recordClaimedConsent(
				redis,
				messenger,
				dealId,
				"ads",
				CONSENT_ADS_FIELD,
			);
		}
		if (!offerClaimed && !adsClaimed) return null;
		await releasePendingIfCompleted(redis, messenger, userId, dealId);
		return {
			replyText: texts.stage_consent_agreed,
			resendAdsQuestion: false,
		};
	}

	if (action === "stage_offer_agree" || action === "stage_ads_agree") {
		const consent = action === "stage_offer_agree" ? "offer" : "ads";
		if (!(await claimConsent(redis, dealId, consent))) return null;
		await recordClaimedConsent(
			redis,
			messenger,
			dealId,
			consent,
			consent === "offer" ? CONSENT_OFFER_FIELD : CONSENT_ADS_FIELD,
		);
		await releasePendingIfCompleted(redis, messenger, userId, dealId);
		return {
			replyText:
				consent === "offer"
					? texts.stage_consent_offer_agreed
					: texts.stage_consent_ads_agreed,
			resendAdsQuestion: false,
		};
	}

	// Отказ после уже данного согласия на рассылку — кнопка от старого
	// сообщения, игнорируем.
	const answered = await redis.smembers<string>(completedConsentsKey(dealId));
	if (answered.includes("ads")) return null;
	// Первый отказ — переспрашиваем; второй — окончательный, а всё, что
	// после него, — повторные нажатия.
	const shouldRetry = await claimAdsRetry(redis, dealId);
	if (shouldRetry) {
		try {
			await recordStageConsent(
				redis,
				messenger,
				dealId,
				CONSENT_ADS_DECLINED_FIELD,
			);
		} catch (error) {
			// Иначе следующее нажатие сочтётся вторым отказом и бот не переспросит.
			await redis.del(adsRetryKey(dealId));
			throw error;
		}
	} else {
		if (!(await claimConsent(redis, dealId, "ads_declined"))) return null;
		await recordClaimedConsent(
			redis,
			messenger,
			dealId,
			"ads_declined",
			CONSENT_ADS_DECLINED_FIELD,
		);
	}
	return {
		replyText: texts.stage_consent_ads_declined,
		resendAdsQuestion: shouldRetry,
	};
}

/** Текстовый эквивалент единой кнопки «Согласен» для каналов без inline-кнопок
 * (сейчас — личный WhatsApp через WAHA). Ответ принимается только если он
 * относится к сделке, для которой уже отправлен запрос согласия. */
export async function handleStageConsentTextReply(
	redis: RedisClient,
	messenger: string,
	userId: number | string,
	text: string,
	texts: ScenarioTexts,
): Promise<StageConsentClickResult | null> {
	if (!isStageConsentAffirmativeText(text, texts.btn_stage_consent_agree)) {
		return null;
	}
	const pendingDealId = await getPendingStageDeal(redis, messenger, userId);
	if (!pendingDealId) return null;
	return handleStageConsentClick(
		redis,
		messenger,
		userId,
		pendingDealId,
		"stage_consent_agree",
		texts,
	);
}
