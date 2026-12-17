import type { Context, SessionFlavor } from "grammy";
import type { ScenarioState } from "../scenario/engine";

export interface ConsultationSession {
	step: "name" | "phone" | "email" | "done";
	/** Состояние сценария целевых веток бота. */
	scenario?: ScenarioState;
	consentGiven?: boolean;
	name?: string;
	phone?: string;
	phoneAttempts?: number;
	emailAttempts?: number;
	email?: string;
	campaign?: string;
	source?: string;
	/** ClientID Яндекс.Метрики визита, с которого пришёл клиент (см. extractYmClientId) —
	 * нужен, чтобы при создании сделки отправить в Метрику офлайн-конверсию
	 * «Запись на консультацию», привязанную к исходному рекламному визиту. */
	ymClientId?: string;
	/** Запасной идентификатор — id клика по объявлению Директа (см.
	 * extractYmClientId), на случай если ClientID не захватился. */
	yclid?: string;
	/** Диалог передан оператору: автоматические сценарии молчат до явного
	 * действия клиента (кнопка ветки/«Главное меню»). */
	operatorMode?: boolean;
}

export type AppContext = Context & SessionFlavor<ConsultationSession>;
