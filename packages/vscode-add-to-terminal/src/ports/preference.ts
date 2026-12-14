/** Global preference: temporarily pause all DSH deliveries and use the terminal. */
export interface DshDeliveryPreferencePort {
    isPaused(): boolean;
    setPaused(paused: boolean): Promise<void>;
    toggle(): Promise<boolean>;
    onDidChange(listener: (paused: boolean) => void): () => void;
}
