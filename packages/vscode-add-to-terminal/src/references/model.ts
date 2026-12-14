/**
 * A reference to a file or line range. Paths are plain strings so the domain
 * layer stays independent of VS Code and depends only on the captured data.
 */
export interface ReferenceItem {
    absolutePath: string;
    /** Workspace-relative path when the file lives under a workspace folder. */
    workspaceRelativePath?: string;
    /** 0-based inclusive line range. */
    startLine?: number;
    endLine?: number;
    /** Trailing diagnostic text, e.g. " error: Cannot find name 'foo'". */
    suffix?: string;
}
