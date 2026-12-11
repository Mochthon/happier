import type { AcpBackendDefinitionV1 } from '@happier-dev/protocol';

export const ACP_BACKEND_PRESETS = [
    { id: 'qoder', title: 'Qoder CLI', command: 'qodercli', args: ['--acp'], docsUrl: 'https://qoder.com/cli' },
    { id: 'qodercn', title: 'QoderCN CLI', command: 'qoderclicn', args: ['--acp'], docsUrl: 'https://qoder.cn/cli' },
    { id: 'trae', title: 'TRAE CLI', command: 'traecli', args: ['acp', 'serve'], docsUrl: 'https://docs.trae.cn/cli_get-started-with-trae-cli-2' },
] as const;

export function createDraftAcpBackend(now = Date.now()): AcpBackendDefinitionV1 {
    return {
        id: '',
        name: '',
        title: '',
        command: '',
        args: [],
        env: {},
        auth: {
            support: 'unsupported',
        },
        transportProfile: 'generic',
        defaultMode: undefined,
        defaultModel: undefined,
        capabilities: {
            supportsLoadSession: false,
            supportsModes: 'unknown',
            supportsModels: 'unknown',
            supportsConfigOptions: 'unknown',
            promptImageSupport: 'unknown',
        },
        createdAt: now,
        updatedAt: now,
    };
}

export function createPresetAcpBackendDraft(
    presetId: string | undefined,
    backends: readonly AcpBackendDefinitionV1[],
): AcpBackendDefinitionV1 {
    const draft = createDraftAcpBackend();
    const preset = ACP_BACKEND_PRESETS.find((entry) => entry.id === presetId);
    if (!preset) return draft;

    const taken = new Set(backends.flatMap(({ id, name }) => [id, name]));
    let id: string = preset.id;
    for (let suffix = 2; taken.has(id); suffix += 1) {
        id = `${preset.id}-${suffix}`;
    }

    return {
        ...draft,
        id,
        name: id,
        title: preset.title,
        command: preset.command,
        args: [...preset.args],
        auth: { support: 'manual_only', docsUrl: preset.docsUrl },
        capabilities: { ...draft.capabilities, supportsLoadSession: true },
    };
}
