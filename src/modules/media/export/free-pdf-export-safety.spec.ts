import { Test, TestingModule } from '@nestjs/testing';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PDFDocument } from 'pdf-lib';
import { IllustratedStoryExportService } from './illustrated-story-export.service.js';
import { PdfExportService } from '../../pdf/pdf.service.js';
import { CreditsService } from '../../credits/credits.service.js';
import { UsageService } from '../../usage/usage.service.js';
import { SubscriptionsService } from '../../subscriptions/subscriptions.service.js';
import { MetricsService } from '../../metrics/metrics.service.js';
import { MediaService } from '../media.service.js';
import { SupabaseService } from '../../../supabase/supabase.service.js';

describe('BE-FREE-PDF-001: Free PDF Export and Credit Safety', () => {
  let exportService: IllustratedStoryExportService;
  let pdfService: PdfExportService;
  let mockSupabaseClient: any;
  let mockCreditsService: any;
  let mockSubscriptionsService: any;
  let mockUsageService: any;
  let mockMetricsService: any;
  let mockMediaService: any;
  let mockConfigService: any;

  // In-memory mock database state for high-fidelity isolation
  let userCreditsStore: Record<string, number>;
  let illustrationCreditsStore: Record<string, number>;
  let creditTransactionsStore: Array<{
    userId: string;
    amount: number;
    type: string;
    referenceId?: string;
  }>;
  let storyMediaStore: Array<{
    id: string;
    story_id: string;
    type: string;
    status: string;
    url: string;
    metadata: any;
  }>;

  const FREE_USER_ID = 'user-free-uuid-1';
  const OTHER_USER_ID = 'user-other-uuid-2';
  const STORY_ID = 'story-uuid-100';

  const fivePageStory = {
    id: STORY_ID,
    user_id: FREE_USER_ID,
    title: 'The Brave Little Star',
    child_profile_id: 'child-1',
    language: 'en',
    created_at: '2026-09-28T00:00:00Z',
    generated_story: {
      pages: [
        { text: 'Page 1: In a quiet sky lived a small, bright star named Najmah.' },
        { text: 'Page 2: Najmah wanted to learn how to guide travelers on Earth.' },
        { text: 'Page 3: An elder star told her courage comes from helping others.' },
        { text: 'Page 4: Together with a moonbeam, Najmah lit up a dark forest path.' },
        { text: 'Page 5: She discovered that kindness made her light shine the brightest.' },
      ],
    },
  };

  beforeEach(async () => {
    userCreditsStore = { [FREE_USER_ID]: 5 };
    illustrationCreditsStore = { [FREE_USER_ID]: 50 };
    creditTransactionsStore = [];
    storyMediaStore = [];

    mockCreditsService = {
      getUserCreditsBalance: jest.fn(async (userId: string) => ({
        balance: userCreditsStore[userId] ?? 0,
      })),
      getBalance: jest.fn(async (userId: string) => ({
        balance: userCreditsStore[userId] ?? 0,
      })),
      hasTransactionForReference: jest.fn(
        async (userId: string, refId: string) =>
          creditTransactionsStore.some(
            (tx) => tx.userId === userId && tx.referenceId === refId && tx.type === 'PDF_EXPORT',
          ),
      ),
      consumeCredits: jest.fn(
        async (userId: string, amount: number, type: string, referenceId?: string) => {
          // Verify idempotency
          const alreadyLogged = creditTransactionsStore.some(
            (tx) => tx.userId === userId && tx.referenceId === referenceId && tx.type === type,
          );
          if (alreadyLogged) {
            return; // Idempotent return
          }

          const currentBalance = userCreditsStore[userId] ?? 0;
          if (currentBalance < amount) {
            throw new BadRequestException('Insufficient credit balance');
          }

          // Exclusively debit user_credits, NEVER illustration_credits
          userCreditsStore[userId] = currentBalance - amount;
          creditTransactionsStore.push({
            userId,
            amount: -amount,
            type,
            referenceId,
          });
        },
      ),
    };

    mockSubscriptionsService = {
      canAccessFeature: jest.fn(async (_userId: string, feature: string) => {
        if (feature === 'PDF_EXPORT') return { allowed: true };
        return { allowed: false };
      }),
      getUserSubscription: jest.fn(async (_userId: string) => ({
        plan: 'free',
        status: 'ACTIVE',
        features: ['STORY_GENERATION', 'PDF_EXPORT'],
        limits: { STORIES_PER_MONTH: 1 },
      })),
    };

    mockUsageService = { trackUsage: jest.fn() };
    mockMetricsService = { observeFileProcessingDuration: jest.fn() };
    mockMediaService = { createIllustrationJob: jest.fn() };
    mockConfigService = {
      get: jest.fn((key: string, def?: string) => {
        if (key === 'EXPORTS_BUCKET') return 'story-exports';
        return def;
      }),
    };

    mockSupabaseClient = {
      from: jest.fn((table: string) => {
        if (table === 'ai_story_history') {
          return {
            select: jest.fn().mockReturnValue({
              eq: jest.fn((_col: string, val: string) => ({
                maybeSingle: jest.fn().mockResolvedValue({
                  data: val === STORY_ID ? fivePageStory : null,
                  error: null,
                }),
              })),
            }),
          };
        }
        if (table === 'story_requests') {
          return {
            select: jest.fn().mockReturnValue({
              eq: jest.fn().mockReturnValue({
                maybeSingle: jest.fn().mockResolvedValue({
                  data: { user_id: FREE_USER_ID, language: 'en' },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'story_media') {
          return {
            select: jest.fn().mockReturnValue({
              eq: jest.fn((col1: string, val1: string) => ({
                eq: jest.fn((col2: string, val2: string) => ({
                  eq: jest.fn((_col3: string, val3: string) => ({
                    maybeSingle: jest.fn().mockImplementation(async () => {
                      const found = storyMediaStore.find(
                        (m) => m.story_id === val1 && m.type === val2 && m.status === val3,
                      );
                      return { data: found || null, error: null };
                    }),
                  })),
                  maybeSingle: jest.fn().mockImplementation(async () => {
                    const found = storyMediaStore.find(
                      (m) => m.story_id === val1 && m.type === val2,
                    );
                    return { data: found || null, error: null };
                  }),
                })),
                then: (resolve: any) => {
                  // Return illustration media status COMPLETED for story
                  resolve({
                    data: [
                      {
                        type: 'ILLUSTRATION',
                        status: 'COMPLETED',
                        metadata: {
                          pages: [
                            { pageNumber: 1, status: 'COMPLETED', imageUrl: null },
                            { pageNumber: 2, status: 'COMPLETED', imageUrl: null },
                            { pageNumber: 3, status: 'COMPLETED', imageUrl: null },
                            { pageNumber: 4, status: 'COMPLETED', imageUrl: null },
                            { pageNumber: 5, status: 'COMPLETED', imageUrl: null },
                          ],
                        },
                      },
                    ],
                    error: null,
                  });
                },
              })),
            }),
            insert: jest.fn().mockImplementation(async (row: any) => {
              const newRow = { id: `media-${Date.now()}`, ...row };
              storyMediaStore.push(newRow);
              return { data: newRow, error: null };
            }),
            upsert: jest.fn().mockImplementation(async (row: any) => {
              const existingIdx = storyMediaStore.findIndex((m) => m.story_id === row.story_id && m.type === row.type);
              if (existingIdx >= 0) {
                 storyMediaStore[existingIdx] = { ...storyMediaStore[existingIdx], ...row };
                 return { data: storyMediaStore[existingIdx], error: null };
              } else {
                 const newRow = { id: `media-${Date.now()}`, ...row };
                 storyMediaStore.push(newRow);
                 return { data: newRow, error: null };
              }
            }),
            update: jest.fn().mockReturnValue({
              eq: jest.fn().mockImplementation(async (_col: string, idVal: string) => {
                const idx = storyMediaStore.findIndex((m) => m.id === idVal);
                if (idx >= 0) {
                  storyMediaStore[idx] = { ...storyMediaStore[idx], status: 'COMPLETED' };
                }
                return { error: null };
              }),
            }),
          };
        }
        return {
          select: jest.fn().mockReturnValue({
            eq: jest.fn().mockReturnValue({
              maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
            }),
          }),
        };
      }),
      storage: {
        from: jest.fn().mockReturnValue({
          upload: jest.fn().mockResolvedValue({ data: { path: 'story.pdf' }, error: null }),
          list: jest.fn().mockResolvedValue({ data: [], error: null }),
          createSignedUrl: jest.fn().mockImplementation(async (path: string) => ({
            data: { signedUrl: `https://storage.example.com/${path}?token=signed` },
            error: null,
          })),
        }),
      },
      rpc: jest.fn().mockImplementation(async (funcName: string, args: any) => {
        if (funcName === 'upsert_pdf_story_media') {
          const row = { story_id: args.p_story_id, type: 'PDF', url: args.p_url, metadata: args.p_metadata, status: 'COMPLETED' };
          const existingIdx = storyMediaStore.findIndex((m) => m.story_id === row.story_id && m.type === row.type);
          if (existingIdx >= 0) {
             storyMediaStore[existingIdx] = { ...storyMediaStore[existingIdx], ...row } as any;
             return { data: storyMediaStore[existingIdx], error: null };
          } else {
             const newRow = { id: `media-${Date.now()}`, ...row } as any;
             storyMediaStore.push(newRow);
             return { data: newRow, error: null };
          }
        }
        return { data: null, error: null };
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        IllustratedStoryExportService,
        PdfExportService,
        {
          provide: SupabaseService,
          useValue: {
            getUserClient: jest.fn().mockReturnValue(mockSupabaseClient),
            getAdminClient: jest.fn().mockReturnValue(mockSupabaseClient),
          },
        },
        { provide: CreditsService, useValue: mockCreditsService },
        { provide: SubscriptionsService, useValue: mockSubscriptionsService },
        { provide: UsageService, useValue: mockUsageService },
        { provide: MetricsService, useValue: mockMetricsService },
        { provide: MediaService, useValue: mockMediaService },
        { provide: ConfigService, useValue: mockConfigService },
      ],
    }).compile();

    exportService = module.get<IllustratedStoryExportService>(IllustratedStoryExportService);
    pdfService = module.get<PdfExportService>(PdfExportService);
  });

  describe('1. Free Account PDF Export & Credit Safety', () => {
    it('Free account exports its own story WITHOUT deducting general credits', async () => {
      // Set general credits to 0 to prove it works without credits
      userCreditsStore[FREE_USER_ID] = 0;
      illustrationCreditsStore[FREE_USER_ID] = 50;

      const res = await exportService.exportStoryPdf(STORY_ID, FREE_USER_ID);

      expect(res.status).toBe('COMPLETED');
      expect(res.download_url).toBeDefined();
      expect(res.download_url).toContain('https://storage.example.com/');

      // General credit balance must remain 0
      expect(userCreditsStore[FREE_USER_ID]).toBe(0);
      expect(mockCreditsService.consumeCredits).not.toHaveBeenCalled();

      // Illustration credits remain completely untouched
      expect(illustrationCreditsStore[FREE_USER_ID]).toBe(50);

      // Export is recorded in story_media
      const savedMedia = storyMediaStore.find(
        (m) => m.story_id === STORY_ID && m.type === 'PDF',
      );
      expect(savedMedia).toBeDefined();
      expect(savedMedia?.status).toBe('COMPLETED');
    });

    it('Repeated downloads of the same story do NOT charge credits (Re-download is free)', async () => {
      // First export
      await exportService.exportStoryPdf(STORY_ID, FREE_USER_ID);

      // Second export (re-download)
      const res2 = await exportService.exportStoryPdf(STORY_ID, FREE_USER_ID);
      expect(res2.status).toBe('COMPLETED');
      expect(res2.download_url).toBeDefined();

      // Third export (re-download)
      const res3 = await exportService.exportStoryPdf(STORY_ID, FREE_USER_ID);
      expect(res3.status).toBe('COMPLETED');

      // consumeCredits must never be called
      expect(mockCreditsService.consumeCredits).not.toHaveBeenCalled();
    });

    it('Concurrent export requests for the same story do not double-charge credits', async () => {
      userCreditsStore[FREE_USER_ID] = 0;

      // Run 3 concurrent export requests
      const [res1, res2, res3] = await Promise.all([
        exportService.exportStoryPdf(STORY_ID, FREE_USER_ID),
        exportService.exportStoryPdf(STORY_ID, FREE_USER_ID),
        exportService.exportStoryPdf(STORY_ID, FREE_USER_ID),
      ]);

      expect(res1.status).toBe('COMPLETED');
      expect(res2.status).toBe('COMPLETED');
      expect(res3.status).toBe('COMPLETED');

      // General credit balance must remain untouched
      expect(userCreditsStore[FREE_USER_ID]).toBe(0);
      expect(mockCreditsService.consumeCredits).not.toHaveBeenCalled();
    });

    it('PDF creation or storage failure leaves the account intact', async () => {
      userCreditsStore[FREE_USER_ID] = 3;

      // Mock storage upload failure
      const storageMock = mockSupabaseClient.storage.from('story-exports');
      storageMock.upload.mockResolvedValueOnce({
        error: new Error('Simulated S3 network timeout'),
      });

      await expect(
        exportService.exportStoryPdf(STORY_ID, FREE_USER_ID),
      ).rejects.toThrow();

      expect(userCreditsStore[FREE_USER_ID]).toBe(3);
      expect(mockCreditsService.consumeCredits).not.toHaveBeenCalled();
      expect(storyMediaStore.length).toBe(0);
    });

    it('A different user cannot export the story (Preserves story ownership)', async () => {
      // User OTHER_USER_ID attempts to export User FREE_USER_ID's story
      await expect(
        exportService.exportStoryPdf(STORY_ID, OTHER_USER_ID),
      ).rejects.toThrow(NotFoundException);

      // No credits charged to either user
      expect(userCreditsStore[FREE_USER_ID]).toBe(5);
      expect(userCreditsStore[OTHER_USER_ID]).toBeUndefined();
    });

    it('Unauthorized PDF plan request produces ForbiddenException (HTTP 403) and never HTTP 500', async () => {
      mockSubscriptionsService.canAccessFeature.mockResolvedValueOnce({
        allowed: false,
      });

      await expect(
        exportService.exportStoryPdf(STORY_ID, FREE_USER_ID),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('2. PDF Document Structural Validity & Page Count', () => {
    it('The resulting PDF is structurally valid and contains the cover and all five story pages (6 pages total)', async () => {
      const metadata = {
        title: fivePageStory.title,
        childName: 'Layla',
        language: 'en',
        createdAt: fivePageStory.created_at,
      };

      const pages = fivePageStory.generated_story.pages.map((p, i) => ({
        pageNumber: i + 1,
        text: p.text,
        imageUrl: null,
      }));

      // Generate raw PDF bytes using pdfService
      const pdfBytes = await pdfService.generatePdfBytes(
        STORY_ID,
        pages,
        metadata,
      );

      expect(pdfBytes).toBeDefined();
      expect(pdfBytes.length).toBeGreaterThan(1000);

      // Parse and validate with pdf-lib to ensure structural integrity
      const doc = await PDFDocument.load(pdfBytes);
      expect(doc).toBeDefined();

      // Total pages: 1 Cover Page + 5 Story Pages = 6 Pages Total
      expect(doc.getPageCount()).toBe(6);

      // Verify each individual page is initialized and has dimensions
      for (let i = 0; i < doc.getPageCount(); i++) {
        const page = doc.getPage(i);
        const { width, height } = page.getSize();
        expect(width).toBeGreaterThan(500);
        expect(height).toBeGreaterThan(800);
      }
    });
  });
});
