import {
  Controller,
  Get,
  Post,
  Query,
  Body,
  Res,
  HttpCode,
  HttpStatus,
  ForbiddenException,
  BadRequestException,
  UseGuards,
  UseFilters,
  UseInterceptors,
  Logger,
  RawBodyRequest,
  Req,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { ConfigService } from '@nestjs/config';
import { WhatsappService } from './whatsapp.service';
import { WhatsappSignatureGuard } from '../common/guards/whatsapp-signature.guard';
import { HttpExceptionFilter } from '../common/filters/http-exception.filter';
import { LoggingInterceptor } from '../common/interceptors/logging.interceptor';
import { MetaWebhookPayload } from './whatsapp.interface';

@Controller('webhooks/whatsapp')
@UseFilters(HttpExceptionFilter)
@UseInterceptors(LoggingInterceptor)
export class WhatsappController {
  private readonly logger = new Logger(WhatsappController.name);

  constructor(
    private readonly whatsappService: WhatsappService,
    private readonly config: ConfigService,
  ) {}

  /**
   * GET /webhooks/whatsapp
   * Meta webhook verification challenge
   */
  @Get()
  verify(
    @Query('hub.mode') mode: string,
    @Query('hub.challenge') challenge: string,
    @Query('hub.verify_token') verifyToken: string,
    @Res() res: Response,
  ): void {
    const expectedToken = this.config.get<string>('WHATSAPP_WEBHOOK_VERIFY_TOKEN');

    if (mode === 'subscribe' && verifyToken === expectedToken) {
      this.logger.log('Webhook verification successful');
      // Sanitize challenge: only allow alphanumeric characters and safe punctuation
      const safeChallenge = String(challenge ?? '').replace(/[^a-zA-Z0-9_\-=]/g, '');
      res.status(HttpStatus.OK).type('text/plain').send(safeChallenge);
      return;
    }

    this.logger.warn('Webhook verification failed: invalid token or mode');
    throw new ForbiddenException('Webhook verification failed');
  }

  /**
   * POST /webhooks/whatsapp
   * Receive incoming messages from Meta
   */
  @Post()
  @HttpCode(HttpStatus.OK)
  @UseGuards(WhatsappSignatureGuard)
  async receive(
    @Body() payload: MetaWebhookPayload,
    @Req() req: RawBodyRequest<Request>,
  ): Promise<{ status: string }> {
    if (!payload || payload.object !== 'whatsapp_business_account') {
      throw new BadRequestException('Invalid webhook payload');
    }

    // Process asynchronously – do not await to return 200 fast
    this.whatsappService.processWebhook(payload).catch((err) => {
      this.logger.error(`processWebhook error: ${err.message}`, err.stack);
    });

    return { status: 'ok' };
  }
}
