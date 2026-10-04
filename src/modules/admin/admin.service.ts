import { Injectable, Logger, HttpException, HttpStatus } from '@nestjs/common';
import { SupabaseService } from '../../supabase/supabase.service.js';
import { RequestContext } from '../../common/middleware/request-context.js';

@Injectable()
export class AdminService {
  private readonly logger = new Logger(AdminService.name);

  constructor(private readonly supabaseService: SupabaseService) {}

  private getAuthenticatedAdminClient() {
    const token = RequestContext.authToken;
    if (!token) {
      this.logger.error('Missing authToken in RequestContext');
      throw new Error('Unauthorized Admin access');
    }
    return this.supabaseService.getUserClient(token);
  }

  async getDashboardOverview() {
    const supabase = this.getAuthenticatedAdminClient();

    // In a real scenario you would optimize these queries using counts and aggregates
    // For this prototype we will do count queries where possible
    const [
      { count: totalUsers },
      { count: newUsersThisMonth },
      { count: freeSubscriptions },
      { count: premiumSubscriptions },
      { data: payments },
      { count: storiesGenerated },
      { count: illustrationsGenerated },
      { count: pdfExports },
      { data: aiCosts }
    ] = await Promise.all([
      supabase.from('profiles').select('*', { count: 'exact', head: true }),
      supabase.from('profiles').select('*', { count: 'exact', head: true }).gte('created_at', new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString()),
      supabase.from('user_subscriptions').select('*', { count: 'exact', head: true }).eq('plan_tier', 'free'),
      supabase.from('user_subscriptions').select('*', { count: 'exact', head: true }).neq('plan_tier', 'free').ilike('status', 'active'),
      supabase.from('payment_transactions').select('amount').eq('status', 'SUCCESS').gte('created_at', new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString()),
      supabase.from('usage_events').select('*', { count: 'exact', head: true }).eq('event_type', 'STORY_CREATED'),
      supabase.from('usage_events').select('*', { count: 'exact', head: true }).eq('event_type', 'ILLUSTRATION_JOB_STARTED'),
      supabase.from('usage_events').select('*', { count: 'exact', head: true }).eq('event_type', 'PDF_EXPORTED'),
      supabase.from('ai_usage_costs').select('estimated_cost')
    ]);

    const monthlyRevenue = (payments || []).reduce((acc, curr) => acc + (Number(curr.amount) || 0), 0);
    const totalAiCost = (aiCosts || []).reduce((acc, curr) => acc + (Number(curr.estimated_cost) || 0), 0);

    return {
      users: {
        total: totalUsers || 0,
        newThisMonth: newUsersThisMonth || 0,
      },
      subscriptions: {
        free: freeSubscriptions || 0,
        premium: premiumSubscriptions || 0,
      },
      revenue: {
        monthly: monthlyRevenue,
      },
      usage: {
        stories: storiesGenerated || 0,
        illustrations: illustrationsGenerated || 0,
        pdfExports: pdfExports || 0,
      },
      costs: {
        totalAiCost,
      }
    };
  }

  async getUsersAnalytics() {
    const supabase = this.getAuthenticatedAdminClient();
    
    const isProduction = process.env.NODE_ENV === 'production';
    const supabaseUrl = process.env.SUPABASE_URL || '';
    if (!isProduction && supabaseUrl.includes('example.supabase.co')) {
      return { total: 0, users: [] };
    }

    const { data: users, error } = await supabase
      .from('profiles')
      // Removed full_name, email, role because they do not exist in the public.profiles schema
      // and we cannot use auth.admin.listUsers() without a service_role key.
      .select('id, display_name, created_at');

    if (error) {
      this.logger.error(`Error fetching users: ${error.message}`);
      throw new Error('Failed to fetch users');
    }

    // Map to preserve the response contract as best as possible, leaving unavailable fields explicitly null
    const mappedUsers = (users || []).map(u => ({
      id: u.id,
      full_name: u.display_name,
      email: null, // Unavailable without service_role or a security definer RPC
      created_at: u.created_at,
      role: null, // Left null to avoid expensive secondary lookups for now
    }));

    return {
      total: mappedUsers.length,
      users: mappedUsers,
    };
  }

  async getSubscriptionsAnalytics() {
    const supabase = this.getAuthenticatedAdminClient();

    const { data: subscriptions, error } = await supabase
      .from('user_subscriptions')
      .select('id, user_id, plan_tier, status, expires_at, created_at');
    
    if (error) {
      this.logger.error(`Error fetching subscriptions: ${error.message}`);
      throw new Error('Failed to fetch subscriptions');
    }

    const active = subscriptions?.filter(s => s.status === 'ACTIVE').length || 0;
    const cancelled = subscriptions?.filter(s => s.status === 'CANCELLED').length || 0;

    return {
      active,
      cancelled,
      total: subscriptions?.length || 0,
      subscriptions: subscriptions || [],
    };
  }

  async getAiUsageAnalytics() {
    const supabase = this.getAuthenticatedAdminClient();

    const [
      { count: stories },
      { count: illustrations },
      { count: pdfExports },
      { data: creditTransactions }
    ] = await Promise.all([
      supabase.from('usage_events').select('*', { count: 'exact', head: true }).eq('event_type', 'STORY_CREATED'),
      supabase.from('usage_events').select('*', { count: 'exact', head: true }).eq('event_type', 'ILLUSTRATION_JOB_STARTED'),
      supabase.from('usage_events').select('*', { count: 'exact', head: true }).eq('event_type', 'PDF_EXPORTED'),
      supabase.from('credit_transactions').select('amount').in('transaction_type', ['STORY_GENERATION', 'ILLUSTRATION_GENERATION', 'PDF_EXPORT'])
    ]);

    const creditsConsumed = (creditTransactions || []).reduce((acc, curr) => acc + Math.abs(curr.amount || 0), 0);

    return {
      storiesGenerated: stories || 0,
      illustrationsGenerated: illustrations || 0,
      pdfExports: pdfExports || 0,
      creditsConsumed,
    };
  }

  async assignPaidPlan(userId: string, planTier: string) {
    const supabase = this.getAuthenticatedAdminClient();

    const { data, error } = await supabase.rpc('admin_assign_paid_plan', {
      _user_id: userId,
      _plan_tier: planTier
    });

    if (error) {
      this.logger.error(`RPC admin_assign_paid_plan failed: ${error.message} (userId: ${userId}, planTier: ${planTier})`);
      if (error.message?.includes('Paddle') || error.message?.includes('paddle')) {
        throw new HttpException('Cannot manage Paddle-managed accounts', HttpStatus.BAD_REQUEST);
      }
      if (error.message?.includes('not found') || error.message?.includes('missing user')) {
        throw new HttpException('User not found', HttpStatus.NOT_FOUND);
      }
      if (error.message?.includes('inactive plan')) {
        throw new HttpException('Inactive plan', HttpStatus.BAD_REQUEST);
      }
      // Permission issues / unknown
      throw new HttpException(error.message, HttpStatus.INTERNAL_SERVER_ERROR);
    }

    return {
      userId: data.user_id,
      previousPlan: data.previous_plan,
      plan: data.plan,
      status: data.status,
      changed: data.changed,
      assignmentRef: data.assignment_ref
    };
  }
}
