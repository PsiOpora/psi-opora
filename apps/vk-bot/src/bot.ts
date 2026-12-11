import type { RedisClient } from "@psi-opora/bot-core";
import {
	actionLabel,
	applyBookPreorderAction,
	applyBookPreorderText,
	applyScenarioAction,
	applyScenarioText,
	type BitrixApiLike,
	BOOK_PREORDER_ACTIONS,
	type BookPreorderOutput,
	type BotBackgroundQueue,
	bpActionLabel,
	type ConsultationSession,
	claimCallbackClick,
	completeCallbackClick,
	createBotBackgroundQueue,
	decodeStartParam,
	dispatchBookPreorderOutput,
	dispatchScenarioOutput,
	extractYmClientId,
	formatUtmLog,
	type GuideCampaignContext,
	getScenarioTexts,
	handleBookPreorderDripCallback,
	handleGuideDiagnosticRequest,
	handleStageConsentClick,
	loadGuideCampaignContext,
	logBotMessage,
	logSlowUpdate,
	looksLikeConsentRevocation,
	looksLikeDiagnosticConsent,
	matchesBookPreorderStartParam,
	matchesConsultStartParam,
	needsKnownContact,
	parseDripCallback,
	parseStageConsentPayload,
	releaseCallbackClick,
	rememberYandexMetrikaVisitor,
	resolveGuideCampaignStart,
	resolveGuideFile,
	resolveKnownContact,
	resolveStartUtm,
	resumeBookPreorder,
	SCENARIO_ACTIONS,
	type ScenarioAction,
	type ScenarioMessage,
	type ScenarioOutput,
	type ScenarioTexts,
	STAGE_CONSENT_ACTIONS,
	type StorageAdapter,
	setFunnelUpsert,
	stageConsentActionLabel,
	startBookPreorder,
	startConsultation,
	startGuideCampaign,
	startScenario,
	toInlineKeyboard as toStageConsentInlineKeyboard,
	upsertBotUserProfile,
	withTimeout,
	withUserLock,
} from "@psi-opora/bot-core";
import { logger } from "@psi-opora/config";
import {
	getBotUserProfile,
	isBotUserBlocked,
	upsertBotFunnelEvent,
} from "@psi-opora/db/queries";
import { uploadVkAvatar, uploadVkMedia } from "./avatar-storage";
import {
	VkApi,
	vkActionFromPayload,
	vkCallbackKeyboard,
	VK_EMPTY_KEYBOARD,
	vkIsRateLimited,
	type VkKeyboard,
	type VkMessageAttachment,
	type VkMessageEventObject,
	type VkMessageNewObject,
	type VkUpdate,
} from "./vk-api";

// VK-бот работает в Node.js-поде k3s и подключается к обычному PostgreSQL.
setFunnelUpsert(upsertBotFunnelEvent);

export const log = (msg: string) => {
	console.log(`${new Date().toISOString()} ${msg}`);
};

function describeError(err: unknown): string {
	if (!(err instanceof Error)) return String(err);
	const cause = (err as { cause?: unknown }).cause;
	return cause
		? `${err.message} (cause: ${describeError(cause)})`
		: err.message;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const FILE_TRANSFER_TIMEOUT_MS = 30_000;
const AVATAR_DOWNLOAD_TIMEOUT_MS = 15_000;
const AVATAR_UPLOAD_TIMEOUT_MS = 20_000;

export interface VkBotOptions {
	storage?: StorageAdapter<ConsultationSession>;
	/** Redis для очереди напоминаний; без него напоминания отключены. */
	redis?: RedisClient;
	/** OAuth-клиент Bitrix24 (resolveBitrixApi из @psi-opora/bitrix-client) —
	 * для дублирования переписки в Открытую линию. */
	bitrixApi?: BitrixApiLike;
	/** Ключ доступа сообщества — достаётся из БД (resolveVkBotToken из
	 * @psi-opora/bot-core) раньше вызова createVkBot. */
	token: string;
	/** Фоновая работа по сообщениям (Открытая линия, обогащение CRM, триаж) —
	 * см. createBotBackgroundQueue в bot-core. */
	background?: BotBackgroundQueue;
}

/**
 * Контекст обработки одного события VK. В отличие от MAX/Telegram, у VK
 * нет бот-фреймворка с middleware — весь конвейер (блокировки, лок,
 * дедупликация колбэков, сессия) реализован прямо в createVkBot.
 */
interface VkContext {
	userId: number;
	peerId: number;
	session: ConsultationSession;
	/** Сессии не было в хранилище — первый контакт или истёкший Redis-ключ. */
	isNewSession: boolean;
	/** Имя из профиля VK (users.get) — попадает в сделку, см. dispatch. */
	userName?: string;
	// message_new
	text?: string;
	messageId?: number;
	conversationMessageId?: number;
	attachments?: VkMessageAttachment[];
	ref?: string;
	payload?: unknown;
	date?: number;
	// message_event
	eventId?: string;
	callbackAction?: string;
}

function createInitialSession(): ConsultationSession {
	return { step: "name" };
}

function toVkKeyboard(message: ScenarioMessage): VkKeyboard | undefined {
	if (!message.buttons?.length) return undefined;
	return vkCallbackKeyboard(
		message.buttons.map((row) =>
			row.map((button) => ({ label: button.label, action: button.action })),
		),
	);
}

/**
 * Выбирает из вложений VK голосовое/фото/файл с прямой ссылкой на
 * скачивание. Видео прямой ссылки не имеет (нужен video.get) — только
 * помечается в журнале, без перезаливки.
 */
function pickMediaAttachment(attachments: VkMessageAttachment[] | undefined):
	| {
			kind: "voice" | "image" | "file";
			url: string;
			fileName?: string;
			fallbackMimeType: string;
	  }
	| undefined {
	if (!attachments) return undefined;
	for (const attachment of attachments) {
		if (attachment.type === "audio_message") {
			const url =
				attachment.audio_message?.link_mp3 ??
				attachment.audio_message?.link_ogg;
			if (url) {
				return { kind: "voice", url, fallbackMimeType: "audio/mpeg" };
			}
		}
		if (attachment.type === "photo") {
			const sizes = attachment.photo?.sizes ?? [];
			const largest = sizes.reduce<{ url?: string; width: number }>(
				(best, size) =>
					(size.width ?? 0) > best.width
						? { url: size.url, width: size.width ?? 0 }
						: best,
				{ url: undefined, width: 0 },
			);
			if (largest.url) {
				return {
					kind: "image",
					url: largest.url,
					fallbackMimeType: "image/jpeg",
				};
			}
		}
		if (attachment.type === "doc" && attachment.doc?.url) {
			return {
				kind: "file",
				url: attachment.doc.url,
				fileName: attachment.doc.title ?? "file",
				fallbackMimeType: "application/octet-stream",
			};
		}
	}
	return undefined;
}

/** Создаёт VK-бота: конвейер middleware + обработчики сценариев и сообщений. */
export function createVkBot({
	storage,
	redis,
	bitrixApi,
	token,
	background = createBotBackgroundQueue({ bitrixApi }),
}: VkBotOptions) {
	const api = new VkApi(token);
	// Тот же ключ, что у лока: Открытая линия VK адресуется по user_id —
	// обратная отправка (sendMessengerMessage → messages.send) идёт по user_id.
	const chatKeyOf = (userId: number) => `vk:${userId}`;
	const memory = new Map<string, ConsultationSession>();
	// Профили VK в апдейте не приходят — кэшируем users.get на время жизни
	// процесса, чтобы каждое сообщение не стоило лишний запрос к VK.
	const profileCache = new Map<number, { name?: string; fetchedAt: number }>();

	async function resolveUserName(userId: number): Promise<string | undefined> {
		const cached = profileCache.get(userId);
		if (cached && Date.now() - cached.fetchedAt < 10 * 60 * 1000) {
			return cached.name;
		}
		try {
			const user = await api.getUser(userId);
			const name = [user?.first_name, user?.last_name]
				.filter(Boolean)
				.join(" ")
				.trim();
			profileCache.set(userId, {
				name: name || undefined,
				fetchedAt: Date.now(),
			});
			return name || undefined;
		} catch (err) {
			log(`[profile] users.get user=${userId}: ${describeError(err)}`);
			return undefined;
		}
	}

	/** Отправка сообщения клиенту с повторами при rate-limit VK. */
	async function reply(
		userId: number,
		text: string,
		options?: { keyboard?: VkKeyboard; attachment?: string },
	): Promise<void> {
		for (let attempt = 1; attempt <= 3; attempt++) {
			try {
				await api.sendMessage(userId, text, options);
				return;
			} catch (err) {
				if (!vkIsRateLimited(err) || attempt === 3) throw err;
				await sleep(1000 * attempt);
			}
		}
	}

	/**
	 * Сообщение об ошибке клиент видит в чате, значит оно должно быть и в
	 * истории диалога — иначе оператор не понимает, почему клиент пишет
	 * «у вас что-то сломалось».
	 */
	async function notifyClientAboutFailure(
		userId: number,
		text: string,
	): Promise<void> {
		await reply(userId, text);
		await logBotMessage({
			messenger: "vk",
			userId,
			direction: "out",
			source: "scenario",
			text,
		});
	}

	/** Скачивает аватар клиента с CDN VK и перезаливает в наше S3. При любой
	 * ошибке возвращает undefined — hotlink на CDN VK в bot_users не пишем. */
	async function syncVkAvatar(
		userId: number,
		sourceUrl: string,
	): Promise<{ avatarS3Key: string } | undefined> {
		try {
			const res = await fetch(sourceUrl, {
				signal: AbortSignal.timeout(AVATAR_DOWNLOAD_TIMEOUT_MS),
			});
			if (!res.ok) throw new Error(`источник недоступен: HTTP ${res.status}`);
			const bytes = new Uint8Array(await res.arrayBuffer());
			const contentType = res.headers.get("content-type") || "image/jpeg";
			return await withTimeout(
				uploadVkAvatar({ bytes, contentType, userId }),
				AVATAR_UPLOAD_TIMEOUT_MS,
				"avatar upload",
			);
		} catch (err) {
			log(
				`[profile] не удалось перезалить аватар для user=${userId}: ${describeError(err)}`,
			);
			return undefined;
		}
	}

	/** Сохраняет профиль клиента в bot_users: users.get + аватар через S3. */
	async function collectVkProfile(
		userId: number,
		source: string | undefined,
		campaign: string | undefined,
	): Promise<void> {
		try {
			const user = await api.getUser(userId);
			if (!user) return;
			const name = [user.first_name, user.last_name]
				.filter(Boolean)
				.join(" ")
				.trim();
			profileCache.set(userId, {
				name: name || undefined,
				fetchedAt: Date.now(),
			});

			const photoUrl = user.photo_200 ?? user.photo_100;
			let avatarS3Key: string | undefined;
			if (photoUrl) {
				const uploaded = await syncVkAvatar(userId, photoUrl);
				if (uploaded) avatarS3Key = uploaded.avatarS3Key;
			}

			await upsertBotUserProfile({
				messenger: "vk",
				userId,
				name: name || undefined,
				isBot: false,
				avatarS3Key,
				source,
				campaign,
				rawProfile: user,
			});
		} catch (err) {
			log(
				`[profile] не удалось собрать профиль user=${userId}: ${describeError(err)}`,
			);
		}
	}

	/**
	 * Снимает кнопки с сообщения, под которым нажали callback-кнопку (аналог
	 * editMessageReplyMarkup в Telegram). Текст в messages.edit не передаём —
	 * непереданные поля VK не меняет. Любая ошибка проглатывается: сценарий
	 * не должен зависеть от удаления кнопок.
	 */
	async function removeCallbackButtons(ctx: VkContext): Promise<void> {
		if (!ctx.conversationMessageId) return;
		try {
			await api.editMessage({
				peerId: ctx.peerId,
				conversationMessageId: ctx.conversationMessageId,
				keyboard: VK_EMPTY_KEYBOARD,
			});
		} catch (err) {
			log(
				`[buttons] не удалось убрать кнопки user=${ctx.userId}: ${describeError(err)}`,
			);
		}
	}

	/**
	 * Отправка PDF-гайда в VK: скачиваем файл с дашборда, загружаем через
	 * docs-upload VK и отправляем вложением.
	 */
	async function sendVkGuideFile(
		ctx: VkContext,
		guide: { url: string; name: string },
	): Promise<void> {
		const fileRes = await fetch(guide.url, {
			signal: AbortSignal.timeout(FILE_TRANSFER_TIMEOUT_MS),
		});
		if (!fileRes.ok) throw new Error(`гайд недоступен: HTTP ${fileRes.status}`);
		const bytes = new Uint8Array(await fileRes.arrayBuffer());

		const attachment = await api.uploadDoc(ctx.userId, {
			bytes,
			fileName: guide.name,
			mimeType: "application/pdf",
		});

		const caption = `📎 ${guide.name}`;
		try {
			await reply(ctx.userId, caption, { attachment });
			await logBotMessage({
				messenger: "vk",
				userId: ctx.userId,
				direction: "out",
				source: "scenario",
				text: caption,
			});
		} catch (err) {
			// Текст шага клиент уже получил, а файл — нет: помечаем в истории как
			// недоставленный, иначе пропажа гайда видна только в логах пода.
			await logBotMessage({
				messenger: "vk",
				userId: ctx.userId,
				direction: "out",
				source: "scenario",
				text: caption,
				status: "failed",
			});
			throw err;
		}
	}

	const replyScenarioMessage = async (
		ctx: VkContext,
		message: ScenarioMessage,
	) => {
		const keyboard = toVkKeyboard(message);
		try {
			await reply(ctx.userId, message.text, {
				...(keyboard ? { keyboard } : {}),
			});
			logger.info("bot.scenario_message.sent", {
				messenger: "vk",
				userId: ctx.userId,
			});
		} catch (err) {
			logger.error("bot.scenario_message.failed", err, {
				messenger: "vk",
				userId: ctx.userId,
			});
			throw err;
		}

		if (message.guide) {
			try {
				const guide = await resolveGuideFile(message.guideId);
				if (guide) await sendVkGuideFile(ctx, guide);
			} catch (err) {
				// Текст гайда уже отправлен — без файла диалог не ломаем
				log(`[guide] не удалось отправить PDF в VK: ${describeError(err)}`);
			}
		}
	};

	const dispatch = async (
		ctx: VkContext,
		out: ScenarioOutput,
		texts: ScenarioTexts,
		guideCampaign?: GuideCampaignContext | null,
	) => {
		ctx.session.scenario = out.state;
		// Сброс зависшего сценария предзаказа книги — см. тот же фикс и
		// комментарий в packages/bot-core/src/bot.ts.
		ctx.session.bookPreorder = undefined;
		await dispatchScenarioOutput(out, {
			messenger: "vk",
			// Bitrix-коннектор получает в качестве chat.id именно user_id —
			// тот же ID используем здесь для поиска диалога через USER_CODE.
			chatId: ctx.userId,
			texts,
			sendMessage: (message) => replyScenarioMessage(ctx, message),
			userName: ctx.userName,
			userId: ctx.userId,
			source: ctx.session.source,
			campaign: ctx.session.campaign,
			ymClientId: ctx.session.ymClientId,
			yclid: ctx.session.yclid,
			guideCampaign,
			waitForOpenLine: () =>
				background.waitForOpenLine(chatKeyOf(ctx.userId)) ?? Promise.resolve(),
		});
	};

	const dispatchBookPreorder = async (
		ctx: VkContext,
		out: BookPreorderOutput,
		texts: ScenarioTexts,
	) => {
		ctx.session.bookPreorder = out.state;
		await dispatchBookPreorderOutput(out, {
			messenger: "vk",
			chatId: ctx.userId,
			texts,
			// BookPreorderMessage — тот же {text, buttons?}, что и ScenarioMessage.
			sendMessage: (message) =>
				replyScenarioMessage(ctx, message as ScenarioMessage),
			userName: ctx.userName,
			userId: ctx.userId,
			source: ctx.session.source,
			campaign: ctx.session.campaign,
			ymClientId: ctx.session.ymClientId,
			waitForOpenLine: () =>
				background.waitForOpenLine(chatKeyOf(ctx.userId)) ?? Promise.resolve(),
		});
	};

	const collectProfileInBackground = (ctx: VkContext) => {
		void collectVkProfile(ctx.userId, ctx.session.source, ctx.session.campaign);
	};

	// См. комментарий у аналога в apps/max-bot/src/bot.ts: контакт ищется и
	// по диалогу Открытой линии, поэтому ждём пересылки; сбой поиска не должен
	// ронять сценарий.
	const lookupKnownContact = async (ctx: VkContext) => {
		try {
			return await withTimeout(
				(async () => {
					await background.waitForOpenLine(chatKeyOf(ctx.userId));
					return resolveKnownContact({
						messenger: "vk",
						userId: ctx.userId,
						chatId: ctx.userId,
					});
				})(),
				1_500,
				"поиск известного контакта",
			);
		} catch (err) {
			log(
				`[WARN] поиск известного контакта user=${ctx.userId}: ${describeError(err)}`,
			);
			return null;
		}
	};

	/** Обрабатывает вход в сценарий (аналог /start в TG и bot_started в MAX):
	 * первое сообщение по vk.me-ссылке с ref, кнопка «Начать» или первый
	 * контакт с сообществом. startPayload — ref-параметр ссылки. */
	async function handleStart(ctx: VkContext, startPayload: string | undefined) {
		void logBotMessage({
			messenger: "vk",
			userId: ctx.userId,
			direction: "in",
			source: "scenario",
			text: startPayload ? `/start ${startPayload}` : "/start",
		});

		const {
			code: startParam,
			ymClientId,
			yclid,
		} = extractYmClientId(decodeStartParam(startPayload));
		if (ymClientId) ctx.session.ymClientId = ymClientId;
		if (yclid) ctx.session.yclid = yclid;
		void rememberYandexMetrikaVisitor(
			"vk",
			ctx.userId,
			{ clientId: ymClientId, yclid },
			new Date((ctx.date ?? Math.floor(Date.now() / 1000)) * 1000),
		);

		// Диплинк с лендинга предзаказа книги.
		const bookPreorder = matchesBookPreorderStartParam(startParam);
		if (bookPreorder) {
			if (bookPreorder.source) ctx.session.source = bookPreorder.source;
			log(
				`[START] user=${ctx.userId} book_preorder${bookPreorder.intent ? ` intent=${bookPreorder.intent}` : ""}${bookPreorder.source ? ` source=${bookPreorder.source}` : ""} messenger=vk`,
			);
			collectProfileInBackground(ctx);
			const texts = await getScenarioTexts();
			const existingBookPreorder = ctx.session.bookPreorder;
			const resumed = existingBookPreorder
				? resumeBookPreorder(existingBookPreorder, texts)
				: null;
			await dispatchBookPreorder(
				ctx,
				resumed ??
					startBookPreorder(
						texts,
						bookPreorder.source,
						bookPreorder.intent,
						await lookupKnownContact(ctx),
					),
				texts,
			);
			return;
		}

		// Голый /start (без ключевого слова книги).
		if (ctx.session.bookPreorder) {
			ctx.session.bookPreorder = undefined;
		}

		// Кнопка/ссылка «Записаться» — сразу в анкету записи.
		const consult = matchesConsultStartParam(startParam);
		if (consult) {
			if (consult.source) ctx.session.source = consult.source;
			log(
				`[START] user=${ctx.userId} consult${consult.source ? ` source=${consult.source}` : ""} messenger=vk`,
			);
			collectProfileInBackground(ctx);
			const texts = await getScenarioTexts();
			await dispatch(
				ctx,
				startConsultation(texts, await lookupKnownContact(ctx)),
				texts,
			);
			return;
		}

		const resolved = startParam
			? await resolveGuideCampaignStart(startParam)
			: null;
		if (resolved) {
			const { campaign, source } = resolved;
			log(
				`[START] user=${ctx.userId} guide_campaign=${campaign.id}${source ? ` source=${source}` : ""} messenger=vk`,
			);
			ctx.session.campaign = campaign.keyword;
			if (source) ctx.session.source = source;
			collectProfileInBackground(ctx);
			const texts = await getScenarioTexts();
			await dispatch(
				ctx,
				startGuideCampaign(campaign, texts, await lookupKnownContact(ctx)),
				texts,
				campaign,
			);
			return;
		}

		const utm = await resolveStartUtm(startParam);
		if (utm.campaign) ctx.session.campaign = utm.campaign;
		if (utm.source) ctx.session.source = utm.source;

		log(`[START] user=${ctx.userId} ${formatUtmLog(utm)} messenger=vk`);
		collectProfileInBackground(ctx);

		const texts = await getScenarioTexts();
		await dispatch(ctx, startScenario(texts), texts);
	}

	/** Колбэк-кнопка сценария (SCENARIO_ACTIONS, кроме sc_book). */
	async function handleScenarioAction(ctx: VkContext, action: ScenarioAction) {
		const texts = await getScenarioTexts();
		const state = ctx.session.scenario;
		const guideCampaign = state?.campaignId
			? await loadGuideCampaignContext(state.campaignId)
			: null;
		const knownContact = needsKnownContact(state, action)
			? await lookupKnownContact(ctx)
			: null;
		let out = state
			? applyScenarioAction(state, action, texts, guideCampaign, knownContact)
			: null;
		// Согласие из старого сообщения без активного сценария — начинаем
		// запись заново (см. такую же ветку в apps/max-bot/src/bot.ts).
		if (
			!out &&
			action === "consent_agree" &&
			(!state || state.step === "done")
		) {
			out = startConsultation(texts);
		}
		if (!out) return;

		log(`[SCENARIO] user=${ctx.userId} action=${action} messenger=vk`);
		await logBotMessage({
			messenger: "vk",
			userId: ctx.userId,
			direction: "in",
			source: "scenario",
			text: actionLabel(action, texts),
		});
		await dispatch(ctx, out, texts, guideCampaign);
		await removeCallbackButtons(ctx);
	}

	/** Все callback-события message_event — маршрутизация по action. */
	async function processCallback(ctx: VkContext) {
		const action = ctx.callbackAction;
		if (!action) return;
		// Аналог answerOnCallback — гасим индикатор на кнопке; ошибка не важна.
		if (ctx.eventId) {
			await api
				.sendMessageEventAnswer({
					eventId: ctx.eventId,
					userId: ctx.userId,
					peerId: ctx.peerId,
				})
				.catch(() => {});
		}

		if (action === "start_consultation") {
			const texts = await getScenarioTexts();
			await logBotMessage({
				messenger: "vk",
				userId: ctx.userId,
				direction: "in",
				source: "scenario",
				text: texts.btn_consult,
			});
			await dispatch(
				ctx,
				startConsultation(texts, await lookupKnownContact(ctx)),
				texts,
			);
			await removeCallbackButtons(ctx);
			return;
		}

		if (action === "sc_guide_diagnostic") {
			const userId = ctx.userId;
			await logBotMessage({
				messenger: "vk",
				userId,
				direction: "in",
				source: "scenario",
				text: "Согласен/согласна на диагностику",
			});
			const texts = await getScenarioTexts();
			const replyText = await handleGuideDiagnosticRequest(
				"vk",
				String(userId),
				texts,
			);
			if (!replyText) return;
			await reply(userId, replyText);
			await removeCallbackButtons(ctx);
			await logBotMessage({
				messenger: "vk",
				userId,
				direction: "out",
				source: "scenario",
				text: replyText,
			});
			return;
		}

		// Согласия на стадии «Б/п консультация» — адресуются через Redis,
		// а не через сессию (см. utils/stage-consent.ts).
		const stageConsentMatch = STAGE_CONSENT_ACTIONS.some((consentAction) =>
			new RegExp(`^${consentAction}:\\d+$`).test(action),
		);
		if (stageConsentMatch) {
			if (!redis) return;
			const stageConsent = parseStageConsentPayload(action);
			if (!stageConsent) return;
			const texts = await getScenarioTexts();
			const result = await handleStageConsentClick(
				redis,
				"vk",
				ctx.userId,
				stageConsent.dealId,
				stageConsent.action,
				texts,
			);
			if (!result) return;
			await removeCallbackButtons(ctx);
			await logBotMessage({
				messenger: "vk",
				userId: ctx.userId,
				direction: "in",
				source: "scenario",
				text: stageConsentActionLabel(stageConsent.action, texts),
			});
			await reply(ctx.userId, result.replyText);
			await logBotMessage({
				messenger: "vk",
				userId: ctx.userId,
				direction: "out",
				source: "scenario",
				text: result.replyText,
			});
			if (result.resendAdsQuestion) {
				const buttons = toStageConsentInlineKeyboard(
					["stage_ads_agree", "stage_ads_decline"],
					stageConsent.dealId,
					texts,
				);
				await reply(ctx.userId, texts.stage_consent_ads_text, {
					keyboard: vkCallbackKeyboard(
						buttons.map((row) =>
							row.map((button) => ({
								label: button.label,
								action: button.action,
							})),
						),
					),
				});
				await logBotMessage({
					messenger: "vk",
					userId: ctx.userId,
					direction: "out",
					source: "scenario",
					text: texts.stage_consent_ads_text,
				});
			}
			return;
		}

		// Кнопка из напоминания о предзаказе книги (Б1–Б6, packages/jobs).
		if (/^bpd_(pay|defer|cancel|buy2480|notify_ebook|stop):\d+$/.test(action)) {
			const dripCallback = parseDripCallback(action);
			if (!dripCallback) return;
			const userId = ctx.userId;
			const texts = await getScenarioTexts();
			const replyOut = await handleBookPreorderDripCallback(
				"vk",
				userId,
				userId,
				dripCallback,
				texts,
			);
			if (!replyOut) return;
			await logBotMessage({
				messenger: "vk",
				userId,
				direction: "in",
				source: "scenario",
				text: `[напоминание о предзаказе] ${dripCallback.action}`,
			});
			await reply(userId, replyOut.text);
			await removeCallbackButtons(ctx);
			await logBotMessage({
				messenger: "vk",
				userId,
				direction: "out",
				source: "scenario",
				text: replyOut.text,
			});
			return;
		}

		if ((BOOK_PREORDER_ACTIONS as readonly string[]).includes(action)) {
			const texts = await getScenarioTexts();
			const bpState = ctx.session.bookPreorder;
			const bpOut = bpState
				? applyBookPreorderAction(
						bpState,
						action as (typeof BOOK_PREORDER_ACTIONS)[number],
						texts,
					)
				: null;
			if (!bpOut) return;

			log(`[BOOK_PREORDER] user=${ctx.userId} action=${action} messenger=vk`);
			await logBotMessage({
				messenger: "vk",
				userId: ctx.userId,
				direction: "in",
				source: "scenario",
				text: bpActionLabel(
					action as (typeof BOOK_PREORDER_ACTIONS)[number],
					texts,
				),
			});
			await dispatchBookPreorder(ctx, bpOut, texts);
			await removeCallbackButtons(ctx);
			return;
		}

		// Кнопка «Заказать книгу» в общем меню — вход в сценарий предзаказа,
		// см. такую же ветку в apps/max-bot/src/bot.ts.
		if (action === "sc_book") {
			const texts = await getScenarioTexts();
			log(`[BOOK_PREORDER] user=${ctx.userId} action=sc_book messenger=vk`);
			await logBotMessage({
				messenger: "vk",
				userId: ctx.userId,
				direction: "in",
				source: "scenario",
				text: texts.btn_book,
			});
			const existingBookPreorder = ctx.session.bookPreorder;
			const resumed = existingBookPreorder
				? resumeBookPreorder(existingBookPreorder, texts)
				: null;
			ctx.session.scenario = undefined;
			await dispatchBookPreorder(
				ctx,
				resumed ??
					startBookPreorder(
						texts,
						undefined,
						undefined,
						await lookupKnownContact(ctx),
					),
				texts,
			);
			await removeCallbackButtons(ctx);
			return;
		}

		if ((SCENARIO_ACTIONS as readonly string[]).includes(action)) {
			await handleScenarioAction(ctx, action as ScenarioAction);
		}
	}

	/** Входящее сообщение message_new: журнал, Открытая линия, сценарий. */
	async function processMessage(ctx: VkContext) {
		const text = ctx.text?.trim() ?? "";
		const media = pickMediaAttachment(ctx.attachments);
		const hasVideo = ctx.attachments?.some((a) => a.type === "video");
		if (!text && !media && !hasVideo) return;
		if (!media && !hasVideo && text.startsWith("/")) {
			// /start без payload обрабатываем как вход в сценарий.
			if (text === "/start" || text.startsWith("/start ")) {
				await handleStart(ctx, text.slice("/start".length).trim() || ctx.ref);
			}
			return;
		}

		const userId = ctx.userId;

		// Голосовое/фото/файл — перезаливаем в наше S3, чтобы инбокс «Клиенты»
		// показывал плеер/превью/ссылку на скачивание.
		let mediaS3Key: string | undefined;
		let mediaMimeType: string | undefined;
		let mediaFileName: string | undefined;
		if (media) {
			try {
				const res = await fetch(media.url, {
					signal: AbortSignal.timeout(FILE_TRANSFER_TIMEOUT_MS),
				});
				if (res.ok) {
					const bytes = new Uint8Array(await res.arrayBuffer());
					mediaMimeType =
						res.headers.get("content-type") || media.fallbackMimeType;
					mediaFileName = media.kind === "file" ? media.fileName : undefined;
					const uploaded = await uploadVkMedia({
						bytes,
						contentType: mediaMimeType,
						attachmentId: String(ctx.messageId ?? Date.now()),
						fileName: mediaFileName,
					});
					mediaS3Key = uploaded.mediaS3Key;
				}
			} catch (err) {
				console.error(
					`[media] не удалось перезалить вложение user=${userId}: ${(err as Error).message}`,
				);
			}
		}

		await logBotMessage({
			messenger: "vk",
			userId,
			direction: "in",
			source: "scenario",
			text:
				text ||
				(media?.kind === "voice"
					? "Голосовое сообщение"
					: media
						? `[${media.fileName ?? media.kind}]`
						: "[video]"),
			...(mediaS3Key && media
				? {
						kind: media.kind,
						mediaS3Key,
						...(mediaMimeType ? { mediaMimeType } : {}),
						...(mediaFileName ? { mediaFileName } : {}),
					}
				: {}),
		});

		// Дублируем в Открытую линию Bitrix24 (см. комментарий в apps/max-bot).
		const chatKey = chatKeyOf(userId);
		background.mirrorToOpenLine(chatKey, "send", {
			messenger: "vk",
			userId,
			chatId: userId,
			text,
			name: ctx.userName,
			...(ctx.messageId ? { externalId: `vk-${userId}-${ctx.messageId}` } : {}),
			...(ctx.date ? { date: ctx.date } : {}),
			...(media ? { files: [{ url: media.url, name: media.kind }] } : {}),
		});

		if (!text) return;

		background.analyze({
			type: "crm-enrichment",
			chatKey,
			message: {
				messenger: "vk",
				userId: String(userId),
				text,
				name: ctx.userName,
				chatId: userId,
				source: ctx.session.source,
				campaign: ctx.session.campaign,
			},
		});
		// Сообщение не по сценарию: бот не отвечает, а решает в фоне, показать
		// ли его оператору с пометкой (см. triageOffScriptMessage).
		const triageInBackground = () => {
			background.analyze({
				type: "triage",
				chatKey,
				message: { messenger: "vk", userId: String(userId), text },
			});
		};

		// Отзыв согласия на ПДн — раньше любых сценариев.
		if (looksLikeConsentRevocation(text)) {
			const texts = await getScenarioTexts();
			const out = await applyScenarioText(
				ctx.session.scenario ?? { step: "done" },
				text,
				texts,
			);
			if (out) await dispatch(ctx, out, texts);
			else triageInBackground();
			return;
		}

		// Активный сценарий предзаказа книги — раньше основного движка.
		const bookPreorderState = ctx.session.bookPreorder;
		if (bookPreorderState && bookPreorderState.step !== "done") {
			const texts = await getScenarioTexts();
			const bpOut = await applyBookPreorderText(bookPreorderState, text, texts);
			if (!bpOut) {
				triageInBackground();
				return;
			}
			await dispatchBookPreorder(ctx, bpOut, texts);
			return;
		}

		const state = ctx.session.scenario;
		if (!state) {
			// Кодовое слово кампании гайда, введённое текстом.
			const resolved = await resolveGuideCampaignStart(text);
			if (resolved) {
				const { campaign, source } = resolved;
				log(
					`[GUIDE] user=${userId} keyword="${text}" campaign=${campaign.id}${source ? ` source=${source}` : ""} messenger=vk`,
				);
				ctx.session.campaign = ctx.session.campaign ?? campaign.keyword;
				if (source) ctx.session.source = ctx.session.source ?? source;
				const texts = await getScenarioTexts();
				await dispatch(
					ctx,
					startGuideCampaign(campaign, texts, await lookupKnownContact(ctx)),
					texts,
					campaign,
				);
				return;
			}

			// Согласие на диагностику текстом.
			if (looksLikeDiagnosticConsent(text)) {
				const texts = await getScenarioTexts();
				const replyText = await handleGuideDiagnosticRequest(
					"vk",
					String(userId),
					texts,
				);
				if (replyText) {
					await reply(userId, replyText);
					await logBotMessage({
						messenger: "vk",
						userId,
						direction: "out",
						source: "scenario",
						text: replyText,
					});
					return;
				}
			}

			// Первый контакт с сообществом без всякого диплинка: в VK нет
			// события «диалог открыт» (аналога bot_started в MAX), поэтому
			// новому пользователю сценарий стартует с первого же сообщения —
			// иначе он никогда не увидит сценарий, не нажав «Начать».
			if (ctx.isNewSession) {
				const profile = await getBotUserProfile("vk", String(userId)).catch(
					() => null,
				);
				if (!profile) {
					await handleStart(ctx, ctx.ref);
					return;
				}
			}

			triageInBackground();
			return;
		}

		const texts = await getScenarioTexts();
		const guideCampaign = state.campaignId
			? await loadGuideCampaignContext(state.campaignId)
			: null;
		const out = await applyScenarioText(state, text, texts, guideCampaign);
		if (!out) {
			triageInBackground();
			return;
		}

		await dispatch(ctx, out, texts, guideCampaign);
	}

	/**
	 * Общий конвейер события: блокировка → лок пользователя → (для колбэков)
	 * дедупликация → сессия → обработчик → сохранение сессии. В max-bot это
	 * middleware-цепочка @maxhub/max-bot-api; здесь — вручную, т.к. своего
	 * фреймворка у VK нет.
	 */
	async function withPipeline(
		userId: number,
		peerId: number,
		kind: "message" | "callback",
		raw: {
			callbackMessageId?: number;
			eventId?: string;
			callbackAction?: string;
		},
		fill: (ctx: VkContext) => void,
		handler: (ctx: VkContext) => Promise<void>,
	): Promise<void> {
		const startedAt = Date.now();
		try {
			// Заблокированные оператором клиенты: апдейт игнорируется целиком.
			// Ошибка БД не должна останавливать бота.
			try {
				if (await isBotUserBlocked("vk", String(userId))) {
					log(`[block] игнорируем апдейт заблокированного user=${userId}`);
					return;
				}
			} catch (err) {
				console.error(
					`[block] не удалось проверить блокировку user=${userId}: ${(err as Error).message}`,
				);
			}

			await withUserLock(redis, `vk:${userId}`, async () => {
				// Повторные нажатия по кнопкам одного сообщения: считаем только
				// первое (под локом — победитель успевает записать сессию).
				let callbackClaimed = false;
				if (kind === "callback" && raw.callbackMessageId) {
					if (
						!(await claimCallbackClick(
							redis,
							"vk",
							userId,
							String(raw.callbackMessageId),
						))
					) {
						log(
							`[dedupe] повторное нажатие user=${userId} message=${raw.callbackMessageId}`,
						);
						if (raw.eventId) {
							await api
								.sendMessageEventAnswer({
									eventId: raw.eventId,
									userId,
									peerId,
								})
								.catch(() => {});
						}
						return;
					}
					callbackClaimed = true;
				}

				const key = String(userId);
				const existing = storage ? await storage.read(key) : memory.get(key);
				const ctx: VkContext = {
					userId,
					peerId,
					isNewSession: !existing,
					session: existing
						? structuredClone(existing)
						: createInitialSession(),
					...(raw.eventId ? { eventId: raw.eventId } : {}),
					...(raw.callbackAction ? { callbackAction: raw.callbackAction } : {}),
					...(raw.callbackMessageId
						? { conversationMessageId: raw.callbackMessageId }
						: {}),
				};
				fill(ctx);
				ctx.userName = await resolveUserName(userId);

				await handler(ctx);

				if (storage) await storage.write(key, ctx.session);
				else memory.set(key, ctx.session);

				// Нажатие обработано успешно — фиксируем, чтобы совсем свежие
				// повторные тапы отсекались даже до записи сессии; при ошибке
				// (catch снаружи) — release, чтобы повторная доставка могла
				// обработаться заново, см. аналог в apps/max-bot/src/bot.ts.
				if (callbackClaimed && raw.callbackMessageId) {
					await completeCallbackClick(
						redis,
						"vk",
						userId,
						String(raw.callbackMessageId),
					);
				}
			});
		} catch (err) {
			log(`[ERROR] ${kind} user=${userId} ${describeError(err)}`);
			logger.error("bot.update.failed", err, { messenger: "vk", userId });
			if (kind === "callback" && raw.callbackMessageId) {
				await releaseCallbackClick(
					redis,
					"vk",
					userId,
					String(raw.callbackMessageId),
				).catch(() => {});
			}
			await notifyClientAboutFailure(
				userId,
				"⚠️ Что-то пошло не так. Попробуйте ещё раз или напишите /start.",
			).catch(() => {});
		} finally {
			logSlowUpdate("vk", `${kind} user=${userId}`, startedAt);
		}
	}

	/** Точка входа: разбор события Callback API и запуск конвейера. */
	async function handleEvent(update: VkUpdate): Promise<void> {
		if (update.type === "message_new") {
			const object = update.object as VkMessageNewObject;
			const message = object?.message;
			const userId = message?.from_id;
			const peerId = message?.peer_id ?? userId;
			if (!userId || !peerId || userId < 0) return;
			// payload в message_new приходит JSON-строкой.
			let payload: unknown;
			if (message?.payload) {
				try {
					payload = JSON.parse(message.payload);
				} catch {
					payload = undefined;
				}
			}

			// Кнопка «Начать» VK (payload {"command":"start"}) или переход по
			// vk.me-ссылке с ref — аналог bot_started в MAX.
			const command =
				payload && typeof payload === "object"
					? (payload as { command?: unknown }).command
					: undefined;
			const payloadAction = vkActionFromPayload(payload);
			if (
				command === "start" ||
				(message?.ref && !payloadAction) ||
				(payloadAction &&
					!(SCENARIO_ACTIONS as readonly string[]).includes(payloadAction) &&
					payloadAction === "start")
			) {
				await withPipeline(
					userId,
					peerId,
					"message",
					{},
					(ctx) => {
						ctx.text = message?.text ?? undefined;
						ctx.ref = message?.ref ?? undefined;
						ctx.payload = payload;
						ctx.date = message?.date ?? undefined;
						if (message?.id) ctx.messageId = message.id;
						if (message?.conversation_message_id) {
							ctx.conversationMessageId = message.conversation_message_id;
						}
						if (message?.attachments) ctx.attachments = message.attachments;
					},
					async (ctx) => {
						// Журналируем и пересылаем в Открытую линию само сообщение,
						// которым клиент начал диалог, — до входа в сценарий.
						if (ctx.text?.trim()) {
							await logBotMessage({
								messenger: "vk",
								userId,
								direction: "in",
								source: "scenario",
								text: ctx.text.trim(),
							});
							background.mirrorToOpenLine(chatKeyOf(userId), "send", {
								messenger: "vk",
								userId,
								chatId: userId,
								text: ctx.text.trim(),
								name: ctx.userName,
								...(ctx.messageId
									? { externalId: `vk-${userId}-${ctx.messageId}` }
									: {}),
								...(ctx.date ? { date: ctx.date } : {}),
							});
						}
						await handleStart(ctx, ctx.ref);
					},
				);
				return;
			}

			await withPipeline(
				userId,
				peerId,
				"message",
				{},
				(ctx) => {
					ctx.text = message?.text ?? undefined;
					ctx.ref = message?.ref ?? undefined;
					ctx.payload = payload;
					ctx.date = message?.date ?? undefined;
					if (message?.id) ctx.messageId = message.id;
					if (message?.conversation_message_id) {
						ctx.conversationMessageId = message.conversation_message_id;
					}
					if (message?.attachments) ctx.attachments = message.attachments;
				},
				processMessage,
			);
			return;
		}

		if (update.type === "message_event") {
			const object = update.object as VkMessageEventObject;
			const userId = object?.user_id;
			const peerId = object?.peer_id ?? userId;
			if (!userId || !peerId) return;
			await withPipeline(
				userId,
				peerId,
				"callback",
				{
					...(object.conversation_message_id
						? { callbackMessageId: object.conversation_message_id }
						: {}),
					...(object.event_id ? { eventId: object.event_id } : {}),
					...(vkActionFromPayload(object.payload)
						? { callbackAction: vkActionFromPayload(object.payload) }
						: {}),
				},
				(ctx) => {
					if (object.conversation_message_id) {
						ctx.conversationMessageId = object.conversation_message_id;
					}
				},
				processCallback,
			);
		}
	}

	return { api, handleEvent };
}

export type VkBot = ReturnType<typeof createVkBot>;
