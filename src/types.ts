// Shared types for the content script, service worker, UI pages and eval harness.

// ---------------------------------------------------------------------------
// Items (a tweet, a YouTube video listing, a Short, a comment)
// ---------------------------------------------------------------------------

export type Site = 'x' | 'youtube';
export type ItemKind = 'tweet' | 'video' | 'short' | 'comment';

/** Everything a site adapter reads out of one post in the feed. */
export interface Item {
  /**
   * Stable id: an X status id, `yt:<videoId>`, `ytc:<commentId>`, or a content hash prefixed with
   * `h:` when there is none.
   */
  id: string;
  site: Site;
  kind: ItemKind;
  /** `@handle` on X, channel name on YouTube. */
  author: string;
  /** Video title; empty for tweets and comments. */
  title: string;
  /** Tweet text, video description snippet, or comment text. */
  text: string;
  quoted: string;
  cardTitle: string;
  /** Author-written alt texts (X's generic "Image" placeholder is dropped). */
  imageAlts: string[];
  /** pbs.twimg.com photo / video-poster URLs, or the i.ytimg.com thumbnail, in DOM order. */
  imageUrls: string[];
  media: MediaFlags;
}

export interface MediaFlags {
  hasPhoto: boolean;
  hasVideo: boolean;
  hasCard: boolean;
}

/** The subset of an item the classifier needs. The eval harness builds these directly. */
export type ClassifierInput = Pick<Item, 'kind' | 'author' | 'title' | 'text' | 'quoted' | 'cardTitle' | 'imageAlts'>;

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------

export type Sensitivity = 'relaxed' | 'balanced' | 'strict';
export const SENSITIVITIES: readonly Sensitivity[] = ['relaxed', 'balanced', 'strict'];

/** Raw model output for one item. Cached; rules are applied on top so thresholds can change for free. */
export interface Scores {
  aboutTopic: number;
  spoiler: number;
  /** Present only when images were sent and answered. */
  imageSpoiler?: number;
}

export type VerdictKind = 'spoiler' | 'media' | 'clear' | 'error';

/** Which regions of a `media` verdict stay blurred. */
export interface MediaBlur {
  photo: boolean;
  video: boolean;
  card: boolean;
}

export type Verdict =
  | { kind: 'spoiler' }
  | { kind: 'media'; blur: MediaBlur }
  | { kind: 'clear' }
  | { kind: 'error'; reason: FailureReason };

/** `quota`: today's free allowance on our server is used up (no own key set). */
export type FailureReason = 'inactive' | 'auth' | 'quota' | 'rate_limit' | 'timeout' | 'network' | 'bad_request' | 'bad_response' | 'unknown';

/** A question we ask Jev, minus the wire-level `type`. */
export interface NoulSpec {
  instructions: string;
  criteria: { true: string; false: string };
}

/** A topic preset: everything topic-specific lives here as data. */
export interface Preset {
  id: string;
  /** `spoilers`: hide spoilers, blur on-topic media. `topic`: hide everything about the topic. */
  kind: 'spoilers' | 'topic';
  /** Bump when questions change so cached scores are invalidated. */
  version: number;
  /** Short label for the UI chip. */
  label: string;
  /** Full description placed in the request state. */
  topic: string;
  /**
   * `about_topic` drives the media-only blur. `spoiler` / `image_spoiler` are the hide questions:
   * for a spoiler preset they ask "does this spoil it?", for a muted topic "is this about it?".
   */
  questions: {
    about_topic: NoulSpec;
    spoiler: NoulSpec;
    image_spoiler: NoulSpec;
  };
  thresholds: {
    topic: number;
    spoiler: Record<Sensitivity, number>;
  };
}

// ---------------------------------------------------------------------------
// Jev wire format (POST https://api.typesafe.ai/v1/systemone)
// ---------------------------------------------------------------------------

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

export interface JevNoulQuestion extends NoulSpec {
  type: 'noul';
}

/** Only `noul` is used here; the API also accepts `choice`, `score` and `box`. */
export type JevQuestion = JevNoulQuestion;

export interface JevImageAsset {
  type: 'image';
  format: 'jpg' | 'png';
  /** Standard base64, no `data:` prefix. */
  data_base64: string;
}

export interface JevRequest {
  model: string;
  state: string | JsonObject;
  questions: Record<string, JevQuestion>;
  assets?: Record<string, JevImageAsset>;
}

export interface JevNoulAnswer {
  type: 'noul';
  noul: number;
}

export interface JevResponse {
  model: string;
  answers: Record<string, JevNoulAnswer | { type: string }>;
  usage?: { input_tokens: number; output_tokens: number };
}

// ---------------------------------------------------------------------------
// Our server (server/): POST {NSA_SERVER_URL}/v1/classify, used when no own key is set
// ---------------------------------------------------------------------------

/** Today's free allowance for one install, metered in Jev input tokens. `resetAt` is epoch ms (next 00:00 UTC). */
export interface Quota {
  used: number;
  limit: number;
  resetAt: number;
}

export interface ServerClassifyRequest {
  /** Random UUID created on first run. */
  install: string;
  post: ClassifierInput;
  /** Muted items' labels exactly as typed; the server builds their presets with presetForLabel. */
  topics: string[];
  /** Up to two prepared images (src/images.ts). */
  images?: JevImageAsset[];
}

export interface ServerClassifyResponse {
  /** Keyed by preset id (`presetForLabel(label).id`). */
  scores: Record<string, Scores>;
  quota: Quota;
  /** False when images were sent but the server fell back to a text-only request. */
  images: boolean;
  /** Present while this install has an active GTA 6 Pass; `quota` is then its fair-use allowance. */
  pass?: PassInfo;
}

/** A GTA 6 Pass as /v1/classify reports it. */
export interface PassInfo {
  /** Epoch ms. */
  expiresAt: number;
}

/** A device on a pass, as the server shows it. `id` is opaque; install ids never leave the server. */
export interface PassDevice {
  id: string;
  label: string;
  addedAt: number;
  current: boolean;
}

/** POST /v1/pass/{status,activate,remove}. */
export interface PassView extends PassInfo {
  devices: PassDevice[];
}

export type PassError =
  | { error: 'invalid_key' }
  | { error: 'devices_full'; devices: PassDevice[] }
  | { error: 'pass_expired'; expiresAt: number }
  | { error: 'pass_revoked' }
  | { error: 'too_many_removals' }
  | { error: 'not_found' }
  | { error: 'unavailable' }
  | { error: 'rate_limited' }
  | { error: 'network' };

export type ServerError =
  | { error: 'daily_limit'; quota: Quota; upgradeUrl?: string; pass?: PassInfo }
  | { error: 'busy' }
  | { error: 'rate_limited' }
  | { error: 'bad_request'; detail: string }
  | { error: 'upstream'; reason: FailureReason }
  | { error: 'not_found' }
  | { error: 'internal' };

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

/** One row in the popup's muted list. */
export interface MuteItem {
  /**
   * The id of the preset this label selects (`spoilers:dune`, `topic:ai`), so wordings
   * that mean the same thing ("GTA 6 spoilers", "spoilers for gta vi") count as duplicates.
   */
  id: string;
  /** Exactly what the user typed. "X spoilers" hides spoilers for X; anything else hides everything about it. */
  label: string;
  enabled: boolean;
}

export interface Settings {
  /** Master switch from the popup header. Off = nothing is blurred anywhere. */
  enabled: boolean;
  sensitivity: Sensitivity;
  scanImages: boolean;
  /** Everything the user mutes. The extension is active when at least one item is enabled. */
  mutes: MuteItem[];
  /** Per-site switches from the popup's Sites chips. Off = that site is left alone, like the master switch. */
  sites: Record<Site, boolean>;
}

export type KeyStatus = 'unset' | 'checking' | 'verified' | 'rejected' | 'unreachable';

export interface DailyStats {
  day: string;
  hidden: number;
}

/** The free allowance as last reported by our server. `exhausted` until `resetAt` passes. */
export interface QuotaState extends Quota {
  exhausted: boolean;
  /** Upgrade page sent by the server (1.0 builds open it); unused since the pass checkout. */
  upgradeUrl?: string;
  /** The limit reached is a GTA 6 Pass's fair-use allowance, not the free one. */
  fairUse?: boolean;
}

/** This install's GTA 6 Pass as last confirmed by the server. */
export interface PassState {
  expiresAt: number;
  devices: PassDevice[];
}

/**
 * Shape of chrome.storage.local. `apiKey` is only ever read by the service worker and options page;
 * `installId` only by the service worker.
 */
export interface LocalStore {
  settings: Settings;
  apiKey: string;
  installId: string;
  keyStatus: KeyStatus;
  stats: DailyStats;
  quota: QuotaState;
  /** Epoch ms when the welcome page was opened after install; 0 if never. Opens it once only. */
  welcomedAt: number;
  /** Active GTA 6 Pass, or null. */
  pass: PassState | null;
  /** When the last pass ended (epoch ms), until the popup's "Your pass ended" note is dismissed; 0 if none. */
  passEnded: number;
  /** When the checkout was last opened (epoch ms); the popup says the purchase is on its way for a while. */
  checkoutAt: number;
}

// ---------------------------------------------------------------------------
// Messages (content script / pages -> service worker)
// ---------------------------------------------------------------------------

export interface ClassifyRequest {
  type: 'classify';
  item: Item;
}
export type ClassifyResponse = { verdict: Verdict; revealed: boolean };

export interface SetRevealRequest {
  type: 'setReveal';
  id: string;
  revealed: boolean;
}
export type SetRevealResponse = { ok: true };

/** Popup → service worker: GTA 6 Pass operations (the install id never leaves the worker). */
export type PassRequest =
  | { type: 'pass'; action: 'buy' }
  | { type: 'pass'; action: 'status' }
  | { type: 'pass'; action: 'activate'; key: string }
  | { type: 'pass'; action: 'remove' }
  | { type: 'pass'; action: 'removeOther'; key: string; device: string };
export type PassResponse = { ok: true; pass: PassView | null } | ({ ok: false } & PassError);

export type Message = ClassifyRequest | SetRevealRequest | PassRequest;

export interface ResponseMap {
  classify: ClassifyResponse;
  setReveal: SetRevealResponse;
  pass: PassResponse;
}
export type ResponseFor<M extends Message> = ResponseMap[M['type']];
