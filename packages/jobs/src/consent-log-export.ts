import { Readable } from "node:stream";
import { env } from "@psi-opora/config";
import {
	type ConsentEvent,
	listPendingConsentEvents,
	markConsentEventsExported,
} from "@psi-opora/db/queries";
import * as ftp from "basic-ftp";

/**
 * Ежедневная выгрузка юридически значимого журнала согласий на FTP сайта.
 * Источник истины — append-only таблица consent_events. Файл на FTP — копия
 * для юридического/операционного доступа; строки помечаются exportedAt только
 * после успешной загрузки, поэтому сбой сети не прячет их из следующего файла.
 */

export interface ConsentLogFtpConfig {
	host: string;
	user: string;
	password: string;
	port: number;
	directory: string;
	secure: boolean;
}

export function resolveConsentLogFtpConfig(): ConsentLogFtpConfig | null {
	const host = env.CONSENT_LOG_FTP_HOST?.trim();
	const user = env.CONSENT_LOG_FTP_USER?.trim();
	const password = env.CONSENT_LOG_FTP_PASSWORD;
	if (!host || !user || !password) return null;
	return {
		host,
		user,
		password,
		port: env.CONSENT_LOG_FTP_PORT,
		directory: env.CONSENT_LOG_FTP_DIRECTORY.trim() || "/",
		secure: ["1", "true", "yes"].includes(
			(env.CONSENT_LOG_FTP_SECURE ?? "").trim().toLowerCase(),
		),
	};
}

function csvValue(value: string | null | undefined): string {
	const text = value ?? "";
	return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

const CSV_HEADERS = [
	"id",
	"consent_type",
	"action",
	"consented_at",
	"messenger",
	"user_id",
	"flow",
	"source",
	"campaign",
	"purpose",
	"text_version",
	"confirm_action",
	"created_at",
] as const;

export function consentEventsToCsv(events: ConsentEvent[]): string {
	// BOM помогает Excel корректно открыть UTF-8 с русскими целями обработки.
	const rows = events.map((event) =>
		[
			event.id,
			event.consentType,
			event.action,
			event.consentedAt.toISOString(),
			event.messenger,
			event.userId,
			event.flow,
			event.source,
			event.campaign,
			event.purpose,
			event.textVersion,
			event.confirmAction,
			event.createdAt.toISOString(),
		]
			.map(csvValue)
			.join(","),
	);
	return `\uFEFF${CSV_HEADERS.join(",")}\r\n${rows.join("\r\n")}\r\n`;
}

function mskDateKey(now: Date): string {
	const parts = new Intl.DateTimeFormat("en-US", {
		timeZone: "Europe/Moscow",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).formatToParts(now);
	const get = (type: string) =>
		parts.find((part) => part.type === type)?.value ?? "";
	return `${get("year")}-${get("month")}-${get("day")}`;
}

export function consentLogFileName(now: Date): string {
	return `consent-events-${mskDateKey(now)}-${crypto.randomUUID()}.csv`;
}

/** Загружает CSV в каталог FTP. Отдельная функция нужна и для тестов. */
export async function uploadConsentLogToFtp(
	config: ConsentLogFtpConfig,
	fileName: string,
	csv: string,
): Promise<void> {
	const client = new ftp.Client(30_000);
	// verbose специально не включаем: журнал не должен даже случайно содержать
	// детали подключения/каталогов боевого FTP в общих логах воркера.
	try {
		await client.access({
			host: config.host,
			user: config.user,
			password: config.password,
			port: config.port,
			secure: config.secure,
		});
		if (config.directory !== "/") {
			await client.ensureDir(config.directory);
		}
		await client.uploadFrom(Readable.from([csv]), fileName);
	} finally {
		client.close();
	}
}

export interface ExportConsentLogResult {
	status: "disabled" | "empty" | "uploaded";
	exported: number;
	fileName?: string;
}

export interface ExportConsentLogDeps {
	config?: ConsentLogFtpConfig | null;
	now?: Date;
	listEvents?: typeof listPendingConsentEvents;
	markExported?: typeof markConsentEventsExported;
	upload?: typeof uploadConsentLogToFtp;
}

/**
 * Выгружает все ещё не отмеченные события одним CSV. Повторный запуск в тот
 * же день перезаписывает файл тем же именем — это безопасно, потому что до
 * успешной загрузки exportedAt не проставляется, а после успешной в файл
 * попадают только новые строки (старые уже не pending).
 */
export async function exportConsentLogToFtp(
	deps: ExportConsentLogDeps = {},
): Promise<ExportConsentLogResult> {
	const config =
		deps.config !== undefined ? deps.config : resolveConsentLogFtpConfig();
	if (!config) {
		console.warn(
			"[consent-log] FTP не настроен (CONSENT_LOG_FTP_*), выгрузка пропущена",
		);
		return { status: "disabled", exported: 0 };
	}

	if (env.NODE_ENV === "production" && !config.secure) {
		throw new Error(
			"Для выгрузки согласий в production требуется CONSENT_LOG_FTP_SECURE=true",
		);
	}
	const listEvents = deps.listEvents ?? listPendingConsentEvents;
	const markExported = deps.markExported ?? markConsentEventsExported;
	const upload = deps.upload ?? uploadConsentLogToFtp;
	const now = deps.now ?? new Date();
	const events = await listEvents(50_000);
	if (events.length === 0) return { status: "empty", exported: 0 };

	const fileName = consentLogFileName(now);
	await upload(config, fileName, consentEventsToCsv(events));
	await markExported(
		events.map((event) => event.id),
		now,
	);
	console.log(
		`[consent-log] выгружено событий: ${events.length} → ${fileName}`,
	);
	return { status: "uploaded", exported: events.length, fileName };
}
