import type { FunnelStep } from "../utils/funnel";
import { extractContactInfo } from "../utils/llm-extract";
import {
	hasPhoneNumber,
	isValidEmail,
	parsePhoneNumber,
} from "../utils/validation";
import { hasRecordedConsent, looksLikeConsentRevocation } from "./consent";
import {
	applicationPhoneQuestion,
	branchIntroQuestion,
	consentQuestion,
	consultEmailQuestion,
	emailQuestion,
	entryQuestion,
	freeGroupSuccessMessage,
	issueQuestion,
	openMaterialFollowupMessage,
	openMaterialMessage,
	phoneQuestion,
	subscribeQuestion,
	withFields,
} from "./questions";
import type { ScenarioTexts } from "./texts";
import type {
	KnownContact,
	ScenarioAction,
	ScenarioAudience,
	ScenarioConsentEvent,
	ScenarioContact,
	ScenarioFlow,
	ScenarioIssue,
	ScenarioLead,
	ScenarioMessage,
	ScenarioOutput,
	ScenarioState,
} from "./types";

/**
 * Движок сценария бота — чистая машина состояний без привязки к мессенджеру.
 * Дерево решений:
 *
 *   старт без метки → согласие на ПДн (если его ещё нет) → главное меню
 *   ├── «Бесплатная консультация» → подтверждение → только недостающие
 *   │     имя/телефон/email → сделка → согласие на рекламу
 *   ├── «Бесплатная группа» → подтверждение → только недостающие данные →
 *   │     сделка в стадии бесплатной группы → ссылки на сообщества
 *   ├── «Платная группа» → подтверждение → заявка без обязательной анкеты
 *   ├── «Книга» / «Гайд месяца» → сразу открытый материал без анкеты
 *   └── кодовое слово кампании (legacy, см. startGuideCampaign)
 *         └── согласие на ПДн → email → гайд кампании → сделка
 *
 * Согласие на обработку ПДн и согласие на рекламу — разные действия. Первое
 * нужно только для заявок/сбора данных, второе спрашивается отдельно в конце
 * завершённой ветки.
 *
 * Адаптеры (grammy для TG, @maxhub для MAX) рендерят ScenarioMessage
 * и исполняют эффекты: track (воронка), lead/contact (CRM), consentEvents
 * (журнал согласий).
 *
 * Типы состояния/сообщений — в ./types, построители текстов вопросов — в
 * ./questions; здесь только переходы между шагами.
 */

export {
	hasRecordedConsent,
	looksLikeConsentRevocation,
	needsKnownContact,
} from "./consent";
export { stepQuestion, withFields, withName } from "./questions";
export {
	isScenarioAction,
	type KnownContact,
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
	withGuideFallbackUrl,
} from "./types";

const MAX_ATTEMPTS = 3;
const PHONE_VALIDATION_ATTEMPTS = 2;

const ACTION_TO_FLOW: Partial<Record<ScenarioAction, ScenarioFlow>> = {
	sc_consult: "consult",
	sc_free_group: "free_group",
	sc_paid_group: "paid_group",
	sc_guide: "guide",
	sc_book: "book",
};

function hashTextVersion(value: string): string {
	// Маленький стабильный hash редакции текста — не криптография, а версия
	// формулировки, чтобы в журнале было видно, с чем именно согласился клиент.
	let hash = 5381;
	for (let i = 0; i < value.length; i++) {
		hash = (hash * 33) ^ value.charCodeAt(i);
	}
	return (hash >>> 0).toString(36);
}

function output(
	state: ScenarioState,
	messages: ScenarioMessage[],
	extra: Partial<
		Pick<
			ScenarioOutput,
			| "track"
			| "lead"
			| "contact"
			| "subscribeChoice"
			| "dropReason"
			| "consentEvents"
		>
	> = {},
): ScenarioOutput {
	for (const message of messages) {
		for (const button of message.buttons?.flat() ?? []) {
			if (button.action === "consent_agree" || button.action === "sc_sub_yes") {
				const type = button.action === "consent_agree" ? "pdn" : "ads";
				state.consentTextVersion = `${type}_v1_${hashTextVersion(message.text)}`;
			}
			if (button.action === "sc_confirm" && state.flow === "paid_group") {
				state.confirmToken = crypto.randomUUID();
				button.confirmToken = state.confirmToken;
			}
		}
	}
	return {
		state,
		messages,
		track: extra.track ?? [],
		lead: extra.lead,
		contact: extra.contact,
		subscribeChoice: extra.subscribeChoice,
		dropReason: extra.dropReason,
		consentEvents: extra.consentEvents,
	};
}

function withConsentEvents(
	result: ScenarioOutput,
	events: ScenarioConsentEvent[],
): ScenarioOutput {
	return {
		...result,
		consentEvents: [...(result.consentEvents ?? []), ...events],
	};
}

/** Сброс одноразового флага при переходе на новый шаг. */
function fresh(state: ScenarioState): ScenarioState {
	return { ...state, nudged: false };
}

function clickStep(flow: ScenarioFlow): FunnelStep {
	switch (flow) {
		case "consult":
			return "consult_click";
		case "free_group":
			return "free_group_click";
		case "paid_group":
			return "paid_group_click";
		case "book":
			return "book_click";
		default:
			return "guide_click";
	}
}

function targetAction(flow: ScenarioFlow): string {
	switch (flow) {
		case "consult":
			return "записаться на бесплатную консультацию";
		case "free_group":
			return "присоединиться к бесплатной группе для родителей";
		case "paid_group":
			return "записаться на тестовое занятие в платной группе";
		case "book":
			return "получить фрагмент книги";
		default:
			return "скачать бесплатный гайд месяца";
	}
}

function isOpenMaterialFlow(flow: ScenarioFlow | undefined): boolean {
	return flow === "guide" || flow === "book";
}

function isApplicationFlow(
	flow: ScenarioFlow | undefined,
): flow is "consult" | "free_group" | "paid_group" {
	return flow === "consult" || flow === "free_group" || flow === "paid_group";
}

function usableCrmName(name: string | undefined): string | undefined {
	const value = name?.trim();
	// «Клиент» — техническое имя, которое бот ставит при первом согласии;
	// для заявки оно считается отсутствующим и переспрашивается.
	return value && value.toLowerCase() !== "клиент" ? value : undefined;
}

function isValidSpecPhone(phone: string | undefined): boolean {
	if (!phone) return false;
	const digits = phone.replace(/\D/g, "");
	return digits.length === 10 || digits.length === 11;
}

function addStep(track: FunnelStep[], step: FunnelStep): FunnelStep[] {
	return track.includes(step) ? track : [...track, step];
}

/** Шаги, которые уже можно считать пройденными по известным/введённым данным. */
function completedDataTrack(
	state: ScenarioState,
	base: FunnelStep[],
): FunnelStep[] {
	let track = base;
	if (state.name) track = addStep(track, "name");
	if (state.phone) track = addStep(track, "phone");
	return track;
}

function consentDeclinedMessage(t: ScenarioTexts): ScenarioMessage {
	return {
		text: t.consent_declined,
		buttons: [
			[{ label: t.btn_open_guide, url: t.guide_url }],
			[{ label: t.btn_open_book, url: t.book_url }],
		],
	};
}

function greetingForKnownContact(
	knownContact: KnownContact | null | undefined,
): ScenarioMessage[] {
	const name = usableCrmName(knownContact?.name);
	return name ? [{ text: `Здравствуйте, ${name}!` }] : [];
}

/**
 * Начало сценария (/start без целевой метки): сначала проверяем согласие,
 * затем показываем главное меню. Если согласие уже зафиксировано в CRM,
 * экран с документами не повторяем.
 */
export function startScenario(
	t: ScenarioTexts,
	knownContact?: KnownContact | null,
): ScenarioOutput {
	if (hasRecordedConsent(knownContact)) {
		return output(
			{ step: "entry", consentAt: knownContact.consentAt },
			[entryQuestion(t)],
			{ track: ["start", "consent"] },
		);
	}
	return output({ step: "consent" }, [consentQuestion(t)], {
		track: ["start"],
	});
}

/** Данные кампании гайда (bot_guide_campaigns), нужные движку сценария. */
export interface GuideCampaignContext {
	id: string;
	/** Кодовое слово — также используется как метка campaign в воронке/CRM. */
	keyword: string;
	title: string;
	guideId: string | null;
	/** Приветствие перед согласием на ПДн — null/пусто, если шаг не нужен. */
	welcomeMessage: string | null;
	/** Вопрос перед сбором email — конкретика темы, не общий emailQuestion сценария. */
	emailQuestion: string;
	emailSubject: string;
	emailBody: string;
	deliveryMessage: string;
}

/** Открытый материал выдаётся сразу, без анкеты и обязательного согласия. */
function deliverOpenMaterial(
	state: ScenarioState,
	t: ScenarioTexts,
	leading: ScenarioMessage[] = [],
	track: FunnelStep[] = [],
): ScenarioOutput {
	const material = state.flow ? openMaterialMessage(state.flow, t) : null;
	const followup = state.flow
		? openMaterialFollowupMessage(state.flow, t)
		: null;
	const messages = [
		...leading,
		...(material ? [material] : []),
		...(followup ? [followup] : []),
		subscribeQuestion(t),
	];
	return output({ ...fresh(state), step: "subscribe" }, messages, { track });
}

/**
 * Вход в целевую ветку: consult/free_group/paid_group/guide/book.
 * Для открытых материалов согласие и контакты не требуются. Для заявок
 * сначала проверяется действующее согласие, затем показывается подтверждение
 * ветки; сами недостающие данные собираются только после явного подтверждения.
 */
export function startTargetFlow(
	flow: ScenarioFlow,
	t: ScenarioTexts,
	knownContact?: KnownContact | null,
	options: {
		/** Вход по deep-link — добавить короткое целевое приветствие. */
		deeplink?: boolean;
		/** Согласие из текущей сессии, если CRM ещё не успела/не должна опрашиваться. */
		consentAt?: string;
		phoneSkipped?: boolean;
		emailSkipped?: boolean;
	} = {},
): ScenarioOutput {
	const click = clickStep(flow);
	// Целевой /start сам является запуском бота: без этого deep-link входы
	// выпадали бы из первого шага воронки. При выборе ветки из меню start уже
	// записан обычным обработчиком, поэтому повторно его не добавляем.
	const initialTrack: FunnelStep[] = options.deeplink
		? ["start", click]
		: [click];
	const baseState: ScenarioState = {
		step: "consent",
		flow,
		phoneSkipped: options.phoneSkipped,
		emailSkipped: options.emailSkipped,
	};

	if (isOpenMaterialFlow(flow)) {
		return deliverOpenMaterial(baseState, t, [], initialTrack);
	}

	const sessionConsentAt = knownContact == null ? options.consentAt : undefined;
	const crmConsent = hasRecordedConsent(knownContact);
	const leading: ScenarioMessage[] = [];
	if (crmConsent) leading.push(...greetingForKnownContact(knownContact));
	else if (options.deeplink) {
		leading.push({
			text: withFields(t.deeplink_welcome, { action: targetAction(flow) }),
		});
	}

	if (crmConsent || sessionConsentAt) {
		return proceedAfterConsent(baseState, t, {
			consentAt: crmConsent ? knownContact.consentAt : sessionConsentAt,
			knownContact,
			leading,
			track: [...initialTrack, "consent"],
		});
	}

	return output(baseState, [...leading, consentQuestion(t)], {
		track: initialTrack,
	});
}

/**
 * Вход в флоу записи на консультацию. Оставлен как отдельная обёртка:
 * старые кнопки/код адаптеров используют именно её.
 */
export function startConsultation(
	t: ScenarioTexts,
	knownContact?: KnownContact | null,
): ScenarioOutput {
	return startTargetFlow("consult", t, knownContact);
}

/**
 * Вход по кодовому слову кампании (см. bot_guide_campaigns): минуя обычный
 * открытый гайд месяца, ведёт legacy-цепочку кампании — согласие на ПДн →
 * email → выдача гайда кампании → сделка.
 */
export function startGuideCampaign(
	campaign: GuideCampaignContext,
	t: ScenarioTexts,
	knownContact?: KnownContact | null,
): ScenarioOutput {
	const welcome = campaign.welcomeMessage?.trim();
	const leading = welcome ? [{ text: welcome }] : [];
	const state: ScenarioState = {
		step: "consent",
		flow: "guide",
		campaignId: campaign.id,
	};
	if (hasRecordedConsent(knownContact)) {
		return proceedAfterConsent(state, t, {
			consentAt: knownContact.consentAt,
			campaign,
			leading,
			track: ["guide_click", "consent"],
		});
	}
	return output(state, [...leading, consentQuestion(t)], {
		track: ["guide_click"],
	});
}

/**
 * Переход с шага согласия дальше: и по кнопке «Согласен(а)», и когда экран
 * согласия пропущен, потому что оно уже отмечено в CRM (hasRecordedConsent).
 * Шаг воронки "consent" засчитывается в обоих случаях — иначе распознанные
 * клиенты выглядели бы в дашборде как отвалившиеся на согласии.
 */
function proceedAfterConsent(
	state: ScenarioState,
	t: ScenarioTexts,
	options: {
		/** Момент согласия: «сейчас» при нажатии кнопки либо дата из карточки
		 * CRM (может отсутствовать — тогда дату в контакте не трогаем). */
		consentAt?: string;
		campaign?: GuideCampaignContext | null;
		knownContact?: KnownContact | null;
		/** Сообщения перед следующим вопросом (ответ на согласие, приветствие). */
		leading?: ScenarioMessage[];
		track: FunnelStep[];
	},
): ScenarioOutput {
	const { consentAt, campaign, knownContact, leading = [], track } = options;

	// Вход по кодовому слову кампании — тема уже известна, category/issue
	// не спрашиваем, сразу переходим к email.
	if (state.campaignId) {
		return output(
			{ ...fresh(state), step: "email", consentAt, audience: "child" },
			[
				...leading,
				campaign ? { text: campaign.emailQuestion } : emailQuestion(t),
			],
			{ track },
		);
	}

	// Согласие было первым экраном входа без метки — после него показываем
	// главное меню, а не навязываем одну из веток.
	if (!state.flow) {
		return output(
			{ ...fresh(state), step: "entry", consentAt },
			[...leading, entryQuestion(t)],
			{
				track,
			},
		);
	}

	if (isOpenMaterialFlow(state.flow)) {
		return deliverOpenMaterial(
			{ ...fresh(state), consentAt },
			t,
			leading,
			track,
		);
	}

	// Заявки начинаются с явного подтверждения выбранной ветки. Известные
	// контактные данные здесь только переносим в состояние — спрашивать их
	// повторно не будем на следующем шаге.
	const prefilled = mergeKnownContact(
		{ ...fresh(state), consentAt },
		knownContact,
	);
	const intro = branchIntroQuestion(state.flow, t);
	if (!intro) {
		return output(
			{ ...prefilled, step: "entry" },
			[...leading, entryQuestion(t)],
			{ track },
		);
	}
	return output({ ...prefilled, step: "confirm" }, [...leading, intro], {
		track,
	});
}

function mergeKnownContact(
	state: ScenarioState,
	knownContact?: KnownContact | null,
): ScenarioState {
	const name = usableCrmName(knownContact?.name);
	const phone = isValidSpecPhone(knownContact?.phone)
		? knownContact?.phone?.trim()
		: undefined;
	const email =
		knownContact?.email && isValidEmail(knownContact.email)
			? knownContact.email
			: undefined;
	return {
		...state,
		...(state.name ? {} : name ? { name } : {}),
		...(state.phone ? {} : phone ? { phone } : {}),
		...(state.email ? {} : email ? { email } : {}),
	};
}

/**
 * Продолжение заявки после подтверждения ветки или после введённого поля.
 * Задаём только первый недостающий вопрос; уже известные/пропущенные поля
 * повторно не запрашиваются.
 */
function continueApplication(
	state: ScenarioState,
	t: ScenarioTexts,
	options: {
		leading?: ScenarioMessage[];
		track?: FunnelStep[];
		contact?: ScenarioContact;
		dropReason?: ScenarioOutput["dropReason"];
	} = {},
): ScenarioOutput {
	const { leading = [], track = [], contact, dropReason } = options;
	const next = fresh(state);

	if (!isApplicationFlow(next.flow)) {
		return output({ ...next, step: "entry" }, [...leading, entryQuestion(t)], {
			track,
			contact,
			dropReason,
		});
	}

	if (next.flow !== "paid_group" && !usableCrmName(next.name)) {
		return output(
			{ ...next, step: "name" },
			[...leading, { text: t.name_question }],
			{ track, contact, dropReason },
		);
	}

	if (next.flow !== "paid_group" && !next.phone && !next.phoneSkipped) {
		const dataTrack = completedDataTrack(next, track);
		return output(
			{ ...next, step: "phone" },
			[...leading, applicationPhoneQuestion(next.flow, t)],
			{ track: dataTrack, contact, dropReason },
		);
	}

	if (next.flow !== "paid_group" && !next.email && !next.emailSkipped) {
		const dataTrack = completedDataTrack(next, track);
		return output(
			{ ...next, step: "email" },
			[...leading, consultEmailQuestion(t)],
			{ track: dataTrack, contact, dropReason },
		);
	}

	return submitApplicationLead(next, t, leading, track, contact, dropReason);
}

/** Финал заявки: сделка + отдельный вопрос о рекламных сообщениях. */
function submitApplicationLead(
	state: ScenarioState,
	t: ScenarioTexts,
	precedingMessages: ScenarioMessage[] = [],
	track: FunnelStep[] = [],
	contact?: ScenarioContact,
	dropReason?: ScenarioOutput["dropReason"],
): ScenarioOutput {
	const lead: ScenarioLead = {
		flow: state.flow ?? "consult",
		phone: state.phone ?? "",
		email: state.email,
		name: usableCrmName(state.name),
		consentAt: state.consentAt,
	};
	const messages: ScenarioMessage[] = [...precedingMessages];
	if (state.flow === "free_group") {
		messages.push(freeGroupSuccessMessage(t));
	} else if (state.flow === "paid_group") {
		messages.push(
			{ text: t.paid_group_success },
			{ text: t.book_fragment_after_application },
		);
	} else {
		messages.push(
			{ text: t.consult_success },
			{ text: t.book_fragment_after_application },
		);
	}
	messages.push(subscribeQuestion(t));
	return output({ ...state, step: "subscribe" }, messages, {
		lead,
		track: completedDataTrack(state, track),
		contact,
		dropReason,
	});
}

function askForPhone(
	state: ScenarioState,
	t: ScenarioTexts,
	precedingMessages: ScenarioMessage[] = [],
	track: FunnelStep[] = [],
	contact?: ScenarioContact,
): ScenarioOutput {
	return output(
		{ ...fresh(state), step: "phone" },
		[...precedingMessages, phoneQuestion(t)],
		{ track, contact },
	);
}

/** Телефон получен в legacy-флоу гайда: сделка + вопрос о рассылке. */
function submitGuidePhone(
	state: ScenarioState,
	phone: string,
	t: ScenarioTexts,
): ScenarioOutput {
	const lead: ScenarioLead = {
		flow: "guide",
		phone,
		email: state.email,
		audience: state.audience ?? "self",
		issue: state.issue ?? "other",
		campaignId: state.campaignId,
		consentAt: state.consentAt,
	};
	return output(
		{ ...fresh(state), step: "subscribe", phone },
		[subscribeQuestion(t)],
		{ track: ["phone"], lead },
	);
}

/**
 * Email получен в кампании по кодовому слову: сразу сделка + выдача гайда,
 * без вопроса о телефоне — материал кампании отдаётся только за email.
 */
function submitCampaignGuide(
	state: ScenarioState,
	email: string,
	campaign: GuideCampaignContext,
	t: ScenarioTexts,
): ScenarioOutput {
	const lead: ScenarioLead = {
		flow: "guide",
		phone: state.phone ?? "",
		email,
		audience: "child",
		issue: "other",
		campaignId: state.campaignId,
		consentAt: state.consentAt,
	};
	return output(
		{ ...state, email, step: "subscribe" },
		[
			{
				text: campaign.deliveryMessage,
				guide: true,
				guideId: campaign.guideId ?? undefined,
			},
			subscribeQuestion(t),
		],
		{ track: ["email"], lead },
	);
}

/**
 * Отказ от телефона в legacy-флоу гайда. reason — "skipped" или
 * "invalid_exhausted"; обе ветки фиксируются в воронке как отказ на шаге phone.
 */
function declinePhone(
	state: ScenarioState,
	t: ScenarioTexts,
	reason: "skipped" | "invalid_exhausted" = "skipped",
): ScenarioOutput {
	const dropReason = { step: "phone" as const, reason: `phone_${reason}` };
	if (state.audience === "self") {
		return output(
			{ ...fresh(state), step: "subscribe" },
			[{ text: t.phone_declined }, subscribeQuestion(t)],
			{ dropReason },
		);
	}
	return output({ ...state, step: "done" }, [{ text: t.phone_declined }], {
		dropReason,
	});
}

/** Явный свободный вопрос не подменяем значением ожидаемого поля. */
function looksLikeFreeformQuestion(text: string): boolean {
	const value = text.trim().toLowerCase();
	return (
		value.includes("?") ||
		/^(а\s+)?(как|что|когда|где|куда|почему|зачем|сколько|можно|кто|какой|какие|есть ли)(?=\s|$|\p{P})/u.test(
			value,
		)
	);
}

/**
 * Нажатие inline-кнопки. Возвращает null, если кнопка не относится
 * к текущему шагу (устаревшее сообщение) — адаптер молча игнорирует.
 */
export function applyScenarioAction(
	state: ScenarioState,
	action: ScenarioAction,
	t: ScenarioTexts,
	campaign?: GuideCampaignContext | null,
	/** Клиент, уже найденный в CRM по мессенджеру (см.
	 * utils/bitrix/known-contact.ts) — нужен для пропуска экрана согласия и
	 * минимизации повторного сбора данных. Когда адаптеру его искать — см.
	 * needsKnownContact. */
	knownContact?: KnownContact | null,
	confirmToken?: string,
): ScenarioOutput | null {
	if (state.pendingApplication) return null;
	// Возврат в меню и смена целевой ветки — явные действия клиента, поэтому
	// разрешены из конечных/промежуточных экранов и являются также явным
	// выходом из режима оператора (адаптер сбрасывает operatorMode).
	if (action === "sc_main_menu") {
		return output(
			{
				step: "entry",
				consentAt: state.consentAt,
				phoneSkipped: state.phoneSkipped,
				emailSkipped: state.emailSkipped,
			},
			[entryQuestion(t)],
		);
	}

	const branchFlow = ACTION_TO_FLOW[action];
	if (
		branchFlow &&
		(state.step === "entry" ||
			state.step === "subscribe" ||
			state.step === "done")
	) {
		return startTargetFlow(branchFlow, t, knownContact, {
			consentAt: state.consentAt,
			phoneSkipped: state.phoneSkipped,
			emailSkipped: state.emailSkipped,
		});
	}

	switch (state.step) {
		case "consent": {
			if (action === "consent_agree") {
				const consentAt = new Date().toISOString();
				const result = proceedAfterConsent(state, t, {
					consentAt,
					campaign,
					knownContact,
					track: ["consent"],
				});
				// Согласие — самостоятельное юридическое действие: контакт с
				// галочкой/датой создаётся сразу, даже если дальше клиент не
				// завершит заявку. Если ветка позже создаст сделку, контакт будет
				// дополнен, а не продублирован (см. createBitrixContact).
				const withContact: ScenarioOutput = {
					...result,
					contact: result.contact ?? { consentAt },
				};
				return withConsentEvents(withContact, [
					{ type: "pdn", action: "granted", at: consentAt },
				]);
			}
			if (action === "consent_decline") {
				const at = new Date().toISOString();
				return output({ ...state, step: "done" }, [consentDeclinedMessage(t)], {
					dropReason: { step: "consent", reason: "declined" },
					consentEvents: [{ type: "pdn", action: "declined", at }],
				});
			}
			return null;
		}

		case "confirm": {
			if (action !== "sc_confirm") return null;
			if (
				state.flow === "paid_group"
					? !confirmToken || confirmToken !== state.confirmToken
					: confirmToken
			)
				return null;
			return continueApplication(mergeKnownContact(state, knownContact), t);
		}

		case "category": {
			if (action !== "sc_child" && action !== "sc_self") return null;
			const audience: ScenarioAudience =
				action === "sc_child" ? "child" : "self";
			return output(
				{ ...fresh(state), step: "issue", audience },
				[issueQuestion(t)],
				{ track: ["category"] },
			);
		}

		case "issue": {
			if (
				action !== "sc_eating" &&
				action !== "sc_ocd" &&
				action !== "sc_other"
			) {
				return null;
			}
			const issue: ScenarioIssue =
				action === "sc_eating"
					? "eating"
					: action === "sc_ocd"
						? "ocd"
						: "other";
			const next = { ...state, issue };
			if (state.audience === "child") {
				return output({ ...fresh(next), step: "email" }, [emailQuestion(t)], {
					track: ["issue"],
				});
			}
			return askForPhone(next, t, [], ["issue"]);
		}

		case "email": {
			if (action !== "sc_skip_email") return null;
			if (state.flow === "consult" || state.flow === "free_group") {
				return continueApplication({ ...state, emailSkipped: true }, t, {
					dropReason: { step: "email", reason: "email_skipped" },
				});
			}
			// Кампания требует email — кнопки пропуска в её вопросе нет, сюда
			// дойти нельзя, но правило «материал только за email» не обходим.
			if (state.campaignId) return askForPhone(state, t);
			// Email не оставил — legacy-гайд всё равно выдаём прямо в чат.
			return askForPhone(
				state,
				t,
				[{ text: t.lead_magnet_no_email, guide: true }],
				["email"],
			);
		}

		case "phone": {
			if (action !== "sc_skip_phone") return null;
			if (state.flow === "consult" || state.flow === "free_group") {
				return continueApplication({ ...state, phoneSkipped: true }, t, {
					dropReason: { step: "phone", reason: "phone_skipped" },
				});
			}
			return declinePhone(state, t);
		}

		case "subscribe": {
			if (action !== "sc_sub_yes" && action !== "sc_sub_no") return null;
			const at = new Date().toISOString();
			if (action === "sc_sub_yes") {
				return output(
					{ ...state, step: "done" },
					[{ text: t.subscribe_yes_reply }],
					{
						track: ["marketing_consent", "subscribe"],
						subscribeChoice: "yes",
						consentEvents: [{ type: "ads", action: "granted", at }],
					},
				);
			}
			return output(
				{ ...state, step: "done" },
				[{ text: t.subscribe_no_reply }],
				{
					track: ["marketing_consent"],
					subscribeChoice: "no",
					consentEvents: [{ type: "ads", action: "declined", at }],
				},
			);
		}

		default:
			return null;
	}
}

/**
 * Текстовое сообщение пользователя. Возвращает null, если сценарий
 * завершён или сообщение не является ожидаемым полем — тогда адаптер
 * передаёт диалог оператору, а не пытается отвечать автоматически.
 *
 * campaign — данные кампании при state.campaignId (адаптер подгружает их
 * заново на каждый вызов, т.к. движок остаётся чистой функцией состояния и
 * не обращается к БД сам).
 */
export async function applyScenarioText(
	state: ScenarioState,
	text: string,
	t: ScenarioTexts,
	campaign?: GuideCampaignContext | null,
): Promise<ScenarioOutput | null> {
	// Отзыв согласия на ПДн важнее любого шага сценария (в т.ч. завершённого):
	// останавливаем сценарий и один раз отвечаем. Повторные такие сообщения —
	// уже диалог с оператором.
	if (looksLikeConsentRevocation(text)) {
		if (state.consentRevoked) {
			// Клиенту уже ответили. Если тогда не записалась заметка/тег для
			// оператора — повторяем только их (без нового ответа), иначе молчим.
			return state.consentFlagPending
				? { ...output(state, []), consentRevoked: true }
				: null;
		}
		const at = new Date().toISOString();
		const stopped: ScenarioState = {
			...state,
			step: "done",
			consentRevoked: true,
			pendingApplication: undefined,
			consentAt: undefined,
		};
		const funnelStep: FunnelStep | null =
			state.step === "done"
				? null
				: state.step === "entry"
					? "start"
					: state.step === "confirm"
						? "consent"
						: state.step;
		return {
			...output(stopped, [{ text: t.consent_revoked }], {
				consentEvents: [{ type: "pdn", action: "revoked", at }],
			}),
			consentRevoked: true,
			dropReason: funnelStep
				? { step: funnelStep, reason: "consent_revoked" }
				: undefined,
		};
	}

	if (state.pendingApplication) {
		if (!/^повторить$/i.test(text.trim())) return null;
		return submitApplicationLead(
			{ ...state, pendingApplication: undefined },
			t,
		);
	}
	// Вопрос своими словами не должен попасть в имя/телефон/email как значение
	// поля — такой диалог передаётся оператору на уровне адаптера.
	if (
		(state.step === "name" ||
			state.step === "phone" ||
			state.step === "email") &&
		looksLikeFreeformQuestion(text)
	) {
		return null;
	}

	switch (state.step) {
		case "name": {
			// Клиент иногда присылает на этот вопрос сразу весь блок контактов
			// (имя, телефон, email) одним сообщением — LLM пытается разложить
			// его на поля; если это не удалось, весь текст считаем именем.
			const extracted = await extractContactInfo(text);
			if (!extracted) {
				return continueApplication({ ...state, name: text.trim() }, t, {
					track: ["name"],
				});
			}

			const name = extracted.name || text.trim();
			const phone =
				(extracted.phone && hasPhoneNumber(extracted.phone)
					? extracted.phone.trim()
					: undefined) ?? state.phone;
			const email =
				(extracted.email && isValidEmail(extracted.email)
					? extracted.email
					: undefined) ?? state.email;
			const next = {
				...state,
				name,
				...(phone ? { phone } : {}),
				...(email ? { email } : {}),
			};
			const track: FunnelStep[] = ["name"];
			if (phone) track.push("phone");
			const confirmation = phone
				? email
					? withFields(t.consult_extracted_name_phone_email, {
							name,
							phone,
							email,
						})
					: withFields(t.consult_extracted_name_phone, { name, phone })
				: undefined;
			return continueApplication(next, t, {
				leading: confirmation ? [{ text: confirmation }] : [],
				track,
			});
		}

		case "email": {
			if (state.flow === "consult" || state.flow === "free_group") {
				if (isValidEmail(text)) {
					return continueApplication({ ...state, email: text.trim() }, t, {
						track: ["email"],
					});
				}
				const attempts = (state.emailAttempts ?? 0) + 1;
				if (attempts >= MAX_ATTEMPTS) {
					return continueApplication(
						{ ...state, emailAttempts: attempts, emailSkipped: true },
						t,
						{
							leading: [{ text: t.consult_email_invalid_final }],
							dropReason: { step: "email", reason: "email_invalid" },
						},
					);
				}
				return output({ ...state, emailAttempts: attempts }, [
					{ text: t.email_invalid },
				]);
			}

			if (isValidEmail(text)) {
				if (state.campaignId && campaign) {
					return submitCampaignGuide(state, text.trim(), campaign, t);
				}
				return askForPhone(
					{ ...state, email: text.trim() },
					t,
					[{ text: t.lead_magnet, guide: true }],
					["email"],
					{ email: text.trim(), consentAt: state.consentAt },
				);
			}
			const attempts = (state.emailAttempts ?? 0) + 1;
			if (attempts >= MAX_ATTEMPTS) {
				// Кампания отдаёт материал только за email — без него дальше идти
				// некуда (в отличие от legacy-гайда, телефон здесь не спрашиваем).
				if (state.campaignId) {
					return output(
						{ ...state, emailAttempts: attempts, step: "done" },
						[{ text: t.guide_campaign_email_invalid_final }],
						{ dropReason: { step: "email", reason: "email_invalid" } },
					);
				}
				// Не мучаем пользователя дальнейшими попытками, но материал
				// всё равно отдаём в чат — без него клиент остаётся ни с чем.
				return askForPhone(
					{ ...state, emailAttempts: attempts },
					t,
					[{ text: t.lead_magnet_no_email, guide: true }],
					["email"],
				);
			}
			return output({ ...state, emailAttempts: attempts }, [
				{ text: t.email_invalid },
			]);
		}

		case "phone": {
			if (state.flow === "consult" || state.flow === "free_group") {
				const digits = text.replace(/\D/g, "");
				const valid = digits.length === 10 || digits.length === 11;
				const attempts = valid
					? (state.phoneAttempts ?? 0)
					: (state.phoneAttempts ?? 0) + 1;
				// По ТЗ проверку запускаем не более двух раз: после второй
				// невалидной попытки не блокируем сценарий и идём дальше.
				if (valid || attempts >= PHONE_VALIDATION_ATTEMPTS) {
					return continueApplication(
						{ ...state, phoneAttempts: attempts, phone: text.trim() },
						t,
						{ track: ["phone"] },
					);
				}
				return output({ ...state, phoneAttempts: attempts }, [
					{ text: t.phone_invalid },
				]);
			}

			const parsedPhone = parsePhoneNumber(text);
			if (parsedPhone && parsedPhone.replace(/\D/g, "").length <= 15) {
				return submitGuidePhone(state, text.trim(), t);
			}
			const attempts = (state.phoneAttempts ?? 0) + 1;
			if (attempts >= MAX_ATTEMPTS) {
				return declinePhone(state, t, "invalid_exhausted");
			}
			return output({ ...state, phoneAttempts: attempts }, [
				{ text: t.phone_invalid },
			]);
		}

		default:
			return null;
	}
}

/** Человекочитаемая подпись нажатой кнопки — для журнала сообщений. */
export function actionLabel(action: ScenarioAction, t: ScenarioTexts): string {
	const labels: Record<ScenarioAction, string> = {
		sc_consult: t.btn_consult,
		sc_free_group: t.btn_free_group,
		sc_paid_group: t.btn_paid_group,
		sc_guide: t.btn_guide,
		sc_book: t.btn_open_book,
		sc_confirm:
			t.btn_confirm_consult ||
			t.btn_join_free_group ||
			t.btn_confirm_paid_group,
		sc_main_menu: t.btn_main_menu,
		consent_agree: t.btn_consent_agree,
		consent_decline: t.btn_consent_decline,
		sc_child: t.btn_child,
		sc_self: t.btn_self,
		sc_eating: t.btn_issue_eating,
		sc_ocd: t.btn_issue_ocd,
		sc_other: t.btn_issue_other,
		sc_skip_email: t.btn_skip_email,
		sc_skip_phone: t.btn_skip_phone,
		sc_sub_yes: t.btn_subscribe_yes,
		sc_sub_no: t.btn_subscribe_no,
	};
	return labels[action];
}

/**
 * Комментарий к сделке для менеджера — что выбрал пользователь.
 * campaignTitle — тема кампании, если заявка пришла по кодовому слову.
 */
export function describeLead(
	lead: ScenarioLead,
	t: ScenarioTexts,
	campaignTitle?: string,
): string {
	if (lead.flow === "consult") {
		return `Заявка: ${t.btn_consult}`;
	}
	if (lead.flow === "free_group") {
		return `Заявка: ${t.btn_free_group}`;
	}
	if (lead.flow === "paid_group") {
		return `Заявка: ${t.btn_paid_group}`;
	}
	if (lead.flow === "book") {
		return "Интерес: книга «Тело берёт своё»";
	}
	if (campaignTitle) {
		return `Заявка: гайд по кодовому слову «${campaignTitle}»`;
	}
	if (!lead.audience && !lead.issue) {
		return `Интерес: ${t.btn_guide}`;
	}
	const audience = lead.audience === "child" ? t.btn_child : t.btn_self;
	const issue =
		lead.issue === "eating"
			? t.btn_issue_eating
			: lead.issue === "ocd"
				? t.btn_issue_ocd
				: t.btn_issue_other;
	return `Заявка: ${t.btn_guide}\nКатегория: ${audience}\nТема: ${issue}`;
}
