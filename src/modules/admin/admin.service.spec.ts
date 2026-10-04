import { Test, TestingModule } from '@nestjs/testing';
import { AdminService } from './admin.service.js';
import { SupabaseService } from '../../supabase/supabase.service.js';
import { RequestContext } from '../../common/middleware/request-context.js';

describe('AdminService', () => {
  let service: AdminService;
  let supabaseService: SupabaseService;

  const createMockChain = (resolvedValue: any) => {
    const chain: any = {
      from: jest.fn(() => chain),
      select: jest.fn(() => chain),
      eq: jest.fn(() => chain),
      neq: jest.fn(() => chain),
      ilike: jest.fn(() => chain),
      gte: jest.fn(() => chain),
      in: jest.fn(() => chain),
      then: jest.fn((resolve) => resolve(resolvedValue)),
    };
    return chain;
  };

  const mockSupabaseClient = {
    from: jest.fn(),
    rpc: jest.fn(),
  };

  const mockSupabaseService = {
    getUserClient: jest.fn().mockReturnValue(mockSupabaseClient),
    getAdminClient: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AdminService,
        { provide: SupabaseService, useValue: mockSupabaseService },
      ],
    }).compile();

    service = module.get<AdminService>(AdminService);
    supabaseService = module.get<SupabaseService>(SupabaseService);
  });

  describe('Admin Data Access Convergence (FH-001A2)', () => {
    it('1. Admin dashboard with authenticated Admin context -> succeeds', async () => {
      jest.spyOn(RequestContext, 'authToken', 'get').mockReturnValue('mock-token');

      mockSupabaseClient.from
        .mockReturnValueOnce(createMockChain({ count: 10, data: null, error: null })) // profiles 1
        .mockReturnValueOnce(createMockChain({ count: 10, data: null, error: null })) // profiles 2
        .mockReturnValueOnce(createMockChain({ count: 5, data: null, error: null })) // user_subscriptions 1
        .mockReturnValueOnce(createMockChain({ count: 3, data: null, error: null })) // user_subscriptions 2
        .mockReturnValueOnce(createMockChain({ count: null, data: [{ amount: 10 }], error: null })) // payments
        .mockReturnValueOnce(createMockChain({ count: 1, data: null, error: null })) // stories
        .mockReturnValueOnce(createMockChain({ count: 2, data: null, error: null })) // illustrations
        .mockReturnValueOnce(createMockChain({ count: 3, data: null, error: null })) // pdf
        .mockReturnValueOnce(createMockChain({ count: null, data: [{ estimated_cost: 5 }], error: null })); // ai_usage_costs
      
      const result = await service.getDashboardOverview();
      
      expect(result).toBeDefined();
      expect(supabaseService.getUserClient).toHaveBeenCalledWith('mock-token');
      expect(supabaseService.getAdminClient).not.toHaveBeenCalled();
    });

    it('2. missing RequestContext.authToken fails closed', async () => {
      jest.spyOn(RequestContext, 'authToken', 'get').mockReturnValue(undefined);
      await expect(service.getDashboardOverview()).rejects.toThrow('Unauthorized Admin access');
    });

    it('3. getAdminClient() is NOT required by dashboard', async () => {
      jest.spyOn(RequestContext, 'authToken', 'get').mockReturnValue('mock-token');
      
      mockSupabaseClient.from.mockReturnValue(createMockChain({ count: 0, data: [], error: null }));
      await service.getDashboardOverview();
      expect(supabaseService.getAdminClient).not.toHaveBeenCalled();
    });

    it('4. Admin analytics uses user-scoped client', async () => {
      jest.spyOn(RequestContext, 'authToken', 'get').mockReturnValue('mock-token');
      mockSupabaseClient.from.mockReturnValue(createMockChain({ data: [], error: null }));

      await service.getUsersAnalytics();
      expect(supabaseService.getUserClient).toHaveBeenCalledWith('mock-token');
    });

    it('5. Admin subscriptions uses user-scoped client where appropriate', async () => {
      jest.spyOn(RequestContext, 'authToken', 'get').mockReturnValue('mock-token');
      mockSupabaseClient.from.mockReturnValue(createMockChain({ data: [], error: null }));

      await service.getSubscriptionsAnalytics();
      expect(supabaseService.getUserClient).toHaveBeenCalledWith('mock-token');
    });

    it('6. /admin/users does not crash if service_role is absent (returns mapped users without email)', async () => {
      jest.spyOn(RequestContext, 'authToken', 'get').mockReturnValue('mock-token');
      
      mockSupabaseClient.from.mockReturnValue(createMockChain({
        data: [{ id: '1', display_name: 'Test', created_at: '2026-01-01' }],
        error: null,
      }));

      const result = await service.getUsersAnalytics();
      expect(result.users[0]).toEqual({
        id: '1',
        full_name: 'Test',
        email: null,
        created_at: '2026-01-01',
        role: null,
      });
    });

    it('7. DB/RLS query failure fails safely', async () => {
      jest.spyOn(RequestContext, 'authToken', 'get').mockReturnValue('mock-token');
      
      mockSupabaseClient.from.mockReturnValue(createMockChain({ data: null, error: { message: 'RLS denied' } }));

      await expect(service.getUsersAnalytics()).rejects.toThrow('Failed to fetch users');
    });

    describe('assignPaidPlan', () => {
      it('should return successfully when RPC succeeds', async () => {
        const mockData = {
          user_id: '123',
          previous_plan: 'free',
          plan: 'parent',
          status: 'active',
          changed: true,
          assignment_ref: 'ref-123'
        };
        mockSupabaseClient.rpc.mockResolvedValueOnce({ data: mockData, error: null });

        const result = await service.assignPaidPlan('123', 'parent');
        expect(result).toEqual({
          userId: '123',
          previousPlan: 'free',
          plan: 'parent',
          status: 'active',
          changed: true,
          assignmentRef: 'ref-123'
        });
        expect(mockSupabaseClient.rpc).toHaveBeenCalledWith('admin_assign_paid_plan', {
          _user_id: '123',
          _plan_tier: 'parent'
        });
      });

      it('should handle Paddle error', async () => {
        mockSupabaseClient.rpc.mockResolvedValueOnce({ data: null, error: { message: 'paddle managed account' } });
        await expect(service.assignPaidPlan('123', 'parent')).rejects.toThrow('Cannot manage Paddle-managed accounts');
      });

      it('should handle missing user error', async () => {
        mockSupabaseClient.rpc.mockResolvedValueOnce({ data: null, error: { message: 'missing user' } });
        await expect(service.assignPaidPlan('123', 'parent')).rejects.toThrow('User not found');
      });

      it('should handle inactive plan error', async () => {
        mockSupabaseClient.rpc.mockResolvedValueOnce({ data: null, error: { message: 'inactive plan' } });
        await expect(service.assignPaidPlan('123', 'parent')).rejects.toThrow('Inactive plan');
      });
    });
  });
});
