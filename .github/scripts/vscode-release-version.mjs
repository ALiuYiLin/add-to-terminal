import { readFileSync } from 'node:fs';

const marketplacePath = process.argv[2];
if (marketplacePath === undefined) {
    throw new Error('usage: node vscode-release-version.mjs <marketplace.json>');
}

const extension = JSON.parse(
    readFileSync(new URL('../../packages/vscode-add-to-terminal/package.json', import.meta.url), 'utf8'),
);
const marketplace = JSON.parse(readFileSync(marketplacePath, 'utf8'));

if (marketplace.publisher?.publisherName !== extension.publisher) {
    throw new Error(
        `Marketplace publisher mismatch: expected ${extension.publisher}, got ${marketplace.publisher?.publisherName}`,
    );
}
if (marketplace.extensionName !== extension.name) {
    throw new Error(
        `Marketplace extension mismatch: expected ${extension.name}, got ${marketplace.extensionName}`,
    );
}

const published = new Set(
    (Array.isArray(marketplace.versions) ? marketplace.versions : [])
        .map((entry) => entry?.version)
        .filter((version) => typeof version === 'string'),
);
const needsPublish = !published.has(extension.version);

console.error(
    `Marketplace ${extension.publisher}.${extension.name}: local ${extension.version}, `
    + `published ${published.size === 0 ? '(none)' : [...published].join(', ')}`,
);
console.log(`version=${extension.version}`);
console.log(`needs_publish=${needsPublish}`);
