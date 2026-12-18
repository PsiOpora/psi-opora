import { decode, encode } from "@msgpack/msgpack";

/**
 * Фрейминг протокола MAX/OneMe: 10-байтовый заголовок + MessagePack-пейлоад.
 * Раскладка байтов сведена из двух независимых разборов (koval01/analysis.md
 * и PronikFire/Max-API-Guide) — оба описывают один и тот же 10-байтовый
 * заголовок, но по-разному режут последние 4 байта (koval01: единое
 * 4-байтовое payload_len, где старший байт — флаг LZ4-сжатия; PronikFire:
 * отдельный байт `cof` + 3-байтовая длина) — это одна и та же раскладка байт
 * в байт, ниже используется вариант PronikFire как более явный.
 */
export const HEADER_LENGTH = 10;

/** cmd: 0 — запрос (клиент→сервер), 1 — ответ, 3 — ошибка. */
export type FrameCommand = 0 | 1 | 3;

export interface FrameHeader {
	version: number;
	cmd: FrameCommand;
	seq: number;
	opcode: number;
	/** LZ4-сжатие пейлоада — по разбору применяется только при payload > 32
	 * байт; для логина не ожидается, но флаг всё равно разбираем. */
	compressed: boolean;
	payloadLength: number;
}

/** Версия протокола — "допустимый диапазон 5–10" по разбору koval01, берём
 * верхнюю границу диапазона. */
const PROTOCOL_VERSION = 10;

export function encodeHeader(header: {
	cmd: FrameCommand;
	seq: number;
	opcode: number;
	payloadLength: number;
	compressed?: boolean;
}): Buffer {
	const buf = Buffer.alloc(HEADER_LENGTH);
	buf.writeUInt8(PROTOCOL_VERSION, 0);
	buf.writeUInt8(header.cmd, 1);
	buf.writeUInt16BE(header.seq, 2);
	buf.writeUInt16BE(header.opcode, 4);
	buf.writeUInt8(header.compressed ? 1 : 0, 6);
	buf.writeUIntBE(header.payloadLength, 7, 3);
	return buf;
}

export function decodeHeader(buf: Buffer): FrameHeader {
	if (buf.length < HEADER_LENGTH) {
		throw new Error(`Заголовок MAX короче ${HEADER_LENGTH} байт`);
	}
	return {
		version: buf.readUInt8(0),
		cmd: buf.readUInt8(1) as FrameCommand,
		seq: buf.readUInt16BE(2),
		opcode: buf.readUInt16BE(4),
		compressed: buf.readUInt8(6) !== 0,
		payloadLength: buf.readUIntBE(7, 3),
	};
}

export function encodeFrame(
	header: { cmd: FrameCommand; seq: number; opcode: number },
	payload: Record<string, unknown>,
): Buffer {
	// useBigInt64 нужен для точной передачи bigint-ID MAX, но с этой опцией
	// msgpack переводит обычные JS number больше uint32 (например
	// `cid: Date.now()` в MSG_SEND, см. relay.ts) в float64. Поэтому заранее
	// переводим в bigint только такие целые number: маленькие числа остаются
	// компактными MessagePack integer, а bigint/большие timestamp уходят
	// точным int64/uint64.
	const body = Buffer.from(
		encode(prepareIntegersForBigInt64(payload), { useBigInt64: true }),
	);
	const headerBuf = encodeHeader({ ...header, payloadLength: body.length });
	return Buffer.concat([headerBuf, body]);
}

const MAX_MSGPACK_UINT64 = (1n << 64n) - 1n;
const MIN_MSGPACK_INT64 = -(1n << 63n);

function prepareIntegersForBigInt64(value: unknown): unknown {
	if (typeof value === "bigint") {
		if (value > MAX_MSGPACK_UINT64 || value < MIN_MSGPACK_INT64) {
			throw new Error("bigint вне диапазона MessagePack int64/uint64");
		}
		return value;
	}
	if (
		typeof value === "number" &&
		Number.isSafeInteger(value) &&
		(value >= 0x1_0000_0000 || value < -0x8000_0000)
	) {
		return BigInt(value);
	}
	if (Array.isArray(value)) return value.map(prepareIntegersForBigInt64);
	if (
		value === null ||
		typeof value !== "object" ||
		value instanceof Uint8Array
	) {
		return value;
	}
	return Object.fromEntries(
		Object.entries(value as Record<string, unknown>).map(([key, item]) => [
			key,
			prepareIntegersForBigInt64(item),
		]),
	);
}

/**
 * По разбору koval01 часть ответов несёт 2-байтовый префикс перед самой
 * MessagePack-мапой (например `0xf0 0xa0` у ответа на SESSION_INIT, `0xf3
 * 0xa7` у ответа на AUTH_REQUEST) — судя по всему, артефакт конкретной
 * версии клиента/сервера, разобранной автором гиста, а не задокументированное
 * поведение. Пробуем декодировать пейлоад как есть; если MessagePack-парсер
 * падает — пробуем ещё раз, отступив 2 байта. Если во время живой проверки
 * протокола выяснится другое смещение или что префикса нет вовсе — менять
 * только эту функцию, вызывающий код (client.ts) о префиксе не знает.
 */
export function decodePayload(payload: Uint8Array): Record<string, unknown> {
	// Кадр с нулевой длиной — валидный пустой пакет (kolibri-net
	// protocol/codec.rs::decode), например PING от сервера. MessagePack-декодер
	// на пустом буфере падает с «Out of bounds access».
	if (payload.length === 0) return {};
	const decodeAndNormalize = (value: Uint8Array) =>
		normalizeBigInts(
			decode(value, { useBigInt64: true, mapKeyConverter: convertMapKey }),
		) as Record<string, unknown>;
	try {
		return decodeAndNormalize(payload);
	} catch (err) {
		if (payload.length > 2) {
			try {
				return decodeAndNormalize(payload.subarray(2));
			} catch {
				// ниже пробрасываем исходную ошибку — она информативнее для отладки
			}
		}
		throw err;
	}
}

/**
 * MAX кладёт 64-битные идентификаторы и в ключи мап (например ответ LOGIN,
 * opcode 19, с мапами по chatId/userId). С useBigInt64 такие ключи приходят
 * bigint, а дефолтный конвертер @msgpack/msgpack на них падает с «The type of
 * key must be string or number but bigint». Ключ JS-объекта всё равно строка,
 * поэтому переводим bigint в десятичную строку — так же, как значения в
 * normalizeBigInts.
 */
function convertMapKey(key: unknown): string | number {
	if (typeof key === "string" || typeof key === "number") return key;
	if (typeof key === "bigint") return key.toString();
	throw new Error(`Неподдерживаемый тип ключа MessagePack-мапы: ${typeof key}`);
}

function normalizeBigInts(value: unknown): unknown {
	if (typeof value === "bigint") return value.toString();
	if (Array.isArray(value)) return value.map(normalizeBigInts);
	if (
		value instanceof Uint8Array ||
		value === null ||
		typeof value !== "object" ||
		Object.getPrototypeOf(value) !== Object.prototype
	) {
		return value;
	}
	return Object.fromEntries(
		Object.entries(value as Record<string, unknown>).map(([key, item]) => [
			key,
			normalizeBigInts(item),
		]),
	);
}
