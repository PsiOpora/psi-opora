import { asc, inArray, isNull } from "drizzle-orm";
import type { Database } from "../client.types";
import { consentEvents } from "../schema/consent-events";

export type ConsentEvent = typeof consentEvents.$inferSelect;
export type NewConsentEvent = typeof consentEvents.$inferInsert;

/** Добавляет юридически значимое событие согласия. Журнал append-only:
 * повторное действие клиента — новая строка, а не обновление старой. */
export async function insertConsentEvent(
	db: Database,
	entry: Omit<NewConsentEvent, "id" | "createdAt" | "exportedAt"> & {
		id?: string;
	},
): Promise<string> {
	if (!db) throw new Error("База согласий недоступна");
	const id = entry.id ?? crypto.randomUUID();
	await db
		.insert(consentEvents)
		.values({ ...entry, id })
		.onConflictDoNothing({ target: consentEvents.id });
	return id;
}

/** Невыгруженные события в порядке появления — для ежедневного файла на FTP. */
export async function listPendingConsentEvents(
	db: Database,
	limit = 10_000,
): Promise<ConsentEvent[]> {
	if (!db) return [];
	return db
		.select()
		.from(consentEvents)
		.where(isNull(consentEvents.exportedAt))
		.orderBy(asc(consentEvents.createdAt))
		.limit(limit);
}

/** Помечает строки попавшими в успешно загруженный файл. До успешного FTP-
 * upload вызывать нельзя: иначе потерянный файл удалит события из выгрузки. */
export async function markConsentEventsExported(
	db: Database,
	ids: string[],
	exportedAt = new Date(),
): Promise<void> {
	if (!db || ids.length === 0) return;
	await db
		.update(consentEvents)
		.set({ exportedAt })
		.where(inArray(consentEvents.id, ids));
}
