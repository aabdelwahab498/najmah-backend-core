import { Test, TestingModule } from '@nestjs/testing';
import { SubscriptionsController } from './subscriptions.controller.js';
import { SubscriptionsService } from './subscriptions.service.js';

describe('SubscriptionsController', () => {
  let controller: SubscriptionsController;
  let service: SubscriptionsService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [SubscriptionsController],
      providers: [
        {
          provide: SubscriptionsService,
          useValue: {
            getUserSubscription: jest.fn(),
          },
        },
      ],
    }).compile();

    controller = module.get<SubscriptionsController>(SubscriptionsController);
    service = module.get<SubscriptionsService>(SubscriptionsService);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  describe('getSubscription', () => {
    it('should return subscription details', async () => {
      const mockSub = { plan: 'PREMIUM', status: 'ACTIVE', features: [], limits: {} };
      jest.spyOn(service, 'getUserSubscription').mockResolvedValue(mockSub);

      const result = await controller.getSubscription({ id: 'user-1' } as any);
      expect(result).toEqual(mockSub);
    });
  });

  describe('getFeatures', () => {
    it('should return a boolean map of features with AUDIO_NARRATION absent (false)', async () => {
      const mockSub = {
        plan: 'FREE',
        status: 'ACTIVE',
        features: ['STORY_GENERATION', 'ILLUSTRATION_GENERATION'],
        limits: {},
      };
      jest.spyOn(service, 'getUserSubscription').mockResolvedValue(mockSub);

      const result = await controller.getFeatures({ id: 'user-1' } as any);
      expect(result).toEqual({
        STORY_GENERATION: true,
        ILLUSTRATION_GENERATION: true,
        PDF_EXPORT: false,
        REGENERATE_ILLUSTRATION: false,
        AUDIO_NARRATION: false,
      });
    });

    it('should return AUDIO_NARRATION=true when present in canonical features, preserving others', async () => {
      const mockSub = {
        plan: 'free', // testing that tier doesn't matter
        status: 'ACTIVE',
        features: ['STORY_GENERATION', 'AUDIO_NARRATION'],
        limits: {},
      };
      jest.spyOn(service, 'getUserSubscription').mockResolvedValue(mockSub);

      const result = await controller.getFeatures({ id: 'user-1' } as any);
      expect(result).toEqual({
        STORY_GENERATION: true,
        ILLUSTRATION_GENERATION: false,
        PDF_EXPORT: false,
        REGENERATE_ILLUSTRATION: false,
        AUDIO_NARRATION: true,
      });
      // getUserSubscription is the canonical source
      expect(service.getUserSubscription).toHaveBeenCalledWith('user-1');
    });

    it('should include arbitrary non-core features returned by the DB', async () => {
      const mockSub = {
        plan: 'PREMIUM',
        status: 'ACTIVE',
        features: ['STORY_GENERATION', 'NEW_FUTURE_FEATURE'],
        limits: {},
      };
      jest.spyOn(service, 'getUserSubscription').mockResolvedValue(mockSub);

      const result = await controller.getFeatures({ id: 'user-1' } as any);
      expect(result.STORY_GENERATION).toBe(true);
      expect(result.NEW_FUTURE_FEATURE).toBe(true);
      expect(result.AUDIO_NARRATION).toBe(false);
    });
  });
});
