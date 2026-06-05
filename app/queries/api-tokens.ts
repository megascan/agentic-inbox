import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import api from "~/services/api";
import type { ApiToken, CreatedApiToken } from "~/types";
import { queryKeys } from "./keys";

export function useApiTokenDomainOptions(enabled: boolean) {
	return useQuery<string[]>({
		queryKey: queryKeys.apiTokens.domainOptions,
		queryFn: () => api.listApiTokenDomainOptions(),
		enabled,
	});
}

export function useApiTokens(enabled: boolean) {
	return useQuery<ApiToken[]>({
		queryKey: queryKeys.apiTokens.all,
		queryFn: () => api.listApiTokens(),
		enabled,
	});
}

export function useCreateApiToken() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (data: { name: string; domains: string[]; expiresAt?: string | null }) =>
			api.createApiToken(data),
		onSuccess: (_data: CreatedApiToken) => {
			qc.invalidateQueries({ queryKey: queryKeys.apiTokens.all });
			qc.invalidateQueries({ queryKey: queryKeys.apiTokens.admin });
		},
	});
}

export function useDeleteApiToken() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (tokenId: string) => api.deleteApiToken(tokenId),
		onSuccess: () => {
			qc.invalidateQueries({ queryKey: queryKeys.apiTokens.all });
			qc.invalidateQueries({ queryKey: queryKeys.apiTokens.admin });
		},
	});
}

export function useAdminApiTokens(enabled: boolean) {
	return useQuery<ApiToken[]>({
		queryKey: queryKeys.apiTokens.admin,
		queryFn: () => api.listAdminApiTokens(),
		enabled,
	});
}

export function useDeleteAdminApiToken() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (tokenId: string) => api.deleteAdminApiToken(tokenId),
		onSuccess: () => {
			qc.invalidateQueries({ queryKey: queryKeys.apiTokens.all });
			qc.invalidateQueries({ queryKey: queryKeys.apiTokens.admin });
		},
	});
}
