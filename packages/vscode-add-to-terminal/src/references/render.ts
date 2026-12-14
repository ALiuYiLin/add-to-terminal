import * as path from 'path';
import type { DshPathStyle, PathFormat } from '../ports/settings';
import type { ReferenceItem } from './model';

function toSlashes(value: string): string {
    return value.replace(/\\/g, '/');
}

function terminalPath(item: ReferenceItem, format: PathFormat): string {
    switch (format) {
        case 'absolute':
            return toSlashes(item.absolutePath);
        case 'basename':
            return path.basename(item.absolutePath);
        case 'relative':
        default:
            return toSlashes(item.workspaceRelativePath ?? item.absolutePath);
    }
}

/**
 * A DSH @mention resolves relative to the session cwd. Offer a relative path
 * only when the file really lives under that cwd; otherwise use the absolute
 * path. This stays correct when the DSH session is rooted below the VS Code
 * workspace folder.
 */
function dshPath(item: ReferenceItem, cwd: string | undefined, style: DshPathStyle): string {
    const absolute = item.absolutePath;
    if (style === 'absolute' || cwd === undefined || cwd.trim() === '') {
        return toSlashes(absolute);
    }
    const relative = path.relative(cwd, absolute);
    if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
        return toSlashes(absolute);
    }
    return toSlashes(relative);
}

function formatTerminalReference(item: ReferenceItem, format: PathFormat): string {
    const target = terminalPath(item, format);
    let reference: string;
    if (item.startLine === undefined) {
        reference = `\`${target}\``;
    } else if (item.endLine !== undefined && item.endLine !== item.startLine) {
        reference = `\`${target}:${item.startLine + 1}-${item.endLine + 1}\``;
    } else {
        reference = `\`${target}:${item.startLine + 1}\``;
    }
    return reference + (item.suffix ?? '');
}

/** Terminal rendering: backticked paths, comma-separated on one line. */
export function renderTerminal(items: readonly ReferenceItem[], format: PathFormat): string {
    return items.map((item) => formatTerminalReference(item, format)).join(', ');
}

function formatDshReference(item: ReferenceItem, cwd: string | undefined, style: DshPathStyle): string {
    let target = dshPath(item, cwd, style);
    if (item.startLine !== undefined) {
        target += item.endLine !== undefined && item.endLine !== item.startLine
            ? `:${item.startLine + 1}-${item.endLine + 1}`
            : `:${item.startLine + 1}`;
    }
    const mention = /\s/.test(target) ? `@"${target}"` : `@${target}`;
    return mention + (item.suffix ?? '');
}

/** DSH rendering: one @mention per line. */
export function renderDsh(items: readonly ReferenceItem[], cwd: string | undefined, style: DshPathStyle): string {
    return items.map((item) => formatDshReference(item, cwd, style)).join('\n');
}
