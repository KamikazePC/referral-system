import { Injectable, CanActivate, ExecutionContext } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

interface RequestWithUser {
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

    const password = authHeader.substring(7);

    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
    const user: { id: string } | null = await this.prisma.user.findUnique({
      where: { password },
      select: { id: true },
    });

    // Set userId if valid, otherwise null
    request.userId = user?.id || null;

    return true;
  }
}
