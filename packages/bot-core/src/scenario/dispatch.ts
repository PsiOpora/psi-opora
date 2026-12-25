import {
	getBitrixCrmLink,
	getDealStageNames,
	insertConsentEvent,
	markBotMessageGuideEmailSent,
	upsertBotGuideDelivery,
} from "@psi-opora/db/queries";
import type { RedisClient } from "../storage/redis";
import {
	appendDealComment,
	createBitrixTask,
	markContactAdsConsent,
} from "../utils/bitrix";
import { bitrixPost } from "../utils/bitrix/client";
import { flagConsentRevocation } from "../utils/consent-revocation";
import {
	submitBitrixContact,
	submitConsultationDeal,
} from "../utils/consultation-deal";
import { sendGuideEmail } from "../utils/email";
import { trackFunnelStep } from "../utils/funnel";
import { logBotMessage } from "../utils/message-log";
import {
	CONSENT_ADS_DECLINED_FIELD,
	CONSENT_ADS_FIELD,
} from "../utils/stage-consent";
import { DB_TIMEOUT_MS, withTimeout } from "../utils/timeout";
import {
	describeLead,
	type GuideCampaignContext,
	type ScenarioMessage,
	type ScenarioOutput,
} from "./engine";
import { resolveGuideFile, type ScenarioTexts } from "./texts";

export interface ScenarioDispatchDeps {
	redis?: RedisClient;
	messenger: string;
	sendMessage: (message: ScenarioMessage) => Promise<void>;
	texts: ScenarioTexts;
	/** Имя из профиля мессенджера — попадает в сделку. */
	userName?: string;
	userId?: number;
	/** Внешний ID чата (тот же, что передаётся в imconnector.send.messages
	 * как chat.id) — нужен для привязки сделки к диалогу Открытой линии. */
	chatId?: number;
	source?: string;
	campaign?: string;
	/** ClientID Яндекс.Метрики визита, с которого клиент открыл бота (см.
	 * extractYmClientId) — нужен, чтобы при записи на консультацию отправить
	 * в Метрику офлайн-конверсию, привязанную к исходному визиту. */
	ymClientId?: string;
	/** Запасной идентификатор для той же конверсии, если ClientID не
	 * захватился (см. extractYmClientId и utils/yandex-metrika.ts). */
	yclid?: string;
	/** Данные кампании гайда при out.state.campaignId — переопределяет тему/текст письма и фиксирует выдачу. */
	guideCampaign?: GuideCampaignContext | null;
	/** Дождаться пересылки сообщений чата в Открытую линию — контакт и сделка
	 * привязываются к её диалогу (см. createBitrixContact). */
	waitForOpenLine?: () => Promise<void>;
}

/** Что именно клиент получил вместе с материалом — для комментария в сделке. */
interface GuideHandout {
	/** Тема кампании; пусто для глобального «активного» гайда. */
	title?: string;
	fileName: string;
	email?: string;
	emailSentAt?: Date;
	emailError?: string;
}

/**
 * Комментарий о выдаче материала. Оператору важны три вещи: что выдали, ушло
 * ли письмо и получил ли клиент файл прямо в чате.
 */
function describeGuideHandout(handout: GuideHandout): string {
	const what = handout.title
		? `«${handout.title}» (${handout.fileName})`
		: handout.fileName;
	const lines = [`📄 Материал выдан: ${what}`];

	if (handout.emailSentAt) {
		lines.push(`Письмо с PDF отправлено на ${handout.email}.`);
	} else if (handout.emailError) {
		lines.push(
			`Письмо на ${handout.email} отправить не удалось: ${handout.emailError}`,
		);
	} else if (!handout.email) {
		lines.push("Email клиент не оставил — письмо не отправлялось.");
	}

	lines.push("PDF отправлен клиенту в чат.");

	return lines.join("\n");
}

/** true — материал ушёл без письма на почту (не оставил email или отправка не удалась). */
function guideHandoutNeedsEmailEscalation(handout: GuideHandout): boolean {
	return !handout.email || Boolean(handout.emailError);
}

/**
 * Заводит в Bitrix24 задачу ответственному менеджеру: бот не смог отправить
 * материал на email, значит клиенту нужно написать/позвонить и уточнить
 * адрес или прислать материал другим способом. Без этого шага о проблеме
 * узнают только случайно, при просмотре переписки (см. describeGuideHandout).
 */
async function escalateMissingGuideEmail(
	deps: ScenarioDispatchDeps,
	dealId: number,
	comment: string,
): Promise<void> {
	const client = [deps.userName, deps.userId ? `id ${deps.userId}` : undefined]
		.filter(Boolean)
		.join(", ");
	await createBitrixTask(deps.messenger, {
		title: `Уточнить email для гайда${client ? ` — ${client}` : ""}`,
		description: comment,
		dealId,
	});
}

function consentPurpose(type: "pdn" | "ads"): string {
	return type === "pdn"
		? "обработка заявки и связь с клиентом"
		: "получение рекламных сообщений";
}

function consentConfirmAction(event: {
	type: "pdn" | "ads";
	action: "granted" | "declined" | "revoked";
}): string {
	if (event.type === "pdn" && event.action === "granted")
		return "consent_agree";
	if (event.type === "pdn" && event.action === "declined") {
		return "consent_decline";
	}
	if (event.type === "pdn") return "text_revocation";
	return event.action === "granted" ? "sc_sub_yes" : "sc_sub_no";
}

const CONSENT_QUEUE = "bot:pending-consent-events";
type Entry = Parameters<typeof insertConsentEvent>[0] & { id: string };

async function persistConsent(entry: Entry) {
	const id = await withTimeout(
		insertConsentEvent({ ...entry, consentedAt: new Date(entry.consentedAt) }),
		DB_TIMEOUT_MS,
		"consent_events",
	);
	if (id !== entry.id) throw new Error("Нет подтверждения записи согласия");
}

export async function retryConsentEvents(redis: RedisClient) {
	const pending = await redis.hgetall<Record<string, Entry>>(CONSENT_QUEUE);
	let failures = 0;
	for (const entry of Object.values(pending ?? {})) {
		try {
			await persistConsent(entry);
			await redis.hdel(CONSENT_QUEUE, entry.id);
		} catch {
			failures++;
		}
	}
	if (failures) throw new Error(`Не записано событий согласия: ${failures}`);
}

async function recordConsentEvents(
	out: ScenarioOutput,
	deps: ScenarioDispatchDeps,
): Promise<void> {
	if (!out.consentEvents?.length || deps.userId === undefined) return;
	for (const event of out.consentEvents) {
		const consentedAt = new Date(event.at);
		const entry: Entry = {
			id: crypto.randomUUID(),
			consentType: event.type,
			action: event.action,
			consentedAt: Number.isNaN(consentedAt.getTime())
				? new Date()
				: consentedAt,
			messenger: deps.messenger,
			userId: String(deps.userId),
			flow: out.state.flow,
			source: deps.source,
			campaign: deps.campaign,
			purpose: consentPurpose(event.type),
			textVersion:
				event.action === "revoked"
					? "text_revocation"
					: (out.state.consentTextVersion ?? "unknown"),
			confirmAction: consentConfirmAction(event),
		};
		try {
			await persistConsent(entry);
		} catch (error) {
			if (!deps.redis) {
				console.error("[consent-log] очередь недоступна", error);
				continue;
			}
			await deps.redis.hset(CONSENT_QUEUE, { [entry.id]: entry });
		}
	}
}

function normalizeStageName(value: string): string {
	return value.trim().toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ");
}

/** Стадия «Бесплатная группа» ищется в синхронизированном справочнике Bitrix
 * по названию, потому что UC_* ID — свойство конкретного портала, а не кода. */
async function resolveFreeGroupStageId(): Promise<string | undefined> {
	try {
		const stages = await getDealStageNames();
		const wanted = normalizeStageName("Бесплатная группа");
		const entries = [...stages.entries()];
		const exact = entries.find(
			([, stage]) => normalizeStageName(stage.name) === wanted,
		);
		if (exact) return exact[0];
		const partial = entries.find(([, stage]) =>
			normalizeStageName(stage.name).includes(wanted),
		);
		if (!partial) {
			console.warn(
				"[bitrix] стадия «Бесплатная группа» не найдена в справочнике",
			);
		}
		return partial?.[0];
	} catch (err) {
		console.error(
			`[bitrix] не удалось найти стадию «Бесплатная группа»: ${(err as Error).message}`,
		);
		return undefined;
	}
}

async function handleConsentRevocation(
	out: ScenarioOutput,
	deps: ScenarioDispatchDeps,
): Promise<void> {
	if (deps.userId === undefined) return;
	try {
		await flagConsentRevocation(deps.messenger, String(deps.userId));
		delete out.state.consentFlagPending;
	} catch (err) {
		// Состояние сценария уже «отзыв принят», поэтому запоминаем, что
		// уведомление не записано: следующее сообщение клиента повторит его
		// (см. applyScenarioText). Адаптер хранит в сессии этот же объект state.
		out.state.consentFlagPending = true;
		console.error(
			`[scenario] не удалось пометить отзыв согласия: ${(err as Error).message}`,
		);
	}
}

/**
 * Исполняет результат шага сценария: отправляет сообщения, трекает воронку
 * и создаёт сделку в Bitrix.
 */
export async function dispatchScenarioOutput(
	out: ScenarioOutput,
	deps: ScenarioDispatchDeps,
): Promise<void> {
	// Факты выдачи материала для таймлайна сделки. Сделка на этот момент ещё
	// может не существовать (в обычном флоу гайда она создаётся позже, на шаге
	// телефона), поэтому комментарий формируем здесь, а отправляем ниже —
	// когда dealId известен.
	let handout: GuideHandout | null = null;

	// Отзыв согласия: заметку оператору делаем до отправки ответа — сбой
	// доставки (клиент заблокировал бота, сеть) не должен оставить обращение
	// без оператора.
	if (out.consentRevoked) await handleConsentRevocation(out, deps);
	await recordConsentEvents(out, deps);

	let crmContactId: number | null = null;

	const submitLead = async (
		lead: NonNullable<ScenarioOutput["lead"]>,
		handout?: GuideHandout | null,
	) => {
		// Имя из анкеты (флоу консультации) точнее имени из профиля мессенджера
		const name = lead.name?.trim() || deps.userName?.trim() || "Клиент из бота";
		console.log(
			`[SCENARIO] заявка flow=${lead.flow} name=${name} phone=${lead.phone}${lead.email ? ` email=${lead.email}` : ""}${lead.audience ? ` audience=${lead.audience}` : ""}${lead.issue ? ` issue=${lead.issue}` : ""} user=${deps.userId} messenger=${deps.messenger}`,
		);
		await deps.waitForOpenLine?.();
		const freeGroupStageId =
			lead.flow === "free_group" ? await resolveFreeGroupStageId() : undefined;
		const dealId = await submitConsultationDeal({
			name,
			phone: lead.phone,
			email: lead.email,
			messenger: deps.messenger,
			userId: deps.userId,
			chatId: deps.chatId,
			source: deps.source,
			campaign: deps.campaign,
			ymClientId: deps.ymClientId,
			yclid: deps.yclid,
			comment: describeLead(lead, deps.texts, deps.guideCampaign?.title),
			flow: lead.flow,
			audience: lead.audience,
			issue: lead.issue,
			consentAt: lead.consentAt,
			...(freeGroupStageId ? { stageId: freeGroupStageId } : {}),
		});
		if (!dealId && lead.flow !== "guide") {
			out.state.pendingApplication = true;
			delete out.state.consentTextVersion;
			await deps
				.sendMessage({
					text: "Не удалось отправить заявку. Напишите «Повторить», чтобы попробовать ещё раз.",
				})
				.catch((err) => console.error("[scenario] retry", err));
			return false;
		}
		if (dealId && deps.userId !== undefined) {
			const link = await getBitrixCrmLink(
				deps.messenger,
				String(deps.userId),
			).catch(() => null);
			crmContactId = link?.contactId ? Number(link.contactId) : null;
		}
		// Мутируем state по ссылке: адаптер уже положил его в сессию,
		// и сессия сохранится после завершения обработчика
		if (dealId) out.state.dealId = dealId;

		// Снимок выдачи для follow-up-джобы (packages/jobs) — она шлёт
		// напоминание через campaign.followUpDelayDays независимо от того,
		// жива ли ещё Redis-сессия сценария к тому моменту.
		if (lead.campaignId && deps.userId !== undefined) {
			await upsertBotGuideDelivery({
				campaignId: lead.campaignId,
				messenger: deps.messenger,
				userId: String(deps.userId),
				chatId: deps.chatId !== undefined ? String(deps.chatId) : undefined,
				dealId: dealId ?? undefined,
				name,
				phone: lead.phone,
				email: lead.email,
				emailSentAt: handout?.emailSentAt,
			});
		}
		return true;
	};
	if (out.lead && out.lead.flow !== "guide" && !(await submitLead(out.lead)))
		return;

	for (const message of out.messages) {
		const resolvedGuide = message.guide
			? await resolveGuideFile(message.guideId)
			: null;
		const guide = message.guideChatOnly ? null : resolvedGuide;
		const guideFallbackButton = message.guideChatOnly
			? message.buttons
					?.flat()
					.find((button) => button.url === deps.texts.guide_url)
			: undefined;
		const outgoing = message.guide
			? {
					...message,
					guideFile: resolvedGuide,
					...(guideFallbackButton?.url
						? {
								guideFallback: {
									label: guideFallbackButton.label,
									url: guideFallbackButton.url,
								},
							}
						: {}),
					buttons:
						message.guideChatOnly && resolvedGuide
							? message.buttons?.map((row) =>
									row.map((button) =>
										button.url === deps.texts.guide_url
											? { ...button, url: resolvedGuide.url }
											: button,
									),
								)
							: message.buttons,
				}
			: message;

		// Сам PDF клиенту в чат отправляет адаптер мессенджера (message.guide):
		// документом в Telegram, вложением в MAX.
		try {
			await deps.sendMessage(outgoing);
		} catch (err) {
			// Отправка не удалась (клиент заблокировал бота, чат удалён) — сам факт
			// попытки всё равно должен остаться в истории со статусом "failed",
			// иначе шаг сценария пропадает бесследно. Исключение пробрасываем
			// дальше: сессию на упавшей отправке двигать нельзя.
			await logBotMessage({
				messenger: deps.messenger,
				userId: deps.userId,
				direction: "out",
				source: "scenario",
				text: outgoing.text,
				status: "failed",
			});
			// Уже созданную сделку нельзя повторять при сбое ответа.
			if (out.lead && out.state.dealId && out.lead.flow !== "guide") continue;
			throw err;
		}
		const messageId = await logBotMessage({
			messenger: deps.messenger,
			userId: deps.userId,
			direction: "out",
			source: "scenario",
			text: outgoing.text,
		});

		if (guide) {
			handout = {
				title: deps.guideCampaign?.title,
				fileName: guide.name,
				email: out.state.email,
			};
		}

		if (guide && out.state.email) {
			try {
				await sendGuideEmail(
					out.state.email,
					guide,
					deps.guideCampaign?.emailSubject ?? deps.texts.email_subject,
					deps.guideCampaign?.emailBody ?? deps.texts.email_body,
				);
				if (messageId) await markBotMessageGuideEmailSent(messageId);
				if (handout) handout.emailSentAt = new Date();
			} catch (err) {
				if (handout) handout.emailError = (err as Error).message;
				// Гайд уже ушёл в чат — без письма диалог не ломаем
				console.error(
					`[guide] не удалось отправить email: ${(err as Error).message}`,
				);
			}
		}
	}

	for (const step of out.track) {
		await trackFunnelStep(step, {
			messenger: deps.messenger,
			source: deps.source,
			campaign: deps.campaign,
			userId: deps.userId,
			// start — ещё не выбор ветки; даже при целевом deep-link храним его
			// без flow, чтобы первый шаг воронки оставался общим.
			flow: step === "start" ? undefined : out.state.flow,
		});
	}

	if (out.dropReason) {
		await trackFunnelStep(out.dropReason.step, {
			messenger: deps.messenger,
			source: deps.source,
			campaign: deps.campaign,
			userId: deps.userId,
			flow: out.state.flow,
			reason: out.dropReason.reason,
		});
	}

	if (out.lead?.flow === "guide") await submitLead(out.lead, handout);
	// Выдача материала в таймлайне сделки: и ссылка в чате, и письмо на email.
	// Комментарий копим в состоянии сценария, если сделки ещё нет: в обычном
	// флоу гайда материал уходит на шаге email, а сделка создаётся только
	// после телефона — иначе факт выдачи в CRM не попал бы вообще.
	const handoutComment = handout ? describeGuideHandout(handout) : null;
	if (handoutComment) {
		const needsEscalation = handout
			? guideHandoutNeedsEmailEscalation(handout)
			: false;
		if (out.state.dealId) {
			await appendDealComment(deps.messenger, out.state.dealId, handoutComment);
			if (needsEscalation) {
				await escalateMissingGuideEmail(deps, out.state.dealId, handoutComment);
			}
		} else {
			out.state.pendingGuideComment = handoutComment;
			out.state.pendingGuideEmailMissing = needsEscalation;
		}
	} else if (out.state.dealId && out.state.pendingGuideComment) {
		await appendDealComment(
			deps.messenger,
			out.state.dealId,
			out.state.pendingGuideComment,
		);
		if (out.state.pendingGuideEmailMissing) {
			await escalateMissingGuideEmail(
				deps,
				out.state.dealId,
				out.state.pendingGuideComment,
			);
		}
		out.state.pendingGuideComment = undefined;
		out.state.pendingGuideEmailMissing = undefined;
	}

	if (out.contact) {
		await deps.waitForOpenLine?.();
		const contactId = await submitBitrixContact({
			// Согласие без заявки создаёт первичную карточку именно как «Клиент»;
			// реальное имя позже допишет ветка заявки. legacy-контакт с email —
			// по-прежнему с именем профиля.
			name: out.contact.email ? deps.userName : "Клиент",
			email: out.contact.email,
			messenger: deps.messenger,
			telegramUserId: deps.userId,
			chatId: deps.chatId,
			source: deps.source,
			campaign: deps.campaign,
			ymClientId: deps.ymClientId,
			consentGranted: true,
			consentAt: out.contact.consentAt,
		});
		crmContactId = contactId ?? crmContactId;
		if (contactId) {
			console.log(
				`[SCENARIO] контакт создан id=${contactId} email=${out.contact.email} user=${deps.userId} messenger=${deps.messenger}`,
			);
		}
	}

	if (out.subscribeChoice) {
		if (out.state.dealId) {
			await appendDealComment(
				deps.messenger,
				out.state.dealId,
				`Согласие на рассылку: ${out.subscribeChoice === "yes" ? "да" : "нет"}`,
			);
			// Дату ответа пишем и в поля сделки старого stage-consent триггера:
			// так он не спросит рекламное согласие повторно, когда заявка дойдёт
			// до стадии консультации (см. packages/jobs/src/stage-consent.ts).
			try {
				const adsEvent = out.consentEvents?.find(
					(event) => event.type === "ads",
				);
				await bitrixPost(
					"crm.deal.update",
					{
						id: out.state.dealId,
						fields: {
							[out.subscribeChoice === "yes"
								? CONSENT_ADS_FIELD
								: CONSENT_ADS_DECLINED_FIELD]:
								adsEvent?.at ?? new Date().toISOString(),
						},
					},
					deps.messenger,
				);
			} catch (err) {
				console.error(
					`[bitrix] не удалось записать дату рекламного согласия в сделку: ${(err as Error).message}`,
				);
			}
		}

		// Отдельное рекламное согласие — не комментарий к сделке, а отметка в
		// карточке контакта. Открытые материалы сделки не создают, поэтому при
		// отсутствии связки сначала обеспечиваем контакт без установки согласия
		// на ПДн (consentGranted:false — это разные юридические действия).
		if (deps.userId !== undefined) {
			try {
				if (!crmContactId) {
					const link = await getBitrixCrmLink(
						deps.messenger,
						String(deps.userId),
					).catch(() => null);
					crmContactId = link?.contactId ? Number(link.contactId) : null;
				}
				if (!crmContactId) {
					await deps.waitForOpenLine?.();
					crmContactId = await submitBitrixContact({
						name: "Клиент",
						messenger: deps.messenger,
						telegramUserId: deps.userId,
						chatId: deps.chatId,
						source: deps.source,
						campaign: deps.campaign,
						ymClientId: deps.ymClientId,
						consentGranted: false,
					});
				}
				if (crmContactId) {
					const adsEvent = out.consentEvents?.find(
						(event) => event.type === "ads",
					);
					await markContactAdsConsent(
						deps.messenger,
						crmContactId,
						out.subscribeChoice === "yes",
						adsEvent?.at ?? new Date().toISOString(),
					);
				}
			} catch (err) {
				console.error(
					`[bitrix] не удалось отметить рекламное согласие: ${(err as Error).message}`,
				);
			}
		}
	}
}
