import type { Money, ProviderHealth } from '@esp/contracts';

/**
 * Provider adapter contracts (INTG-002/003/007, BASE-002). Every adapter declares its capabilities and a health
 * probe. Development doubles are deterministic and clearly labeled `mode: 'development_double'`; production
 * wiring refuses them (see config.ts). Real Iranian providers are selected by the owner after evaluation
 * (INTG-001) and implemented against the current official contract at that time — no provider is pre-selected here.
 */
export interface AdapterBase {
  readonly name: string;
  readonly mode: 'development_double' | 'production';
  readonly capabilities: readonly string[];
  health(): Promise<ProviderHealth>;
}

/** Callback shape posted by the PSP; never trusted without signature check AND server-side verify (FIN-002). */
export interface CallbackPayload {
  gatewayRef: string;
  status: 'success' | 'failed' | 'cancelled';
  amountRial: number;
  orderId: string;
  merchantId: string;
  ts: number;
  signature: string;
}

export interface PaymentAdapter extends AdapterBase {
  readonly merchantId: string;
  verifyCallback(payload: CallbackPayload): boolean;
  /** Creates a gateway payment and returns the redirect target. `orderId` is the idempotency key. */
  createPayment(input: { orderId: string; amount: Money; description: string; callbackUrl: string }): Promise<{ gatewayRef: string; redirectUrl: string }>;
  /** Server-side verification (FIN-002). Must be idempotent per gatewayRef (FIN-004). */
  verify(input: { gatewayRef: string; expectedAmount: Money; orderId: string }): Promise<{ status: 'verified' | 'failed' | 'unknown'; providerRef: string | null; amount: Money | null }>;
  refund(input: { providerRef: string; amount: Money; reason: string; idempotencyKey: string }): Promise<{ status: 'accepted' | 'rejected' | 'unknown'; refundRef: string | null }>;
}

export interface SmsSendInput {
  to: string;
  /** Full message text; always present so adapters without template support (and the dev double) can send it. */
  text: string;
  kind: 'otp' | 'transactional' | 'promotional';
  idempotencyKey: string;
  /** Optional provider template (e.g. Kavenegar verify/lookup); `name` defaults to the adapter's configured OTP template. */
  template?: { name?: string; tokens: string[] };
}

export interface SmsAdapter extends AdapterBase {
  send(input: SmsSendInput): Promise<{ status: 'queued' | 'sent' | 'failed'; providerRef: string | null }>;
  deliveryStatus?(providerRef: string): Promise<'delivered' | 'failed' | 'unknown'>;
}

export interface EmailAdapter extends AdapterBase {
  send(input: { to: string; subject: string; text: string; html?: string; idempotencyKey: string }): Promise<{ status: 'queued' | 'sent' | 'failed'; providerRef: string | null }>;
}

export interface StorageAdapter extends AdapterBase {
  put(key: string, data: Buffer, visibility: 'private' | 'public', contentType: string): Promise<void>;
  get(key: string, visibility: 'private' | 'public'): Promise<Buffer | null>;
  delete(key: string, visibility: 'private' | 'public'): Promise<void>;
  publicUrl(key: string): string | null;
}

export interface VideoAdapter extends AdapterBase {
  /** Returns stream descriptors for a channel; provider is Iranian or self-hosted (CAST-001). */
  streamInfo(streamKey: string): Promise<{ status: 'live' | 'offline' | 'unknown'; playbackUrl: string | null }>;
  createUpload(input: { filename: string; size: number; contentType: string }): Promise<{ uploadId: string }>;
  /** NOT_FOUND when the provider no longer has the upload. */
  uploadOffset(uploadId: string): Promise<number>;
  /** Appends at `offset`; CONFLICT when the provider is at another offset. */
  uploadChunk(input: { uploadId: string; offset: number; data: Buffer }): Promise<{ offset: number }>;
  /** Removes a file that never became a video. */
  deleteUpload(uploadId: string): Promise<void>;
  createVideo(input: { uploadId: string; title: string }): Promise<{ videoId: string }>;
  /** `viewerIp` matters only for secure links, which the provider binds to one address. */
  videoInfo(videoId: string, viewerIp?: string): Promise<{ status: 'processing' | 'ready' | 'failed'; playerUrl: string | null; durationSeconds: number | null }>;
  deleteVideo(videoId: string): Promise<void>;
  /** `slug`: lower-case letters and digits only. */
  createStream(input: { title: string; slug: string }): Promise<{ streamId: string; playerUrl: string | null }>;
  /** `ingestUrl` contains the stream key: show it to the teacher, never store or log it. */
  classStream(streamId: string): Promise<{ status: 'live' | 'offline' | 'unknown'; ingestUrl: string | null; playerUrl: string | null }>;
  deleteStream(streamId: string): Promise<void>;
}

export interface MapAdapter extends AdapterBase {
  /** Textual address must always be available even when the map provider is down. */
  geocode(address: string): Promise<{ lat: number; lng: number } | null>;
  staticMapUrl(lat: number, lng: number): string | null;
}

export interface PublisherAdapter extends AdapterBase {
  /** Per-title exception (13.2). Returns availability; core workflows never depend on it (BASE-003). */
  availability(gameId: string): Promise<{ status: 'unavailable' | 'limited' | 'available'; detail: string }>;
}

export interface ScannerAdapter extends AdapterBase {
  scan(data: Buffer): Promise<{ verdict: 'clean' | 'infected' | 'failed' | 'skipped_dev'; detail?: string }>;
}

export interface Adapters {
  payment: PaymentAdapter;
  sms: SmsAdapter;
  email: EmailAdapter;
  storage: StorageAdapter;
  video: VideoAdapter;
  map: MapAdapter;
  publisher: PublisherAdapter;
  scanner: ScannerAdapter;
}
