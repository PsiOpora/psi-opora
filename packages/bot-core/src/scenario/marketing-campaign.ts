import { getMarketingCampaignByCode } from "@psi-opora/db/queries";
import { matchMarketingStart } from "../utils/marketing-start";
import { DB_TIMEOUT_MS, withTimeout } from "../utils/timeout";
import {
	matchesScenarioStartParam,
	parseUtmParams,
	type UtmParams,
} from "../utils/utm";
import { resolveGuideCampaignStart } from "./guide-campaign";

/**
 * UTM-метки для /start-параметра: сначала маркетинговые кампании дашборда
 * (`FREE_vk` → campaign=FREE, source=vk), затем служебные коды SITE_CODES и
 * запасной вариант «параметр как есть — кампания». БД недоступна — тихо
 * падаем на parseUtmParams, чтобы клиент в любом случае увидел сценарий.
 */
async function findMarketingStart(
	startParam: string | undefined,
): Promise<UtmParams | null> {
	try {
		const matched = await matchMarketingStart(startParam, (code) =>
			withTimeout(
				getMarketingCampaignByCode(code),
				DB_TIMEOUT_MS,
				"marketing_campaigns",
			),
		);
		if (matched) return matched;
	} catch (err) {
		console.error(
			`[marketing-campaign] не удалось найти кампанию: ${(err as Error).message}`,
		);
	}
	return null;
}
export async function resolveStartUtm(startParam: string | undefined) {
	return (await findMarketingStart(startParam)) ?? parseUtmParams(startParam);
}

// Ссылки кампаний из дашборда сохраняют регистр кода. При коллизии
// оставляем нижний регистр целевой метке, если код выдан в другом регистре.
export async function resolveBotStart(startParam: string | undefined) {
	const target = matchesScenarioStartParam(startParam);
	if (target?.flow === "consult") return { target };
	const matches = (code: string) =>
		!target || startParam === code || startParam?.startsWith(`${code}_`);
	const resolved = startParam
		? await resolveGuideCampaignStart(startParam)
		: null;
	if (resolved && matches(resolved.campaign.keyword)) return { resolved };
	const marketing = await findMarketingStart(startParam);
	if (marketing?.campaign && matches(marketing.campaign))
		return { utm: marketing };
	if (target) return { target };
	return { utm: parseUtmParams(startParam) };
}
