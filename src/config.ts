// Build-time configuration. build.mjs replaces these identifiers through esbuild `define`
// (from the NSA_SERVER_URL / NSA_UPGRADE_URL environment variables); outside a build
// (eval harness, typecheck) the defaults apply.

declare const NSA_SERVER_URL: string | undefined;
declare const NSA_UPGRADE_URL: string | undefined;

/** Our classification server, used when no own TypeSafe key is set. */
export const SERVER_URL: string = typeof NSA_SERVER_URL === 'string' ? NSA_SERVER_URL : 'http://localhost:8787';

/** "Get the full version" page. TODO: the real landing page / checkout. */
export const UPGRADE_URL: string = typeof NSA_UPGRADE_URL === 'string' ? NSA_UPGRADE_URL : 'https://veil.dhaiwat.com/#unlimited';
