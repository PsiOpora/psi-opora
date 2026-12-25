import type { ScenarioTexts } from "./texts";
import type { ScenarioFlow, ScenarioMessage, ScenarioState } from "./types";

/** Подстановка имени клиента в текст с плейсхолдером {name}. */
export function withName(text: string, name: string | undefined): string {
	return text.replaceAll("{name}", name?.trim() || "друг");
}

/** Подстановка нескольких полей ({name}, {phone}, {email} и т.п.) в текст. */
export function withFields(
	text: string,
	fields: Record<string, string | undefined>,
): string {
	let result = text;
	for (const [key, value] of Object.entries(fields)) {
		result = result.replaceAll(`{${key}}`, value?.trim() || "");
	}
	return result;
}

/** Главное меню после проверки согласия на обработку ПДн. */
export function entryQuestion(t: ScenarioTexts): ScenarioMessage {
	return {
		text: t.welcome,
		buttons: [
			[{ label: t.btn_consult, action: "sc_consult" }],
			[{ label: t.btn_free_group, action: "sc_free_group" }],
			[{ label: t.btn_paid_group, action: "sc_paid_group" }],
			[{ label: t.btn_guide, action: "sc_guide" }],
		],
	};
}

export function mainMenuButton(t: ScenarioTexts) {
	return { label: t.btn_main_menu, action: "sc_main_menu" as const };
}

/**
 * Кнопка отказа показывается, только если для неё задан текст —
 * btn_consent_decline можно очистить в дашборде, чтобы оставить
 * единственную кнопку согласия.
 */
export function consentQuestion(t: ScenarioTexts): ScenarioMessage {
	const declineLabel = t.btn_consent_decline?.trim();
	return {
		text: t.consent_text,
		buttons: [
			[{ label: t.btn_consent_agree, action: "consent_agree" }],
			...(declineLabel
				? [[{ label: declineLabel, action: "consent_decline" as const }]]
				: []),
		],
	};
}

/** Сообщение-подтверждение целевой ветки перед оформлением заявки. */
export function branchIntroQuestion(
	flow: ScenarioFlow,
	t: ScenarioTexts,
): ScenarioMessage | null {
	if (flow === "consult") {
		return {
			text: t.consult_intro,
			buttons: [
				[{ label: t.btn_confirm_consult, action: "sc_confirm" }],
				[mainMenuButton(t)],
			],
		};
	}
	if (flow === "free_group") {
		return {
			text: t.free_group_intro,
			buttons: [
				[{ label: t.btn_join_free_group, action: "sc_confirm" }],
				[mainMenuButton(t)],
			],
		};
	}
	if (flow === "paid_group") {
		return {
			text: t.paid_group_intro,
			buttons: [
				[{ label: t.btn_confirm_paid_group, action: "sc_confirm" }],
				[mainMenuButton(t)],
			],
		};
	}
	return null;
}

export function categoryQuestion(t: ScenarioTexts): ScenarioMessage {
	return {
		text: t.category_question,
		buttons: [
			[{ label: t.btn_child, action: "sc_child" }],
			[{ label: t.btn_self, action: "sc_self" }],
		],
	};
}

export function issueQuestion(t: ScenarioTexts): ScenarioMessage {
	return {
		text: t.issue_question,
		buttons: [
			[{ label: t.btn_issue_eating, action: "sc_eating" }],
			[{ label: t.btn_issue_ocd, action: "sc_ocd" }],
			[{ label: t.btn_issue_other, action: "sc_other" }],
		],
	};
}

export function emailQuestion(t: ScenarioTexts): ScenarioMessage {
	return {
		text: t.email_question,
		buttons: [[{ label: t.btn_skip_email, action: "sc_skip_email" }]],
	};
}

/** Email-вопрос заявки — с кнопкой «Без email»: заявка не должна зависнуть,
 * если клиент не хочет оставлять почту. */
export function consultEmailQuestion(t: ScenarioTexts): ScenarioMessage {
	return {
		text: t.consult_email_question,
		buttons: [[{ label: t.btn_skip_email, action: "sc_skip_email" }]],
	};
}

export function phoneQuestion(t: ScenarioTexts): ScenarioMessage {
	return {
		text: t.phone_question,
		buttons: [[{ label: t.btn_skip_phone, action: "sc_skip_phone" }]],
	};
}

export function applicationPhoneQuestion(
	flow: ScenarioFlow,
	t: ScenarioTexts,
): ScenarioMessage {
	return {
		text:
			flow === "free_group"
				? t.free_group_phone_question
				: t.consult_phone_question,
		buttons: [[{ label: t.btn_skip_phone, action: "sc_skip_phone" }]],
	};
}

export function subscribeQuestion(t: ScenarioTexts): ScenarioMessage {
	return {
		text: t.subscribe_question,
		buttons: [
			[
				{ label: t.btn_subscribe_yes, action: "sc_sub_yes" },
				{ label: t.btn_subscribe_no, action: "sc_sub_no" },
			],
		],
	};
}

/** Открытый материал (книга/гайд) — выдаётся без анкеты и обязательного согласия. */
export function openMaterialMessage(
	flow: ScenarioFlow,
	t: ScenarioTexts,
): ScenarioMessage | null {
	if (flow === "book") {
		return {
			text: t.book_text,
			buttons: [
				[{ label: t.btn_open_book, url: t.book_url }],
				[mainMenuButton(t)],
			],
		};
	}
	if (flow === "guide") {
		return {
			text: t.guide_text,
			guide: true,
			guideChatOnly: true,
			buttons: [
				[{ label: t.btn_open_guide, url: t.guide_url }],
				[mainMenuButton(t)],
			],
		};
	}
	return null;
}

export function openMaterialFollowupMessage(
	flow: ScenarioFlow,
	t: ScenarioTexts,
): ScenarioMessage | null {
	if (flow === "book") {
		return {
			text: t.book_followup,
			buttons: [
				[{ label: t.btn_consult, action: "sc_consult" }],
				[{ label: t.btn_free_group, action: "sc_free_group" }],
				[mainMenuButton(t)],
			],
		};
	}
	if (flow === "guide") {
		return {
			text: t.guide_followup,
			buttons: [
				[{ label: t.btn_consult, action: "sc_consult" }],
				[{ label: t.btn_free_group, action: "sc_free_group" }],
				[mainMenuButton(t)],
			],
		};
	}
	return null;
}

export function freeGroupSuccessMessage(t: ScenarioTexts): ScenarioMessage {
	return {
		text: t.free_group_success,
		buttons: [
			[{ label: t.btn_free_group_max, url: t.free_group_max_url }],
			[{ label: t.btn_free_group_vk, url: t.free_group_vk_url }],
			[mainMenuButton(t)],
		],
	};
}

/** Вопрос текущего шага — для повтора и напоминаний. */
export function stepQuestion(
	state: ScenarioState,
	t: ScenarioTexts,
): ScenarioMessage | null {
	switch (state.step) {
		case "entry":
			return entryQuestion(t);
		case "consent":
			return consentQuestion(t);
		case "confirm":
			return state.flow ? branchIntroQuestion(state.flow, t) : null;
		case "name":
			return { text: t.name_question };
		case "category":
			return categoryQuestion(t);
		case "issue":
			return issueQuestion(t);
		case "email":
			return state.flow === "consult" || state.flow === "free_group"
				? consultEmailQuestion(t)
				: emailQuestion(t);
		case "phone":
			return state.flow === "consult" || state.flow === "free_group"
				? applicationPhoneQuestion(state.flow, t)
				: phoneQuestion(t);
		case "subscribe":
			return subscribeQuestion(t);
		default:
			return null;
	}
}
