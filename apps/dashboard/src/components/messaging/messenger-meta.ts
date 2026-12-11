import type { WidgetMessenger } from "@psi-opora/api";

/** Подписи каналов во вкладке «Мессенджер» карточки CRM — тот же набор
 * мессенджеров, что и в WidgetChannel/WidgetHistoryItem. */
export const MESSENGER_LABELS: Record<WidgetMessenger, string> = {
	telegram: "Telegram",
	max: "MAX",
	vk: "VK",
	"telegram-personal": "Telegram (личный)",
	"whatsapp-personal": "WhatsApp",
	"max-personal": "MAX (личный)",
};

export function messengerLabel(messenger: string): string {
	return MESSENGER_LABELS[messenger as WidgetMessenger] ?? messenger;
}
