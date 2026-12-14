/**
 * Test-only bundle entry. Exports the modules the offline suite exercises so
 * the tests load the same code that ships in the extension, without requiring
 * a TypeScript runtime or test-only exports in the production bundle.
 */
export { DshBridgeDirectory, instancesDirectory, readDiscoveryRecords } from '../src/adapters/dsh/discovery';
export { DshSink, editionText } from '../src/adapters/dsh/sink';
export { TerminalSink } from '../src/adapters/terminal/terminalSink';
export { DshDeliveryPreference } from '../src/config/dshDeliveryPreference';
export { DeliveryOrchestrator } from '../src/delivery/orchestrator';
export { renderDsh, renderTerminal } from '../src/references/render';
export { DshStatusBar } from '../src/views/statusBar';
