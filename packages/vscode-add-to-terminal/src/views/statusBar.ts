import * as vscode from 'vscode';
import type { DshStatusPort } from '../ports/delivery';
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

/** Shows which DSH session would receive the next reference. Clicking refreshes. */
export class DshStatusBar implements vscode.Disposable {
    private readonly item: vscode.StatusBarItem;
    private timer: NodeJS.Timeout | undefined;
    private refreshing = false;

    constructor(
        private readonly settings: Pick<ExtensionSettingsPort, 'getDestination'>,
        private readonly dsh: DshStatusPort,
    ) {
        this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 90);
        this.item.command = 'addToTerminal.refreshDshStatus';
    }

    start(): void {
        this.item.show();
        void this.refresh();
        this.timer = setInterval(() => void this.refresh(), REFRESH_INTERVAL_MS);
    }

    async refresh(): Promise<void> {
        if (this.refreshing) return;
        this.refreshing = true;
        try {
            if (this.settings.getDestination() === 'terminal') {
                this.renderTerminalOnly('配置为只发到终端');
                return;
            }
            const status = await this.dsh.status();
            if (status.kind === 'ready' && status.target !== undefined) {
                const edition = editionText(status.edition);
                this.item.text = `$(plug) ${edition}: ${status.target.label}`;
                this.item.tooltip = [
                    '自动投递到 DSH 当前选中的会话',
                    `${edition} · ${this.settings.getDestination()}`,
                    `会话：${status.target.label}`,
                    '点击刷新状态',
                ].join('\n');
                return;
            }
            if (status.kind === 'no-target') {
                if ((status.pageCount ?? 0) === 0) {
                    this.renderTerminalOnly('没有打开的 DSH 页面，引用会发到终端');
                    return;
                }
                this.item.text = '$(warning) DSH 没有输入框';
                this.item.tooltip = '请先在 DSH 里打开或选择一个可输入的会话；引用会按设置回退到终端。\n点击刷新状态';
                return;
            }
            if (status.kind === 'problem') {
                this.item.text = '$(warning) DSH 连接异常';
                this.item.tooltip = `${status.detail ?? 'DSH 桥接不可用。'}\n点击刷新状态`;
                return;
            }
            this.renderTerminalOnly(status.detail ?? '没有打开的 DSH 页面，引用会发到终端');
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.item.text = '$(warning) DSH 状态异常';
            this.item.tooltip = `${message}\n点击刷新状态`;
        } finally {
            this.refreshing = false;
        }
    }

    private renderTerminalOnly(tooltip: string): void {
        this.item.text = '$(terminal) 只发到终端';
        this.item.tooltip = `${tooltip}\n点击刷新状态`;
    }

    dispose(): void {
        if (this.timer !== undefined) clearInterval(this.timer);
        this.timer = undefined;
        this.item.dispose();
    }
}
