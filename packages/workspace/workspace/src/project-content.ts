/** Checks shared by project reviews and read-only delivery history. */

/**
 * Identify credential material that must remain outside review and delivery responses.
 * @param text - Candidate project text or file name.
 * @returns Whether a protected value is present.
 */
export function sensitiveProjectContent(text: string): boolean {
  const value = text.normalize('NFKC')
  return /-----BEGIN [A-Z ]*PRIVATE KEY|\b(?:sk[-_]|gh[pousr]_|github_pat_|AKIA)[\w-]{8,}|\bBearer\s+\S+/iu.test(value)
    || /(?:api[_-]?key|password|access[_-]?token|client[_-]?secret)["']?\s*[:=]\s*["'](?!\s*["'])[^"'\r\n]+["']/iu.test(value)
    || /(?:密码|密钥|口令|令牌)\s*(?:是|为|[:=])/u.test(value)
    || /:\/\/[^/\s:@]+:[^/\s@]+@/iu.test(value)
}

function privateText(value: string): boolean {
  return sensitiveProjectContent(value)
    || /(?:api[ _-]?key|password|token|secret|authorization|cookie|passphrase|密码|密钥|口令|令牌)["']?\s*[:=]/iu.test(value)
    || /(?:^|[\s"'(])(?:[a-z]:[\\/]|\\\\[^\\\s]+\\|\/(?:home|Users)\/[^/\s]+\/)/iu.test(value)
    || value.includes('\0')
}

/**
 * Exclude private paths and secret assignments from the owner's downloadable versions.
 * @param path - Registered project-relative artifact path.
 * @param text - Exact text reconstructed from the durable write.
 * @returns Whether the version may be presented as plain text.
 */
export function displayableArtifact(path: string, text: string): boolean {
  const filename = path.normalize('NFKC')
  return !/(?:^|\/)\.|credential|secret|password|token|private[-_]?key|\.(?:pem|key|pfx|p12|kdbx)$/iu.test(filename)
    && !privateText(filename) && !privateText(text.normalize('NFKC'))
}
