import { Injectable, CanActivate, ExecutionContext } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

interface RequestWithUser extends Request {
  userId: string | null;
  headers: Record<string, string | string[] | undefined>;
}

@Injectable()
export class OptionalAuthGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<RequestWithUser>();
    const authHeader = request.headers.authorization as string | undefined;

    // If no auth header, allow request but don't set userId
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      request.userId = null;
      return true;
    }

    const apiKey = authHeader.substring(7);

    const user = await this.prisma.user.findUnique({
      where: { apiKey } as any, // Will be valid after migration
      select: { id: true },
    });

    // Set userId if valid, otherwise null
    request.userId = user?.id || null;

    return true;
  }
}
