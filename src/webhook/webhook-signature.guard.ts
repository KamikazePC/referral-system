import {
  Injectable,
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
} from '@nestjs/common';

@Injectable()
export class WebhookSignatureGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest();
    const signature = request.headers['x-signature'];

    // Get shared secret from environment
    const expectedSecret =
      process.env.WEBHOOK_SHARED_SECRET || 'default-secret';

    if (!signature || signature !== expectedSecret) {
      throw new UnauthorizedException('Invalid webhook signature');
    }

    return true;
  }
}

