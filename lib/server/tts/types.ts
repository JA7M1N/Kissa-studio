export type TtsProviderId = "sarvam" | "navana" | "elevenlabs";

export interface VendorVoice {
  provider: TtsProviderId;
  provider_voice_id: string;
  display_name: string;
  /** Kissa language code (hi, ta, en-IN, ...). */
  language: string;
  /** Vendor hints (gender/age/accent) used to pre-fill tags. */
  hints?: Record<string, string>;
}

export interface SynthesizeInput {
  voiceId: string;
  text: string;
  /** Kissa language code. */
  language: string;
  /** 1 = normal. */
  pace?: number;
  /** -1..1, mapped per vendor. */
  pitch?: number;
  emotionTags?: string[];
  model?: string;
  format: "wav";
  sampleRate: 48000;
}

export interface SynthesizeResult {
  audio: Buffer;
  durationMs: number;
  /** Billed characters (Unicode code points, as vendors count them). */
  chars: number;
  model: string;
}

export interface CloneInput {
  name: string;
  language: string;
  audio: Buffer;
  filename: string;
  mime: string;
}

export interface TTSProvider {
  id: TtsProviderId;
  defaultModel: string;
  languages: readonly string[];
  listVoices(language: string): Promise<VendorVoice[]>;
  synthesize(input: SynthesizeInput): Promise<SynthesizeResult>;
  /** Instant voice clone; returns the vendor voice id. */
  cloneVoice?(input: CloneInput): Promise<{ voiceId: string; model: string }>;
}

export class TtsHttpError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly provider: TtsProviderId,
  ) {
    super(message);
    this.name = "TtsHttpError";
  }
}
