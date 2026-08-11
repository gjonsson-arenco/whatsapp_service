import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { ForbiddenException } from '@nestjs/common';
import { WhatsappController } from '../src/whatsapp/whatsapp.controller';
import { WhatsappService } from '../src/whatsapp/whatsapp.service';
import { HttpExceptionFilter } from '../src/common/filters/http-exception.filter';
import { LoggingInterceptor } from '../src/common/interceptors/logging.interceptor';
import { Response } from 'express';

describe('WhatsappController', () => {
  let controller: WhatsappController;
  let whatsappService: jest.Mocked<WhatsappService>;
  let configService: jest.Mocked<ConfigService>;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [WhatsappController],
      providers: [
        {
          provide: WhatsappService,
          useValue: {
            processWebhook: jest.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) => {
              const map: Record<string, string> = {
                WHATSAPP_WEBHOOK_VERIFY_TOKEN: 'test-verify-token',
              };
              return map[key];
            }),
          },
        },
      ],
    })
      .overrideFilter(HttpExceptionFilter)
      .useValue({ catch: jest.fn() })
      .overrideInterceptor(LoggingInterceptor)
      .useValue({ intercept: jest.fn((ctx, next) => next.handle()) })
      .compile();

    controller = module.get<WhatsappController>(WhatsappController);
    whatsappService = module.get(WhatsappService);
    configService = module.get(ConfigService);
  });

  describe('verify (GET)', () => {
    const mockRes = () => {
      const res: Partial<Response> = {
        status: jest.fn().mockReturnThis(),
        type: jest.fn().mockReturnThis(),
        send: jest.fn().mockReturnThis(),
      };
      return res as Response;
    };

    it('should return the challenge when token matches', () => {
      const res = mockRes();
      controller.verify('subscribe', 'abc123', 'test-verify-token', res);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith('abc123');
    });

    it('should throw ForbiddenException when token does not match', () => {
      const res = mockRes();
      expect(() =>
        controller.verify('subscribe', 'abc123', 'wrong-token', res),
      ).toThrow(ForbiddenException);
    });

    it('should throw ForbiddenException when mode is not subscribe', () => {
      const res = mockRes();
      expect(() =>
        controller.verify('unsubscribe', 'abc123', 'test-verify-token', res),
      ).toThrow(ForbiddenException);
    });
  });

  describe('receive (POST)', () => {
    const validPayload = {
      object: 'whatsapp_business_account',
      entry: [],
    };

    it('should return { status: ok } for valid payload', async () => {
      const result = await controller.receive(validPayload as any, {} as any);
      expect(result).toEqual({ status: 'ok' });
    });

    it('should call processWebhook with the payload', async () => {
      await controller.receive(validPayload as any, {} as any);
      expect(whatsappService.processWebhook).toHaveBeenCalledWith(validPayload);
    });

    it('should throw BadRequestException for invalid object type', async () => {
      const { BadRequestException } = await import('@nestjs/common');
      await expect(
        controller.receive({ object: 'instagram', entry: [] } as any, {} as any),
      ).rejects.toThrow(BadRequestException);
    });
  });
});
