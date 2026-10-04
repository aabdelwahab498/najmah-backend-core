// backend-core/src/modules/media/audio.service.spec.ts
import { Test, TestingModule } from '@nestjs/testing';
import { AudioService } from './audio.service.js';
import { SupabaseService } from '../../supabase/supabase.service.js';
import { AudioProviderFactory } from './providers/audio/audio-provider.factory.js';
import { NotFoundException, ForbiddenException } from '@nestjs/common';
import { MetricsService } from '../metrics/metrics.service.js';
import { SubscriptionsService } from '../subscriptions/subscriptions.service.js';

describe('AudioService', () => {
  let service: AudioService;
  let supabaseService: SupabaseService;
  let providerFactory: AudioProviderFactory;
  let subscriptionsService: SubscriptionsService;

  const mockSupabaseClient = {
    from: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    or: jest.fn().mockReturnThis(),
    eq: jest.fn().mockReturnThis(),
    order: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    maybeSingle: jest.fn().mockReturnThis(),
    insert: jest.fn().mockReturnThis(),
    update: jest.fn().mockReturnThis(),
    delete: jest.fn().mockReturnThis(),
    single: jest.fn().mockReturnThis(),
  };

  const mockAudioProvider = {
    name: 'mock-audio',
    generate: jest.fn().mockResolvedValue('https://mock-url.mp3'),
  };

  const mockProviderFactory = {
    getProvider: jest.fn().mockReturnValue(mockAudioProvider),
  };

  const mockSubscriptionsService = {
    canAccessFeature: jest.fn().mockResolvedValue({ allowed: true }),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AudioService,
        {
          provide: SupabaseService,
          useValue: {
            getAdminClient: jest.fn().mockReturnValue(mockSupabaseClient),
            getUserClient: jest.fn().mockReturnValue(mockSupabaseClient),
          },
        },
        {
          provide: AudioProviderFactory,
          useValue: mockProviderFactory,
        },
        {
          provide: MetricsService,
          useValue: {
            observeFileProcessingDuration: jest.fn(),
          },
        },
        {
          provide: SubscriptionsService,
          useValue: mockSubscriptionsService,
        },
      ],
    }).compile();

    service = module.get<AudioService>(AudioService);
    supabaseService = module.get<SupabaseService>(SupabaseService);
    providerFactory = module.get<AudioProviderFactory>(AudioProviderFactory);
    subscriptionsService = module.get<SubscriptionsService>(SubscriptionsService);

    jest.clearAllMocks();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('generateNarration', () => {
    it('should throw NotFoundException if story does not exist', async () => {
      mockSupabaseClient.maybeSingle.mockResolvedValue({
        data: null,
        error: null,
      });

      await expect(service.generateNarration('invalid-id')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('should create a new pending media request if none exists and run background processing', async () => {
      const storyData = {
        id: 'story-1',
        pages: [{ text: 'Once upon a time' }],
        language: 'en',
      };

      mockSupabaseClient.maybeSingle
        .mockResolvedValueOnce({ data: storyData, error: null }) // ai_story_history table
        .mockResolvedValueOnce({ data: { user_id: 'u1', language: 'en' }, error: null }) // story_requests table
        .mockResolvedValueOnce({ data: null, error: null }); // story_media check

      mockSupabaseClient.single.mockResolvedValueOnce({
        data: { id: 'media-1', status: 'PENDING' },
        error: null,
      });

      const result = await service.generateNarration('story-1');

      expect(result).toEqual({ mediaId: 'media-1', status: 'PENDING' });
      expect(mockSupabaseClient.insert).toHaveBeenCalledWith(
        expect.objectContaining({
          story_id: 'story-1',
          type: 'AUDIO',
          status: 'PENDING',
        }),
      );

      // Verify background task starts and calls provider
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(mockAudioProvider.generate).toHaveBeenCalledWith('story-1', {
        text: 'Once upon a time',
        language: 'en',
        voice: 'en-US-AriaNeural',
      });
    });

    it('should use en-US-GuyNeural for wizard character', async () => {
      mockSupabaseClient.maybeSingle
        .mockResolvedValueOnce({ data: { id: 'story-1', pages: ['Hello'] }, error: null })
        .mockResolvedValueOnce({ data: { user_id: 'u1', language: 'en' }, error: null }) // story_requests
        .mockResolvedValueOnce({ data: null, error: null }); // existingMedia
      mockSupabaseClient.single.mockResolvedValueOnce({ data: { id: 'm-1' }, error: null });

      await service.generateNarration('story-1', { character: 'wizard' });
      await new Promise(r => setTimeout(r, 10));

      expect(mockAudioProvider.generate).toHaveBeenCalledWith('story-1', {
        text: 'Hello',
        language: 'en',
        voice: 'en-US-GuyNeural',
      });
      // Verify metadata write
      expect(mockSupabaseClient.insert).toHaveBeenCalledWith(expect.objectContaining({
        metadata: expect.objectContaining({ voice: 'en-US-GuyNeural', character: 'wizard' })
      }));
    });

    it('should use en-US-AriaNeural for fairy, dragon, robot, alien', async () => {
      const cases = ['fairy', 'dragon', 'robot', 'alien', 'unknown'];
      for (const char of cases) {
        jest.clearAllMocks();
        mockSupabaseClient.maybeSingle
          .mockResolvedValueOnce({ data: { id: 'story-1', pages: ['Hello'] }, error: null })
          .mockResolvedValueOnce({ data: { user_id: 'u1', language: 'en' }, error: null }) // story_requests
          .mockResolvedValueOnce({ data: null, error: null }); // existingMedia
        mockSupabaseClient.single.mockResolvedValueOnce({ data: { id: 'm-1' }, error: null });

        await service.generateNarration('story-1', { character: char });
        await new Promise(r => setTimeout(r, 10));

        expect(mockAudioProvider.generate).toHaveBeenCalledWith('story-1', {
          text: 'Hello',
          language: 'en',
          voice: 'en-US-AriaNeural',
        });
      }
    });

    it('should preserve explicit supported voice', async () => {
      jest.clearAllMocks();
      mockSupabaseClient.maybeSingle
        .mockResolvedValueOnce({ data: { id: 'story-1', pages: ['Hello'] }, error: null })
        .mockResolvedValueOnce({ data: { user_id: 'u1', language: 'en' }, error: null }) // story_requests
        .mockResolvedValueOnce({ data: null, error: null }); // existingMedia
      mockSupabaseClient.single.mockResolvedValueOnce({ data: { id: 'm-1' }, error: null });

      await service.generateNarration('story-1', { voice: 'en-US-JennyNeural', character: 'wizard' });
      await new Promise(r => setTimeout(r, 10));

      expect(mockAudioProvider.generate).toHaveBeenCalledWith('story-1', {
        text: 'Hello',
        language: 'en',
        voice: 'en-US-JennyNeural',
      });
    });

    it('should fallback to character/default if explicit voice is invalid', async () => {
      jest.clearAllMocks();
      mockSupabaseClient.maybeSingle
        .mockResolvedValueOnce({ data: { id: 'story-1', pages: ['Hello'] }, error: null })
        .mockResolvedValueOnce({ data: { user_id: 'u1', language: 'en' }, error: null }) // story_requests
        .mockResolvedValueOnce({ data: null, error: null }); // existingMedia
      mockSupabaseClient.single.mockResolvedValueOnce({ data: { id: 'm-1' }, error: null });

      await service.generateNarration('story-1', { voice: 'invalid-voice', character: 'wizard' });
      await new Promise(r => setTimeout(r, 10));

      expect(mockAudioProvider.generate).toHaveBeenCalledWith('story-1', {
        text: 'Hello',
        language: 'en',
        voice: 'en-US-GuyNeural', // fallback to wizard
      });
    });

    it('retry should reuse stored voice from metadata if no options passed', async () => {
      jest.clearAllMocks();
      mockSupabaseClient.maybeSingle
        .mockResolvedValueOnce({ data: { id: 'story-1', pages: ['Hello'] }, error: null })
        .mockResolvedValueOnce({ data: { user_id: 'u1', language: 'en' }, error: null }) // story_requests
        .mockResolvedValueOnce({ 
          data: { id: 'm-1', status: 'FAILED', metadata: { voice: 'en-GB-SoniaNeural', character: 'fairy' } }, 
          error: null 
        });

      await service.retryNarration('story-1'); // empty body
      await new Promise(r => setTimeout(r, 10));

      expect(mockAudioProvider.generate).toHaveBeenCalledWith('story-1', {
        text: 'Hello',
        language: 'en',
        voice: 'en-GB-SoniaNeural',
      });
    });

    it('should reject generation and not call provider if user lacks AUDIO_NARRATION entitlement', async () => {
      jest.clearAllMocks();
      mockSupabaseClient.maybeSingle
        .mockResolvedValueOnce({ data: { id: 'story-1', pages: ['Hello'] }, error: null })
        .mockResolvedValueOnce({ data: { user_id: 'u1', language: 'en' }, error: null }); // story_requests
      
      mockSubscriptionsService.canAccessFeature.mockResolvedValueOnce({ allowed: false, reason: 'Plan does not include audio' });

      await expect(service.generateNarration('story-1')).rejects.toThrow(ForbiddenException);
      
      expect(mockSubscriptionsService.canAccessFeature).toHaveBeenCalledWith('u1', 'AUDIO_NARRATION');
      expect(mockSupabaseClient.insert).not.toHaveBeenCalled();
      expect(mockSupabaseClient.update).not.toHaveBeenCalled();
      expect(mockAudioProvider.generate).not.toHaveBeenCalled();
    });

    it('should reject retry and not call provider if user lacks AUDIO_NARRATION entitlement', async () => {
      jest.clearAllMocks();
      mockSupabaseClient.maybeSingle
        .mockResolvedValueOnce({ data: { id: 'story-1', pages: ['Hello'] }, error: null })
        .mockResolvedValueOnce({ data: { user_id: 'u1', language: 'en' }, error: null }); // story_requests
      
      mockSubscriptionsService.canAccessFeature.mockResolvedValueOnce({ allowed: false });

      await expect(service.retryNarration('story-1')).rejects.toThrow(ForbiddenException);
      
      expect(mockSubscriptionsService.canAccessFeature).toHaveBeenCalledWith('u1', 'AUDIO_NARRATION');
      expect(mockSupabaseClient.insert).not.toHaveBeenCalled();
      expect(mockAudioProvider.generate).not.toHaveBeenCalled();
    });

    it('should preserve voice and character metadata on provider failure', async () => {
      jest.clearAllMocks();
      mockSupabaseClient.maybeSingle
        .mockResolvedValueOnce({ data: { id: 'story-1', pages: ['Hello'] }, error: null })
        .mockResolvedValueOnce({ data: { user_id: 'u1', language: 'en' }, error: null })
        .mockResolvedValueOnce({ data: null, error: null }); // no existing media

      mockSupabaseClient.single.mockResolvedValueOnce({ data: { id: 'm-1' }, error: null });
      mockAudioProvider.generate.mockRejectedValueOnce(new Error('TTS failed'));

      await service.generateNarration('story-1', { character: 'wizard' });
      await new Promise(r => setTimeout(r, 10)); // wait for background

      expect(mockSupabaseClient.update).toHaveBeenCalledWith(expect.objectContaining({
        status: 'FAILED',
        metadata: { voice: 'en-US-GuyNeural', character: 'wizard', error: 'TTS failed' }
      }));
    });
  });


  describe('getNarration', () => {
    it('should return COMPLETED and url if story has audio_url', async () => {
      mockSupabaseClient.maybeSingle
        .mockResolvedValueOnce({ data: { id: 'story-1', audio_url: 'https://test.mp3' }, error: null }) // ai_story_history hit
        .mockResolvedValueOnce({ data: { user_id: 'u1', language: 'en' }, error: null }); // story_requests

      const result = await service.getNarration('story-1');
      expect(result).toEqual({
        status: 'COMPLETED',
        audioUrl: 'https://test.mp3',
      });
    });

    it('should check story_media status if no audio_url exists', async () => {
      mockSupabaseClient.maybeSingle
        .mockResolvedValueOnce({ data: { id: 'story-1', audio_url: null, pages: [] }, error: null }) // ai_story_history
        .mockResolvedValueOnce({ data: { user_id: 'u1', language: 'en' }, error: null }) // story_requests
        .mockResolvedValueOnce({ data: { status: 'PROCESSING' }, error: null }); // story_media status

      const result = await service.getNarration('story-1');
      expect(result).toEqual({
        status: 'PROCESSING',
        audioUrl: null,
        error: null,
      });
    });
  });

  describe('deleteNarration', () => {
    it('should clear DB column and delete media record', async () => {
      mockSupabaseClient.update.mockReturnThis();
      mockSupabaseClient.eq.mockResolvedValueOnce({ error: null });
      mockSupabaseClient.delete.mockReturnThis();

      const result = await service.deleteNarration('story-1');
      expect(result).toEqual({ success: true });
      expect(mockSupabaseClient.update).toHaveBeenCalledWith(
        expect.objectContaining({ audio_url: null }),
      );
      expect(mockSupabaseClient.delete).toHaveBeenCalled();
    });
  });

  describe('synthesizeTts', () => {
    it('should invoke narrate-story edge function if user has entitlement', async () => {
      const mockInvoke = jest.fn().mockResolvedValueOnce({
        data: { audioContent: 'base64audio' },
        error: null,
      });
      jest.spyOn(supabaseService, 'getUserClient').mockReturnValue({
        functions: { invoke: mockInvoke },
      } as any);

      mockSubscriptionsService.canAccessFeature.mockResolvedValueOnce({ allowed: true });

      const result = await service.synthesizeTts('hello', 'en', 'narrator', undefined, 'user-1');

      expect(mockInvoke).toHaveBeenCalledWith('narrate-story', {
        body: { text: 'hello', language: 'en', character: 'narrator' },
        headers: {},
      });
      expect(result).toEqual({ audioContent: 'base64audio' });
    });

    it('should reject tts generation if user lacks AUDIO_NARRATION entitlement', async () => {
      const mockInvoke = jest.fn();
      jest.spyOn(supabaseService, 'getUserClient').mockReturnValue({
        functions: { invoke: mockInvoke },
      } as any);

      mockSubscriptionsService.canAccessFeature.mockResolvedValueOnce({ allowed: false });

      await expect(service.synthesizeTts('hello', 'en', 'narrator', undefined, 'user-1')).rejects.toThrow(ForbiddenException);

      expect(mockSubscriptionsService.canAccessFeature).toHaveBeenCalledWith('user-1', 'AUDIO_NARRATION');
      expect(mockInvoke).not.toHaveBeenCalled();
    });
  });
});
