"use client";

import { useQueryClient } from "@tanstack/react-query";
import { BanIcon, ShieldOffIcon, Trash2Icon } from "lucide-react";
import { useTransition } from "react";
import { toast } from "sonner";
import { invalidateAroundMerge } from "@/components/inbox/merge-invalidate";
import type {
	CurrentOperator,
	SelectedClient,
} from "@/components/inbox/thread-pane";
import { Button } from "@/components/ui/button";
import { orpcClient } from "@/lib/orpc/client";

/**
 * Блокировка и удаление клиента — действуют на всю группу объединённых
 * каналов разом (см. block.ts/delete-client.ts в packages/api).
 * Блокировка обратима: боты начинают игнорировать сообщения клиента,
 * переписка при этом сохраняется. Удаление — необратимо: стирает профиль,
 * историю, заметки и связи из нашей БД и по возможности закрывает
 * диалоги в Открытых линиях Bitrix24 (в мессенджере у клиента переписка остаётся).
 */
export function BlockSection({
	selected,
	operator,
	blockedAt,
	partiallyBlocked,
	blockedByOperatorName,
	onDeleted,
}: {
	selected: SelectedClient;
	operator: CurrentOperator | null;
	blockedAt: string | null;
	partiallyBlocked: boolean;
	blockedByOperatorName: string | null;
	onDeleted: (client: SelectedClient) => void;
}) {
	const queryClient = useQueryClient();
	const [pending, start] = useTransition();

	const invalidate = () => invalidateAroundMerge(queryClient, [selected]);

	const block = () => {
		if (
			!window.confirm(
				"Заблокировать клиента? Боты перестанут отвечать на его сообщения во всех связанных каналах, сообщения не попадут в Открытую линию.",
			)
		)
			return;
		start(async () => {
			try {
				await orpcClient.messages.blockClient({
					messenger: selected.messenger,
					userId: selected.userId,
					operatorId: operator?.id,
					operatorName: operator?.name,
				});
			} catch {
				toast.error("Не удалось заблокировать клиента");
				return;
			}
			invalidate();
			toast.success("Клиент заблокирован");
		});
	};

	const unblock = () => {
		start(async () => {
			try {
				await orpcClient.messages.unblockClient({
					messenger: selected.messenger,
					userId: selected.userId,
				});
			} catch {
				toast.error("Не удалось снять блокировку");
				return;
			}
			invalidate();
			toast.success("Блокировка снята");
		});
	};

	const remove = () => {
		if (
			!window.confirm(
				"Удалить клиента безвозвратно? Из базы исчезнут профиль, вся переписка, заметки и связи каналов. Диалоги в Открытых линиях Bitrix24 будут закрыты по возможности. Переписка в самом мессенджере у клиента останется.",
			)
		)
			return;
		start(async () => {
			try {
				await orpcClient.messages.deleteClient({
					messenger: selected.messenger,
					userId: selected.userId,
				});
			} catch {
				toast.error("Не удалось удалить клиента");
				return;
			}
			invalidate();
			onDeleted(selected);
			toast.success("Клиент удалён");
		});
	};

	return (
		<div className="flex flex-col gap-2">
			<div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground uppercase">
				<BanIcon className="size-3.5" />
				Ограничения
			</div>

			{blockedAt ? (
				<>
					<p className="text-xs text-muted-foreground">
						{partiallyBlocked
							? "Заблокированы только некоторые каналы клиента"
							: "Клиент заблокирован"}
						{blockedByOperatorName ? ` — ${blockedByOperatorName}` : ""}.
						Сообщения из заблокированных каналов не попадают в Открытую линию.
					</p>
					<Button
						type="button"
						variant="outline"
						size="sm"
						className="self-start"
						onClick={unblock}
						disabled={pending}
					>
						<ShieldOffIcon data-icon="inline-start" />
						Снять блокировку
					</Button>
				</>
			) : null}
			{(!blockedAt || partiallyBlocked) && (
				<Button
					type="button"
					variant="outline"
					size="sm"
					className="self-start"
					onClick={block}
					disabled={pending}
				>
					<BanIcon data-icon="inline-start" />
					{partiallyBlocked
						? "Заблокировать все каналы"
						: "Заблокировать клиента"}
				</Button>
			)}

			<Button
				type="button"
				variant="destructive"
				size="sm"
				className="self-start"
				onClick={remove}
				disabled={pending}
			>
				<Trash2Icon data-icon="inline-start" />
				Удалить клиента
			</Button>
		</div>
	);
}
