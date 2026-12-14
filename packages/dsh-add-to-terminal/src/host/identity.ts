import * as path from 'node:path';
import {
    BRIDGE_NAME,
    BRIDGE_ROUTE,
    DISCOVERY_SCHEMA,
    PROTOCOL_VERSION,
    type BridgeIdentity,
    type DshEdition,
    type InfoResponse,
} from '@add-to-terminal/protocol';
import type { BridgeConfig } from './model';

/**
 * Detect which DSH surface hosts the bridge. DSH Desktop forks its host from
 * Electron's Node mode; the host entry path is the reliable marker.
 */
export function detectEdition(config: BridgeConfig | undefined): DshEdition {
    if (config?.edition !== undefined) return config.edition;
    const fromEnv = process.env.DSH_ADD_TO_TERMINAL_EDITION;
    if (fromEnv === 'desktop' || fromEnv === 'web' || fromEnv === 'cli' || fromEnv === 'unknown') return fromEnv;
    const entry = process.argv[1] ?? '';
    if (/[\\/]dsh-desktop-host[\\/]lib[\\/]index\.js$/u.test(entry)) return 'desktop';
    if (typeof process.send === 'function' && process.connected === true) return 'desktop';
    return 'web';
}

/** The profile name when the host was started from `<DSH_HOME>/profiles/<name>`. */
export function detectProfile(): string | undefined {
    try {
        const cwd = process.cwd();
        return path.basename(path.dirname(cwd)) === 'profiles' ? path.basename(cwd) : undefined;
    } catch {
        return undefined;
    }
}

export interface IdentityInput {
    instanceId: string;
    edition: DshEdition;
    profile?: string;
    label?: string;
}

export function createIdentity(input: IdentityInput): BridgeIdentity {
    return {
        bridge: BRIDGE_NAME,
        protocol: PROTOCOL_VERSION,
        schema: DISCOVERY_SCHEMA,
        instanceId: input.instanceId,
        edition: input.edition,
        ...(input.profile === undefined ? {} : { profile: input.profile }),
        ...(input.label === undefined || input.label === '' ? {} : { label: input.label }),
        pluginVersion: __PLUGIN_VERSION__,
        route: BRIDGE_ROUTE,
        time: Date.now(),
    };
}

export function infoResponse(identity: BridgeIdentity): InfoResponse {
    return { ...identity, ok: true, time: Date.now() };
}
