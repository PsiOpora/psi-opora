import { expect, mock, test } from "bun:test";

const sent: string[] = [];
const marked: string[] = [];
mock.module("@psi-opora/db/queries", () => ({
	listDueGuideFollowUps: async () =>
		["1", "2"].map((id) => ({
			sessionKey: id,
			delivery: { id, userId: id, messenger: "max" },
			campaign: {
				followUpMessage: "Напоминание",
				diagnosticCtaText: "Записаться",
			},
		})),
	markGuideFollowUpSent: async (id: string) => marked.push(id),
	insertBotMessage: async () => null,
}));
mock.module("@psi-opora/bot-core", () => ({
	createRedisClient: () => ({
		get: async (key: string) => (key === "1" ? { operatorMode: true } : null),
	}),
	appendDealComment: async () => {},
}));
mock.module("./messenger", () => ({
	sendMessengerMessage: async (_: string, user: string) => sent.push(user),
}));
const { sendGuideFollowUps } = await import("./guide-follow-ups");

test("отложенное приглашение пропускает диалог оператора", async () => {
	expect(await sendGuideFollowUps()).toEqual({ sent: 1, errors: 0 });
	expect(sent).toEqual(["2"]);
	expect(marked).toEqual(["2"]);
});
