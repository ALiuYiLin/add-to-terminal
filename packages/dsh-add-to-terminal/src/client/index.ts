import { createClientModule } from './module';
import type { ModuleLoaderLike, ReactLike } from './types';

const loader = (window as unknown as { __ModuleLoader__?: ModuleLoaderLike }).__ModuleLoader__;

if (loader !== undefined) {
    try {
        loader.load({
            id: 'dsh-add-to-terminal',
            factory(require) {
                const React = require('react') as ReactLike;
                return createClientModule(React);
            },
        });
    } catch (error) {
        console.warn('[dsh-add-to-terminal] client registration skipped:', error);
    }
}
