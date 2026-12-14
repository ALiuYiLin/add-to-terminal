import * as vscode from 'vscode';
import type { ExtensionSettingsPort, Destination, PathFormat, DshPathStyle } from '../ports/settings';

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
    return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? value as T : fallback;
}

/** Reads configuration at use time so settings changes apply without a reload. */
export class ExtensionSettings implements ExtensionSettingsPort {
    private get configuration(): vscode.WorkspaceConfiguration {
        return vscode.workspace.getConfiguration('addToTerminal');
    }

    getDestination(): Destination {
        return pick(this.configuration.get('destination'), ['dsh', 'terminal', 'both'] as const, 'dsh');
    }

    getFallbackToTerminal(): boolean {
        return this.configuration.get<boolean>('fallbackToTerminal', true);
    }

    getPathFormat(): PathFormat {
        return pick(this.configuration.get('pathFormat'), ['relative', 'absolute', 'basename'] as const, 'relative');
    }

    getDshPathStyle(): DshPathStyle {
        return pick(this.configuration.get('dshPathStyle'), ['relative', 'absolute'] as const, 'relative');
    }

    getDshFocus(): boolean {
        return this.configuration.get<boolean>('dshFocus', false);
    }

    getDshUrl(): string {
        return (this.configuration.get<string>('dshUrl', '') ?? '').trim();
    }

    getDshToken(): string {
        return (this.configuration.get<string>('dshToken', '') ?? '').trim();
    }
}
