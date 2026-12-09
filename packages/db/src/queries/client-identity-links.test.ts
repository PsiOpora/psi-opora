import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import type { Database } from "../client.types";
import {
	listAllIdentityLinks,
	listGroupIdentities,
	mergeClientIdentities,
	resolveCanonicalIdentity,
	unmergeClientIdentity,
} from "./client-identity-links";

test.each([
	["1", /самим собой/],
	["2", /одного мессенджера/],
])(
	"не объединяет два аккаунта одного мессенджера (%s)",
	async (intoUserId, error) => {
		await expect(
			mergeClientIdentities({} as Database, {
				messenger: "telegram",
				userId: "1",
				intoMessenger: "telegram",
				intoUserId,
			}),
		).rejects.toThrow(error);
	},
);

// Use a disposable PostgreSQL database; all fixtures live in a unique schema.
const url = process.env.IDENTITY_LINKS_TEST_DATABASE_URL;
describe.skipIf(!url)("связи клиентов (PostgreSQL)", () => {
	if (!url) return;
	const schema = `identity_test_${crypto.randomUUID().replaceAll("-", "")}`;
	const client = postgres(url, { connection: { search_path: schema } });
	const db = drizzle(client);

	beforeAll(async () => {
		await client`CREATE SCHEMA ${client(schema)}`;
		await client.unsafe(
			await readFile(
				new URL("../../migrations/0034_sharp_sleepwalker.sql", import.meta.url),
				"utf8",
			),
		);
	});

	afterAll(async () => {
		await client`DROP SCHEMA ${client(schema)} CASCADE`;
		await client.end();
	});

	test("изолирует неоднозначную группу во всех чтениях до расцепления", async () => {
		await client`INSERT INTO client_identity_links (id, messenger, user_id, primary_messenger, primary_user_id) VALUES
			('max:a', 'max', 'a', 'telegram', 'ambiguous'),
			('max:b', 'max', 'b', 'telegram', 'ambiguous'),
			('whatsapp-personal:c', 'whatsapp-personal', 'c', 'telegram', 'ambiguous'),
			('max:valid', 'max', 'valid', 'telegram', 'valid'),
			('telegram:legacy', 'telegram', 'legacy', 'telegram', 'valid')`;
		for (const identity of [
			{ messenger: "max", userId: "a" },
			{ messenger: "max", userId: "b" },
			{ messenger: "whatsapp-personal", userId: "c" },
			{ messenger: "telegram", userId: "ambiguous" },
			{ messenger: "telegram", userId: "legacy" },
		]) {
			expect(
				await resolveCanonicalIdentity(db, identity.messenger, identity.userId),
			).toEqual(identity);
			expect(
				await listGroupIdentities(db, identity.messenger, identity.userId),
			).toEqual([identity]);
		}
		const validGroup = [
			{ messenger: "telegram", userId: "valid" },
			{ messenger: "max", userId: "valid" },
		];
		expect(await listGroupIdentities(db, "max", "valid")).toEqual(validGroup);
		expect((await listAllIdentityLinks(db)).map((link) => link.id)).toEqual([
			"max:valid",
		]);
		await expect(
			mergeClientIdentities(db, {
				messenger: "max",
				userId: "a",
				intoMessenger: "telegram",
				intoUserId: "other",
			}),
		).rejects.toThrow(/сначала расцепите/);

		await unmergeClientIdentity(db, "max", "b");
		expect(await resolveCanonicalIdentity(db, "max", "a")).toEqual({
			messenger: "telegram",
			userId: "ambiguous",
		});
		expect(await listGroupIdentities(db, "telegram", "ambiguous")).toHaveLength(
			3,
		);
		expect((await listAllIdentityLinks(db)).map((link) => link.id)).toContain(
			"max:a",
		);
	});

	test("переносит каналы под корень цели и запрещает разворот связи", async () => {
		await mergeClientIdentities(db, {
			messenger: "max",
			userId: "move",
			intoMessenger: "telegram",
			intoUserId: "move",
		});
		await expect(
			mergeClientIdentities(db, {
				messenger: "telegram",
				userId: "move",
				intoMessenger: "max",
				intoUserId: "move",
			}),
		).rejects.toThrow(/сначала расцепите/);
		await mergeClientIdentities(db, {
			messenger: "whatsapp-personal",
			userId: "root",
			intoMessenger: "telegram-personal",
			intoUserId: "root",
		});
		const root = await mergeClientIdentities(db, {
			messenger: "telegram",
			userId: "move",
			intoMessenger: "whatsapp-personal",
			intoUserId: "root",
		});
		expect(root).toEqual({ messenger: "telegram-personal", userId: "root" });
		expect(await resolveCanonicalIdentity(db, "max", "move")).toEqual(root);
		expect(
			await listGroupIdentities(db, root.messenger, root.userId),
		).toHaveLength(4);
	});

	test("две конкурирующие записи в одну пустую группу: проходит только одна", async () => {
		const locked = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const blocker = client.begin(async (tx) => {
			await tx`LOCK TABLE client_identity_links IN SHARE ROW EXCLUSIVE MODE`;
			locked.resolve();
			await release.promise;
		});
		await locked.promise;
		const merges = Promise.allSettled(
			["race-a", "race-b"].map((userId) =>
				mergeClientIdentities(db, {
					messenger: "max",
					userId,
					intoMessenger: "telegram",
					intoUserId: "race",
				}),
			),
		);
		let waiting = 0;
		try {
			for (let attempt = 0; attempt < 100 && waiting < 2; attempt++) {
				const [row] = await client`SELECT count(*)::int AS waiting FROM pg_locks
					WHERE relation = 'client_identity_links'::regclass AND NOT granted`;
				waiting = row?.waiting ?? 0;
				if (waiting < 2) await Bun.sleep(10);
			}
		} finally {
			release.resolve();
			await blocker;
		}
		const results = await merges;
		expect(waiting).toBe(2);
		expect(
			results.filter((result) => result.status === "fulfilled"),
		).toHaveLength(1);
		const failed = results.find((result) => result.status === "rejected");
		expect(failed?.reason.message).toMatch(/одного мессенджера/);
		expect(await listGroupIdentities(db, "telegram", "race")).toHaveLength(2);
	});
});
