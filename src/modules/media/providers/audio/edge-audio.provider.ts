import { Injectable, Logger } from '@nestjs/common';
import { IAudioProvider } from './audio-provider.interface.js';
import { SupabaseService } from '../../../../supabase/supabase.service.js';
import { CircuitBreaker } from '../../../../common/resilience/circuit-breaker.js';
import {
  classifyProviderError,
  sanitizeSecrets,
} from '../../../../common/resilience/provider-error.classifier.js';
import { ConfigService } from '@nestjs/config';
import WebSocket from 'ws';

const TRUSTED_CLIENT_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const CHROMIUM_FULL_VERSION = "143.0.3650.75";
const WSS_URL =
  "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1";
const OUTPUT_FORMAT = "audio-24khz-48kbitrate-mono-mp3";
const SYNTH_TIMEOUT_MS = 45000;

async function generateSecMsGec(): Promise<string> {
  let ticks = BigInt(Math.floor(Date.now() / 1000) + 11644473600) * 10000000n;
  ticks -= ticks % 3000000000n; // round down to nearest 5 min
  const input = `${ticks}${TRUSTED_CLIENT_TOKEN}`;
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(input),
  );
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function chunkText(text: string, maxLen = 2800): string[] {
  const clean = (text ?? "").replace(/\s+/g, " ").trim();
  if (!clean) return [];
  if (clean.length <= maxLen) return [clean];
  const sentences = clean.split(/(?<=[.!?؟\n])\s+/);
  const parts: string[] = [];
  let buf = "";
  for (const s of sentences) {
    if ((buf + " " + s).trim().length > maxLen && buf) {
      parts.push(buf.trim());
      buf = s;
    } else {
      buf = buf ? buf + " " + s : s;
    }
  }
  if (buf) parts.push(buf.trim());
  const final: string[] = [];
  for (const p of parts) {
    if (p.length <= maxLen) { final.push(p); continue; }
    for (let i = 0; i < p.length; i += maxLen) final.push(p.slice(i, i + maxLen));
  }
  return final;
}

@Injectable()
export class EdgeAudioProvider implements IAudioProvider {
  private readonly logger = new Logger(EdgeAudioProvider.name);
  private readonly circuitBreaker = new CircuitBreaker('audio', {
    failureThreshold: 3,
    resetTimeoutMs: 30000,
  });

  constructor(
    private readonly supabaseService: SupabaseService,
    private readonly configService: ConfigService,
  ) {}

  get name(): string {
    return 'edge';
  }

  async generate(
    storyId: string,
    metadata: {
      text: string;
      language: string;
      voice?: string;
    },
  ): Promise<string> {
    return this.circuitBreaker.execute(() =>
      this.synthesizeDirectly(storyId, metadata),
    );
  }

  private async synthesizeDirectly(
    storyId: string,
    metadata: { text: string; language: string; voice?: string },
  ): Promise<string> {
    try {
      const chunks = chunkText(metadata.text);
      if (chunks.length === 0) {
         throw new Error('Missing story text.');
      }
      const voice = metadata.voice || 'en-US-AriaNeural';
      const audioParts: Uint8Array[] = [];

      for (const chunk of chunks) {
         const audioBytes = await this.synthesizeChunk(chunk, voice);
         audioParts.push(audioBytes);
      }

      // Concat
      let total = 0;
      for (const p of audioParts) total += p.length;
      const out = new Uint8Array(total);
      let off = 0;
      for (const p of audioParts) { out.set(p, off); off += p.length; }

      // Upload to Storage
      const client = this.supabaseService.getAdminClient();
      const bucketName = this.configService.get<string>('AUDIO_BUCKET') || 'story-audio';
      const fileName = `${storyId}/${crypto.randomUUID()}.mp3`;

      const { data, error } = await client.storage
        .from(bucketName)
        .upload(fileName, out.buffer, {
          contentType: 'audio/mpeg',
          upsert: false,
        });

      if (error) {
        throw new Error(`Storage upload failed: ${error.message}`);
      }
      
      const { data: pubData } = client.storage.from(bucketName).getPublicUrl(fileName);
      return pubData.publicUrl;

    } catch (error: any) {
      const classified = classifyProviderError(error);
      const sanitizedMsg = sanitizeSecrets(classified.message);

      this.logger.error(
        `EdgeAudioProvider failed [Category: ${classified.category}]: ${sanitizedMsg}`,
      );
      throw error;
    }
  }

  private async synthesizeChunk(text: string, voice: string): Promise<Uint8Array> {
    const gec = await generateSecMsGec();
    const connectionId = crypto.randomUUID().replace(/-/g, "");
    const url =
      `${WSS_URL}?TrustedClientToken=${TRUSTED_CLIENT_TOKEN}` +
      `&ConnectionId=${connectionId}` +
      `&Sec-MS-GEC=${gec}&Sec-MS-GEC-Version=1-${CHROMIUM_FULL_VERSION}`;
    const requestId = crypto.randomUUID().replace(/-/g, "");
    const muid = crypto.randomUUID().replace(/-/g, "").toUpperCase();

    return new Promise<Uint8Array>((resolve, reject) => {
      const ws = new WebSocket(url, {
        headers: {
          'Pragma': 'no-cache',
          'Cache-Control': 'no-cache',
          'Origin': 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
          'User-Agent': `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROMIUM_FULL_VERSION} Safari/537.36 Edg/${CHROMIUM_FULL_VERSION}`,
          'Accept-Encoding': 'gzip, deflate, br, zstd',
          'Accept-Language': 'en-US,en;q=0.9',
          'Cookie': `muid=${muid}`,
        },
        perMessageDeflate: true,
      });

      const chunks: Uint8Array[] = [];
      let settled = false;
      let connected = false;

      const finish = (err: Error | null, out?: Uint8Array) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        try { ws.close(); } catch { /* noop */ }
        if (err) reject(err);
        else resolve(out!);
      };

      const timeout = setTimeout(
        () => finish(new Error(connected ? "Voice generation took too long (Timeout)." : "WebSocket handshake took too long (Timeout).")),
        SYNTH_TIMEOUT_MS,
      );

      ws.on('open', () => {
        connected = true;
        const timestamp = new Date().toString();
        const config = {
          context: {
            synthesis: {
              audio: {
                metadataoptions: {
                  sentenceBoundaryEnabled: "false",
                  wordBoundaryEnabled: "false",
                },
                outputFormat: OUTPUT_FORMAT,
              },
            },
          },
        };
        ws.send(
          `X-Timestamp:${timestamp}\r\n` +
            `Content-Type:application/json; charset=utf-8\r\n` +
            `Path:speech.config\r\n\r\n` +
            JSON.stringify(config),
        );
        const ssml =
          `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'>` +
          `<voice name='${voice}'>` +
          `<prosody pitch='+0Hz' rate='+0%' volume='+0%'>` +
          `${escapeXml(text)}` +
          `</prosody></voice></speak>`;
        ws.send(
          `X-RequestId:${requestId}\r\n` +
            `Content-Type:application/ssml+xml\r\n` +
            `X-Timestamp:${timestamp}\r\n` +
            `Path:ssml\r\n\r\n` +
            ssml,
        );
      });

      ws.on('message', (data: WebSocket.Data, isBinary: boolean) => {
        if (!isBinary) {
          const msg = data.toString('utf8');
          if (msg.includes("Path:turn.end")) {
            let total = 0;
            for (const c of chunks) total += c.length;
            const out = new Uint8Array(total);
            let off = 0;
            for (const c of chunks) { out.set(c, off); off += c.length; }
            if (out.length === 0) {
              finish(new Error("Empty audio from provider."));
            } else {
              finish(null, out);
            }
          }
        } else {
          // Binary frame: [2-byte BE header length][header text][audio bytes]
          const buf = new Uint8Array(data as Buffer);
          if (buf.length < 2) return;
          const headerLen = (buf[0] << 8) | buf[1];
          if (buf.length <= 2 + headerLen) return;
          chunks.push(buf.slice(2 + headerLen));
        }
      });

      ws.on('unexpected-response', (request, response) => {
        finish(new Error(`WebSocket handshake failed with HTTP status ${response.statusCode}`));
      });

      ws.on('error', (err: any) => {
        const msg = err.message || "Unknown error";
        finish(new Error(`WebSocket error: ${msg}`));
      });

      ws.on('close', (code, reason) => {
        if (chunks.length === 0 && !settled) {
          const reasonStr = reason ? reason.toString() : 'No reason provided';
          finish(new Error(`WebSocket closed unexpectedly (Code: ${code}, Reason: ${reasonStr}).`));
        }
      });
    });
  }
}
