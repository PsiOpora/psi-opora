import type { Messenger } from "@psi-opora/jobs";

/** "telegram-personal"/"whatsapp-personal"/"max-personal" — личные номера
 * (packages/tg-userbot, packages/waha, packages/max-userbot), а не боты:
 * доступны по номеру телефона контакта даже без предыдущей переписки. */
export type WidgetMessenger =
	Messenger | "telegram-personal" | "whatsapp-personal" | "max-personal";

export interface WidgetChannel {
	messenger: WidgetMessenger;
	/** Для ботов — числовой ID пользователя в мессенджере. Для
	 * telegram-personal — идентификатор контакта, по которому воркер
	 * резолвит Telegram-пира перед первой отправкой (вид см. personalTargetKind):
	 * телефон (цифры), username или готовый числовой Telegram ID. Для
	 * whatsapp-personal — jid контакта (см. packages/waha jidFromPhone),
	 * WAHA отправляет по нему напрямую, без отдельного резолва. Для
	 * max-personal — телефон контакта: воркер сам находит контакт и вычисляет
	 * ID личного чата (resolveDialogChatId). */
	userId: string;
	/** Только для max-personal — ID личных чатов (bot_messages.userId), под
	 * которыми уже лежит переписка с контактом: после первой отправки по
	 * телефону диалог в журнале и CRM-связях живёт под chatId, а не телефоном. */
	historyUserIds?: string[];
	/** Только для telegram-personal — как трактовать userId при резолве:
	 * "phone" (по умолчанию, если поле не задано) — client.resolvePhoneNumber,
	 * "username" — client.resolvePeer/resolveUsername, "id" — готовый
	 * числовой Telegram ID передаётся клиенту без резолва. */
	personalTargetKind?: "phone" | "username" | "id";
	/** Только для личных номеров — линия конкретного номера (packages/db
	 * telegram_personal_accounts.openLineId / whatsapp_personal_accounts.openLineId
	 * / max_personal_accounts.openLineId). */
	lineId?: string;
	/** Только для личных номеров — коннектор конкретного
	 * номера; на одной lineId может быть несколько номеров, connectorId
	 * однозначно выбирает нужный. */
	connectorId?: string;
	/** Канал бота найден только по уже сохранённой CRM-связи, без
	 * независимого подтверждения в IM/UF карточки. Такая отправка не должна
	 * перезаписывать связь, если её уже перенесли на другую карточку. */
	fromCrmLink?: boolean;
	/** Подпись кнопки канала — для личных номеров включает номер
	 * (может быть несколько личных номеров на портал). */
	label: string;
}

export interface WidgetHistoryItem {
	id: string;
	messenger: WidgetMessenger;
	/** Только для telegram-personal/whatsapp-personal — коннектор, которым
	 * было отправлено/получено сообщение (см. WidgetChannel.connectorId) —
	 * различает несколько личных номеров одного мессенджера при выборе канала
	 * по умолчанию. */
	connectorId?: string;
	direction: "in" | "out";
	source: string;
	text: string;
	/** "voice"/"image"/"file" — mediaUrl ведёт на раздающий роут message-media. */
	kind: "text" | "voice" | "image" | "file";
	mediaUrl?: string;
	mediaMimeType?: string | null;
	mediaDurationSec?: number | null;
	mediaFileName?: string | null;
	/** Кто из операторов отправил (для исходящих из вкладки/инбокса). */
	operatorName?: string | null;
	/** Статус доставки исходящего: sent | delivered | read | failed. Выше "sent"
	 * поднимается только WhatsApp (ack WAHA); "failed" ставят пути автоотправки,
	 * когда мессенджер отклонил сообщение. */
	status: string;
	/** ISO-строка — Date не сериализуется через границу server action. */
	createdAt: string;
	/** Когда сообщение отозвано — текст в `text` уже заменён заглушкой,
	 * флаг нужен фронту для стиля (курсив) и скрытия действий. */
	deletedAt?: string | null;
	/** Можно ли текущему оператору отозвать сообщение у клиента — см.
	 * canDeleteBotMessage в routers/messages/types.ts (та же логика, что в
	 * инбоксе «Клиенты»). */
	canDelete?: boolean;
}

export interface WidgetRecipient {
	contactId: string;
	contactName: string;
	channels: WidgetChannel[];
	/** Последние сообщения диалога (старые выше). */
	history: WidgetHistoryItem[];
	/** Есть ли в журнале сообщения старше загруженных — для подгрузки вверх. */
	hasMoreHistory: boolean;
	/** Пояснение, почему отправка недоступна (например, только username). */
	note?: string;
}

export type WidgetEntity = "deal" | "contact";
