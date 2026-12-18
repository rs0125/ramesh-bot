/** Owns the connection lifecycle, serialized event handling, and transient admin status. */
import type { BaileysEventMap, WAMessage } from '@whiskeysockets/baileys';
import type { BotState, BotStatus } from '../../contracts/admin-api.js';
import type { Logger } from 'pino';
import type {
  GreetingCandidate,
  GreetingOutcome,
  Reply,
} from '../../modules/greetings/greeting.types.js';
import type { SessionFactory, WhatsAppSession } from './baileys-session.js';
import { toGreetingCandidate, toInboxCandidate } from './message.mapper.js';
import {
  classifyDisconnect,
  reconnectDelay,
  type DisconnectInfo,
  VERSION_REJECTED,
} from './reconnect.policy.js';
import { SerialQueue } from '../../lib/serial-queue.js';
import { AuthStorageError } from '../database/auth-store.js';
import type { DurableMessages } from './durable-messages.js';
import { networkErrorCode } from './sdk-logger.js';

interface ClientOptions {
  createSession: SessionFactory;
  handleMessage(
    message: GreetingCandidate,
    reply: Reply,
    signal: AbortSignal,
  ): Promise<GreetingOutcome>;
  onQr(qr: string): void;
  logger: Logger;
  maxPendingMessages?: number;
  retryDelay?: typeof reconnectDelay;
  durableMessages?: DurableMessages;
  observeMessage?: (message: GreetingCandidate) => void;
}

export class BaileysClient {
  private session?: WhatsAppSession;
  private replies?: AbortController;
  private consuming?: Promise<void>;
  private unsubscribe: Array<() => void> = [];
  private running = false;
  private opening?: Promise<void>;
  private closing?: Promise<void>;
  private readonly messages: SerialQueue;
  private storageFailed = false;
  private credentials = Promise.resolve();
  private timer?: NodeJS.Timeout;
  private reconnectAttempts = 0;
  private readonly status: BotStatus = {
    state: 'stopped',
    qr: null,
    updatedAt: new Date().toISOString(),
    startedAt: new Date().toISOString(),
    metrics: { received: 0, replied: 0, duplicates: 0, errors: 0, dropped: 0 },
    events: [],
  };

  constructor(private readonly options: ClientOptions) {
    this.messages = new SerialQueue(options.maxPendingMessages ?? 100);
  }

  /** A defensive copy keeps API consumers from mutating the live session state. */
  getStatus(): BotStatus {
    return structuredClone(this.status);
  }

  async start(): Promise<void> {
    await this.closing;
    if (this.running) return;
    // A manual start supersedes retries scheduled by the previous session.
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.running = true;
    this.storageFailed = false;
    try {
      await this.connect();
    } catch (error) {
      if (error instanceof AuthStorageError) this.storageFailure();
      else this.scheduleReconnect();
      throw error;
    }
  }

  /** Cancel unsent replies, finish any active send, then close the socket and save auth. */
  stop(): Promise<void> {
    if (this.closing) return this.closing;
    this.running = false;
    this.replies?.abort();
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.update('disconnecting', 'Disconnecting WhatsApp');
    this.closing = (async () => {
      await this.opening?.catch(() => undefined);
      await this.messages.drain();
      await this.retireSession();
      this.update('stopped', 'WhatsApp is disconnected');
    })().finally(() => {
      this.closing = undefined;
    });
    return this.closing;
  }

  private connect(): Promise<void> {
    if (this.opening) return this.opening;
    this.opening = this.openSession().finally(() => {
      this.opening = undefined;
    });
    return this.opening;
  }

  private async openSession(): Promise<void> {
    await this.messages.drain();
    await this.retireSession();
    if (!this.running) return;
    this.update('connecting', 'Opening WhatsApp connection');
    const session = await this.options.createSession(() => this.storageFailure());
    if (!this.running) {
      await session.close();
      return;
    }
    this.session = session;
    const replies = new AbortController();
    this.replies = replies;
    this.unsubscribe = [
      session.on('connection.update', (update) => this.connectionChanged(session, update)),
      session.on('creds.update', () => {
        // Serialize writes so successive SDK events cannot overwrite newer credentials.
        this.credentials = this.credentials
          .then(() => session.saveCredentials())
          .catch(() => this.storageFailure());
      }),
      session.on('messages.upsert', (event) => {
        if (
          (event.type !== 'notify' && event.type !== 'append') ||
          !this.running ||
          this.session !== session ||
          replies.signal.aborted
        )
          return;
        // Baileys emits recent offline deliveries as append, not notify. Both must
        // reach the existing age, self-message and persistent deduplication checks.
        // Historical sync uses messaging-history.set, which is not consumed here.
        // A single chain preserves order across batches; no unobserved async event work.
        for (const message of event.messages) {
          const admitted = this.messages.push(
            () => this.processMessages(session, [message], replies.signal),
            (error) => this.options.logger.error({ err: error }, 'Message processing failed'),
          );
          if (!admitted) this.status.metrics.dropped++;
        }
      }),
    ];
  }

  private connectionChanged(
    session: WhatsAppSession,
    update: BaileysEventMap['connection.update'],
  ): void {
    if (!this.running || this.session !== session) return;
    if (update.qr) {
      this.update('pairing', 'Pairing code is ready');
      this.status.qr = update.qr;
      this.options.onQr(update.qr);
    }
    if (update.connection === 'open') {
      this.reconnectAttempts = 0;
      this.update('connected', 'WhatsApp connected');
      this.options.logger.info({ event: 'whatsapp_connected' }, 'WhatsApp connected');
      if (this.options.durableMessages && this.replies && !this.consuming) {
        this.consuming = this.options.durableMessages.consume(
          session,
          this.replies.signal,
          (outcome) => {
            if (outcome === 'sent') {
              this.status.metrics.replied++;
              this.record('Message sent as Ramesh');
            } else {
              this.status.metrics.errors++;
              this.options.logger.error(
                'Durable message queue operation failed; inspect stored state',
              );
              this.record('Message queue needs attention; see worker logs', 'error');
            }
          },
        );
      }
    }
    if (update.connection !== 'close') return;
    this.replies?.abort();
    this.scheduleReconnect(classifyDisconnect(update.lastDisconnect?.error));
  }

  private scheduleReconnect(disconnect?: DisconnectInfo): void {
    if (!this.running) return;
    const reason = disconnect?.missingAck ? 'missingAck' : disconnect?.code;
    const delay = (this.options.retryDelay ?? reconnectDelay)(reason, this.reconnectAttempts++);
    if (disconnect) {
      const phase = this.status.state;
      this.options.logger.warn(
        {
          event: 'whatsapp_disconnected',
          ...disconnect,
          phase,
          connectedMs:
            phase === 'connected'
              ? Math.max(0, Date.now() - Date.parse(this.status.updatedAt))
              : undefined,
          retryDelayMs: delay,
        },
        'WhatsApp connection closed',
      );
    }
    if (delay === null) {
      this.running = false;
      this.update(
        'error',
        reason === VERSION_REJECTED
          ? 'WhatsApp rejected the client version (405). Reconnect to refresh it.'
          : 'Session ended. Check linked devices or relink the account.',
      );
      return;
    }
    this.update('reconnecting', 'Connection interrupted; retrying automatically');
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (!this.running) return;
      void this.connect().catch((error) => {
        if (error instanceof AuthStorageError) this.storageFailure();
        else {
          this.options.logger.error(
            { event: 'whatsapp_reconnect_failed', networkCode: networkErrorCode(error) },
            'Reconnect failed',
          );
          this.scheduleReconnect();
        }
      });
    }, delay);
  }

  private storageFailure(): void {
    if (this.storageFailed) return;
    this.storageFailed = true;
    this.running = false;
    this.replies?.abort();
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.options.logger.error(
      { event: 'whatsapp_auth_storage_failed' },
      'Could not persist WhatsApp authentication',
    );
    this.update('error', 'Could not save session; check worker storage before reconnecting');
    // Do not keep a live socket after a failed key write or process already queued messages.
    this.closing ??= (async () => {
      await this.opening?.catch(() => undefined);
      await this.messages.drain();
      await this.retireSession();
    })()
      .catch(() => undefined)
      .finally(() => {
        this.closing = undefined;
      });
  }

  private async processMessages(
    session: WhatsAppSession,
    messages: WAMessage[],
    signal: AbortSignal,
  ): Promise<void> {
    for (const message of messages) {
      // Durable mode finishes persisting already-admitted events even after a disconnect.
      if (
        session !== this.session ||
        (!this.options.durableMessages && (this.storageFailed || signal.aborted))
      )
        return;
      try {
        let candidate = toInboxCandidate(message, session.botJids);
        if (!candidate) continue;
        if (candidate.fromMe) continue;
        if (candidate.isGroup && session.chatName) {
          const chatName = await session.chatName(candidate.chatId).catch(() => undefined);
          if (chatName) candidate = { ...candidate, chatName: chatName.slice(0, 256) };
        }
        this.status.metrics.received++;
        if (!this.options.durableMessages && !signal.aborted) this.markRead(session, message);
        const outcome = this.options.durableMessages
          ? await this.options.durableMessages.enqueue(message, candidate, session)
          : toGreetingCandidate(message, session.botJids)
            ? await this.options.handleMessage(
                candidate,
                (text) => session.reply(message, text),
                signal,
              )
            : 'ignored';
        if (this.options.durableMessages && outcome !== 'ignored' && !signal.aborted) {
          // Queued, observed, duplicate and full all mean the inbox archive exists.
          // Explicit read receipts follow durable archival, without waiting for the agent.
          // This never sends a played receipt for audio or a reply to an unmentioned group.
          try {
            session.acknowledgeDelivery?.(message);
          } catch {
            this.options.logger.warn('WhatsApp delivery acknowledgement failed');
          }
          this.markRead(session, message);
        }
        if (!this.options.durableMessages && outcome === 'ignored')
          this.options.observeMessage?.(candidate);
        if (outcome === 'sent') {
          this.status.metrics.replied++;
          this.record('Message sent as Ramesh');
        }
        if (outcome === 'duplicate') this.status.metrics.duplicates++;
        if (outcome === 'full') this.status.metrics.dropped++;
      } catch (error) {
        this.status.metrics.errors++;
        if (this.options.durableMessages)
          this.options.logger.error('Could not persist incoming message');
        else this.options.logger.error({ err: error }, 'Greeting failed; claim retained');
        this.record('A greeting failed; see worker logs', 'error');
      }
    }
  }

  private markRead(session: WhatsAppSession, message: WAMessage): void {
    try {
      session.markRead?.(message);
    } catch {
      this.options.logger.warn('WhatsApp read acknowledgement failed');
    }
  }

  private async retireSession(): Promise<void> {
    this.replies?.abort();
    this.replies = undefined;
    await this.consuming;
    this.consuming = undefined;
    const session = this.session;
    this.session = undefined;
    try {
      await session?.close();
    } finally {
      // close() can emit a final credentials update; keep that listener until it finishes.
      await this.credentials;
      for (const unsubscribe of this.unsubscribe) unsubscribe();
      this.unsubscribe = [];
    }
  }

  private update(state: BotState, message: string): void {
    this.status.state = state;
    this.status.qr = null;
    this.status.updatedAt = new Date().toISOString();
    this.record(message, state === 'error' ? 'error' : 'info');
  }

  private record(message: string, level: 'info' | 'error' = 'info'): void {
    this.status.events.unshift({ at: new Date().toISOString(), level, message });
    this.status.events = this.status.events.slice(0, 30);
  }
}
