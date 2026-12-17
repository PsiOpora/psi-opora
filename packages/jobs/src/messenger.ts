import {
	createTelegramFetch,
	isBotBlockedError,
	resolveMaxBotToken,
	resolveTelegramApiRoot,
	resolveTelegramBotToken,
	resolveVkBotToken,
} from "@psi-opora/bot-core";
import { logger } from "@psi-opora/config";
import { RUSSIAN_TRUSTED_ROOT_CA } from "./certs/russian-trusted-ca";
import { fetchWithCa } from "./fetch-with-ca";

/** Клиент заблокировал/остановил бота или удалил чат — штатная ситуация, а не
 * сбой: пишем warn, чтобы logger.error не уходил исключением в SigNoz. */
function logSendFailed(meta: {
	messenger: Messenger;
	userId: string;
	attempt: number;
	status: number;
	description?: string;
}): void {
	if (isBotBlockedError(meta.description ?? "")) {
		logger.warn("messenger.send.recipient_unavailable", meta);
		return;
	}
	logger.error("messenger.send.failed", undefined, meta);
}

export type Messenger = "telegram" | "max" | "vk";

/**
 * Вызов VK API (api.vk.com/method/<method>): авторизация ключом сообщества,
 * ответ либо {response}, либо {error: {error_code, error_msg}}.
 * VK не использует markdown — сообщения уходят простым текстом.
 */
const VK_API_VERSION = "5.199";

export class VkApiError extends Error {
	constructor(
		public readonly errorCode: number,
		message: string,
	) {
		super(message);
		this.name = "VkApiError";
	}
}

async function vkApi<T>(
	token: string,
	method: string,
	params: Record<string, string | number | undefined>,
): Promise<T> {
	const body = new URLSearchParams();
	body.set("access_token", token);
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

/** error_code 6 — too many requests per second; 9 — flood control. */
function vkIsRateLimited(err: unknown): boolean {
	return (
		err instanceof VkApiError && (err.errorCode === 6 || err.errorCode === 9)
	);
}

/** 901/902/907 — пользователь запретил сообщения сообщества/удалил диалог:
 * штатная ситуация (аналог блокировки бота в Telegram/MAX). */
function vkIsRecipientUnavailable(err: unknown): boolean {
	return (
		err instanceof VkApiError &&
		(err.errorCode === 901 || err.errorCode === 902 || err.errorCode === 907)
	);
}

/** Клавиатура VK в формате callback-кнопок; payload кнопки — JSON {"a": action},
 * т.к. в message_event VK возвращает payload объектом. */
function vkKeyboard(buttons: MessengerButton[][]): string {
	return JSON.stringify({
		inline: true,
		buttons: buttons.map((row) =>
			row.map((b) => ({
				action: {
					type: "callback",
					label: b.text,
					payload: { a: b.payload },
				},
				color: "primary",
			})),
		),
	});
}

// Как и apps/tg-bot (packages/bot-core/src/bot.ts) — вычисляются один раз
// при загрузке модуля, чтобы ответы операторов из apps/clients/apps/dashboard
// тоже уходили через TG_3PROXY_* (3proxy), когда он включён, а не мимо.
const telegramApiRoot = resolveTelegramApiRoot();
const telegramFetch = createTelegramFetch();

/** Inline-кнопка: text — подпись, payload — callback data. */
export interface MessengerButton {
	text: string;
	payload: string;
}

/**
 * Лимиты мессенджеров на отправку от бота:
 * - Telegram Bot API: ~30 сообщений/сек суммарно на бота при массовой
 *   рассылке (и не чаще 1 сообщения/сек в один и тот же чат); при
 *   превышении приходит 429 с parameters.retry_after.
 * - MAX Bot API: точный лимит не публикуется, при превышении — HTTP 429.
 *
 * Держим темп 10 сообщений/сек (пауза 100 мс между отправками) — втрое ниже
 * лимита Telegram, а на 429 дополнительно ждём указанное время и повторяем.
 * Каждому контакту уходит одно сообщение, так что лимит «1/сек в один чат»
 * не нарушается по построению.
 */
export const SEND_INTERVAL_MS = 100;

const RATE_LIMIT_ATTEMPTS = 3;

export const sleep = (ms: number): Promise<void> =>
	new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Сообщения отправляются с Markdown-разметкой (легаси-режим Telegram:
 * *жирный*, _курсив_, `код`, [ссылка](url); MAX — format "markdown").
 * Если мессенджер отклоняет разметку (400, например непарные символы),
 * сообщение повторно уходит обычным текстом — рассылка не падает.
 */
async function sendTelegram(
	userId: string,
	text: string,
	buttons?: MessengerButton[][],
): Promise<string | undefined> {
	const token = await resolveTelegramBotToken();
	if (!token) throw new Error("Токен Telegram-бота не задан в БД");

	const replyMarkup = buttons?.length
		? {
				inline_keyboard: buttons.map((row) =>
					row.map((b) => ({ text: b.text, callback_data: b.payload })),
				),
			}
		: undefined;

	let withMarkdown = true;
	for (let attempt = 1; attempt <= RATE_LIMIT_ATTEMPTS + 1; attempt++) {
		const res = await telegramFetch(
			`${telegramApiRoot}/bot${token}/sendMessage`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					chat_id: userId,
					text,
					...(replyMarkup ? { reply_markup: replyMarkup } : {}),
					...(withMarkdown ? { parse_mode: "Markdown" } : {}),
				}),
			},
		);
		const json = (await res.json()) as {
			ok: boolean;
			description?: string;
			parameters?: { retry_after?: number };
			result?: { message_id?: number };
		};
		if (json.ok) {
			logger.info("messenger.send.ok", {
				messenger: "telegram",
				userId,
				attempt,
			});
			return json.result?.message_id != null
				? String(json.result.message_id)
				: undefined;
		}
		if (
			res.status === 400 &&
			withMarkdown &&
			/parse entities/i.test(json.description ?? "")
		) {
			logger.warn("messenger.send.retry.markdown_fallback", {
				messenger: "telegram",
				userId,
				attempt,
				description: json.description,
			});
			withMarkdown = false;
			continue;
		}
		if (res.status === 429) {
			const waitSec = (json.parameters?.retry_after ?? 2) + 1;
			logger.warn("messenger.send.retry.rate_limited", {
				messenger: "telegram",
				userId,
				attempt,
				waitSec,
			});
			// Telegram сам говорит, сколько ждать; добавляем секунду сверху
			await sleep(waitSec * 1000);
			continue;
		}
		logSendFailed({
			messenger: "telegram",
			userId,
			attempt,
			status: res.status,
			description: json.description,
		});
		throw new Error(json.description ?? `Telegram HTTP ${res.status}`);
	}
	logger.error("messenger.send.failed", undefined, {
		messenger: "telegram",
		userId,
		reason: "rate_limit_exhausted",
		attempts: RATE_LIMIT_ATTEMPTS,
	});
	throw new Error(
		`Telegram: лимит запросов (429) не снялся после ${RATE_LIMIT_ATTEMPTS} попыток`,
	);
}

async function sendMax(
	userId: string,
	text: string,
	buttons?: MessengerButton[][],
): Promise<string | undefined> {
	const token = await resolveMaxBotToken();
	if (!token) throw new Error("Токен MAX-бота не задан в БД");

	const attachments = buttons?.length
		? [
				{
					type: "inline_keyboard",
					payload: {
						buttons: buttons.map((row) =>
							row.map((b) => ({
								type: "callback",
								text: b.text,
								payload: b.payload,
							})),
						),
					},
				},
			]
		: undefined;

	let withMarkdown = true;
	for (let attempt = 1; attempt <= RATE_LIMIT_ATTEMPTS + 1; attempt++) {
		const url = new URL("https://platform-api2.max.ru/messages");
		url.searchParams.set("user_id", userId);
		const res = await fetchWithCa(
			url,
			{
				method: "POST",
				headers: { "Content-Type": "application/json", Authorization: token },
				body: JSON.stringify({
					text,
					...(attachments ? { attachments } : {}),
					...(withMarkdown ? { format: "markdown" } : {}),
				}),
			},
			RUSSIAN_TRUSTED_ROOT_CA,
		);
		if (res.ok) {
			const json = (await res.json().catch(() => null)) as {
				message?: { body?: { mid?: string } };
				body?: { mid?: string };
			} | null;
			logger.info("messenger.send.ok", {
				messenger: "max",
				userId,
				attempt,
			});
			return json?.message?.body?.mid ?? json?.body?.mid;
		}
		if (res.status === 400 && withMarkdown) {
			logger.warn("messenger.send.retry.markdown_fallback", {
				messenger: "max",
				userId,
				attempt,
			});
			withMarkdown = false;
			continue;
		}
		if (res.status === 429) {
			const retryAfter = Number(res.headers.get("retry-after"));
			const waitSec =
				Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter + 1 : 3;
			logger.warn("messenger.send.retry.rate_limited", {
				messenger: "max",
				userId,
				attempt,
				waitSec,
			});
			await sleep(waitSec * 1000);
			continue;
		}
		const json = (await res.json().catch(() => null)) as {
			message?: string;
		} | null;
		logSendFailed({
			messenger: "max",
			userId,
			attempt,
			status: res.status,
			description: json?.message,
		});
		throw new Error(json?.message ?? `MAX HTTP ${res.status}`);
	}
	logger.error("messenger.send.failed", undefined, {
		messenger: "max",
		userId,
		reason: "rate_limit_exhausted",
		attempts: RATE_LIMIT_ATTEMPTS,
	});
	throw new Error(
		`MAX: лимит запросов (429) не снялся после ${RATE_LIMIT_ATTEMPTS} попыток`,
	);
}

async function sendVk(
	userId: string,
	text: string,
	buttons?: MessengerButton[][],
): Promise<string | undefined> {
	const token = await resolveVkBotToken();
	if (!token) throw new Error("Токен VK-бота не задан в БД");

	for (let attempt = 1; attempt <= RATE_LIMIT_ATTEMPTS + 1; attempt++) {
		try {
			const messageId = await vkApi<number>(token, "messages.send", {
				user_id: userId,
				random_id: Math.floor(Math.random() * 2 ** 31),
				message: text,
				...(buttons?.length ? { keyboard: vkKeyboard(buttons) } : {}),
			});
			logger.info("messenger.send.ok", { messenger: "vk", userId, attempt });
			return String(messageId);
		} catch (err) {
			if (vkIsRateLimited(err) && attempt <= RATE_LIMIT_ATTEMPTS) {
				await sleep(1000 * attempt);
				continue;
			}
			if (!vkIsRecipientUnavailable(err)) {
				logSendFailed({
					messenger: "vk",
					userId,
					attempt,
					status: 200,
					description: (err as Error).message,
				});
			} else {
				logger.warn("messenger.send.recipient_unavailable", {
					messenger: "vk",
					userId,
					attempt,
				});
			}
			throw err;
		}
	}
	throw new Error(
		`VK: лимит запросов не снялся после ${RATE_LIMIT_ATTEMPTS} попыток`,
	);
}

/** Фото/файл, уже скачанный из нашего S3 (см. packages/api/
 * message-attachment-storage.ts downloadOutboundAttachment) — отправляется
 * байтами напрямую в Bot API, без зависимости от того, дотянется ли внешний
 * сервис до нашего раздающего роута. */
export interface MessengerMediaAttachment {
	bytes: Uint8Array;
	fileName: string;
	mimeType: string;
	kind: "image" | "file" | "voice";
}

async function sendTelegramMedia(
	userId: string,
	attachment: MessengerMediaAttachment,
	caption?: string,
): Promise<string | undefined> {
	const token = await resolveTelegramBotToken();
	if (!token) throw new Error("Токен Telegram-бота не задан в БД");

	const mediaType = attachment.mimeType.split(";", 1)[0]?.trim().toLowerCase();
	const sendAsVoice =
		attachment.kind === "voice" &&
		(mediaType === "audio/ogg" || mediaType === "audio/opus");
	const method =
		attachment.kind === "image"
			? "sendPhoto"
			: sendAsVoice
				? "sendVoice"
				: "sendDocument";
	const field =
		attachment.kind === "image" ? "photo" : sendAsVoice ? "voice" : "document";

	let withMarkdown = true;
	for (let attempt = 1; attempt <= RATE_LIMIT_ATTEMPTS + 1; attempt++) {
		const form = new FormData();
		form.append("chat_id", userId);
		form.append(
			field,
			new Blob([attachment.bytes as Uint8Array<ArrayBuffer>], {
				type: attachment.mimeType,
			}),
			attachment.fileName,
		);
		if (caption) {
			form.append("caption", caption);
			if (withMarkdown) form.append("parse_mode", "Markdown");
		}

		const res = await telegramFetch(
			`${telegramApiRoot}/bot${token}/${method}`,
			{ method: "POST", body: form },
		);
		const json = (await res.json()) as {
			ok: boolean;
			description?: string;
			parameters?: { retry_after?: number };
			result?: { message_id?: number };
		};
		if (json.ok) {
			logger.info("messenger.send.ok", {
				messenger: "telegram",
				userId,
				attempt,
				media: attachment.kind,
			});
			return json.result?.message_id != null
				? String(json.result.message_id)
				: undefined;
		}
		if (
			res.status === 400 &&
			withMarkdown &&
			caption &&
			/parse entities/i.test(json.description ?? "")
		) {
			withMarkdown = false;
			continue;
		}
		if (res.status === 429) {
			const waitSec = (json.parameters?.retry_after ?? 2) + 1;
			await sleep(waitSec * 1000);
			continue;
		}
		logSendFailed({
			messenger: "telegram",
			userId,
			attempt,
			status: res.status,
			description: json.description,
		});
		throw new Error(json.description ?? `Telegram HTTP ${res.status}`);
	}
	throw new Error(
		`Telegram: лимит запросов (429) не снялся после ${RATE_LIMIT_ATTEMPTS} попыток`,
	);
}

/** Наш внутренний kind → тип вложения в API MAX: голосовые там — обычный
 * `audio`, отдельного типа "voice" платформа не знает. */
function maxAttachmentType(kind: MessengerMediaAttachment["kind"]): string {
	return kind === "voice" ? "audio" : kind;
}

/**
 * Загружает вложение в MAX через двухшаговый uploads-флоу платформы:
 * `POST /uploads?type=` возвращает URL и (опционально) готовый token,
 * `POST <url>` с бинарником в поле `data` возвращает token, которым
 * адресуется вложение в `messages.send` (см. attachments ниже). Форма
 * подтверждена исходниками @maxhub/max-bot-api (core/helpers/upload.js,
 * core/helpers/attachments.js) — та же библиотека, что использует apps/max-bot
 * для отправки гайда (sendMaxGuideFile), но здесь — без бот-фреймворка, сырым
 * fetch, т.к. packages/jobs работает без живого MAX-клиента.
 */
async function maxUploadAttachment(
	token: string,
	attachment: MessengerMediaAttachment,
): Promise<string> {
	const uploadUrlReq = new URL("https://platform-api2.max.ru/uploads");
	uploadUrlReq.searchParams.set("type", maxAttachmentType(attachment.kind));
	const uploadUrlRes = await fetchWithCa(
		uploadUrlReq,
		{ method: "POST", headers: { Authorization: token } },
		RUSSIAN_TRUSTED_ROOT_CA,
	);
	if (!uploadUrlRes.ok) {
		throw new Error(
			`MAX: не удалось получить upload URL (HTTP ${uploadUrlRes.status})`,
		);
	}
	const uploadUrlJson = (await uploadUrlRes.json().catch(() => null)) as {
		url?: string;
		token?: string;
	} | null;
	if (!uploadUrlJson?.url) throw new Error("MAX не вернул upload URL");

	const form = new FormData();
	form.append(
		"data",
		new Blob([attachment.bytes as Uint8Array<ArrayBuffer>], {
			type: attachment.mimeType,
		}),
		attachment.fileName,
	);
	const uploadRes = await fetch(uploadUrlJson.url, {
		method: "POST",
		body: form,
		signal: AbortSignal.timeout(60_000),
		tls: { ca: RUSSIAN_TRUSTED_ROOT_CA },
	} as RequestInit & { tls: { ca: string | Buffer } });
	if (!uploadRes.ok) {
		throw new Error(
			`MAX: загрузка вложения не удалась (HTTP ${uploadRes.status})`,
		);
	}
	const uploaded = (await uploadRes.json().catch(() => null)) as {
		token?: string;
	} | null;
	const fileToken = uploaded?.token ?? uploadUrlJson.token;
	if (!fileToken) throw new Error("MAX не вернул token вложения");
	return fileToken;
}

async function sendMaxMedia(
	userId: string,
	attachment: MessengerMediaAttachment,
	caption?: string,
): Promise<string | undefined> {
	const token = await resolveMaxBotToken();
	if (!token) throw new Error("Токен MAX-бота не задан в БД");

	const fileToken = await maxUploadAttachment(token, attachment);
	const attachments = [
		{ type: maxAttachmentType(attachment.kind), payload: { token: fileToken } },
	];

	// Свежезагруженное вложение может быть ещё не готово на стороне MAX
	// («attachment not ready») сразу после загрузки — повторяем с паузой, как
	// apps/max-bot делает для гайда (sendMaxGuideFile).
	let lastError: unknown;
	for (let attempt = 1; attempt <= 3; attempt++) {
		const url = new URL("https://platform-api2.max.ru/messages");
		url.searchParams.set("user_id", userId);
		const res = await fetchWithCa(
			url,
			{
				method: "POST",
				headers: { "Content-Type": "application/json", Authorization: token },
				body: JSON.stringify({
					...(caption ? { text: caption, format: "markdown" } : {}),
					attachments,
				}),
			},
			RUSSIAN_TRUSTED_ROOT_CA,
		);
		if (res.ok) {
			const json = (await res.json().catch(() => null)) as {
				message?: { body?: { mid?: string } };
				body?: { mid?: string };
			} | null;
			logger.info("messenger.send.ok", {
				messenger: "max",
				userId,
				attempt,
				media: attachment.kind,
			});
			return json?.message?.body?.mid ?? json?.body?.mid;
		}
		if (res.status === 429) {
			const retryAfter = Number(res.headers.get("retry-after"));
			const waitSec =
				Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter + 1 : 3;
			await sleep(waitSec * 1000);
			continue;
		}
		const json = (await res.json().catch(() => null)) as {
			message?: string;
		} | null;
		lastError = new Error(json?.message ?? `MAX HTTP ${res.status}`);
		await sleep(1500);
	}
	logger.error("messenger.send.failed", undefined, {
		messenger: "max",
		userId,
		reason: "attachment_not_ready",
	});
	throw lastError instanceof Error
		? lastError
		: new Error("MAX: не удалось отправить вложение");
}

/**
 * Загрузка вложения в VK — двухшаговый флоу, как у MAX: сначала upload-server
 * (photos/docs в зависимости от kind), затем POST бинарника и save-метод,
 * возвращающий строку вложения вида photo<owner>_<id>/doc<owner>_<id> для
 * messages.send. Голосовые VK хочет типом audio_message в docs-upload.
 */
async function vkUploadAttachment(
	token: string,
	userId: string,
	attachment: MessengerMediaAttachment,
): Promise<string> {
	const isPhoto = attachment.kind === "image";
	const docType = attachment.kind === "voice" ? "audio_message" : "doc";

	const server = isPhoto
		? await vkApi<{ upload_url: string }>(
				token,
				"photos.getMessagesUploadServer",
				{ peer_id: userId },
			)
		: await vkApi<{ upload_url: string }>(
				token,
				"docs.getMessagesUploadServer",
				{ type: docType, peer_id: userId },
			);

	const form = new FormData();
	form.append(
		isPhoto ? "photo" : "file",
		new Blob([attachment.bytes as Uint8Array<ArrayBuffer>], {
			type: attachment.mimeType,
		}),
		attachment.fileName,
	);
	const uploadRes = await fetch(server.upload_url, {
		method: "POST",
		body: form,
		signal: AbortSignal.timeout(60_000),
	});
	if (!uploadRes.ok) {
		throw new Error(
			`VK: загрузка вложения не удалась (HTTP ${uploadRes.status})`,
		);
	}
	const uploaded = (await uploadRes.json().catch(() => null)) as {
		photo?: string;
		server?: number;
		hash?: string;
		file?: string;
	} | null;

	if (isPhoto) {
		if (!uploaded?.photo || uploaded.server == null || !uploaded.hash) {
			throw new Error("VK не вернул данные загруженного фото");
		}
		const saved = await vkApi<Array<{ id: number; owner_id: number }>>(
			token,
			"photos.saveMessagesPhoto",
			{ photo: uploaded.photo, server: uploaded.server, hash: uploaded.hash },
		);
		const photo = saved[0];
		if (!photo) throw new Error("VK не сохранил фото");
		return `photo${photo.owner_id}_${photo.id}`;
	}

	if (!uploaded?.file) throw new Error("VK не вернул file вложения");
	const saved = await vkApi<{
		type?: string;
		doc?: { id: number; owner_id: number };
		audio_message?: { id: number; owner_id: number };
	}>(token, "docs.save", { file: uploaded.file, title: attachment.fileName });
	const doc = saved.doc ?? saved.audio_message;
	if (!doc) throw new Error("VK не сохранил документ");
	return `${saved.type ?? "doc"}${doc.owner_id}_${doc.id}`;
}

async function sendVkMedia(
	userId: string,
	attachment: MessengerMediaAttachment,
	caption?: string,
): Promise<string | undefined> {
	const token = await resolveVkBotToken();
	if (!token) throw new Error("Токен VK-бота не задан в БД");

	const attachmentString = await vkUploadAttachment(token, userId, attachment);
	const messageId = await vkApi<number>(token, "messages.send", {
		user_id: userId,
		random_id: Math.floor(Math.random() * 2 ** 31),
		message: caption ?? "",
		attachment: attachmentString,
	});
	logger.info("messenger.send.ok", {
		messenger: "vk",
		userId,
		attempt: 1,
		media: attachment.kind,
	});
	return String(messageId);
}

/** Отправка фото/файла пользователю мессенджера (Bot API sendPhoto/
 * sendDocument для Telegram, uploads+attachments для MAX и VK). caption — опциональная
 * подпись, как text у sendMessengerMessage. */
export async function sendMessengerMediaMessage(
	messenger: Messenger,
	userId: string,
	attachment: MessengerMediaAttachment,
	caption?: string,
): Promise<string | undefined> {
	if (messenger === "telegram") {
		return sendTelegramMedia(userId, attachment, caption);
	}
	if (messenger === "vk") {
		return sendVkMedia(userId, attachment, caption);
	}
	return sendMaxMedia(userId, attachment, caption);
}

/** Отправка одного сообщения пользователю мессенджера с обработкой 429. */
export async function sendMessengerMessage(
	messenger: Messenger,
	userId: string,
	text: string,
	buttons?: MessengerButton[][],
): Promise<string | undefined> {
	if (messenger === "telegram") return sendTelegram(userId, text, buttons);
	if (messenger === "vk") return sendVk(userId, text, buttons);
	return sendMax(userId, text, buttons);
}

async function editTelegramMessage(
	userId: string,
	externalId: string,
	text: string,
): Promise<void> {
	const token = await resolveTelegramBotToken();
	if (!token) throw new Error("Токен Telegram-бота не задан в БД");

	let withMarkdown = true;
	for (let attempt = 1; attempt <= 2; attempt++) {
		const res = await telegramFetch(
			`${telegramApiRoot}/bot${token}/editMessageText`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					chat_id: userId,
					message_id: Number(externalId),
					text,
					...(withMarkdown ? { parse_mode: "Markdown" } : {}),
				}),
			},
		);
		const json = (await res.json()) as {
			ok: boolean;
			description?: string;
		};
		if (json.ok) return;
		// Внешнее редактирование могло пройти, а локальная запись — нет. При
		// повторе Telegram сообщает "not modified"; считаем это успехом, чтобы
		// API смог синхронизировать локальный текст.
		if (/message is not modified/i.test(json.description ?? "")) return;
		if (
			res.status === 400 &&
			withMarkdown &&
			/parse entities/i.test(json.description ?? "")
		) {
			withMarkdown = false;
			continue;
		}
		throw new Error(json.description ?? `Telegram HTTP ${res.status}`);
	}
}

async function editMaxMessage(externalId: string, text: string): Promise<void> {
	const token = await resolveMaxBotToken();
	if (!token) throw new Error("Токен MAX-бота не задан в БД");

	let withMarkdown = true;
	for (let attempt = 1; attempt <= 2; attempt++) {
		const url = new URL("https://platform-api2.max.ru/messages");
		url.searchParams.set("message_id", externalId);
		const res = await fetchWithCa(
			url,
			{
				method: "PUT",
				headers: { "Content-Type": "application/json", Authorization: token },
				body: JSON.stringify({
					text,
					...(withMarkdown ? { format: "markdown" } : {}),
				}),
			},
			RUSSIAN_TRUSTED_ROOT_CA,
		);
		const json = (await res.json().catch(() => null)) as {
			success?: boolean;
			message?: string;
		} | null;
		if (res.ok && json?.success !== false) return;
		if (res.status === 400 && withMarkdown) {
			withMarkdown = false;
			continue;
		}
		throw new Error(json?.message ?? `MAX HTTP ${res.status}`);
	}
}

async function editVkMessage(
	userId: string,
	externalId: string,
	text: string,
): Promise<void> {
	const token = await resolveVkBotToken();
	if (!token) throw new Error("Токен VK-бота не задан в БД");

	await vkApi(token, "messages.edit", {
		peer_id: userId,
		message_id: externalId,
		message: text,
	});
}

/** Редактирует ранее отправленное ботом текстовое сообщение. */
export async function editMessengerMessage(
	messenger: Messenger,
	userId: string,
	externalId: string,
	text: string,
): Promise<void> {
	if (messenger === "telegram") {
		await editTelegramMessage(userId, externalId, text);
	} else if (messenger === "vk") {
		await editVkMessage(userId, externalId, text);
	} else {
		await editMaxMessage(externalId, text);
	}
}

async function deleteTelegramMessage(
	userId: string,
	externalId: string,
): Promise<void> {
	const token = await resolveTelegramBotToken();
	if (!token) throw new Error("Токен Telegram-бота не задан в БД");

	const res = await telegramFetch(
		`${telegramApiRoot}/bot${token}/deleteMessage`,
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				chat_id: userId,
				message_id: Number(externalId),
			}),
		},
	);
	const json = (await res.json()) as {
		ok: boolean;
		description?: string;
	};
	if (!json.ok) {
		throw new Error(json.description ?? `Telegram HTTP ${res.status}`);
	}
}

async function deleteMaxMessage(externalId: string): Promise<void> {
	const token = await resolveMaxBotToken();
	if (!token) throw new Error("Токен MAX-бота не задан в БД");

	const url = new URL("https://platform-api2.max.ru/messages");
	url.searchParams.set("message_id", externalId);
	const res = await fetchWithCa(
		url,
		{
			method: "DELETE",
			headers: { Authorization: token },
		},
		RUSSIAN_TRUSTED_ROOT_CA,
	);
	const json = (await res.json().catch(() => null)) as {
		success?: boolean;
		message?: string;
	} | null;
	if (!res.ok || json?.success === false) {
		throw new Error(json?.message ?? `MAX HTTP ${res.status}`);
	}
}

async function deleteVkMessage(externalId: string): Promise<void> {
	const token = await resolveVkBotToken();
	if (!token) throw new Error("Токен VK-бота не задан в БД");

	await vkApi(token, "messages.delete", {
		message_ids: externalId,
		delete_for_all: 1,
	});
}

/** Удаляет ранее отправленное ботом сообщение у клиента. */
export async function deleteMessengerMessage(
	messenger: Messenger,
	userId: string,
	externalId: string,
): Promise<void> {
	if (messenger === "telegram") {
		await deleteTelegramMessage(userId, externalId);
	} else if (messenger === "vk") {
		await deleteVkMessage(externalId);
	} else {
		await deleteMaxMessage(externalId);
	}
}

/**
 * apps/tg-bot забирает апдейты сам (long polling, apps/tg-bot/src/polling.ts),
 * а getUpdates не работает, пока у бота выставлен вебхук, — поэтому вместо
 * setWebhook снимаем его. Накопившиеся апдейты не сбрасываем.
 */
async function disableTelegramWebhook(): Promise<void> {
	const token = await resolveTelegramBotToken();
	if (!token) throw new Error("Токен Telegram-бота не задан в БД");

	const res = await telegramFetch(
		`${telegramApiRoot}/bot${token}/deleteWebhook`,
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ drop_pending_updates: false }),
		},
	);
	const json = (await res.json()) as { ok: boolean; description?: string };
	if (!json.ok) {
		throw new Error(json.description ?? `Telegram HTTP ${res.status}`);
	}
}

async function setMaxWebhook(): Promise<void> {
	const token = await resolveMaxBotToken();
	const webhookUrl = process.env.MAX_WEBHOOK_URL;
	if (!token) throw new Error("Токен MAX-бота не задан в БД");
	if (!webhookUrl) throw new Error("MAX_WEBHOOK_URL не задан");

	const url = `${webhookUrl.replace(/\/$/, "")}`;
	const res = await fetchWithCa(
		new URL("https://platform-api2.max.ru/subscriptions"),
		{
			method: "POST",
			headers: { "Content-Type": "application/json", Authorization: token },
			body: JSON.stringify({ url }),
		},
		RUSSIAN_TRUSTED_ROOT_CA,
	);
	if (!res.ok) {
		const json = (await res.json().catch(() => null)) as {
			message?: string;
		} | null;
		throw new Error(json?.message ?? `MAX HTTP ${res.status}`);
	}
}

/**
 * ID сообщества, которому принадлежит ключ доступа: с community-токеном
 * groups.getById без параметров возвращает именно это сообщество.
 */
async function fetchVkGroupId(token: string): Promise<number> {
	const groups = await vkApi<Array<{ id: number }>>(
		token,
		"groups.getById",
		{},
	);
	const group = groups[0];
	if (!group) {
		throw new Error(
			"VK не вернул сообщество по токену — проверьте, что это ключ доступа сообщества",
		);
	}
	return group.id;
}

/**
 * Callback API ВКонтакте: регистрируем наш сервер на события message_new/
 * message_event. Само подтверждение сервера (событие confirmation) vk-bot
 * обслуживает сам — код подтверждения он запрашивает у VK в момент первого
 * вызова (см. apps/vk-bot/src/server.ts), поэтому здесь оно не нужно.
 */
async function setVkWebhook(): Promise<void> {
	const token = await resolveVkBotToken();
	const webhookUrl = process.env.VK_WEBHOOK_URL;
	if (!token) throw new Error("Токен VK-бота не задан в БД");
	if (!webhookUrl) throw new Error("VK_WEBHOOK_URL не задан");

	const groupId = await fetchVkGroupId(token);
	const url = webhookUrl.replace(/\/$/, "");

	// Повторная активация не должна плодить серверы: если наш URL уже
	// зарегистрирован — просто обновляем типы событий на нём.
	const servers = await vkApi<{
		items?: Array<{ id: number; url?: string; status?: string }>;
	}>(token, "groups.getCallbackServers", { group_id: groupId });
	const existing = servers.items?.find((server) => server.url === url);

	let serverId = existing?.id;
	if (!serverId) {
		const added = await vkApi<{ server_id?: number }>(
			token,
			"groups.addCallbackServer",
			{ group_id: groupId, url, title: "psi-opora vk-bot" },
		);
		serverId = added.server_id;
	}
	if (!serverId) throw new Error("VK не вернул server_id callback-сервера");

	await vkApi(token, "groups.setCallbackSettings", {
		group_id: groupId,
		server_id: serverId,
		message_new: 1,
		message_event: 1,
		api_version: VK_API_VERSION,
	});
}

/**
 * Настраивает доставку апдейтов бота — вызывается автоматически при
 * активации канала в Контакт-центре (packages/api/src/routers/bot-connector).
 * MAX/VK: вебхук на наш деплой (`MAX_WEBHOOK_URL`/`VK_WEBHOOK_URL`).
 * Telegram: бот работает через long polling, поэтому вебхук, наоборот, снимается.
 */
export async function setMessengerWebhook(messenger: Messenger): Promise<void> {
	if (messenger === "telegram") await disableTelegramWebhook();
	else if (messenger === "vk") await setVkWebhook();
	else await setMaxWebhook();
}

async function fetchTelegramUsername(): Promise<string> {
	const token = await resolveTelegramBotToken();
	if (!token) throw new Error("Токен Telegram-бота не задан в БД");

	const res = await telegramFetch(`${telegramApiRoot}/bot${token}/getMe`);
	const json = (await res.json().catch(() => null)) as {
		ok?: boolean;
		description?: string;
		result?: { username?: string };
	} | null;
	if (!json?.ok) {
		throw new Error(json?.description ?? `Telegram HTTP ${res.status}`);
	}
	const username = json.result?.username?.trim();
	if (!username) throw new Error("Telegram не вернул username бота");
	return username;
}

async function fetchMaxUsername(): Promise<string> {
	const token = await resolveMaxBotToken();
	if (!token) throw new Error("Токен MAX-бота не задан в БД");

	const res = await fetchWithCa(
		new URL("https://platform-api2.max.ru/me"),
		{ headers: { Authorization: token } },
		RUSSIAN_TRUSTED_ROOT_CA,
	);
	const json = (await res.json().catch(() => null)) as {
		username?: string;
		message?: string;
	} | null;
	if (!res.ok) {
		throw new Error(json?.message ?? `MAX HTTP ${res.status}`);
	}
	const username = json?.username?.trim();
	if (!username) throw new Error("MAX не вернул username бота");
	return username;
}

/**
 * Username бота из самого мессенджера (Telegram getMe / MAX GET /me) по
 * токену из bot_connectors. Нужен дашборду, чтобы собрать ссылку-диплинк
 * `?start=<кодовое слово>` для кампаний: в схеме БД отдельного поля под
 * username нет, значение кэшируется в bot_texts (TG_BOT_USERNAME_KEY /
 * MAX_BOT_USERNAME_KEY) и может быть поправлено вручную.
 */
/** Короткий адрес сообщества (screen_name) — для ссылок vk.me/<screen>?ref=...
 * аналог username бота в Telegram/MAX. */
async function fetchVkUsername(): Promise<string> {
	const token = await resolveVkBotToken();
	if (!token) throw new Error("Токен VK-бота не задан в БД");

	const groups = await vkApi<Array<{ screen_name?: string }>>(
		token,
		"groups.getById",
		{},
	);
	const screenName = groups[0]?.screen_name?.trim();
	if (!screenName) throw new Error("VK не вернул короткий адрес сообщества");
	return screenName;
}

export async function resolveMessengerBotUsername(
	messenger: Messenger,
): Promise<string> {
	if (messenger === "telegram") return fetchTelegramUsername();
	if (messenger === "vk") return fetchVkUsername();
	return fetchMaxUsername();
}
