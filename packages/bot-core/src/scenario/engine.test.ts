import { describe, expect, test } from "bun:test";
import {
	applyScenarioAction,
	applyScenarioText,
	describeLead,
	type GuideCampaignContext,
	type ScenarioOutput,
	startGuideCampaign,
	startScenario,
	startTargetFlow,
} from "./engine";
import { DEFAULT_SCENARIO_TEXTS as t } from "./texts";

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

function actions(message: ScenarioOutput | null | undefined) {
	return message?.messages
		.flatMap((m) => m.buttons ?? [])
		.flat()
		.map((b) => b.action);
}

async function text(
	out: ScenarioOutput,
	value: string,
): Promise<ScenarioOutput> {
	const next = await applyScenarioText(out.state, value, t);
	if (!next) throw new Error(`текст не обработан: ${value}`);
	return next;
}

function action(
	out: ScenarioOutput,
	value: Parameters<typeof applyScenarioAction>[1],
	knownContact?: Parameters<typeof applyScenarioAction>[4],
): ScenarioOutput {
	const next = applyScenarioAction(out.state, value, t, null, knownContact);
	if (!next) throw new Error(`кнопка не обработана: ${value}`);
	return next;
}

describe("старт и главное меню", () => {
	test("новый пользователь без метки сначала видит согласие на ПДн", () => {
		const out = startScenario(t);
		expect(out.state.step).toBe("consent");
		expect(out.track).toEqual(["start"]);
		expect(out.messages[0]?.text).toBe(t.consent_text);
		expect(actions(out)).toContain("consent_agree");
	});

	test("после согласия показываются четыре целевые ветки", () => {
		const start = startScenario(t);
		const out = action(start, "consent_agree");
		expect(out.state.step).toBe("entry");
		expect(out.messages.at(-1)?.text).toBe(t.welcome);
		expect(actions(out)).toEqual([
			"sc_consult",
			"sc_free_group",
			"sc_paid_group",
			"sc_guide",
		]);
		expect(out.consentEvents?.[0]).toMatchObject({
			type: "pdn",
			action: "granted",
		});
	});

	test("известный клиент с согласием сразу получает меню", () => {
		const out = startScenario(t, {
			name: "Иван",
			consentGranted: true,
			consentAt: "2026-10-17T10:00:00Z",
		});
		expect(out.state.step).toBe("entry");
		expect(out.track).toEqual(["start", "consent"]);
		expect(out.messages[0]?.text).toBe(t.welcome);
	});
});

describe("ветка «Бесплатная консультация»", () => {
	test("deep-link: приветствие → согласие → подтверждение ветки", () => {
		const start = startTargetFlow("consult", t, null, { deeplink: true });
		expect(start.state).toMatchObject({ step: "consent", flow: "consult" });
		expect(start.messages.map((m) => m.text)).toEqual([
			"Здравствуйте! Вас приветствует чат-бот психолога Андрея Клюева. Вы перешли по ссылке, чтобы записаться на бесплатную консультацию. После получения вашей заявки вы сможете продолжить общение здесь же, с Евгенией — помощницей Андрея Клюева.",
			t.consent_text,
		]);

		const consent = action(start, "consent_agree");
		expect(consent.state.step).toBe("confirm");
		expect(consent.messages.at(-1)?.text).toBe(t.consult_intro);
		expect(actions(consent)).toContain("sc_confirm");
	});

	test("полный путь собирает только недостающие данные и завершается вопросом о рекламе", async () => {
		let out = startTargetFlow("consult", t, {
			consentGranted: true,
			consentAt: "2026-10-17T10:00:00Z",
		});
		expect(out.state.step).toBe("confirm");
		out = action(out, "sc_confirm");
		expect(out.state.step).toBe("name");
		out = await text(out, "Анна");
		expect(out.state.step).toBe("phone");
		out = await text(out, "+7 999 123-45-67");
		expect(out.state.step).toBe("email");
		out = await text(out, "anna@example.com");

		expect(out.state.step).toBe("subscribe");
		expect(out.lead).toEqual({
			flow: "consult",
			phone: "+7 999 123-45-67",
			email: "anna@example.com",
			name: "Анна",
			consentAt: "2026-10-17T10:00:00Z",
		});
		expect(out.messages.map((m) => m.text)).toEqual([
			t.consult_success,
			t.book_fragment_after_application,
			t.subscribe_question,
		]);

		const ads = action(out, "sc_sub_yes");
		expect(ads.state.step).toBe("done");
		expect(ads.subscribeChoice).toBe("yes");
		expect(ads.track).toEqual(["marketing_consent", "subscribe"]);
		expect(ads.consentEvents?.[0]).toMatchObject({
			type: "ads",
			action: "granted",
		});
	});

	test("полностью известный клиент всё равно явно подтверждает заявку, анкеты нет", () => {
		const known = {
			name: "Иван",
			phone: "+79991234567",
			email: "ivan@example.com",
			consentGranted: true,
			consentAt: "2026-10-17T10:00:00Z",
		};
		const start = startTargetFlow("consult", t, known);
		expect(start.state.step).toBe("confirm");
		const out = action(start, "sc_confirm", known);
		expect(out.state.step).toBe("subscribe");
		expect(out.lead).toMatchObject({
			flow: "consult",
			name: "Иван",
			phone: "+79991234567",
			email: "ivan@example.com",
		});
	});

	test("техническое имя «Клиент» не считается известным именем", () => {
		const start = startTargetFlow("consult", t, {
			name: "Клиент",
			phone: "+79991234567",
			email: "ivan@example.com",
			consentGranted: true,
		});
		const out = action(start, "sc_confirm", {
			name: "Клиент",
			phone: "+79991234567",
			email: "ivan@example.com",
			consentGranted: true,
		});
		expect(out.state.step).toBe("name");
	});

	test("кнопки «без телефона» и «без email» не блокируют заявку", async () => {
		let out = startTargetFlow("consult", t, {
			consentGranted: true,
			consentAt: "2026-10-17T10:00:00Z",
		});
		out = action(out, "sc_confirm");
		out = await text(out, "Анна");
		out = action(out, "sc_skip_phone");
		expect(out.state.step).toBe("email");
		out = action(out, "sc_skip_email");
		expect(out.state.step).toBe("subscribe");
		expect(out.lead).toMatchObject({
			flow: "consult",
			name: "Анна",
			phone: "",
		});
		expect(out.lead?.email).toBeUndefined();
	});

	test("телефон проверяется не более двух раз: после второй ошибки сценарий идёт дальше", async () => {
		let out = startTargetFlow("consult", t, {
			name: "Анна",
			consentGranted: true,
			consentAt: "2026-10-17T10:00:00Z",
		});
		out = action(out, "sc_confirm");
		expect(out.state.step).toBe("phone");
		out = await text(out, "абв");
		expect(out.state.step).toBe("phone");
		expect(out.state.phoneAttempts).toBe(1);
		out = await text(out, "всё ещё не телефон");
		expect(out.state.step).toBe("email");
		expect(out.state.phone).toBe("всё ещё не телефон");
	});

	test("отказ от согласия не создаёт заявку и предлагает только открытые материалы", () => {
		const start = startTargetFlow("consult", t);
		const out = action(start, "consent_decline");
		expect(out.state.step).toBe("done");
		expect(out.lead).toBeUndefined();
		expect(out.dropReason).toEqual({ step: "consent", reason: "declined" });
		expect(out.consentEvents?.[0]).toMatchObject({
			type: "pdn",
			action: "declined",
		});
		const urls = out.messages
			.flatMap((m) => m.buttons ?? [])
			.flat()
			.map((b) => b.url);
		expect(urls).toEqual([t.guide_url, t.book_url]);
	});
});

describe("ветки групп", () => {
	test("бесплатная группа: заявка и ссылки на сообщества после недостающих данных", async () => {
		let out = startTargetFlow("free_group", t, {
			consentGranted: true,
			consentAt: "2026-10-17T10:00:00Z",
		});
		expect(out.state.step).toBe("confirm");
		expect(out.messages.at(-1)?.text).toBe(t.free_group_intro);
		out = action(out, "sc_confirm");
		out = await text(out, "Мария");
		out = await text(out, "89991234567");
		out = action(out, "sc_skip_email");

		expect(out.state.step).toBe("subscribe");
		expect(out.lead).toMatchObject({
			flow: "free_group",
			name: "Мария",
			phone: "89991234567",
		});
		expect(out.messages[0]?.text).toBe(t.free_group_success);
		const urls = out.messages[0]?.buttons?.flat().map((b) => b.url);
		expect(urls).toEqual([t.free_group_max_url, t.free_group_vk_url]);
	});

	test("платная группа: после подтверждения заявка уходит без обязательной анкеты", () => {
		const start = startTargetFlow("paid_group", t, {
			consentGranted: true,
			consentAt: "2026-10-17T10:00:00Z",
		});
		expect(start.state.step).toBe("confirm");
		const token = start.messages
			.flatMap((m) => m.buttons?.flat() ?? [])
			.find((btn) => btn.action === "sc_confirm")?.confirmToken;
		expect(applyScenarioAction(start.state, "sc_confirm", t)).toBeNull();
		expect(
			applyScenarioAction(start.state, "sc_confirm", t, null, null, "stale"),
		).toBeNull();
		const out = applyScenarioAction(
			start.state,
			"sc_confirm",
			t,
			null,
			null,
			token,
		);
		expect(out?.state.step).toBe("subscribe");
		if (!out) throw new Error("confirmation rejected");
		expect(out.lead).toEqual({
			flow: "paid_group",
			phone: "",
			email: undefined,
			name: undefined,
			consentAt: "2026-10-17T10:00:00Z",
		});
		expect(out.messages.map((m) => m.text)).toEqual([
			t.paid_group_success,
			t.book_fragment_after_application,
			t.subscribe_question,
		]);
	});
});

describe("открытые материалы", () => {
	test("гайд месяца выдаётся сразу, без ПДн, анкеты и сделки", () => {
		const out = startTargetFlow("guide", t, null, { deeplink: true });
		expect(out.state).toMatchObject({ step: "subscribe", flow: "guide" });
		expect(out.lead).toBeUndefined();
		expect(out.contact).toBeUndefined();
		expect(out.track).toEqual(["start", "guide_click"]);
		expect(out.messages.map((m) => m.text)).toEqual([
			t.guide_text,
			t.guide_followup,
			t.subscribe_question,
		]);
		expect(out.messages[0]).toMatchObject({
			guide: true,
			guideChatOnly: true,
		});
		expect(out.messages[0]?.buttons?.flat().map((b) => b.url)).toContain(
			t.guide_url,
		);
	});

	test("книга выдаётся сразу и предлагает маршруты обратно в заявки", () => {
		const out = startTargetFlow("book", t);
		expect(out.state).toMatchObject({ step: "subscribe", flow: "book" });
		expect(out.track).toEqual(["book_click"]);
		expect(out.messages[0]?.buttons?.flat().map((b) => b.url)).toContain(
			t.book_url,
		);
		expect(actions(out)).toEqual(
			expect.arrayContaining(["sc_consult", "sc_free_group", "sc_main_menu"]),
		);
	});

	test("из follow-up открытого материала можно перейти в консультацию", () => {
		const material = startTargetFlow("guide", t);
		const out = action(material, "sc_consult");
		expect(out.state).toMatchObject({ step: "consent", flow: "consult" });
		expect(out.track).toEqual(["consult_click"]);
	});

	test("отказ от рекламных сообщений — отдельное событие согласия", () => {
		const material = startTargetFlow("guide", t);
		const out = action(material, "sc_sub_no");
		expect(out.state.step).toBe("done");
		expect(out.subscribeChoice).toBe("no");
		expect(out.track).toEqual(["marketing_consent"]);
		expect(out.consentEvents?.[0]).toMatchObject({
			type: "ads",
			action: "declined",
		});
	});
});

describe("legacy-кампания по кодовому слову", () => {
	test("согласие → email → выдача гайда кампании и заявка без телефона", async () => {
		const start = startGuideCampaign(campaign, t);
		expect(start.state).toMatchObject({
			step: "consent",
			flow: "guide",
			campaignId: campaign.id,
		});
		const consent = applyScenarioAction(
			start.state,
			"consent_agree",
			t,
			campaign,
		);
		expect(consent?.state.step).toBe("email");
		expect(consent?.messages.at(-1)?.text).toBe(campaign.emailQuestion);

		const out = await applyScenarioText(
			consent?.state as ScenarioOutput["state"],
			"parent@example.com",
			t,
			campaign,
		);
		expect(out?.state.step).toBe("subscribe");
		expect(out?.lead).toMatchObject({
			flow: "guide",
			email: "parent@example.com",
			phone: "",
			campaignId: campaign.id,
		});
		expect(out?.messages[0]).toMatchObject({
			text: campaign.deliveryMessage,
			guide: true,
			guideId: campaign.guideId,
		});
	});

	test("кампания не выдаёт материал после трёх некорректных email", async () => {
		const start = startGuideCampaign(campaign, t, { consentGranted: true });
		let state = start.state;
		for (const value of ["не email", "снова нет", "и это нет"]) {
			const out = await applyScenarioText(state, value, t, campaign);
			if (!out) throw new Error("email не обработан");
			state = out.state;
			if (out.state.step === "done") {
				expect(out.lead).toBeUndefined();
				expect(out.dropReason).toEqual({
					step: "email",
					reason: "email_invalid",
				});
				return;
			}
		}
		throw new Error("кампания не завершилась после третьего неверного email");
	});
});

describe("устойчивость и отзыв согласия", () => {
	test("неожиданная кнопка и свободный вопрос не двигают сценарий", async () => {
		const start = startTargetFlow("consult", t, { consentGranted: true });
		expect(applyScenarioAction(start.state, "sc_sub_yes", t)).toBeNull();
		const confirm = action(start, "sc_confirm");
		expect(
			await applyScenarioText(confirm.state, "Сколько стоит консультация", t),
		).toBeNull();
		expect(
			await applyScenarioText(confirm.state, "А какая цена?", t),
		).toBeNull();
	});

	test("главное меню — явный переход и сброс ветки", () => {
		const material = startTargetFlow("guide", t);
		const out = action(material, "sc_main_menu");
		expect(out.state.step).toBe("entry");
		expect(out.messages[0]?.text).toBe(t.welcome);
	});

	test("отзыв согласия останавливает сценарий и пишет юридическое событие", async () => {
		const start = startTargetFlow("consult", t, { consentGranted: true });
		const out = await applyScenarioText(
			start.state,
			"Прошу отозвать согласие на обработку персональных данных",
			t,
		);
		expect(out?.state.step).toBe("done");
		expect(out?.state.consentRevoked).toBe(true);
		expect(out?.messages[0]?.text).toBe(t.consent_revoked);
		expect(out?.consentEvents?.[0]).toMatchObject({
			type: "pdn",
			action: "revoked",
		});
	});
});

describe("describeLead", () => {
	test("новые ветки получают человекочитаемый комментарий", () => {
		expect(describeLead({ flow: "consult", phone: "+7" }, t)).toContain(
			t.btn_consult,
		);
		expect(describeLead({ flow: "free_group", phone: "+7" }, t)).toContain(
			t.btn_free_group,
		);
		expect(describeLead({ flow: "paid_group", phone: "+7" }, t)).toContain(
			t.btn_paid_group,
		);
	});

	test("legacy-гайд сохраняет категорию и тему в комментарии", () => {
		const comment = describeLead(
			{ flow: "guide", phone: "+7", audience: "child", issue: "ocd" },
			t,
		);
		expect(comment).toContain(t.btn_child);
		expect(comment).toContain(t.btn_issue_ocd);
	});
});

test("дата согласия из сессии используется только при недоступной CRM", () => {
	const options = { consentAt: "2026-01-01T00:00:00Z" };
	expect(startTargetFlow("consult", t, null, options).state.consentAt).toBe(
		options.consentAt,
	);
	const refused = startTargetFlow(
		"consult",
		t,
		{ consentGranted: false, consentAt: options.consentAt },
		options,
	);
	expect(refused.state.step).toBe("consent");
	expect(refused.state.consentAt).toBeUndefined();
	expect(
		startTargetFlow("consult", t, { consentGranted: true }, options).state
			.consentAt,
	).toBeUndefined();
});
