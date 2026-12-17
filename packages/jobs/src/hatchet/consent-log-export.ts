import {
	ConcurrencyLimitStrategy,
	CreateTaskWorkflow,
} from "@hatchet-dev/typescript-sdk/v1";
import { exportConsentLogToFtp } from "../consent-log-export";

/**
 * Раз в сутки выгружает серверный журнал согласий в CSV на FTP сайта.
 * Время 03:40 МСК (00:40 UTC), сдвинуто от полуночных задач бэкапа.
 */
export const consentLogExport = CreateTaskWorkflow({
	name: "consent-log-export",
	on: { cron: "40 0 * * *" },
	retries: 1,
	executionTimeout: "15m",
	scheduleTimeout: "24h",
	concurrency: {
		expression: "'consent-log-export'",
		maxRuns: 1,
		limitStrategy: ConcurrencyLimitStrategy.GROUP_ROUND_ROBIN,
	},
	fn: async () => {
		await exportConsentLogToFtp();
	},
});
