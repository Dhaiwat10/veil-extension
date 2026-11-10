// Build-time configuration. build.mjs replaces these identifiers through esbuild `define`
// (from the NSA_SERVER_URL / NSA_UPGRADE_URL / NSA_PASS_URL environment variables); outside a build
// (eval harness, typecheck) the defaults apply.

declare const NSA_SERVER_URL: string | undefined;
declare const NSA_UPGRADE_URL: string | undefined;
declare const NSA_PASS_URL: string | undefined;

/** Our classification server, used when no own TypeSafe key is set. */
export const SERVER_URL: string = typeof NSA_SERVER_URL === 'string' ? NSA_SERVER_URL : 'http://localhost:8787';

/** The GTA 6 Pass page on the website, for anything that can't open the checkout directly. */
export const UPGRADE_URL: string = typeof NSA_UPGRADE_URL === 'string' ? NSA_UPGRADE_URL : 'https://veil.dhaiwat.com/#pass';

/** Where the popup's Support button writes to. */
export const SUPPORT_EMAIL = 'dhaiwatpandya@gmail.com';

/** The GTA 6 Pass checkout (a Gumroad product page). The extension adds ?install=…&device=…&wanted=true. */
export const PASS_URL: string = typeof NSA_PASS_URL === 'string' ? NSA_PASS_URL : 'https://dhaiwat10.gumroad.com/l/stvyc';
