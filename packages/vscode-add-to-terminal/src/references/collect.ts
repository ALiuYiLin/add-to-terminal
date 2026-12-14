import * as path from 'path';
import * as vscode from 'vscode';
import { formatDiagnosticSuffix, sanitizeMessage, severityLabel } from './diagnostics';
import type { ReferenceItem } from './model';

function workspaceRelativePath(uri: vscode.Uri): string | undefined {
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    if (folder === undefined) return undefined;
    const relative = path.relative(folder.uri.fsPath, uri.fsPath);
    if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) return undefined;
    return relative.replace(/\\/g, '/');
}

function toReferenceItem(uri: vscode.Uri, startLine?: number, endLine?: number, suffix?: string): ReferenceItem {
    return {
        absolutePath: uri.fsPath,
        ...(workspaceRelativePath(uri) === undefined ? {} : { workspaceRelativePath: workspaceRelativePath(uri) }),
        ...(startLine === undefined ? {} : { startLine }),
        ...(endLine === undefined ? {} : { endLine }),
        ...(suffix === undefined || suffix === '' ? {} : { suffix }),
    };
}

function diagnosticsInRange(uri: vscode.Uri, range: vscode.Range): vscode.Diagnostic[] {
    return vscode.languages.getDiagnostics(uri).filter((diagnostic) => range.intersection(diagnostic.range) !== undefined);
}

/** The inclusive line range a selection actually covers. */
function selectionLineRange(selection: vscode.Selection): { start: number; end: number } {
    const start = selection.start.line;
    let end = selection.end.line;
    if (end > start && selection.end.character === 0) end -= 1;
    return { start, end };
}

/**
 * Collect the active editor's file + selected line ranges. Returns undefined
 * when there is nothing to deliver; user-facing reasons are shown here.
 */
export async function buildEditorItems(): Promise<ReferenceItem[] | undefined> {
    const editor = vscode.window.activeTextEditor;
    if (editor === undefined) {
        void vscode.window.showWarningMessage('No active editor');
        return undefined;
    }
    if (editor.document.uri.scheme !== 'file') {
        void vscode.window.showWarningMessage('Cannot add reference: the active editor is not a file on disk.');
        return undefined;
    }
    if (editor.document.isDirty) {
        const choice = await vscode.window.showWarningMessage(
            'The file has unsaved changes; line numbers may not match the saved file.',
            'Save',
            'Send anyway',
        );
        if (choice === undefined) return undefined;
        if (choice === 'Save') await editor.document.save();
    }
    return editor.selections.map((selection) => {
        const { start, end } = selectionLineRange(selection);
        return toReferenceItem(
            editor.document.uri,
            start,
            end,
            formatDiagnosticSuffix(diagnosticsInRange(editor.document.uri, selection)),
        );
    });
}

function collectUris(uri?: vscode.Uri, selectedUris?: vscode.Uri[]): vscode.Uri[] {
    const flat: vscode.Uri[] = [];
    if (uri instanceof vscode.Uri) flat.push(uri);
    if (Array.isArray(selectedUris)) {
        for (const candidate of selectedUris) {
            if (candidate instanceof vscode.Uri) flat.push(candidate);
        }
    }
    const seen = new Set<string>();
    const unique: vscode.Uri[] = [];
    for (const candidate of flat) {
        if (candidate.scheme !== 'file') continue;
        if (seen.has(candidate.fsPath)) continue;
        seen.add(candidate.fsPath);
        unique.push(candidate);
    }
    return unique;
}

/** File-reference items for the Explorer context menu (multi-select aware). */
export function buildFileItems(uri?: vscode.Uri, selectedUris?: vscode.Uri[]): ReferenceItem[] {
    return collectUris(uri, selectedUris).map((candidate) => toReferenceItem(candidate));
}

/** One diagnostic reference; the URI is accepted as a string for command serialization. */
export function buildDiagnosticItem(
    uriOrString: vscode.Uri | string,
    message: string,
    severity: vscode.DiagnosticSeverity,
    line: number,
): ReferenceItem | undefined {
    const uri = typeof uriOrString === 'string' ? vscode.Uri.parse(uriOrString) : uriOrString;
    if (uri.scheme !== 'file') return undefined;
    return toReferenceItem(uri, line, undefined, ` ${severityLabel(severity)}: ${sanitizeMessage(message)}`);
}
