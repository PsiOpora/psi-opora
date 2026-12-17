import {
	boolean,
	jsonb,
	pgTable,
	primaryKey,
	text,
	timestamp,
	unique,
} from "drizzle-orm/pg-core";

/**
 * Данные рекламы, которые бот пишет в отдельные пользовательские поля сделки
 * (по последнему касанию с рекламой, см. packages/bot-core/src/utils/attribution).
 */
export const AD_DEAL_FIELD_KEYS = [
	"campaign",
	"adGroup",
	"ad",
	"searchQuery",
	"region",
	"clickPosition",
	"landingPage",
] as const;

export type AdDealFieldKey = (typeof AD_DEAL_FIELD_KEYS)[number];

/** Код пользовательского поля сделки Bitrix (UF_CRM_…) для каждого вида данных. */
export type AdDealFieldCodes = Partial<Record<AdDealFieldKey, string>>;

/**
 * Сводка визитов клиента на сайт до заявки (Logs API Метрики), которую крон
 * пишет в отдельные поля сделки — см. packages/jobs/src/metrika-visits.
 */
export const VISIT_DEAL_FIELD_KEYS = [
	"visitCount",
	"firstVisitAt",
	"firstSource",
	"city",
	"device",
	"pageViews",
	"timeOnSite",
	"goals",
] as const;

export type VisitDealFieldKey = (typeof VISIT_DEAL_FIELD_KEYS)[number];

export type VisitDealFieldCodes = Partial<Record<VisitDealFieldKey, string>>;

/**
 * Настройки офлайн-конверсии «Запись на консультацию» в Яндекс.Метрику —
 * вводятся администратором в дашборде (/settings/metrika), а не через
 * .env, чтобы это можно было настроить/поменять без деплоя. Singleton-строка
 * (id всегда "singleton"), как ad_credentials.
 */
export const yandexMetrikaSettings = pgTable("yandex_metrika_settings", {
	id: text("id").primaryKey().default("singleton"),
	counterId: text("counter_id"),
	oauthToken: text("oauth_token"),
	// Идентификатор цели (Target в CSV офлайн-конверсий) — цель типа
	// «JavaScript-событие» с условием «содержит», создаётся в Метрике заранее.
	goalId: text("goal_id").default("free_consultation_booked"),
	// Код пользовательского поля сделки в Bitrix (CRM → Настройки →
	// Пользовательские поля → Сделка) для ClientID — необязательно.
	bitrixClientIdField: text("bitrix_client_id_field"),
	// Коды полей сделки для кампании/группы/объявления/запроса/региона/позиции/
	// страницы — необязательно, незаполненные поля бот не пишет.
	bitrixAdDealFields: jsonb("bitrix_ad_deal_fields")
		.$type<AdDealFieldCodes>()
		.notNull()
		.default({}),
	// Коды полей сделки для сводки визитов на сайт — необязательно.
	bitrixVisitDealFields: jsonb("bitrix_visit_deal_fields")
		.$type<VisitDealFieldCodes>()
		.notNull()
		.default({}),
	updatedAt: timestamp("updated_at").defaultNow(),
});

/**
 * Цели Метрики, привязанные владельцем портала к стадии воронки Bitrix
 * (/settings/metrika). Когда сделка попадает в `stageId`, в Метрику уходит
 * офлайн-конверсия `goalId` по ClientID/yclid сделки (см.
 * packages/jobs/src/yandex-metrika-stage-goals.ts). Счётчик и OAuth-токен
 * общие — из yandex_metrika_settings.
 */
export const yandexMetrikaStageGoals = pgTable(
	"yandex_metrika_stage_goals",
	{
		id: text("id").primaryKey(),
		// Подпись для списка в дашборде.
		name: text("name").notNull(),
		// Идентификатор цели в Метрике (Target в CSV) — цель «JavaScript-событие».
		goalId: text("goal_id").notNull(),
		// CATEGORY_ID воронки Bitrix; хранится рядом со stageId для подписи и
		// защиты от сделки той же стадии из другой воронки.
		categoryId: text("category_id").notNull(),
		stageId: text("stage_id").notNull(),
		enabled: boolean("enabled").notNull().default(true),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		updatedAt: timestamp("updated_at").defaultNow().notNull(),
	},
	(table) => [
		unique("yandex_metrika_stage_goals_stage_goal_uq").on(
			table.stageId,
			table.goalId,
		),
	],
);

/**
 * Идентификаторы визита (ClientID Метрики, yclid), с которыми бот создал
 * сделку. Нужны для конверсий по смене стадии: к этому моменту сессии бота
 * уже нет, а сама сделка в Bitrix хранит ClientID только в необязательном
 * пользовательском поле.
 */
export const yandexMetrikaDealVisitors = pgTable(
	"yandex_metrika_deal_visitors",
	{
		dealId: text("deal_id").primaryKey(), // ID сделки в Bitrix24, как есть
		clientId: text("client_id"),
		yclid: text("yclid"),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		// Сводка визитов на сайт из Logs API записана в сделку (done) или
		// визитов по ClientID не нашлось (no_visits); pending_search_query —
		// сводка записана, ждём запрос Директа; null — ещё не обработана.
		visitsSummaryStatus: text("visits_summary_status", {
			enum: ["done", "no_visits", "pending_search_query"],
		}),
		visitsSummarizedAt: timestamp("visits_summarized_at"),
	},
);

/**
 * ClientID/yclid последнего визита, с которым пользователь мессенджера открыл
 * бота (`/start …_ym…_yc…`). Сделку часто создаёт не бот, а оператор или
 * Открытая линия (клиент бросил флоу записи), и тогда в
 * yandex_metrika_deal_visitors ничего нет — цели по стадиям находят визит
 * через IM-поле контакта сделки (packages/jobs/src/yandex-metrika-stage-goals.ts).
 */
export const yandexMetrikaMessengerVisitors = pgTable(
	"yandex_metrika_messenger_visitors",
	{
		messenger: text("messenger", { enum: ["telegram", "max", "vk"] }).notNull(),
		userId: text("user_id").notNull(),
		clientId: text("client_id"),
		yclid: text("yclid"),
		/** Время события /start в мессенджере, независимо от порядка записи. */
		visitedAt: timestamp("visited_at").notNull(),
		updatedAt: timestamp("updated_at").defaultNow().notNull(),
	},
	(table) => [primaryKey({ columns: [table.messenger, table.userId] })],
);

/**
 * Журнал отправок по стадиям — одна запись на пару «цель + сделка».
 * Pending-запись резервируется на время отправки; sent не отправляется снова.
 * Токен защищает новый резерв от завершения устаревшим обработчиком.
 */
export const yandexMetrikaGoalEvents = pgTable(
	"yandex_metrika_goal_events",
	{
		stageGoalId: text("stage_goal_id")
			.notNull()
			.references(() => yandexMetrikaStageGoals.id, { onDelete: "cascade" }),
		dealId: text("deal_id").notNull(),
		status: text("status", { enum: ["pending", "sent"] })
			.notNull()
			.default("pending"),
		claimedAt: timestamp("claimed_at").defaultNow().notNull(),
		claimToken: text("claim_token"),
		sentAt: timestamp("sent_at"),
	},
	(table) => [primaryKey({ columns: [table.stageGoalId, table.dealId] })],
);
