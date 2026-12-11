import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { hostname } from 'node:os';
import { isAbsolute } from 'node:path';

import type { ProviderSessionImportRequest, SessionMessageRole } from '@happier-dev/protocol';

import { importFullReplay } from '@/agent/acp/history/importAcpReplayHistory';
import { buildConfiguredAcpBackendSessionMetadata } from '@/agent/acp/catalog/configured/buildConfiguredAcpBackendSessionMetadata';
import { materializeConfiguredAcpEnvironment } from '@/agent/acp/catalog/configured/materializeConfiguredAcpEnvironment';
import { resolveConfiguredAcpBackendFromAccountSettings } from '@/agent/acp/catalog/configured/resolveConfiguredAcpBackendFromAccountSettings';
import { buildAcpAgentMessageEnvelope } from '@/api/session/acpMessageEnvelope';
import { resolveAcpSessionMessageRole } from '@/api/session/messageRole';
import { DirectSessionsProviderUnavailableError } from '@/backends/directSessions/providerOps';
import { resolveQoderAcpSessionDirectory } from '@/backends/qoder/directSessions/resolveQoderAcpSessionDirectory';
import { createConfiguredAcpProbeBackend } from '@/capabilities/probes/createConfiguredAcpProbeBackend';
import type { Credentials } from '@/persistence';
import { updateSessionMetadataWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';
import { tryDecryptSessionMetadata } from '@/session/transport/encryption/sessionEncryptionContext';
import { commitSessionStoredMessage, getOrCreateSessionByTag } from '@/session/transport/http/sessionsHttp';
import { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';

import { buildImportedMessageContent } from './importDirectSessionTranscript';

export async function resolveConfiguredAcpSessionHistory(credentials: Credentials, backendId: string) {
  const { settings } = await bootstrapAccountSettingsContext({ credentials, mode: 'blocking', refresh: 'force' });
  const configured = resolveConfiguredAcpBackendFromAccountSettings(settings, backendId);
  if (!configured?.capabilities.supportsLoadSession) {
    throw new DirectSessionsProviderUnavailableError('This ACP backend is unavailable or is not configured to load sessions.');
  }
  const backendTarget = { kind: 'configuredAcpBackend' as const, backendId: configured.backendId };
  return {
    title: configured.title,
    recoverDirectory: (sessionId: string, signal: AbortSignal) => resolveQoderAcpSessionDirectory({
      command: configured.command,
      args: configured.args,
      sessionId,
      signal,
      resolveEnvironment: () => ({
        ...process.env,
        ...materializeConfiguredAcpEnvironment({ backend: configured, accountSettings: settings, credentials }),
      }),
    }),
    createBackend: async (cwd: string) => {
      const backend = await createConfiguredAcpProbeBackend({
        agentId: 'customAcp', backendTarget, cwd, credentials, accountSettings: settings,
      });
      if (!backend) throw new DirectSessionsProviderUnavailableError('The ACP backend could not be started.');
      return backend;
    },
  };
}

async function readAvailableDirectory(directory: string | undefined | null): Promise<string | null> {
  return directory && isAbsolute(directory) && (await stat(directory).catch(() => null))?.isDirectory() ? directory : null;
}

export async function importConfiguredAcpSession(params: Readonly<{
  request: ProviderSessionImportRequest;
  backendId: string;
  credentials: Credentials;
  signal: AbortSignal;
  onWriting: () => void;
}>): Promise<string> {
  const { credentials, request, backendId, signal } = params;
  const { remoteSessionId, machineId, directoryHint } = request;
  const configured = await resolveConfiguredAcpSessionHistory(credentials, backendId);
  const directory = await readAvailableDirectory(directoryHint)
    ?? await readAvailableDirectory(await configured.recoverDirectory(remoteSessionId, signal));
  if (!directory) {
    throw new DirectSessionsProviderUnavailableError('The original session’s working directory is unavailable on this machine.');
  }
  signal.throwIfAborted();
  const backend = await configured.createBackend(directory);
  const dispose = () => { void backend.dispose({ preserveProviderSession: true }).catch(() => undefined); };
  signal.addEventListener('abort', dispose, { once: true });
  const loaded = await (async () => {
    try {
      signal.throwIfAborted();
      return await backend.loadSessionWithReplayCapture(remoteSessionId);
    } finally {
      signal.removeEventListener('abort', dispose);
      await backend.dispose({ preserveProviderSession: true });
    }
  })();
  signal.throwIfAborted();
  if (loaded.sessionId !== remoteSessionId || loaded.replay.length === 0) {
    throw new DirectSessionsProviderUnavailableError('The ACP backend did not return history for the selected session.');
  }

  const tag = 'provider-import:v1:' + createHash('sha256').update(JSON.stringify([machineId, backendId, remoteSessionId])).digest('hex');
  const metadata = {
    tag, path: directory, host: hostname(), machineId, flavor: `acp:${backendId}`,
    ...(request.titleHint ? { name: request.titleHint } : {}),
    ...buildConfiguredAcpBackendSessionMetadata({ backendId, title: configured.title }),
    customAcpSessionId: remoteSessionId,
  };
  const { session } = await getOrCreateSessionByTag({
    credentials, tag, metadata, agentState: null,
    sourceCreatedAtMs: request.sourceCreatedAtMs,
    sourceUpdatedAtMs: request.sourceUpdatedAtMs,
  });
  const existing = tryDecryptSessionMetadata({ credentials, rawSession: session });
  if (!existing || existing.tag !== tag) throw new Error('Could not verify the imported session.');
  if (existing.externalHistoryImportV1) return session.id;

  params.onWriting();
  const commit = async (raw: Record<string, unknown>, messageRole: SessionMessageRole, localId: string) => {
    signal.throwIfAborted();
    await commitSessionStoredMessage({
      token: credentials.token,
      sessionId: session.id,
      content: buildImportedMessageContent({ rawSession: session, credentials, raw }),
      messageRole,
      localId: `provider-import:v1:${createHash('sha256').update(localId).digest('hex')}`,
    });
  };
  await importFullReplay({
    provider: `acp:${backendId}`, remoteSessionId,
    session: {
      sendUserTextMessageCommitted: (text, opts) => commit({
        role: 'user', content: { type: 'text', text }, meta: { sentFrom: 'cli', source: 'cli', ...opts.meta },
      }, 'user', opts.localId),
      sendAgentMessageCommitted: (provider, body, opts) => commit(
        buildAcpAgentMessageEnvelope({ provider, body, meta: opts.meta }), resolveAcpSessionMessageRole(body), opts.localId,
      ),
    },
  }, loaded.replay);
  signal.throwIfAborted();
  await updateSessionMetadataWithRetry({
    token: credentials.token, credentials, sessionId: session.id, rawSession: session,
    updater: (current) => ({
      ...current,
      externalHistoryImportV1: { v: 1, providerId: 'customAcp', backendId, remoteSessionId, importedAtMs: Date.now() },
    }),
  });
  return session.id;
}
