import dotenv from 'dotenv';

// Load environment variables from .env on VPS/local runs without overriding existing env vars
// and without leaking local .env secrets into isolated automated tests.
if (process.env.NODE_ENV !== 'test') {
  dotenv.config();
}
