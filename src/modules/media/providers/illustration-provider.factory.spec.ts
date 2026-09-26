import { ConfigService } from '@nestjs/config';
import { IllustrationProviderFactory } from './illustration-provider.factory.js';
import { GoogleImageProvider } from './google-image.provider.js';
import { CloudflareImageProvider } from './cloudflare-image.provider.js';
import { MockIllustrationProvider } from './mock-illustration.provider.js';

describe('IllustrationProviderFactory', () => {
  let mockConfigService: jest.Mocked<ConfigService>;
  let mockGoogleProvider: GoogleImageProvider;
  let mockCloudflareProvider: CloudflareImageProvider;
  let mockMockProvider: MockIllustrationProvider;
  let factory: IllustrationProviderFactory;

  beforeEach(() => {
    mockConfigService = {
      get: jest.fn(),
    } as any;
    mockGoogleProvider = {} as any;
    mockCloudflareProvider = {} as any;
    mockMockProvider = {} as any;
    factory = new IllustrationProviderFactory(
      mockConfigService,
      mockGoogleProvider,
      mockCloudflareProvider,
      mockMockProvider,
    );
  });

  it('should select Google provider when ILLUSTRATION_PROVIDER is google', () => {
    mockConfigService.get.mockImplementation((key: string) => {
      if (key === 'NODE_ENV') return 'development';
      if (key === 'ILLUSTRATION_PROVIDER') return 'google';
      return undefined;
    });

    const provider = factory.getProvider();
    expect(provider).toBe(mockGoogleProvider);
  });

  it('should select Cloudflare provider when ILLUSTRATION_PROVIDER is cloudflare', () => {
    mockConfigService.get.mockImplementation((key: string) => {
      if (key === 'NODE_ENV') return 'development';
      if (key === 'ILLUSTRATION_PROVIDER') return 'cloudflare';
      return undefined;
    });

    const provider = factory.getProvider();
    expect(provider).toBe(mockCloudflareProvider);
  });

  it('should allow production startup with Cloudflare when GOOGLE_API_KEY is absent', () => {
    mockConfigService.get.mockImplementation((key: string) => {
      if (key === 'NODE_ENV') return 'production';
      if (key === 'ILLUSTRATION_PROVIDER') return 'cloudflare';
      if (key === 'CLOUDFLARE_ACCOUNT_ID') return 'acc-id';
      if (key === 'CLOUDFLARE_API_TOKEN') return 'tok-val';
      if (key === 'GOOGLE_API_KEY') return undefined;
      return undefined;
    });

    const provider = factory.getProvider();
    expect(provider).toBe(mockCloudflareProvider);
  });

  it('should throw if Cloudflare provider is missing credentials in production', () => {
    mockConfigService.get.mockImplementation((key: string) => {
      if (key === 'NODE_ENV') return 'production';
      if (key === 'ILLUSTRATION_PROVIDER') return 'cloudflare';
      if (key === 'CLOUDFLARE_ACCOUNT_ID') return undefined;
      if (key === 'CLOUDFLARE_API_TOKEN') return undefined;
      return undefined;
    });

    expect(() => factory.getProvider()).toThrow(
      'CLOUDFLARE_ACCOUNT_ID or CLOUDFLARE_API_TOKEN is missing for cloudflare illustration provider in production.',
    );
  });

  it('should fall back to IMAGE_PROVIDER if ILLUSTRATION_PROVIDER is unset', () => {
    mockConfigService.get.mockImplementation((key: string) => {
      if (key === 'NODE_ENV') return 'development';
      if (key === 'IMAGE_PROVIDER') return 'cloudflare';
      return undefined;
    });

    const provider = factory.getProvider();
    expect(provider).toBe(mockCloudflareProvider);
  });

  it('should throw if mock provider is configured in production', () => {
    mockConfigService.get.mockImplementation((key: string) => {
      if (key === 'NODE_ENV') return 'production';
      if (key === 'ILLUSTRATION_PROVIDER') return 'mock';
      return undefined;
    });

    expect(() => factory.getProvider()).toThrow(
      'Mock illustration provider is strictly forbidden in production',
    );
  });

  it('should throw if google provider is missing GOOGLE_API_KEY in production', () => {
    mockConfigService.get.mockImplementation((key: string) => {
      if (key === 'NODE_ENV') return 'production';
      if (key === 'ILLUSTRATION_PROVIDER') return 'google';
      if (key === 'GOOGLE_API_KEY') return undefined;
      return undefined;
    });

    expect(() => factory.getProvider()).toThrow(
      'GOOGLE_API_KEY is missing for google illustration provider in production',
    );
  });

  it('should throw on invalid provider name', () => {
    mockConfigService.get.mockImplementation((key: string) => {
      if (key === 'NODE_ENV') return 'development';
      if (key === 'ILLUSTRATION_PROVIDER') return 'invalid-provider';
      return undefined;
    });

    expect(() => factory.getProvider()).toThrow(
      "Invalid illustration provider configuration: 'invalid-provider'",
    );
  });
});
