/**
 * Шаги воронки бота в порядке прохождения сценария.
 * После start пользователь идёт одной из целевых веток:
 * консультация, бесплатная/платная группа, книга или гайд. У старых
 * кампаний гайда остаются шаги category/issue/email. Конверсии между шагами
 * разных веток читаются с поправкой на ветвление.
 *
 * Вынесено в отдельный файл без серверных зависимостей (ioredis, db), чтобы
 * его можно было импортировать из клиентского кода (см. exports."./funnel-steps"
 * в package.json).
 */
export const FUNNEL_STEPS = [
	"start",
	"consult_click",
	"free_group_click",
	"paid_group_click",
	"guide_click",
	"book_click",
	"consent",
	"marketing_consent",
	"name",
	"category",
	"issue",
	"email",
	"phone",
	"deal",
	"subscribe",
] as const;
export type FunnelStep = (typeof FUNNEL_STEPS)[number];
