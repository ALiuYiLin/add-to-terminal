import { execFile } from 'child_process';
import * as vscode from 'vscode';
import type { DshBridge } from './discovery';

/** Bring the DSH Desktop window forward through its single-instance URL. */
export async function focusDesktop(): Promise<boolean> {
    try {
        const opened = await vscode.env.openExternal(vscode.Uri.parse('dsh://open'));
        if (opened !== false) return true;
    } catch {
        // Fall through to the platform launcher.
    }
    const command = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', 'dsh://open']]
        : process.platform === 'darwin' ? ['open', ['dsh://open']]
            : ['xdg-open', ['dsh://open']];
    try {
        execFile(command[0] as string, command[1] as string[], { windowsHide: true }, () => undefined);
        return true;
    } catch {
        return false;
    }
}

/** Bring the selected surface forward after a delivery. */
export async function focusSurface(bridge: DshBridge): Promise<void> {
    if (bridge.edition === 'desktop') {
        await focusDesktop();
        return;
    }
    // Bare origin only: a fragment would make the browser open another tab.
    void vscode.env.openExternal(vscode.Uri.parse(bridge.url)).then(undefined, () => undefined);
}
