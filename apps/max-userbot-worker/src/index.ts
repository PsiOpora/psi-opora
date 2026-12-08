import { resolveBitrixApi } from "@psi-opora/bitrix-client";
import { DB_TIMEOUT_MS, withTimeout } from "@psi-opora/bot-core/timeout";
import {
	insertBotMessage,
	isBotUserBlocked,
	listConnectedMaxPersonalAccounts,
	type MaxPersonalAccount,
	markMaxPersonalAccountError,
	markOutgoingBotMessagesRead,
	updateBotMessageExternalResult,
	upsertBotUser,
} from "@psi-opora/db/queries";
import {
	ackMaxOutboundMessage,
	claimMaxOutboundMessage,
	createUserbotClient,
	decryptSecret,
	dialogChatId,
	deleteUserbotMessage,
	getUserbotSelfId,
	type MaxIncomingMessage,
	type MaxProtocolClient,
	type MaxReadMarkEvent,
	recoverMaxOutboundMessages,
	resolveDialogChatId,
	sendUserbotMessage,
	setMaxSendResult,
} from "@psi-opora/max-userbot";
import { initTelemetry } from "@psi-opora/telemetry";
import { runLoginBroker } from "./login";
import {
	logOwnDeviceMessage,
	noteReadMark,
	rememberSentMessage,
} from "./own-messages";

initTelemetry("max-userbot-worker");

const OUTBOX_POLL_INTERVAL_MS = 3000;
const ACCOUNTS_RESCAN_INTERVAL_MS = 5000;
const MAX_RECONNECT_DELAY_MS = 60_000;

interface AccountRuntime {
	key: string;
	account: MaxPersonalAccount;
	client: MaxProtocolClient | null;
	connecting: boolean;
	stopped: boolean;
	retryAttempt: number;
	retryTimer?: ReturnType<typeof setTimeout>;
	outboxLoop?: Promise<void>;
}

const runtimes = new Map<string, AccountRuntime>();

const accountKey = (account: MaxPersonalAccount) =>
	`${account.memberId}:${account.openLineId}:${account.connectorId}`;
const accountLabel = (account: MaxPersonalAccount) =>
	`${account.memberId}:${account.openLineId} (${account.phone})`;
const delay = (milliseconds: number) =>
	new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

function isPermanentAuthError(error: Error): boolean {
	return /отклонил вход|invalid.{0,20}token|token.{0,20}(invalid|expired)|session.{0,20}(invalid|expired)|unauthori[sz]ed|access.{0,10}denied|auth.{0,20}fail/i.test(
		error.message,
	);
}

async function logInboundMessage(
	account: MaxPersonalAccount,
	chatId: string,
	text: string,
	externalId: string | null,
): Promise<void> {
	try {
		await upsertBotUser({ messenger: "max-personal", userId: chatId });
		await insertBotMessage({
			messenger: "max-personal",
			userId: chatId,
			direction: "in",
			source: "scenario",
			text,
			externalId: externalId ?? undefined,
			connectorId: account.connectorId,
		});
	} catch (error) {
		console.error(
			`[max-userbot-worker] ошибка журналирования: ${(error as Error).message}`,
		);
	}
}

async function relayInboundMessage(
	account: MaxPersonalAccount,
	message: {
		chatId: string;
		senderId: string | null;
		messageId: string | null;
		text: string;
	},
): Promise<void> {
	if (!message.chatId || message.senderId === null || !message.text) return;
	const api = resolveBitrixApi(account.memberId);
	if (!api) return;
	try {
		await api.call("imconnector.send.messages", {
			CONNECTOR: account.connectorId,
			LINE: Number(account.openLineId),
			MESSAGES: [
				{
					user: { id: message.chatId, skip_phone_validate: "Y" },
					message: {
						id:
							message.messageId ??
							`max-personal-${message.senderId}-${Date.now()}`,
						date: Math.floor(Date.now() / 1000),
						text: message.text,
					},
					chat: {
						id: message.chatId,
						name: `MAX #${message.senderId}`,
					},
				},
			],
		});
	} catch (error) {
		console.error(
			`[max-userbot-worker] ошибка пересылки в Открытую линию (${accountLabel(account)}): ${(error as Error).message}`,
		);
	}
}

async function runOutbox(
	runtime: AccountRuntime,
	client: MaxProtocolClient,
): Promise<void> {
	const { account } = runtime;
	while (!runtime.stopped && runtime.client === client) {
		const claimed = await claimMaxOutboundMessage(
			account.memberId,
			account.openLineId,
			account.connectorId,
		);
		if (!claimed) {
			await delay(OUTBOX_POLL_INTERVAL_MS);
			continue;
		}

		const { message, receipt } = claimed;
		try {
			// chatId — существующий диалог; phone — «написать первым» (рассылка
			// по спискам): ID личного чата вычисляется по найденному контакту;
			// maxUserId — ID из карточки CRM, когда по телефону контакт не нашёлся.
			let chatId = message.chatId;
			if (!chatId && message.phone) {
				chatId = await resolveDialogChatId(client, message.phone);
			}
			if (!chatId && message.maxUserId) {
				const selfId = getUserbotSelfId(client);
				if (!selfId) {
					throw new Error(
						"MAX не вернул профиль аккаунта при входе — ID личного чата не вычислить",
					);
				}
				chatId = dialogChatId(selfId, message.maxUserId);
			}
			if (!chatId)
				throw new Error("В задаче нет ни chatId, ни phone, ни maxUserId");
			if (message.action === "delete") {
				if (!message.externalId) throw new Error("Не задан externalId");
				await deleteUserbotMessage(client, chatId, message.externalId);
				await setMaxSendResult(message.jobId, { ok: true });
			} else {
				if (!message.text) throw new Error("Не задан текст сообщения");
				const externalId = await sendUserbotMessage(
					client,
					chatId,
					message.text,
				);
				rememberSentMessage(externalId);
				if (message.journalMessageId) {
					await updateBotMessageExternalResult(
						message.journalMessageId,
						externalId,
						"sent",
					);
				}
				await setMaxSendResult(message.jobId, {
					ok: true,
					externalId,
					chatId,
				});
			}
		} catch (error) {
			const errorMessage = (error as Error).message;
			if (message.journalMessageId) {
				await updateBotMessageExternalResult(
					message.journalMessageId,
					undefined,
					"failed",
				).catch(() => {});
			}
			await setMaxSendResult(message.jobId, {
				ok: false,
				error: errorMessage,
			}).catch(() => {});
		} finally {
			await ackMaxOutboundMessage(message, receipt);
		}
	}
}

function scheduleReconnect(runtime: AccountRuntime): void {
	if (runtime.stopped || runtime.retryTimer) return;
	const milliseconds = Math.min(
		5000 * 2 ** runtime.retryAttempt,
		MAX_RECONNECT_DELAY_MS,
	);
	runtime.retryAttempt += 1;
	console.error(
		`[max-userbot-worker] переподключение ${accountLabel(runtime.account)} через ${milliseconds / 1000} секунд`,
	);
	runtime.retryTimer = setTimeout(() => {
		runtime.retryTimer = undefined;
		void connectRuntime(runtime);
	}, milliseconds);
}

async function handleDisconnect(
	runtime: AccountRuntime,
	client: MaxProtocolClient,
	error: Error,
): Promise<void> {
	if (runtime.stopped || runtime.client !== client) return;
	runtime.client = null;
	console.error(
		`[max-userbot-worker] соединение потеряно ${accountLabel(runtime.account)}: ${error.message}`,
	);
	await runtime.outboxLoop?.catch(() => {});
	if (!runtime.stopped) scheduleReconnect(runtime);
}

/**
 * Собеседник прочитал чат — исходящие до времени прочтения становятся
 * «прочитано» (видно в инбоксе и в отчёте рассылки по списку). Раскладка
 * NOTIF_MARK вживую не проверена: сырой кадр пишем в лог, а прочтением
 * считаем только кадр, где есть чат, прочитавший — не мы сами, и mark похож
 * на время.
 */
async function handleReadMark(
	runtime: AccountRuntime,
	client: MaxProtocolClient,
	event: MaxReadMarkEvent,
): Promise<void> {
	console.info(
		`[max-userbot-worker] NOTIF_MARK ${accountLabel(runtime.account)}: ${JSON.stringify(
			event.raw,
			(_key, value) => (typeof value === "bigint" ? value.toString() : value),
		)}`,
	);
	const selfId = getUserbotSelfId(client);
	if (
		!event.chatId ||
		!event.userId ||
		!event.readAt ||
		event.setAsUnread ||
		!selfId ||
		event.userId === selfId
	) {
		return;
	}
	noteReadMark(runtime.account.connectorId, event.chatId, event.readAt);
	await markOutgoingBotMessagesRead({
		messenger: "max-personal",
		connectorId: runtime.account.connectorId,
		chatIds: [event.chatId],
		upToTime: event.readAt,
	});
}

async function connectRuntime(runtime: AccountRuntime): Promise<void> {
	if (runtime.stopped || runtime.connecting || runtime.client) return;
	runtime.connecting = true;
	let client: MaxProtocolClient | undefined;
	let ready = false;
	const earlyMessages: MaxIncomingMessage[] = [];
	const routeMessage = (
		connected: MaxProtocolClient,
		message: MaxIncomingMessage,
	) => {
		if (!message.chatId || message.senderId === null || !message.text) return;
		if (message.senderId === getUserbotSelfId(connected)) {
			void logOwnDeviceMessage(runtime.account, message);
			return;
		}
		// Заблокированные оператором клиенты игнорируются полностью: ни журнал,
		// ни Открытая линия. Ошибка БД — fail-open, сообщения не теряем.
		void (async () => {
			try {
				if (
					await withTimeout(
						isBotUserBlocked("max-personal", message.chatId),
						DB_TIMEOUT_MS,
						"isBotUserBlocked",
					)
				)
					return;
			} catch (err) {
				console.error(
					`[max-userbot-worker] не удалось проверить блокировку chat=${message.chatId}: ${(err as Error).message}`,
				);
			}
			void logInboundMessage(
				runtime.account,
				message.chatId,
				message.text,
				message.messageId,
			);
			void relayInboundMessage(runtime.account, message);
		})();
	};
	try {
		client = await createUserbotClient(
			decryptSecret(runtime.account.sessionEncrypted),
			{
				onMessage: (message) => {
					// Пуш может прийти до того, как createUserbotClient вернул client
					// (и до известного selfId) — держим его, пока не отличим своё от
					// клиентского.
					if (!client) {
						earlyMessages.push(message);
						return;
					}
					routeMessage(client, message);
				},
				onReadMark: (event) => {
					if (!client) return;
					void handleReadMark(runtime, client, event).catch((err) =>
						console.error(
							`[max-userbot-worker] не удалось отметить прочтение ${accountLabel(runtime.account)}: ${(err as Error).message}`,
						),
					);
				},
				onDisconnect: (error) => {
					if (ready && client) void handleDisconnect(runtime, client, error);
				},
			},
		);
		if (runtime.stopped) {
			client.close();
			return;
		}
		ready = true;
		runtime.client = client;
		for (const message of earlyMessages.splice(0)) {
			routeMessage(client, message);
		}
		runtime.retryAttempt = 0;
		await recoverMaxOutboundMessages(
			runtime.account.memberId,
			runtime.account.openLineId,
			runtime.account.connectorId,
		);
		runtime.outboxLoop = runOutbox(runtime, client).catch((error) => {
			console.error(
				`[max-userbot-worker] очередь остановлена ${accountLabel(runtime.account)}: ${(error as Error).message}`,
			);
			if (!runtime.stopped && runtime.client === client) {
				runtime.client = null;
				client.close();
				scheduleReconnect(runtime);
			}
		});
		console.log(
			`[max-userbot-worker] запущен: ${accountLabel(runtime.account)}`,
		);
	} catch (error) {
		const failure = error as Error;
		client?.close();
		console.error(
			`[max-userbot-worker] ошибка запуска ${accountLabel(runtime.account)}: ${failure.message}`,
		);
		if (isPermanentAuthError(failure)) {
			runtime.stopped = true;
			await markMaxPersonalAccountError(
				runtime.account.memberId,
				runtime.account.openLineId,
				runtime.account.connectorId,
				failure.message,
			);
			if (runtimes.get(runtime.key) === runtime) runtimes.delete(runtime.key);
		} else {
			scheduleReconnect(runtime);
		}
	} finally {
		runtime.connecting = false;
	}
}

async function stopRuntime(runtime: AccountRuntime): Promise<void> {
	runtime.stopped = true;
	if (runtime.retryTimer) clearTimeout(runtime.retryTimer);
	runtime.retryTimer = undefined;
	const client = runtime.client;
	runtime.client = null;
	client?.close();
	await runtime.outboxLoop?.catch(() => {});
	console.log(
		`[max-userbot-worker] остановлен: ${accountLabel(runtime.account)}`,
	);
}

async function main(): Promise<void> {
	// Входы в личный MAX (код + облачный пароль) держат соединение здесь —
	// см. ./login.ts и packages/max-userbot/src/login-broker.ts.
	void runLoginBroker();

	let scanning = false;
	const scan = async () => {
		if (scanning) return;
		scanning = true;
		try {
			const accounts = await listConnectedMaxPersonalAccounts();
			const desired = new Map(
				accounts.map((account) => [accountKey(account), account]),
			);

			for (const [key, runtime] of runtimes) {
				const account = desired.get(key);
				if (!account) {
					await stopRuntime(runtime);
					runtimes.delete(key);
				} else {
					runtime.account = account;
				}
			}

			for (const [key, account] of desired) {
				if (runtimes.has(key)) continue;
				const runtime: AccountRuntime = {
					key,
					account,
					client: null,
					connecting: false,
					stopped: false,
					retryAttempt: 0,
				};
				runtimes.set(key, runtime);
				void connectRuntime(runtime);
			}
		} finally {
			scanning = false;
		}
	};

	await scan();
	setInterval(() => void scan(), ACCOUNTS_RESCAN_INTERVAL_MS);
}

await main();
