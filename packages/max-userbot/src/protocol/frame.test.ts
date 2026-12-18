import { describe, expect, test } from "bun:test";
import { decode, encode } from "@msgpack/msgpack";
import {
	decodeHeader,
	decodePayload,
	encodeFrame,
	encodeHeader,
	HEADER_LENGTH,
} from "./frame";
import { decompressLz4Block } from "./lz4";

describe("encodeHeader/decodeHeader", () => {
	test("round-trip сохраняет все поля заголовка", () => {
		const buf = encodeHeader({
			cmd: 0,
			seq: 42,
			opcode: 17,
			payloadLength: 123,
			compressed: false,
		});
		expect(buf.length).toBe(HEADER_LENGTH);

		const header = decodeHeader(buf);
		expect(header).toMatchObject({
			cmd: 0,
			seq: 42,
			opcode: 17,
			payloadLength: 123,
			compressed: false,
		});
	});

	test("флаг сжатия кодируется отдельным байтом", () => {
		const buf = encodeHeader({
			cmd: 1,
			seq: 1,
			opcode: 6,
			payloadLength: 200,
			compressed: true,
		});
		expect(decodeHeader(buf).compressed).toBe(true);
	});

	test("бросает понятную ошибку на слишком коротком буфере", () => {
		expect(() => decodeHeader(Buffer.alloc(4))).toThrow(/короче/);
	});
});

describe("encodeFrame", () => {
	test("кодирует MessagePack-пейлоад с корректной длиной в заголовке", () => {
		const payload = { phone: "+70000000000", type: "START_AUTH" };
		const frame = encodeFrame({ cmd: 0, seq: 1, opcode: 17 }, payload);

		const header = decodeHeader(frame);
		const body = frame.subarray(
			HEADER_LENGTH,
			HEADER_LENGTH + header.payloadLength,
		);
		expect(decode(body)).toEqual(payload);
	});

	test("кодирует clientSessionId как целое, а не float64", () => {
		const clientSessionId = 1_700_000_000_000;
		const frame = encodeFrame(
			{ cmd: 0, seq: 1, opcode: 6 },
			{ clientSessionId },
		);
		const header = decodeHeader(frame);
		const body = frame.subarray(
			HEADER_LENGTH,
			HEADER_LENGTH + header.payloadLength,
		);
		const decoded = decode(body, { useBigInt64: true }) as {
			clientSessionId: bigint;
		};

		expect(typeof decoded.clientSessionId).toBe("bigint");
		expect(decoded.clientSessionId).toBe(BigInt(clientSessionId));
	});

	test("кодирует bigint-ID сообщения точным uint64", () => {
		const messageId = 117_806_853_762_062_226n;
		const frame = encodeFrame(
			{ cmd: 0, seq: 1, opcode: 66 },
			{ messageIds: [messageId] },
		);
		const header = decodeHeader(frame);
		const body = frame.subarray(
			HEADER_LENGTH,
			HEADER_LENGTH + header.payloadLength,
		);

		expect(decode(body, { useBigInt64: true })).toEqual({
			messageIds: [messageId],
		});
	});

	test("не усекает bigint вне диапазона MessagePack int64/uint64", () => {
		expect(() =>
			encodeFrame({ cmd: 0, seq: 1, opcode: 66 }, { messageIds: [1n << 64n] }),
		).toThrow(/вне диапазона/);
		expect(() =>
			encodeFrame({ cmd: 0, seq: 1, opcode: 64 }, { cid: -(1n << 63n) - 1n }),
		).toThrow(/вне диапазона/);
	});

	test("не меняет wire-формат пейлоадов без bigint", () => {
		const payload = {
			chatId: 9_000_000_000_004,
			message: {
				cid: -1_700_000_000_000,
				text: "x",
				elements: [],
			},
			count: 1,
			mode: Uint8Array.from([1, 2, 3]),
		};
		const frame = encodeFrame({ cmd: 0, seq: 1, opcode: 64 }, payload);
		const header = decodeHeader(frame);
		const body = frame.subarray(
			HEADER_LENGTH,
			HEADER_LENGTH + header.payloadLength,
		);

		expect(body).toEqual(Buffer.from(encode(payload)));
	});

	test("кодирует отрицательный cid точным int64, а не float64", () => {
		const cid = -1_700_000_000_000;
		const frame = encodeFrame({ cmd: 0, seq: 1, opcode: 64 }, { cid });
		const header = decodeHeader(frame);
		const body = frame.subarray(
			HEADER_LENGTH,
			HEADER_LENGTH + header.payloadLength,
		);
		const decoded = decode(body, { useBigInt64: true }) as { cid: bigint };

		expect(typeof decoded.cid).toBe("bigint");
		expect(decoded.cid).toBe(BigInt(cid));
	});
});

describe("decodePayload", () => {
	test("пустой пейлоад (например PING от сервера) — пустая мапа", () => {
		expect(decodePayload(new Uint8Array(0))).toEqual({});
	});

	test("разбирает обычный MessagePack-пейлоад без префикса", () => {
		const payload = { token: "abc", codeLength: 6 };
		const encoded = Buffer.from(encode(payload));
		expect(decodePayload(encoded)).toEqual(payload);
	});

	test("разбирает пейлоад с эмпирическим 2-байтовым префиксом (koval01)", () => {
		const payload = { token: "abc" };
		const encoded = Buffer.concat([
			Buffer.from([0xf3, 0xa7]),
			Buffer.from(encode(payload)),
		]);
		expect(decodePayload(encoded)).toEqual(payload);
	});

	test("не теряет точность 64-битных идентификаторов", () => {
		const encoded = Buffer.from(
			encode({ chatId: 9_007_199_254_740_993n }, { useBigInt64: true }),
		);
		expect(decodePayload(encoded)).toEqual({ chatId: "9007199254740993" });
	});

	test("разбирает мапу с 64-битными ключами (ответ LOGIN, opcode 19)", () => {
		// encode() не сериализует JS Map, поэтому мапу с uint64-ключом собираем
		// вручную: fixmap(1) { "chats": fixmap(1) { uint64: { title: "x" } } }.
		const key = Buffer.alloc(9);
		key.writeUInt8(0xcf, 0);
		key.writeBigUInt64BE(9_007_199_254_740_993n, 1);
		const encoded = Buffer.concat([
			Buffer.from([0x81]),
			Buffer.from(encode("chats")),
			Buffer.from([0x81]),
			key,
			Buffer.from(encode({ title: "x" })),
		]);
		expect(decodePayload(encoded)).toEqual({
			chats: { "9007199254740993": { title: "x" } },
		});
	});

	test("бросает исходную ошибку, если ни один вариант не разобрался", () => {
		const garbage = Buffer.from([0xff, 0xff, 0xff, 0xff]);
		expect(() => decodePayload(garbage)).toThrow();
	});
});

describe("decompressLz4Block", () => {
	test("распаковывает raw LZ4 block с перекрывающимся совпадением", () => {
		const compressed = Buffer.from([0x56, ...Buffer.from("hello"), 0x05, 0x00]);
		expect(decompressLz4Block(compressed).toString()).toBe("hellohellohello");
	});

	test("ограничивает размер распакованного payload", () => {
		expect(() =>
			decompressLz4Block(Buffer.from([0x50, ...Buffer.from("hello")]), 4),
		).toThrow(/превышает/);
	});
});
