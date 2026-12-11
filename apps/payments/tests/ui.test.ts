import { beforeAll, expect, mock, test } from "bun:test";

const now = new Date("2026-11-10T09:00:00Z");

const payment = {
	id: "pay-1",
	source: "tbank_account",
	externalId: "op-1",
	amountKopecks: 150_000,
	status: "paid",
	paidAt: now,
	payerName: "Иванов И.И.",
	payerInn: null,
	purpose: "Оплата по сделке 10",
	matchStatus: "unmatched",
	contactId: null,
	dealId: null,
	purchaseId: null,
	bitrixSyncedAt: null,
	raw: null,
	createdAt: now,
};

const purchase = {
	id: "pur-1",
	contactId: "123",
	dealId: "10",
	productId: "pack5",
	title: "Пакет 5 сессий",
	kind: "package",
	amountKopecks: 1_000_000,
	sessionsTotal: 5,
	sessionsUsed: 1,
	status: "pending",
	paidAt: null,
	expiresAt: null,
	createdAt: now,
	updatedAt: now,
};

const assignPayment = mock(async () => null);
const upsertPaymentProduct = mock(async (_product: unknown) => undefined);
const env = {
	PAYMENTS_ADMIN_TOKEN: "tok",
	PAYMENTS_PUBLIC_URL: undefined as string | undefined,
	BITRIX_MEMBER_ID: undefined,
};

mock.module("@psi-opora/config", () => ({ env }));
mock.module("@psi-opora/bitrix-client", () => ({
	resolveBitrixApi: () => ({
		call: async (_method: string, params: { filter?: { ID?: string[] } }) =>
			params.filter?.ID?.includes("456") ? [{ ID: "456", NAME: "Анна" }] : [],
	}),
}));
mock.module("@psi-opora/db/queries", () => ({
	getPaymentStats: async () => ({
		paidTotalKopecks: 5_000_000,
		paidLast30DaysKopecks: 1_000_000,
		unmatchedCount: 2,
		unmatchedKopecks: 300_000,
		pendingPurchases: 1,
	}),
	listPayments: async () => [payment],
	getContactPaymentTotals: async () => ({
		totalKopecks: 150_000,
		paymentsCount: 1,
		lastPaidAt: now,
	}),
	listPurchasesByContact: async () => [purchase],
	listPaymentProducts: async () => [
		{
			id: "pack5",
			kind: "package",
			name: "Пакет 5 сессий",
			priceKopecks: 1_000_000,
			sessionsCount: 5,
			validDays: null,
			active: true,
			createdAt: now,
		},
	],
	getPaymentById: async () => payment,
	assignPayment,
	ignorePayment: async () => null,
	getPaymentProduct: async () => null,
	getPurchase: async () => null,
	createPurchase: async () => null,
	getPaymentSettings: async () => null,
	upsertPaymentSettings: async () => undefined,
	upsertPaymentProduct,
	// process-payment.ts
	getContactPaymentTotalsUnused: async () => null,
	markPaymentBitrixSynced: async () => undefined,
	setPurchaseStatus: async () => undefined,
	sumPaidKopecksByPurchase: async () => 0,
}));

let ui: { request: (path: string, init?: RequestInit) => Promise<Response> };
beforeAll(async () => {
	// Как в server.ts: экраны смонтированы под /ui.
	const { Hono } = await import("hono");
	const app = new Hono();
	app.route("/ui", (await import("../src/ui")).ui);
	ui = app;
});

const authed = { headers: { cookie: "payments_session=tok" } };

test("без сессии экраны уводят на вход", async () => {
	const res = await ui.request("/ui");
	expect(res.status).toBe(302);
	expect(res.headers.get("location")).toBe("/ui/login");
});

test("вход: неверный токен отклонён, верный выдаёт httpOnly-cookie", async () => {
	const form = (token: string) => ({
		method: "POST",
		headers: { "content-type": "application/x-www-form-urlencoded" },
		body: `token=${token}`,
	});
	const bad = await ui.request("/ui/login", form("nope"));
	expect(bad.headers.get("location")).toBe("/ui/login?error=1");
	expect(bad.headers.get("set-cookie")).toBeNull();

	const okForm = form("tok");
	const ok = await ui.request("http://payments/ui/login", {
		...okForm,
		headers: { ...okForm.headers, "x-forwarded-proto": "http" },
	});
	expect(ok.headers.get("location")).toBe("/ui");
	const cookie = ok.headers.get("set-cookie") ?? "";
	expect(cookie).toContain("payments_session=tok");
	expect(cookie).toContain("HttpOnly");
	expect(cookie).toContain("SameSite=Strict");
	expect(cookie).toContain("Secure");

	env.PAYMENTS_PUBLIC_URL = "http://localhost:3030";
	try {
		const local = await ui.request("/ui/login", {
			...okForm,
			headers: { ...okForm.headers, "x-forwarded-proto": "https" },
		});
		expect(local.headers.get("set-cookie")).toContain("payments_session=tok");
		expect(local.headers.get("set-cookie")).not.toContain("Secure");
	} finally {
		env.PAYMENTS_PUBLIC_URL = undefined;
	}
});

test("поиск клиента по ID сохраняет ссылку даже без имени в Bitrix24", async () => {
	for (const [id, name] of [
		["123", "Контакт 123"],
		["456", "Анна"],
	]) {
		const res = await ui.request(`/ui/clients?q=${id}`, authed);
		expect(res.status).toBe(200);
		expect(await res.text()).toContain(`href="/ui/clients/${id}">${name}</a>`);
	}
});

test("форма каталога записывает пустые и целые поля и отклоняет ошибки", async () => {
	const submit = (fields: Record<string, string>) =>
		ui.request("/ui/products", {
			method: "POST",
			headers: {
				...authed.headers,
				"content-type": "application/x-www-form-urlencoded",
			},
			body: new URLSearchParams({
				id: "pack5",
				name: "Пакет",
				kind: "package",
				price: "0,01",
				sessionsCount: "",
				validDays: "30",
				...fields,
			}),
		});
	for (const fields of [
		{ kind: "unknown" },
		{ sessionsCount: "1.5" },
		{ validDays: "0" },
		{ validDays: "2147483648" },
	]) {
		expect((await submit(fields)).status).toBe(400);
	}
	expect(upsertPaymentProduct).not.toHaveBeenCalled();
	expect((await submit({})).status).toBe(302);
	expect(upsertPaymentProduct).toHaveBeenCalledWith({
		id: "pack5",
		kind: "package",
		name: "Пакет",
		priceKopecks: 1,
		sessionsCount: null,
		validDays: 30,
		active: false,
	});
});

test("сводка показывает цифры и предупреждение о неразобранных", async () => {
	const res = await ui.request("/ui", authed);
	expect(res.status).toBe(200);
	const html = await res.text();
	expect(html).toContain("Сводка");
	expect(html).toContain("Не разобрано оплат: 2");
	expect(html).toContain("Иванов И.И.");
});

test("карточка клиента: итог, покупки и форма новой покупки", async () => {
	const res = await ui.request("/ui/clients/123", authed);
	expect(res.status).toBe(200);
	const html = await res.text();
	expect(html).toContain("Всего оплачено (Т-Банк)");
	expect(html).toContain("Пакет 5 сессий");
	expect(html).toContain("Ссылка на оплату");
	expect(html).toContain("1 из 5");
});

test("некорректный ID контакта в карточке — 404", async () => {
	const res = await ui.request("/ui/clients/abc", authed);
	expect(res.status).toBe(404);
});

test("привязка оплаты: нечисловой ID контакта — 400 и без записи", async () => {
	const res = await ui.request("/ui/payments/pay-1/assign", {
		method: "POST",
		headers: {
			cookie: "payments_session=tok",
			"content-type": "application/x-www-form-urlencoded",
		},
		body: "contactId=abc",
	});
	expect(res.status).toBe(400);
	expect(assignPayment).not.toHaveBeenCalled();
});
