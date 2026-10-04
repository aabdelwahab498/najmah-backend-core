import { Test, TestingModule } from '@nestjs/testing';
import { AdminController } from './admin.controller.js';
import { AdminService } from './admin.service.js';
import { RolesGuard } from '../rbac/guards/roles.guard.js';
import { Reflector } from '@nestjs/core';
import { RbacService } from '../rbac/rbac.service.js';
import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Role } from '../rbac/enums/role.enum.js';
import { ROLES_KEY } from '../rbac/decorators/roles.decorator.js';
import type { UserContext } from '../rbac/interfaces/user-context.interface.js';
import { SupabaseService } from '../../supabase/supabase.service.js';
import { ConfigService } from '@nestjs/config';
import { AuthGuard } from '../../auth/auth.guard.js';
import { RequestContext } from '../../common/middleware/request-context.js';

describe('AdminController RBAC Integration', () => {
  let controller: AdminController;
  let rbacService: jest.Mocked<RbacService>;
  let rolesGuard: RolesGuard;
  let authGuard: AuthGuard;

  const mockAdminService = {
    getDashboardOverview: jest.fn().mockResolvedValue({ users: 10 }),
  };

  const mockSupabaseService = {
    verifyToken: jest.fn(),
  };
  
  const mockConfigService = {
    get: jest.fn(),
  };

  beforeEach(async () => {
    rbacService = {
      hasAnyRole: jest.fn(),
      buildUserContext: jest.fn(),
    } as any;

    const module: TestingModule = await Test.createTestingModule({
      controllers: [AdminController],
      providers: [
        { provide: AdminService, useValue: mockAdminService },
        { provide: RbacService, useValue: rbacService },
        { provide: SupabaseService, useValue: mockSupabaseService },
        { provide: ConfigService, useValue: mockConfigService },
        RolesGuard,
        AuthGuard,
        Reflector,
      ],
    }).compile();

    controller = module.get<AdminController>(AdminController);
    rolesGuard = module.get<RolesGuard>(RolesGuard);
    authGuard = module.get<AuthGuard>(AuthGuard);
  });

  const createMockContext = (user?: Partial<UserContext>): ExecutionContext => ({
    switchToHttp: () => ({
      getRequest: () => ({ user }),
    }),
    getHandler: () => AdminController.prototype.getDashboardOverview,
    getClass: () => AdminController,
  } as any);

  describe('1. unauthenticated -> 401 (AuthGuard)', () => {
    it('should throw 401 when missing token', async () => {
      const ctx = {
        switchToHttp: () => ({
          getRequest: () => ({ headers: {}, cookies: {} }),
        }),
        getHandler: () => AdminController.prototype.getDashboardOverview,
        getClass: () => AdminController,
      } as any;

      const reflector = new Reflector();
      jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(false);

      await expect(authGuard.canActivate(ctx)).rejects.toThrow('Missing authentication token');
    });
  });

  describe('2. normal user -> 403 (RolesGuard)', () => {
    it('should throw 403', () => {
      rbacService.hasAnyRole.mockReturnValue(false);
      const ctx = createMockContext({ roles: [Role.USER] });
      expect(() => rolesGuard.canActivate(ctx)).toThrow(ForbiddenException);
    });
  });

  describe('3. admin -> allowed (RolesGuard)', () => {
    it('should return true', () => {
      rbacService.hasAnyRole.mockReturnValue(true);
      const ctx = createMockContext({ roles: [Role.ADMIN] });
      expect(rolesGuard.canActivate(ctx)).toBe(true);
    });
  });

  describe('4. super_admin -> allowed where required (RolesGuard)', () => {
    it('should return true', () => {
      rbacService.hasAnyRole.mockReturnValue(true);
      const ctx = createMockContext({ roles: [Role.SUPER_ADMIN] });
      expect(rolesGuard.canActivate(ctx)).toBe(true);
    });
  });

  describe('5. missing role row -> denied', () => {
    it('should throw 403', () => {
      rbacService.hasAnyRole.mockReturnValue(false);
      const ctx = createMockContext({ roles: [] });
      expect(() => rolesGuard.canActivate(ctx)).toThrow(ForbiddenException);
    });
  });

  describe('6. role lookup failure -> fail closed', () => {
    it('should throw 403 when user context missing', () => {
      const ctx = createMockContext(undefined);
      expect(() => rolesGuard.canActivate(ctx)).toThrow(ForbiddenException);
    });
  });

  describe('7. stale/invalid role -> denied', () => {
    it('should throw 403', () => {
      rbacService.hasAnyRole.mockReturnValue(false);
      const ctx = createMockContext({ roles: ['invalid_role' as any] });
      expect(() => rolesGuard.canActivate(ctx)).toThrow(ForbiddenException);
    });
  });

  describe('8. role lookup uses authenticated user identity, not body/query input', () => {
    it('AuthGuard extracts identity from JWT and sets RequestContext before buildUserContext', async () => {
      const ctx = {
        switchToHttp: () => ({
          getRequest: () => ({
            headers: { authorization: 'Bearer VALID_TOKEN' },
            cookies: {},
          }),
        }),
        getHandler: () => AdminController.prototype.getDashboardOverview,
        getClass: () => AdminController,
      } as any;

      mockSupabaseService.verifyToken.mockResolvedValue({ id: 'user-id', email: 'test@example.com' });
      
      let tokenAtContextBuild: string | undefined = undefined;
      rbacService.buildUserContext.mockImplementation(async () => {
        tokenAtContextBuild = RequestContext.authToken;
        return { id: 'user-id', roles: [Role.USER], permissions: [] } as any;
      });

      await RequestContext.run({ requestId: 'test', traceId: 'test' }, async () => {
        await authGuard.canActivate(ctx);
        expect(tokenAtContextBuild).toBe('VALID_TOKEN');
      });
    });
  });

  describe('9. existing non-admin auth behavior remains unchanged', () => {
    it('should pass if route has no roles defined', () => {
      const ctx = {
        switchToHttp: () => ({
          getRequest: () => ({ user: { roles: [Role.USER] } }),
        }),
        getHandler: () => jest.fn(),
        getClass: () => jest.fn(),
      } as any;
      // Mock reflector to return empty
      const tempGuard = new RolesGuard({ getAllAndOverride: () => [] } as any, rbacService);
      expect(tempGuard.canActivate(ctx)).toBe(true);
    });
  });

  describe('10. dashboard overview controller succeeds when canonical admin role resolves', () => {
    it('should return dashboard data', async () => {
      const result = await controller.getDashboardOverview();
      expect(result).toEqual({ users: 10 });
      expect(mockAdminService.getDashboardOverview).toHaveBeenCalled();
    });
  });
});
