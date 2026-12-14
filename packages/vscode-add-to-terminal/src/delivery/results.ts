export interface DeliveryNotice {
    level: 'status' | 'warning' | 'error';
    message: string;
    durationMs?: number;
}

export interface DeliveryReport {
    notices: DeliveryNotice[];
    dshDelivered: boolean;
    terminalDelivered: boolean;
}
