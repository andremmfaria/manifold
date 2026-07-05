/** Node port of `manifold.email.message.EmailMessage`. */
export interface EmailMessage {
  to: string[];
  subject: string;
  htmlBody: string;
  textBody?: string | null;
  fromAddress?: string | null;
  replyTo?: string | null;
  tags?: string[];
}
