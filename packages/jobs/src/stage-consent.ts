import type { BitrixApi } from "@psi-opora/bitrix-client";
import type { RedisClient } from "@psi-opora/bot-core";
import {
	CONSENT_ADS_DECLINED_FIELD,
	CONSENT_ADS_FIELD,
	getScenarioTexts,
	removePendingStageDeal,
	type ScenarioTexts,
	setPendingStageDeal,
	stageConsentWhatsappText,
	toInlineKeyboard,
} from "@psi-opora/bot-core";
import type { ContactBotTargetLookupDeps } from "./contact-bot-targets";
import type { MessengerButton } from "./messenger";
import { sendMessengerMessage } from "./messenger";
import {
	DEAL_CATEGORY_ID,
	DEAL_STAGE_IDS,
	type DirectBotTarget,
	logReminderMessage,
	resolveDirectBotTargetWithCrmLinks,
	resolveWhatsappTarget,
	sendReminderWhatsappMessageToTarget,
	type WhatsappTarget,
} from "./reminders/shared";

// Стадия «Б/п консультация» — та же воронка/стадия, что отслеживают
// напоминания о бесплатной консультации (см. reminders/shared.ts).
const STAGE_ID = DEAL_STAGE_IDS[0];

interface StageConsentContact {
	IM?: Array<{ VALUE?: string; VALUE_TYPE?: string }>;
	PHONE?: Array<{ VALUE?: string }>;
	UF_CRM_MAXID_WZ?: unknown;
	UF_CRM_TELEGRAMID_WZ?: unknown;
}

function sentFlagKey(dealId: number): string {
	return `stage-consent:sent:${dealId}`;
}

const SENT_TTL_SECONDS = 90 * 24 * 60 * 60;

/** Отправляет сообщение и пишет его в историю диалога — иначе в инбоксе
 * видны только ответы клиента «Согласен», без вопросов, на которые он
 * отвечал. */
async function sendAndLog(
	target: DirectBotTarget,
	text: string,
	buttons?: MessengerButton[][],
	send: typeof sendMessengerMessage = sendMessengerMessage,
): Promise<void> {
	try {
		const externalId = await send(
			target.messenger,
			target.userId,
			text,
			buttons,
		);
		await logReminderMessage({ target, text, status: "sent", externalId });
	} catch (error) {
		await logReminderMessage({ target, text, status: "failed" });
		throw error;
	}
}

/**
 * Обработка вебхука ONCRMDEALUPDATE для триггеров Жени: как только сделка
 * попадает в стадию «Б/п консультация», клиенту напрямую от бота уходит одно
 * сообщение с единой кнопкой «Согласен» — она подтверждает и оферту, и
 * рекламную рассылку. Детали записи (дата/время) приходят отдельным
 * уведомлением о записи (consultation-reminders.ts), здесь их не дублируем.
 * Повторно на ту же сделку не срабатывает — отмечается флагом в Redis, а не
 * таймингом, в отличие от напоминаний.
 * Если вебхук о смене стадии потерялся, сделку добирает крон
 * (sweepMissedStageConsents в stage-consent-sweep.ts).
 */
export interface StageConsentTriggerDeps {
	texts?: ScenarioTexts;
	botTargetDeps?: ContactBotTargetLookupDeps;
	resolveWhatsapp?: typeof resolveWhatsappTarget;
	sendBot?: typeof sendMessengerMessage;
	sendWhatsapp?: typeof sendReminderWhatsappMessageToTarget;
}

export async function handleStageConsentTrigger(
	api: BitrixApi,
	redis: RedisClient,
	dealId: number,
	deps: StageConsentTriggerDeps = {},
): Promise<{ action: "sent" | "skip"; reason?: string }> {
	const deal = await api.call<Record<string, unknown> | false>("crm.deal.get", {
		id: dealId,
	});
	if (!deal) return { action: "skip", reason: "deal_not_found" };

	if (Number(deal.CATEGORY_ID ?? -1) !== DEAL_CATEGORY_ID) {
		return { action: "skip", reason: "category_mismatch" };
	}
	if (String(deal.STAGE_ID ?? "") !== STAGE_ID) {
		return { action: "skip", reason: "stage_mismatch" };
	}
	// Новый сценарий бота спрашивает отдельное рекламное согласие сразу в
	// конце ветки и пишет дату ответа в сделку (scenario/dispatch.ts). Такую
	// заявку старым объединённым сообщением про оферту+рекламу не донагаем:
	// иначе клиент получает второй вопрос о том же согласии.
	if (deal[CONSENT_ADS_FIELD] || deal[CONSENT_ADS_DECLINED_FIELD]) {
		return { action: "skip", reason: "ads_consent_already_recorded" };
	}

	const contactId = Number(deal.CONTACT_ID ?? 0);
	if (contactId <= 0) return { action: "skip", reason: "no_client_contact" };

	const contact = await api.call<StageConsentContact | false>(
		"crm.contact.get",
		{
			id: contactId,
		},
	);
	const botTarget = await resolveDirectBotTargetWithCrmLinks(
		deal,
		contact,
		deps.botTargetDeps,
	);
	let cachedWhatsappTarget: WhatsappTarget | null | undefined;
	const resolveWhatsapp = async (): Promise<WhatsappTarget | null> => {
		if (cachedWhatsappTarget !== undefined) return cachedWhatsappTarget;
		cachedWhatsappTarget = await (
			deps.resolveWhatsapp ?? resolveWhatsappTarget
		)(contact);
		return cachedWhatsappTarget;
	};

	// Клиенты CRM-формы часто ещё не писали Telegram/MAX-боту, поэтому у контакта
	// нет IM-ID и бот физически не может начать с ними чат. Для них используем
	// личный WhatsApp портала: согласие подтверждается текстовым ответом
	// (см. handleStageConsentTextReply), а не inline-кнопкой.
	if (!botTarget) {
		let noTargetReason = "bot_target_not_found; whatsapp_target_not_found";
		try {
			if (await resolveWhatsapp()) noTargetReason = "";
		} catch (error) {
			noTargetReason = `bot_target_not_found; whatsapp_target_resolve_failed: ${(error as Error).message}`;
		}
		if (noTargetReason) return { action: "skip", reason: noTargetReason };
	}

	const texts = deps.texts ?? (await getScenarioTexts());
	const buttons: MessengerButton[][] = toInlineKeyboard(
		["stage_consent_agree"],
		dealId,
		texts,
	).map((row) =>
		row.map((button) => ({ text: button.label, payload: button.action })),
	);

	const claimed = await redis.set(sentFlagKey(dealId), true, {
		ex: SENT_TTL_SECONDS,
		nx: true,
	});
	if (claimed !== "OK") return { action: "skip", reason: "already_sent" };

	const sendWhatsappConsent = async (
		whatsappTarget: WhatsappTarget,
	): Promise<void> => {
		await setPendingStageDeal(
			redis,
			"whatsapp-personal",
			whatsappTarget.jid,
			dealId,
		);
		try {
			const delivery = await (
				deps.sendWhatsapp ?? sendReminderWhatsappMessageToTarget
			)(whatsappTarget, stageConsentWhatsappText(texts));
			if (delivery.status !== "sent") throw new Error(delivery.reason);
		} catch (error) {
			await removePendingStageDeal(
				redis,
				"whatsapp-personal",
				whatsappTarget.jid,
				dealId,
			);
			throw error;
		}
	};

	try {
		if (botTarget) {
			await setPendingStageDeal(
				redis,
				botTarget.messenger,
				botTarget.userId,
				dealId,
			);
			try {
				await sendAndLog(
					botTarget,
					texts.stage_consent_text,
					buttons,
					deps.sendBot,
				);
			} catch (botError) {
				await removePendingStageDeal(
					redis,
					botTarget.messenger,
					botTarget.userId,
					dealId,
				);
				// Бот мог быть заблокирован клиентом после того, как его ID попал
				// в контакт. Как и уведомления о консультации, не останавливаемся на
				// этом канале, а пробуем личный WhatsApp портала.
				let whatsappTarget: WhatsappTarget | null = null;
				let whatsappReason = "whatsapp_target_not_found";
				try {
					whatsappTarget = await resolveWhatsapp();
				} catch (error) {
					whatsappReason = `whatsapp_target_resolve_failed: ${(error as Error).message}`;
				}
				if (!whatsappTarget) {
					throw new Error(
						`bot_send_failed: ${(botError as Error).message}; ${whatsappReason}`,
					);
				}
				await sendWhatsappConsent(whatsappTarget);
			}
		} else {
			const whatsappTarget = await resolveWhatsapp();
			if (!whatsappTarget) throw new Error("whatsapp_target_not_found");
			await sendWhatsappConsent(whatsappTarget);
		}
	} catch (error) {
		// Без снятия флага временный сбой отправки навсегда блокировал повтор:
		// крон видел already_sent, хотя клиент ничего не получил.
		await redis.del(sentFlagKey(dealId));
		throw error;
	}

	await api.call("crm.deal.update", {
		id: dealId,
		fields: { UF_CRM_STAGE_NOTICE_SENT_DT: new Date().toISOString() },
	});
	// Комментарий в таймлайне — чтобы Женя видела в сделке сам факт отправки,
	// не только дату/время в поле.
	await api
		.call("crm.timeline.comment.add", {
			fields: {
				ENTITY_ID: dealId,
				ENTITY_TYPE: "deal",
				COMMENT: `📨 Отправлено сообщение с запросом согласий (оферта и реклама) — ${new Date().toLocaleString("ru-RU", { timeZone: "Europe/Moscow" })} МСК`,
			},
		})
		.catch(() => {});

	return { action: "sent" };
}
