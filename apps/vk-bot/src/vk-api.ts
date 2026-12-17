/**
 * Тонкий клиент VK API для бота сообщества (api.vk.com/method/*, ключ
 * доступа сообщества). Своя реализация вместо vk-io: нужно всего несколько
 * методов messages, users.get и docs-upload, а события приходят вебхуком
 * Callback API (apps/vk-bot/src/server.ts), а не long poll.
 *
 * Формат ошибок VK: HTTP 200 с {error: {error_code, error_msg}} — поэтому
 * статус ответа почти ничего не значит, смотрим в тело.
 */

export const VK_API_VERSION = "5.199";

export class VkApiError extends Error {
	constructor(
		public readonly errorCode: number,
		message: string,
	) {
		super(message);
		this.name = "VkApiError";
	}
}

/** 6 — too many requests per second, 9 — flood control. */
export function vkIsRateLimited(err: unknown): boolean {
	return (
		err instanceof VkApiError && (err.errorCode === 6 || err.errorCode === 9)
	);
}

/** 901 — сообщения запрещены пользователем, 902 — настройки приватности,
 * 907 — диалог удалён/нет доступа: клиент недоступен, это штатно. */
export function vkIsRecipientUnavailable(err: unknown): boolean {
	return (
		err instanceof VkApiError &&
		(err.errorCode === 901 || err.errorCode === 902 || err.errorCode === 907)
	);
}

export class VkApi {
	constructor(private readonly token: string) {}

	async call<T>(
		method: string,
		params: Record<string, string | number | undefined>,
	): Promise<T> {
		const body = new URLSearchParams();
		body.set("access_token", this.token);
		body.set("v", VK_API_VERSION);
		for (const [key, value] of Object.entries(params)) {
			if (value !== undefined) body.set(key, String(value));
		}
		const res = await fetch(`https://api.vk.com/method/${method}`, {
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body,
			signal: AbortSignal.timeout(30_000),
		});
		const json = (await res.json().catch(() => null)) as {
			response?: T;
			error?: { error_code?: number; error_msg?: string };
		} | null;
		if (json?.error) {
			throw new VkApiError(
				json.error.error_code ?? 0,
				json.error.error_msg ?? `VK error ${json.error.error_code}`,
			);
		}
		if (!res.ok) throw new Error(`VK HTTP ${res.status}`);
		if (json && "response" in json) return json.response as T;
		throw new Error("VK вернул пустой ответ");
	}

	/** Отправка текстового сообщения пользователю (диалог 1:1 адресуется по
	 * user_id — как и вся остальная адресация Открытой линии в боте). */
	async sendMessage(
		userId: number,
		text: string,
		options?: { keyboard?: VkKeyboard; attachment?: string },
	): Promise<number> {
		return this.call<number>("messages.send", {
			user_id: userId,
			random_id: Math.floor(Math.random() * 2 ** 31),
			message: text,
			...(options?.keyboard
				? { keyboard: JSON.stringify(options.keyboard) }
				: {}),
			...(options?.attachment ? { attachment: options.attachment } : {}),
		});
	}

	/** Правка сообщения сообщества: непереданные поля не меняются — для
	 * снятия кнопок достаточно пустой клавиатуры, текст трогать не нужно. */
	async editMessage(params: {
		peerId: number;
		conversationMessageId: number;
		message?: string;
		keyboard?: VkKeyboard;
	}): Promise<void> {
		await this.call("messages.edit", {
			peer_id: params.peerId,
			conversation_message_id: params.conversationMessageId,
			...(params.message !== undefined ? { message: params.message } : {}),
			...(params.keyboard ? { keyboard: JSON.stringify(params.keyboard) } : {}),
		});
	}

	/** Аналог answerOnCallback у MAX/Telegram: гасит «часики» на кнопке. */
	async sendMessageEventAnswer(params: {
		eventId: string;
		userId: number;
		peerId: number;
	}): Promise<void> {
		await this.call("messages.sendMessageEventAnswer", {
			event_id: params.eventId,
			user_id: params.userId,
			peer_id: params.peerId,
		});
	}

	async getUser(userId: number): Promise<VkUser | undefined> {
		const users = await this.call<VkUser[]>("users.get", {
			user_ids: userId,
			fields: "photo_100,photo_200",
		});
		return users[0];
	}

	/** Строка подтверждения сервера для события confirmation Callback API. */
	async getCallbackConfirmationCode(groupId: number): Promise<string> {
		const res = await this.call<{ code?: string }>(
			"groups.getCallbackConfirmationCode",
			{ group_id: groupId },
		);
		if (!res.code) throw new Error("VK не вернул код подтверждения");
		return res.code;
	}

	/**
	 * Загрузка документа (PDF-гайд) двухшаговым флоу VK: upload-сервер →
	 * POST файла → docs.save → строка вложения doc<owner>_<id>.
	 */
	async uploadDoc(
		userId: number,
		file: { bytes: Uint8Array; fileName: string; mimeType: string },
	): Promise<string> {
		const server = await this.call<{ upload_url: string }>(
			"docs.getMessagesUploadServer",
			{ type: "doc", peer_id: userId },
		);
		const form = new FormData();
		form.append(
			"file",
			new Blob([file.bytes as Uint8Array<ArrayBuffer>], {
				type: file.mimeType,
			}),
			file.fileName,
		);
		const uploadRes = await fetch(server.upload_url, {
			method: "POST",
			body: form,
			signal: AbortSignal.timeout(60_000),
		});
		if (!uploadRes.ok) {
			throw new Error(
				`VK: загрузка файла не удалась (HTTP ${uploadRes.status})`,
			);
		}
		const uploaded = (await uploadRes.json().catch(() => null)) as {
			file?: string;
		} | null;
		if (!uploaded?.file) throw new Error("VK не вернул file документа");
		const saved = await this.call<{
			type?: string;
			doc?: { id: number; owner_id: number };
		}>("docs.save", { file: uploaded.file, title: file.fileName });
		if (!saved.doc) throw new Error("VK не сохранил документ");
		return `${saved.type ?? "doc"}${saved.doc.owner_id}_${saved.doc.id}`;
	}
}

export interface VkUser {
	id: number;
	first_name?: string;
	last_name?: string;
	photo_100?: string;
	photo_200?: string;
	deactivated?: string;
}

/** Клавиатура VK: inline, ряды callback-кнопок. payload — объект: VK
 * вернёт его в message_event как есть (лимит 255 байт в сериализованном виде). */
export interface VkKeyboard {
	inline: true;
	buttons: Array<
		Array<{
			action: {
				type: "callback";
				label: string;
				payload: Record<string, unknown>;
			};
			color?: "primary" | "secondary" | "positive" | "negative";
		}>
	>;
}

/** Action сценария упаковывается в {"a": action}, т.к. payload VK — объект,
 * а не произвольная строка, как callback_data в Telegram/MAX. */
export function vkCallbackKeyboard(
	rows: Array<Array<{ label: string; action: string }>>,
): VkKeyboard {
	return {
		inline: true,
		buttons: rows.map((row) =>
			row.map((button) => ({
				action: {
					type: "callback" as const,
					label: button.label,
					payload: { a: button.action },
				},
				color: "primary" as const,
			})),
		),
	};
}

/** Пустая клавиатура — при messages.edit снимает кнопки с сообщения. */
export const VK_EMPTY_KEYBOARD: VkKeyboard = { inline: true, buttons: [] };

/** Достаёт action сценария из payload message_event/message_new. */
export function vkActionFromPayload(payload: unknown): string | undefined {
	if (!payload || typeof payload !== "object") return undefined;
	const action = (payload as { a?: unknown }).a;
	return typeof action === "string" ? action : undefined;
}

// ── События Callback API ──────────────────────────────────────

export interface VkUpdate {
	type: string;
	group_id?: number;
	object?: unknown;
	secret?: string;
	event_id?: string;
}

export interface VkMessageAttachment {
	type: string;
	photo?: {
		sizes?: Array<{ type?: string; url?: string; width?: number }>;
	};
	doc?: { url?: string; title?: string; ext?: string };
	audio_message?: { link_mp3?: string; link_ogg?: string };
	video?: { title?: string };
}

export interface VkMessageNewObject {
	message?: {
		id?: number;
		conversation_message_id?: number;
		from_id?: number;
		peer_id?: number;
		date?: number;
		text?: string;
		payload?: string;
		ref?: string;
		ref_source?: string;
		attachments?: VkMessageAttachment[];
	};
	client_info?: unknown;
}

export interface VkMessageEventObject {
	user_id?: number;
	peer_id?: number;
	event_id?: string;
	payload?: unknown;
	conversation_message_id?: number;
}
