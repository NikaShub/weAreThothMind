import crypto from 'crypto';

// 1. Generate a new valid Key Pair
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 4096, // Keepz standard
  publicKeyEncoding: {
    type: 'spki',
    format: 'der'
  },
  privateKeyEncoding: {
    type: 'pkcs8',
    format: 'der'
  }
});

// 2. Convert to the specific Base64 format your server needs
// (One single line, no headers like -----BEGIN...-----)
const privateKeyString = privateKey.toString('base64');
const publicKeyString = publicKey.toString('base64');

console.log("\n✅ NEW KEYS GENERATED SUCCESSFULLY!");
console.log("==================================================");
console.log("1. COPY THIS NEW PRIVATE KEY TO RENDER (KEEZP_PRIVATE_KEY_PEM):");
console.log(privateKeyString);
console.log("\n==================================================");
console.log("2. COPY THIS NEW PUBLIC KEY TO RENDER (KEEZP_PUBLIC_KEY_PEM):");
console.log(publicKeyString);
console.log("==================================================");