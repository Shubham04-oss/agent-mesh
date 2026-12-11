/**
 * Digits in an emailed one-time code (sign-in by code and sign-up email
 * verification). The server's emailOTP plugin and the web code inputs both
 * read this, so they can't drift apart.
 */
export const EMAIL_CODE_LENGTH = 8;
