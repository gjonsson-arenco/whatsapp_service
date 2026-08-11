// --------------------------------------------------------------------------
// WhatsApp Service Interfaces & Types
// --------------------------------------------------------------------------

export interface IWhatsappService {
  processWebhook(payload: any): Promise<void>;
  sendMessage(phoneNumber: string, text: string): Promise<string>;
  sendMedia(phoneNumber: string, url: string, caption?: string): Promise<string>;
  downloadMedia(mediaId: string): Promise<Buffer>;
  getMediaUrl(mediaId: string): Promise<string>;
}

// Meta webhook payload shapes

export interface MetaWebhookEntry {
  id: string;
  changes: MetaWebhookChange[];
}

export interface MetaWebhookChange {
  value: MetaWebhookValue;
  field: string;
}

export interface MetaWebhookValue {
  messaging_product: string;
  metadata: {
    display_phone_number: string;
    phone_number_id: string;
  };
  contacts?: MetaContact[];
  messages?: MetaMessage[];
  statuses?: MetaStatus[];
}

export interface MetaContact {
  profile: { name: string };
  wa_id: string;
}

export interface MetaMessage {
  from: string;
  id: string;
  timestamp: string;
  type: 'text' | 'image' | 'document' | 'video' | 'audio' | 'sticker' | 'unknown';
  text?: { body: string };
  image?: MetaMediaObject;
  document?: MetaMediaObject;
  video?: MetaMediaObject;
  audio?: MetaMediaObject;
}

export interface MetaMediaObject {
  id: string;
  mime_type?: string;
  sha256?: string;
  filename?: string;
  caption?: string;
}

export interface MetaStatus {
  id: string;
  recipient_id: string;
  status: string;
  timestamp: string;
}

export interface MetaWebhookPayload {
  object: string;
  entry: MetaWebhookEntry[];
}

// SQS message

export interface SqsProcessMessageBody {
  type: 'PROCESS_MESSAGE';
  phoneNumber: string;
  text?: string;
  mediaUrl?: string;
  mediaId?: string;
  timestamp: string;
  messageId: string;
}

// Outgoing message payloads

export interface MetaSendTextPayload {
  messaging_product: 'whatsapp';
  recipient_type: 'individual';
  to: string;
  type: 'text';
  text: { preview_url: boolean; body: string };
}

export interface MetaSendMediaPayload {
  messaging_product: 'whatsapp';
  recipient_type: 'individual';
  to: string;
  type: 'image' | 'document' | 'video' | 'audio';
  image?: { link: string; caption?: string };
  document?: { link: string; caption?: string; filename?: string };
  video?: { link: string; caption?: string };
  audio?: { link: string };
}

export type MediaType = 'image' | 'document' | 'video' | 'audio';
