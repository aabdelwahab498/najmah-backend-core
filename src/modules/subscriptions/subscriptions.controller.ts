import { Controller, Get } from '@nestjs/common';
import {
  SubscriptionsService,
  UserSubscription,
  CORE_FEATURES,
} from './subscriptions.service.js';
import { CurrentUser } from '../rbac/decorators/current-user.decorator.js';
import type { UserContext } from '../rbac/interfaces/user-context.interface.js';

@Controller('users/me')
export class SubscriptionsController {
  constructor(private readonly subscriptionsService: SubscriptionsService) {}

  @Get('subscription')
  async getSubscription(
    @CurrentUser() user: UserContext,
  ): Promise<UserSubscription> {
    return this.subscriptionsService.getUserSubscription(user.id);
  }

  @Get('features')
  async getFeatures(
    @CurrentUser() user: UserContext,
  ): Promise<Record<string, boolean>> {
    const sub = await this.subscriptionsService.getUserSubscription(user.id);
    const featureMap: Record<string, boolean> = {};

    // Initialize all core features to false to ensure a consistent response contract
    for (const f of CORE_FEATURES) {
      featureMap[f] = false;
    }

    // Set granted features from the canonical subscription response to true
    for (const f of sub.features) {
      featureMap[f] = true;
    }

    return featureMap;
  }
}
