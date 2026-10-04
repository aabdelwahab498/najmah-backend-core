import { Test, TestingModule } from '@nestjs/testing';
import { EdgeAudioProvider } from './edge-audio.provider.js';
import { SupabaseService } from '../../../../supabase/supabase.service.js';
import { ConfigService } from '@nestjs/config';

jest.mock('ws', () => {
  const EventEmitter = require('events');
  class MockWebSocket extends EventEmitter {
    url: string;
    options: any;
    send = jest.fn();
    close = jest.fn();

    constructor(url: string, options: any) {
      super();
      this.url = url;
      this.options = options;
      MockWebSocket.instances.push(this);
      
      // Notify test
      if (MockWebSocket.onCreated) {
        MockWebSocket.onCreated(this);
      }
    }

    static instances: MockWebSocket[] = [];
    static onCreated?: (ws: MockWebSocket) => void;
    static clear() {
      MockWebSocket.instances = [];
      MockWebSocket.onCreated = undefined;
    }
  }
  return MockWebSocket;
});

import WebSocket from 'ws';

describe('EdgeAudioProvider', () => {
  let provider: EdgeAudioProvider;
  let mockUpload: jest.Mock;
  let mockGetPublicUrl: jest.Mock;

  beforeEach(async () => {
    (WebSocket as any).clear();
    mockUpload = jest.fn().mockResolvedValue({ data: {}, error: null });
    mockGetPublicUrl = jest.fn().mockReturnValue({ data: { publicUrl: 'https://test-bucket.supabase.co/audio.mp3' } });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EdgeAudioProvider,
        {
          provide: SupabaseService,
          useValue: {
            getAdminClient: jest.fn().mockReturnValue({
              storage: {
                from: jest.fn().mockReturnValue({
                  upload: mockUpload,
                  getPublicUrl: mockGetPublicUrl,
                }),
              },
            }),
          },
        },
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue('story-audio') },
        },
      ],
    }).compile();

    provider = module.get<EdgeAudioProvider>(EdgeAudioProvider);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('should be defined', () => {
    expect(provider).toBeDefined();
  });

  it('should upload synthesized audio to Supabase Storage and return public URL', async () => {
    const wsPromise = new Promise<any>((resolve) => {
      (WebSocket as any).onCreated = resolve;
    });

    const promise = provider.generate('story-1', {
      text: 'Hello story',
      language: 'en',
    });

    const ws = await wsPromise;

    // 1. URL contains: ConnectionId, Sec-MS-GEC, Sec-MS-GEC-Version=1-143.0.3650.75
    expect(ws.url).toContain('ConnectionId=');
    expect(ws.url).toContain('Sec-MS-GEC=');
    expect(ws.url).toContain('Sec-MS-GEC-Version=1-143.0.3650.75');

    // 2. Required handshake headers are supplied.
    // 3. MUID cookie is supplied without exposing it in logs.
    expect(ws.options.headers['Pragma']).toBe('no-cache');
    expect(ws.options.headers['Origin']).toBe('chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold');
    expect(ws.options.headers['Cookie']).toMatch(/muid=[A-F0-9]+/);
    expect(ws.options.perMessageDeflate).toBe(true);

    ws.emit('open');

    // 4. speech.config still sent.
    expect(ws.send).toHaveBeenCalledTimes(2);
    expect(ws.send.mock.calls[0][0]).toContain('Path:speech.config');

    // 5. SSML still sent.
    expect(ws.send.mock.calls[1][0]).toContain('Path:ssml');
    expect(ws.send.mock.calls[1][0]).toContain('Hello story');

    // 6. binary MP3 frames still parsed.
    const audioFrame = Buffer.from([0, 0, 0x11, 0x22, 0x33]); 
    ws.emit('message', audioFrame, true);

    // 7. turn.end resolves successfully.
    ws.emit('message', Buffer.from('Path:turn.end'), false);

    const url = await promise;
    
    // 9. no Supabase Edge Function invocation. (Implicit)
    // 10. direct Storage upload remains unchanged.
    expect(url).toBe('https://test-bucket.supabase.co/audio.mp3');
    expect(mockUpload).toHaveBeenCalled();
    expect(mockGetPublicUrl).toHaveBeenCalled();
  });

  it('8. handshake failure produces useful sanitized diagnostic.', async () => {
    const wsPromise = new Promise<any>((resolve) => {
      (WebSocket as any).onCreated = resolve;
    });

    const promise = provider.generate('story-1', {
      text: 'Hello story',
      language: 'en',
    });

    const ws = await wsPromise;

    // Reject asynchronously to allow catch blocks to setup
    setTimeout(() => {
      ws.emit('unexpected-response', null, { statusCode: 403 });
    }, 10);

    await expect(promise).rejects.toThrow('WebSocket handshake failed with HTTP status 403');
  });
});
