/**
 * Stable error type for every failure that crosses the link boundary.
 * The code is machine-readable; the message is safe to show to a remote peer.
 * @module dsh-link/errors
 */

export class LinkError extends Error {
  /**
   * @param {string} code stable machine-readable code
   * @param {string} message short human-readable message
   * @param {{status?: number, retryable?: boolean, detail?: unknown}} [options]
   */
  constructor(code, message, options = {}) {
    super(message)
    this.name = 'LinkError'
    this.code = code
    this.status = options.status ?? statusForCode(code)
    this.retryable = options.retryable ?? false
    this.detail = options.detail
  }
}

/** @param {string} code */
export function statusForCode(code) {
  switch (code) {
    case 'bad_request':
    case 'config_invalid':
    case 'invalid_argument':
    case 'not_text':
    case 'protocol':
      return 400
    case 'unauthorized':
    case 'bad_signature':
    case 'replayed':
    case 'stale_timestamp':
    case 'unknown_peer':
      return 401
    case 'forbidden':
    case 'path_outside_root':
    case 'local_path_outside_root':
    case 'capability_denied':
    case 'approval_required':
    case 'revoked':
      return 403
    case 'not_found':
    case 'root_unavailable':
      return 404
    case 'conflict':
    case 'stale_version':
      return 409
    case 'too_large':
      return 413
    case 'rate_limited':
    case 'busy':
      return 429
    case 'unavailable':
    case 'fs_unavailable':
    case 'shell_unavailable':
    case 'agents_unavailable':
    case 'credentials_unavailable':
    case 'tls_unavailable':
    case 'sandbox_unavailable':
      return 503
    case 'unsupported':
      return 501
    default:
      return 500
  }
}

/** @param {unknown} error */
export function isLinkError(error) {
  return error instanceof LinkError
}

/**
 * Normalize any thrown value into a LinkError without leaking host paths.
 * @param {unknown} error
 * @param {string} [fallbackCode]
 */
export function asLinkError(error, fallbackCode = 'internal') {
  if (error instanceof LinkError) return error
  const code = typeof error?.code === 'string' ? error.code : undefined
  const message = error instanceof Error ? error.message : String(error)
  if (code && /^FS_[A-Z_]+$/.test(code)) {
    return new LinkError(mapFsCode(code), message, { detail: code })
  }
  return new LinkError(fallbackCode, message)
}

/** @param {string} code */
export function mapFsCode(code) {
  switch (code) {
    case 'FS_NOT_FOUND':
    case 'FS_NOT_DIRECTORY':
      return 'not_found'
    case 'FS_PERMISSION_DENIED':
      return 'forbidden'
    case 'FS_NOT_REGULAR_FILE':
      return 'not_a_file'
    case 'FS_STALE_VERSION':
      return 'stale_version'
    case 'FS_TOO_LARGE':
      return 'too_large'
    case 'FS_EDIT_NOT_FOUND':
      return 'edit_not_found'
    case 'FS_AMBIGUOUS_EDIT':
      return 'ambiguous_edit'
    case 'FS_PATCH_MISMATCH':
      return 'patch_mismatch'
    default:
      return 'fs_error'
  }
}
