import { Button, Input, Loader, useKumoToastManager } from "@cloudflare/kumo";
import { ArrowLeftIcon, ClipboardTextIcon, KeyIcon, TrashIcon } from "@phosphor-icons/react";
import { type FormEvent, useEffect, useState } from "react";
import { useNavigate } from "react-router";
import {
	useApiTokenDomainOptions,
	useApiTokens,
	useCreateApiToken,
	useDeleteApiToken,
} from "~/queries/api-tokens";
import { useMe } from "~/queries/auth";
import type { CreatedApiToken } from "~/types";

function formatDate(value: string | null): string {
	if (!value) return "Never";
	return new Date(value).toLocaleString();
}

function localDateTimeToIso(value: string): string | null {
	if (!value) return null;
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return null;
	return date.toISOString();
}

function buildExampleRequest(createdToken: CreatedApiToken): string {
	const origin = typeof window === "undefined" ? "https://email.ratt.ing" : window.location.origin;
	const domain = createdToken.domains[0] ?? "example.com";
	const sender = `support@${domain}`;
	const body = JSON.stringify(
		{
			from: {
				email: sender,
				name: "Support",
			},
			to: "customer@example.com",
			cc: ["ops@example.com"],
			subject: "Thanks for reaching out",
			html: "<p>Hey there,</p><p>We got your request and will follow up shortly.</p><p>Regards,<br>Support</p>",
			text: "Hey there,\n\nWe got your request and will follow up shortly.\n\nRegards,\nSupport",
		},
		null,
		2,
	);
	return `curl --request POST "${origin}/api/v1/send-email" \\
  -H "CF-Access-Client-Id: YOUR_CF_ACCESS_CLIENT_ID" \\
  -H "CF-Access-Client-Secret: YOUR_CF_ACCESS_CLIENT_SECRET" \\
  -H "Authorization: Bearer ${createdToken.token}" \\
  -H "Content-Type: application/json" \\
  -d '${body.replace(/\n/g, "\n  ")}'`;
}

export default function ApiTokensRoute() {
	const navigate = useNavigate();
	const toastManager = useKumoToastManager();
	const { data: me, isLoading: isMeLoading } = useMe();
	const isActive = me?.user?.status === "active";
	const { data: domains = [], isLoading: isDomainsLoading } = useApiTokenDomainOptions(!!isActive);
	const { data: tokens = [], isLoading: isTokensLoading } = useApiTokens(!!isActive);
	const createToken = useCreateApiToken();
	const deleteToken = useDeleteApiToken();

	const [name, setName] = useState("");
	const [selectedDomains, setSelectedDomains] = useState<string[]>([]);
	const [expiresLocal, setExpiresLocal] = useState("");
	const [createdToken, setCreatedToken] = useState<CreatedApiToken | null>(null);

	useEffect(() => {
		setSelectedDomains((current) => {
			const next = current.filter((domain) => domains.includes(domain));
			if (next.length === 0 && domains.length === 1) return [domains[0] ?? ""].filter(Boolean);
			return next;
		});
	}, [domains]);

	const toggleDomain = (domain: string) => {
		setSelectedDomains((current) =>
			current.includes(domain)
				? current.filter((candidate) => candidate !== domain)
				: [...current, domain],
		);
	};

	const handleCreate = async (event: FormEvent) => {
		event.preventDefault();
		const expiresAt = localDateTimeToIso(expiresLocal);
		try {
			const created = await createToken.mutateAsync({
				name: name.trim(),
				domains: selectedDomains,
				expiresAt,
			});
			setCreatedToken(created);
			setName("");
			setSelectedDomains(domains.length === 1 ? [domains[0] ?? ""].filter(Boolean) : []);
			setExpiresLocal("");
			toastManager.add({ title: "API token created" });
		} catch (error: unknown) {
			const message = (error instanceof Error ? error.message : null) || "Failed to create API token";
			toastManager.add({ title: message, variant: "error" });
		}
	};

	const copyCreatedToken = async () => {
		if (!createdToken) return;
		await navigator.clipboard.writeText(createdToken.token);
		toastManager.add({ title: "Token copied" });
	};

	const copyExampleRequest = async () => {
		if (!createdToken) return;
		await navigator.clipboard.writeText(buildExampleRequest(createdToken));
		toastManager.add({ title: "Example copied" });
	};

	if (isMeLoading) {
		return (
			<div className="min-h-screen bg-kumo-recessed flex items-center justify-center">
				<Loader size="lg" />
			</div>
		);
	}

	if (!isActive) {
		return (
			<div className="min-h-screen bg-kumo-recessed">
				<div className="mx-auto max-w-xl px-4 py-12">
					<Button
						variant="ghost"
						size="sm"
						icon={<ArrowLeftIcon size={16} />}
						onClick={() => navigate("/")}
						className="mb-4"
					>
						Mailboxes
					</Button>
					<div className="rounded-lg border border-kumo-line bg-kumo-base p-6">
						<h1 className="text-lg font-semibold text-kumo-default mb-2">
							Active account required
						</h1>
						<p className="text-sm text-kumo-subtle">
							API tokens are available after your app account is active.
						</p>
					</div>
				</div>
			</div>
		);
	}

	return (
		<div className="min-h-screen bg-kumo-recessed">
			<div className="mx-auto max-w-3xl px-4 py-8 md:px-6 md:py-12">
				<div className="mb-6">
					<Button
						variant="ghost"
						size="sm"
						icon={<ArrowLeftIcon size={16} />}
						onClick={() => navigate("/")}
						className="mb-3"
					>
						Mailboxes
					</Button>
					<div className="flex items-center gap-3">
						<KeyIcon size={24} className="text-kumo-subtle" />
						<div>
							<h1 className="text-2xl font-bold text-kumo-default">API Tokens</h1>
							<p className="text-sm text-kumo-subtle mt-1">{me?.user?.email}</p>
						</div>
					</div>
				</div>

				<div className="space-y-5">
					<section className="rounded-lg border border-kumo-line bg-kumo-base p-5">
						<h2 className="text-base font-semibold text-kumo-default mb-4">Create Token</h2>
						<form onSubmit={handleCreate} className="space-y-4">
							<Input
								label="Name"
								value={name}
								onChange={(event) => setName(event.target.value)}
								placeholder="Zapier webhook"
								required
							/>
							<div>
								<div className="text-sm font-medium text-kumo-default mb-2">Domains</div>
								{isDomainsLoading ? (
									<Loader />
								) : domains.length === 0 ? (
									<p className="text-sm text-kumo-subtle">
										No sendable mailbox domains are available.
									</p>
								) : (
									<div className="grid gap-2 sm:grid-cols-2">
										{domains.map((domain) => (
											<label
												key={domain}
												className="flex items-center gap-2 rounded-md border border-kumo-line px-3 py-2 text-sm text-kumo-default"
											>
												<input
													type="checkbox"
													checked={selectedDomains.includes(domain)}
													onChange={() => toggleDomain(domain)}
												/>
												<span>{domain}</span>
											</label>
										))}
									</div>
								)}
							</div>
							<Input
								label="Expires"
								type="datetime-local"
								value={expiresLocal}
								onChange={(event) => setExpiresLocal(event.target.value)}
							/>
							<div className="flex justify-end">
								<Button
									type="submit"
									variant="primary"
									loading={createToken.isPending}
									disabled={!name.trim() || selectedDomains.length === 0}
								>
									Create Token
								</Button>
							</div>
						</form>

						{createdToken && (
							<div className="mt-5 rounded-md border border-kumo-line bg-kumo-recessed p-4">
								<div className="mb-2 text-sm font-medium text-kumo-default">
									New token
								</div>
								<textarea
									aria-label="New API token"
									readOnly
									value={createdToken.token}
									rows={3}
									className="w-full resize-none rounded-md border border-kumo-line bg-kumo-base px-3 py-2 text-sm text-kumo-default outline-none"
								/>
								<div className="mt-3 flex justify-end">
									<Button
										type="button"
										variant="secondary"
										icon={<ClipboardTextIcon size={16} />}
										onClick={copyCreatedToken}
									>
										Copy Token
									</Button>
								</div>
								<div className="mt-5">
									<div className="mb-2 text-sm font-medium text-kumo-default">
										Example request
									</div>
									<textarea
										aria-label="Example send-email request"
										readOnly
										value={buildExampleRequest(createdToken)}
										rows={18}
										className="w-full resize-none rounded-md border border-kumo-line bg-kumo-base px-3 py-2 font-mono text-xs text-kumo-default outline-none"
									/>
									<div className="mt-3 flex justify-end">
										<Button
											type="button"
											variant="secondary"
											icon={<ClipboardTextIcon size={16} />}
											onClick={copyExampleRequest}
										>
											Copy Example
										</Button>
									</div>
								</div>
							</div>
						)}
					</section>

					<section className="rounded-lg border border-kumo-line bg-kumo-base overflow-hidden">
						<div className="border-b border-kumo-line px-5 py-4">
							<h2 className="text-base font-semibold text-kumo-default">Active Tokens</h2>
						</div>
						{isTokensLoading ? (
							<div className="flex justify-center py-12">
								<Loader size="lg" />
							</div>
						) : tokens.length === 0 ? (
							<div className="px-5 py-10 text-center text-sm text-kumo-subtle">
								No active tokens.
							</div>
						) : (
							tokens.map((token, index) => (
								<div
									key={token.id}
									className={`grid gap-3 px-5 py-4 md:grid-cols-[1fr_160px_auto] md:items-center ${
										index > 0 ? "border-t border-kumo-line" : ""
									}`}
								>
									<div className="min-w-0">
										<div className="truncate text-sm font-medium text-kumo-default">
											{token.name}
										</div>
										<div className="truncate text-xs text-kumo-subtle">
											{token.prefix} - {token.domains.join(", ")}
										</div>
									</div>
									<div className="text-xs text-kumo-subtle">
										Expires: {formatDate(token.expiresAt)}
									</div>
									<Button
										variant="ghost"
										size="sm"
										icon={<TrashIcon size={16} />}
										loading={deleteToken.isPending}
										onClick={() => deleteToken.mutate(token.id)}
									>
										Revoke
									</Button>
								</div>
							))
						)}
					</section>
				</div>
			</div>
		</div>
	);
}
