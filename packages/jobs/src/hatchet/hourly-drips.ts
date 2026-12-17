import { CreateTaskWorkflow } from "@hatchet-dev/typescript-sdk/v1";
import { createRedisClient, retryConsentEvents } from "@psi-opora/bot-core";
import { sendGuideFollowUps } from "../guide-follow-ups";
import { runSteps } from "./run-steps";

/**
 * Почасовой follow-up по кампаниям гайдов (bot_guide_campaigns): раз в час
 * достаточно, т.к. задержка задаётся в днях (campaign.followUpDelayDays),
 * см. sendGuideFollowUps в guide-follow-ups.ts.
 */
export const hourlyDrips = CreateTaskWorkflow({
	name: "hourly-drips",
	// Сдвиг от "0 * * * *" — чтобы не стартовать в ту же минуту, что остальные
	// почасовые/суточные крон-задачи.
	on: { cron: "5 * * * *" },
	retries: 0,
	executionTimeout: "20m",
	fn: async () =>
		runSteps({
			consentEvents: async () => {
				await retryConsentEvents(createRedisClient());
				return {};
			},
			guideFollowUps: async () => ({ ...(await sendGuideFollowUps()) }),
		}),
});
