import * as vscode from 'vscode';
import type { SinkResult, TextSink } from '../../ports/delivery';

/** Sends text to a terminal without executing it. */
export class TerminalSink implements TextSink, vscode.Disposable {
    private lastActiveTerminal: vscode.Terminal | undefined;
    private readonly subscriptions: vscode.Disposable[];

    constructor() {
        this.subscriptions = [
            vscode.window.onDidChangeActiveTerminal((terminal) => {
                this.lastActiveTerminal = terminal;
            }),
            vscode.window.onDidCloseTerminal((terminal) => {
                if (this.lastActiveTerminal === terminal) this.lastActiveTerminal = undefined;
            }),
        ];
    }

    private resolveTerminal(): vscode.Terminal {
        if (this.lastActiveTerminal !== undefined) return this.lastActiveTerminal;
        if (vscode.window.activeTerminal !== undefined) return vscode.window.activeTerminal;
        const terminals = vscode.window.terminals;
        if (terminals.length > 0) return terminals[terminals.length - 1] as vscode.Terminal;
        return vscode.window.createTerminal('Add to Terminal');
    }

    async send(text: string): Promise<SinkResult> {
        try {
            const terminal = this.resolveTerminal();
            terminal.show();
            terminal.sendText(text, false);
            return { ok: true, detail: '已发送到终端' };
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return { ok: false, detail: `发送到终端失败：${message}` };
        }
    }

    dispose(): void {
        for (const subscription of this.subscriptions) subscription.dispose();
    }
}
