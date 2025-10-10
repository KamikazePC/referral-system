import {
  Injectable,
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
} from '@nestjs/common';

@Injectable()
export class WebhookSignatureGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<{
      headers: Record<string, string | string[] | undefined>;
      body: unknown;
    }>();
    const signature = request.headers['x-signature'];

    // Debug logging
    console.log('=== SIGNATURE GUARD ===');
    console.log('Headers:', request.headers);
    console.log('Body:', request.body);
    console.log('Signature:', signature);
    console.log('=====================');

    // Get shared secret from environment
    const expectedSecret =
      process.env.WEBHOOK_SHARED_SECRET || 'mock-signature';

    if (!signature || signature !== expectedSecret) {
      throw new UnauthorizedException('Invalid webhook signature');
    }

    return true;
  }
}
