/** Global setup of the manual project: the Linux browser server (src/browser-server.ts). */
import { startBrowserServer } from './browser-server.ts';

export default async function globalSetup(): Promise<() => Promise<void>> {
  return startBrowserServer();
}
