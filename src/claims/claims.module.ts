import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { ClaimsService } from './claims.service';

@Module({
  imports: [PrismaModule],
  providers: [ClaimsService],
  exports: [ClaimsService],
})
export class ClaimsModule {}

