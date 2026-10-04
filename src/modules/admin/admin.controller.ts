import { Controller, Get, Post, Param, Body, ParseUUIDPipe, ValidationPipe } from '@nestjs/common';
import { AdminService } from './admin.service.js';
import { Roles } from '../rbac/decorators/roles.decorator.js';
import { Role } from '../rbac/enums/role.enum.js';
import { AdminActivateSubscriptionDto } from './dto/admin-activate-subscription.dto.js';

@Controller('admin')
@Roles(Role.ADMIN, Role.SUPER_ADMIN)
export class AdminController {
  constructor(private readonly adminService: AdminService) {}

  @Get('dashboard/overview')
  async getDashboardOverview() {
    return this.adminService.getDashboardOverview();
  }

  @Get('users')
  async getUsersAnalytics() {
    return this.adminService.getUsersAnalytics();
  }

  @Get('subscriptions')
  async getSubscriptionsAnalytics() {
    return this.adminService.getSubscriptionsAnalytics();
  }

  @Get('usage')
  async getAiUsageAnalytics() {
    return this.adminService.getAiUsageAnalytics();
  }

  @Post('commerce/customers/:id/subscription/activate')
  async activateSubscription(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true })) body: AdminActivateSubscriptionDto
  ) {
    return this.adminService.assignPaidPlan(id, body.planId);
  }
}
