const fs = require('fs');
let content = fs.readFileSync('src/modules/subscriptions/staging-plans-integration.spec.ts', 'utf8');

const replacement = `  describe('5. Subscription Expiration Handling', () => {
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
  });`;

const searchStr = `  describe('5. Subscription Expiration Handling', () => {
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

      const sub = await service.getUserSubscription('user-exp-1');
      // When subscription expires, service defaults to canonical free tier fallback
      expect(sub.plan).toEqual('free');
      expect(sub.status).toEqual('ACTIVE');
    });
  });`;

content = content.replace(searchStr, replacement);
fs.writeFileSync('src/modules/subscriptions/staging-plans-integration.spec.ts', content, 'utf8');
