import * as vscode from 'vscode';
import { COMMAND_IDS } from '../commands/ids';
import { sanitizeMessage, severityLabel } from '../references/diagnostics';

/** Adds "Add to Terminal" to the Quick Fix menu for diagnostics at the cursor. */
export class AddToTerminalCodeActionProvider implements vscode.CodeActionProvider {
    provideCodeActions(
        document: vscode.TextDocument,
        _range: vscode.Range | vscode.Selection,
        context: vscode.CodeActionContext,
    ): vscode.CodeAction[] {
        if (document.uri.scheme !== 'file') return [];
        return context.diagnostics.map((diagnostic) => {
            const label = severityLabel(diagnostic.severity);
            const action = new vscode.CodeAction(
                `Add to Terminal: ${label}: ${sanitizeMessage(diagnostic.message)}`,
                vscode.CodeActionKind.QuickFix,
            );
            action.command = {
                command: COMMAND_IDS.sendDiagnostic,
                title: 'Add to Terminal',
                arguments: [
                    document.uri.toString(),
                    diagnostic.message,
                    diagnostic.severity,
                    diagnostic.range.start.line,
                ],
            };
            return action;
        });
    }
}
