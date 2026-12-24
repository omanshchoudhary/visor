import nodemailer from "nodemailer";

import { config } from "../config.ts";

const transport = nodemailer.createTransport({
    host: config.SMTP_HOST ?? "localhost",
    port: config.SMTP_PORT,
    secure: config.SMTP_PORT === 465,
    auth: config.SMTP_USER ? { user: config.SMTP_USER, pass: config.SMTP_PASS } : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
});

export type Mail = {
    to: string;
    subject: string;
    text: string;
};

export async function sendMail(mail: Mail): Promise<void> {
    await transport.sendMail({ from: config.MAIL_FROM, ...mail });
}
