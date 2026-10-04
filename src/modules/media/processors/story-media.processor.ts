import { Injectable, Logger, OnModuleInit, OnModuleDestroy, Optional, Inject } from '@nestjs/common';
import { Job, Worker, UnrecoverableError } from 'bullmq';
import { AudioService } from '../audio.service.js';
import { MediaService } from '../media.service.js';
import { RedisService } from '../../redis/redis.service.js';
import { RequestContext } from '../../../common/middleware/request-context.js';
import { JobDispatcher } from '../../../common/jobs/job.interface.js';
import {
  classifyProviderError,
  sanitizeSecrets,
} from '../../../common/resilience/provider-error.classifier.js';

@Injectable()
export class StoryMediaProcessor implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(StoryMediaProcessor.name);
  private worker: Worker | null = null;

  constructor(
    private readonly audioService: AudioService,
    private readonly mediaService: MediaService,
    private readonly redisService: RedisService,
    @Optional()
    @Inject('JobDispatcher')
    private readonly jobDispatcher?: any,
  ) {}

  onModuleInit(): void {
    if (this.jobDispatcher) {
      this.jobDispatcher.registerHandler('illustration-job', async (payloadData: any) => {
        const data = await this.process({ data: payloadData, name: 'illustration-job' } as any);
        return { success: true, data };
      });
      this.jobDispatcher.registerHandler('story-illustration', async (payloadData: any) => {
        const data = await this.process({ data: payloadData, name: 'story-illustration' } as any);
        return { success: true, data };
      });
      this.jobDispatcher.registerHandler('audio-generation', async (payloadData: any) => {
        const data = await this.process({ data: payloadData, name: 'audio-generation' } as any);
        return { success: true, data };
      });
    }

    const isWorker = process.env.IS_WORKER === 'true';
    if (!isWorker) {
      this.logger.log('StoryMediaProcessor: HTTP process acting as producer-only (IS_WORKER != true). Worker consumer skipped.');
      return;
    }

    if (this.redisService.getIsEnabled()) {
      const redisClient = this.redisService.getClient();
      const connection = redisClient
        ? {
            host: redisClient.options.host || 'localhost',
            port: redisClient.options.port || 6379,
            password: redisClient.options.password,
            db: redisClient.options.db || 0,
            maxRetriesPerRequest: null,
          }
        : undefined;

      if (connection) {
        this.worker = new Worker(
          'story-media',
          async (job: Job) => this.process(job),
          {
            connection,
            removeOnComplete: { count: 100, age: 86400 },
            removeOnFail: { count: 500, age: 604800 },
          },
        );
        this.logger.log('StoryMediaProcessor BullMQ Worker started');
      }
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.worker) {
      await this.worker.close();
    }
  }

  async process(job: Job<any, any, string>): Promise<any> {
    const { type, storyId, mediaId, pageNumber, userId, userJwt: payloadUserJwt, user: payloadUser } = job.data;
    const effectiveType = job.name === 'story-media' ? type : job.name || type;
    const userJwt = payloadUserJwt || payloadUser?.jwt;
    const attempt = (job.attemptsMade || 0) + 1;
    const maxAttempts = job.opts?.attempts || 3;

    this.logger.log(
      `[WORKER_START] Processing media job ${job.id} (type: ${effectiveType}, attempt: ${attempt}/${maxAttempts}) for story ${storyId}`,
    );

    return await RequestContext.run(
      {
        requestId: String(job.id || storyId || 'media-req'),
        traceId: String(job.id || 'media-trace'),
        userId,
        isWorkerContext: true,
      },
      async () => {
        try {
          if (effectiveType === 'audio-generation' || effectiveType === 'story-audio') {
            if (!storyId || !mediaId) {
              throw new UnrecoverableError('Audio job has missing required context');
            }
            return await this.audioService.processAudioJob(mediaId, storyId, job.data.options);
          }

          if (
            effectiveType === 'illustration-job' ||
            effectiveType === 'story-illustration' ||
            effectiveType === 'ILLUSTRATION' ||
            effectiveType === 'illustration'
          ) {
            // No public creation method from workers: it would skip already-created
            // records and can otherwise create a duplicate billable job.
            if (!storyId || !mediaId || !userId) {
              throw new UnrecoverableError('Illustration job has missing required context');
            }
            const page = pageNumber === undefined || pageNumber === null
              ? undefined
              : Number(pageNumber);
            if (page !== undefined && (!Number.isInteger(page) || page < 0)) {
              throw new UnrecoverableError('Invalid illustration page number');
            }
            const operation: { retryFailedOnly: boolean; regeneratePage?: number } = {
              retryFailedOnly: job.data.retryFailedOnly === true,
              ...(page !== undefined ? { regeneratePage: page } : {}),
            };
            return await this.mediaService.processExistingIllustrationJob(
              storyId,
              mediaId,
              userId,
              operation,
            );
          }

          this.logger.warn(`Unknown story-media job type: ${effectiveType}`);
          return { success: false, error: `Unknown media job type: ${effectiveType}` };
        } catch (err: any) {
          if (err instanceof UnrecoverableError) throw err;
          const classified = classifyProviderError(err);
          const sanitizedMsg = sanitizeSecrets(classified.message);
          const isLastAttempt = attempt >= maxAttempts;

          this.logger.error(
            `[WORKER_ERROR] Media job ${job.id} (story: ${storyId}, page: ${pageNumber || 'N/A'}, attempt: ${attempt}/${maxAttempts}, category: ${classified.category}, status: ${classified.statusCode || 'N/A'}, retryable: ${classified.isRetryable}, exhausted: ${isLastAttempt}) failed: ${sanitizedMsg}`,
            undefined, // Never log raw exception stacks from external providers.
          );

          if (isLastAttempt || !classified.isRetryable || err.name === 'NotFoundException') {
            throw new UnrecoverableError(sanitizedMsg || 'Media processing permanently failed');
          }
          throw err;
        }
      },
    );
  }
}
