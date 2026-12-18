import { beforeEach, describe, expect, mock, test } from "bun:test";
import { dbQueryMocks } from "../../tests/db-queries-mock";

interface SettingsRow {
	counterId: string | null;
	oauthToken: string | null;
	goalId: string | null;
	bitrixClientIdField: string | null;
}

let settings: SettingsRow | null = {
	counterId: "12345",
	oauthToken: "test-token",
	goalId: "free_consultation_booked",
	bitrixClientIdField: null,
};
const getYandexMetrikaSettings = mock(async () => settings);
const saveYandexMetrikaMessengerVisitor = mock(
	async (
		_messenger: string,
		_userId: string,
		_visitor: Record<string, unknown>,
		_visitedAt: Date,
	) => {},
);
mock.module("@psi-opora/db/queries", () => ({
	...dbQueryMocks,
	getYandexMetrikaSettings,
	saveYandexMetrikaMessengerVisitor,
}));

const warn = mock(() => {});
const error = mock(() => {});
const info = mock(() => {});
mock.module("@psi-opora/config", () => ({
	logger: { warn, error, info },
}));

const {
	rememberYandexMetrikaVisitor,
	sendConsultationGoalToYandexMetrika,
	sendYandexMetrikaGoal,
} = await import("./yandex-metrika");

describe("sendConsultationGoalToYandexMetrika", () => {
	beforeEach(() => {
		settings = {
			counterId: "12345",
			oauthToken: "test-token",
			goalId: "free_consultation_booked",
			bitrixClientIdField: null,
		};
		getYandexMetrikaSettings.mockClear();
		warn.mockClear();
		error.mockClear();
		info.mockClear();
	});

	test("отправляет CSV ClientId/Target/DateTime с OAuth-токеном на upload-эндпоинт", async () => {
		let capturedUrl: string | undefined;
		let capturedInit: RequestInit | undefined;
		const fetchMock = mock(async (url: string, init: RequestInit) => {
			capturedUrl = url;
			capturedInit = init;
			return new Response("{}", { status: 200 });
		});
		globalThis.fetch = fetchMock as unknown as typeof fetch;

		const ok = await sendConsultationGoalToYandexMetrika({
			clientId: "163972457524306386",
			dealId: 42,
			occurredAt: new Date("2026-01-01T00:00:00Z"),
		});

		expect(ok).toBe(true);
		expect(capturedUrl).toBe(
			"https://api-metrika.yandex.net/management/v1/counter/12345/offline_conversions/upload?client_id_type=CLIENT_ID",
		);
		expect(capturedInit?.method).toBe("POST");
		const headers = capturedInit?.headers as Record<string, string>;
		expect(headers.Authorization).toBe("OAuth test-token");

		const form = capturedInit?.body as FormData;
		const file = form.get("file") as File;
		expect(await file.text()).toBe(
			"ClientId,Target,DateTime\n163972457524306386,free_consultation_booked,1767225600\n",
		);
	});

	test("без настроек в БД — не отправляет запрос и логирует warn", async () => {
		settings = null;
		const fetchMock = mock(async () => new Response("{}", { status: 200 }));
		globalThis.fetch = fetchMock as unknown as typeof fetch;

		const ok = await sendConsultationGoalToYandexMetrika({ clientId: "123" });

		expect(ok).toBe(false);
		expect(fetchMock).not.toHaveBeenCalled();
		expect(warn).toHaveBeenCalledTimes(1);
	});

	test("без ClientID и без yclid — не отправляет запрос", async () => {
		const fetchMock = mock(async () => new Response("{}", { status: 200 }));
		globalThis.fetch = fetchMock as unknown as typeof fetch;

		const ok = await sendConsultationGoalToYandexMetrika({ clientId: "" });

		expect(ok).toBe(false);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	test("без ClientID, но с yclid — отправляет CSV Yclid/Target/DateTime без client_id_type", async () => {
		let capturedUrl: RequestInfo | URL | undefined;
		let capturedInit: RequestInit | undefined;
		const fetchMock = mock(
			async (url: RequestInfo | URL, init?: RequestInit) => {
				capturedUrl = url;
				capturedInit = init;
				return new Response("{}", { status: 200 });
			},
		);
		globalThis.fetch = fetchMock;

		const ok = await sendConsultationGoalToYandexMetrika({
			yclid: "1234567890123456",
			dealId: 42,
			occurredAt: new Date("2026-01-01T00:00:00Z"),
		});

		expect(ok).toBe(true);
		expect(capturedUrl).toBe(
			"https://api-metrika.yandex.net/management/v1/counter/12345/offline_conversions/upload",
		);
		const form = capturedInit?.body as FormData;
		const file = form.get("file") as File;
		expect(await file.text()).toBe(
			"Yclid,Target,DateTime\n1234567890123456,free_consultation_booked,1767225600\n",
		);
	});

	test("HTTP-ошибка Метрики — возвращает false и логирует error", async () => {
		const fetchMock = mock(
			async () => new Response("bad request", { status: 400 }),
		);
		globalThis.fetch = fetchMock as unknown as typeof fetch;

		const ok = await sendConsultationGoalToYandexMetrika({ clientId: "123" });

		expect(ok).toBe(false);
		expect(error).toHaveBeenCalledTimes(1);
	});

	test("sendYandexMetrikaGoal с target отправляет свою цель вместо цели из настроек", async () => {
		let capturedInit: RequestInit | undefined;
		globalThis.fetch = mock(async (_url: string, init: RequestInit) => {
			capturedInit = init;
			return new Response("{}", { status: 200 });
		}) as unknown as typeof fetch;

		const ok = await sendYandexMetrikaGoal({
			target: "consultation_paid",
			clientId: "163972457524306386",
			occurredAt: new Date("2026-01-01T00:00:00Z"),
		});

		expect(ok).toBe(true);
		const form = capturedInit?.body as FormData;
		const file = form.get("file") as File;
		expect(await file.text()).toBe(
			"ClientId,Target,DateTime\n163972457524306386,consultation_paid,1767225600\n",
		);
	});

	test.each([null, "", "  "])(
		"пустая цель в настройках (%p) — конверсия при создании сделки выключена",
		async (goalId) => {
			if (settings) settings.goalId = goalId;
			const fetchMock = mock(async () => new Response("{}", { status: 200 }));
			globalThis.fetch = fetchMock as unknown as typeof fetch;

			const ok = await sendConsultationGoalToYandexMetrika({
				clientId: "163972457524306386",
				dealId: 77,
			});

			expect(ok).toBe(false);
			expect(fetchMock).not.toHaveBeenCalled();
			expect(info).toHaveBeenCalledWith("yandex_metrika.goal_disabled", {
				dealId: 77,
			});
		},
	);

	test("цель по стадии отправляется, даже если цель при создании выключена", async () => {
		if (settings) settings.goalId = null;
		const fetchMock = mock(async () => new Response("{}", { status: 200 }));
		globalThis.fetch = fetchMock as unknown as typeof fetch;

		const ok = await sendYandexMetrikaGoal({
			target: "free_consultation_booked",
			clientId: "163972457524306386",
		});

		expect(ok).toBe(true);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});
});

describe("rememberYandexMetrikaVisitor", () => {
	const visitedAt = new Date("2026-10-20T12:00:00Z");
	beforeEach(() => {
		saveYandexMetrikaMessengerVisitor.mockReset();
		error.mockClear();
	});

	test("сохраняет ClientID/yclid за пользователем мессенджера", async () => {
		await rememberYandexMetrikaVisitor(
			"max",
			16546690,
			{ clientId: "1791709873319518138", yclid: "529547171272327167" },
			visitedAt,
		);

		expect(saveYandexMetrikaMessengerVisitor).toHaveBeenCalledWith(
			"max",
			"16546690",
			{ clientId: "1791709873319518138", yclid: "529547171272327167" },
			visitedAt,
		);
	});

	test("без ClientID и yclid или без пользователя ничего не пишет", async () => {
		await rememberYandexMetrikaVisitor("telegram", 1, {}, visitedAt);
		await rememberYandexMetrikaVisitor(
			"telegram",
			undefined,
			{ clientId: "1791709873319518138" },
			visitedAt,
		);

		expect(saveYandexMetrikaMessengerVisitor).not.toHaveBeenCalled();
	});

	test("ошибка БД не пробрасывается в /start", async () => {
		saveYandexMetrikaMessengerVisitor.mockRejectedValueOnce(
			new Error("db down"),
		);

		await rememberYandexMetrikaVisitor(
			"telegram",
			1,
			{ yclid: "529547171272327167" },
			visitedAt,
		);

		expect(error).toHaveBeenCalledTimes(1);
	});
});
