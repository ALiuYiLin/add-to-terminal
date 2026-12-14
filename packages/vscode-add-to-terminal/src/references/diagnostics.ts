import * as vscode from 'vscode';

export const MAX_DIAGNOSTICS = 5;

/** Map diagnostic severity to a short label. */
export function severityLabel(severity: vscode.DiagnosticSeverity): string {
    switch (severity) {
        case vscode.DiagnosticSeverity.Error: return 'error';
        case vscode.DiagnosticSeverity.Warning: return 'warning';
        case vscode.DiagnosticSeverity.Information: return 'info';
        case vscode.DiagnosticSeverity.Hint: return 'hint';
        default: return 'diagnostic';
    }
}

/** Keep a diagnostic from breaking a backticked reference or the draft layout. */
export function sanitizeMessage(message: string): string {
    const cleaned = message
        .replace(/`/g, "'")
        .replace(/\s+/g, ' ')
        .trim();
    return cleaned.length > 200 ? `${cleaned.slice(0, 200)}…` : cleaned;
}

/** Format a bounded, de-duplicated diagnostic suffix. */
export function formatDiagnosticSuffix(diagnostics: readonly vscode.Diagnostic[]): string {
    if (diagnostics.length === 0) return '';
    const seen = new Set<string>();
    const parts: string[] = [];
    let skipped = 0;
    for (const diagnostic of diagnostics) {
        const key = `${diagnostic.severity}:${diagnostic.message}`;
        if (seen.has(key)) {
            skipped += 1;
            continue;
        }
        seen.add(key);
        if (parts.length < MAX_DIAGNOSTICS) {
            parts.push(`${severityLabel(diagnostic.severity)}: ${sanitizeMessage(diagnostic.message)}`);
        } else {
            skipped += 1;
        }
    }
    let suffix = ' ' + parts.join(' | ');
    if (skipped > 0) suffix += ` (+${skipped} more)`;
    return suffix;
}
