import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { IMediaProvider } from './media-provider.interface.js';
import { GoogleImageProvider } from './google-image.provider.js';
import { CloudflareImageProvider } from './cloudflare-image.provider.js';
import { MockIllustrationProvider } from './mock-illustration.provider.js';

/**
 * Factory that returns the appropriate illustration provider based on configuration.
 * Enforces production fail-fast rules preventing mock illustration usage in NODE_ENV=production.
 */
@Injectable()
export class IllustrationProviderFactory {
  constructor(
    private readonly configService: ConfigService,
    private readonly googleProvider: GoogleImageProvider,
    private readonly cloudflareProvider: CloudflareImageProvider,
    private readonly mockProvider: MockIllustrationProvider,
  ) {}

  getProvider(): IMediaProvider {
    const nodeEnv = this.configService.get<string>('NODE_ENV');
    const providerName =
      this.configService.get<string>('ILLUSTRATION_PROVIDER') ||
      this.configService.get<string>('IMAGE_PROVIDER') ||
      'google';

    if (nodeEnv === 'production') {
      if (providerName === 'mock') {
        throw new Error(
          'Mock illustration provider is strictly forbidden in production (NODE_ENV=production).',
        );
      }
      if (providerName === 'google') {
        const apiKey = this.configService.get<string>('GOOGLE_API_KEY');
        if (!apiKey) {
          throw new Error(
            'GOOGLE_API_KEY is missing for google illustration provider in production.',
          );
        }
      }
      if (providerName === 'cloudflare') {
        const accountId = this.configService.get<string>('CLOUDFLARE_ACCOUNT_ID');
        const apiToken = this.configService.get<string>('CLOUDFLARE_API_TOKEN');
        if (!accountId || !apiToken) {
          throw new Error(
            'CLOUDFLARE_ACCOUNT_ID or CLOUDFLARE_API_TOKEN is missing for cloudflare illustration provider in production.',
          );
        }
      }
    }

    if (
      providerName !== 'google' &&
      providerName !== 'cloudflare' &&
      providerName !== 'mock'
    ) {
      throw new Error(
        `Invalid illustration provider configuration: '${providerName}'. Allowed values: google, cloudflare, mock.`,
      );
    }

    switch (providerName) {
      case 'google':
        return this.googleProvider;
      case 'cloudflare':
        return this.cloudflareProvider;
      case 'mock':
        return this.mockProvider;
    }
  }
}
