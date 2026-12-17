import { index, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/**
 * Юридически значимый журнал согласий/отказов бота. Это не аналитическая
 * воронка, а append-only доказательство: кто, когда, в каком канале и каким
 * действием дал, отклонил или отозвал согласие. Строки не редактируются;
 * выгрузка на FTP только помечает exportedAt.
 */
export const consentEvents = pgTable(
	"consent_events",
	{
		id: text("id").primaryKey(),
		/** pdn — обработка персональных данных, ads — рекламные сообщения. */
		consentType: text("consent_type").notNull(),
		/** granted | declined | revoked. */
		action: text("action").notNull(),
		/** Момент действия клиента по часам сервера сценария. */
		consentedAt: timestamp("consented_at").notNull(),
		messenger: text("messenger").notNull(),
		userId: text("user_id").notNull(),
		flow: text("flow"),
		source: text("source"),
		campaign: text("campaign"),
		/** Цель обработки, сформулированная на момент согласия. */
		purpose: text("purpose").notNull(),
		/** Версия текста согласия (стабильный ярлык редакции). */
		textVersion: text("text_version").notNull(),
		/** Подтверждающее действие пользователя (callback/action или текстовый отзыв). */
		confirmAction: text("confirm_action").notNull(),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		/** Когда строка попала в ежедневный файл выгрузки; null — ещё не выгружена. */
		exportedAt: timestamp("exported_at"),
	},
	(table) => [
		index("consent_events_user_idx").on(table.messenger, table.userId),
		index("consent_events_export_idx").on(table.exportedAt, table.createdAt),
		index("consent_events_type_time_idx").on(
			table.consentType,
			table.consentedAt,
		),
	],
);
