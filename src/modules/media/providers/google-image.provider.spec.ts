import { ConfigService } from '@nestjs/config';
import { GoogleImageProvider } from './google-image.provider.js';

describe('GoogleImageProvider', () => {
  let provider: GoogleImageProvider;
  let mockConfigService: jest.Mocked<ConfigService>;
  let globalFetchSpy: jest.SpyInstance;

  beforeEach(() => {
    mockConfigService = {
      get: jest.fn((key: string) => {
        if (key === 'NODE_ENV') return 'development';
        if (key === 'GOOGLE_API_KEY') return 'test-google-api-key';
        if (key === 'GOOGLE_IMAGE_MODEL') return 'gemini-3.1-flash-image';
        return undefined;
      }),
    } as any;

    provider = new GoogleImageProvider(mockConfigService);
    globalFetchSpy = jest.spyOn(global, 'fetch');
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('should initialize with configurable GOOGLE_IMAGE_MODEL', () => {
    expect(provider.name).toBe('google');
  });

  it('should use x-goog-api-key header and not put API key in the URL', async () => {
    const fakeBase64 = Buffer.from('fake-image-bytes').toString('base64');
    globalFetchSpy.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [{ inlineData: { mimeType: 'image/png', data: fakeBase64 } }],
            },
          },
        ],
      }),
    } as Response);

    await provider.generateIllustration({ text: 'A dragon in the sky' }, { storyId: 's1', pageNumber: 1 });

    expect(globalFetchSpy).toHaveBeenCalledTimes(1);
    const [url, options] = globalFetchSpy.mock.calls[0];
    expect(url).toBe('https://generativelanguage.googleapis.com/v1/models/gemini-3.1-flash-image:generateContent');
    expect(url).not.toContain('key=');
    expect(options.headers['x-goog-api-key']).toBe('test-google-api-key');
  });

  it('should parse successful inlineData image response', async () => {
    const fakeBase64 = Buffer.from('test-image').toString('base64');
    globalFetchSpy.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [{ inlineData: { mimeType: 'image/jpeg', data: fakeBase64 } }],
            },
          },
        ],
      }),
    } as Response);

    const result = await provider.generateIllustration('A magical forest', { storyId: 's1', pageNumber: 1 });

    expect(result.provider).toBe('google');
    expect(result.imageBase64).toBe(fakeBase64);
    expect(result.mimeType).toBe('image/jpeg');
  });

  it('should parse multiple parts where text comes before image', async () => {
    const fakeBase64 = Buffer.from('image-after-text').toString('base64');
    globalFetchSpy.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                { text: 'Here is your generated image:' },
                { inline_data: { mime_type: 'image/png', data: fakeBase64 } },
              ],
            },
          },
        ],
      }),
    } as Response);

    const result = await provider.generateIllustration('A cozy house', { storyId: 's1', pageNumber: 2 });

    expect(result.imageBase64).toBe(fakeBase64);
    expect(result.mimeType).toBe('image/png');
  });

  it('should throw if no image part exists in response (never fallback to placeholder)', async () => {
    globalFetchSpy.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [{ text: 'Sorry, I cannot generate an image for this prompt.' }],
            },
          },
        ],
      }),
    } as Response);

    await expect(
      provider.generateIllustration('Invalid prompt', { storyId: 's1', pageNumber: 1 }),
    ).rejects.toThrow('GoogleImageProvider error: No inline image data returned in Google API response');
  });

  it('should throw on Google 4xx error without endless retries', async () => {
    globalFetchSpy.mockResolvedValueOnce({
      ok: false,
      status: 400,
      text: async () => 'Invalid argument: prompt violates policy',
    } as Response);

    await expect(
      provider.generateIllustration('Bad prompt', { storyId: 's1', pageNumber: 1 }),
    ).rejects.toThrow('Google API error 400');

    expect(globalFetchSpy).toHaveBeenCalledTimes(1);
  });

  it('should retry on Google 5xx error up to max attempts', async () => {
    globalFetchSpy.mockResolvedValue({
      ok: false,
      status: 503,
      text: async () => 'Service Unavailable',
    } as Response);

    await expect(
      provider.generateIllustration('Test prompt', { storyId: 's1', pageNumber: 1 }),
    ).rejects.toThrow('Google API error 503');

    expect(globalFetchSpy).toHaveBeenCalledTimes(3);
  });

  it('should throw on timeout', async () => {
    const timeoutErr = new Error('The operation was aborted');
    timeoutErr.name = 'TimeoutError';
    globalFetchSpy.mockRejectedValue(timeoutErr);

    await expect(
      provider.generateIllustration('Test prompt', { storyId: 's1', pageNumber: 1 }),
    ).rejects.toThrow();
  });

  it('should throw during generation if GOOGLE_API_KEY is missing in production', async () => {
    const prodConfig = {
      get: jest.fn((key: string) => {
        if (key === 'NODE_ENV') return 'production';
        if (key === 'GOOGLE_API_KEY') return undefined;
        return undefined;
      }),
    } as any;

    const prodProvider = new GoogleImageProvider(prodConfig);
    await expect(
      prodProvider.generateIllustration('Test prompt', { storyId: 's1', pageNumber: 1 }),
    ).rejects.toThrow('GOOGLE_API_KEY is missing for google illustration provider in production');
  });
});
