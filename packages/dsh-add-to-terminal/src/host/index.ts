import crypto from 'node:crypto';
import {
    BRIDGE_NAME,
    DISCOVERY_REFRESH_MS,
    SSE_PING_MS,
    type InfoResponse,
} from '@add-to-terminal/protocol';
import { DeliveryService } from './deliveryService';
import { createRoutes } from './http';
import { DiscoveryStore, defaultDiscoveryRoot } from './discovery';
import { createIdentity, detectEdition, detectProfile, infoResponse } from './identity';
import type {
    BridgeConfig,
    CordisContext,
    SessionQueryLike,
    WebServerLike,
} from './model';
import { PageRegistry } from './pageRegistry';

export const name = BRIDGE_NAME;

export function apply(ctx: CordisContext, config?: BridgeConfig): void {
    const webServer = ctx.get('webServer') as WebServerLike | undefined;
    if (webServer === undefined) {
        console.warn('[dsh-add-to-terminal] webServer service unavailable; bridge disabled');
        return;
    }

    const token = crypto.randomBytes(24).toString('hex');
    const instanceId = crypto.randomUUID();
    const edition = detectEdition(config);
    const profile = detectProfile();
    const startedAt = Date.now();
    const identityInput = {
        instanceId,
        edition,
        ...(profile === undefined ? {} : { profile }),
        ...(config?.label === undefined || config.label === '' ? {} : { label: config.label }),
    };
    const makeIdentity = () => createIdentity(identityInput);
    const info = (): InfoResponse => infoResponse(makeIdentity());

    const registry = new PageRegistry(edition);
    const delivery = new DeliveryService(
        registry,
        instanceId,
        () => ctx.get('sessionQuery') as SessionQueryLike | undefined,
    );
    const root = config?.discoveryRoot
        ?? process.env.DSH_ADD_TO_TERMINAL_DISCOVERY_ROOT
        ?? defaultDiscoveryRoot();
    const discovery = new DiscoveryStore(root, instanceId);

    let stopped = false;
    let published = false;
    let discoveryRetryTimer: NodeJS.Timeout | undefined;
    let pingTimer: NodeJS.Timeout | undefined;
    let discoveryTimer: NodeJS.Timeout | undefined;

    const publishDiscovery = (attempt = 0): void => {
        if (stopped) return;
        const port = Number(webServer.port ?? 0);
        if (!Number.isFinite(port) || port <= 0) {
            if (attempt < 40) {
                discoveryRetryTimer = setTimeout(() => publishDiscovery(attempt + 1), 250);
            }
            return;
        }
        try {
            discovery.publish(makeIdentity(), token, startedAt, webServer);
            if (!published) {
                published = true;
                const where = profile === undefined ? edition : `${edition}/${profile}`;
                console.log(`[dsh-add-to-terminal] bridge ready at ${webServer.protocol ?? 'http:'}//${webServer.host ?? '127.0.0.1'}:${port} (${where})`);
            }
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            console.warn(`[dsh-add-to-terminal] could not publish discovery in ${root}: ${message}`);
        }
    };

    const routes = createRoutes({
        identity: info,
        token,
        registry,
        delivery,
        ensureDiscovery: () => publishDiscovery(),
    });
    const routeDisposers = routes.map((route) => webServer.register(route));

    pingTimer = setInterval(() => {
        registry.pingAll((conn) => {
            conn.res.write(': ping\n\n');
        });
    }, SSE_PING_MS);
    if (typeof pingTimer.unref === 'function') pingTimer.unref();

    discoveryTimer = setInterval(() => publishDiscovery(), DISCOVERY_REFRESH_MS);
    if (typeof discoveryTimer.unref === 'function') discoveryTimer.unref();

    discovery.prune();
    publishDiscovery();

    ctx.effect(() => () => {
        stopped = true;
        if (pingTimer !== undefined) clearInterval(pingTimer);
        if (discoveryTimer !== undefined) clearInterval(discoveryTimer);
        if (discoveryRetryTimer !== undefined) clearTimeout(discoveryRetryTimer);
        delivery.dispose();
        registry.closeAll();
        for (const dispose of routeDisposers) {
            try { dispose(); } catch { /* already removed */ }
        }
        discovery.remove();
    }, 'dsh-add-to-terminal: bridge routes');
}
