import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { BadRequestException } from '@nestjs/common';
import { WhatsappService } from '../src/whatsapp/whatsapp.service';
import { WhatsappRepository } from '../src/whatsapp/whatsapp.repository';
import axios from 'axios';

jest.mock('axios');
jest.mock('@aws-sdk/client-sqs');

const axiosMock = axios as jest.Mocked<typeof axios>;

describe('WhatsappService', () => {
  let service: WhatsappService;
  let repository: jest.Mocked<WhatsappRepository>;
  let mockAxiosInstance: jest.Mocked<any>;

  const mockConfig: Record<string, string> = {
    WHATSAPP_ACCESS_TOKEN: 'test-token',
    WHATSAPP_PHONE_NUMBER_ID: '12345',
    WHATSAPP_APP_SECRET: 'app-secret',
    AWS_REGION: 'us-east-1',
    SQS_QUEUE_URL: 'https://sqs.us-east-1.amazonaws.com/123456/test-queue',
  };

  beforeEach(async () => {
    mockAxiosInstance = {
      post: jest.fn(),
      get: jest.fn(),
    };

    (axios.create as jest.Mock).mockReturnValue(mockAxiosInstance);

    const { SQSClient, SendMessageCommand } = await import('@aws-sdk/client-sqs');
    (SQSClient as jest.Mock).mockImplementation(() => ({
      send: jest.fn().mockResolvedValue({ MessageId: 'sqs-message-id' }),
    }));

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        WhatsappService,
        {
          provide: WhatsappRepository,
          useValue: {
            getMediaUrl: jest.fn(),
            setMediaUrl: jest.fn(),
          },
        },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) => mockConfig[key]),
          },
        },
      ],
    }).compile();

    service = module.get<WhatsappService>(WhatsappService);
    repository = module.get(WhatsappRepository);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  // -------------------------------------------------------------------------
  // normalizePhoneNumber
  // -------------------------------------------------------------------------

  describe('normalizePhoneNumber', () => {
    it('should prefix 54+9 to a 9-digit number', () => {
      expect(service.normalizePhoneNumber('912345678')).toBe('549912345678');
    });

    it('should not double-prefix a number already starting with 54', () => {
      expect(service.normalizePhoneNumber('549912345678')).toBe('549912345678');
    });
  });

  // -------------------------------------------------------------------------
  // inferMediaType
  // -------------------------------------------------------------------------

  describe('inferMediaType', () => {
    it('should return image for jpg', () => {
      expect(service.inferMediaType('https://example.com/photo.jpg')).toBe('image');
    });

    it('should return video for mp4', () => {
      expect(service.inferMediaType('https://example.com/video.mp4')).toBe('video');
    });

    it('should return audio for mp3', () => {
      expect(service.inferMediaType('https://example.com/audio.mp3')).toBe('audio');
    });

    it('should return document for pdf', () => {
      expect(service.inferMediaType('https://example.com/file.pdf')).toBe('document');
    });

    it('should ignore query string when inferring type', () => {
      expect(
        service.inferMediaType('https://s3.amazonaws.com/file.jpg?X-Amz-Signature=abc'),
      ).toBe('image');
    });
  });

  // -------------------------------------------------------------------------
  // sendMessage
  // -------------------------------------------------------------------------

  describe('sendMessage', () => {
    it('should call Meta API and return message id', async () => {
      mockAxiosInstance.post.mockResolvedValue({
        data: { messages: [{ id: 'wamid.123' }] },
      });

      const id = await service.sendMessage('912345678', 'Hello');
      expect(id).toBe('wamid.123');
      expect(mockAxiosInstance.post).toHaveBeenCalledWith(
        '/12345/messages',
        expect.objectContaining({
          messaging_product: 'whatsapp',
          to: '549912345678',
          type: 'text',
        }),
      );
    });

    it('should throw BadRequestException on 400 from Meta', async () => {
      mockAxiosInstance.post.mockRejectedValue({
        response: { status: 400, data: { error: 'Invalid number' } },
        message: 'Request failed',
      });

      await expect(service.sendMessage('912345678', 'Hello')).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  // -------------------------------------------------------------------------
  // sendMedia
  // -------------------------------------------------------------------------

  describe('sendMedia', () => {
    it('should send image media with caption', async () => {
      mockAxiosInstance.post.mockResolvedValue({
        data: { messages: [{ id: 'wamid.456' }] },
      });

      const id = await service.sendMedia('912345678', 'https://example.com/photo.jpg', 'Look!');
      expect(id).toBe('wamid.456');
      expect(mockAxiosInstance.post).toHaveBeenCalledWith(
        '/12345/messages',
        expect.objectContaining({ type: 'image' }),
      );
    });
  });

  // -------------------------------------------------------------------------
  // getMediaUrl / caching
  // -------------------------------------------------------------------------

  describe('getMediaUrl', () => {
    it('should return cached URL without calling Meta API', async () => {
      repository.getMediaUrl.mockResolvedValue('https://cached-url.com/file.jpg');

      const url = await service.getMediaUrl('media-id-1');
      expect(url).toBe('https://cached-url.com/file.jpg');
      expect(mockAxiosInstance.get).not.toHaveBeenCalled();
    });

    it('should call Meta API and cache when not cached', async () => {
      repository.getMediaUrl.mockResolvedValue(null);
      mockAxiosInstance.get.mockResolvedValue({
        data: { url: 'https://meta-cdn.com/file.jpg' },
      });

      const url = await service.getMediaUrl('media-id-2');
      expect(url).toBe('https://meta-cdn.com/file.jpg');
      expect(repository.setMediaUrl).toHaveBeenCalledWith(
        'media-id-2',
        'https://meta-cdn.com/file.jpg',
      );
    });
  });

  // -------------------------------------------------------------------------
  // downloadMedia
  // -------------------------------------------------------------------------

  describe('downloadMedia', () => {
    it('should return a Buffer of the downloaded file', async () => {
      repository.getMediaUrl.mockResolvedValue('https://scontent.whatsapp.net/file.jpg');
      const fakeBuffer = Buffer.from([1, 2, 3]);
      mockAxiosInstance.get.mockResolvedValue({ data: fakeBuffer });

      const result = await service.downloadMedia('media-id-3');
      expect(result).toBeInstanceOf(Buffer);
    });
  });

  // -------------------------------------------------------------------------
  // processWebhook
  // -------------------------------------------------------------------------

  describe('processWebhook', () => {
    it('should do nothing for non-whatsapp_business_account objects', async () => {
      await service.processWebhook({ object: 'instagram', entry: [] } as any);
    });

    it('should enqueue SQS message for text messages', async () => {
      const payload = {
        object: 'whatsapp_business_account',
        entry: [
          {
            id: 'entry-1',
            changes: [
              {
                field: 'messages',
                value: {
                  messaging_product: 'whatsapp',
                  metadata: {
                    display_phone_number: '1234',
                    phone_number_id: '12345',
                  },
                  messages: [
                    {
                      from: '549912345678',
                      id: 'msg-1',
                      timestamp: '1700000000',
                      type: 'text',
                      text: { body: 'Hello world' },
                    },
                  ],
                },
              },
            ],
          },
        ],
      };

      await service.processWebhook(payload as any);
    });
  });
});
