import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { CharacterExtractor } from '../character/character.extractor.js';
import { SceneExtractorService } from '../illustration/scene-extractor.service.js';
import { IllustrationPromptBuilder } from '../illustration/illustration-prompt.builder.js';
import { CloudflareImageProvider } from './cloudflare-image.provider.js';
import { PdfExportService } from '../../pdf/pdf.service.js';
import { IllustratedStoryExportService } from '../export/illustrated-story-export.service.js';
import { CreditsService } from '../../credits/credits.service.js';
import { UsageService } from '../../usage/usage.service.js';
import { SubscriptionsService } from '../../subscriptions/subscriptions.service.js';
import { MetricsService } from '../../metrics/metrics.service.js';
import { MediaService } from '../media.service.js';
import { SupabaseService } from '../../../supabase/supabase.service.js';
import { BadRequestException } from '@nestjs/common';
import { PDFDocument } from 'pdf-lib';

describe('Cloudflare Pipeline End-to-End Integration (English Story, Quality & Credit Safety)', () => {
  let characterExtractor: CharacterExtractor;
  let sceneExtractor: SceneExtractorService;
  let promptBuilder: IllustrationPromptBuilder;
  let cloudflareProvider: CloudflareImageProvider;
  let pdfService: PdfExportService;
  let exportService: IllustratedStoryExportService;
  let mockCreditsService: any;
  let mockSubscriptionsService: any;
  let mockSupabaseService: any;
  let mockSupabaseClient: any;
  let globalFetchSpy: jest.SpyInstance;

  let currentStoryRow: any;
  let currentMediaRows: any[];
  let currentPdfRow: any;

  // 1024x1024 dummy JPEG header for Cloudflare simulation
  // JPEG SOF0 marker: 0xFF 0xC0, length=17, precision=8, height=1024 (0x0400), width=1024 (0x0400)
  const jpeg1024Buffer = Buffer.from([
    0xff, 0xd8, // SOI
    0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x60, 0x00, 0x60, 0x00, 0x00, // APP0
    0xff, 0xc0, 0x00, 0x11, 0x08, 0x04, 0x00, 0x04, 0x00, 0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, // SOF0: 1024x1024
    0xff, 0xd9, // EOI
  ]);
  const jpeg1024Base64 = jpeg1024Buffer.toString('base64');

  const englishStoryPages = [
    {
      pageNumber: 1,
      text: 'Milo the rabbit hopped across the sunlit blooming meadow. His soft brown fur caught the morning light as he adjusted his little blue vest.',
    },
    {
      pageNumber: 2,
      text: 'Deep inside the lush magical forest, Milo met Luna the owl perched on an ancient branch. Luna with bright amber eyes showed him a glowing golden map.',
    },
    {
      pageNumber: 3,
      text: 'Together, Milo and Luna reached the grand storybook castle. They rejoiced with happy smiles as they found the hidden treasure.',
    },
  ];

  const createQueryChain = (data: any) => {
    const chain: any = {
      select: jest.fn(() => chain),
      eq: jest.fn(() => chain),
      maybeSingle: jest.fn(async () => ({ data, error: null })),
      single: jest.fn(async () => ({ data, error: null })),
      update: jest.fn(() => chain),
      insert: jest.fn(() => chain),
      then: (resolve: any) => Promise.resolve({ data, error: null }).then(resolve),
    };
    return chain;
  };

  beforeEach(async () => {
    currentStoryRow = {
      id: 'story-milo-001',
      user_id: 'user-free-001',
      title: 'Milo and the Whispering Oak',
      language: 'en',
      pages: englishStoryPages,
      generated_story: { pages: englishStoryPages },
    };

    currentMediaRows = [
      {
        type: 'ILLUSTRATION',
        status: 'COMPLETED',
        metadata: {
          pages: englishStoryPages.map((p) => ({
            pageNumber: p.pageNumber,
            status: 'COMPLETED',
            imageUrl: `https://staging.supabase.co/storage/v1/object/public/story-images/p${p.pageNumber}.jpg`,
          })),
        },
      },
    ];

    currentPdfRow = null;

    mockSupabaseClient = {
      from: jest.fn((table: string) => {
        if (table === 'ai_story_history') {
          return createQueryChain(currentStoryRow);
        }
        if (table === 'story_requests') {
          return createQueryChain({ user_id: currentStoryRow?.user_id, language: 'en' });
        }
        if (table === 'profiles') {
          return createQueryChain({ display_name: 'Little Adventurer' });
        }
        if (table === 'story_media') {
          const chain: any = {
            select: jest.fn(() => chain),
            eq: jest.fn((field: string, val: any) => {
              if (field === 'type' && val === 'PDF') {
                return createQueryChain(currentPdfRow);
              }
              return chain;
            }),
            maybeSingle: jest.fn(async () => ({ data: currentPdfRow, error: null })),
            single: jest.fn(async () => ({ data: currentPdfRow, error: null })),
            update: jest.fn(() => createQueryChain({ id: 'pdf-media-1' })),
            insert: jest.fn(() => createQueryChain({ id: 'pdf-media-1' })),
            then: (resolve: any) => Promise.resolve({ data: currentMediaRows, error: null }).then(resolve),
          };
          return chain;
        }
        return createQueryChain(null);
      }),
      storage: {
        from: jest.fn().mockReturnValue({
          upload: jest.fn().mockResolvedValue({ error: null }),
          getPublicUrl: jest.fn().mockReturnValue({
            data: { publicUrl: 'https://staging.supabase.co/storage/v1/object/public/story-images/test.jpg' },
          }),
          createSignedUrl: jest.fn().mockResolvedValue({
            data: { signedUrl: 'https://staging.supabase.co/storage/v1/object/signed/test.pdf?token=123' },
            error: null,
          }),
        }),
      },
      rpc: jest.fn().mockImplementation(async (funcName: string, args: any) => {
        if (funcName === 'upsert_pdf_story_media') {
          return {
            data: { id: 'pdf-media-1', status: 'COMPLETED', url: args.p_url },
            error: null,
          };
        }
        return { data: null, error: null };
      }),
    };

    mockSupabaseService = {
      getUserClient: jest.fn().mockReturnValue(mockSupabaseClient),
      getAdminClient: jest.fn().mockReturnValue(mockSupabaseClient),
    };

    mockCreditsService = {
      getUserCreditsBalance: jest.fn().mockResolvedValue({ balance: 5 }),
      getBalance: jest.fn().mockResolvedValue({ balance: 5 }),
      consumeCredits: jest.fn().mockResolvedValue({ success: true, balance: 4 }),
      hasTransactionForReference: jest.fn().mockResolvedValue(false),
    };

    mockSubscriptionsService = {
      getUserSubscription: jest.fn().mockResolvedValue({ plan: 'free' }),
      canAccessFeature: jest.fn().mockResolvedValue({ allowed: true }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CharacterExtractor,
        SceneExtractorService,
        IllustrationPromptBuilder,
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string, defaultVal?: any) => {
              if (key === 'NODE_ENV') return 'development';
              if (key === 'CLOUDFLARE_ACCOUNT_ID') return 'cf-test-account-id';
              if (key === 'CLOUDFLARE_API_TOKEN') return 'cf-test-api-token';
              if (key === 'CLOUDFLARE_IMAGE_MODEL') return '@cf/black-forest-labs/flux-1-schnell';
              if (key === 'EXPORTS_BUCKET') return 'story-exports';
              if (key === 'ILLUSTRATIONS_BUCKET') return 'story-images';
              return defaultVal;
            }),
            getOrThrow: jest.fn((key: string) => {
              if (key === 'SUPABASE_URL') return 'https://srdocrwvovbxvzsrsdml.supabase.co';
              return 'test-val';
            }),
          },
        },
        CloudflareImageProvider,
        PdfExportService,
        IllustratedStoryExportService,
        { provide: SupabaseService, useValue: mockSupabaseService },
        { provide: CreditsService, useValue: mockCreditsService },
        { provide: SubscriptionsService, useValue: mockSubscriptionsService },
        { provide: UsageService, useValue: { trackUsage: jest.fn() } },
        { provide: MetricsService, useValue: { observeFileProcessingDuration: jest.fn() } },
        { provide: MediaService, useValue: { createIllustrationJob: jest.fn() } },
      ],
    }).compile();

    characterExtractor = module.get<CharacterExtractor>(CharacterExtractor);
    sceneExtractor = module.get<SceneExtractorService>(SceneExtractorService);
    promptBuilder = module.get<IllustrationPromptBuilder>(IllustrationPromptBuilder);
    cloudflareProvider = module.get<CloudflareImageProvider>(CloudflareImageProvider);
    pdfService = module.get<PdfExportService>(PdfExportService);
    exportService = module.get<IllustratedStoryExportService>(IllustratedStoryExportService);

    globalFetchSpy = jest.spyOn(global, 'fetch');
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('1. Dynamically extracts character identities and physical traits from English story', () => {
    const characters = characterExtractor.extractCharacters(englishStoryPages);

    expect(characters.length).toBeGreaterThanOrEqual(2);
    const milo = characters.find((c) => c.name.toLowerCase() === 'milo');
    const luna = characters.find((c) => c.name.toLowerCase() === 'luna');

    expect(milo).toBeDefined();
    expect(milo?.role).toContain('rabbit');
    expect(milo?.appearance.hair).toContain('brown fur');

    expect(luna).toBeDefined();
    expect(luna?.role).toContain('owl');
  });

  it('2. Enforces page-specific scene extraction and prevents character hallucination on page 1', () => {
    const characters = characterExtractor.extractCharacters(englishStoryPages);
    const scenes = sceneExtractor.extractScenes(englishStoryPages, characters);

    expect(scenes).toHaveLength(3);

    // Page 1: Only Milo is present. Luna has not appeared yet.
    expect(scenes[0].pageNumber).toBe(1);
    expect(scenes[0].characters).toEqual(['Milo']);
    expect(scenes[0].characters).not.toContain('Luna');
    expect(scenes[0].environment).toBe('A sunlit blooming meadow');
    expect(scenes[0].sceneDescription).toContain('Milo the rabbit hopped across');

    // Page 2: Both Milo and Luna meet in the forest.
    expect(scenes[1].pageNumber).toBe(2);
    expect(scenes[1].characters).toContain('Milo');
    expect(scenes[1].characters).toContain('Luna');
    expect(scenes[1].environment).toBe('A lush, magical forest');

    // Page 3: Both reach the castle.
    expect(scenes[2].pageNumber).toBe(3);
    expect(scenes[2].characters).toContain('Milo');
    expect(scenes[2].characters).toContain('Luna');
    expect(scenes[2].environment).toBe('A grand storybook castle');
    expect(scenes[2].emotion).toBe('Joyful and uplifting');
  });

  it('3. Builds 2D Storybook Standard V1 prompt containing page action and consistent character traits', () => {
    const characters = characterExtractor.extractCharacters(englishStoryPages);
    const scenes = sceneExtractor.extractScenes(englishStoryPages, characters);

    // Build prompt for page 1
    const p1 = promptBuilder.buildPrompt(scenes[0], characters as any);
    const p1String = promptBuilder.compileToString(p1);

    expect(p1.action).toContain('Milo the rabbit hopped');
    expect(p1.style).toContain('2D children\'s storybook illustration style');
    expect(p1String).toContain('Scene: Milo the rabbit hopped');
    expect(p1String).toContain('Milo');
    expect(p1String).not.toContain('Luna'); // Crucial: Luna not hallucinated on page 1

    // Build prompt for page 2
    const p2 = promptBuilder.buildPrompt(scenes[1], characters as any);
    const p2String = promptBuilder.compileToString(p2);
    expect(p2String).toContain('Milo');
    expect(p2String).toContain('Luna');
    expect(p2String).toContain('Scene: Deep inside the lush magical forest');
  });

  it('4. Cloudflare provider calls Workers AI FLUX.1 Schnell, validates 1024x1024 resolution and detects JPEG', async () => {
    globalFetchSpy.mockResolvedValueOnce({
      ok: true,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => ({
        success: true,
        result: { image: jpeg1024Base64 },
        errors: [],
      }),
    } as Response);

    const scenes = sceneExtractor.extractScenes(englishStoryPages);
    const prompt = promptBuilder.buildPrompt(scenes[0]);

    const result = await cloudflareProvider.generateIllustration(prompt, {
      storyId: 'story-milo-001',
      pageNumber: 1,
    });

    expect(result.provider).toBe('cloudflare');
    expect(result.mimeType).toBe('image/jpeg');
    expect(result.metadata?.dimensions).toEqual({ width: 1024, height: 1024 });

    const [calledUrl, calledInit] = globalFetchSpy.mock.calls[0];
    expect(calledUrl).toContain('@cf/black-forest-labs/flux-1-schnell');
    const sentBody = JSON.parse(calledInit.body);
    expect(sentBody.steps).toBe(4);
    expect(sentBody.prompt).toContain('Scene:');
    // Crucial: No illegal properties like width/height that violate additionalProperties: false
    expect(sentBody.width).toBeUndefined();
    expect(sentBody.height).toBeUndefined();
  });

  it('5. PdfExportService embeds 1024x1024 image, story text and branding into valid PDF document', async () => {
    globalFetchSpy.mockResolvedValue({
      ok: true,
      arrayBuffer: async () => jpeg1024Buffer,
    } as any);

    const illustratedPages = [
      {
        pageNumber: 1,
        text: englishStoryPages[0].text,
        imageUrl: 'https://staging.supabase.co/storage/v1/object/public/story-images/page1.jpg',
      },
      {
        pageNumber: 2,
        text: englishStoryPages[1].text,
        imageUrl: 'https://staging.supabase.co/storage/v1/object/public/story-images/page2.jpg',
      },
    ];

    const pdfBytes = await pdfService.generatePdfBytes('story-milo-001', illustratedPages, {
      title: 'Milo and the Whispering Oak',
      childName: 'Leo',
      language: 'en',
    });

    expect(pdfBytes).toBeInstanceOf(Uint8Array);
    expect(pdfBytes.length).toBeGreaterThan(1000);

    const parsedPdf = await PDFDocument.load(pdfBytes);
    expect(parsedPdf.getPageCount()).toBe(3);
  });

  it('6. PDF export for Free user succeeds WITHOUT consuming credits and stores PDF in story_media', async () => {
    globalFetchSpy.mockResolvedValue({
      ok: true,
      arrayBuffer: async () => jpeg1024Buffer,
    } as any);

    const exportResult = await exportService.exportStoryPdf('story-milo-001', 'user-free-001');

    expect(exportResult.download_url).toBeDefined();
    expect(mockCreditsService.consumeCredits).not.toHaveBeenCalled();
  });

  it('7. Re-downloading existing completed PDF is free (0 credits consumed)', async () => {
    currentPdfRow = {
      id: 'media-pdf-001',
      type: 'PDF',
      status: 'COMPLETED',
      metadata: { filePath: 'user-free-001/story-milo-001/story.pdf' },
    };

    const reDownloadResult = await exportService.exportStoryPdf('story-milo-001', 'user-free-001');

    expect(reDownloadResult.status).toBe('COMPLETED');
    expect(reDownloadResult.download_url).toContain('test.pdf');
    expect(mockCreditsService.consumeCredits).not.toHaveBeenCalled();
  });

  it('8. Zero credit balance still allows Free user to export PDF without throwing', async () => {
    mockCreditsService.getUserCreditsBalance.mockResolvedValueOnce({ balance: 0 });

    globalFetchSpy.mockResolvedValue({
      ok: true,
      arrayBuffer: async () => jpeg1024Buffer,
    } as any);

    const exportResult = await exportService.exportStoryPdf('story-milo-001', 'user-free-001');

    expect(exportResult.download_url).toBeDefined();
    expect(mockCreditsService.consumeCredits).not.toHaveBeenCalled();
  });

  it('9. Failed or stale illustration job produces explicit error rather than indefinite wait', async () => {
    // 1. Illustration status FAILED
    currentMediaRows = [{ type: 'ILLUSTRATION', status: 'FAILED' }];

    await expect(
      exportService.exportStoryPdf('story-milo-001', 'user-free-001'),
    ).rejects.toThrow('Illustration generation failed for this story');

    // 2. Illustration status PROCESSING but stale (> 10 minutes)
    const elevenMinutesAgo = new Date(Date.now() - 11 * 60 * 1000).toISOString();
    currentMediaRows = [
      {
        type: 'ILLUSTRATION',
        status: 'PROCESSING',
        updated_at: elevenMinutesAgo,
        metadata: { pages: [{ pageNumber: 1, status: 'PROCESSING' }] },
      },
    ];

    await expect(
      exportService.exportStoryPdf('story-milo-001', 'user-free-001'),
    ).rejects.toThrow('Illustration generation has timed out or stalled');
  });
});
