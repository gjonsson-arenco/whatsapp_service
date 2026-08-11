import {
  Injectable,
  Logger,
  BadRequestException,
  InternalServerErrorException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios, { AxiosInstance } from 'axios';
import { SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';
import {
  IWhatsappService,
  MetaWebhookPayload,
  MetaMessage,
  SqsProcessMessageBody,
  MetaSendTextPayload,
  MetaSendMediaPayload,
  MediaType,
} from './whatsapp.interface';
import { WhatsappRepository } from './whatsapp.repository';
import {
  META_API_URL,
  SQS_MESSAGE_TYPE,
  PHONE_NUMBER_COUNTRY_CODE,
  PHONE_NUMBER_AREA_CODE_PREFIX,
} from '../config/constants';

@Injectable()
export class WhatsappService implements IWhatsappService {
  private readonly logger = new Logger(WhatsappService.name);
  private readonly axiosInstance: AxiosInstance;
  private readonly sqsClient: SQSClient;

  constructor(
    private readonly config: ConfigService,
    private readonly repository: WhatsappRepository,
  ) {
    const accessToken = this.config.get<string>('WHATSAPP_ACCESS_TOKEN');
    const bearer = 'Bearer ' + accessToken;
    this.axiosInstance = axios.create({
      baseURL: META_API_URL,
      headers: {
        Authorization: bearer,
        'Content-Type': 'application/json',
      },
      timeout: 10000,
    });

    this.sqsClient = new SQSClient({
      region: this.config.get<string>('AWS_REGION'),
    });
  }

  // -------------------------------------------------------------------------
  // Webhook processing
  // -------------------------------------------------------------------------

  async processWebhook(payload: MetaWebhookPayload): Promise<void> {
    if (payload.object !== 'whatsapp_business_account') {
      this.logger.warn(`Unexpected webhook object: ${payload.object}`);
      return;
    }

    for (const entry of payload.entry ?? []) {
      for (const change of entry.changes ?? []) {
        if (change.field !== 'messages') continue;

        const value = change.value;
        for (const message of value.messages ?? []) {
          await this.processMessage(message);
        }
      }
    }
  }

  private async processMessage(message: MetaMessage): Promise<void> {
    const phoneNumber = this.normalizePhoneNumber(message.from);
    const timestamp = message.timestamp;
    const messageId = message.id;

    let text: string | undefined;
    let mediaId: string | undefined;
    let mediaUrl: string | undefined;

    if (message.type === 'text') {
      text = message.text?.body;
    } else if (['image', 'document', 'video', 'audio'].includes(message.type)) {
      const mediaObj =
        message.image ?? message.document ?? message.video ?? message.audio;
      mediaId = mediaObj?.id;

      if (mediaId) {
        try {
          mediaUrl = await this.getMediaUrl(mediaId);
        } catch (err) {
          this.logger.warn(
            `Could not retrieve media URL for mediaId=${mediaId}: ${err.message}`,
          );
        }
      }
    }

    await this.enqueueMessage({
      type: SQS_MESSAGE_TYPE,
      phoneNumber,
      text,
      mediaUrl,
      mediaId,
      timestamp,
      messageId,
    });
  }

  private async enqueueMessage(body: SqsProcessMessageBody): Promise<void> {
    const queueUrl = this.config.get<string>('SQS_QUEUE_URL');
    try {
      const result = await this.sqsClient.send(
        new SendMessageCommand({
          QueueUrl: queueUrl,
          MessageBody: JSON.stringify(body),
        }),
      );
      this.logger.log(
        `Enqueued message: messageId=${body.messageId} sqsId=${result.MessageId}`,
      );
    } catch (err) {
      this.logger.error(`Failed to enqueue message=${body.messageId}: ${err.message}`);
      // Do not rethrow – we must always return 200 to Meta
    }
  }

  // -------------------------------------------------------------------------
  // Send messages
  // -------------------------------------------------------------------------

  async sendMessage(phoneNumber: string, text: string): Promise<string> {
    const to = this.normalizePhoneNumber(phoneNumber);
    const phoneNumberId = this.config.get<string>('WHATSAPP_PHONE_NUMBER_ID');

    const payload: MetaSendTextPayload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'text',
      text: { preview_url: false, body: text },
    };

    const response = await this.callMetaWithRetry<{ messages: { id: string }[] }>(
      'post',
      `/${phoneNumberId}/messages`,
      payload,
    );

    const messageId = response.messages?.[0]?.id;
    this.logger.log(`sendMessage: to=${to} messageId=${messageId}`);
    return messageId;
  }

  async sendMedia(
    phoneNumber: string,
    url: string,
    caption?: string,
  ): Promise<string> {
    const to = this.normalizePhoneNumber(phoneNumber);
    const phoneNumberId = this.config.get<string>('WHATSAPP_PHONE_NUMBER_ID');
    const mediaType = this.inferMediaType(url);

    const payload: MetaSendMediaPayload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: mediaType,
      [mediaType]: { link: url, ...(caption ? { caption } : {}) },
    };

    const response = await this.callMetaWithRetry<{ messages: { id: string }[] }>(
      'post',
      `/${phoneNumberId}/messages`,
      payload,
    );

    const messageId = response.messages?.[0]?.id;
    this.logger.log(`sendMedia: to=${to} type=${mediaType} messageId=${messageId}`);
    return messageId;
  }

  // -------------------------------------------------------------------------
  // Download media
  // -------------------------------------------------------------------------

  async getMediaUrl(mediaId: string): Promise<string> {
    const cached = await this.repository.getMediaUrl(mediaId);
    if (cached) {
      this.logger.debug(`Cache hit for mediaId=${mediaId}`);
      return cached;
    }

    // Validate mediaId to only contain safe characters (Meta IDs are alphanumeric)
    if (!/^[a-zA-Z0-9_-]+$/.test(mediaId)) {
      throw new BadRequestException('Invalid media ID format');
    }

    const response = await this.axiosInstance.get<{ url: string }>(`/${mediaId}`);
    const url = response.data.url;

    await this.repository.setMediaUrl(mediaId, url);
    return url;
  }

  async downloadMedia(mediaId: string): Promise<Buffer> {
    const url = await this.getMediaUrl(mediaId);

    // Validate the URL is from a trusted Meta/Facebook CDN domain to prevent SSRF
    this.validateMetaMediaUrl(url);

    const response = await this.axiosInstance.get<Buffer>(url, {
      responseType: 'arraybuffer',
      baseURL: '',
    });

    return Buffer.from(response.data);
  }

  private validateMetaMediaUrl(url: string): void {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new BadRequestException('Media URL is not a valid URL');
    }

    const trustedHosts = [
      'graph.facebook.com',
      'scontent.whatsapp.net',
    ];

    const isTrusted = trustedHosts.some(
      (host) => parsed.hostname === host || parsed.hostname.endsWith(`.${host}`),
    );

    if (!isTrusted) {
      throw new BadRequestException(
        `Media URL hostname '${parsed.hostname}' is not a trusted Meta domain`,
      );
    }
  }

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------

  normalizePhoneNumber(phone: string): string {
    const digits = phone.replace(/\D/g, '');
    if (digits.startsWith(PHONE_NUMBER_COUNTRY_CODE)) {
      return digits;
    }
    return `${PHONE_NUMBER_COUNTRY_CODE}${PHONE_NUMBER_AREA_CODE_PREFIX}${digits}`;
  }

  inferMediaType(url: string): MediaType {
    const lower = url.toLowerCase().split('?')[0];
    if (/\.(jpg|jpeg|png|gif|webp|heic)$/.test(lower)) return 'image';
    if (/\.(mp4|mov|avi|mkv)$/.test(lower)) return 'video';
    if (/\.(mp3|ogg|opus|m4a|amr)$/.test(lower)) return 'audio';
    return 'document';
  }

  private async callMetaWithRetry<T>(
    method: 'get' | 'post',
    path: string,
    data?: any,
    retries = 3,
  ): Promise<T> {
    if (retries <= 0) {
      throw new InternalServerErrorException('callMetaWithRetry called with retries <= 0');
    }

    let lastError: Error;

    for (let attempt = 1; attempt <= retries; attempt++) {
      try {
        const response =
          method === 'post'
            ? await this.axiosInstance.post<T>(path, data)
            : await this.axiosInstance.get<T>(path);
        return response.data;
      } catch (err) {
        lastError = err;
        const status = err.response?.status;

        if (status === 429) {
          const delay = Math.pow(2, attempt) * 1000;
          this.logger.warn(
            `Rate limited by Meta API (attempt ${attempt}/${retries}). Retrying in ${delay}ms`,
          );
          await this.sleep(delay);
          continue;
        }

        if (status === 400 || status === 404) {
          throw new BadRequestException(
            `Meta API error ${status}: ${JSON.stringify(err.response?.data)}`,
          );
        }

        if (attempt < retries) {
          this.logger.warn(
            `Meta API call failed (attempt ${attempt}/${retries}): ${err.message}`,
          );
          await this.sleep(500 * attempt);
          continue;
        }

        throw new InternalServerErrorException(
          `Meta API call failed after ${retries} attempts: ${err.message}`,
        );
      }
    }

    throw lastError;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
