import { Test, TestingModule } from '@nestjs/testing';
import { IllustrationService } from './illustration.service.js';
import { SceneExtractorService } from './scene-extractor.service.js';
import { IllustrationPromptBuilder } from './illustration-prompt.builder.js';
import { MockIllustrationProvider } from '../providers/mock-illustration.provider.js';
import { GoogleImageProvider } from '../providers/google-image.provider.js';
import { CloudflareImageProvider } from '../providers/cloudflare-image.provider.js';
import { MediaConfigService } from '../media.config.js';
import { CharacterBibleService } from '../character/character.service.js';
import { SupabaseService } from '../../../supabase/supabase.service.js';
import { IllustrationProviderFactory } from '../providers/illustration-provider.factory.js';

describe('IllustrationService', () => {
  let service: IllustrationService;
  let supabaseService: SupabaseService;
  let module: TestingModule;

  const mockSupabaseClient = {
    from: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    eq: jest.fn().mockReturnThis(),
    or: jest.fn().mockReturnThis(),
    single: jest.fn().mockReturnThis(),
    maybeSingle: jest.fn().mockReturnThis(),
    update: jest.fn().mockReturnThis(),
  };

  beforeEach(async () => {
    module = await Test.createTestingModule({
      providers: [
        IllustrationService,
        SceneExtractorService,
        IllustrationPromptBuilder,
        MockIllustrationProvider,
        {
          provide: GoogleImageProvider,
          useValue: { generateIllustration: jest.fn() },
        },
        {
          provide: CloudflareImageProvider,
          useValue: { generateIllustration: jest.fn() },
        },
        {
          provide: MediaConfigService,
          useValue: {
            getImageProvider: jest.fn().mockReturnValue('mock'),
            getIllustrationsBucket: jest.fn().mockReturnValue('story-images'),
            getIllustrationUploadSecret: jest.fn().mockReturnValue('test-illustration-secret-1234567890abcdef'),
            getIllustrationUploadUrl: jest.fn().mockReturnValue('https://obafpnloxexvyiodpsxz.supabase.co/functions/v1/vps-upload-illustration'),
          },
        },
        {
          provide: SupabaseService,
          useValue: {
            getAdminClient: jest.fn().mockReturnValue(mockSupabaseClient),
            getUserClient: jest.fn().mockReturnValue(mockSupabaseClient),
          },
        },
        {
          provide: CharacterBibleService,
          useValue: {
            getCharacters: jest.fn().mockResolvedValue([]),
            extractAndSeedCharacters: jest.fn().mockResolvedValue([]),
          },
        },
        {
          provide: IllustrationProviderFactory,
          useFactory: (
            config: MediaConfigService,
            google: GoogleImageProvider,
            cloudflare: CloudflareImageProvider,
            mock: MockIllustrationProvider,
          ) => {
            return {
              getProvider: () => {
                const providerName = config.getImageProvider();
                if (providerName === 'google') return google;
                if (providerName === 'cloudflare') return cloudflare;
                return mock;
              },
            };
          },
          inject: [MediaConfigService, GoogleImageProvider, CloudflareImageProvider, MockIllustrationProvider],
        },
      ],
    }).compile();

    service = module.get<IllustrationService>(IllustrationService);
    supabaseService = module.get<SupabaseService>(SupabaseService);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  it('should generate an illustration with mock provider (URL returning provider)', async () => {
    mockSupabaseClient.maybeSingle.mockResolvedValueOnce({
      data: { pages: ['page 1 text'] },
      error: null,
    });

    const url = await service.generateIllustrations('story-1', 'media-1', {});

    expect(url).toContain('https://mock-storage.najmah.com/illustrations/');
    expect(mockSupabaseClient.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'COMPLETED' }),
    );
    expect(supabaseService.getAdminClient).not.toHaveBeenCalled();
  });

  it('should decode Cloudflare JPEG Base64 and upload via Lovable Upload Bridge (vps-upload-illustration)', async () => {
    const mockMediaConfig = module.get<MediaConfigService>(MediaConfigService);
    (mockMediaConfig.getImageProvider as jest.Mock).mockReturnValue('cloudflare');
    const mockCloudflareProvider = module.get<CloudflareImageProvider>(CloudflareImageProvider);

    const jpegBuffer = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
    const base64Data = jpegBuffer.toString('base64');
    const canonicalUrl =
      'https://obafpnloxexvyiodpsxz.supabase.co/storage/v1/object/public/story-images/stories/story-cf-1/illustrations/page-1.jpg';

    (mockCloudflareProvider.generateIllustration as jest.Mock).mockResolvedValue({
      provider: 'cloudflare',
      imageBase64: base64Data,
      mimeType: 'image/jpeg',
      metadata: {},
    });

    mockSupabaseClient.maybeSingle.mockResolvedValueOnce({
      data: { pages: ['page 1 text'] },
      error: null,
    });

    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: jest.fn().mockResolvedValue(
        JSON.stringify({
          ok: true,
          bucket: 'story-images',
          path: 'stories/story-cf-1/illustrations/page-1.jpg',
          imageUrl: canonicalUrl,
          contentType: 'image/jpeg',
        }),
      ),
    } as any);

    const url = await service.generateIllustrations('story-cf-1', 'media-1', {});

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://obafpnloxexvyiodpsxz.supabase.co/functions/v1/vps-upload-illustration',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          'X-Najmah-Worker-Secret': 'test-illustration-secret-1234567890abcdef',
          'X-Story-Id': 'story-cf-1',
          'X-Page-Number': '1',
          'Content-Type': 'image/jpeg',
        }),
        body: expect.any(Buffer),
      }),
    );

    const uploadedBuffer = (fetchSpy.mock.calls[0][1] as any).body as Buffer;
    expect(Buffer.compare(uploadedBuffer, jpegBuffer)).toBe(0);

    expect(url).toBe(canonicalUrl);
    expect(mockSupabaseClient.update).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'COMPLETED',
        provider: 'cloudflare',
      }),
    );
    // Crucial requirement 3 check: getAdminClient() is NEVER called!
    expect(supabaseService.getAdminClient).not.toHaveBeenCalled();
  });

  it('should decode Google Base64, upload through illustration bridge, and return persistent image URL', async () => {
    const mockMediaConfig = module.get<MediaConfigService>(MediaConfigService);
    (mockMediaConfig.getImageProvider as jest.Mock).mockReturnValue('google');
    const mockGoogleProvider = module.get<GoogleImageProvider>(GoogleImageProvider);

    const testImageBytes = Buffer.from('test-png-data');
    const base64Data = testImageBytes.toString('base64');
    const imageUrl =
      'https://obafpnloxexvyiodpsxz.supabase.co/storage/v1/object/public/story-images/stories/story-123/illustrations/page-1.png';

    (mockGoogleProvider.generateIllustration as jest.Mock).mockResolvedValue({
      provider: 'google',
      imageBase64: base64Data,
      mimeType: 'image/png',
      metadata: {},
    });

    mockSupabaseClient.maybeSingle.mockResolvedValueOnce({
      data: { pages: ['page 1 text'] },
      error: null,
    });

    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: jest.fn().mockResolvedValue(
        JSON.stringify({
          ok: true,
          bucket: 'story-images',
          path: 'stories/story-123/illustrations/page-1.png',
          imageUrl,
          contentType: 'image/png',
        }),
      ),
    } as any);

    const url = await service.generateIllustrations('story-123', 'media-1', {});

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://obafpnloxexvyiodpsxz.supabase.co/functions/v1/vps-upload-illustration',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          'X-Najmah-Worker-Secret':
            'test-illustration-secret-1234567890abcdef',
          'X-Story-Id': 'story-123',
          'X-Page-Number': '1',
          'Content-Type': 'image/png',
        }),
        body: expect.any(Buffer),
      }),
    );

    const uploadedBuffer = (fetchSpy.mock.calls[0][1] as any).body as Buffer;
    expect(uploadedBuffer.toString()).toBe('test-png-data');

    expect(url).toBe(imageUrl);
    expect(mockSupabaseClient.update).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'COMPLETED',
        provider: 'google',
      }),
    );
    expect(supabaseService.getAdminClient).not.toHaveBeenCalled();
  });

  it('should mark page as FAILED if illustration bridge upload fails', async () => {
    const mockMediaConfig = module.get<MediaConfigService>(MediaConfigService);
    (mockMediaConfig.getImageProvider as jest.Mock).mockReturnValue('cloudflare');
    const mockCloudflareProvider = module.get<CloudflareImageProvider>(CloudflareImageProvider);

    (mockCloudflareProvider.generateIllustration as jest.Mock).mockResolvedValue({
      provider: 'cloudflare',
      imageBase64: Buffer.from('data').toString('base64'),
      mimeType: 'image/jpeg',
      metadata: {},
    });

    mockSupabaseClient.maybeSingle.mockResolvedValueOnce({
      data: { pages: ['page 1 text'] },
      error: null,
    });

    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce({
      ok: false,
      status: 500,
      text: jest.fn().mockResolvedValue(
        JSON.stringify({ error: 'STORAGE_UPLOAD_FAILED' }),
      ),
    } as any);

    const url = await service.generateIllustrations('story-1', 'media-1', {});

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(url).toBe('');
    expect(mockSupabaseClient.update).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'FAILED',
      }),
    );
  });

  it('should handle provider generation errors and mark media as FAILED', async () => {
    const mockMediaConfig = module.get<MediaConfigService>(MediaConfigService);
    (mockMediaConfig.getImageProvider as jest.Mock).mockReturnValue('cloudflare');
    const mockCloudflareProvider = module.get<CloudflareImageProvider>(CloudflareImageProvider);
    (mockCloudflareProvider.generateIllustration as jest.Mock).mockRejectedValue(
      new Error('Cloudflare API Error 401: Unauthorized'),
    );

    mockSupabaseClient.maybeSingle.mockResolvedValueOnce({
      data: { pages: ['page 1 text'] },
      error: null,
    });

    const url = await service.generateIllustrations('story-1', 'media-1', {});

    expect(url).toBe('');
    expect(mockSupabaseClient.update).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'FAILED',
      }),
    );
  });

  it('should preserve retryFailedOnly behavior', async () => {
    mockSupabaseClient.maybeSingle.mockResolvedValueOnce({
      data: { pages: ['page 1 text', 'page 2 text'] },
      error: null,
    });

    const existingPages = [
      { pageNumber: 1, imageUrl: 'https://img.com/p1.png', status: 'COMPLETED' },
      { pageNumber: 2, imageUrl: null, status: 'FAILED' },
    ];

    await service.generateIllustrations('story-1', 'media-1', {
      retryFailedOnly: true,
      pages: existingPages,
    });

    expect(mockSupabaseClient.update).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({
          completedPages: expect.any(Number),
        }),
      }),
    );
  });

  it('should preserve regeneratePage behavior', async () => {
    mockSupabaseClient.maybeSingle.mockResolvedValueOnce({
      data: { pages: ['page 1 text', 'page 2 text'] },
      error: null,
    });

    const existingPages = [
      { pageNumber: 1, imageUrl: 'https://img.com/p1.png', status: 'COMPLETED' },
      { pageNumber: 2, imageUrl: 'https://img.com/p2.png', status: 'COMPLETED' },
    ];

    await service.generateIllustrations('story-1', 'media-1', {
      regeneratePage: 2,
      pages: existingPages,
    });

    expect(mockSupabaseClient.update).toHaveBeenCalled();
  });
});
