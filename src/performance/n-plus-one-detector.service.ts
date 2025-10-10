import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { AsyncLocalStorage } from 'async_hooks';
import { PrismaService } from '../prisma/prisma.service';

interface QueryPattern {
  model?: string;
  operation: string;
  count: number;
  params: string[];
}

interface RequestContext {
  requestId: string;
  queries: Array<{
    model?: string;
    operation: string;
    params: any;
    timestamp: number;
  }>;
  startTime: number;
}

@Injectable()
export class NPlusOneDetectorService implements OnModuleInit {
  private readonly logger = new Logger('N+1Detector');
  private readonly asyncStorage = new AsyncLocalStorage<RequestContext>();
  private readonly enabled: boolean;
  private readonly threshold: number; // Number of similar queries to trigger warning

  constructor(private readonly prisma: PrismaService) {
    // Only enable in non-production environments
    this.enabled = process.env.NODE_ENV !== 'production';

    // Threshold for similar queries (default: 5)
    this.threshold = parseInt(process.env.N_PLUS_ONE_THRESHOLD || '5', 10);
  }

  onModuleInit() {
    if (!this.enabled) {
      this.logger.log('N+1 detector disabled in production');
      return;
    }

    this.logger.log(
      `N+1 detector enabled with threshold: ${this.threshold} similar queries`,
    );

    this.setupQueryTracking();
  }

  /**
   * Setup Prisma middleware to track queries per request
   */
  private setupQueryTracking(): void {
    const prismaAny = this.prisma as { $use?: (middleware: unknown) => void };
    if (prismaAny.$use) {
      prismaAny.$use(
        async (
          params: { model?: string; action: string; args: unknown },
          next: (params: unknown) => Promise<unknown>,
        ) => {
          const context = this.asyncStorage.getStore();

          if (context) {
            // Record this query
            context.queries.push({
              model: params.model,
              operation: params.action,
              params: params.args,
              timestamp: Date.now(),
            });
          }

          return await next(params);
        },
      );
    }
  }

  /**
   * Start tracking queries for a request
   * Call this at the beginning of each request
   */
  startTracking(requestId: string): void {
    if (!this.enabled) {
      return;
    }

    const context: RequestContext = {
      requestId,
      queries: [],
      startTime: Date.now(),
    };

    this.asyncStorage.enterWith(context);
  }

  /**
   * End tracking and analyze for N+1 patterns
   * Call this at the end of each request
   */
  endTracking(): void {
    if (!this.enabled) {
      return;
    }

    const context = this.asyncStorage.getStore();

    if (!context) {
      return;
    }

    const duration = Date.now() - context.startTime;

    if (context.queries.length === 0) {
      return;
    }

    // Analyze queries for N+1 patterns
    const patterns = this.analyzeQueries(context.queries);

    for (const pattern of patterns) {
      if (pattern.count >= this.threshold) {
        this.logNPlusOneWarning(context.requestId, pattern, duration);
      }
    }
  }

  /**
   * Analyze queries to find repeated patterns
   */
  private analyzeQueries(queries: RequestContext['queries']): QueryPattern[] {
    const patternMap = new Map<string, QueryPattern>();

    for (const query of queries) {
      // Create a pattern key based on model and operation
      const modelInfo = query.model ? `${query.model}.` : '';
      const key = `${modelInfo}${query.operation}`;

      if (!patternMap.has(key)) {
        patternMap.set(key, {
          model: query.model,
          operation: query.operation,
          count: 0,
          params: [],
        });
      }

      const pattern = patternMap.get(key)!;
      pattern.count++;

      // Store param signature (for debugging)
      const paramSignature = this.getParamSignature(query.params);
      if (paramSignature && !pattern.params.includes(paramSignature)) {
        pattern.params.push(paramSignature);
      }
    }

    return Array.from(patternMap.values());
  }

  /**
   * Get a signature for query params (to detect varying params)
   */
  private getParamSignature(params: unknown): string {
    if (!params || typeof params !== 'object') {
      return '';
    }

    try {
      // Extract where clause or unique identifier
      const paramsObj = params as Record<string, unknown>;
      if (paramsObj.where && typeof paramsObj.where === 'object') {
        const keys = Object.keys(paramsObj.where);
        return keys.length > 0 ? keys[0] : '';
      }

      return '';
    } catch {
      return '';
    }
  }

  /**
   * Log N+1 warning with suggestions
   */
  private logNPlusOneWarning(
    requestId: string,
    pattern: QueryPattern,
    totalDuration: number,
  ): void {
    const modelInfo = pattern.model ? `${pattern.model}.` : '';
    const operation = `${modelInfo}${pattern.operation}`;

    this.logger.warn(
      `⚡ Potential N+1 detected in request ${requestId}: ` +
        `${operation} called ${pattern.count} times (threshold: ${this.threshold})`,
    );

    this.logger.warn(`   Total request duration: ${totalDuration}ms`);

    // Provide suggestions
    if (pattern.model && pattern.operation === 'findUnique') {
      this.logger.warn(
        `   💡 Suggestion: Use \`include\` or \`select\` with relations in the parent query`,
      );
      this.logger.warn(
        `   Example: prisma.${pattern.model.toLowerCase()}.findMany({ include: { relation: true } })`,
      );
    } else if (pattern.model && pattern.operation === 'findMany') {
      this.logger.warn(
        `   💡 Suggestion: Consider using a single query with \`where: { id: { in: [...] } }\``,
      );
    }

    // Show unique param variations (limited to first 3)
    if (pattern.params.length > 0) {
      const paramSample = pattern.params.slice(0, 3).join(', ');
      this.logger.debug(
        `   Unique param keys: ${paramSample}${pattern.params.length > 3 ? ', ...' : ''}`,
      );
    }
  }

  /**
   * Get current request context (for debugging)
   */
  getCurrentContext(): RequestContext | undefined {
    return this.asyncStorage.getStore();
  }

  /**
   * Manually run a function with query tracking
   */
  async runWithTracking<T>(
    requestId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    if (!this.enabled) {
      return await fn();
    }

    const context: RequestContext = {
      requestId,
      queries: [],
      startTime: Date.now(),
    };

    return await this.asyncStorage.run(context, async () => {
      try {
        const result = await fn();
        this.endTracking();
        return result;
      } catch (error) {
        this.endTracking();
        throw error;
      }
    });
  }
}
