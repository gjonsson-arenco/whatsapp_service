import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createClient, RedisClientType } from 'redis';
import { REDIS_MEDIA_URL_PREFIX, REDIS_MEDIA_URL_TTL_SECONDS } from '../config/constants';

@Injectable()
export class WhatsappRepository {
  private readonly logger = new Logger(WhatsappRepository.name);
  private client: RedisClientType;
  private connected = false;
  private connectingPromise: Promise<RedisClientType> | null = null;

  constructor(private readonly config: ConfigService) {}

  private async getClient(): Promise<RedisClientType> {
    if (this.connected) {
      return this.client;
    }

    if (this.connectingPromise) {
      return this.connectingPromise;
    }

    this.connectingPromise = (async () => {
      this.client = createClient({
        url: this.config.get<string>('REDIS_URL'),
      }) as RedisClientType;

      this.client.on('error', (err) => {
        this.logger.error('Redis client error', err);
        this.connected = false;
        this.connectingPromise = null;
      });

      await this.client.connect();
      this.connected = true;
      this.connectingPromise = null;
      return this.client;
    })();

    return this.connectingPromise;
  }

  async getMediaUrl(mediaId: string): Promise<string | null> {
    try {
      const client = await this.getClient();
      const key = `${REDIS_MEDIA_URL_PREFIX}${mediaId}`;
      return await client.get(key);
    } catch (err) {
      this.logger.warn(`Redis get failed for mediaId=${mediaId}: ${err.message}`);
      return null;
    }
  }

  async setMediaUrl(mediaId: string, url: string): Promise<void> {
    try {
      const client = await this.getClient();
      const key = `${REDIS_MEDIA_URL_PREFIX}${mediaId}`;
      await client.set(key, url, { EX: REDIS_MEDIA_URL_TTL_SECONDS });
    } catch (err) {
      this.logger.warn(`Redis set failed for mediaId=${mediaId}: ${err.message}`);
    }
  }

  async disconnect(): Promise<void> {
    if (this.connected && this.client) {
      await this.client.disconnect();
      this.connected = false;
    }
  }
}
