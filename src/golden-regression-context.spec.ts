import { RequestContext } from './common/middleware/request-context.js';
import { SupabaseService } from './supabase/supabase.service.js';
import { ConfigService } from '@nestjs/config';

describe('Golden Regression Tests - Additional', () => {
  let supabaseService: SupabaseService;
  let mockConfigService: jest.Mocked<ConfigService>;
  
  beforeEach(() => {
    mockConfigService = {
      get: jest.fn(),
      getOrThrow: jest.fn((key) => {
        if (key === 'SUPABASE_URL') return 'http://localhost';
        if (key === 'SUPABASE_ANON_KEY') return 'anon';
        return undefined;
      }),
    } as any;
    
    supabaseService = new SupabaseService(mockConfigService);
    // Mock getWorkerClient to avoid actual Supabase initialization errors in tests
    jest.spyOn(supabaseService, 'getWorkerClient').mockReturnValue('mock-worker-client' as any);
  });

  describe('5 & 8. getUserClient() context resolution', () => {
    it('returns worker client when isWorkerContext is true', () => {
      RequestContext.run({ isWorkerContext: true } as any, () => {
        const client = supabaseService.getUserClient();
        expect(client).toBe('mock-worker-client');
      });
    });

    it('returns user JWT client when in HTTP context', () => {
      RequestContext.run({ authToken: 'mock-jwt' } as any, () => {
        const client = supabaseService.getUserClient();
        expect(client).not.toBe('mock-worker-client');
      });
    });
  });

  describe('9. API startup without service role', () => {
    it('initializes without throwing if SUPABASE_SERVICE_ROLE_KEY is absent', () => {
      expect(() => new SupabaseService(mockConfigService)).not.toThrow();
    });
  });

  describe('10. Worker privileged operations fail closed', () => {
    it('throws when getAdminClient is called without service key', () => {
      const service = new SupabaseService(mockConfigService);
      expect(() => service.getAdminClient()).toThrow(/SUPABASE_SERVICE_ROLE_KEY is not configured/);
    });
  });
});
