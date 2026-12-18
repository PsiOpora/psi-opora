import { bitrixPost } from "./client";

/**
 * Поля согласия на обработку ПДн в карточке контакта Bitrix24. Пишутся в
 * buildConsentFields (contact.ts), читаются в resolveKnownContact
 * (known-contact.ts) — по ним бот решает, показывать ли экран согласия уже
 * известному клиенту.
 */

/** Флажок «согласие на ПДн получено». */
export const CONSENT_PDN_FLAG_FIELD = "UF_CRM_CONTACT_1779910236669";
/**
 * Дата/время согласия на ПДн. Имя — как его отдаёт портал
 * (crm.contact.userfield.list): без «CONTACT_», в отличие от флажка выше.
 * Запись в несуществующее поле Bitrix молча игнорирует.
 */
export const CONSENT_PDN_DATE_FIELD = "UF_CRM_CONSENT_PDN_DT";

interface BitrixUserField {
	ID?: string | number;
	FIELD_NAME?: string;
	EDIT_FORM_LABEL?: string;
	LIST_COLUMN_LABEL?: string;
	USER_TYPE_ID?: string;
}

function normalizeLabel(value: string | undefined): string {
	return (value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

function userFieldRows(result: unknown): BitrixUserField[] {
	if (Array.isArray(result)) return result as BitrixUserField[];
	if (result && typeof result === "object") {
		return Object.values(result) as BitrixUserField[];
	}
	return [];
}

/**
 * Ищет пользовательское поле контакта по человекочитаемому названию. Точный
 * UF_CRM_ID на портале заранее неизвестен, а ТЗ задаёт поле именно названием;
 * hardcode чужого ID был бы хуже, чем разрешение по словарю портала.
 */
export async function findContactFieldByLabels(
	messenger: string,
	labels: string[],
): Promise<string | undefined> {
	const result = await bitrixPost<unknown>(
		"crm.contact.userfield.list",
		{ filter: { LANG: "ru" } },
		messenger,
	);
	const wanted = labels.map(normalizeLabel).filter(Boolean);
	for (const field of userFieldRows(result)) {
		const names = [
			field.EDIT_FORM_LABEL,
			field.LIST_COLUMN_LABEL,
			field.FIELD_NAME,
		].map(normalizeLabel);
		if (wanted.some((label) => names.includes(label))) {
			return field.FIELD_NAME;
		}
	}
	return undefined;
}

const ADS_CONSENT_FLAG_LABELS = [
	"Согласен получать рекламу",
	"Согласие на получение рекламы",
	"Согласие на рекламу",
];
const ADS_CONSENT_DATE_LABELS = [
	"Дата согласия на рекламу",
	"Дата и время согласия на рекламу",
	"Дата получения согласия на рекламу",
];

/**
 * Отмечает в карточке контакта отдельное согласие на рекламные сообщения.
 * Поле ищется по названию на портале; если его ещё не создали в Bitrix,
 * возвращает false — серверный журнал согласий при этом всё равно ведётся.
 */
export async function markContactAdsConsent(
	messenger: string,
	contactId: number,
	granted: boolean,
	at: string,
): Promise<boolean> {
	const flagField = await findContactFieldByLabels(
		messenger,
		ADS_CONSENT_FLAG_LABELS,
	);
	if (!flagField) {
		console.warn(
			`[bitrix] поле «Согласен получать рекламу» не найдено в контакте (${messenger})`,
		);
		return false;
	}
	const dateField = granted
		? await findContactFieldByLabels(messenger, ADS_CONSENT_DATE_LABELS)
		: undefined;
	const updated = await bitrixPost<boolean>(
		"crm.contact.update",
		{
			id: contactId,
			fields: {
				[flagField]: granted ? 1 : 0,
				...(granted && dateField ? { [dateField]: at } : {}),
			},
		},
		messenger,
	);
	return updated === true;
}
