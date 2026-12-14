export type Destination = 'dsh' | 'terminal' | 'both';
export type PathFormat = 'relative' | 'absolute' | 'basename';
export type DshPathStyle = 'relative' | 'absolute';

export interface ExtensionSettingsPort {
    getDestination(): Destination;
    getFallbackToTerminal(): boolean;
    getPathFormat(): PathFormat;
    getDshPathStyle(): DshPathStyle;
    getDshFocus(): boolean;
    getDshUrl(): string;
    getDshToken(): string;
}
