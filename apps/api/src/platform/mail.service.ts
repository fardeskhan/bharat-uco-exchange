import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from './config';

export interface MailMessage {
  to: string;
  template: string;
  data: Record<string, string>;
}

// Day 1: "capture" mode keeps messages in memory (tests read them) and logs a summary locally.
// The SMTP transport and the pg-boss send-notification-email job (§16.9) are added with the worker milestone.
@Injectable()
export class MailService {
  private readonly log = new Logger('Mail');
  readonly captured: MailMessage[] = [];

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  async send(msg: MailMessage): Promise<void> {
    this.captured.push(msg);
    if (this.config.APP_ENV === 'local') {
      // Local only: show the link so a developer can complete the flow without a mail server.
      this.log.log(`[capture] to=${msg.to} template=${msg.template} data=${JSON.stringify(msg.data)}`);
    }
  }

  lastTo(to: string, template: string): MailMessage | undefined {
    return [...this.captured].reverse().find((m) => m.to === to && m.template === template);
  }
}
