import { serve } from "@hono/node-server";
import { resolveBitrixApi } from "@psi-opora/bitrix-client";
import {
	type ConsultationSession,
	createBotBackgroundQueue,
	createRedisClient,
	createRedisStorage,
	resolveVkBotToken,
	warmScenarioTexts,
} from "@psi-opora/bot-core";
import { env } from "@psi-opora/config";
import {
	enqueueBotBackgroundTask,
	isHatchetConfigured,
} from "@psi-opora/jobs/bot-background";
import { flushTelemetry, initTelemetry } from "@psi-opora/telemetry";
import { Hono } from "hono";
import { createVkBot } from "./bot";
import type { VkUpdate } from "./vk-api";

initTelemetry("vk-bot");

const redis = createRedisClient();
const storage = createRedisStorage<ConsultationSession>(redis);
// resolveBitrixApi(undefined) откатывается на DASHBOARD_BITRIX_WEBHOOK_URL,
// который для imconnector.* не подходит (нужен OAuth) — поэтому передаём
// bitrixApi только когда BITRIX_MEMBER_ID реально задан.
const bitrixApi = env.BITRIX_MEMBER_ID
	? resolveBitrixApi(env.BITRIX_MEMBER_ID)
	: undefined;
const token = await resolveVkBotToken();
// Не ждём: первый /start подхватит уже идущую загрузку, а не начнёт свою.
void warmScenarioTexts();
// Открытая линия, обогащение CRM и триаж — в фоне, ответ клиенту их не ждёт;
// без Hatchet (локальная разработка) задачи выполняются прямо в процессе.
const background = createBotBackgroundQueue({
	bitrixApi: bitrixApi ?? undefined,
	enqueue: isHatchetConfigured() ? enqueueBotBackgroundTask : undefined,
});
const bot = createVkBot({
	background,
	storage,
	redis,
	bitrixApi: bitrixApi ?? undefined,
	token,
});

/**
 * Код подтверждения Callback API выдаёт VK (Управление → Работа с API →
 * Callback API), и сервер обязан вернуть его на событие confirmation.
 * В БД он не нужен: запрашиваем у VK в момент первого подтверждения
 * (groups.getCallbackConfirmationCode) и кэшируем на время жизни процесса.
 */
const confirmationCodes = new Map<number, string>();

const app = new Hono();
app.get("/api/webhook", (c) => c.text("ok"));
app.get("/health", (c) => c.text("ok"));
app.post("/api/webhook", async (c) => {
	const update = (await c.req.json()) as VkUpdate;

	if (update.type === "confirmation") {
		const groupId = update.group_id;
		if (!groupId) return c.text("ok");
		let code = confirmationCodes.get(groupId);
		if (!code) {
			code = await bot.api.getCallbackConfirmationCode(groupId);
			confirmationCodes.set(groupId, code);
		}
		// VK ждёт строку подтверждения как есть, в текстовом виде.
		return c.text(code);
	}

	// VK шлёт повторы, если сервер не ответил «ok» вовремя, поэтому события
	// обрабатываем до ответа, но ответ всегда один и тот же.
	await bot.handleEvent(update);
	return c.text("ok");
});

const port = Number(process.env.PORT ?? 3000);
const server = serve({ fetch: app.fetch, port }, (info) => {
	console.log(`[BOT] vk-bot webhook слушает на :${info.port}`);
});

// При rollout k8s шлёт SIGTERM до SIGKILL — дожидаемся завершения активных
// запросов вместо мгновенного обрыва соединений.
process.on("SIGTERM", () => {
	server.close(async () => {
		// Не теряем фоновые задачи, уже принятые от мессенджера.
		await background.drain(10_000);
		await flushTelemetry();
		process.exit(0);
	});
});
