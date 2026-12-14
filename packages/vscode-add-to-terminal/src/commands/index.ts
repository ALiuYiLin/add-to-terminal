import * as vscode from 'vscode';
import { focusDesktop } from '../adapters/dsh/focus';
import type { DeliveryReport } from '../delivery/results';
import type { DeliveryOrchestrator } from '../delivery/orchestrator';
import type { DshDeliveryPreferencePort } from '../ports/preference';
import type { ExtensionSettingsPort } from '../ports/settings';
import { buildDiagnosticItem, buildEditorItems, buildFileItems } from '../references/collect';
import { COMMAND_IDS } from './ids';

export interface CommandDependencies {
    orchestrator: DeliveryOrchestrator;
    refreshStatus: () => Promise<void>;
    settings: Pick<ExtensionSettingsPort, 'getDestination'>;
    preference: Pick<DshDeliveryPreferencePort, 'toggle'>;
}

function presentReport(report: DeliveryReport): void {
    for (const notice of report.notices) {
        switch (notice.level) {
            case 'status':
                vscode.window.setStatusBarMessage(notice.message, notice.durationMs ?? 4_000);
                break;
            case 'warning':
                void vscode.window.showWarningMessage(notice.message);
                break;
            case 'error':
                void vscode.window.showErrorMessage(notice.message);
                break;
        }
    }
}

async function runDelivery(orchestrator: DeliveryOrchestrator, items: Parameters<DeliveryOrchestrator['deliver']>[0]): Promise<void> {
    const report = await orchestrator.deliver(items);
    presentReport(report);
}

export function registerCommands(dependencies: CommandDependencies): vscode.Disposable[] {
    return [
        vscode.commands.registerCommand(COMMAND_IDS.addReference, async () => {
            const items = await buildEditorItems();
            if (items !== undefined) await runDelivery(dependencies.orchestrator, items);
        }),
        vscode.commands.registerCommand(COMMAND_IDS.addFileReference, async (uri?: vscode.Uri, selectedUris?: vscode.Uri[]) => {
            const items = buildFileItems(uri, selectedUris);
            if (items.length === 0) {
                void vscode.window.showWarningMessage('No files selected');
                return;
            }
            await runDelivery(dependencies.orchestrator, items);
        }),
        vscode.commands.registerCommand(
            COMMAND_IDS.sendDiagnostic,
            async (uriOrString: vscode.Uri | string, message: string, severity: vscode.DiagnosticSeverity, line: number) => {
                if (typeof message !== 'string' || typeof line !== 'number' || typeof severity !== 'number') return;
                const item = buildDiagnosticItem(uriOrString, message, severity, line);
                if (item === undefined) {
                    void vscode.window.showWarningMessage('This command can only be used from the Quick Fix menu for files on disk.');
                    return;
                }
                await runDelivery(dependencies.orchestrator, [item]);
            },
        ),
        vscode.commands.registerCommand(COMMAND_IDS.refreshDshStatus, async () => {
            await dependencies.refreshStatus();
        }),
        vscode.commands.registerCommand(COMMAND_IDS.toggleDsh, async () => {
            if (dependencies.settings.getDestination() === 'terminal') {
                void vscode.window.showInformationMessage(
                    '当前 addToTerminal.destination 为 terminal；请先改为 dsh 或 both，再启用 DSH 投递。',
                );
                return;
            }
            try {
                await dependencies.preference.toggle();
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                void vscode.window.showErrorMessage(`切换 DSH 投递失败：${message}`);
            }
        }),
        vscode.commands.registerCommand(COMMAND_IDS.openDsh, async () => {
            const opened = await focusDesktop();
            if (!opened) {
                void vscode.window.showWarningMessage('无法打开 DSH 桌面版：请在系统里手动启动它（dsh:// 协议未注册）。');
            }
        }),
    ];
}
