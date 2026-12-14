import { randomUUID } from 'crypto';
import {
    API_ROUTES,
    isContextResponse,
    isPushResponse,
    isStatusResponse,
    PROTOCOL_VERSION,
    type BridgeReason,
    type PushResponse,
} from '@add-to-terminal/protocol';
import type { DshDeliveryPort, DshStatus, SinkResult } from '../../ports/delivery';
import type { Logger } from '../../ports/logger';
import type { ExtensionSettingsPort } from '../../ports/settings';
import { focusSurface } from './focus';
import { httpJson } from './http';
import { DshBridgeDirectory, isUnsentCode, type DshBridge } from './discovery';

const STATUS_TIMEOUT_MS = 1_200;
const CONTEXT_TIMEOUT_MS = 800;
const PUSH_TIMEOUT_MS = 4_000;

function editionText(edition: DshBridge['edition'] | undefined): string {
    switch (edition) {
        case 'desktop': return 'DSH 桌面版';
        case 'web': return 'DSH 网页版';
        case 'cli': return 'DSH';
        default: return 'DSH';
    }
}

function reasonText(reason: BridgeReason): string {
    switch (reason) {
        case 'no-page': return '没有打开的 DSH 页面。';
        case 'no-writable-page': return '当前没有可写入的 DSH 页面（请在 DSH 里选择一个会话）。';
        case 'not-writable': return '目标 DSH 页面当前没有输入框（未选择会话或正在提交）。';
        case 'no-ack': return '已推送到 DSH，但未收到插入确认（页面可能正在提交）。';
        case 'insert-failed': return 'DSH 输入框拒绝了这次插入。';
        case 'no-composer': return 'DSH 页面当前没有可用的输入框。';
        case 'wrong-instance': return '目标 DSH 页面属于另一个 DSH 实例（宿主可能已重启）。';
        case 'text-too-long': return '内容过长，DSH 桥接已拒绝。';
        case 'invalid-request': return 'DSH 桥接认为请求无效。';
        case 'disposed': return 'DSH 桥接正在卸载或重启。';
        default: return 'DSH 投递被拒绝（未知原因）。';
    }
}

function failureFromReason(reason: BridgeReason, message?: string): SinkResult {
    const uncertain = reason === 'no-ack';
    const unavailable = reason === 'no-page' || reason === 'disposed';
    return {
        ok: false,
        detail: message ?? reasonText(reason),
        ...(uncertain ? { uncertain: true } : {}),
        ...(unavailable ? { unavailable: true } : {}),
    };
}

function authFailure(bridge: DshBridge): SinkResult {
    return {
        ok: false,
        detail: `DSH 桥接令牌不匹配（${bridge.url}）。请确认插件与发现文件属于同一实例。`,
    };
}

function isDefiniteResponse(result: { status: number; json?: unknown }, guard: (value: unknown) => boolean): boolean {
    return result.status === 200 && guard(result.json);
}

export class DshSink implements DshDeliveryPort {
    constructor(
        private readonly directory: DshBridgeDirectory,
        private readonly settings: Pick<ExtensionSettingsPort, 'getDshFocus'>,
        private readonly logger: Logger,
    ) {}

    /**
     * Deliver rendered text to whichever DSH session is currently selected.
     * The Host picks the active writable page; no page list or remembered page
     * is involved.
     */
    async deliver(render: (cwd: string | undefined) => string): Promise<SinkResult> {
        const resolved = await this.directory.resolve();
        if (resolved.bridge === undefined) {
            if (resolved.fatal) this.logger.warn(resolved.detail ?? 'DSH bridge unavailable');
            return {
                ok: false,
                detail: resolved.detail ?? 'DSH 不可用。',
                unavailable: !resolved.fatal,
            };
        }
        const bridge = resolved.bridge;

        let contextResult;
        try {
            contextResult = await httpJson(`${bridge.url}${API_ROUTES.context}`, {
                method: 'GET',
                token: bridge.token,
                timeoutMs: CONTEXT_TIMEOUT_MS,
            });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return { ok: false, detail: `无法读取 DSH 会话上下文：${message}` };
        }
        if (contextResult.status === 401 || contextResult.status === 403) return authFailure(bridge);
        if (!isContextResponse(contextResult.json)) {
            return { ok: false, detail: `DSH 会话上下文响应异常（HTTP ${contextResult.status}）。` };
        }
        if (!contextResult.json.ok) {
            return failureFromReason(contextResult.json.reason, contextResult.json.message);
        }

        const context = contextResult.json;
        const text = render(context.cwd ?? undefined);
        if (text.trim() === '') {
            return { ok: false, detail: '没有可投递的内容。' };
        }

        let pushed;
        try {
            pushed = await httpJson(`${bridge.url}${API_ROUTES.push}`, {
                method: 'POST',
                token: bridge.token,
                timeoutMs: PUSH_TIMEOUT_MS,
                body: {
                    instanceId: bridge.instanceId,
                    nonce: randomUUID(),
                    text,
                },
            });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (isUnsentCode(error)) {
                return { ok: false, detail: `投递失败：${message}` };
            }
            return {
                ok: false,
                uncertain: true,
                detail: `投递结果未知：${message}。未自动回退，以免重复插入。`,
            };
        }

        if (pushed.status === 401 || pushed.status === 403) return authFailure(bridge);
        if (pushed.status === 400 || pushed.status === 413) {
            return {
                ok: false,
                detail: pushed.status === 413 ? '内容过长，DSH 桥接已拒绝。' : 'DSH 桥接认为请求无效。',
            };
        }
        if (!isDefiniteResponse(pushed, isPushResponse)) {
            return {
                ok: false,
                uncertain: true,
                detail: `DSH 投递响应异常（HTTP ${pushed.status}）。未自动回退，以免重复插入。`,
            };
        }

        const response = pushed.json as PushResponse;
        if (!response.ok || !response.delivered) {
            return failureFromReason(response.reason, response.message);
        }

        if (this.settings.getDshFocus()) {
            void focusSurface(bridge).then(undefined, () => undefined);
        }
        return {
            ok: true,
            detail: `已插入 ${editionText(bridge.edition)}输入框（${response.label}）`,
        };
    }

    /** Current connection/session summary for the status bar. */
    async status(): Promise<DshStatus> {
        const resolved = await this.directory.resolve();
        if (resolved.bridge === undefined) {
            return {
                kind: resolved.fatal ? 'problem' : 'unavailable',
                ...(resolved.detail === undefined ? {} : { detail: resolved.detail }),
            };
        }
        const bridge = resolved.bridge;

        let response;
        try {
            response = await httpJson(`${bridge.url}${API_ROUTES.status}`, {
                method: 'GET',
                token: bridge.token,
                timeoutMs: STATUS_TIMEOUT_MS,
            });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return { kind: 'problem', edition: bridge.edition, detail: `无法读取 DSH 状态：${message}` };
        }
        if (response.status === 401 || response.status === 403) {
            return { kind: 'problem', edition: bridge.edition, detail: authFailure(bridge).detail };
        }
        if (!isStatusResponse(response.json)) {
            return {
                kind: 'problem',
                edition: bridge.edition,
                detail: `DSH 状态响应异常（HTTP ${response.status}，协议 ${PROTOCOL_VERSION}）。`,
            };
        }
        const payload = response.json;
        if (payload.target === null) {
            return {
                kind: 'no-target',
                edition: bridge.edition,
                pageCount: payload.pageCount,
            };
        }
        return {
            kind: 'ready',
            edition: payload.target.edition,
            target: payload.target,
            pageCount: payload.pageCount,
        };
    }
}

export { editionText };
