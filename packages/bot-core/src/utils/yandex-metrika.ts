import { logger } from "@psi-opora/config";
import {
	getYandexMetrikaSettings,
	saveYandexMetrikaMessengerVisitor,
} from "@psi-opora/db/queries";

const UPLOAD_URL_BASE = "https://api-metrika.yandex.net/management/v1/counter";

export interface YandexMetrikaGoalParams {
	/**
	 * Идентификатор цели в Метрике (Target в CSV). Если не указан — берётся
	 * цель «Запись на консультацию» из настроек (/settings/metrika).
	 */
	target?: string;
	/** ClientID Яндекс.Метрики визита (см. utils/utm.ts extractYmClientId). */
	clientId?: string;
	/**
	 * Запасной идентификатор — id клика по объявлению Директа (см.
	 * utils/utm.ts extractYmClientId). Используется, только если ClientID не
	 * захватился: сайт мог не успеть его получить (блокировщик, отказ от
	 * cookie), а yclid при этом прямо подтверждает переход по рекламе.
	 */
	yclid?: string;
	/** ID сделки в Bitrix — только для логов, в саму конверсию не уходит. */
	dealId?: number;
	/** Момент создания сделки — по умолчанию текущее время. */
	occurredAt?: Date;
}

/**
 * ClientId и Yclid — взаимоисключающие колонки CSV: обе ссылаются на один и
 * тот же визит, но `client_id_type=CLIENT_ID` в URL относится только к
 * ClientId, а для Yclid этот параметр не указывается (см. проверку через
 * реальный вызов API — обе колонки принимаются методом upload).
 */
function buildConversionsCsv(
	idColumn: "ClientId" | "Yclid",
	idValue: string,
	target: string,
	unixTimestamp: number,
): string {
	return `${idColumn},Target,DateTime\n${idValue},${target},${unixTimestamp}\n`;
}

export type ConsultationGoalParams = Omit<YandexMetrikaGoalParams, "target">;

/**
 * Загружает в Яндекс.Метрику офлайн-конверсию по ClientID визита (по
 * умолчанию — «Запись на консультацию» сразу после создания сделки в
 * Bitrix; цели по стадиям воронки передают свой `target`) — это единственный
 * официальный способ Метрики принять конверсию, привязанную к ClientID
 * (https://yandex.ru/dev/metrika/ru/management/offline-conv), без ручного
 * экспорта из Bitrix и последующей загрузки. Данные появляются в отчётах
 * Метрики в течение ~2 часов после загрузки — это SLA самого метода upload,
 * а не задержка на нашей стороне.
 *
 * Счётчик/токен/цель настраиваются администратором в дашборде
 * (/settings/metrika, таблица yandex_metrika_settings), а не в .env — так
 * их можно поменять без деплоя. Если ничего не настроено, тихо пропускает
 * отправку (warn в лог) — сделка в Bitrix при этом создаётся как обычно.
 */
export async function sendYandexMetrikaGoal(
	params: YandexMetrikaGoalParams,
): Promise<boolean> {
	const settings = await getYandexMetrikaSettings();
	const counterId = settings?.counterId;
	const token = settings?.oauthToken;
	// Пустая цель в настройках — администратор выключил конверсию при создании
	// сделки (например, цель уже привязана к стадии воронки); цели по стадиям
	// передают свой target и от этого не зависят.
	const target = params.target || settings?.goalId?.trim();

	if (!counterId || !token) {
		logger.warn("yandex_metrika.not_configured", { dealId: params.dealId });
		return false;
	}
	if (!target) {
		logger.info("yandex_metrika.goal_disabled", { dealId: params.dealId });
		return false;
	}
	if (!params.clientId && !params.yclid) {
		logger.warn("yandex_metrika.no_client_id", { dealId: params.dealId });
		return false;
	}

	const unixTimestamp = Math.floor(
		(params.occurredAt ?? new Date()).getTime() / 1000,
	);
	// ClientID приоритетнее: он у Метрики точнее привязывается к визиту, чем
	// yclid (клик мог случиться в другой сессии/устройстве до захода на сайт).
	const csv = params.clientId
		? buildConversionsCsv("ClientId", params.clientId, target, unixTimestamp)
		: buildConversionsCsv(
				"Yclid",
				params.yclid as string,
				target,
				unixTimestamp,
			);
	const clientIdTypeQuery = params.clientId ? "?client_id_type=CLIENT_ID" : "";

	const form = new FormData();
	form.append("file", new Blob([csv], { type: "text/csv" }), "conversions.csv");

	try {
		const res = await fetch(
			`${UPLOAD_URL_BASE}/${counterId}/offline_conversions/upload${clientIdTypeQuery}`,
			{
				method: "POST",
				headers: { Authorization: `OAuth ${token}` },
				body: form,
			},
		);

		if (!res.ok) {
			const body = await res.text().catch(() => "");
			logger.error(
				"yandex_metrika.upload_failed",
				new Error(`HTTP ${res.status}`),
				{ dealId: params.dealId, status: res.status, body: body.slice(0, 500) },
			);
			return false;
		}

		logger.info("yandex_metrika.goal_sent", {
			dealId: params.dealId,
			target,
			clientId: params.clientId,
			yclid: params.clientId ? undefined : params.yclid,
		});
		return true;
	} catch (err) {
		logger.error("yandex_metrika.upload_error", err as Error, {
			dealId: params.dealId,
		});
		return false;
	}
}

/** Офлайн-конверсия «Запись на консультацию» — цель из настроек Метрики. */
export function sendConsultationGoalToYandexMetrika(
	params: ConsultationGoalParams,
): Promise<boolean> {
	return sendYandexMetrikaGoal(params);
}

/**
 * Запоминает ClientID/yclid из `/start` за пользователем мессенджера — не
 * только в сессии: сделку по этому клиенту может завести оператор, и тогда
 * цели по стадиям находят визит через IM-поле контакта (см.
 * packages/jobs/src/yandex-metrika-stage-goals.ts). Ошибка не мешает /start.
 */
export async function rememberYandexMetrikaVisitor(
	messenger: "telegram" | "max" | "vk",
	userId: string | number | undefined,
	visitor: { clientId?: string; yclid?: string },
	visitedAt: Date,
): Promise<void> {
	if (userId === undefined || (!visitor.clientId && !visitor.yclid)) return;
	try {
		await saveYandexMetrikaMessengerVisitor(
			messenger,
			String(userId),
			visitor,
			visitedAt,
		);
	} catch (err) {
		logger.error("yandex_metrika.visitor_save_failed", err as Error, {
			messenger,
			userId: String(userId),
		});
	}
}
