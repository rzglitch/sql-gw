import { existsSync, mkdirSync, writeFileSync, chmodSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { generateKeyPair, exportPKCS8, exportSPKI } from 'jose';

const KEYS_DIR = resolve(process.cwd(), 'keys');
const PRIVATE_KEY_PATH = resolve(KEYS_DIR, 'jwt_private.pem');
const PUBLIC_KEY_PATH = resolve(KEYS_DIR, 'jwt_public.pem');

async function main(): Promise<void> {
  const force = process.argv.includes('--force');

  if (!force && (existsSync(PRIVATE_KEY_PATH) || existsSync(PUBLIC_KEY_PATH))) {
    console.error(
      'Key files already exist in ./keys/. Pass --force to overwrite existing keys.'
    );
    process.exit(1);
  }

  mkdirSync(dirname(PRIVATE_KEY_PATH), { recursive: true });

  const { privateKey, publicKey } = await generateKeyPair('EdDSA', {
    crv: 'Ed25519',
    extractable: true,
  });

  const pkcs8Pem = await exportPKCS8(privateKey);
  const spkiPem = await exportSPKI(publicKey);

  writeFileSync(PRIVATE_KEY_PATH, pkcs8Pem, { encoding: 'utf8', mode: 0o600 });
  chmodSync(PRIVATE_KEY_PATH, 0o600);

  writeFileSync(PUBLIC_KEY_PATH, spkiPem, { encoding: 'utf8', mode: 0o644 });
  chmodSync(PUBLIC_KEY_PATH, 0o644);

  console.log('Generated Ed25519 key pair:');
  console.log(`  Private key: ${PRIVATE_KEY_PATH} (mode 0600)`);
  console.log(`  Public key:  ${PUBLIC_KEY_PATH} (mode 0644)`);
  console.log('');
  console.log('Next steps:');
  console.log('  1. Start libSQL Server: docker compose up -d sqld');
  console.log('  2. Start the gateway:   npm run dev (or npm run build && npm start)');
}

main().catch((err: unknown) => {
  console.error('Failed to generate Ed25519 key pair:', err);
  process.exit(1);
});
