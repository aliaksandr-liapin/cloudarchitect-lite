const ENDPOINT = /^https:\/\/[a-z0-9-]+\.goatcounter\.com\/count$/;

/**
 * The GoatCounter page-view script for the public demo (no cookies, no personal data).
 * Only the GitHub Pages build sets `VITE_GOATCOUNTER`; Docker and dev builds get an empty string.
 */
export function goatCounterTag(endpoint: string | undefined): string {
  if (!endpoint) return '';
  if (!ENDPOINT.test(endpoint)) {
    throw new Error(
      `VITE_GOATCOUNTER must be https://<code>.goatcounter.com/count, got ${endpoint}`,
    );
  }
  return `<script data-goatcounter="${endpoint}" async src="https://gc.zgo.at/count.js"></script>`;
}
