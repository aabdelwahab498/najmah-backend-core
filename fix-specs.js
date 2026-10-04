const fs = require('fs');
let content = fs.readFileSync('src/modules/subscriptions/subscriptions.service.spec.ts', 'utf8');

const replacement = `    it('6. Expired paid subscription behavior (reverts to canonical free tier)', async () => {
      // Past expires_at date on paid tier
      mockSupabaseBuilder.limit.mockResolvedValueOnce({
        data: [
          {
            id: 'sub-exp-1',
            user_id: 'user-exp-1',
            plan_tier: 'pro',
            status: 'active',
            starts_at: '2025-01-01T00:00:00Z',
            expires_at: '2025-02-01T00:00:00Z',
          },
        ],
        error: null,
      });

      mockSupabaseBuilder.maybeSingle.mockResolvedValueOnce({
        data: {
          tier: 'free',
          monthly_story_limit: 30,
          daily_story_limit: 3,
          allow_illustrations: true,
          allow_pdf: true,
          allow_audio: true,
          illustration_credits: 20,
          active: true,
        },
        error: null,
      });

      const result = await service.getUserSubscription('user-exp-1');
      expect(result.plan).toEqual('free');
      expect(result.status).toEqual('ACTIVE');
      expect(result.features).toContain('STORY_GENERATION');

      // Re-mock for canAccessFeature
      mockSupabaseBuilder.limit.mockResolvedValueOnce({
        data: [
          {
            id: 'sub-exp-1',
            user_id: 'user-exp-1',
            plan_tier: 'pro',
            status: 'active',
            starts_at: '2025-01-01T00:00:00Z',
            expires_at: '2025-02-01T00:00:00Z',
          },
        ],
        error: null,
      });
      mockSupabaseBuilder.maybeSingle.mockResolvedValueOnce({
        data: {
          tier: 'free',
          monthly_story_limit: 30,
          daily_story_limit: 3,
          allow_illustrations: true,
          allow_pdf: true,
          allow_audio: true,
          illustration_credits: 20,
          active: true,
        },
        error: null,
      });

      const access = await service.canAccessFeature('user-exp-1', 'STORY_GENERATION');
      expect(access.allowed).toBe(true);
    });

    it('7. Missing subscription behavior (no row in user_subscriptions -> defaults to free tier)', async () => {
      mockSupabaseBuilder.limit.mockResolvedValueOnce({
        data: [],
        error: null,
      });

      mockSupabaseBuilder.maybeSingle.mockResolvedValueOnce({
        data: {
          tier: 'free',
          monthly_story_limit: 30,
          daily_story_limit: 3,
          allow_illustrations: true,
          allow_pdf: true,
          allow_audio: true,
          illustration_credits: 20,
          active: true,
        },
        error: null,
      });

      const result = await service.getUserSubscription('user-missing-1');
      expect(result.plan).toEqual('free');
      expect(result.status).toEqual('ACTIVE');
      expect(result.features).toContain('STORY_GENERATION');
      expect(result.features).toContain('ILLUSTRATION_GENERATION');
      expect(result.features).toContain('PDF_EXPORT');
      expect(result.features).toContain('AUDIO_NARRATION');

      // Re-mock for canAccessFeature
      mockSupabaseBuilder.limit.mockResolvedValueOnce({
        data: [],
        error: null,
      });
      mockSupabaseBuilder.maybeSingle.mockResolvedValueOnce({
        data: {
          tier: 'free',
          monthly_story_limit: 30,
          daily_story_limit: 3,
          allow_illustrations: true,
          allow_pdf: true,
          allow_audio: true,
          illustration_credits: 20,
          active: true,
        },
        error: null,
      });

      const access = await service.canAccessFeature('user-missing-1', 'STORY_GENERATION');
      expect(access.allowed).toBe(true);
    });

    it('8. Illustration/Audio/PDF entitlement checks share the same resolver', async () => {
      // Mocking 5 times for 5 checks
      for (let i = 0; i < 5; i++) {
        mockSupabaseBuilder.limit.mockResolvedValueOnce({
          data: [],
          error: null,
        });
        mockSupabaseBuilder.maybeSingle.mockResolvedValueOnce({
          data: {
            tier: 'free',
            monthly_story_limit: 30,
            daily_story_limit: 3,
            allow_illustrations: true,
            allow_pdf: true,
            allow_audio: true,
            illustration_credits: 20,
            active: true,
          },
          error: null,
        });
      }

      expect((await service.canAccessFeature('user-1', 'STORY_GENERATION')).allowed).toBe(true);
      expect((await service.canAccessFeature('user-1', 'ILLUSTRATION_GENERATION')).allowed).toBe(true);
      expect((await service.canAccessFeature('user-1', 'REGENERATE_ILLUSTRATION')).allowed).toBe(true);
      expect((await service.canAccessFeature('user-1', 'PDF_EXPORT')).allowed).toBe(true);
      expect((await service.canAccessFeature('user-1', 'AUDIO_NARRATION')).allowed).toBe(true);
    });

    it('9. Missing Free plan database row behavior (fail-safe defaults)', async () => {
      mockSupabaseBuilder.limit.mockResolvedValueOnce({
        data: [],
        error: null,
      });

      mockSupabaseBuilder.maybeSingle.mockResolvedValueOnce({
        data: null,
        error: null,
      });

      const result = await service.getUserSubscription('user-missing-db-free');
      expect(result.plan).toEqual('free');
      expect(result.status).toEqual('ACTIVE');
      expect(result.features).toEqual(['STORY_GENERATION']);
      expect(result.limits['STORIES_PER_MONTH']).toEqual(0);
      expect(result.limits['STORIES_PER_DAY']).toEqual(0);
      expect(result.limits['ILLUSTRATIONS_PER_MONTH']).toEqual(0);
    });
  });`;

let startIdx = content.indexOf(`    it('6. Expired paid subscription behavior`);
let endIdx = content.indexOf(`describe('Fallback Story Quota & Admin Bypass Checks', () => {`);

if (startIdx !== -1 && endIdx !== -1) {
    content = content.substring(0, startIdx) + replacement + '\n\n  ' + content.substring(endIdx);
    fs.writeFileSync('src/modules/subscriptions/subscriptions.service.spec.ts', content, 'utf8');
}
