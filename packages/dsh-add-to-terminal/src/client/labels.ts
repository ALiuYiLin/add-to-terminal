import type { SessionMetaLike } from './types';

function baseName(directory: string): string {
    const trimmed = directory.replace(/[\\/]+$/u, '');
    const parts = trimmed.split(/[\\/]/u);
    return parts.length === 0 ? '' : (parts[parts.length - 1] ?? '');
}

/** Page title without our own flash marker. */
export function pageTitle(document: Pick<Document, 'title'>): string {
    return String(document.title || '').replace(/^●\s*/u, '').trim();
}

/** `<workspace> · <session title>`, degrading to whichever half exists. */
export function labelForSession(meta: SessionMetaLike | undefined | null): string | undefined {
    if (meta === undefined || meta === null) return undefined;
    const workspace = typeof meta.cwd === 'string' ? baseName(meta.cwd) : '';
    const rawTitle = typeof meta.title === 'string' && meta.title.trim() !== ''
        ? meta.title.trim()
        : (typeof meta.displayTitle === 'string' ? meta.displayTitle.trim() : '');
    const title = rawTitle === workspace ? '' : rawTitle;
    if (workspace !== '' && title !== '') return `${workspace} · ${title}`;
    if (title !== '') return title;
    if (workspace !== '') return workspace;
    return undefined;
}

export function labelForTitle(document: Pick<Document, 'title'>): string {
    const title = pageTitle(document);
    return title === '' ? 'DSH 页面' : title;
}
