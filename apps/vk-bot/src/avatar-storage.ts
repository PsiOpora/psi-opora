import { createS3Client, uploadObject } from "@psi-opora/storage";

/**
 * Перезаливка аватара/вложений клиента VK в S3 — аналог apps/max-bot/src/
 * avatar-storage.ts: vk-bot работает как обычный Node.js-сервер в k3s,
 * грузим напрямую. Файлы лежат под префиксами bot/avatar/vk/ и bot/media/vk/.
 */

const AVATAR_PREFIX = "bot/avatar/";

/** Аватары профиля обычно в пределах пары МБ — с запасом. */
export const MAX_AVATAR_SIZE = 5 * 1024 * 1024;

function extensionFor(contentType: string): string {
	if (contentType.includes("png")) return "png";
	if (contentType.includes("webp")) return "webp";
	return "jpg";
}

/** Скачивает и заливает аватар клиента VK в S3, возвращает внутренний путь раздачи. */
export async function uploadVkAvatar(params: {
	bytes: Uint8Array;
	contentType: string;
	userId: number;
}): Promise<{ avatarS3Key: string }> {
	if (
		params.bytes.byteLength === 0 ||
		params.bytes.byteLength > MAX_AVATAR_SIZE
	) {
		throw new Error(
			`некорректный размер аватара: ${params.bytes.byteLength} байт`,
		);
	}

	const { client, bucket } = await createS3Client();
	const key = `${AVATAR_PREFIX}vk/${params.userId}.${extensionFor(params.contentType)}`;

	await uploadObject({
		client,
		bucket,
		key,
		body: params.bytes,
		contentType: params.contentType,
	});

	return { avatarS3Key: key };
}

const MEDIA_PREFIX = "bot/media/";

/** Вложения VK (голосовые/фото/файлы) обычно в пределах пары МБ — с запасом. */
export const MAX_MEDIA_SIZE = 20 * 1024 * 1024;

/** Скачивает и заливает вложение VK (голосовое/фото/файл) в S3, возвращает
 * внутренний ключ (публичный URL строится по id сообщения, см.
 * packages/api/routers/messages). fileName — только для kind="image"/"file". */
export async function uploadVkMedia(params: {
	bytes: Uint8Array;
	contentType: string;
	attachmentId: string;
	fileName?: string;
}): Promise<{ mediaS3Key: string }> {
	if (
		params.bytes.byteLength === 0 ||
		params.bytes.byteLength > MAX_MEDIA_SIZE
	) {
		throw new Error(
			`некорректный размер вложения: ${params.bytes.byteLength} байт`,
		);
	}

	const { client, bucket } = await createS3Client();
	const suffix = params.fileName
		? params.fileName.replace(/[^\p{L}\p{N}._-]+/gu, "_")
		: "audio.mp3";
	const key = `${MEDIA_PREFIX}vk/${params.attachmentId}-${suffix}`;

	await uploadObject({
		client,
		bucket,
		key,
		body: params.bytes,
		contentType: params.contentType,
	});

	return { mediaS3Key: key };
}
