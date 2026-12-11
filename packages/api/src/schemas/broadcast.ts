import { z } from "zod";

/** Лимит текста: у MAX 4000 символов, у Telegram 4096 — берём меньший. */
export const MESSAGE_MAX_LENGTH = 4000;

/** Порог «большой аудитории» — дальше показываем усиленное предупреждение. */
export const LARGE_AUDIENCE_THRESHOLD = 300;

const messengerSchema = z.enum(["telegram", "max", "vk"]);
const broadcastChannelSchema = z.enum(["auto", "telegram", "max", "vk"]);
/** Шире messengerSchema — только для виджета «Мессенджер» в CRM, где
 * дополнительно доступны личные номера Telegram (packages/tg-userbot),
 * WhatsApp (packages/waha) и MAX (packages/max-userbot). */
const widgetMessengerSchema = z.enum([
	"telegram",
	"max",
	"vk",
	"telegram-personal",
	"whatsapp-personal",
	"max-personal",
]);

export const sendTestMessageSchema = z.object({
	messenger: messengerSchema,
	userId: z.string(),
	message: z.string(),
});
export type SendTestMessageInput = z.infer<typeof sendTestMessageSchema>;

export const sendBroadcastSchema = z.object({
	stageId: z.string(),
	stageName: z.string().optional(),
	channel: broadcastChannelSchema,
	message: z.string(),
	dryRun: z.boolean(),
	/**
	 * Число получателей из предпросмотра. Для реальной отправки обязательно:
	 * если состав изменился с момента предпросмотра — рассылка не запускается.
	 */
	expectedRecipients: z.number().optional(),
	/**
	 * ID контактов, отмеченных чекбоксами в предпросмотре. Если не задано или
	 * пусто — сообщение уходит всем подходящим получателям стадии.
	 */
	selectedContactIds: z.array(z.string()).optional(),
});
export type SendBroadcastInput = z.infer<typeof sendBroadcastSchema>;

export const resendFailedSchema = z.object({ broadcastId: z.string() });

export const sendTestEmailSchema = z.object({
	email: z.string(),
	templateId: z.string(),
	subject: z.string(),
});
export type SendTestEmailInput = z.infer<typeof sendTestEmailSchema>;

export const sendEmailCampaignSchema = z.object({
	/** Кому: контактам сделок стадии CRM или собственному списку адресов. */
	audience: z.enum(["crm_stage", "list"]).default("crm_stage"),
	stageId: z.string().optional(),
	stageName: z.string().optional(),
	listId: z.string().optional(),
	templateId: z.string(),
	templateName: z.string().optional(),
	subject: z.string(),
	dryRun: z.boolean(),
	expectedRecipients: z.number().optional(),
	/**
	 * Ключи получателей (EmailRecipient.key), отмеченных в предпросмотре.
	 * Пусто — письмо уходит всем подходящим получателям.
	 */
	selectedKeys: z.array(z.string()).optional(),
});
export type SendEmailCampaignInput = z.infer<typeof sendEmailCampaignSchema>;

export const templatePreviewSchema = z.object({ templateId: z.string() });

const widgetEntitySchema = z.enum(["deal", "contact"]);

export const widgetRecipientSchema = z.object({
	entity: widgetEntitySchema,
	id: z.string(),
});

export const widgetPollSchema = z.object({
	entity: widgetEntitySchema,
	id: z.string(),
	sinceIso: z.string(),
});

export const widgetOlderSchema = z.object({
	entity: widgetEntitySchema,
	id: z.string(),
	/** createdAt самого старого из уже загруженных сообщений. */
	beforeIso: z.string(),
});

export const widgetSearchSchema = z.object({
	entity: widgetEntitySchema,
	id: z.string(),
	query: z.string().trim().min(2).max(200),
});

export const widgetNotesSchema = z.object({
	entity: widgetEntitySchema,
	id: z.string(),
});

export const addWidgetNoteSchema = z.object({
	entity: widgetEntitySchema,
	id: z.string(),
	text: z.string().trim().min(1).max(2000),
	operatorId: z.string().optional(),
	operatorName: z.string().optional(),
});

/** Вложение, заранее загруженное оператором через apps/dashboard/api/attachments. */
const widgetAttachmentSchema = z.object({
	s3Key: z.string().min(1),
	fileName: z.string().min(1).max(200),
	mimeType: z.string().min(1).max(200),
	size: z.number().int().positive(),
	kind: z.enum(["image", "file", "voice"]),
});

export const sendWidgetMessageSchema = z.object({
	entity: widgetEntitySchema,
	entityId: z.string(),
	messenger: widgetMessengerSchema,
	/** Только для личных номеров (telegram/whatsapp/max-personal) — на
	 * портале может быть несколько подключённых номеров, каждый на своей линии. */
	lineId: z.string().optional(),
	/** Уточняет конкретный номер, если на выбранной линии их несколько
	 * (см. connectorId в WidgetChannel). */
	connectorId: z.string().optional(),
	text: z.string(),
	/** Фото/файл; text становится подписью. */
	attachment: widgetAttachmentSchema.optional(),
	/** Имя оператора из Bitrix user.current — для подписи в истории. */
	operatorName: z.string().max(200).optional(),
});
export type SendWidgetMessageInput = z.infer<typeof sendWidgetMessageSchema>;
