import * as vscode from 'vscode';
import {
    BridgeInfo,
    DISCONNECT_COMMAND,
    DshEdition,
    OPEN_DSH_COMMAND,
    TARGETS_COMMAND,
    TargetRef,
    editionText,
    focusDesktop,
    listTargets,
    readRememberedTarget,
    rememberTarget,
} from './sink';

export const VIEW_ID = 'addToTerminal.targets';
export const REFRESH_COMMAND = 'addToTerminal.refreshTargets';
export const SELECT_COMMAND = 'addToTerminal.selectTarget';

/** One row of the DSH page list, or the empty-state row. */
type TargetsNode =
    | { kind: 'target'; ref: TargetRef }
    | { kind: 'empty'; text: string; hint?: string; openDesktop?: boolean };

/** What the panel needs from the extension: deliver the current selection, and the disconnect switch. */
export interface DshPanelHost {
    /** Deliver to one exact page; `bridgeId` disambiguates when several DSH hosts run. */
    deliverSelection(tabId: string, bridgeId?: string): Promise<void>;
    /** True when DSH is disconnected for this workspace (references go to the terminal). */
    isDshOff(): boolean;
    /** Disconnect (`true`) or reconnect (`false`). */
    setDshOff(value: boolean): Promise<void>;
}

/** `桌面` / `网页` / `CLI` / empty for unknown. */
function badge(edition: DshEdition | undefined): string {
    switch (edition) {
        case 'desktop':
            return '桌面';
        case 'web':
            return '网页';
        case 'cli':
            return 'CLI';
        default:
            return '';
    }
}

/**
 * The sidebar list of DSH pages that are currently open — browser tabs (DSH
 * Web) and the DSH Desktop window alike. Clicking a row makes it the target
 * and immediately delivers the editor selection to that exact page.
 *
 * The bridge only knows about pages that hold a live SSE connection, so the
 * list is empty until a DSH page is open — which is also the only state in
 * which a delivery can land in an input box. A user who never opens DSH is not
 * in an error state: the panel says so calmly and references keep going to the
 * terminal, and 断开 (the title-bar button, a row button, or the Quick Pick)
 * makes that explicit and stops probing the bridge.
 *
 * Several DSH hosts may publish at once (DSH Desktop + `dsh web`); rows then
 * carry a 桌面/网页 badge so two similar-looking pages never get confused.
 */
export class DshPanel implements vscode.TreeDataProvider<TargetsNode> {
    private readonly changed = new vscode.EventEmitter<void>();
    private readonly status: vscode.StatusBarItem;
    private targets: TargetRef[] = [];
    private bridges: BridgeInfo[] = [];
    private problem: string | undefined;
    private problemIsFatal = false;
    private timer: NodeJS.Timeout | undefined;
    private view: vscode.TreeView<TargetsNode> | undefined;

    constructor(
        private readonly context: vscode.ExtensionContext,
        private readonly host: DshPanelHost
    ) {
        this.status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 90);
        this.status.command = SELECT_COMMAND;
    }

    readonly onDidChangeTreeData = this.changed.event;

    // ------------------------------------------------------------ tree data --

    /** Whether rows need an edition badge: any desktop host, or more than one host. */
    private showEdition(): boolean {
        if (this.bridges.some((bridge) => bridge.edition === 'desktop')) return true;
        return new Set(this.bridges.map((bridge) => bridge.id)).size > 1;
    }

    getChildren(): TargetsNode[] {
        if (this.targets.length === 0) {
            if (this.host.isDshOff()) {
                return [{
                    kind: 'empty',
                    text: '已断开 · 只发到终端',
                    hint: '引用直接发给终端；点这里或状态栏可以重新选择 DSH 页面',
                }];
            }
            if (this.problem !== undefined && this.problemIsFatal) {
                return [{
                    kind: 'empty',
                    text: 'DSH 不可用 · 只发到终端',
                    hint: this.problem,
                }];
            }
            if (this.bridges.length > 0) {
                const desktop = this.bridges.some((bridge) => bridge.edition === 'desktop');
                const where = desktop ? 'DSH 桌面版' : 'DSH 页面';
                return [{
                    kind: 'empty',
                    text: `${where} · 没有输入框`,
                    hint: desktop
                        ? '在 DSH 桌面版里打开一个会话后这里会自动出现；点这里可以把桌面版窗口带到前台'
                        : '在 DSH 里打开一个会话后这里会自动出现；只发到终端也可以',
                    openDesktop: desktop,
                }];
            }
            return [{
                kind: 'empty',
                text: this.problem === undefined ? '只发到终端' : 'DSH 暂不可用 · 只发到终端',
                hint: this.problem ?? '在浏览器或 DSH 桌面版里打开 DSH 后会自动出现；只发到终端也可以',
            }];
        }
        return this.targets.map((ref) => ({ kind: 'target', ref }));
    }

    getTreeItem(node: TargetsNode): vscode.TreeItem {
        if (node.kind === 'empty') {
            const item = new vscode.TreeItem(node.text, vscode.TreeItemCollapsibleState.None);
            item.description = node.hint;
            item.iconPath = new vscode.ThemeIcon(this.host.isDshOff() ? 'debug-disconnect' : 'info');
            item.contextValue = 'dshEmpty';
            item.tooltip = node.hint;
            /* Clicking the empty row opens the target picker, or the desktop window. */
            item.command = node.openDesktop === true
                ? { command: OPEN_DSH_COMMAND, title: '打开 DSH 桌面版' }
                : { command: SELECT_COMMAND, title: '选择 DSH 页面' };
            return item;
        }

        const { bridge, target } = node.ref;
        const current = this.isCurrent(node.ref);
        const item = new vscode.TreeItem(target.label ?? target.tabId, vscode.TreeItemCollapsibleState.None);
        const state = target.writable === false ? '无输入框' : '可写';
        const edition = this.showEdition() ? badge(target.edition) : '';
        // "当前目标" is what Ctrl+Alt+T delivers to right now.
        item.description = [edition, current ? '当前目标' : '', state].filter((part) => part !== '').join(' · ');
        item.iconPath = new vscode.ThemeIcon(this.iconFor(target.writable !== false, current, target.edition));
        item.contextValue = current ? 'dshTargetCurrent' : 'dshTarget';
        item.tooltip = [
            target.label ?? target.tabId,
            `端：${editionText(target.edition)}${bridge.profile === undefined ? '' : `（profile ${bridge.profile}）`}`,
            `状态：${target.writable === false ? '当前没有输入框（未选择会话或正在提交）' : '可写入输入框'}`,
            `地址：${bridge.url}`,
            `tabId：${target.tabId}`,
            target.sessionId === null || target.sessionId === undefined ? '会话：未报告' : `会话：${target.sessionId}`,
            current ? '当前目标：单击重新投递；行尾插头图标可断开' : '单击连接这个 DSH 页面',
        ].join('\n');
        // Clicking connects this page: set as target, deliver, bring forward.
        item.command = { command: TARGETS_COMMAND, title: '连接这个 DSH 页面', arguments: [target.tabId, bridge.id] };
        return item;
    }

    private iconFor(writable: boolean, current: boolean, edition: DshEdition | undefined): string {
        if (current) return 'plug';
        if (!writable) return 'circle-slash';
        return edition === 'desktop' ? 'device-desktop' : 'circle-filled';
    }

    // ------------------------------------------------------------- lifecycle --

    start(intervalMs = 3000): void {
        this.view = vscode.window.createTreeView(VIEW_ID, { treeDataProvider: this, showCollapseAll: false });
        this.context.subscriptions.push(
            this.view,
            this.status,
            this.changed,
            this.view.onDidChangeVisibility((event) => {
                if (event.visible) {
                    void this.refresh();
                    this.schedule(intervalMs);
                } else {
                    this.stopTimer();
                }
            })
        );
        void this.refresh();
        this.schedule(intervalMs);
    }

    private schedule(intervalMs: number): void {
        this.stopTimer();
        this.timer = setInterval(() => {
            void this.refresh();
        }, intervalMs);
    }

    private stopTimer(): void {
        if (this.timer !== undefined) {
            clearInterval(this.timer);
            this.timer = undefined;
        }
    }

    async refresh(): Promise<void> {
        if (this.host.isDshOff()) {
            /* Disconnected: don't even probe the bridge. */
            this.targets = [];
            this.bridges = [];
            this.problem = undefined;
            this.problemIsFatal = false;
            this.changed.fire();
            this.renderStatus();
            return;
        }
        const listed = await listTargets();
        this.targets = listed.targets;
        this.bridges = listed.bridges;
        this.problem = listed.ok ? undefined : listed.detail;
        this.problemIsFatal = listed.ok ? false : !listed.unavailable;
        this.changed.fire();
        this.renderStatus();
    }

    // ---------------------------------------------------------------- target --

    targetsSnapshot(): TargetRef[] {
        return this.targets;
    }

    bridgesSnapshot(): BridgeInfo[] {
        return this.bridges;
    }

    rememberedTarget(): { bridgeId?: string; tabId: string } | undefined {
        return readRememberedTarget(this.context);
    }

    /** Whether this row is what Ctrl+Alt+T delivers to right now. */
    isCurrent(ref: TargetRef): boolean {
        const remembered = this.rememberedTarget();
        if (remembered === undefined || remembered.tabId !== ref.target.tabId) return false;
        return remembered.bridgeId === undefined || remembered.bridgeId === ref.bridge.id;
    }

    private refFor(tabId: string, bridgeId?: string): TargetRef | undefined {
        return this.targets.find((ref) => ref.target.tabId === tabId
            && (bridgeId === undefined || ref.bridge.id === bridgeId))
            ?? this.targets.find((ref) => ref.target.tabId === tabId);
    }

    async setTarget(tabId: string, bridgeId?: string): Promise<void> {
        /* Connecting after a disconnect re-enables the DSH destination. */
        if (this.host.isDshOff()) {
            await this.host.setDshOff(false);
        }
        const ref = this.refFor(tabId, bridgeId);
        if (ref === undefined) {
            return;
        }
        await rememberTarget(this.context, { bridgeId: ref.bridge.id, tabId: ref.target.tabId });
        this.renderStatus();
    }

    async disconnect(): Promise<void> {
        await this.host.setDshOff(true);
        await this.refresh();
    }

    /** The page Ctrl+Alt+T would use right now. */
    activeTarget(): TargetRef | undefined {
        const remembered = this.rememberedTarget();
        if (remembered !== undefined) {
            const exact = this.refFor(remembered.tabId, remembered.bridgeId);
            if (exact !== undefined && exact.target.writable !== false) return exact;
        }
        return this.targets.find((ref) => ref.target.writable !== false);
    }

    private renderStatus(): void {
        const off = this.host.isDshOff();
        const active = off ? undefined : this.activeTarget();

        if (off) {
            this.status.text = '$(terminal) 只发到终端';
            this.status.tooltip = '已断开 DSH：引用直接发给终端。点击可选择 DSH 页面并重新连接。';
        } else if (this.targets.length === 0) {
            /* Terminal-only is a normal state, not an error. */
            this.status.text = '$(terminal) 只发到终端';
            this.status.tooltip = this.bridges.length > 0
                ? `${editionText(this.bridges[0].edition)}已打开，但没有可写页面：在 DSH 里打开一个会话后会自动出现。`
                : this.problem === undefined
                    ? '没有打开的 DSH 页面：引用直接发给终端。在浏览器或 DSH 桌面版里打开 DSH 后这里会出现它。'
                    : `${this.problem}\n${this.problemIsFatal ? '点击可重试或选择 DSH 页面。' : '引用会直接发给终端。'}`;
        } else if (active === undefined) {
            this.status.text = '$(warning) DSH 无可写入页面';
            this.status.tooltip = '已连接的 DSH 页面当前都没有输入框';
        } else {
            /* 工作区 · 标题 —— the bridge composes the label; no browser name. */
            const edition = this.showEdition() ? badge(active.target.edition) : '';
            const prefix = edition === '' ? 'DSH' : `DSH ${edition}`;
            this.status.text = `$(plug) ${prefix}: ${active.target.label ?? active.target.tabId}`;
            this.status.tooltip = `${active.target.label ?? active.target.tabId}\n${editionText(active.target.edition)} · ${active.bridge.url}\n点击选择目标页面或断开 DSH`;
        }
        this.status.show();
    }
}

/**
 * Register the panel, its commands and its status bar entry.
 * `host.deliverSelection` performs the actual delivery to one exact page;
 * `host.isDshOff` / `host.setDshOff` own the "只能发终端" switch.
 */
export function registerDshPanel(context: vscode.ExtensionContext, host: DshPanelHost): DshPanel {
    const panel = new DshPanel(context, host);

    /** Quick Pick entry that turns DSH off; shown while DSH is in play. */
    const disconnectItem = {
        label: '$(debug-disconnect) 断开 DSH · 只发到终端',
        description: '不再投递到页面，直接发给终端',
        detail: '可以随时点击这里重新连接',
        disconnect: true as const,
    };

    context.subscriptions.push(
        vscode.commands.registerCommand(TARGETS_COMMAND, async (tabId: unknown, bridgeId?: unknown) => {
            if (typeof tabId !== 'string' || tabId === '') {
                return;
            }
            const exact = typeof bridgeId === 'string' && bridgeId !== '' ? bridgeId : undefined;
            await panel.setTarget(tabId, exact);
            await host.deliverSelection(tabId, exact);
            await panel.refresh();
        }),
        vscode.commands.registerCommand(REFRESH_COMMAND, async () => {
            await panel.refresh();
        }),
        vscode.commands.registerCommand(DISCONNECT_COMMAND, async () => {
            await panel.disconnect();
            vscode.window.setStatusBarMessage('Add to Terminal：已断开 DSH，引用将只发到终端', 4000);
        }),
        vscode.commands.registerCommand(OPEN_DSH_COMMAND, async () => {
            const opened = await focusDesktop();
            if (!opened) {
                vscode.window.showWarningMessage('无法打开 DSH 桌面版：请在系统里手动启动它（dsh:// 协议未注册）。');
            }
        }),
        vscode.commands.registerCommand(SELECT_COMMAND, async () => {
            const off = host.isDshOff();
            if (off) {
                await host.setDshOff(false);
            }
            await panel.refresh();
            const targets = panel.targetsSnapshot();
            const items = [
                ...(targets.length === 0 && !off ? [] : [disconnectItem]),
                ...targets.map((ref) => {
                    const edition = badge(ref.target.edition);
                    return {
                        label: `${edition === '' ? '' : `${edition} · `}${ref.target.label ?? ref.target.tabId}`,
                        description: ref.target.writable === false ? '无输入框' : '可写',
                        detail: `${editionText(ref.target.edition)} · ${ref.bridge.url} · tabId ${ref.target.tabId}`,
                        tabId: ref.target.tabId,
                        bridgeId: ref.bridge.id,
                        disconnect: false as const,
                    };
                }),
            ];
            if (items.length === 0) {
                await host.setDshOff(true);
                await panel.refresh();
                vscode.window.showInformationMessage(
                    '没有已连接的 DSH 页面：引用将只发到终端。在浏览器或 DSH 桌面版里打开 DSH 后会自动出现在这里。'
                );
                return;
            }
            const picked = await vscode.window.showQuickPick(items, {
                title: 'DSH 投递目标',
                placeHolder: '选中的页面会成为投递目标，并把当前选区投过去；也可以断开，只发到终端',
            });
            if (picked === undefined) {
                return;
            }
            if (picked.disconnect === true) {
                await panel.disconnect();
                vscode.window.setStatusBarMessage('Add to Terminal：已断开 DSH，引用将只发到终端', 4000);
                return;
            }
            await panel.setTarget(picked.tabId, picked.bridgeId);
            await host.deliverSelection(picked.tabId, picked.bridgeId);
            await panel.refresh();
        })
    );

    panel.start();
    return panel;
}
