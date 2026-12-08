"use client";

import type { BlockedClientItem } from "@psi-opora/api";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
	BanIcon,
	Loader2Icon,
	SearchIcon,
	ShieldOffIcon,
	Trash2Icon,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { orpc } from "@/lib/orpc/client";

const MESSENGER_LABELS: Record<string, string> = {
	telegram: "Telegram",
	max: "MAX",
	"telegram-personal": "Telegram (личный)",
	"whatsapp-personal": "WhatsApp (личный)",
	"max-personal": "MAX (личный)",
};

function displayName(client: BlockedClientItem): string {
	const full =
		client.name ??
		[client.firstName, client.lastName].filter(Boolean).join(" ");
	return full || (client.username ? `@${client.username}` : client.userId);
}

function formatDate(iso: string | null): string {
	if (!iso) return "";
	return new Date(iso).toLocaleString("ru-RU", {
		day: "numeric",
		month: "long",
		year: "numeric",
		hour: "2-digit",
		minute: "2-digit",
	});
}

/**
 * Управление блокировками клиентов: заблокированный клиент игнорируется
 * ботами во всех своих каналах (см. block.ts в packages/api), сообщения
 * не попадают в Открытые линии. Отсюда же клиента можно полностью удалить —
 * стираются профиль, переписка, заметки и связи каналов, диалоги в
 * Открытых линиях Bitrix24 закрываются по возможности.
 */
export default function BlockedClientsPage() {
	const queryClient = useQueryClient();
	const [search, setSearch] = useState("");
	const debouncedSearch = useDebouncedValue(search.trim(), 300);

	const blockedQuery = useQuery(orpc.messages.blockedClients.queryOptions());
	const searchQuery = useQuery(
		orpc.messages.searchClients.queryOptions({
			input: { query: debouncedSearch },
			enabled: debouncedSearch.length > 0,
		}),
	);

	const invalidate = () => {
		queryClient.invalidateQueries({
			queryKey: orpc.messages.blockedClients.key(),
		});
		queryClient.invalidateQueries({
			queryKey: orpc.messages.searchClients.key(),
		});
	};

	const blockMutation = useMutation(
		orpc.messages.blockClient.mutationOptions({
			onSuccess: () => {
				invalidate();
				toast.success("Клиент заблокирован");
			},
			onError: (error) =>
				toast.error(error.message || "Не удалось заблокировать"),
		}),
	);
	const unblockMutation = useMutation(
		orpc.messages.unblockClient.mutationOptions({
			onSuccess: () => {
				invalidate();
				toast.success("Блокировка снята");
			},
			onError: (error) =>
				toast.error(error.message || "Не удалось снять блокировку"),
		}),
	);
	const deleteMutation = useMutation(
		orpc.messages.deleteClient.mutationOptions({
			onSuccess: () => {
				invalidate();
				toast.success("Клиент удалён");
			},
			onError: (error) =>
				toast.error(error.message || "Не удалось удалить клиента"),
		}),
	);

	const blocked = blockedQuery.data?.clients ?? [];
	const found = (searchQuery.data?.clients ?? []).filter(
		(client) =>
			!client.blockedAt &&
			!blocked.some(
				(b) => b.messenger === client.messenger && b.userId === client.userId,
			),
	);

	const pending =
		blockMutation.isPending ||
		unblockMutation.isPending ||
		deleteMutation.isPending;

	return (
		<div className="flex flex-col gap-6 p-6">
			<div>
				<h1 className="text-2xl font-semibold">Блокировки клиентов</h1>
				<p className="text-sm text-muted-foreground">
					Заблокированный клиент игнорируется ботами: его сообщения не
					обрабатываются сценарием и не попадают в Открытую линию. Блокировка
					действует на все объединённые каналы клиента.
				</p>
			</div>

			<Card>
				<CardHeader>
					<CardTitle>Заблокировать клиента</CardTitle>
					<CardDescription>
						Найдите клиента по имени, username или ID в мессенджере.
					</CardDescription>
				</CardHeader>
				<CardContent className="flex flex-col gap-3">
					<div className="relative max-w-md">
						<SearchIcon className="absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
						<Input
							value={search}
							onChange={(event) => setSearch(event.target.value)}
							placeholder="Имя, username или ID…"
							className="pl-8"
						/>
					</div>
					{searchQuery.isFetching && (
						<div className="flex items-center gap-2 text-sm text-muted-foreground">
							<Loader2Icon className="size-4 animate-spin" />
							Ищем…
						</div>
					)}
					{debouncedSearch && searchQuery.isError && (
						<QueryError
							message="Не удалось выполнить поиск"
							fetching={searchQuery.isFetching}
							retry={() => void searchQuery.refetch()}
						/>
					)}
					{debouncedSearch &&
						searchQuery.isSuccess &&
						!searchQuery.isFetching &&
						found.length === 0 && (
							<p className="text-sm text-muted-foreground">
								Никого не найдено.
							</p>
						)}
					{debouncedSearch && searchQuery.isSuccess && found.length > 0 && (
						<div className="flex flex-col divide-y rounded-lg border">
							{found.map((client) => (
								<div
									key={`${client.messenger}:${client.userId}`}
									className="flex items-center gap-3 px-3 py-2"
								>
									<div className="min-w-0 flex-1">
										<p className="truncate text-sm font-medium">
											{displayName(client)}
										</p>
										<p className="text-xs text-muted-foreground">
											{MESSENGER_LABELS[client.messenger] ?? client.messenger} ·
											ID {client.userId}
										</p>
									</div>
									<Button
										type="button"
										variant="outline"
										size="sm"
										disabled={pending}
										onClick={() =>
											blockMutation.mutate({
												messenger: client.messenger,
												userId: client.userId,
											})
										}
									>
										<BanIcon data-icon="inline-start" />
										Заблокировать
									</Button>
								</div>
							))}
						</div>
					)}
				</CardContent>
			</Card>

			<Card>
				<CardHeader>
					<CardTitle>Заблокированные</CardTitle>
					{blockedQuery.isSuccess && (
						<CardDescription>
							{blocked.length > 0
								? `Сейчас заблокировано: ${blocked.length}`
								: "Нет заблокированных клиентов"}
						</CardDescription>
					)}
				</CardHeader>
				<CardContent>
					{blockedQuery.isError ? (
						<QueryError
							message="Не удалось загрузить список заблокированных"
							fetching={blockedQuery.isFetching}
							retry={() => void blockedQuery.refetch()}
						/>
					) : blockedQuery.isLoading ? (
						<div className="flex items-center gap-2 text-sm text-muted-foreground">
							<Loader2Icon className="size-4 animate-spin" />
							Загружаем…
						</div>
					) : blocked.length === 0 ? null : (
						<div className="flex flex-col divide-y rounded-lg border">
							{blocked.map((client) => (
								<div
									key={`${client.messenger}:${client.userId}`}
									className="flex items-center gap-3 px-3 py-2"
								>
									<div className="min-w-0 flex-1">
										<p className="truncate text-sm font-medium">
											{displayName(client)}
										</p>
										<p className="text-xs text-muted-foreground">
											{MESSENGER_LABELS[client.messenger] ?? client.messenger} ·
											ID {client.userId}
											{client.blockedByOperatorName
												? ` · заблокировал(а) ${client.blockedByOperatorName}`
												: ""}
											{client.blockedAt
												? ` · ${formatDate(client.blockedAt)}`
												: ""}
										</p>
									</div>
									<Badge variant="secondary">Заблокирован</Badge>
									<Button
										type="button"
										variant="outline"
										size="sm"
										disabled={pending}
										onClick={() =>
											unblockMutation.mutate({
												messenger: client.messenger,
												userId: client.userId,
											})
										}
									>
										<ShieldOffIcon data-icon="inline-start" />
										Разблокировать
									</Button>
									<AlertDialog>
										<AlertDialogTrigger asChild>
											<Button
												type="button"
												variant="destructive"
												size="sm"
												disabled={pending}
											>
												<Trash2Icon data-icon="inline-start" />
												Удалить
											</Button>
										</AlertDialogTrigger>
										<AlertDialogContent>
											<AlertDialogHeader>
												<AlertDialogTitle>Удалить клиента?</AlertDialogTitle>
												<AlertDialogDescription>
													Из базы безвозвратно исчезнут профиль, вся переписка,
													заметки и связи каналов клиента. Диалоги в Открытых
													линиях Bitrix24 будут закрыты по возможности.
													Переписка в самом мессенджере у клиента останется.
												</AlertDialogDescription>
											</AlertDialogHeader>
											<AlertDialogFooter>
												<AlertDialogCancel>Отмена</AlertDialogCancel>
												<AlertDialogAction
													onClick={() =>
														deleteMutation.mutate({
															messenger: client.messenger,
															userId: client.userId,
														})
													}
												>
													Удалить безвозвратно
												</AlertDialogAction>
											</AlertDialogFooter>
										</AlertDialogContent>
									</AlertDialog>
								</div>
							))}
						</div>
					)}
				</CardContent>
			</Card>
		</div>
	);
}

function QueryError({
	message,
	fetching,
	retry,
}: {
	message: string;
	fetching: boolean;
	retry: () => void;
}) {
	return (
		<div className="flex items-center gap-2">
			<p role="alert" className="text-sm text-destructive">
				{message}
			</p>
			<Button
				type="button"
				variant="outline"
				size="sm"
				disabled={fetching}
				onClick={retry}
			>
				Повторить
			</Button>
		</div>
	);
}
