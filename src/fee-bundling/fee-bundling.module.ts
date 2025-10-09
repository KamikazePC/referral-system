import { Module } from '@nestjs/common';
import { FeeBundlingService } from './fee-bundling.service';
import { ProfileModule } from '../profile/profile.module';

@Module({
  imports: [ProfileModule],
  providers: [FeeBundlingService],
  exports: [FeeBundlingService],
})
export class FeeBundlingModule {}
