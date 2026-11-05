import type { QueryObserverResult, UseQueryOptions } from '@tanstack/react-query';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useRecoilValue } from 'recoil';
import { getKnowledgeStatusApi } from '~/api';
import { BsConfig, QueryKeys, TEndpointsConfig, TStartupConfig, dataService } from '~/types/chat';
import store from '~/store';

export const useGetEndpointsQuery = <TData = TEndpointsConfig>(
  config?: UseQueryOptions<TEndpointsConfig, unknown, TData>,
): QueryObserverResult<TData> => {
  const queriesEnabled = useRecoilValue<boolean>(store.queriesEnabled);
  return useQuery<TEndpointsConfig, unknown, TData>(
    [QueryKeys.endpoints],
    () => dataService.getAIEndpoints(),
    {
      staleTime: Infinity,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      refetchOnMount: false,
      ...config,
      enabled: (config?.enabled ?? true) === true && queriesEnabled,
    },
  );
};

export const useGetStartupConfig = (
  config?: UseQueryOptions<TStartupConfig>,
): QueryObserverResult<TStartupConfig> => {
  const queriesEnabled = useRecoilValue<boolean>(store.queriesEnabled);
  return useQuery<TStartupConfig>(
    [QueryKeys.startupConfig],
    () => dataService.getStartupConfig(),
    {
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      refetchOnMount: false,
      ...config,
      enabled: (config?.enabled ?? true) === true && queriesEnabled,
    },
  );
};


export const useGetBsConfig = (
  config?: UseQueryOptions<BsConfig>,
): QueryObserverResult<BsConfig> => {
  const queriesEnabled = useRecoilValue<boolean>(store.queriesEnabled);
  return useQuery<BsConfig>(
    [QueryKeys.bishengConfig],
    () => dataService.getBishengConfig().then(data => {
      // Ensure nested object fields have defaults to prevent runtime errors
      const defaultIcon = { image: '', enabled: false };
      if (!data.sidebarIcon) data.sidebarIcon = defaultIcon;
      if (!data.assistantIcon) data.assistantIcon = defaultIcon;
      if (!data.webSearch) data.webSearch = { enabled: false, tool: '', bingKey: '', bingUrl: '', prompt: '' };
      if (!data.voiceInput) data.voiceInput = { enabled: false, model: '' };
      if (!data.knowledgeBase) data.knowledgeBase = { enabled: false, prompt: '' };
      if (!data.fileUpload) data.fileUpload = { enabled: false, prompt: '' };
      if (!data.skillEntry) data.skillEntry = { enabled: false };
      if (!data.shougang) data.shougang = { enabled: false };

      // The brand runtime owns the tab favicon; assistant icons are chat avatars.
      return data;
    }),
    {
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
      // Config rarely changes within a session; don't refetch on every new
      // consumer mount (the send-triggered layout flip mounts several config
      // consumers and fired workstation/config repeatedly). Cache is shared by
      // key, so one fetch covers all consumers.
      refetchOnMount: false,
      staleTime: 5 * 60 * 1000,
      ...config,
      enabled: (config?.enabled ?? true) === true && queriesEnabled,
    },
  );
};

export const useModelBuilding = () => {
  const [shouldPoll, setShouldPoll] = useState(true);

  const { data, refetch } = useQuery({
    queryKey: ['knowledgeStatus'],
    queryFn: async () => {
      const res = await getKnowledgeStatusApi();

      if (res.data?.status === 'success') {
        setShouldPoll(false);
        return false
      }
      return true
    },
    refetchOnWindowFocus: false,
    enabled: shouldPoll,
    refetchInterval: shouldPoll ? 3000 : false,
  });

  return [data === undefined ? true : data, refetch] as const;
}
