import * as vscode from 'vscode';
import { DshBridgeDirectory } from './adapters/dsh/discovery';
import { DshSink } from './adapters/dsh/sink';
import { TerminalSink } from './adapters/terminal/terminalSink';
import { registerCommands } from './commands';
import { DshDeliveryPreference } from './config/dshDeliveryPreference';
import { ExtensionSettings } from './config/settings';
import { DeliveryOrchestrator } from './delivery/orchestrator';
import { OutputChannelLogger } from './logging';
import { AddToTerminalCodeActionProvider } from './providers/codeActionProvider';
import { DshStatusBar } from './views/statusBar';

export function activate(context: vscode.ExtensionContext): void {
    const logger = new OutputChannelLogger();
    const settings = new ExtensionSettings();
    const preference = new DshDeliveryPreference(context.globalState);
    const terminalSink = new TerminalSink();
    const directory = new DshBridgeDirectory(settings);
    const dshSink = new DshSink(directory, settings, logger);
    const orchestrator = new DeliveryOrchestrator(settings, terminalSink, dshSink, preference);
    const statusBar = new DshStatusBar(settings, preference, dshSink);

    context.subscriptions.push(
        logger,
        preference,
        terminalSink,
        statusBar,
        ...registerCommands({
            orchestrator,
            refreshStatus: () => statusBar.refresh(),
            settings,
            preference,
        }),
        vscode.languages.registerCodeActionsProvider(
            { pattern: '**/*' },
            new AddToTerminalCodeActionProvider(),
        ),
    );

    statusBar.start();
    logger.info('Add to Terminal extension activated');
}

export function deactivate(): void {
    // Resources are owned by vscode.ExtensionContext subscriptions.
}
