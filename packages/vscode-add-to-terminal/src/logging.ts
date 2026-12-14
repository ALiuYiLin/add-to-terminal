import * as vscode from 'vscode';
import type { Logger } from './ports/logger';

export class OutputChannelLogger implements Logger, vscode.Disposable {
    private readonly channel = vscode.window.createOutputChannel('Add to Terminal');

    private write(level: string, message: string): void {
        this.channel.appendLine(`[${new Date().toISOString()}] [${level}] ${message}`);
    }

    info(message: string): void {
        this.write('info', message);
    }

    warn(message: string): void {
        this.write('warn', message);
    }

    error(message: string): void {
        this.write('error', message);
    }

    dispose(): void {
        this.channel.dispose();
    }
}
