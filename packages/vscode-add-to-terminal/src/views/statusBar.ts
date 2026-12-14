import * as vscode from 'vscode';
import { COMMAND_IDS } from '../commands/ids';
import type { DshStatus, DshStatusPort } from '../ports/delivery';
import type { DshDeliveryPreferencePort } from '../ports/preference';
import type { ExtensionSettingsPort } from '../ports/settings';

const REFRESH_INTERVAL_MS = 5_000;

function editionText(edition: 'desktop' | 'web' | 'cli' | 'unknown' | undefined): string {
    switch (edition) {
        case 'desktop': return 'DSH 桌面版';
        case 'web': return 'DSH 网页版';
        case 'cli': return 'DSH';
        default: return 'DSH';
    }
}

/**
 * The single DSH control in the window: shows whether the bridge is reachable,
 * which session would receive the next reference, and acts as the global
 * pause/resume switch when clicked.
 */
export class DshStatusBar implements vscode.Disposable {
    private readonly item: vscode.StatusBarItem;
    private readonly subscriptions: vscode.Disposable[] = [];
    private timer: NodeJS.Timeout | undefined;
    private requestGeneration = 0;
    private disposed = false;

    constructor(
        private readonly settings: Pick<ExtensionSettingsPort, 'getDestination'>,
        private readonly preference: DshDeliveryPreferencePort,
        private readonly dsh: DshStatusPort,
    ) {
        this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 90);
    }

    start(): void {
        this.item.show();
        const stopListening = this.preference.onDidChange(() => this.sync());
        this.subscriptions.push(
            { dispose: stopListening },
            vscode.workspace.onDidChangeConfiguration((event) => {
                if (event.affectsConfiguration('addToTerminal.destination')) this.sync();
            }),
        );
        this.sync();
    }

    /** Start, pause or retarget polling after either preference changes. */
    private sync(): void {
        if (this.disposed) return;
        this.requestGeneration += 1;
        if (this.settings.getDestination() === 'terminal') {
            this.stopTimer();
            this.renderTerminalMode();
            return;
        }
        if (this.preference.isPaused()) {
            this.stopTimer();
            this.renderPaused();
            return;
        }
        this.item.command = COMMAND_IDS.toggleDsh;
        this.startTimer();
        void this.refresh();
    }

    private startTimer(): void {
        if (this.timer !== undefined) return;
        this.timer = setInterval(() => {
            void this.refresh();
        }, REFRESH_INTERVAL_MS);
    }

    private stopTimer(): void {
        if (this.timer === undefined) return;
        clearInterval(this.timer);
        this.timer = undefined;
    }

    async refresh(): Promise<void> {
        if (this.disposed) return;
        if (this.settings.getDestination() === 'terminal') {
            this.requestGeneration += 1;
            this.renderTerminalMode();
            return;
        }
        if (this.preference.isPaused()) {
            this.requestGeneration += 1;
            this.renderPaused();
            return;
        }

        this.item.command = COMMAND_IDS.toggleDsh;
        const generation = ++this.requestGeneration;
        if (this.item.text === '') {
            this.item.text = '$(sync~spin) DSH 连接中…';
            this.item.tooltip = '正在检查 DSH 连接状态';
        }

        let status: DshStatus;
        try {
            status = await this.dsh.status();
        } catch (error) {
            if (generation !== this.requestGeneration || this.disposed) return;
            const message = error instanceof Error ? error.message : String(error);
            this.renderUnexpectedError(message);
            return;
        }
        if (generation !== this.requestGeneration || this.disposed) return;
        if (this.settings.getDestination() === 'terminal') {
            this.renderTerminalMode();
            return;
        }
        if (this.preference.isPaused()) {
            this.renderPaused();
            return;
        }
        this.renderStatus(status);
    }

    private renderStatus(status: DshStatus): void {
        if (status.kind === 'ready' && status.target !== undefined) {
            const edition = editionText(status.edition);
            this.item.text = `$(plug) ${edition} 已连接 · ${status.target.label}`;
            this.item.tooltip = [
                `当前会话：${status.target.label}`,
                '自动投递到 DSH 当前选中的会话',
                '点击：暂停 DSH 投递，只发到终端',
            ].join('\n');
            return;
        }

        if (status.kind === 'no-target') {
            const noPage = (status.pageCount ?? 0) === 0;
            this.item.text = noPage ? '$(warning) DSH 已连接 · 无页面' : '$(warning) DSH 已连接 · 无输入框';
            this.item.tooltip = `${noPage
                ? 'DSH 桥接在线，但没有打开的 DSH 页面。'
                : 'DSH 桥接在线，但当前没有可写入的会话。'}\n引用会按当前设置处理。\n点击：暂停 DSH 投递，只发到终端`;
            return;
        }

        if (status.kind === 'problem') {
            this.item.text = '$(warning) DSH 连接异常';
            this.item.tooltip = `${status.detail ?? 'DSH 桥接不可用。'}\n点击：暂停 DSH 投递，只发到终端`;
            return;
        }

        this.item.text = '$(debug-disconnect) DSH 未连接';
        this.item.tooltip = `${status.detail ?? '未发现可用的 DSH 桥接。'}\n点击：暂停 DSH 投递，不再探测 DSH`;
    }

    private renderPaused(): void {
        this.item.command = COMMAND_IDS.toggleDsh;
        this.item.text = '$(debug-disconnect) DSH 已关闭 · 仅终端';
        this.item.tooltip = [
            'DSH 投递已关闭',
            '引用只发到终端；DSH 软件不会被关闭',
            '点击：恢复 DSH 投递',
        ].join('\n');
    }

    private renderTerminalMode(): void {
        this.item.command = undefined;
        this.item.text = '$(terminal) 终端模式';
        this.item.tooltip = [
            'addToTerminal.destination = terminal',
            '如需使用 DSH，请把 destination 改为 dsh 或 both',
        ].join('\n');
    }

    private renderUnexpectedError(message: string): void {
        this.item.command = COMMAND_IDS.toggleDsh;
        this.item.text = '$(warning) DSH 状态异常';
        this.item.tooltip = `${message}\n点击：暂停 DSH 投递，只发到终端`;
    }

    dispose(): void {
        this.disposed = true;
        this.requestGeneration += 1;
        this.stopTimer();
        for (const subscription of this.subscriptions) subscription.dispose();
        this.item.dispose();
    }
}
