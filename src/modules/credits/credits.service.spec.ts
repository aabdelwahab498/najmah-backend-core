import { Test, TestingModule } from '@nestjs/testing';
import {
  BadRequestException,
  InternalServerErrorException,
} from '@nestjs/common';
import { CreditsService } from './credits.service.js';
import { SupabaseService } from '../../supabase/supabase.service.js';

describe('CreditsService', () => {
  let service: CreditsService;
  let mockSupabaseClient: any;
  let supabaseServiceMock: any;

  beforeEach(async () => {
    mockSupabaseClient = {
      from: jest.fn(),
      rpc: jest.fn(),
    };

    supabaseServiceMock = {
      getClient: jest.fn().mockReturnValue(mockSupabaseClient),
      getUserClient: jest.fn().mockReturnValue(mockSupabaseClient),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CreditsService,
        {
          provide: SupabaseService,
          useValue: supabaseServiceMock,
        },
      ],
    }).compile();

    service = module.get<CreditsService>(CreditsService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('user_credits balance 20 => getBalance returns 20', async () => {
    mockSupabaseClient.from.mockImplementation((table: string) => {
      if (table === 'user_credits') {
        return {
          select: jest.fn().mockReturnValue({
            eq: jest.fn().mockReturnValue({
              maybeSingle: jest.fn().mockResolvedValue({
                data: { balance: 20 },
                error: null,
              }),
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
    });

    const result = await service.getBalance('user-1');
    expect(supabaseServiceMock.getUserClient).toHaveBeenCalled();
    expect(result.balance).toBe(20);
  });

  it('canonical user_credits row takes precedence over illustration_credits fallback', async () => {
    const illustrationCreditsSpy = jest.fn();
    mockSupabaseClient.from.mockImplementation((table: string) => {
      if (table === 'user_credits') {
        return {
          select: jest.fn().mockReturnValue({
            eq: jest.fn().mockReturnValue({
              maybeSingle: jest.fn().mockResolvedValue({
                data: { balance: 20 },
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === 'illustration_credits') {
        illustrationCreditsSpy();
        return {
          select: jest.fn().mockReturnValue({
            eq: jest.fn().mockReturnValue({
              maybeSingle: jest.fn().mockResolvedValue({
                data: { balance: 5 },
                error: null,
              }),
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
    });

    const result = await service.getBalance('user-1');
    expect(result.balance).toBe(20);
    expect(illustrationCreditsSpy).not.toHaveBeenCalled();
  });

  it('canonical query error does NOT silently become balance 0', async () => {
    mockSupabaseClient.from.mockImplementation((table: string) => {
      if (table === 'user_credits') {
        return {
          select: jest.fn().mockReturnValue({
            eq: jest.fn().mockReturnValue({
              maybeSingle: jest.fn().mockResolvedValue({
                data: null,
                error: { message: 'RLS permission denied' },
              }),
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
    });

    await expect(service.getBalance('user-1')).rejects.toThrow(
      InternalServerErrorException,
    );
  });

  it('consume 1 changes 20 -> 19 exactly once', async () => {
    const txCheckMock = {
      select: jest.fn().mockReturnValue({
        eq: jest.fn().mockReturnValue({
          eq: jest.fn().mockReturnValue({
            eq: jest.fn().mockReturnValue({
              maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
            }),
          }),
        }),
      }),
      insert: jest.fn().mockResolvedValue({ error: null }),
    };

    const ucUpdateSpy = jest.fn().mockReturnValue({
      eq: jest.fn().mockResolvedValue({ error: null }),
    });

    const ucMock = {
      select: jest.fn().mockReturnValue({
        eq: jest.fn().mockReturnValue({
          maybeSingle: jest.fn().mockResolvedValue({
            data: { user_id: 'user-1', balance: 20 },
            error: null,
          }),
        }),
      }),
      update: ucUpdateSpy,
    };

    mockSupabaseClient.from.mockImplementation((table: string) => {
      if (table === 'credit_transactions') return txCheckMock;
      if (table === 'user_credits') return ucMock;
      return {
        select: jest.fn().mockReturnValue({
          eq: jest.fn().mockReturnValue({
            maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
          }),
        }),
      };
    });

    // Delete rpc to force manual fallback test
    delete mockSupabaseClient.rpc;

    await service.consumeCredits('user-1', 1, 'ILLUSTRATION_GENERATION', 'ref-100');

    expect(ucUpdateSpy).toHaveBeenCalledWith(
      expect.objectContaining({ balance: 19 }),
    );
    expect(txCheckMock.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: 'user-1',
        amount: -1,
        transaction_type: 'ILLUSTRATION_GENERATION',
        reference_id: 'ref-100',
      }),
    );
  });

  it('duplicate referenceId does not debit twice', async () => {
    const existingTxMock = {
      select: jest.fn().mockReturnValue({
        eq: jest.fn().mockReturnValue({
          eq: jest.fn().mockReturnValue({
            eq: jest.fn().mockReturnValue({
              maybeSingle: jest.fn().mockResolvedValue({
                data: { id: 'tx-existing' },
                error: null,
              }),
            }),
          }),
        }),
      }),
      insert: jest.fn(),
    };

    const ucUpdateSpy = jest.fn();

    mockSupabaseClient.from.mockImplementation((table: string) => {
      if (table === 'credit_transactions') return existingTxMock;
      if (table === 'user_credits') return { update: ucUpdateSpy };
      return {
        select: jest.fn().mockReturnValue({
          eq: jest.fn().mockReturnValue({
            maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
          }),
        }),
      };
    });

    // Delete rpc to force manual fallback test
    delete mockSupabaseClient.rpc;

    await service.consumeCredits('user-1', 1, 'ILLUSTRATION_GENERATION', 'ref-dup');

    expect(ucUpdateSpy).not.toHaveBeenCalled();
    expect(existingTxMock.insert).not.toHaveBeenCalled();
  });

  it('hasTransactionForReference correctly verifies existing ledger debit', async () => {
    mockSupabaseClient.from.mockImplementation((table: string) => {
      if (table === 'credit_transactions') {
        return {
          select: jest.fn().mockReturnValue({
            eq: jest.fn().mockReturnValue({
              eq: jest.fn().mockReturnValue({
                maybeSingle: jest.fn().mockResolvedValue({
                  data: { id: 'tx-123' },
                  error: null,
                }),
              }),
            }),
          }),
        };
      }
      return {};
    });

    const hasTx = await service.hasTransactionForReference('user-1', 'ref-123');
    expect(hasTx).toBe(true);
  });

  it('getUserCreditsBalance returns user_credits exclusively and never queries illustration_credits', async () => {
    const icSpy = jest.fn();
    mockSupabaseClient.from.mockImplementation((table: string) => {
      if (table === 'user_credits') {
        return {
          select: jest.fn().mockReturnValue({
            eq: jest.fn().mockReturnValue({
              maybeSingle: jest.fn().mockResolvedValue({ data: { balance: 42 }, error: null }),
            }),
          }),
        };
      }
      if (table === 'illustration_credits') {
        icSpy();
        return {};
      }
      return {};
    });

    const res = await service.getUserCreditsBalance('user-1');
    expect(res.balance).toBe(42);
    expect(icSpy).not.toHaveBeenCalled();
  });

  it('PDF_EXPORT debit consumes user_credits exclusively via RPC', async () => {
    mockSupabaseClient.rpc.mockResolvedValue({
      data: [{ success: true, new_balance: 4, message: 'Credits consumed successfully' }],
      error: null,
    });

    await service.consumeCredits('user-1', 1, 'PDF_EXPORT', 'story-pdf-1');

    expect(mockSupabaseClient.rpc).toHaveBeenCalledWith(
      'consume_user_credits',
      {
        p_user_id: 'user-1',
        p_amount: 1,
        p_type: 'PDF_EXPORT',
        p_reference_id: 'story-pdf-1',
      },
    );
  });

  it('PDF_EXPORT fails closed if RPC returns error', async () => {
    mockSupabaseClient.rpc.mockResolvedValue({
      data: null,
      error: { message: 'Database transaction failed' },
    });

    await expect(
      service.consumeCredits('user-1', 1, 'PDF_EXPORT', 'story-pdf-fail'),
    ).rejects.toThrow(InternalServerErrorException);
  });

  it('PDF_EXPORT fails closed if RPC returns success: false', async () => {
    mockSupabaseClient.rpc.mockResolvedValue({
      data: [{ success: false, new_balance: 0, message: 'Insufficient credit balance' }],
      error: null,
    });

    await expect(
      service.consumeCredits('user-1', 1, 'PDF_EXPORT', 'story-pdf-fail'),
    ).rejects.toThrow(BadRequestException);
  });

  it('PDF_EXPORT fails closed if client.rpc is missing', async () => {
    delete mockSupabaseClient.rpc;
    mockSupabaseClient.from.mockImplementation(() => ({
      select: jest.fn().mockReturnValue({
        eq: jest.fn().mockReturnValue({
          eq: jest.fn().mockReturnValue({
            eq: jest.fn().mockReturnValue({
              maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
            }),
          }),
        }),
      }),
    }));

    await expect(
      service.consumeCredits('user-1', 1, 'PDF_EXPORT', 'story-pdf-fail'),
    ).rejects.toThrow(InternalServerErrorException);
  });

  it('PDF_EXPORT fails with BadRequestException if user_credits balance is insufficient via RPC', async () => {
    mockSupabaseClient.rpc.mockResolvedValue({
      data: [{ success: false, new_balance: 0, message: 'Insufficient credit balance' }],
      error: null,
    });

    await expect(
      service.consumeCredits('user-1', 1, 'PDF_EXPORT', 'story-pdf-fail'),
    ).rejects.toThrow(BadRequestException);
  });
});
