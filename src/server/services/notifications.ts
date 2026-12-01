import { store } from '../store/persistence.ts';

export interface NotificationDeliveryStatus {
  emailConfigured: boolean;
  telegramConfigured: boolean;
}

export function getNotificationDeliveryStatus(): NotificationDeliveryStatus {
  return {
    emailConfigured: Boolean(process.env.RESEND_API_KEY || (process.env.SMTP_HOST && process.env.SMTP_USER)),
    telegramConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN),
  };
}

export async function dispatchExternalNotificationIfConfigured(params: {
  userId: string;
  subject: string;
  body: string;
}): Promise<{ deliveredEmail: boolean; deliveredTelegram: boolean }> {
  const prefs = store.getPreferences(params.userId);
  const user = store.findUserById(params.userId);
  let deliveredEmail = false;
  let deliveredTelegram = false;

  if (prefs.emailNotifications && user?.email && process.env.RESEND_API_KEY) {
    try {
      const resp = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: process.env.EMAIL_FROM || 'QUANTIS <noreply@quantis.app>',
          to: [user.email],
          subject: params.subject,
          text: params.body,
        }),
      });
      deliveredEmail = resp.ok;
    } catch {
      deliveredEmail = false;
    }
  }

  if (prefs.telegramChatId && process.env.TELEGRAM_BOT_TOKEN) {
    try {
      const resp = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: prefs.telegramChatId,
          text: `${params.subject}\n\n${params.body}`,
        }),
      });
      deliveredTelegram = resp.ok;
    } catch {
      deliveredTelegram = false;
    }
  }

  return { deliveredEmail, deliveredTelegram };
}
