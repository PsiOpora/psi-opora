import type { ConsultationSession } from "../types/context";
import type { StorageAdapter } from "./redis";

export function withSessionMigration(
	storage: StorageAdapter<ConsultationSession>,
): StorageAdapter<ConsultationSession> {
	return {
		async read(key) {
			const session = await storage.read(key);
			if (!session || !("bookPreorder" in session)) return session;

			// Не возобновляем консультацию, оставшуюся в сессии предзаказа.
			const {
				bookPreorder: _bookPreorder,
				scenario: _scenario,
				...rest
			} = session;
			return rest;
		},
		write: (key, value) => storage.write(key, value),
		delete: (key) => storage.delete(key),
	};
}
