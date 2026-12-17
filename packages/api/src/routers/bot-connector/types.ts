export interface BotConnectorView {
	messenger: "telegram" | "max" | "vk";
	openLineId: string;
	webhookConfigured: boolean;
	hasToken: boolean;
	updatedAt: string;
}
