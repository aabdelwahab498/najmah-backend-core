import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { IMediaProvider, IllustrationResult } from './media-provider.interface.js';
import { CircuitBreaker } from '../../../common/resilience/circuit-breaker.js';
import {
  classifyProviderError,
  sanitizeSecrets,
} from '../../../common/resilience/provider-error.classifier.js';

@Injectable()
export class CloudflareImageProvider implements IMediaProvider {
  private readonly logger = new Logger(CloudflareImageProvider.name);
  private readonly timeoutMs = 30000;
  private readonly circuitBreaker = new CircuitBreaker('cloudflare-illustration', {
    failureThreshold: 3,
    resetTimeoutMs: 30000,
  });

  constructor(private readonly configService: ConfigService) {}

  get name(): string {
    return 'cloudflare';
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async generate(
    storyId: string,
    metadata?: Record<string, any>,
  ): Promise<string> {
    throw new Error('CloudflareImageProvider.generate() is unsupported; use generateIllustration()');
  }

  async generateIllustration(
    prompt: any,
    metadata?: Record<string, any>,
  ): Promise<IllustrationResult> {
    return this.circuitBreaker.execute(() =>
      this.executeSingleAttempt(prompt, metadata),
    );
  }

  private async executeSingleAttempt(
    prompt: any,
    metadata?: Record<string, any>,
  ): Promise<IllustrationResult> {
    const pageNumber = metadata?.pageNumber ?? 'N/A';
    const storyId = metadata?.storyId ?? 'N/A';

    try {
      const result = await this.callCloudflareAiApi(prompt, metadata);
      this.logger.log(
        `[ILLUSTRATION_PROVIDER_SUCCESS] Story: ${storyId}, Page: ${pageNumber}, Provider: ${this.name}`,
      );
      return result;
    } catch (error: any) {
      const classified = classifyProviderError(error);
      const sanitizedMsg = sanitizeSecrets(classified.message);

      this.logger.error(
        `[ILLUSTRATION_PROVIDER_FAILED] Story: ${storyId}, Page: ${pageNumber}, Provider: ${this.name}, Category: ${classified.category}, Status: ${classified.statusCode || 'N/A'}: ${sanitizedMsg}`,
      );
      throw error;
    }
  }

  private async callCloudflareAiApi(
    prompt: any,
    metadata?: Record<string, any>,
  ): Promise<IllustrationResult> {
    const pageNumber = metadata?.pageNumber ?? 'N/A';
    const storyId = metadata?.storyId ?? 'N/A';

    const nodeEnv = this.configService.get<string>('NODE_ENV');
    const accountId = this.configService.get<string>('CLOUDFLARE_ACCOUNT_ID');
    const apiToken = this.configService.get<string>('CLOUDFLARE_API_TOKEN');

    if (nodeEnv === 'production' && (!accountId || !apiToken)) {
      throw new Error(
        'CloudflareImageProvider error: CLOUDFLARE_ACCOUNT_ID or CLOUDFLARE_API_TOKEN is missing in production.',
      );
    }

    if (!accountId || !apiToken) {
      throw new Error(
        'CloudflareImageProvider error: Missing Cloudflare credentials (CLOUDFLARE_ACCOUNT_ID or CLOUDFLARE_API_TOKEN).',
      );
    }

    const model =
      this.configService.get<string>('CLOUDFLARE_IMAGE_MODEL') ||
      '@cf/black-forest-labs/flux-1-schnell';

    const rawEndpoint = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`;

    const promptText = this.buildPromptText(prompt);
    // Cloudflare Workers AI FLUX.1 Schnell schema requires prompt (max 2048 chars) and steps (max 8)
    const clampedPrompt = promptText.length > 2000 ? promptText.slice(0, 2000) : promptText;
    const body = {
      prompt: clampedPrompt,
      steps: 4,
    };

    try {
      const response = await fetch(rawEndpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiToken}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      if (!response.ok) {
        const errText = await response.text();
        const sanitizedErr = sanitizeSecrets(errText);
        const err: any = new Error(
          `Cloudflare API error ${response.status}: ${sanitizedErr}`,
        );
        err.status = response.status;
        err.statusCode = response.status;
        throw err;
      }

      const contentType = response.headers.get('content-type') || '';

      let imageBase64: string;
      let mimeType: string = 'image/jpeg';

      if (contentType.includes('application/json')) {
        const json = await response.json();

        if (json.success === false && Array.isArray(json.errors) && json.errors.length > 0) {
          const firstErr = json.errors[0]?.message || JSON.stringify(json.errors[0]);
          throw new Error(`Cloudflare Workers AI returned failure: ${firstErr}`);
        }

        const rawImage = json.result?.image || json.image || json.result;

        if (typeof rawImage === 'string' && rawImage.trim().length > 0) {
          imageBase64 = rawImage.trim();
        } else {
          throw new Error(
            'CloudflareImageProvider error: No valid image field returned in Cloudflare response JSON.',
          );
        }
      } else {
        const arrayBuffer = await response.arrayBuffer();
        const buffer = Buffer.from(arrayBuffer);
        imageBase64 = buffer.toString('base64');
      }

      const decodedBuffer = Buffer.from(imageBase64, 'base64');
      if (decodedBuffer.length === 0) {
        throw new Error('CloudflareImageProvider error: Decoded image buffer is empty (0 bytes).');
      }

      if (decodedBuffer.length > 10_000_000) {
        throw new Error('CloudflareImageProvider error: Generated image exceeds maximum size limit (10MB).');
      }

      mimeType = this.detectMimeType(decodedBuffer);
      const dimensions = this.detectDimensions(decodedBuffer, mimeType);

      this.logger.log(
        `[CLOUDFLARE_DIMENSIONS] Story: ${storyId}, Page: ${pageNumber}, Model: ${model}, Resolution: ${dimensions.width}x${dimensions.height}, MIME: ${mimeType}`,
      );

      return {
        provider: this.name,
        metadata: { ...metadata, prompt, model, dimensions },
        imageBase64,
        mimeType,
      };
    } catch (error: any) {
      const classified = classifyProviderError(error);
      const sanitizedMsg = sanitizeSecrets(classified.message);
      this.logger.error(
        `CloudflareImageProvider request failed [Category: ${classified.category}, Status: ${classified.statusCode || 'N/A'}]: ${sanitizedMsg}`,
      );
      throw error;
    }
  }

  private buildPromptText(prompt: any): string {
    if (typeof prompt === 'string') return prompt;
    if (prompt && typeof prompt.text === 'string') return prompt.text;
    if (prompt && typeof prompt === 'object') {
      const parts: string[] = [];
      if (prompt.action) parts.push(`Scene: ${prompt.action}`);
      if (prompt.characters) parts.push(`Characters: ${prompt.characters}`);
      if (prompt.environment) parts.push(`Setting: ${prompt.environment}`);
      if (prompt.style) parts.push(`Style: ${prompt.style}`);
      if (prompt.lighting) parts.push(`Lighting: ${prompt.lighting}`);
      if (prompt.emotion) parts.push(`Mood: ${prompt.emotion}`);
      if (prompt.camera) parts.push(`Composition: ${prompt.camera}`);
      if (parts.length > 0) return parts.join('. ') + '.';
    }
    return JSON.stringify(prompt);
  }

  private detectDimensions(
    buffer: Buffer,
    mimeType: string,
  ): { width: number; height: number } {
    try {
      if (mimeType === 'image/png' && buffer.length >= 24) {
        const width = buffer.readUInt32BE(16);
        const height = buffer.readUInt32BE(20);
        if (width > 0 && height > 0) return { width, height };
      }

      if (mimeType === 'image/jpeg' && buffer.length >= 4) {
        let offset = 2;
        while (offset < buffer.length - 8) {
          if (buffer[offset] !== 0xff) {
            offset++;
            continue;
          }
          const marker = buffer[offset + 1];
          // SOF0 (0xC0), SOF1 (0xC1), SOF2 (0xC2)
          if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
            const height = buffer.readUInt16BE(offset + 5);
            const width = buffer.readUInt16BE(offset + 7);
            if (width > 0 && height > 0) return { width, height };
          }
          const segmentLength = buffer.readUInt16BE(offset + 2);
          offset += 2 + segmentLength;
        }
      }
    } catch {
      // Fallback to model canonical resolution
    }
    return { width: 1024, height: 1024 };
  }

  private detectMimeType(buffer: Buffer): string {
    if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
      return 'image/jpeg';
    }
    if (
      buffer.length >= 8 &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47
    ) {
      return 'image/png';
    }
    if (
      buffer.length >= 12 &&
      buffer.toString('ascii', 0, 4) === 'RIFF' &&
      buffer.toString('ascii', 8, 12) === 'WEBP'
    ) {
      return 'image/webp';
    }
    throw new Error('CloudflareImageProvider error: Unsupported or invalid image format.');
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async status(
    trackingId: string,
  ): Promise<'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED'> {
    return 'COMPLETED';
  }

  // eslint-disable-next-line @typescript-eslint/require-await, @typescript-eslint/no-unused-vars
  async cancel(trackingId: string): Promise<boolean> {
    return true;
  }
}
