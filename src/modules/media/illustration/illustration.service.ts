import { Injectable, Logger } from '@nestjs/common';
import { SceneExtractorService } from './scene-extractor.service.js';
import { IllustrationPromptBuilder } from './illustration-prompt.builder.js';
import { MediaConfigService } from '../media.config.js';
import { SupabaseService } from '../../../supabase/supabase.service.js';
import { CharacterBibleService } from '../character/character.service.js';
import { IllustrationProviderFactory } from '../providers/illustration-provider.factory.js';
import {
  classifyProviderError,
  sanitizeSecrets,
} from '../../../common/resilience/provider-error.classifier.js';

@Injectable()
export class IllustrationService {
  private readonly logger = new Logger(IllustrationService.name);

  constructor(
    private readonly sceneExtractor: SceneExtractorService,
    private readonly promptBuilder: IllustrationPromptBuilder,
    private readonly mediaConfig: MediaConfigService,
    private readonly supabaseService: SupabaseService,
    private readonly characterService: CharacterBibleService,
    private readonly providerFactory: IllustrationProviderFactory,
  ) {}


  private getProvider() {
    return this.providerFactory.getProvider();
  }
  /**
   * Orchestrates the illustration generation pipeline for a specific story.
   */
  async generateIllustrations(
    storyId: string,
    mediaRecordId: string,
    metadata?: Record<string, any>,
  ) {
    this.logger.log(
      `[ILLUSTRATION:${storyId}] Starting illustration generation pipeline`,
    );
    const supabase = this.supabaseService.getUserClient();

    try {
      // 1. Fetch story pages from ai_story_history
      let storyPages: any[] | null = null;
      const { data: histStory } = await supabase
        .from('ai_story_history')
        .select('pages, generated_story')
        .eq('id', storyId)
        .maybeSingle();

      if (histStory) {
        storyPages = histStory.generated_story?.pages || histStory.pages || null;
      }

      if (!storyPages) {
        throw new Error(`Failed to fetch story ${storyId}`);
      }

      // 2. Check for existing Character Bibles, or create them
      let characters = await this.characterService.getCharacters(storyId);
      if (characters.length === 0) {
        characters = await this.characterService.extractAndSeedCharacters(
          storyId,
          storyPages,
        );
      }

      // 3. Extract scenes with character context
      const scenes = this.sceneExtractor.extractScenes(storyPages, characters);
      if (scenes.length === 0) {
        this.logger.warn(
          `[ILLUSTRATION:${storyId}] No scenes extracted. Generating generic cover.`,
        );
        // Fallback generic scene
        scenes.push({
          pageNumber: 0,
          sceneDescription: 'A generic magical story cover',
          characters: characters.map((c) => c.characterName),
          environment: 'Magical environment',
          emotion: 'Happy',
        });
      }

      // 4. Generate illustrations for all scenes
      const retryFailedOnly = metadata?.retryFailedOnly === true;
      const regeneratePage = metadata?.regeneratePage as number | undefined;

      const totalPages = scenes.length;
      let pages: any[] = Array.isArray(metadata?.pages) ? [...metadata.pages] : [];

      if (retryFailedOnly) {
        // Keep only successfully completed pages
        pages = pages.filter((p: any) => p.status === 'COMPLETED' && p.imageUrl);
      } else if (regeneratePage !== undefined) {
        // Keep all existing pages except the one we are regenerating
        pages = pages.filter((p: any) => p.pageNumber !== regeneratePage);
      }

      let completedPages = pages.filter((p: any) => p.status === 'COMPLETED').length;
      let failedPages = pages.filter((p: any) => p.status === 'FAILED').length;

      let currentMetadata = {
        ...metadata,
        totalPages,
        completedPages,
        failedPages,
        pages,
      };

      await supabase
        .from('story_media')
        .update({ metadata: currentMetadata })
        .eq('id', mediaRecordId);

      const provider = this.getProvider();

      for (const scene of scenes) {
        // If we are regenerating a single page, skip all other scenes
        if (
          regeneratePage !== undefined &&
          scene.pageNumber !== regeneratePage
        ) {
          continue;
        }

        // Idempotency: Skip if page already has a successful completed illustration
        const existingCompleted = pages.find(
          (p: any) =>
            p.pageNumber === scene.pageNumber &&
            p.status === 'COMPLETED' &&
            p.imageUrl,
        );
        if (existingCompleted) {
          this.logger.log(
            `[ILLUSTRATION:${storyId}] Page ${scene.pageNumber} already completed with image. Skipping generation.`,
          );
          continue;
        }

        // Remove any previous failed attempt for this page
        pages = pages.filter((p: any) => p.pageNumber !== scene.pageNumber);

        try {
          const promptObj = this.promptBuilder.buildPrompt(scene, characters);
          const prompt = this.promptBuilder.compileToString(promptObj);
          const pageMetadata = {
            ...metadata,
            storyId,
            pageNumber: scene.pageNumber,
          };
          const result = await provider.generateIllustration!(
            prompt,
            pageMetadata,
          );

          let pageImageUrl: string | undefined = result.url;

          if (result.imageBase64) {
            const buffer = Buffer.from(result.imageBase64, 'base64');
            if (buffer.length === 0) {
              throw new Error(
                `Decoded image buffer is empty (0 bytes) for page ${scene.pageNumber}`,
              );
            }

            if (buffer.length > 10_000_000) {
              throw new Error(
                `Generated illustration exceeds the 10MB upload limit for page ${scene.pageNumber}`,
              );
            }
            const uploadSecret =
              this.mediaConfig.getIllustrationUploadSecret();

            if (uploadSecret) {
              const contentType = result.mimeType || 'image/png';

              const uploadResponse = await fetch(
                this.mediaConfig.getIllustrationUploadUrl(),
                {
                  method: 'POST',
                  headers: {
                    'X-Najmah-Worker-Secret': uploadSecret,
                    'X-Story-Id': storyId,
                    'X-Page-Number': String(scene.pageNumber),
                    'Content-Type': contentType,
                  },
                  body: buffer,
                  signal: AbortSignal.timeout(30000),
                },
              );

              const responseText = await uploadResponse.text();
              let uploadResult: any;

              try {
                uploadResult = responseText ? JSON.parse(responseText) : {};
              } catch {
                throw new Error(
                  `Illustration upload bridge returned invalid JSON (HTTP ${uploadResponse.status})`,
                );
              }

              if (!uploadResponse.ok) {
                throw new Error(
                  `Illustration upload bridge failed (HTTP ${uploadResponse.status}): ${uploadResult?.error || 'unknown error'}`,
                );
              }

              if (
                uploadResult?.ok !== true ||
                typeof uploadResult?.imageUrl !== 'string' ||
                !uploadResult.imageUrl.startsWith('http')
              ) {
                throw new Error(
                  'Illustration upload bridge returned no valid imageUrl',
                );
              }

              pageImageUrl = uploadResult.imageUrl;
            } else {
              // Direct Supabase Storage upload fallback for isolated/test environments
              const bucket = this.mediaConfig.getIllustrationsBucket();
              const ext =
                result.mimeType === 'image/jpeg'
                  ? 'jpg'
                  : result.mimeType === 'image/webp'
                    ? 'webp'
                    : 'png';
              const filePath = `${storyId}/page_${scene.pageNumber}_${Date.now()}.${ext}`;

              const { error: storageError } = await supabase.storage
                .from(bucket)
                .upload(filePath, buffer, {
                  contentType: result.mimeType || 'image/jpeg',
                  upsert: true,
                });

              if (storageError) {
                throw new Error(
                  `Direct storage upload failed for page ${scene.pageNumber}: ${storageError.message}`,
                );
              }

              const { data: publicUrlData } = supabase.storage
                .from(bucket)
                .getPublicUrl(filePath);

              let resolvedUrl: string | undefined = publicUrlData?.publicUrl;
              if (!resolvedUrl || resolvedUrl.length === 0) {
                const { data: signedData } = await supabase.storage
                  .from(bucket)
                  .createSignedUrl(filePath, 60 * 60 * 24 * 7);
                resolvedUrl = signedData?.signedUrl;
              }

              if (!resolvedUrl) {
                throw new Error(
                  `Failed to retrieve public or signed URL for page ${scene.pageNumber}`,
                );
              }

              pageImageUrl = resolvedUrl;
            }
          }

          if (!pageImageUrl) {
            throw new Error(
              `No valid image URL produced for page ${scene.pageNumber}`,
            );
          }

          pages.push({
            pageNumber: scene.pageNumber,
            imageUrl: pageImageUrl,
            status: 'COMPLETED',
          });
        } catch (sceneError: any) {
          const classified = classifyProviderError(sceneError);
          const sanitizedMsg = sanitizeSecrets(classified.message);
          this.logger.error(
            `[ILLUSTRATION:${storyId}] Failed to generate page ${scene.pageNumber} [Category: ${classified.category}, Status: ${classified.statusCode || 'N/A'}, Retryable: ${classified.isRetryable}]: ${sanitizedMsg}`,
          );
          pages.push({
            pageNumber: scene.pageNumber,
            imageUrl: null,
            status: 'FAILED',
          });
        }

        pages.sort((a: any, b: any) => a.pageNumber - b.pageNumber);
        completedPages = pages.filter((p: any) => p.status === 'COMPLETED').length;
        failedPages = pages.filter((p: any) => p.status === 'FAILED').length;

        currentMetadata = {
          ...metadata,
          totalPages,
          completedPages,
          failedPages,
          pages,
        };

        await supabase
          .from('story_media')
          .update({ metadata: currentMetadata })
          .eq('id', mediaRecordId);
      }

      // 6. Finalize story_media record
      completedPages = pages.filter((p: any) => p.status === 'COMPLETED').length;
      failedPages = pages.filter((p: any) => p.status === 'FAILED').length;
      const finalStatus = failedPages > 0 ? 'FAILED' : 'COMPLETED';

      await supabase
        .from('story_media')
        .update({
          status: finalStatus,
          provider: this.mediaConfig.getImageProvider(),
        })
        .eq('id', mediaRecordId);

      this.logger.log(
        `[ILLUSTRATION:${storyId}] Finished illustration cycle (${completedPages}/${totalPages} completed, ${failedPages} failed, status: ${finalStatus})`,
      );
      const firstCompleted = pages.find((p: any) => p.status === 'COMPLETED');
      return firstCompleted?.imageUrl || '';
    } catch (error: any) {
      const classified = classifyProviderError(error);
      const sanitizedMsg = sanitizeSecrets(classified.message);
      this.logger.error(
        `[ILLUSTRATION:${storyId}] Pipeline failed [Category: ${classified.category}]: ${sanitizedMsg}`,
      );
      await supabase
        .from('story_media')
        .update({ status: 'FAILED', failure_reason: sanitizedMsg })
        .eq('id', mediaRecordId);
      throw error;
    }
  }
}
