import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/**
 * MediaConfigService provides configuration values for the Media Engine.
 * It abstracts access to environment variables or NestJS ConfigService so that
 * other media components (providers, services, etc.) can retrieve settings
 * without directly depending on process.env. This aids testability and keeps
 * configuration logic in a single place.
 *
 * Expected environment variables (defined in .env or CI settings):
 *   - IMAGE_PROVIDER: Identifier of the media provider to use (e.g., 'google', 'mock').
 *   - GOOGLE_API_KEY: API key for Google Image Generation (required when IMAGE_PROVIDER is 'google').
 */
@Injectable()
export class MediaConfigService {
  constructor(private readonly configService: ConfigService) {}

  /**
   * Returns the selected image provider name.
   * Defaults to 'google' if not configured. ILLUSTRATION_PROVIDER is canonical.
   */
  getImageProvider(): string {
    return (
      this.configService.get<string>('ILLUSTRATION_PROVIDER') ??
      this.configService.get<string>('IMAGE_PROVIDER') ??
      'google'
    );
  }

  /**
   * Retrieves the Google API key for image generation.
   * Returns undefined if not set; callers should handle the missing key.
   */
  getGoogleApiKey(): string | undefined {
    return this.configService.get<string>('GOOGLE_API_KEY');
  }

  getIllustrationsBucket(): string {
    return (
      this.configService.get<string>('ILLUSTRATIONS_BUCKET') ?? 'story-images'
    );
  }

  getIllustrationUploadUrl(): string {
    const supabaseUrl = this.configService.getOrThrow<string>('SUPABASE_URL').replace(/\/$/, '');
    return `${supabaseUrl}/functions/v1/vps-upload-illustration`;
  }

  getIllustrationUploadSecret(): string | undefined {
    return this.configService.get<string>('VPS_ILLUSTRATION_UPLOAD_SECRET');
  }

  getAudioBucket(): string {
    return this.configService.get<string>('AUDIO_BUCKET') ?? 'story-audio';
  }

  getAvatarsBucket(): string {
    return this.configService.get<string>('AVATARS_BUCKET') ?? 'avatars';
  }

  getCoversBucket(): string {
    return this.configService.get<string>('COVERS_BUCKET') ?? 'covers';
  }

  getExportsBucket(): string {
    return this.configService.get<string>('EXPORTS_BUCKET') ?? 'story-exports';
  }
}
