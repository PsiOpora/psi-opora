/**
 * Разовый бэкафилл имён контактов «Клиент» в Bitrix24. С релиза целевых
 * сценариев (декабрь 2026) первичная карточка создаётся на шаге согласия
 * на ПДн с техническим именем-заглушкой «Клиент», а до исправления в
 * bot-core (isPlaceholderContactName) настоящее имя из анкеты в такую
 * карточку не дописывалось — в сделке имя есть, в контакте нет.
 *
 * Имя восстанавливается из двух источников (в порядке приоритета):
 *  1. заголовок сделки, привязанной к контакту: «Заявка (…): Олеся»;
 *  2. история переписки бота (bot_messages): первый ответ клиента на
 *     вопрос «Расскажите, как к вам лучше обращаться?» — контакт маппится
 *     на диалог через bitrix_crm_links.
 *
 * Запуск (из корня репозитория, с доступом к POSTGRES_URL и вебхуком портала):
 *   bun --env-file=.env run scripts/backfill-client-contact-names.ts          # dry-run
 *   bun --env-file=.env run scripts/backfill-client-contact-names.ts --apply  # запись
 */
// scripts/ не зарегистрирован как workspace-пакет — pg поднимается из
// корневых node_modules репозитория (bun складывает туда hoisted-зависимости).
import pg from "pg";
import { bitrixPortalKey } from "../packages/config/src/bitrix-portal-key";

const { Pool } = pg;

const APPLY = process.argv.includes("--apply");
const PLACEHOLDER = "Клиент";

interface BitrixResponse<T> {
	result?: T;
	next?: number;
	total?: number;
	error?: string;
	error_description?: string;
}

function webhookBase(): string {
	const value =
		process.env.BITRIX_CRM_WEBHOOK_URL ??
		process.env.MAX_BITRIX_WEBHOOK_URL ??
		process.env.TG_BITRIX_WEBHOOK_URL;
	if (!value) {
		throw new Error(
			"Не задан ни один из BITRIX_CRM_WEBHOOK_URL/MAX_BITRIX_WEBHOOK_URL/TG_BITRIX_WEBHOOK_URL",
		);
	}
	return value.replace(/\/+$/, "");
}

async function callBitrix<T>(
	method: string,
	body: unknown,
): Promise<{ result: T; next?: number }> {
	const response = await fetch(`${webhookBase()}/${method}.json`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});
	const json = (await response.json()) as BitrixResponse<T>;
	if (json.error) {
		throw new Error(
			`Bitrix24 [${method}]: ${json.error} — ${json.error_description ?? ""}`,
		);
	}
	return { result: json.result as T, next: json.next };
}

async function listBitrix<T>(method: string, body: object): Promise<T[]> {
	const rows: T[] = [];
	let start = 0;
	for (;;) {
		const page = await callBitrix<T[]>(method, { ...body, start });
		rows.push(...(Array.isArray(page.result) ? page.result : []));
		if (page.next === undefined) return rows;
		start = page.next;
	}
}

/** Имя проходит в карточку только если похоже на настоящее: буквы, без
 * цифр/email, разумной длины и не очередная заглушка. */
function validName(raw: string | null | undefined): string | null {
	const value = raw?.trim().replace(/\s+/g, " ") ?? "";
	if (value.length < 2 || value.length > 40) return null;
	if (/[\d@]/.test(value)) return null;
	if (/^клиент( из бота)?$/i.test(value)) return null;
	if (!/^\p{L}[\p{L}\s.'-]*$/u.test(value)) return null;
	return value;
}

function nameFromDealTitle(title: string | undefined): string | null {
	const match = title?.match(/^Заявка \([^)]*\):\s*(.+)$/);
	return validName(match?.[1]);
}

interface ContactRow {
	ID: string;
	NAME: string;
	DATE_CREATE: string;
	PHONE?: Array<{ VALUE?: string }> | null;
	EMAIL?: Array<{ VALUE?: string }> | null;
	IM?: Array<{ VALUE?: string; VALUE_TYPE?: string }> | null;
}

/** Ответ клиента на вопрос сценария «как к вам лучше обращаться» — это и
 * есть имя, которое он ввёл в анкете. */
async function nameFromScenarioAnswer(
	pool: pg.Pool,
	messenger: string,
	userId: string,
): Promise<string | null> {
	const rows = await pool.query<{ text: string }>(
		`select bm.text
		 from bot_messages bm
		 where bm.messenger = $1 and bm.user_id = $2 and bm.direction = 'in'
		   and bm.source = 'scenario' and bm.kind = 'text' and bm.deleted_at is null
		   and btrim(bm.text) <> ''
		   and btrim(bm.text) not like '[%]'
		   and btrim(bm.text) not like '/%'
		   and lower(btrim(bm.text)) <> 'голосовое сообщение'
		   and bm.created_at > (
			   select min(q.created_at) from bot_messages q
			   where q.messenger = $1 and q.user_id = $2 and q.direction = 'out'
			     and q.text ilike '%как к вам%обращаться%'
		   )
		 order by bm.created_at asc
		 limit 1`,
		[messenger, userId],
	);
	return validName(rows.rows[0]?.text);
}

async function nameFromBotHistory(
	pool: pg.Pool,
	contact: ContactRow,
	portalKey: string,
): Promise<string | null> {
	const links = await pool.query<{
		messenger: string;
		user_id: string;
	}>(
		"select messenger, user_id from bitrix_crm_links where contact_id = $1 and portal_key = $2",
		[contact.ID, portalKey],
	);
	for (const link of links.rows) {
		const name = await nameFromScenarioAnswer(
			pool,
			link.messenger,
			link.user_id,
		);
		if (name) return name;
	}

	// Связка в bitrix_crm_links могла быть перезаписана дублём контакта —
	// тогда диалог ищем по самому телефону/email, который клиент оставлял
	// в переписке с ботом.
	const email = contact.EMAIL?.[0]?.VALUE?.trim().toLowerCase();
	const phoneDigits = contact.PHONE?.[0]?.VALUE?.replace(/\D/g, "").slice(-10);
	if (email || phoneDigits) {
		const dialogs = await pool.query<{
			messenger: string;
			user_id: string;
		}>(
			`select distinct messenger, user_id from bot_messages
			 where direction = 'in' and kind = 'text' and deleted_at is null and (
			   ($1 <> '' and exists (
			     select 1
			     from regexp_split_to_table(lower(text), '[[:space:]<>()\\[\\],;:"]+') as tokens(email)
			     where tokens.email = $1
			   ))
			   or ($2 <> '' and regexp_replace(coalesce(text, ''), '\\D', '', 'g') like '%' || $2)
			 )
			 limit 2`,
			[email ?? "", phoneDigits ?? ""],
		);
		const [dialog] = dialogs.rows;
		if (dialog && dialogs.rows.length === 1) {
			const name = await nameFromScenarioAnswer(
				pool,
				dialog.messenger,
				dialog.user_id,
			);
			if (name) return name;
		}
	}

	// Контакт маппится на диалог и напрямую по IM-полю (значение — user id,
	// тип — мессенджер, см. buildMessengerLinkFields): сначала ответ анкеты
	// этого диалога, затем — последний резерв — имя профиля мессенджера
	// из bot_users (у MAX профили имени не несут, у Telegram — да).
	for (const im of contact.IM ?? []) {
		const messenger = im.VALUE_TYPE?.toLowerCase();
		if ((messenger !== "max" && messenger !== "telegram") || !im.VALUE)
			continue;
		const scenarioName = await nameFromScenarioAnswer(
			pool,
			messenger,
			im.VALUE,
		);
		if (scenarioName) return scenarioName;
		const rows = await pool.query<{
			first_name: string | null;
			last_name: string | null;
		}>(
			"select first_name, last_name from bot_users where messenger = $1 and user_id = $2",
			[messenger, im.VALUE],
		);
		const profile = rows.rows[0];
		const full = [profile?.first_name, profile?.last_name]
			.filter(Boolean)
			.join(" ");
		const name = validName(full) ?? validName(profile?.first_name);
		if (name) return name;
	}
	return null;
}

async function main() {
	const connectionString = process.env.POSTGRES_URL;
	if (!connectionString) throw new Error("POSTGRES_URL не задан");
	const portalKey = bitrixPortalKey(webhookBase());
	const pool = new Pool({ connectionString });

	const contacts = await listBitrix<ContactRow>("crm.contact.list", {
		order: { ID: "ASC" },
		filter: { NAME: PLACEHOLDER },
		select: ["ID", "NAME", "DATE_CREATE", "PHONE", "EMAIL", "IM"],
	});
	console.log(`Контактов с именем «${PLACEHOLDER}»: ${contacts.length}`);

	let resolved = 0;
	let skipped = 0;
	let updated = 0;
	let failed = 0;
	for (const contact of contacts) {
		let name: string | null = null;
		let source = "";
		const deals = await listBitrix<{ ID: string; TITLE?: string }>(
			"crm.deal.list",
			{ filter: { CONTACT_ID: contact.ID }, select: ["ID", "TITLE"] },
		);
		for (const deal of deals) {
			name = nameFromDealTitle(deal.TITLE);
			if (name) {
				source = `сделка ${deal.ID}`;
				break;
			}
		}
		if (!name) {
			name = await nameFromBotHistory(pool, contact, portalKey);
			if (name) source = "переписка бота";
		}

		if (!name) {
			skipped++;
			console.log(`  ${contact.ID} — имени не нашлось, пропуск`);
			continue;
		}
		resolved++;
		console.log(`  ${contact.ID} → «${name}» (${source})${APPLY ? "" : " [dry-run]"}`);
		if (!APPLY) continue;
		try {
			await callBitrix("crm.contact.update", {
				id: Number(contact.ID),
				fields: { NAME: name },
			});
			updated++;
		} catch (err) {
			failed++;
			console.error(
				`  ${contact.ID} — ошибка записи: ${(err as Error).message}`,
			);
		}
	}
	await pool.end();
	console.log(
		`${APPLY ? "Готово" : "Dry-run"}: имя найдено для ${resolved} из ${contacts.length}, пропущено ${skipped}` +
			(APPLY ? `, обновлено ${updated}, ошибок ${failed}` : ""),
	);
}

await main();
