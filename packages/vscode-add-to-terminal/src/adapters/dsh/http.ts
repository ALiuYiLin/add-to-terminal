import * as http from 'http';
import * as https from 'https';

export interface HttpJsonResult {
    status: number;
    json?: unknown;
    text: string;
}

export interface HttpJsonOptions {
    method: 'GET' | 'POST';
    timeoutMs: number;
    token?: string;
    body?: unknown;
}

/** An HTTP failure carrying the platform error code when there is one. */
export class HttpError extends Error {
    constructor(message: string, readonly code?: string) {
        super(message);
        this.name = 'HttpError';
    }
}

export function httpJson(url: string, options: HttpJsonOptions): Promise<HttpJsonResult> {
    return new Promise((resolve, reject) => {
        let target: URL;
        try {
            target = new URL(url);
        } catch {
            reject(new HttpError(`无效的 DSH 地址：${url}`));
            return;
        }
        if (target.protocol !== 'http:' && target.protocol !== 'https:') {
            reject(new HttpError(`不支持的协议：${target.protocol}`));
            return;
        }

        const payload = options.body === undefined ? undefined : Buffer.from(JSON.stringify(options.body), 'utf8');
        const headers: Record<string, string | number> = {};
        if (options.token !== undefined) headers['x-dsh-bridge-token'] = options.token;
        if (payload !== undefined) {
            headers['content-type'] = 'application/json';
            headers['content-length'] = payload.length;
        }

        const carrier = target.protocol === 'https:' ? https : http;
        const request = carrier.request(
            {
                hostname: target.hostname,
                port: target.port === '' ? undefined : Number(target.port),
                path: `${target.pathname}${target.search}`,
                method: options.method,
                headers,
                timeout: options.timeoutMs,
                agent: false,
            },
            (response) => {
                const chunks: Buffer[] = [];
                response.on('data', (chunk: Buffer) => chunks.push(chunk));
                response.on('end', () => {
                    const text = Buffer.concat(chunks).toString('utf8');
                    let json: unknown;
                    try {
                        json = JSON.parse(text);
                    } catch {
                        json = undefined;
                    }
                    resolve({ status: response.statusCode ?? 0, json, text });
                });
            },
        );
        request.on('timeout', () => request.destroy(new HttpError('请求超时', 'ETIMEDOUT')));
        request.on('error', (error: NodeJS.ErrnoException) => {
            reject(new HttpError(error.message, error.code));
        });
        if (payload !== undefined) request.write(payload);
        request.end();
    });
}
