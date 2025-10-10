import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { REQUIRED_INDEXES, IndexConfig } from './types/index-config.type';

interface PgIndex {
  tablename: string;
  indexname: string;
  indexdef: string;
}

@Injectable()
export class IndexCheckerService implements OnModuleInit {
  private readonly logger = new Logger(IndexCheckerService.name);
  private readonly enabled: boolean;

  constructor(private readonly prisma: PrismaService) {
    // Only enable in non-production environments
    this.enabled = process.env.NODE_ENV !== 'production';
  }

  async onModuleInit() {
    if (!this.enabled) {
      this.logger.log('Index checker disabled in production');
      return;
    }

    this.logger.log('Checking database indexes...');
    await this.checkIndexes();
  }

  /**
   * Check all required indexes exist
   */
  async checkIndexes(): Promise<void> {
    try {
      const existingIndexes = await this.getExistingIndexes();
      const indexMap = new Map(
        existingIndexes.map((idx) => [idx.indexname.toLowerCase(), idx]),
      );

      let missingCount = 0;
      let foundCount = 0;

      for (const requiredIndex of REQUIRED_INDEXES) {
        const indexName = requiredIndex.name.toLowerCase();
        const existing = indexMap.get(indexName);

        if (!existing) {
          missingCount++;
          this.logger.warn(
            `⚠️  Missing index: ${requiredIndex.name} on ${requiredIndex.table}(${requiredIndex.columns.join(', ')})`,
          );
        } else {
          foundCount++;
          // Validate column order for composite indexes
          if (requiredIndex.columns.length > 1) {
            this.validateIndexColumns(requiredIndex, existing);
          }
        }
      }

      if (missingCount === 0) {
        this.logger.log(
          `✅ All ${foundCount} required indexes are present and valid`,
        );
      } else {
        this.logger.warn(
          `Found ${foundCount} indexes, but ${missingCount} are missing. Run Prisma migration to create them.`,
        );
      }
    } catch (error) {
      this.logger.error('Failed to check indexes', error);
    }
  }

  /**
   * Query pg_indexes to get all existing indexes
   */
  private async getExistingIndexes(): Promise<PgIndex[]> {
    return await this.prisma.$queryRaw<PgIndex[]>`
      SELECT 
        tablename,
        indexname,
        indexdef
      FROM pg_indexes
      WHERE schemaname = 'public'
      ORDER BY tablename, indexname
    `;
  }

  /**
   * Validate that composite index has columns in correct order
   */
  private validateIndexColumns(required: IndexConfig, existing: PgIndex): void {
    // Extract column names from index definition
    // e.g., "CREATE INDEX ... ON public.table USING btree (col1, col2)"
    const columnMatch = existing.indexdef.match(/\((.*?)\)/);
    if (!columnMatch) {
      return;
    }

    const actualColumns = columnMatch[1]
      .split(',')
      .map((col) => col.trim().replace(/"/g, ''));

    // Check if columns match in order
    const expectedColumns = required.columns;

    if (actualColumns.length !== expectedColumns.length) {
      this.logger.warn(
        `⚠️  Index ${required.name} has different number of columns. ` +
          `Expected: [${expectedColumns.join(', ')}], Found: [${actualColumns.join(', ')}]`,
      );
      return;
    }

    for (let i = 0; i < expectedColumns.length; i++) {
      if (actualColumns[i].toLowerCase() !== expectedColumns[i].toLowerCase()) {
        this.logger.warn(
          `⚠️  Index ${required.name} has columns in wrong order. ` +
            `Expected: [${expectedColumns.join(', ')}], Found: [${actualColumns.join(', ')}]`,
        );
        break;
      }
    }
  }

  /**
   * Get statistics about index usage (useful for debugging)
   */
  async getIndexStats(): Promise<any[]> {
    if (!this.enabled) {
      return [];
    }

    return await this.prisma.$queryRaw<any[]>`
      SELECT
        schemaname,
        tablename,
        indexname,
        idx_scan as scans,
        idx_tup_read as tuples_read,
        idx_tup_fetch as tuples_fetched
      FROM pg_stat_user_indexes
      WHERE schemaname = 'public'
      ORDER BY idx_scan DESC
      LIMIT 20
    `;
  }

  /**
   * Find unused indexes (scanned 0 times)
   */
  async findUnusedIndexes(): Promise<any[]> {
    if (!this.enabled) {
      return [];
    }

    return await this.prisma.$queryRaw<any[]>`
      SELECT
        schemaname,
        tablename,
        indexname,
        pg_size_pretty(pg_relation_size(indexrelid::regclass)) as index_size
      FROM pg_stat_user_indexes
      WHERE schemaname = 'public'
        AND idx_scan = 0
        AND indexname NOT LIKE '%_pkey'
      ORDER BY pg_relation_size(indexrelid::regclass) DESC
    `;
  }
}
