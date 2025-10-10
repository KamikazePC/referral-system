import { Module, Global } from '@nestjs/common';
import { IndexCheckerService } from './index-checker.service';
import { QueryLoggerService } from './query-logger.service';
import { NPlusOneDetectorService } from './n-plus-one-detector.service';
import { PrismaModule } from '../prisma/prisma.module';

/**
 * Performance monitoring module
 *
 * Features:
 * - Index existence checker (validates required indexes at startup)
 * - Slow query logger (logs queries exceeding threshold)
 * - N+1 query detector (warns about potential N+1 patterns)
 *
 * Automatically disabled in production (NODE_ENV=production)
 */
@Global()
@Module({
  imports: [PrismaModule],
  providers: [IndexCheckerService, QueryLoggerService, NPlusOneDetectorService],
  exports: [IndexCheckerService, QueryLoggerService, NPlusOneDetectorService],
})
export class PerformanceModule {}
