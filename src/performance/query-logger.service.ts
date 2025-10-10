import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

interface QueryLogEntry {
  model?: string;
  operation: string;
  duration: number;
  params?: string;
  timestamp: Date;
}

@Injectable()
export class QueryLoggerService implements OnModuleInit {
  private readonly logger = new Logger('SlowQueryLogger');
  private readonly enabled: boolean;
  private readonly threshold: number; // milliseconds

  constructor(private readonly prisma: PrismaService) {
    // Only enable in non-production environments
    this.enabled = process.env.NODE_ENV !== 'production';

    // Configurable threshold (default: 1000ms)
    this.threshold = parseInt(process.env.SLOW_QUERY_THRESHOLD || '1000', 10);
  }

  onModuleInit() {
    if (!this.enabled) {
      this.logger.log('Query logger disabled in production');
      return;
    }

    this.logger.log(
      `Slow query logger enabled with threshold: ${this.threshold}ms`,
    );

    this.setupQueryLogging();
  }

  /**
   * Setup Prisma middleware to log slow queries
   */
  private setupQueryLogging(): void {
    const prismaAny = this.prisma as { $use?: (middleware: unknown) => void };
    if (prismaAny.$use) {
      prismaAny.$use(
        async (
          params: { model?: string; action: string; args: unknown },
          next: (params: unknown) => Promise<unknown>,
        ) => {
          const start = Date.now();

          try {
            const result = await next(params);
            const duration = Date.now() - start;

            if (duration >= this.threshold) {
              this.logSlowQuery({
                model: params.model,
                operation: params.action,
                duration,
                params: this.sanitizeParams(params.args),
                timestamp: new Date(),
              });
            }

            return result;
          } catch (error) {
            const duration = Date.now() - start;

            // Log failed queries that took long
            if (duration >= this.threshold) {
              this.logSlowQuery({
                model: params.model,
                operation: `${params.action} (FAILED)`,
                duration,
                params: this.sanitizeParams(params.args),
                timestamp: new Date(),
              });
            }

            throw error;
          }
        },
      );
    }
  }

  /**
   * Log slow query with details
   */
  private logSlowQuery(entry: QueryLogEntry): void {
    const modelInfo = entry.model ? `${entry.model}.` : '';
    const operation = `${modelInfo}${entry.operation}`;

    this.logger.warn(
      `🐌 Slow query detected: ${operation} took ${entry.duration}ms`,
    );

    if (entry.params) {
      this.logger.debug(`   Query params: ${entry.params}`);
    }

    // Log stack trace to help identify where the query originated
    if (process.env.SLOW_QUERY_STACK_TRACE === 'true') {
      const stack = new Error().stack;
      const relevantStack = stack
        ?.split('\n')
        .slice(3, 8) // Skip first few lines (this function)
        .join('\n');

      this.logger.debug(`   Stack trace:\n${relevantStack}`);
    }
  }

  /**
   * Sanitize query parameters for logging (remove sensitive data)
   */
  private sanitizeParams(params: unknown): string {
    if (!params) {
      return '';
    }

    try {
      const sanitized: unknown = JSON.parse(JSON.stringify(params));

      // Remove sensitive fields
      const sensitiveFields = ['password', 'apiKey', 'token', 'secret'];

      const removeSensitiveData = (obj: unknown): unknown => {
        if (typeof obj !== 'object' || obj === null) {
          return obj;
        }

        const objRecord = obj as Record<string, unknown>;
        for (const key of Object.keys(objRecord)) {
          if (
            sensitiveFields.some((field) => key.toLowerCase().includes(field))
          ) {
            objRecord[key] = '[REDACTED]';
          } else if (typeof objRecord[key] === 'object') {
            removeSensitiveData(objRecord[key]);
          }
        }

        return objRecord;
      };

      removeSensitiveData(sanitized);

      // Truncate large objects
      const stringified = JSON.stringify(sanitized);
      return stringified.length > 500
        ? stringified.substring(0, 500) + '...'
        : stringified;
    } catch {
      return '[Unable to serialize params]';
    }
  }

  /**
   * Get slow query statistics (if tracking in memory)
   * This is a placeholder for future enhancements
   */
  getSlowQueryStats(): { threshold: number; enabled: boolean } {
    return {
      threshold: this.threshold,
      enabled: this.enabled,
    };
  }
}
