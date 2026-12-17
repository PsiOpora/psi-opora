import { describe, expect, test } from "bun:test";
import type { ConsentEvent } from "@psi-opora/db/queries";

process.env.POSTGRES_URL ||= "postgres://localhost:1/postgres";

const { consentEventsToCsv, consentLogFileName, exportConsentLogToFtp } =
	await import("./consent-log-export");

const config = {
	host: "ftp.example.test",
	user: "u",
	password: "p",
	port: 21,
	directory: "/",
	secure: false,
};

function event(overrides: Partial<ConsentEvent> = {}): ConsentEvent {
	return {
		id: "e1",
		consentType: "pdn",
		action: "granted",
		consentedAt: new Date("2026-12-16T10:00:00.000Z"),
		messenger: "telegram",
		userId: "123",
		flow: "consult",
		source: "vk",
		campaign: null,
		purpose: "обработка заявки, связь",
		textVersion: "pdn_v1_test",
		confirmAction: "consent_agree",
		createdAt: new Date("2026-12-16T10:00:01.000Z"),
		exportedAt: null,
		...overrides,
	};
}

describe("consent log export", () => {
	test("CSV содержит заголовок, экранирует запятые и кавычки", () => {
		const csv = consentEventsToCsv([
			event({ purpose: 'цель с "кавычками", и запятой' }),
		]);
		expect(csv).toContain("consent_type,action,consented_at");
		expect(csv).toContain('"цель с ""кавычками"", и запятой"');
		expect(csv).toContain("2026-12-16T10:00:00.000Z");
	});

	test("имя файла — дата по Москве", () => {
		const now = new Date("2026-12-16T21:30:00.000Z");
		const name = consentLogFileName(now);
		expect(name).toMatch(/^consent-events-2026-12-17-[\da-f-]+\.csv$/);
		expect(consentLogFileName(now)).not.toBe(name);
	});

	test("после успешной загрузки события помечаются exported", async () => {
		const calls: string[] = [];
		const marked: string[][] = [];
		const result = await exportConsentLogToFtp({
			config,
			now: new Date("2026-12-17T00:40:00.000Z"),
			listEvents: async () => [event()],
			upload: async (_config, fileName) => {
				calls.push(fileName);
			},
			markExported: async (ids) => {
				marked.push([...ids]);
			},
		});
		expect(result).toEqual({
			status: "uploaded",
			exported: 1,
			fileName: calls[0],
		});
		expect(calls).toHaveLength(1);
		expect(marked).toEqual([["e1"]]);
	});

	test("при ошибке FTP события не помечаются и попадут в следующий файл", async () => {
		let marked = false;
		await expect(
			exportConsentLogToFtp({
				config,
				listEvents: async () => [event()],
				upload: async () => {
					throw new Error("ftp down");
				},
				markExported: async () => {
					marked = true;
				},
			}),
		).rejects.toThrow("ftp down");
		expect(marked).toBe(false);
	});

	test("пустой журнал не создаёт пустой файл", async () => {
		let uploaded = false;
		const result = await exportConsentLogToFtp({
			config,
			listEvents: async () => [],
			upload: async () => {
				uploaded = true;
			},
			markExported: async () => {},
		});
		expect(result.status).toBe("empty");
		expect(uploaded).toBe(false);
	});
});
