import { describe, expect, test } from "bun:test";
import { hasRecordedConsent, needsKnownContact } from "./consent";
import {
	applyScenarioAction,
	type GuideCampaignContext,
	startGuideCampaign,
	startScenario,
	startTargetFlow,
} from "./engine";
import { DEFAULT_SCENARIO_TEXTS as t } from "./texts";

const CONSENT_AT = "2026-10-17T10:00:00.000Z";

const campaign: GuideCampaignContext = {
	id: "campaign-1",
	keyword: "ШКОЛА",
	title: "Гайд про школу",
	guideId: "guide-1",
	welcomeMessage: "Здравствуйте!",
	emailQuestion: "На какой email прислать гайд про школу?",
	emailSubject: "Ваш гайд",
	emailBody: "Гайд во вложении",
	deliveryMessage: "Держите гайд",
};

describe("hasRecordedConsent", () => {
	test("согласие отмечено в карточке CRM", () => {
		expect(hasRecordedConsent({ consentGranted: true })).toBe(true);
	});

	test("контакт есть в CRM, но согласие не отмечено — этого недостаточно", () => {
		expect(hasRecordedConsent({ name: "Иван", phone: "+79991234567" })).toBe(
			false,
		);
		expect(hasRecordedConsent({ consentGranted: false })).toBe(false);
	});

	test("клиент не распознан", () => {
		expect(hasRecordedConsent(null)).toBe(false);
		expect(hasRecordedConsent(undefined)).toBe(false);
	});
});

describe("needsKnownContact", () => {
	test("перед заявками ищем клиента заранее", () => {
		expect(needsKnownContact({ step: "entry" }, "sc_consult")).toBe(true);
		expect(needsKnownContact({ step: "entry" }, "sc_free_group")).toBe(true);
		expect(needsKnownContact({ step: "entry" }, "sc_paid_group")).toBe(true);
		expect(needsKnownContact({ step: "done" }, "sc_consult")).toBe(true);
	});

	test("открытые материалы не требуют похода в CRM", () => {
		expect(needsKnownContact({ step: "entry" }, "sc_guide")).toBe(false);
		expect(needsKnownContact({ step: "entry" }, "sc_book")).toBe(false);
	});

	test("подтверждение заявки и кнопка согласия используют CRM-подстановку", () => {
		expect(
			needsKnownContact({ step: "confirm", flow: "consult" }, "sc_confirm"),
		).toBe(true);
		expect(
			needsKnownContact({ step: "consent", flow: "consult" }, "consent_agree"),
		).toBe(true);
	});

	test("на остальных действиях в CRM не ходим", () => {
		expect(needsKnownContact(undefined, "consent_agree")).toBe(false);
		expect(
			needsKnownContact(
				{ step: "consent", flow: "consult" },
				"consent_decline",
			),
		).toBe(false);
		expect(needsKnownContact({ step: "subscribe" }, "sc_sub_yes")).toBe(false);
	});
});

describe("согласие уже отмечено в CRM — экран согласия не показываем", () => {
	test("консультация начинается с явного подтверждения даже при полных данных", () => {
		const known = {
			name: "Иван",
			phone: "+79991234567",
			email: "ivan@example.com",
			consentGranted: true,
			consentAt: CONSENT_AT,
		};
		const start = startTargetFlow("consult", t, known);
		expect(start.state.step).toBe("confirm");
		expect(start.lead).toBeUndefined();
		expect(start.track).toEqual(["consult_click", "consent"]);

		const out = applyScenarioAction(start.state, "sc_confirm", t, null, known);
		expect(out?.state.step).toBe("subscribe");
		expect(out?.lead).toEqual({
			flow: "consult",
			phone: "+79991234567",
			email: "ivan@example.com",
			name: "Иван",
			consentAt: CONSENT_AT,
		});
	});

	test("известно только имя — после подтверждения сразу вопрос о телефоне", () => {
		const known = { name: "Мария", consentGranted: true };
		const start = startTargetFlow("consult", t, known);
		const out = applyScenarioAction(start.state, "sc_confirm", t, null, known);
		expect(out?.state.step).toBe("phone");
		expect(out?.state.name).toBe("Мария");
		expect(out?.state.consentAt).toBeUndefined();
	});

	test("в карточке только отметка о согласии — после подтверждения спрашиваем имя", () => {
		const known = { consentGranted: true, consentAt: CONSENT_AT };
		const start = startTargetFlow("consult", t, known);
		const out = applyScenarioAction(start.state, "sc_confirm", t, null, known);
		expect(out?.state.step).toBe("name");
		expect(out?.state.consentAt).toBe(CONSENT_AT);
	});

	test("кнопка заявки в главном меню тоже пропускает экран согласия", () => {
		const out = applyScenarioAction({ step: "entry" }, "sc_consult", t, null, {
			consentGranted: true,
		});
		expect(out?.state.step).toBe("confirm");
		expect(out?.state.flow).toBe("consult");
	});

	test("открытый гайд выдаётся сразу и не использует анкетные данные CRM", () => {
		const out = applyScenarioAction({ step: "entry" }, "sc_guide", t, null, {
			name: "Иван",
			consentGranted: true,
			consentAt: CONSENT_AT,
		});
		expect(out?.state.step).toBe("subscribe");
		expect(out?.state.flow).toBe("guide");
		expect(out?.state.name).toBeUndefined();
		expect(out?.lead).toBeUndefined();
		expect(out?.track).toEqual(["guide_click"]);
	});

	test("кодовое слово кампании — приветствие и сразу вопрос про email", () => {
		const out = startGuideCampaign(campaign, t, {
			consentGranted: true,
			consentAt: CONSENT_AT,
		});
		expect(out.state).toMatchObject({
			step: "email",
			flow: "guide",
			campaignId: "campaign-1",
			consentAt: CONSENT_AT,
		});
		expect(out.messages.map((m) => m.text)).toEqual([
			"Здравствуйте!",
			campaign.emailQuestion,
		]);
		expect(out.track).toEqual(["guide_click", "consent"]);
	});
});

describe("согласие в CRM не отмечено", () => {
	const known = { name: "Иван", phone: "+79991234567" };

	test("заявка по-прежнему начинается с экрана согласия", () => {
		const out = startTargetFlow("consult", t, known);
		expect(out.state.step).toBe("consent");
		expect(out.lead).toBeUndefined();
		expect(out.track).toEqual(["consult_click"]);
	});

	test("открытый гайд не требует согласия на ПДн", () => {
		const out = applyScenarioAction(
			startScenario(t, { consentGranted: true }).state,
			"sc_guide",
			t,
			null,
			known,
		);
		expect(out?.state.step).toBe("subscribe");
		expect(out?.track).toEqual(["guide_click"]);
	});

	test("кодовое слово кампании требует согласия, потому что собирает email", () => {
		const out = startGuideCampaign(campaign, t, known);
		expect(out.state.step).toBe("consent");
		expect(out.messages).toHaveLength(2);
	});
});
