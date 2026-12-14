import type { DshDeliveryPort, SinkResult, TextSink } from '../ports/delivery';
import type { DshDeliveryPreferencePort } from '../ports/preference';
import type { ExtensionSettingsPort } from '../ports/settings';
import type { ReferenceItem } from '../references/model';
import { renderDsh, renderTerminal } from '../references/render';
import type { DeliveryNotice, DeliveryReport } from './results';

/**
 * Applies the destination/fallback policy. Transport adapters only report what
 * happened; this class decides what the user should be told and whether a
 * terminal fallback is safe.
 */
export class DeliveryOrchestrator {
    constructor(
        private readonly settings: Pick<ExtensionSettingsPort, 'getDestination' | 'getFallbackToTerminal' | 'getPathFormat' | 'getDshPathStyle'>,
        private readonly terminalSink: TextSink,
        private readonly dshSink: DshDeliveryPort,
        private readonly dshPreference: Pick<DshDeliveryPreferencePort, 'isPaused'>,
    ) {}

    async deliver(items: readonly ReferenceItem[]): Promise<DeliveryReport> {
        const report: DeliveryReport = { notices: [], dshDelivered: false, terminalDelivered: false };
        if (items.length === 0) return report;

        const sendTerminal = async (): Promise<boolean> => {
            const outcome = await this.terminalSink.send(renderTerminal(items, this.settings.getPathFormat()));
            if (!outcome.ok) report.notices.push({ level: 'error', message: outcome.detail });
            report.terminalDelivered = outcome.ok;
            return outcome.ok;
        };
        const notify = (notice: DeliveryNotice): void => {
            report.notices.push(notice);
        };

        // A manual pause wins over the configured destination and over the
        // fallback setting: choosing this switch means "terminal, now".
        const destination = this.dshPreference.isPaused() ? 'terminal' : this.settings.getDestination();
        if (destination === 'terminal') {
            await sendTerminal();
            return report;
        }

        const outcome: SinkResult = await this.dshSink.deliver((cwd) =>
            renderDsh(items, cwd, this.settings.getDshPathStyle()));
        if (outcome.ok) {
            report.dshDelivered = true;
            notify({ level: 'status', message: `Add to Terminal：${outcome.detail}`, durationMs: 4_000 });
            if (destination === 'both') await sendTerminal();
            return report;
        }

        if (outcome.unavailable === true) {
            if (this.settings.getFallbackToTerminal()) {
                const delivered = await sendTerminal();
                if (delivered) {
                    notify({ level: 'status', message: 'Add to Terminal：没有打开的 DSH 页面，发往终端', durationMs: 3_500 });
                }
            } else {
                notify({ level: 'warning', message: `DSH 不可用：${outcome.detail}` });
            }
            return report;
        }

        // An uncertain write must never fan out to a second destination.
        if (outcome.uncertain === true) {
            notify({
                level: 'warning',
                message: `DSH 投递未确认：${outcome.detail}（未自动回退，以免重复；可重试或改用终端）`,
            });
            return report;
        }

        if (destination === 'both') {
            const delivered = await sendTerminal();
            notify({
                level: 'warning',
                message: `DSH 投递失败：${outcome.detail}${delivered ? '（已同时发往终端）' : ''}`,
            });
            return report;
        }

        if (this.settings.getFallbackToTerminal()) {
            const delivered = await sendTerminal();
            notify({
                level: 'warning',
                message: `DSH 投递失败：${outcome.detail}${delivered ? '，已回退到终端。' : ''}`,
            });
        } else {
            notify({ level: 'error', message: `DSH 投递失败：${outcome.detail}` });
        }
        return report;
    }
}
