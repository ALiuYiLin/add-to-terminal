/**
 * Wire contract between the VS Code extension and the DSH bridge plugin.
 *
 * This package is deliberately free of Node, VS Code and DOM dependencies. It
 * is the single source of truth for protocol versions, route names, discovery
 * records, request/response shapes and their boundary validation.
 */

export const BRIDGE_NAME = 'dsh-add-to-terminal';
export const PROTOCOL_VERSION = 1;
export const DISCOVERY_SCHEMA = 3;
export const BRIDGE_ROUTE = '/dsh-add-to-terminal';
export const API_PREFIX = `${BRIDGE_ROUTE}/v1`;
export const TOKEN_HEADER = 'x-dsh-bridge-token';
export const MAX_BODY_BYTES = 64 * 1024;
export const MAX_TEXT_CHARS = 20_000;
export const ACK_TIMEOUT_MS = 2_500;
export const SSE_PING_MS = 25_000;
export const DISCOVERY_REFRESH_MS = 30_000;
export const STALE_INSTANCE_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_TAB_ID_CHARS = 64;
export const MAX_LABEL_CHARS = 160;
export const MAX_CLIENT_CHARS = 40;
export const MAX_STAGE_CHARS = 40;
export const MAX_NOTE_CHARS = 280;
export const MAX_NONCE_CHARS = 80;

export const API_ROUTES = {
    info: `${API_PREFIX}/info`,
    status: `${API_PREFIX}/status`,
    context: `${API_PREFIX}/context`,
    push: `${API_PREFIX}/push`,
    stream: `${API_PREFIX}/stream`,
    present: `${API_PREFIX}/present`,
    ack: `${API_PREFIX}/ack`,
} as const;

export type DshEdition = 'desktop' | 'web' | 'cli' | 'unknown';

export type BridgeReason =
    | 'no-page'
    | 'no-writable-page'
    | 'not-writable'
    | 'no-ack'
    | 'insert-failed'
    | 'no-composer'
    | 'wrong-instance'
    | 'text-too-long'
    | 'invalid-request'
    | 'disposed'
    | 'unknown';

/** Identity returned by GET /v1/info. */
export interface BridgeIdentity {
    bridge: typeof BRIDGE_NAME;
    protocol: number;
    schema: number;
    instanceId: string;
    edition: DshEdition;
    profile?: string;
    label?: string;
    pluginVersion: string;
    route: string;
    time: number;
}

export interface InfoResponse extends BridgeIdentity {
    ok: true;
}

/** Per-instance discovery record written by the DSH Host half. */
export interface BridgeDiscovery {
    schema: number;
    protocol: number;
    instanceId: string;
    edition: DshEdition;
    profile?: string;
    label?: string;
    url: string;
    port: number;
    host: string;
    token: string;
    route: string;
    pid: number;
    startedAt: number;
    updatedAt: number;
    pluginVersion: string;
}

export interface PageTarget {
    tabId: string;
    label: string;
    writable: boolean;
    sessionId: string | null;
    edition: DshEdition;
    client: string | null;
    stage: string | null;
    note: string | null;
    focused: boolean;
    connectedAt: number;
    lastFocusAt: number;
}

export interface StatusResponse {
    ok: true;
    protocol: number;
    instanceId: string;
    target: PageTarget | null;
    pageCount: number;
}

export interface ContextSuccess {
    ok: true;
    protocol: number;
    instanceId: string;
    target: PageTarget;
    cwd: string | null;
}

export interface ContextFailure {
    ok: false;
    protocol: number;
    instanceId: string;
    reason: BridgeReason;
    message?: string;
}

export type ContextResponse = ContextSuccess | ContextFailure;

export interface PushRequest {
    instanceId?: string;
    nonce: string;
    text: string;
}

export interface PushSuccess {
    ok: true;
    protocol: number;
    delivered: true;
    nonce: string;
    instanceId: string;
    tabId: string;
    label: string;
    sessionId: string | null;
}

export interface PushFailure {
    ok: false;
    protocol: number;
    delivered: false;
    reason: BridgeReason;
    instanceId: string;
    tabId?: string;
    label?: string;
    message?: string;
}

export type PushResponse = PushSuccess | PushFailure;

export interface PresentRequest {
    tabId: string;
    /**
     * Monotonically increasing page-side state version (currently a timestamp
     * with a local monotonic guard). The Host accepts only non-decreasing
     * versions so delayed reports from before sleep cannot overwrite a newer
     * state. Optional for backward compatibility with older page clients.
     */
    revision?: number;
    label?: string;
    writable?: boolean;
    sessionId?: string | null;
    edition?: DshEdition;
    client?: string | null;
    stage?: string | null;
    note?: string | null;
    focused?: boolean;
}

export interface AckRequest {
    nonce: string;
    ok: boolean;
    reason?: string;
}

export interface StreamHello {
    tabId: string;
    route: string;
    instanceId: string;
    edition: DshEdition;
    protocol: number;
}

export interface StreamItem {
    nonce: string;
    text: string;
    ts: number;
}

export interface ErrorResponse {
    ok: false;
    protocol: number;
    error: string;
    instanceId?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

function isNonEmptyString(value: unknown): value is string {
    return typeof value === 'string' && value.length > 0;
}

export function isDshEdition(value: unknown): value is DshEdition {
    return value === 'desktop' || value === 'web' || value === 'cli' || value === 'unknown';
}

export function isBridgeReason(value: unknown): value is BridgeReason {
    return value === 'no-page'
        || value === 'no-writable-page'
        || value === 'not-writable'
        || value === 'no-ack'
        || value === 'insert-failed'
        || value === 'no-composer'
        || value === 'wrong-instance'
        || value === 'text-too-long'
        || value === 'invalid-request'
        || value === 'disposed'
        || value === 'unknown';
}

function isOptionalString(value: unknown): boolean {
    return value === undefined || typeof value === 'string';
}

/** Parse and validate an on-disk discovery record. */
export function parseDiscovery(raw: unknown): BridgeDiscovery | undefined {
    if (!isRecord(raw)) return undefined;
    if (raw.schema !== DISCOVERY_SCHEMA) return undefined;
    if (!isFiniteNumber(raw.protocol) || raw.protocol <= 0) return undefined;
    if (!isNonEmptyString(raw.instanceId) || !isDshEdition(raw.edition)) return undefined;
    if (!isNonEmptyString(raw.url) || !isNonEmptyString(raw.token)) return undefined;
    if (!isFiniteNumber(raw.port) || !isNonEmptyString(raw.host)) return undefined;
    if (!isFiniteNumber(raw.pid) || !isFiniteNumber(raw.startedAt) || !isFiniteNumber(raw.updatedAt)) return undefined;
    if (!isNonEmptyString(raw.pluginVersion) || !isNonEmptyString(raw.route)) return undefined;
    if (!isOptionalString(raw.profile) || !isOptionalString(raw.label)) return undefined;

    return {
        schema: raw.schema,
        protocol: raw.protocol,
        instanceId: raw.instanceId,
        edition: raw.edition,
        ...(typeof raw.profile === 'string' && raw.profile !== '' ? { profile: raw.profile } : {}),
        ...(typeof raw.label === 'string' && raw.label !== '' ? { label: raw.label } : {}),
        url: raw.url,
        port: raw.port,
        host: raw.host,
        token: raw.token,
        route: raw.route,
        pid: raw.pid,
        startedAt: raw.startedAt,
        updatedAt: raw.updatedAt,
        pluginVersion: raw.pluginVersion,
    };
}

export function isInfoResponse(raw: unknown): raw is InfoResponse {
    if (!isRecord(raw)) return false;
    if (raw.ok !== true || raw.bridge !== BRIDGE_NAME) return false;
    if (!isFiniteNumber(raw.protocol) || raw.protocol <= 0) return false;
    if (!isFiniteNumber(raw.schema) || !isNonEmptyString(raw.instanceId) || !isDshEdition(raw.edition)) return false;
    if (!isNonEmptyString(raw.pluginVersion) || !isNonEmptyString(raw.route) || !isFiniteNumber(raw.time)) return false;
    return isOptionalString(raw.profile) && isOptionalString(raw.label);
}

function isPageTarget(raw: unknown): raw is PageTarget {
    if (!isRecord(raw)) return false;
    if (!isNonEmptyString(raw.tabId) || !isNonEmptyString(raw.label) || typeof raw.writable !== 'boolean') return false;
    if (!(raw.sessionId === null || typeof raw.sessionId === 'string')) return false;
    if (!isDshEdition(raw.edition)) return false;
    if (!(raw.client === null || typeof raw.client === 'string')) return false;
    if (!(raw.stage === null || typeof raw.stage === 'string')) return false;
    if (!(raw.note === null || typeof raw.note === 'string')) return false;
    if (typeof raw.focused !== 'boolean') return false;
    return isFiniteNumber(raw.connectedAt) && isFiniteNumber(raw.lastFocusAt);
}

export function isStatusResponse(raw: unknown): raw is StatusResponse {
    if (!isRecord(raw)) return false;
    if (raw.ok !== true || !isFiniteNumber(raw.protocol) || !isNonEmptyString(raw.instanceId)) return false;
    if (!(raw.target === null || isPageTarget(raw.target))) return false;
    return isFiniteNumber(raw.pageCount) && raw.pageCount >= 0;
}

export function isContextResponse(raw: unknown): raw is ContextResponse {
    if (!isRecord(raw) || !isFiniteNumber(raw.protocol) || !isNonEmptyString(raw.instanceId)) return false;
    if (raw.ok === true) {
        if (!isPageTarget(raw.target)) return false;
        return raw.cwd === null || typeof raw.cwd === 'string';
    }
    if (raw.ok !== false || !isBridgeReason(raw.reason)) return false;
    return isOptionalString(raw.message);
}

export function isPushResponse(raw: unknown): raw is PushResponse {
    if (!isRecord(raw) || !isFiniteNumber(raw.protocol) || !isNonEmptyString(raw.instanceId)) return false;
    if (raw.ok === true) {
        if (raw.delivered !== true || !isNonEmptyString(raw.nonce)) return false;
        if (!isNonEmptyString(raw.tabId) || !isNonEmptyString(raw.label)) return false;
        return raw.sessionId === null || typeof raw.sessionId === 'string';
    }
    if (raw.ok !== false || raw.delivered !== false || !isBridgeReason(raw.reason)) return false;
    if (!isOptionalString(raw.tabId) || !isOptionalString(raw.label) || !isOptionalString(raw.message)) return false;
    return true;
}

/** Validate and normalize a page's POST /v1/present body. */
export function parsePresentRequest(raw: unknown): PresentRequest | undefined {
    if (!isRecord(raw) || !isNonEmptyString(raw.tabId)) return undefined;
    const tabId = raw.tabId.slice(0, MAX_TAB_ID_CHARS);
    const request: PresentRequest = { tabId };
    if (typeof raw.revision === 'number' && Number.isSafeInteger(raw.revision) && raw.revision >= 0) {
        request.revision = raw.revision;
    }
    if (typeof raw.label === 'string' && raw.label.trim() !== '') request.label = raw.label.trim().slice(0, MAX_LABEL_CHARS);
    if (typeof raw.writable === 'boolean') request.writable = raw.writable;
    if (raw.sessionId === null || typeof raw.sessionId === 'string') request.sessionId = raw.sessionId;
    if (isDshEdition(raw.edition)) request.edition = raw.edition;
    if (raw.client === null) request.client = null;
    else if (typeof raw.client === 'string') request.client = raw.client.slice(0, MAX_CLIENT_CHARS);
    if (raw.stage === null) request.stage = null;
    else if (typeof raw.stage === 'string') request.stage = raw.stage.slice(0, MAX_STAGE_CHARS);
    if (raw.note === null) request.note = null;
    else if (typeof raw.note === 'string') request.note = raw.note.slice(0, MAX_NOTE_CHARS);
    if (typeof raw.focused === 'boolean') request.focused = raw.focused;
    return request;
}

/** Validate and normalize a page's POST /v1/ack body. */
export function parseAckRequest(raw: unknown): AckRequest | undefined {
    if (!isRecord(raw) || !isNonEmptyString(raw.nonce) || typeof raw.ok !== 'boolean') return undefined;
    const request: AckRequest = { nonce: raw.nonce.slice(0, MAX_NONCE_CHARS), ok: raw.ok };
    if (typeof raw.reason === 'string' && raw.reason !== '') request.reason = raw.reason.slice(0, 120);
    return request;
}

/** Validate a POST /v1/push body; semantic checks (empty/too long) stay in the Host. */
export function parsePushRequest(raw: unknown): PushRequest | undefined {
    if (!isRecord(raw) || !isNonEmptyString(raw.nonce) || typeof raw.text !== 'string') return undefined;
    if (!isOptionalString(raw.instanceId)) return undefined;
    return {
        ...(typeof raw.instanceId === 'string' && raw.instanceId !== ''
            ? { instanceId: raw.instanceId.slice(0, MAX_TAB_ID_CHARS) }
            : {}),
        nonce: raw.nonce.slice(0, MAX_NONCE_CHARS),
        text: raw.text,
    };
}

export function parseStreamItem(raw: unknown): StreamItem | undefined {
    if (!isRecord(raw) || !isNonEmptyString(raw.nonce) || typeof raw.text !== 'string') return undefined;
    if (!isFiniteNumber(raw.ts)) return undefined;
    return {
        nonce: raw.nonce.slice(0, MAX_NONCE_CHARS),
        text: raw.text,
        ts: raw.ts,
    };
}

export function parseStreamHello(raw: unknown): StreamHello | undefined {
    if (!isRecord(raw) || !isNonEmptyString(raw.tabId) || !isNonEmptyString(raw.route)) return undefined;
    if (!isNonEmptyString(raw.instanceId) || !isDshEdition(raw.edition) || !isFiniteNumber(raw.protocol)) return undefined;
    return {
        tabId: raw.tabId,
        route: raw.route,
        instanceId: raw.instanceId,
        edition: raw.edition,
        protocol: raw.protocol,
    };
}

export function isProtocolCompatible(protocol: unknown): boolean {
    return protocol === PROTOCOL_VERSION;
}

/** Useful for discovery-file watchers and tests. */
export function isBridgeDiscovery(value: unknown): value is BridgeDiscovery {
    return parseDiscovery(value) !== undefined;
}
