import { ConfigService } from '@nestjs/config';
import { CloudflareImageProvider } from './cloudflare-image.provider.js';

describe('CloudflareImageProvider', () => {
  let provider: CloudflareImageProvider;
  let mockConfigService: jest.Mocked<ConfigService>;
  let globalFetchSpy: jest.SpyInstance;

  beforeEach(() => {
    mockConfigService = {
      get: jest.fn((key: string) => {
        if (key === 'NODE_ENV') return 'development';
        if (key === 'CLOUDFLARE_ACCOUNT_ID') return 'test-account-id';
        if (key === 'CLOUDFLARE_API_TOKEN') return 'test-api-token';
        if (key === 'CLOUDFLARE_IMAGE_MODEL') return '@cf/black-forest-labs/flux-1-schnell';
        return undefined;
      }),
    } as any;

    provider = new CloudflareImageProvider(mockConfigService);
    globalFetchSpy = jest.spyOn(global, 'fetch');
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('should identify provider as cloudflare', () => {
    expect(provider.name).toBe('cloudflare');
  });

  it('should successfully generate JPEG image from Cloudflare Workers AI API', async () => {
    // Magic bytes for JPEG: 0xFF 0xD8 0xFF
    const jpegBuffer = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
    const fakeBase64 = jpegBuffer.toString('base64');

    globalFetchSpy.mockResolvedValueOnce({
      ok: true,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => ({
        success: true,
        result: { image: fakeBase64 },
        errors: [],
      }),
    } as Response);

    const result = await provider.generateIllustration('A happy dragon', { storyId: 's1', pageNumber: 1 });

    expect(result.provider).toBe('cloudflare');
    expect(result.imageBase64).toBe(fakeBase64);
    expect(result.mimeType).toBe('image/jpeg');
    expect(globalFetchSpy).toHaveBeenCalledTimes(1);

    const [url, options] = globalFetchSpy.mock.calls[0];
    expect(url).toContain('https://api.cloudflare.com/client/v4/accounts/test-account-id/ai/run/@cf/black-forest-labs/flux-1-schnell');
    expect(options.headers['Authorization']).toBe('Bearer test-api-token');
    expect(JSON.parse(options.body).steps).toBe(4);
  });

  it('should correctly detect PNG mimeType from magic bytes', async () => {
    // Magic bytes for PNG: 0x89 0x50 0x4E 0x47
    const pngBuffer = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const fakeBase64 = pngBuffer.toString('base64');

    globalFetchSpy.mockResolvedValueOnce({
      ok: true,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => ({
        success: true,
        result: { image: fakeBase64 },
      }),
    } as Response);

    const result = await provider.generateIllustration('A forest scene', { storyId: 's1', pageNumber: 1 });

    expect(result.mimeType).toBe('image/png');
  });

  it('should throw when missing Cloudflare credentials', async () => {
    const emptyConfig = {
      get: jest.fn(() => undefined),
    } as any;
    const unconfiguredProvider = new CloudflareImageProvider(emptyConfig);

    await expect(
      unconfiguredProvider.generateIllustration('Test prompt', { storyId: 's1', pageNumber: 1 }),
    ).rejects.toThrow('Missing Cloudflare credentials');
  });

  it('should throw on Cloudflare HTTP 401 Unauthorized', async () => {
    globalFetchSpy.mockResolvedValueOnce({
      ok: false,
      status: 401,
      text: async () => 'Authentication error: Invalid API token',
    } as Response);

    await expect(
      provider.generateIllustration('Test prompt', { storyId: 's1', pageNumber: 1 }),
    ).rejects.toThrow('Cloudflare API error 401');
  });

  it('should throw on Cloudflare HTTP 429 Rate Limit Exceeded', async () => {
    globalFetchSpy.mockResolvedValueOnce({
      ok: false,
      status: 429,
      text: async () => 'Rate limit exceeded',
    } as Response);

    await expect(
      provider.generateIllustration('Test prompt', { storyId: 's1', pageNumber: 1 }),
    ).rejects.toThrow('Cloudflare API error 429');
  });

  it('should throw on malformed JSON response with missing image field', async () => {
    globalFetchSpy.mockResolvedValueOnce({
      ok: true,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => ({
        success: true,
        result: {},
      }),
    } as Response);

    await expect(
      provider.generateIllustration('Test prompt', { storyId: 's1', pageNumber: 1 }),
    ).rejects.toThrow('No valid image field returned in Cloudflare response JSON');
  });

  it('should throw on empty decoded image buffer (0 bytes)', async () => {
    globalFetchSpy.mockResolvedValueOnce({
      ok: true,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => ({
        success: true,
        result: { image: '' },
      }),
    } as Response);

    await expect(
      provider.generateIllustration('Test prompt', { storyId: 's1', pageNumber: 1 }),
    ).rejects.toThrow('No valid image field returned in Cloudflare response JSON');
  });

  it('should reject generated images larger than 10000000 bytes', async () => {
    const oversized = Buffer.alloc(10_000_001);
    oversized.set([0xff, 0xd8, 0xff], 0);

    globalFetchSpy.mockResolvedValueOnce({
      ok: true,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => ({
        success: true,
        result: { image: oversized.toString('base64') },
      }),
    } as Response);

    await expect(
      provider.generateIllustration('Large image test'),
    ).rejects.toThrow('maximum size limit (10MB)');
  });

  it('should reject unknown image signatures', async () => {
    globalFetchSpy.mockResolvedValueOnce({
      ok: true,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => ({
        success: true,
        result: {
          image: Buffer.from('not-a-valid-image').toString('base64'),
        },
      }),
    } as Response);

    await expect(
      provider.generateIllustration('Invalid image test'),
    ).rejects.toThrow('Unsupported or invalid image format');
  });

  it('should not return a fake URL from the legacy generate method', async () => {
    await expect(
      provider.generate('test-story'),
    ).rejects.toThrow('unsupported');
  });
});
