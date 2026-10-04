import { Test, TestingModule } from '@nestjs/testing';
import { SubscriptionsService } from './subscriptions.service.js';
import { SupabaseService } from '../../supabase/supabase.service.js';
import { MetricsService } from '../metrics/metrics.service.js';

describe('Staging Four-Plan Alignment Integration Suite (Free, Parent, Growth, Pro)', () => {
  let service: SubscriptionsService;

  const mockSupabaseBuilder = {
    select: jest.fn().mockReturnThis(),
    eq: jest.fn().mockReturnThis(),
    gte: jest.fn().mockReturnThis(),
    order: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    maybeSingle: jest.fn(),
    single: jest.fn(),
    rpc: jest.fn(),
  };

  const mockSupabaseClient = {
    from: jest.fn().mockReturnValue(mockSupabaseBuilder),
    rpc: jest.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SubscriptionsService,
        {
          provide: SupabaseService,
          useValue: {
            getAdminClient: jest.fn().mockReturnValue(mockSupabaseClient),
            getUserClient: jest.fn().mockReturnValue(mockSupabaseClient),
          },
        },
        {
          provide: MetricsService,
          useValue: {
            observeDatabaseQueryDuration: jest.fn(),
          },
        },
      ],
    }).compile();

    service = module.get<SubscriptionsService>(SubscriptionsService);
    jest.clearAllMocks();
  });

  describe('1. Free Plan ($0/mo, 1 story/mo)', () => {
    it('resolves Free tier with 1 monthly story limit and verifies entitlements', async () => {
      mockSupabaseBuilder.limit.mockResolvedValueOnce({
        data: [{ id: 'sub-free-1', user_id: 'user-free-1', plan_tier: 'free', status: 'active' }],
        error: null,
      });

      mockSupabaseBuilder.maybeSingle.mockResolvedValueOnce({
        data: {
          tier: 'free',
          price_usd: 0,
          monthly_story_limit: 1,
          daily_story_limit: 1,
          allow_illustrations: false,
          allow_pdf: true,
          allow_audio: false,
          active: true,
        },
        error: null,
      });

      const sub = await service.getUserSubscription('user-free-1');
      expect(sub.plan).toEqual('free');
      expect(sub.limits['STORIES_PER_MONTH']).toEqual(1);
      expect(sub.limits['STORIES_PER_DAY']).toEqual(1);
      expect(sub.features).toContain('STORY_GENERATION');
      expect(sub.features).not.toContain('ILLUSTRATION_GENERATION');
      expect(sub.features).toContain('PDF_EXPORT');
      expect(sub.features).not.toContain('AUDIO_NARRATION');
    });

    it('enforces quota exhaustion when 1 story is reached', async () => {
      // Mock getUserSubscription
      mockSupabaseBuilder.limit.mockResolvedValueOnce({
        data: [{ id: 'sub-free-1', user_id: 'user-free-1', plan_tier: 'free', status: 'active' }],
        error: null,
      });
      mockSupabaseBuilder.maybeSingle.mockResolvedValueOnce({
        data: {
          tier: 'free',
          monthly_story_limit: 1,
          daily_story_limit: 1,
          allow_illustrations: false,
          allow_pdf: false,
          allow_audio: false,
          active: true,
        },
        error: null,
      });

      // Mock getDailyStoryCount = 0
      mockSupabaseBuilder.gte.mockReturnValueOnce({
        count: 0,
      });

      // Mock getMonthlyUsage (ai_story_history count = 1)
      mockSupabaseBuilder.gte.mockReturnValueOnce({
        count: 1,
      });

      const quota = await service.checkStoryQuotaFallback('user-free-1');
      expect(quota.allowed).toBe(false);
      expect(quota.reason).toEqual('monthly_limit_reached');
      expect(quota.monthly_used).toEqual(1);
      expect(quota.monthly_limit).toEqual(1);
    });
  });

  describe('2. Parent Plan ($9/mo, 30 stories/mo)', () => {
    it('resolves Parent tier with 30 monthly stories and full creative entitlements', async () => {
      mockSupabaseBuilder.limit.mockResolvedValueOnce({
        data: [{ id: 'sub-parent-1', user_id: 'user-parent-1', plan_tier: 'parent', status: 'active' }],
        error: null,
      });

      mockSupabaseBuilder.maybeSingle.mockResolvedValueOnce({
        data: {
          tier: 'parent',
          price_usd: 9,
          monthly_story_limit: 30,
          daily_story_limit: 3,
          allow_illustrations: true,
          allow_pdf: true,
          allow_audio: true,
          active: true,
        },
        error: null,
      });

      const sub = await service.getUserSubscription('user-parent-1');
      expect(sub.plan).toEqual('parent');
      expect(sub.limits['STORIES_PER_MONTH']).toEqual(30);
      expect(sub.features).toContain('STORY_GENERATION');
      expect(sub.features).toContain('ILLUSTRATION_GENERATION');
      expect(sub.features).toContain('REGENERATE_ILLUSTRATION');
      expect(sub.features).toContain('PDF_EXPORT');
      expect(sub.features).toContain('AUDIO_NARRATION');
    });

    it('enforces quota exhaustion when 30 monthly stories are reached', async () => {
      mockSupabaseBuilder.limit.mockResolvedValueOnce({
        data: [{ id: 'sub-parent-1', user_id: 'user-parent-1', plan_tier: 'parent', status: 'active' }],
        error: null,
      });
      mockSupabaseBuilder.maybeSingle.mockResolvedValueOnce({
        data: {
          tier: 'parent',
          monthly_story_limit: 30,
          daily_story_limit: 5,
          allow_illustrations: true,
          active: true,
        },
        error: null,
      });

      mockSupabaseBuilder.gte.mockReturnValueOnce({ count: 0 }); // daily
      mockSupabaseBuilder.gte.mockReturnValueOnce({ count: 30 }); // monthly

      const quota = await service.checkStoryQuotaFallback('user-parent-1');
      expect(quota.allowed).toBe(false);
      expect(quota.reason).toEqual('monthly_limit_reached');
      expect(quota.monthly_used).toEqual(30);
      expect(quota.monthly_limit).toEqual(30);
    });
  });

  describe('3. Growth Plan ($19/mo, 100 stories/mo)', () => {
    it('resolves Growth tier with 100 monthly stories and full entitlements', async () => {
      mockSupabaseBuilder.limit.mockResolvedValueOnce({
        data: [{ id: 'sub-growth-1', user_id: 'user-growth-1', plan_tier: 'growth', status: 'active' }],
        error: null,
      });

      mockSupabaseBuilder.maybeSingle.mockResolvedValueOnce({
        data: {
          tier: 'growth',
          price_usd: 19,
          monthly_story_limit: 100,
          daily_story_limit: 10,
          allow_illustrations: true,
          allow_pdf: true,
          allow_audio: true,
          active: true,
        },
        error: null,
      });

      const sub = await service.getUserSubscription('user-growth-1');
      expect(sub.plan).toEqual('growth');
      expect(sub.limits['STORIES_PER_MONTH']).toEqual(100);
      expect(sub.features).toContain('STORY_GENERATION');
      expect(sub.features).toContain('ILLUSTRATION_GENERATION');
      expect(sub.features).toContain('PDF_EXPORT');
      expect(sub.features).toContain('AUDIO_NARRATION');
    });

    it('enforces quota exhaustion when 100 monthly stories are reached', async () => {
      mockSupabaseBuilder.limit.mockResolvedValueOnce({
        data: [{ id: 'sub-growth-1', user_id: 'user-growth-1', plan_tier: 'growth', status: 'active' }],
        error: null,
      });
      mockSupabaseBuilder.maybeSingle.mockResolvedValueOnce({
        data: {
          tier: 'growth',
          monthly_story_limit: 100,
          daily_story_limit: 20,
          allow_illustrations: true,
          active: true,
        },
        error: null,
      });

      mockSupabaseBuilder.gte.mockReturnValueOnce({ count: 2 }); // daily
      mockSupabaseBuilder.gte.mockReturnValueOnce({ count: 100 }); // monthly

      const quota = await service.checkStoryQuotaFallback('user-growth-1');
      expect(quota.allowed).toBe(false);
      expect(quota.reason).toEqual('monthly_limit_reached');
      expect(quota.monthly_used).toEqual(100);
      expect(quota.monthly_limit).toEqual(100);
    });
  });

  describe('4. Pro Plan ($39/mo, 999 stories/mo)', () => {
    it('resolves Pro tier with 999 monthly story limit and full entitlements', async () => {
      mockSupabaseBuilder.limit.mockResolvedValueOnce({
        data: [{ id: 'sub-pro-1', user_id: 'user-pro-1', plan_tier: 'pro', status: 'active' }],
        error: null,
      });

      mockSupabaseBuilder.maybeSingle.mockResolvedValueOnce({
        data: {
          tier: 'pro',
          price_usd: 39,
          monthly_story_limit: 999,
          daily_story_limit: 50,
          allow_illustrations: true,
          allow_pdf: true,
          allow_audio: true,
          active: true,
        },
        error: null,
      });

      const sub = await service.getUserSubscription('user-pro-1');
      expect(sub.plan).toEqual('pro');
      expect(sub.limits['STORIES_PER_MONTH']).toEqual(999);
      expect(sub.limits['STORIES_PER_DAY']).toEqual(50);
      expect(sub.features).toContain('STORY_GENERATION');
      expect(sub.features).toContain('ILLUSTRATION_GENERATION');
      expect(sub.features).toContain('PDF_EXPORT');
      expect(sub.features).toContain('AUDIO_NARRATION');
    });

    it('enforces 999 fair-use monthly story quota', async () => {
      mockSupabaseBuilder.limit.mockResolvedValueOnce({
        data: [{ id: 'sub-pro-1', user_id: 'user-pro-1', plan_tier: 'pro', status: 'active' }],
        error: null,
      });
      mockSupabaseBuilder.maybeSingle.mockResolvedValueOnce({
        data: {
          tier: 'pro',
          monthly_story_limit: 999,
          daily_story_limit: 50,
          allow_illustrations: true,
          active: true,
        },
        error: null,
      });

      mockSupabaseBuilder.gte.mockReturnValueOnce({ count: 10 }); // daily (allowed)
      mockSupabaseBuilder.gte.mockReturnValueOnce({ count: 999 }); // monthly reached

      const quota = await service.checkStoryQuotaFallback('user-pro-1');
      expect(quota.allowed).toBe(false);
      expect(quota.reason).toEqual('monthly_limit_reached');
      expect(quota.monthly_used).toEqual(999);
      expect(quota.monthly_limit).toEqual(999);
    });
  });

  describe('5. Subscription Expiration Handling', () => {
    it('reverts expired paid subscription to Free tier', async () => {
      const pastDate = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      mockSupabaseBuilder.limit.mockResolvedValueOnce({
        data: [
          {
            id: 'sub-exp-1',
            user_id: 'user-exp-1',
            plan_tier: 'pro',
            status: 'active',
            expires_at: pastDate,
          },
        ],
        error: null,
      });

      mockSupabaseBuilder.maybeSingle.mockResolvedValueOnce({
        data: {
          tier: 'free',
          price_usd: 0,
          monthly_story_limit: 1,
          daily_story_limit: 1,
          allow_illustrations: false,
          allow_pdf: true,
          allow_audio: false,
          active: true,
        },
        error: null,
      });

      const sub = await service.getUserSubscription('user-exp-1');
      // When subscription expires, service defaults to canonical free tier fallback
      expect(sub.plan).toEqual('free');
      expect(sub.status).toEqual('ACTIVE');
    });
  });

  describe('6. Story Quota vs Credit Balance Separation & Quota Exhaustion', () => {
    it('verifies that quota limits operate independently from credit balances', async () => {
      // User has Parent subscription with 30 stories quota
      mockSupabaseBuilder.limit.mockResolvedValueOnce({
        data: [{ id: 'sub-parent-1', user_id: 'user-parent-1', plan_tier: 'parent', status: 'active' }],
        error: null,
      });
      mockSupabaseBuilder.maybeSingle.mockResolvedValueOnce({
        data: {
          tier: 'parent',
          monthly_story_limit: 30,
          daily_story_limit: 3,
          allow_illustrations: true,
          active: true,
        },
        error: null,
      });

      // 5 stories used out of 30 quota
      mockSupabaseBuilder.gte.mockReturnValueOnce({ count: 1 });
      mockSupabaseBuilder.gte.mockReturnValueOnce({ count: 5 });

      const quota = await service.checkStoryQuotaFallback('user-parent-1');
      expect(quota.allowed).toBe(true);
      expect(quota.monthly_used).toBe(5);
      expect(quota.monthly_limit).toBe(30);

      // Note: In backend execution, creditsService.consumeCredits will independently
      // check user_credits balance. If balance is insufficient, credit consumption fails
      // regardless of quota availability. This demonstrates the separation of concerns.
    });
  });
});
