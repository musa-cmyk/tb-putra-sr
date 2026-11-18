import type { ApiConfig } from '@tbpsr/config';
import nodemailer from 'nodemailer';

// PWD-02: the only place that talks to the outside mail server. Credentials come from the
// environment (MAIL_SMTP_*), never from the database or the repository.

export const PASSWORD_RESET_MAILER = Symbol('PASSWORD_RESET_MAILER');

export interface PasswordResetMail {
  to: string;
  username: string;
  code: string;
  minutes: number;
}

export interface PasswordResetMailer {
  send(mail: PasswordResetMail): Promise<void>;
}

export function passwordResetText(mail: PasswordResetMail): { subject: string; text: string } {
  return {
    subject: 'Kode atur ulang kata sandi TB Putra SR',
    text: [
      `Halo ${mail.username},`,
      '',
      'Ada permintaan untuk mengatur ulang kata sandi akun Anda di aplikasi TB Putra SR.',
      `Kode verifikasi Anda: ${mail.code}`,
      '',
      `Kode berlaku ${mail.minutes} menit dan hanya bisa dipakai sekali.`,
      'Jangan berikan kode ini kepada siapa pun, termasuk yang mengaku dari toko.',
      '',
      'Kalau Anda tidak meminta ini, abaikan email ini. Kata sandi Anda tidak berubah.',
    ].join('\n'),
  };
}

interface MailSettings {
  host: string;
  port: number;
  user: string;
  password: string;
  from: string;
  fromName: string;
}

export function smtpPasswordResetMailer(settings: MailSettings): PasswordResetMailer {
  const transport = nodemailer.createTransport({
    host: settings.host,
    port: settings.port,
    secure: settings.port === 465,
    requireTLS: settings.port !== 465,
    auth: { user: settings.user, pass: settings.password },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
  return {
    async send(mail) {
      const { subject, text } = passwordResetText(mail);
      await transport.sendMail({
        from: { name: settings.fromName, address: settings.from },
        to: mail.to,
        subject,
        text,
      });
    },
  };
}

export function mailerFromConfig(config: ApiConfig): PasswordResetMailer | null {
  return 'mail' in config && config.mail ? smtpPasswordResetMailer(config.mail) : null;
}
