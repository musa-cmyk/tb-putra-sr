// Derive the JWT public key from JWT_PRIVATE_KEY_PEM so the Owner pastes only one key (demo only).
import { createPublicKey } from 'node:crypto';

const pem = (process.env.JWT_PRIVATE_KEY_PEM ?? '').replaceAll('\\n', '\n');
const key = createPublicKey(pem);
if (key.asymmetricKeyType !== 'rsa') throw new Error('JWT key must be RSA');
process.stdout.write(key.export({ type: 'spki', format: 'pem' }).trim().replaceAll('\n', '\\n'));
