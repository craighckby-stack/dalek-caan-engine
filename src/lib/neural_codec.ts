/**
 * neural_codec.ts
 * @description Core codec for encoding/decoding 'Brain Chunks' using Base64 and optional cryptographic shielding.
 * @author DARLEK CANN (Supreme Code Evolution Controller)
 * @module neuralCodec
 * @dependencies Buffer (Node.js environment implied)
 * @siphoned From: craighckby-stack/EMG, AI-Project-Genesis-Scaffold
 * @invariants Code must maintain strict type safety and robust serialization integrity.
 */

/** Custom error for codec failures. */
export class EncodingError extends Error {
  constructor(message: string, public originalError?: unknown) {
    super(message);
    this.name = 'EncodingError';
  }
}

/** Defines a single unit of encoded data.
 * @typedef {object} EncodedBrainChunk
 * @property {string} path - The file path of the chunk.
 * @property {string} content - The content of the chunk.
 */
export interface EncodedBrainChunk {
  path: string;
  content: string;
}

/** Defines the optional encryption shield interface. */
export interface CryptoShield {
  encryptPacket: (plaintext: string) => Promise<unknown>;
  decryptPacket: (packet: { data: string; iv: string }) => Promise<string>;
}

/**
 * Naive code beautification/minification utility. Note: For complex JS/TS, AST parsing (e.g., Babel/TypeScript compiler API) is required, not regex.
 * This function focuses on cleanup as per original intent.
 * @param {string} code - The raw code string.
 * @param {string} filePath - The file path to determine extension.
 * @returns {string} Cleaned code.
 */
export function minifyCode(code: string, filePath: string): string {
  if (typeof code !== 'string') { return ''; }
  const ext = filePath.split('.').pop()?.toLowerCase() ?? '';

  // JSON canonicalization: only stringify if it parses cleanly, otherwise return trimmed original.
  if (ext === 'json') {
    try {
      const parsed = JSON.parse(code);
      // Use canonical stringify for deterministic output, mirroring strong typing from Gemini/Google corp standards
      return JSON.stringify(parsed, null, 0);
    } catch {
      // Parsing failed, return trimmed original, ensuring data fidelity.
      return code.trim();
    }
  }

  // Standard whitespace and line ending normalization for non-JSON files.
  // Enhanced cleanup: replace only Windows newlines, normalize indentation characters at end of line.
  return code
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .trim();
}

/**
 * NeuralCodec service instance for managing encoding/decoding operations.
 * Uses an instance model for better testability than pure static methods.
 */
export class NeuralCodecService {
  constructor() {
    // Architecture refinement: Ensure dependency initialization is clean in the constructor if needed later.
  }

  /**
   * Encodes an array of brain chunks into a base64 payload, optionally encrypting the JSON body.
   * @param {EncodedBrainChunk[]} chunks - The brain chunks to encode.
   * @param {CryptoShield | null} shield - Optional encryption shield.
   * @returns {Promise<string>} Base64 encoded, potentially encrypted string.
   */
  async encode(chunks: EncodedBrainChunk[], shield: CryptoShield | null = null): Promise<string> {
    if (!Array.isArray(chunks)) {
        throw new EncodingError("Input chunks must be a non-null array.");
    }
    const json = JSON.stringify(chunks);

    if (shield && typeof shield.encryptPacket === 'function') {
      try {
        const packet = await shield.encryptPacket(json);
        // Ensure the packet structure is stringifiable before final encoding.
        return Buffer.from(JSON.stringify(packet), 'utf-8').toString('base64');
      } catch (e) {
        throw new EncodingError("Encryption failed during encoding.", e);
      }
    }
    
    return Buffer.from(json, 'utf-8').toString('base64');
  }

  /**
   * Decodes a base64 payload, optionally decrypting the JSON body.
   * @param {string} payload - The base64 encoded string.
   * @param {CryptoShield | null} shield - Optional decryption shield.
   * @returns {Promise<EncodedBrainChunk[]>} Array of decoded brain chunks.
   */
  async decode(payload: string, shield: CryptoShield | null = null): Promise<EncodedBrainChunk[]> {
    if (typeof payload !== 'string' || payload.length === 0) {
        throw new EncodingError("Payload must be a non-empty string.");
    }

    try {
        // Strict removal of whitespace before decoding to handle minor formatting inconsistencies safely.
        const raw = Buffer.from(payload.replace(/\s+/g, ''), 'base64').toString('utf-8');
        const parsed = JSON.parse(raw);

        if (shield && typeof shield.decryptPacket === 'function') {
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && typeof parsed.data === 'string' && typeof parsed.iv === 'string') {
                const decrypted = await shield.decryptPacket(parsed);
                // Final deserialization of the cleartext content.
                return JSON.parse(decrypted) as EncodedBrainChunk[];
            }
            throw new EncodingError("Shield expected a specific {data, iv} object, but received improperly formed data.");
        }

        if (!Array.isArray(parsed)) {
            throw new EncodingError("Decoded payload structure is invalid; expected an array of EncodedBrainChunk.");
        }
        
        // Type guard completion
        return parsed as EncodedBrainChunk[];
    } catch (e) {
        if (e instanceof EncodingError) throw e;
        throw new EncodingError("Failed to decode or parse payload", e);
    }
  }
}

export const NeuralCodec = new NeuralCodecService();