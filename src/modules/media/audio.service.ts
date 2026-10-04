import { Injectable, Logger, NotFoundException, HttpException, HttpStatus, ForbiddenException, Optional, Inject } from '@nestjs/common';
import { SupabaseService } from '../../supabase/supabase.service.js';
import { AudioProviderFactory } from './providers/audio/audio-provider.factory.js';
import { MetricsService } from '../metrics/metrics.service.js';
import { RequestContext } from '../../common/middleware/request-context.js';
import { SubscriptionsService } from '../subscriptions/subscriptions.service.js';

@Injectable()
export class AudioService {
  private readonly logger = new Logger(AudioService.name);

  constructor(
    private readonly supabaseService: SupabaseService,
    private readonly providerFactory: AudioProviderFactory,
    private readonly metricsService: MetricsService,
    private readonly subscriptionsService: SubscriptionsService,
    @Optional()
    @Inject('JobDispatcher')
    private readonly jobDispatcher?: any,
  ) {}

  private async resolveStory(storyId: string) {
    const supabase = this.supabaseService.getUserClient();

    // 1. Query ai_story_history + story_requests
    const { data: histStory, error: histErr } = await supabase
      .from('ai_story_history')
      .select('id, user_id, pages, generated_story, language, audio_url')
      .eq('id', storyId)
      .maybeSingle();

    if (histErr) {
      this.logger.error(
        `Error querying ai_story_history table: ${histErr.message}`,
      );
      throw new Error('Failed to query story data');
    }

    if (histStory) {
      const { data: reqData } = await supabase
        .from('story_requests')
        .select('language, user_id')
        .eq('id', storyId)
        .maybeSingle();

      return {
        id: histStory.id,
        user_id: reqData?.user_id || histStory.user_id,
        pages: histStory.generated_story?.pages || histStory.pages || [],
        generated_story: histStory.generated_story || {
          pages: histStory.pages || [],
        },
        language: reqData?.language || histStory.language || 'en',
        audio_url: histStory.audio_url || null,
      };
    }

    return null;
  }

  private resolveVoice(voice?: string, character?: string): string {
    const supportedVoices = [
      'en-US-AriaNeural',
      'en-US-GuyNeural',
      'en-US-JennyNeural',
      'en-GB-SoniaNeural'
    ];

    if (voice && supportedVoices.includes(voice)) {
      return voice;
    }

    if (character === 'wizard') return 'en-US-GuyNeural';
    
    // fairy, dragon, robot, alien, missing -> female default
    return 'en-US-AriaNeural';
  }

  async generateNarration(storyId: string, options?: { character?: string; voice?: string }) {
    const supabase = this.supabaseService.getUserClient();

    // 1. Verify story exists via canonical-first lookup
    const story = await this.resolveStory(storyId);
    if (!story) {
      throw new NotFoundException(`Story with ID ${storyId} not found`);
    }

    // 1b. Verify entitlement
    const featureCheck = await this.subscriptionsService.canAccessFeature(
      story.user_id,
      'AUDIO_NARRATION',
    );
    if (!featureCheck?.allowed) {
      throw new ForbiddenException(
        'Feature AUDIO_NARRATION is not enabled for your plan.',
      );
    }

    // 2. Check if there's already a narration job
    const { data: existingMedia } = await supabase
      .from('story_media')
      .select('id, status, metadata')
      .eq('story_id', storyId)
      .eq('type', 'AUDIO')
      .maybeSingle();

    let mediaId: string;
    let resolvedVoice: string;
    let resolvedCharacter: string | undefined;
    let currentMetadata: any = {};

    if (existingMedia) {
      if (['PENDING', 'PROCESSING'].includes(existingMedia.status)) {
        return { mediaId: existingMedia.id, status: existingMedia.status };
      }
      mediaId = existingMedia.id;
      
      const existingMeta = (existingMedia.metadata as any) || {};

      if (options && (options.voice || options.character)) {
        resolvedVoice = this.resolveVoice(options.voice, options.character);
        resolvedCharacter = options.character;
      } else {
        resolvedVoice = existingMeta.voice || this.resolveVoice(undefined, existingMeta.character);
        resolvedCharacter = existingMeta.character;
      }

      currentMetadata = { ...existingMeta, voice: resolvedVoice, ...(resolvedCharacter && { character: resolvedCharacter }) };

      await supabase
        .from('story_media')
        .update({ 
          status: 'PENDING', 
          updated_at: new Date().toISOString(),
          metadata: currentMetadata
        })
        .eq('id', mediaId);
    } else {
      resolvedVoice = this.resolveVoice(options?.voice, options?.character);
      resolvedCharacter = options?.character;

      currentMetadata = {
        voice: resolvedVoice,
        ...(resolvedCharacter && { character: resolvedCharacter })
      };

      // Create new story_media record
      const { data: newMedia, error: insertError } = await supabase
        .from('story_media')
        .insert({
          story_id: storyId,
          type: 'AUDIO',
          provider: this.providerFactory.getProvider().name,
          status: 'PENDING',
          metadata: currentMetadata,
        })
        .select()
        .single();

      if (insertError || !newMedia) {
        this.logger.error(
          `Failed to create audio media request for story ${storyId}`,
          insertError,
        );
        throw new HttpException(
          {
            code: 'AUDIO_GENERATION_FAILED',
            message: `Failed to create audio media request: ${insertError?.message || 'Insert failed'}`,
          },
          HttpStatus.INTERNAL_SERVER_ERROR,
        );
      }
      mediaId = newMedia.id;
    }

    // 3. Trigger background generation
    if (this.jobDispatcher) {
      await this.jobDispatcher.dispatch('audio-generation', {
        type: 'audio-generation',
        storyId,
        mediaId,
        userId: story.user_id,
        options,
      });
    } else {
      void this.processAudioGeneration(mediaId, storyId, story, resolvedVoice, currentMetadata);
    }

    return {
      mediaId,
      status: 'PENDING',
    };
  }

  async getNarration(storyId: string) {
    const supabase = this.supabaseService.getUserClient();

    // Check if story exists via canonical-first lookup
    const story = await this.resolveStory(storyId);
    if (!story) {
      throw new NotFoundException(`Story with ID ${storyId} not found`);
    }

    if (story.audio_url) {
      return {
        status: 'COMPLETED',
        audioUrl: story.audio_url,
      };
    }

    // Check story_media for the latest AUDIO record status
    const { data: media, error: mediaError } = await supabase
      .from('story_media')
      .select('status, metadata')
      .eq('story_id', storyId)
      .eq('type', 'AUDIO')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (mediaError || !media) {
      return {
        status: 'NONE',
        audioUrl: null,
      };
    }

    return {
      status: media.status,
      audioUrl: null,
      error: media.status === 'FAILED' ? (media.metadata?.error || 'Audio generation failed') : null,
    };
  }

  async retryNarration(storyId: string, options?: { character?: string; voice?: string }) {
    return this.generateNarration(storyId, options);
  }

  async deleteNarration(storyId: string) {
    const supabase = this.supabaseService.getUserClient();

    // Clear from ai_story_history
    await supabase
      .from('ai_story_history')
      .update({ audio_url: null, updated_at: new Date().toISOString() })
      .eq('id', storyId);

    // Delete story_media records for this story
    await supabase
      .from('story_media')
      .delete()
      .eq('story_id', storyId)
      .eq('type', 'AUDIO');

    return { success: true };
  }

  async processAudioJob(mediaId: string, storyId: string, options?: { character?: string; voice?: string }) {
    const story = await this.resolveStory(storyId);
    if (!story) {
      throw new Error(`Story ${storyId} not found for audio processing`);
    }

    const supabase = this.supabaseService.getUserClient();
    const { data: media } = await supabase
      .from('story_media')
      .select('metadata')
      .eq('id', mediaId)
      .maybeSingle();

    const currentMetadata = (media?.metadata as any) || {};
    const resolvedVoice = currentMetadata.voice || this.resolveVoice(options?.voice, options?.character);

    return this.processAudioGeneration(mediaId, storyId, story, resolvedVoice, currentMetadata);
  }

  private async processAudioGeneration(mediaId: string, storyId: string, story: any, resolvedVoice?: string, currentMetadata?: any) {
    const supabase = this.supabaseService.getUserClient();
    try {
      await supabase
        .from('story_media')
        .update({ status: 'PROCESSING', updated_at: new Date().toISOString() })
        .eq('id', mediaId);

      // Extract and stitch pages text
      const pages = Array.isArray(story.pages) ? story.pages : [];
      let text = pages
        .map((p: any) => {
          if (typeof p === 'string') return p;
          return String(p.text || p.content || '').trim();
        })
        .filter(Boolean)
        .join(' ');

      if (!text) {
        const gs = story.generated_story as any;
        text = String(gs?.text || '').trim();
      }

      if (!text) {
        throw new Error('No text content available to generate narration.');
      }

      const language = story.language || 'en';
      const provider = this.providerFactory.getProvider();

      // Call the resolved provider to perform synthesis and measure duration
      const startTime = Date.now();
      let audioUrl: string;
      try {
        audioUrl = await provider.generate(storyId, { text, language, voice: resolvedVoice });
      } finally {
        this.metricsService.observeFileProcessingDuration(
          (Date.now() - startTime) / 1000,
        );
      }

      // Update story_media to COMPLETED
      await supabase
        .from('story_media')
        .update({
          status: 'COMPLETED',
          url: audioUrl,
          updated_at: new Date().toISOString(),
        })
        .eq('id', mediaId);

      // Finalize the audio_url on the story history table
      await supabase
        .from('ai_story_history')
        .update({
          audio_url: audioUrl,
          updated_at: new Date().toISOString(),
        })
        .eq('id', storyId);

    } catch (error: any) {
      this.logger.error(`Failed to generate audio for story ${storyId}`, error);

      await supabase
        .from('story_media')
        .update({
          status: 'FAILED',
          metadata: { ...(currentMetadata || {}), error: error.message },
          updated_at: new Date().toISOString(),
        })
        .eq('id', mediaId);
    }
  }

  async synthesizeTts(
    text: string,
    language: string,
    character?: string,
    userToken?: string,
    userId?: string,
  ) {
    const supabase = this.supabaseService.getUserClient();
    const token = userToken || RequestContext.authToken;

    if (userId) {
      const featureCheck = await this.subscriptionsService.canAccessFeature(
        userId,
        'AUDIO_NARRATION',
      );
      if (!featureCheck?.allowed) {
        throw new ForbiddenException(
          'Feature AUDIO_NARRATION is not enabled for your plan.',
        );
      }
    }

    const headers: Record<string, string> = {};
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const { data, error } = await supabase.functions.invoke('narrate-story', {
      body: { text, language, character },
      headers,
    });

    if (error) {
      throw new Error(`TTS synthesis failed: ${error.message}`);
    }

    return data;
  }
}
