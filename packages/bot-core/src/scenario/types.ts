import type { FunnelStep } from "../utils/funnel";

export const SCENARIO_ACTIONS = [
	"sc_consult",
	"sc_free_group",
	"sc_paid_group",
	"sc_guide",
	"sc_book",
	"sc_confirm",
	"sc_main_menu",
	// consent_* совпадают с callback data старого бота — кнопки в старых
	// сообщениях продолжают работать
	"consent_agree",
	"consent_decline",
	"sc_child",
	"sc_self",
	"sc_eating",
	"sc_ocd",
	"sc_other",
	"sc_skip_email",
	"sc_skip_phone",
	"sc_sub_yes",
	"sc_sub_no",
] as const;
export type ScenarioAction = (typeof SCENARIO_ACTIONS)[number];

export function isScenarioAction(value: string): value is ScenarioAction {
	return (SCENARIO_ACTIONS as readonly string[]).includes(value);
}

export type ScenarioStep =
	| "entry"
	| "consent"
	| "confirm"
	| "name"
	| "category"
	| "issue"
	| "email"
	| "phone"
	| "subscribe"
	| "done";

export type ScenarioFlow =
	| "consult"
	| "free_group"
	| "paid_group"
	| "guide"
	| "book";
export type ScenarioAudience = "child" | "self";
export type ScenarioIssue = "eating" | "ocd" | "other";

export interface ScenarioState {
	step: ScenarioStep;
	consentTextVersion?: string;
	confirmToken?: string;
	pendingApplication?: boolean;
	/** Выбранная целевая ветка сценария. */
	flow?: ScenarioFlow;
	audience?: ScenarioAudience;
	issue?: ScenarioIssue;
	/** Имя, введённое в анкете заявки. */
	name?: string;
	phone?: string;
	email?: string;
	emailAttempts?: number;
	phoneAttempts?: number;
	phoneSkipped?: boolean;
	emailSkipped?: boolean;
	/**
	 * Вопрос уже повторяли в ответ на текст на кнопочном шаге.
	 * Дальше молчим, чтобы не встревать в переписку с оператором.
	 */
	nudged?: boolean;
	/**
	 * Клиент попросил отозвать согласие на обработку ПДн — бот уже ответил и
	 * передал обращение оператору, повторно не отвечаем (см. applyScenarioText).
	 */
	consentRevoked?: boolean;
	/**
	 * Заметка/тег для оператора об отзыве согласия не записались (сбой БД) —
	 * следующее сообщение клиента повторит только это уведомление, без нового
	 * ответа (см. dispatchScenarioOutput, applyScenarioText).
	 */
	consentFlagPending?: boolean;
	/** ID созданной сделки Bitrix — для комментария об ответе на рассылку. */
	dealId?: number;
	/**
	 * Готовый комментарий о выдаче материала, который ждёт создания сделки:
	 * в обычном флоу гайда файл уходит на шаге email, а сделка появляется
	 * только после телефона (см. dispatchScenarioOutput).
	 */
	pendingGuideComment?: string;
	/**
	 * Вместе с pendingGuideComment: материал выдан без email (не оставил или
	 * письмо не ушло) — когда появится dealId, нужно ещё и завести задачу
	 * ответственному менеджеру (см. dispatchScenarioOutput).
	 */
	pendingGuideEmailMissing?: boolean;
	/** Момент нажатия «Согласен(а)» на шаге согласия на ПДн (ISO) — уходит в
	 * карточку контакта как дата/время согласия, без ручного заполнения. */
	consentAt?: string;
	/**
	 * Вход по кодовому слову кампании (bot_guide_campaigns.id) — вместо
	 * обычной открытой выдачи гайда ведёт кампанейскую цепочку с email
	 * (см. startGuideCampaign в engine.ts).
	 */
	campaignId?: string;
}

/**
 * Данные клиента, уже найденные в CRM (Bitrix24) по мессенджеру до начала
 * сценария — см. resolveKnownContact в utils/bitrix/known-contact.ts. Что уже
 * известно и нужно для выбранного действия, сценарий повторно не спрашивает.
 */
export interface KnownContact {
	name?: string;
	phone?: string;
	email?: string;
	/** Согласие на ПДн уже отмечено в карточке контакта — экран согласия
	 * не показываем (см. hasRecordedConsent в engine.ts). */
	consentGranted?: boolean;
	/** Дата согласия из карточки (ISO), если заполнена. */
	consentAt?: string;
}

export interface ScenarioButton {
	label: string;
	/** Callback action для кнопок сценария. У URL-кнопок действия нет. */
	action?: ScenarioAction;
	confirmToken?: string;
	/** Внешняя ссылка — рендерится нативной URL-кнопкой мессенджера. */
	url?: string;
}

export interface ScenarioGuideFile {
	url: string;
	name: string;
	s3Key?: string;
}

export interface ScenarioGuideFallback {
	label: string;
	url: string;
}

export interface ScenarioMessage {
	text: string;
	/** Ряды inline-кнопок. */
	buttons?: ScenarioButton[][];
	/** Вслед за текстом отправить PDF-гайд (если загружен в дашборде). */
	guide?: boolean;
	/** Гайд конкретной кампании (bot_guides.id) — иначе берётся глобальный. */
	guideId?: string;
	guideChatOnly?: boolean;
	guideFile?: ScenarioGuideFile | null;
	guideFallback?: ScenarioGuideFallback;
}

export function withGuideFallbackUrl(
	message: ScenarioMessage,
	guideUrl: string,
): ScenarioMessage {
	const fallback = message.guideFallback;
	if (!fallback) return message;
	return {
		...message,
		buttons: message.buttons?.map((row) =>
			row.map((button) =>
				button.url === guideUrl
					? { ...button, label: fallback.label, url: fallback.url }
					: button,
			),
		),
	};
}

export interface ScenarioLead {
	flow: ScenarioFlow;
	phone: string;
	email?: string;
	/** Имя из анкеты заявки; иначе адаптер берёт имя из профиля. */
	name?: string;
	audience?: ScenarioAudience;
	issue?: ScenarioIssue;
	/** Кампания, по кодовому слову которой пришла заявка (bot_guide_campaigns.id). */
	campaignId?: string;
	/** Момент согласия на ПДн (ISO) — см. ScenarioState.consentAt. */
	consentAt?: string;
}

/** Контакт, который нужно сохранить в CRM без создания сделки. */
export interface ScenarioContact {
	email?: string;
	/** Момент согласия на ПДн (ISO) — см. ScenarioState.consentAt. */
	consentAt?: string;
}

/** Причина, по которой пользователь не пошёл дальше конкретного шага
 * воронки — не прогресс, а явный отказ/тупик сценария (см. FunnelEventContext.reason). */
export interface ScenarioDropReason {
	step: FunnelStep;
	reason: string;
}

/** Юридически значимое действие пользователя по согласию — пишется в
 * серверный журнал согласий (consent_events), а не только в переписку. */
export interface ScenarioConsentEvent {
	type: "pdn" | "ads";
	action: "granted" | "declined" | "revoked";
	at: string;
}

export interface ScenarioOutput {
	state: ScenarioState;
	messages: ScenarioMessage[];
	/** Шаги воронки для трекинга. */
	track: FunnelStep[];
	/** Заявка для передачи менеджеру (сделка в Bitrix). */
	lead?: ScenarioLead;
	/** Контакт с подтверждёнными данными, но ещё без завершённой заявки. */
	contact?: ScenarioContact;
	/** Ответ на вопрос о рекламной рассылке — уходит в CRM и в журнал согласий. */
	subscribeChoice?: "yes" | "no";
	/** События согласий, которые надо записать в серверный журнал. */
	consentEvents?: ScenarioConsentEvent[];
	/** Пользователь явно отказался продолжать на этом шаге (не молчание) —
	 * см. дашборд "Причины отвала". */
	dropReason?: ScenarioDropReason;
	/** Клиент просит отозвать согласие на обработку ПДн — адаптер оставляет
	 * оператору заметку и тег «Требует внимания» (см. flagConsentRevocation). */
	consentRevoked?: boolean;
}
