import { bitrixProcedure } from "../../orpc";
import { widgetRecipientSchema } from "../../schemas/broadcast";
import { loadHistory, resolveContact } from "./helpers";
import type { WidgetRecipient } from "./types";

export const loadRecipient = bitrixProcedure
	.input(widgetRecipientSchema)
	.handler(
		async ({
			input,
			context,
		}): Promise<{ recipient?: WidgetRecipient; error?: string }> => {
			if (!/^\d+$/.test(input.id)) {
				return { error: "Некорректный ID элемента CRM" };
			}

			const api = await context.getBitrixApi();
			if (!api) {
				return { error: "Нет подключения к Битрикс24 — обновите страницу" };
			}

			try {
				const { contact, error } = await resolveContact(
					api,
					input.entity,
					input.id,
					context.memberId,
				);
				if (error || !contact) return { error };

				const note =
					contact.channels.length === 0 && contact.telegramUsername
						? `У контакта только Telegram-username (@${contact.telegramUsername}). Бот может писать лишь тем, кто сам открывал диалог с ботом — нужен числовой ID.`
						: undefined;

				const history = await loadHistory(
					contact.channels,
					undefined,
					context.bitrixSession.userId,
				);

				return {
					recipient: {
						contactId: contact.contactId,
						contactName: contact.contactName,
						channels: contact.channels,
						history: history.items,
						hasMoreHistory: history.hasMore,
						note,
					},
				};
			} catch (err) {
				return { error: (err as Error).message };
			}
		},
	);
