import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'crypto';
import { Request } from 'express';

@Injectable()
export class WhatsappSignatureGuard implements CanActivate {
  private readonly logger = new Logger(WhatsappSignatureGuard.name);

  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const request: Request = context.switchToHttp().getRequest();
    const signature: string = request.headers['x-hub-signature-256'] as string;

    if (!signature) {
      this.logger.warn('Missing x-hub-signature-256 header');
      throw new ForbiddenException('Missing signature');
    }

    const appSecret = this.config.get<string>('WHATSAPP_APP_SECRET');
    const rawBody: Buffer = (request as any).rawBody;

    if (!rawBody) {
      this.logger.error('Raw body not available – ensure rawBody middleware is configured');
      throw new ForbiddenException('Cannot verify signature');
    }

    const expected = `sha256=${createHmac('sha256', appSecret)
      .update(rawBody)
      .digest('hex')}`;

    const signatureBuffer = Buffer.from(signature);
    const expectedBuffer = Buffer.from(expected);

    if (
      signatureBuffer.length !== expectedBuffer.length ||
      !timingSafeEqual(signatureBuffer, expectedBuffer)
    ) {
      this.logger.warn('Invalid webhook signature');
      throw new ForbiddenException('Invalid signature');
    }

    return true;
  }
}
