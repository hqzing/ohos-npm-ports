import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const addonPath = path.join(__dirname, '../prebuilds/openharmony-arm64/node-get-windows.node');
let addon;

const getAddon = () => {
	if (!addon) {
		const require = createRequire(import.meta.url);
		addon = require(addonPath);
	}

	return addon;
};

export async function activeWindow() {
	return getAddon().getActiveWindow() ?? undefined;
}

export function activeWindowSync() {
	return getAddon().getActiveWindow() ?? undefined;
}

export async function openWindows() {
	return getAddon().getOpenWindows() ?? [];
}

export function openWindowsSync() {
	return getAddon().getOpenWindows() ?? [];
}
