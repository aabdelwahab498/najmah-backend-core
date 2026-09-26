import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  GoogleGenerativeAI,
  GenerativeModel,
  GenerateContentResult,
} from '@google/generative-ai';
import { LLMProvider } from '../../interfaces/llm-provider.interface.js';
import { GeneratedPrompt } from '../../prompts/generated-prompt.interface.js';
import { QualityScore } from '../../interfaces/story-types.js';
import { AIProviderException } from '../../exceptions/ai.exceptions.js';
import { GeminiParser } from './gemini.parser.js';
import { RequestContext } from '../../../../common/middleware/request-context.js';

/**
 * Hard wall-clock budget for ONE logical Gemini operation (all internal
 * attempts + backoff). Keeps the synchronous plan preview inside the 90s
 * frontend timeout and stops a single worker attempt from hanging for minutes.
 */
export const GEMINI_OPERATION_BUDGET_MS = 60_000;
/** Do not start a new attempt with less than this much budget left. */
const MIN_ATTEMPT_WINDOW_MS = 5_000;
import type { Env } from '../../../../config/env.config.js';
import { MetricsService } from '../../../metrics/metrics.service.js';
import { CircuitBreaker } from '../../../../common/resilience/circuit-breaker.js';
import {
  classifyProviderError,
  sanitizeSecrets,
} from '../../../../common/resilience/provider-error.classifier.js';

@Injectable()
export class GeminiProvider implements LLMProvider {
  private readonly logger = new Logger(GeminiProvider.name);
  private readonly ai: GoogleGenerativeAI;
  private readonly model: GenerativeModel;
  private readonly timeoutMs: number;
  private readonly circuitBreaker = new CircuitBreaker('llm', {
    failureThreshold: 3,
    resetTimeoutMs: 30000,
  });

  constructor(
    private readonly configService: ConfigService<Env, true>,
    private readonly parser: GeminiParser,
    private readonly metricsService: MetricsService,
  ) {
    const nodeEnv = this.configService.get<string>('NODE_ENV');
    const apiKey = this.configService.get<string>('GEMINI_API_KEY');

    if (nodeEnv === 'production' && (!apiKey || apiKey === 'mock-key')) {
      throw new Error(
        'GeminiProvider error: GEMINI_API_KEY is missing or invalid in production.',
      );
    }

    const effectiveApiKey = apiKey || 'mock-key';
    const modelName =
      this.configService.get<string>('GEMINI_MODEL') || 'gemini-2.5-flash';
    this.timeoutMs = this.configService.get<number>('GEMINI_TIMEOUT') || 20000;

    this.ai = new GoogleGenerativeAI(effectiveApiKey);
    this.model = this.ai.getGenerativeModel({ model: modelName });
  }

  async generateBlueprint(prompt: GeneratedPrompt): Promise<string> {
    return this.executeWithResilience(prompt);
  }

  async generateStory(prompt: GeneratedPrompt): Promise<string> {
    return this.executeWithResilience(prompt);
  }

  /**
   * Evaluates quality of a story.
   * Note: Canonical story validation and quality checks are handled by StoryValidator & StoryGuardianService.
   */
  // eslint-disable-next-line @typescript-eslint/require-await, @typescript-eslint/no-unused-vars
  async evaluateQuality(_story: string): Promise<QualityScore> {
    return {
      score: 20,
      passed: true,
      feedback:
        'Story quality validated deterministically by StoryValidator & StoryGuardianService.',
    };
  }

  private async executeWithResilience(
    prompt: GeneratedPrompt,
  ): Promise<string> {
    return this.circuitBreaker.execute(() =>
      this.callGeminiWithAttempts(prompt, 4),
    );
  }

  private async callGeminiWithAttempts(
    prompt: GeneratedPrompt,
    attempts = 4,
  ): Promise<string> {
    const startTime = Date.now();
    const isTest = this.configService.get<string>('NODE_ENV') === 'test';
    const deadline = startTime + GEMINI_OPERATION_BUDGET_MS;
    let lastError: any;
    let attemptsMade = 0;

    try {
      for (let i = 1; i <= attempts; i++) {
        if (i > 1) {
          const retryIndex = i - 1;
          let baseDelay = isTest ? 10 : 1000 * Math.pow(2, retryIndex - 1); // 1000ms, 2000ms, 4000ms

          const retryAfterSec = this.extractRetryAfter(lastError);
          if (retryAfterSec && retryAfterSec > 0) {
            const retryAfterMs = Math.min(retryAfterSec * (isTest ? 10 : 1000), 10000);
            baseDelay = Math.max(baseDelay, retryAfterMs);
          }

          const jitter = isTest ? 0 : Math.floor(Math.random() * 200);
          const totalDelay = baseDelay + jitter;

          // Stop early instead of sleeping into an attempt that cannot finish in budget.
          if (!isTest && deadline - Date.now() - totalDelay < MIN_ATTEMPT_WINDOW_MS) {
            this.logEvent('warn', 'ai_provider_budget_exhausted', {
              attempt: i - 1,
              maxAttempts: attempts,
              elapsedMs: Date.now() - startTime,
            });
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, totalDelay));
        }

        attemptsMade = i;
        const remaining = isTest
          ? this.timeoutMs
          : Math.max(1, Math.min(this.timeoutMs, deadline - Date.now()));
        let timer: NodeJS.Timeout | undefined;
        try {
          const fullPrompt = `${prompt.systemPrompt}\n\n${prompt.userPrompt}`;

          const requestPromise = this.model.generateContent(fullPrompt);
          const timeoutPromise = new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error('Gemini API timeout')),
              remaining,
            );
          });

          const result = (await Promise.race([
            requestPromise,
            timeoutPromise,
          ])) as GenerateContentResult;
          const responseText = result.response.text();

          return this.parser.extractJsonString(responseText);
        } catch (error: any) {
          lastError = error;
          const classified = classifyProviderError(error);
          const sanitizedMsg = sanitizeSecrets(classified.message);

          this.logEvent('warn', 'ai_provider_attempt_failed', {
            attempt: i,
            maxAttempts: attempts,
            errorCategory: classified.category,
            httpStatus: classified.statusCode,
            retryable: classified.isRetryable,
            elapsedMs: Date.now() - startTime,
          });

          if (!classified.isRetryable) {
            this.logger.error(
              `Non-retryable permanent Gemini failure on attempt ${i}/${attempts}: ${sanitizedMsg}`,
            );
            const status =
              classified.statusCode && classified.statusCode !== 503
                ? classified.statusCode
                : 400;
            throw new AIProviderException(
              `Gemini API call failed (${classified.category}): ${sanitizedMsg}`,
              error,
              status,
            );
          }
        } finally {
          if (timer) clearTimeout(timer);
        }
      }

      const finalClassified = classifyProviderError(lastError);
      const sanitizedFinalMsg = sanitizeSecrets(finalClassified.message);

      this.logEvent('error', 'ai_provider_unavailable', {
        attempts: attemptsMade,
        maxAttempts: attempts,
        errorCategory: finalClassified.category,
        httpStatus: finalClassified.statusCode,
        elapsedMs: Date.now() - startTime,
      });

      throw new AIProviderException(
        `Gemini API call exhausted retries (${finalClassified.category}): ${sanitizedFinalMsg}`,
        lastError,
        503,
      );
    } finally {
      this.metricsService.observeAiProviderLatency(
        (Date.now() - startTime) / 1000,
      );
    }
  }

  /** Structured, secret-free log line. Never includes prompts, tokens or keys. */
  private logEvent(
    level: 'warn' | 'error',
    event: string,
    fields: Record<string, unknown>,
  ): void {
    const line = JSON.stringify({
      event,
      provider: 'gemini',
      requestId: RequestContext.requestId,
      traceId: RequestContext.traceId,
      ...fields,
    });
    if (level === 'error') this.logger.error(line);
    else this.logger.warn(line);
  }

  private extractRetryAfter(error: any): number | null {
    if (!error) return null;
    const headers = error?.response?.headers || error?.headers;
    if (!headers) return null;

    const retryAfter =
      headers['retry-after'] ||
      headers['Retry-After'] ||
      (typeof headers.get === 'function' ? headers.get('retry-after') : null);

    if (retryAfter) {
      const parsed = parseInt(String(retryAfter), 10);
      if (!isNaN(parsed) && parsed > 0) {
        return parsed;
      }
    }
    return null;
  }
}
