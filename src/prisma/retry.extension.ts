import { Prisma, PrismaClient } from '../../generated/prisma';

interface RetryConfig {
  maxRetries: number;
  baseDelay: number;
}

const defaultConfig: RetryConfig = {
  maxRetries: 3,
  baseDelay: 50, // milliseconds
};

/**
 * Prisma extension that adds automatic retry logic for serialization failures
 * Detects P2034 error code (transaction conflict) and retries with exponential backoff
 */
export function withRetry(config: RetryConfig = defaultConfig) {
  return Prisma.defineExtension((client) => {
    return client.$extends({
      name: 'retry',
      client: {
        /**
         * Wrap $transaction to automatically retry on serialization errors
         */
        async $retryableTransaction<R>(
          fn: (tx: Prisma.TransactionClient) => Promise<R>,
          options?: {
            isolationLevel?: Prisma.TransactionIsolationLevel;
            maxWait?: number;
            timeout?: number;
          },
        ): Promise<R> {
          let lastError: Error | undefined;

          for (let attempt = 0; attempt <= config.maxRetries; attempt++) {
            try {
              return await (client as PrismaClient).$transaction(fn, options);
            } catch (error: unknown) {
              lastError = error as Error;

              // Check if it's a serialization error (P2034)
              const err = error as { code?: string; message?: string };
              const isSerializationError =
                err.code === 'P2034' ||
                err.message?.includes('transaction conflict') ||
                err.message?.includes('could not serialize');

              // If not a serialization error or max retries reached, throw immediately
              if (!isSerializationError || attempt === config.maxRetries) {
                throw error;
              }

              // Calculate delay with exponential backoff
              const delay = config.baseDelay * Math.pow(2, attempt);

              console.warn(
                `[Prisma Retry] Transaction conflict detected (attempt ${attempt + 1}/${config.maxRetries + 1}). ` +
                  `Retrying in ${delay}ms... Error: ${err.message || 'Unknown error'}`,
              );

              // Wait before retrying
              await new Promise((resolve) => setTimeout(resolve, delay));
            }
          }

          // This should never be reached, but TypeScript needs it
          throw lastError || new Error('Transaction failed after retries');
        },
      },
    });
  });
}

/**
 * Helper to check if an error is a serialization/conflict error
 */
export function isSerializationError(error: unknown): boolean {
  const err = error as { code?: string; message?: string };
  return !!(
    err.code === 'P2034' ||
    err.message?.includes('transaction conflict') ||
    err.message?.includes('could not serialize') ||
    err.message?.includes('deadlock')
  );
}

/**
 * Manually retry a function with exponential backoff
 */
export async function retryOnSerializationError<T>(
  fn: () => Promise<T>,
  config: RetryConfig = defaultConfig,
): Promise<T> {
  let lastError: Error | undefined;

  for (let attempt = 0; attempt <= config.maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error: unknown) {
      lastError = error as Error;

      if (!isSerializationError(error) || attempt === config.maxRetries) {
        throw error;
      }

      const delay = config.baseDelay * Math.pow(2, attempt);

      console.warn(
        `[Retry] Serialization error detected (attempt ${attempt + 1}/${config.maxRetries + 1}). ` +
          `Retrying in ${delay}ms...`,
      );

      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }

  throw lastError || new Error('Operation failed after retries');
}
