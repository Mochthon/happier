import type { ProviderSessionImportRequest } from '@happier-dev/protocol';

import { randomUUID } from '@/platform/randomUUID';
import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';
import { observeActionOperationTerminal } from '@/sync/domains/actionOperations/observeActionOperationTerminal';
import { machineProviderSessionImportStart } from '@/sync/ops/machineDirectSessions';
import { t } from '@/text';

export async function importProviderSession(
    request: Omit<ProviderSessionImportRequest, 'requestId'>,
    options: Readonly<{ serverId?: string | null; signal: AbortSignal }>,
): Promise<string> {
    const requestId = randomUUID();
    const start = await machineProviderSessionImportStart({ ...request, requestId }, { serverId: options.serverId });
    if (!start.ok) {
        throw new Error(start.error === 'provider_session_import_requires_daemon_upgrade'
            ? t('directSessions.browseImportRequiresDaemonUpgrade') : start.error);
    }
    const { operation } = start;
    actionOperationStore.mergeFullSnapshot(operation);
    const completed = await observeActionOperationTerminal({
        accountId: operation.scope.accountId,
        machineId: operation.scope.machineId,
        actionId: operation.actionId,
        requestId: operation.requestId ?? requestId,
        signal: options.signal,
    });
    const sessionId = (completed.result as { sessionId?: unknown } | undefined)?.sessionId;
    if (completed.state === 'succeeded' && typeof sessionId === 'string' && sessionId) return sessionId;
    throw new Error(completed.error?.error ?? t('chatFooter.directImportStatusUnavailable'));
}
